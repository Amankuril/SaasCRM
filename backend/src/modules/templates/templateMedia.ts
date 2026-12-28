import { Types } from 'mongoose';
import { badRequest } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { StoredFile, type StoredFileDoc } from '../files/file.model.js';
import { isSendable, storeFile } from '../files/file.service.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import { MessageTemplate, type TemplateDoc } from './template.model.js';
import { publicSavedMedia, sendRequirements } from './templateSend.js';

/**
 * Header and carousel files kept with a template, so an approved template is sent
 * without anyone uploading the file again (see withSavedMedia in templateSend.ts).
 */

const refOf = (f: StoredFileDoc) => ({ fileId: f._id, token: f.token, name: f.name, kind: f.kind });

interface MediaInput {
  header?: { format: string; fileId?: string };
  cards?: { header: { format: string; fileId?: string } }[];
}

/** The saved files of a builder submission; only files of this workspace are accepted. */
export async function savedMediaOf(workspaceId: Types.ObjectId, input: MediaInput) {
  const wanted = [input.header, ...(input.cards ?? []).map((c) => c.header)];
  const ids = wanted.flatMap((h) => (h?.fileId ? [h.fileId] : []));
  const files = ids.length ? await StoredFile.find({ workspaceId, _id: { $in: ids } }) : [];
  const ref = (h: { format: string; fileId?: string } | undefined) => {
    const file = h?.fileId ? files.find((f) => f.id === h.fileId) : undefined;
    return file && file.kind === h!.format.toLowerCase() ? refOf(file) : null;
  };
  return { header: ref(input.header), cards: (input.cards ?? []).map((c) => ref(c.header)) };
}

/** `header`, or `card-0` .. `card-9`. */
export type MediaSlot = 'header' | `card-${number}`;

/** True when sends already attach a saved file there. */
export function hasSavedMedia(template: TemplateDoc, slot: MediaSlot): boolean {
  const saved = publicSavedMedia(template);
  return !!(slot === 'header' ? saved.header : saved.cards[Number(slot.slice(5))]);
}

function slotFormat(template: TemplateDoc, slot: MediaSlot): string | null {
  const req = sendRequirements(template.components as TemplateComponent[]);
  return slot === 'header' ? req.headerMedia : (req.cards[Number(slot.slice(5))]?.media ?? null);
}

async function saveToSlot(template: TemplateDoc, slot: MediaSlot, file: StoredFileDoc) {
  if (slot === 'header') template.set('savedMedia.header', refOf(file));
  else {
    const count = sendRequirements(template.components as TemplateComponent[]).cards.length;
    const index = Number(slot.slice(5));
    const current = (template.savedMedia?.cards ?? []) as unknown as (ReturnType<typeof refOf> | null)[];
    template.set('savedMedia.cards', Array.from({ length: count }, (_, i) => (i === index ? refOf(file) : (current[i] ?? null))));
  }
  await template.save();
}

/**
 * Stores a file picked while sending. With `remember` it also becomes the template's
 * saved file, which later sends use by themselves.
 */
export async function uploadSendMedia(
  template: TemplateDoc,
  userId: Types.ObjectId,
  slot: MediaSlot,
  input: { data: unknown; mimeType: string; name: string },
  remember: boolean,
): Promise<StoredFileDoc> {
  const format = slotFormat(template, slot);
  if (!format) throw badRequest('INVALID_MEDIA', 'This template has no media there.');
  const kind = input.mimeType === 'application/pdf' ? 'DOCUMENT' : input.mimeType.startsWith('image/') ? 'IMAGE' : input.mimeType === 'video/mp4' ? 'VIDEO' : null;
  if (kind !== format) {
    throw badRequest('INVALID_MEDIA', `This template needs ${{ IMAGE: 'a JPG or PNG image', VIDEO: 'an MP4 video', DOCUMENT: 'a PDF document' }[format]}.`);
  }
  const { file } = await storeFile(template.workspaceId, userId, input);
  if (remember) await saveToSlot(template, slot, file);
  return file;
}

