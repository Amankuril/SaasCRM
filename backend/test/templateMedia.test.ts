import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { importSampleMedia, setSampleFetcher } from '../src/modules/templates/templateMedia.js';
import { setWhatsAppProvider, type ProviderTemplate, type TemplateSendParams } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { api, createWorkspace, signup, type TestUser } from './helpers.js';

let fake: FakeProvider;
beforeEach(() => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  setSampleFetcher(undefined);
});

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const tpl = (name: string, components: ProviderTemplate['components']): ProviderTemplate => ({
  providerTemplateId: `tpl-${name}`,
  name,
  language: 'en',
  category: 'MARKETING',
  status: 'APPROVED',
  rejectedReason: null,
  components,
});
const withHeader = (name: string, format: string, url = 'https://scontent.whatsapp.net/v/sample') =>
  tpl(name, [{ type: 'HEADER', format, example: { header_handle: [url] } }, { type: 'BODY', text: 'Hello.' }]);
const CARDS = tpl('cards', [
  { type: 'BODY', text: 'New.' },
  { type: 'CAROUSEL', cards: [1, 2].map(() => ({ components: [{ type: 'HEADER' as const, format: 'IMAGE' }, { type: 'BODY' as const, text: 'Card.' }] })) },
]);

let numbers = 1112223334445;
async function connected(templates: ProviderTemplate[]) {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const base = `/api/workspaces/${ws.id}`;
  const number = String(++numbers);
  await api().put(`${base}/whatsapp/connection`).set(auth(owner)).send({ wabaId: '9998887776665', phoneNumberId: number, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  fake.templates = templates;
  await api().post(`${base}/templates/sync`).set(auth(owner)).expect(200);
  const list = async () => (await api().get(`${base}/templates`).set(auth(owner))).body.templates as { id: string; name: string; requirements: { savedMedia: { header: { link: string } | null } } }[];
  const id = async (name: string) => (await list()).find((t) => t.name === name)!.id;
  const send = (body: object) => api().post(`${base}/messages`).set(auth(owner)).send({ type: 'template', to: '919811112222', ...body });
  const upload = (path: string, type: string, name: string, data = 'bytes', user = owner) =>
    api().post(`${base}/templates${path}`).set(auth(user)).set('Content-Type', type).set('X-File-Name', name).send(Buffer.from(data));
  const sent = (i: number) => (fake.sent[i]!.message as { template: TemplateSendParams }).template;
  return { owner, ws, base, list, id, send, upload, sent };
}

describe('media saved with a template', () => {
  it('sends the file uploaded in the builder without asking again', async () => {
    const ctx = await connected([]);
    const up = await ctx.upload('/media', 'image/png', 'offer.png').expect(201);
    expect(up.body.file).toMatchObject({ name: 'offer.png', kind: 'image' });
    const created = await api()
      .post(`${ctx.base}/templates`)
      .set(auth(ctx.owner))
      .send({ type: 'CUSTOM', name: 'offer', language: 'en', category: 'MARKETING', header: { format: 'IMAGE', handle: up.body.handle, fileId: up.body.file.id }, body: { text: 'Big offer today.', examples: [] }, buttons: [] })
      .expect(201);
    expect(created.body.template.requirements.savedMedia.header).toMatchObject({ id: up.body.file.id, link: up.body.file.url });
    await MessageTemplate.updateOne({ _id: created.body.template.id, workspaceId: ctx.ws.id }, { status: 'APPROVED' });

    await ctx.send({ templateId: created.body.template.id }).expect(202);
    expect(ctx.sent(0).headerMedia).toEqual({ type: 'image', link: up.body.file.url });
    // The link is public: WhatsApp downloads it without signing in.
    await api().get(new URL(up.body.file.url).pathname).expect(200);

    // "Change media" for one send wins, and does not change the saved file.
    await ctx.send({ templateId: created.body.template.id, extras: { headerMedia: { link: 'https://cdn.example.com/other.png' } } }).expect(202);
    expect(ctx.sent(1).headerMedia).toEqual({ type: 'image', link: 'https://cdn.example.com/other.png' });
    await ctx.send({ templateId: created.body.template.id }).expect(202);
    expect(ctx.sent(2).headerMedia).toMatchObject({ link: up.body.file.url });

    // A file in use by a template cannot be deleted.
    const del = await api().delete(`${ctx.base}/files/${up.body.file.id}`).set(auth(ctx.owner)).expect(409);
    expect(del.body.error.code).toBe('FILE_IN_USE');
  });

  it('asks once for a template made in Meta, then reuses the file', async () => {
    const ctx = await connected([withHeader('invoice', 'DOCUMENT')]);
    const id = await ctx.id('invoice');
    await ctx.send({ templateId: id }).expect(400);
    await ctx.upload(`/${id}/media`, 'image/png', 'a.png').expect(400);

    // Not remembered: a customer's own document stays with that send.
    const once = await ctx.upload(`/${id}/media`, 'application/pdf', 'invoice-1.pdf').expect(201);
    expect(once.body.template.requirements.savedMedia.header).toBeNull();
    await ctx.send({ templateId: id }).expect(400);

    const kept = await ctx.upload(`/${id}/media?remember=true`, 'application/pdf', 'brochure.pdf', 'pdf').expect(201);
    await ctx.send({ templateId: id }).expect(202);
    expect(ctx.sent(0).headerMedia).toEqual({ type: 'document', link: kept.body.file.url, filename: 'brochure.pdf' });
  });

  it('keeps one file per carousel card and names the card that has none', async () => {
    const ctx = await connected([CARDS]);
    const id = await ctx.id('cards');
    await ctx.upload(`/${id}/media?slot=card-1&remember=true`, 'image/png', 'two.png', '2').expect(201);
    const missing = await ctx.send({ templateId: id, extras: { cards: [{}, {}] } }).expect(400);
    expect(missing.body.error.details.cards).toEqual(['Card 1: add its image.']);
    await ctx.upload(`/${id}/media?slot=card-0&remember=true`, 'image/png', 'one.png', '1').expect(201);
    await ctx.send({ templateId: id }).expect(202);
    expect(ctx.sent(0).cards!.map((c) => c.media.link!.split('/').pop())).toEqual(['one.png', 'two.png']);
    await ctx.upload(`/${id}/media?slot=card-7`, 'image/png', 'x.png').expect(400);
  });

  it('ignores a file of another workspace', async () => {
    const other = await connected([]);
    const theirs = await other.upload('/media', 'image/png', 'secret.png').expect(201);
    const ctx = await connected([]);
    const res = await api()
      .post(`${ctx.base}/templates`)
      .set(auth(ctx.owner))
      .send({ type: 'CUSTOM', name: 'stolen', language: 'en', category: 'MARKETING', header: { format: 'IMAGE', handle: 'h', fileId: theirs.body.file.id }, body: { text: 'Hi there.', examples: [] }, buttons: [] })
      .expect(201);
    expect(res.body.template.requirements.savedMedia.header).toBeNull();
  });

  it("copies Meta's approved image sample, but never documents or other hosts", async () => {
    const ctx = await connected([withHeader('pic', 'IMAGE'), withHeader('doc', 'DOCUMENT'), withHeader('evil', 'IMAGE', 'https://whatsapp.net.evil.example/a.png')]);
    const asked: string[] = [];
    setSampleFetcher(async (url) => {
      asked.push(url);
      return { data: Buffer.from('sample'), mimeType: 'image/png' };
    });
    expect(await importSampleMedia()).toBe(1);
    expect(asked).toEqual(['https://scontent.whatsapp.net/v/sample']);
    // Nothing is tried again on the next run.
    expect(await importSampleMedia()).toBe(0);
    expect(asked).toHaveLength(1);
    await ctx.send({ templateId: await ctx.id('pic') }).expect(202);
    expect(ctx.sent(0).headerMedia!.link).toMatch(/pic\.png$/);
    await ctx.send({ templateId: await ctx.id('doc') }).expect(400);
  });
});
