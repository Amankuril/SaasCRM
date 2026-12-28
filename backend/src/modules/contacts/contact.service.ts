import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import type { Types } from 'mongoose';
import { Contact, type ContactDoc } from './contact.model.js';
import { publishDomainEvents } from '../events/domainEvents.js';

/**
 * Normalizes user-entered numbers to E.164 ("+919812345678"). Numbers without a
 * country code are read in the workspace's default country.
 */
export function normalizePhone(input: string, defaultCountry?: string): string | null {
  const phone = parsePhoneNumberFromString(input.trim(), defaultCountry as CountryCode | undefined);
  return phone?.isValid() ? phone.number : null;
}

/**
 * Numbers from a contact-list upload. With `international`, every number already
 * starts with its country code ("919812345678" or "+91 98123 45678") and is used as
 * written; otherwise numbers without one are read in `country`. Only checks that
 * the number is possible (right length), so new number ranges aren't rejected.
 */
export function normalizeImportPhone(input: string, opts: { international: boolean; country?: string }): string | null {
  const raw = input.trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  const candidates = opts.international || raw.startsWith('+') ? [`+${digits}`] : [raw, `+${digits}`];
  for (const candidate of candidates) {
    const phone = parsePhoneNumberFromString(candidate, opts.international ? undefined : (opts.country as CountryCode | undefined));
    if (phone?.isPossible()) return phone.number;
  }
  return null;
}

/** The country (ISO code, e.g. "IN") a number belongs to, or null when unknown. */
export function countryOf(phoneE164: string): string | null {
  return parsePhoneNumberFromString(phoneE164)?.country ?? null;
}

/** WhatsApp ids are E.164 digits without "+". */
export function phoneFromWaId(waId: string): string {
  return `+${waId.replace(/\D/g, '')}`;
}

/** Upserts the sender. `created` tells "new contact" triggers that this is a first message. */
export async function recordInboundContact(
  workspaceId: Types.ObjectId,
  phoneE164: string,
  profileName: string | null,
  at: Date,
): Promise<{ contact: ContactDoc; created: boolean }> {
  // A calling lead who writes on WhatsApp becomes a WhatsApp contact too.
  const joined = await joinAudience(workspaceId, phoneE164);
  const res = await Contact.findOneAndUpdate(
    { workspaceId, phoneE164 },
    {
      $setOnInsert: { workspaceId, phoneE164, source: 'whatsapp_inbound' },
      ...(profileName ? { $set: { profileName } } : {}),
      $max: { lastInboundAt: at },
    },
    { upsert: true, new: true, includeResultMetadata: true },
  );
  return { contact: res.value as ContactDoc, created: joined || !res.lastErrorObject?.updatedExisting };
}

/** Sources that keep a new number inside Calling. */
const CALLING_SOURCES = new Set(['rmdialer', 'calling']);

/** Takes one number out of "calling only". True when it was. */
export async function joinAudience(workspaceId: Types.ObjectId, phoneE164: string): Promise<boolean> {
  return (await Contact.updateOne({ workspaceId, phoneE164, callingOnly: true }, { $set: { callingOnly: false } })).modifiedCount > 0;
}

/** "Add to Audience" in Calling: the only bulk way a calling lead joins the WhatsApp contacts. */
export async function moveToAudience(workspaceId: Types.ObjectId, ids: Types.ObjectId[]): Promise<number> {
  const moving = await Contact.find({ workspaceId, _id: { $in: ids }, callingOnly: true }).select('_id').lean();
  if (!moving.length) return 0;
  await Contact.updateMany({ workspaceId, _id: { $in: moving.map((c) => c._id) } }, { $set: { callingOnly: false } });
  await publishDomainEvents(workspaceId, moving.map((c) => ({ type: 'contact.created' as const, contactId: String(c._id), source: 'calling' })));
  return moving.length;
}

/**
 * Finds or creates the contact for a number. Numbers first seen by Calling stay there
 * (`callingOnly`); any other source puts the number in Audience.
 */
export async function findOrCreateContact(workspaceId: Types.ObjectId, phoneE164: string, source: string): Promise<ContactDoc> {
  const calling = CALLING_SOURCES.has(source);
  const joined = calling ? false : await joinAudience(workspaceId, phoneE164);
  const res = await Contact.findOneAndUpdate(
    { workspaceId, phoneE164 },
    { $setOnInsert: { workspaceId, phoneE164, source, ...(calling ? { callingOnly: true } : {}) } },
    { upsert: true, new: true, includeResultMetadata: true },
  );
  const contact = res.value as ContactDoc;
  // Calling leads start no WhatsApp automation until they join Audience.
  if (joined || (!calling && !res.lastErrorObject?.updatedExisting)) await publishDomainEvents(workspaceId, [{ type: 'contact.created', contactId: String(contact._id), source }]);
  return contact;
}

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Free-form (non-template) messages are only allowed within 24h of the customer's last message. */
export function isInServiceWindow(contact: { lastInboundAt?: Date | null }, now = Date.now()): boolean {
  return !!contact.lastInboundAt && now - contact.lastInboundAt.getTime() < SERVICE_WINDOW_MS;
}