// ---- Templates made outside the app ----

/** Meta's own CDN, where synced samples live. Nothing else is downloaded. */
const META_HOST = /(^|\.)(whatsapp\.net|fbcdn\.net|fbsbx\.com)$/i;
const RETRY_MS = 24 * 60 * 60 * 1000;

export type SampleFetcher = (url: string) => Promise<{ data: Buffer; mimeType: string } | null>;
const fetchFromMeta: SampleFetcher = async (url) => {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  const mimeType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
  const size = Number(res.headers.get('content-length') ?? 0);
  if (!res.ok || !res.body || (size && !isSendable(mimeType, size))) {
    await res.body?.cancel();
    return null;
  }
  // The length header can be missing, so the limit is enforced while reading too.
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (!isSendable(mimeType, total)) return null;
    chunks.push(chunk);
  }
  return { data: Buffer.concat(chunks), mimeType };
};
let fetchSample = fetchFromMeta;
/** Tests replace the download; undefined restores it. */
export function setSampleFetcher(f: SampleFetcher | undefined) {
  fetchSample = f ?? fetchFromMeta;
}

const isMetaUrl = (url: string | undefined): url is string => {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'https:' && META_HOST.test(u.hostname);
  } catch {
    return false;
  }
};

/**
 * Copies the approved sample image / video of templates that have no saved file (made in
 * Meta, or here before files were kept). Documents are left out on purpose: a sample
 * invoice must never reach a customer by itself, so those are asked for once.
 */
export async function importSampleMedia(now = new Date(), limit = 10): Promise<number> {
  const templates = await MessageTemplate.find({
    status: 'APPROVED',
    notSyncedSince: null,
    $and: [
      { $or: [{ mediaImportTriedAt: null }, { mediaImportTriedAt: { $lt: new Date(now.getTime() - RETRY_MS) } }] },
      { $or: [{ components: { $elemMatch: { type: 'HEADER', format: { $in: ['IMAGE', 'VIDEO'] } } }, 'savedMedia.header': null }, { 'components.type': 'CAROUSEL', 'savedMedia.cards.0': { $exists: false } }] },
    ],
  })
    .setOptions({ skipTenantScope: true })
    .limit(limit);

  let saved = 0;
  for (const t of templates) {
    await MessageTemplate.updateOne({ _id: t._id, workspaceId: t.workspaceId }, { mediaImportTriedAt: now });
    const have = publicSavedMedia(t);
    const components = t.components as TemplateComponent[];
    const sample = (cs: TemplateComponent[] | undefined) => {
      const example = cs?.find((c) => c.type.toUpperCase() === 'HEADER')?.example as { header_handle?: string[] } | undefined;
      return example?.header_handle?.[0];
    };
    const cards = components.find((c) => c.type.toUpperCase() === 'CAROUSEL')?.cards ?? [];
    const slots: { slot: MediaSlot; url: string | undefined; done: boolean }[] = [
      { slot: 'header', url: sample(components), done: !!have.header },
      ...cards.map((c, i) => ({ slot: `card-${i}` as const, url: sample(c.components), done: !!have.cards[i] })),
    ];
    for (const { slot, url, done } of slots) {
      const format = slotFormat(t, slot);
      if (done || !isMetaUrl(url) || (format !== 'IMAGE' && format !== 'VIDEO')) continue;
      try {
        const got = await fetchSample(url);
        if (!got || got.mimeType.split('/')[0] !== format.toLowerCase() || !isSendable(got.mimeType, got.data.length)) continue;
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'video/mp4': 'mp4' }[got.mimeType] ?? 'bin';
        const { file } = await storeFile(t.workspaceId, null, { ...got, name: `${t.name.slice(0, 60)}${slot === 'header' ? '' : `_${slot}`}.${ext}` });
        await saveToSlot(t, slot, file);
        saved++;
      } catch (err) {
        logger.warn({ err: (err as Error).message, templateId: t.id, slot }, 'Could not copy a template sample file');
      }
    }
  }
  return saved;
}
