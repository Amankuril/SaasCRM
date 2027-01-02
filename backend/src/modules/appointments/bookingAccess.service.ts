import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Schema, Types, model } from 'mongoose';
import { env } from '../../config/env.js';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { AppError, unauthorized } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { say, type BookingLanguage } from './bookingText.js';

/**
 * How a customer without a login proves a booking is theirs: a secret link to that one booking, or a
 * code sent to their WhatsApp number, which opens every booking of the number for a short time.
 */
const MIN = 60_000;
const CODE_MINUTES = 10;
const SESSION_MINUTES = 20;
const MAX_TRIES = 5;
const MAX_CODES_PER_HOUR = 4;

/** What a code opens. A code or session of one door never opens another. */
export interface Door {
  name: 'booking' | 'portal';
  minutes: number;
  text: (lang: BookingLanguage, code: string, business: string) => string;
  /** Who gets the code. Null: nobody, and the page does not say so. */
  contactOf: (workspaceId: Types.ObjectId, phone: string) => Promise<ContactDoc | null>;
}
const BOOKING: Door = { name: 'booking', minutes: SESSION_MINUTES, text: (lang, code, business) => say(lang, 'code', { code, business }), contactOf: (workspaceId, phone) => Contact.findOne({ workspaceId, phoneE164: phone }) };

/** Keyed, and only for this purpose, so none of these values works anywhere else. */
const mac = (purpose: string, value: string, door: Door['name'] = 'booking') => createHmac('sha256', env.JWT_ACCESS_SECRET).update(`${door}:${purpose}:${value}`).digest('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const codeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    /** Keyed hash of the number: the number itself is not kept here. */
    phoneKey: { type: String, required: true },
    codeHash: { type: String, required: true },
    tries: { type: Number, default: 0 },
    usedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
codeSchema.plugin(tenantScoped);
codeSchema.index({ workspaceId: 1, phoneKey: 1, createdAt: -1 });
// Kept for an hour, to count how many were asked for.
codeSchema.index({ createdAt: 1 }, { expireAfterSeconds: 3600 });
export const BookingCode = model('BookingCode', codeSchema);

const phoneKeyOf = (workspaceId: Types.ObjectId, phone: string, door: Door) => mac('phone', `${String(workspaceId)}:${phone}`, door.name);

// ---------------------------------------------------------------------------
// The link to one booking
// ---------------------------------------------------------------------------

export const manageToken = (workspaceId: Types.ObjectId, appointmentId: Types.ObjectId): string => `${String(appointmentId)}.${mac('link', `${String(workspaceId)}:${String(appointmentId)}`).slice(0, 32)}`;
export const manageUrl = (workspaceId: Types.ObjectId, appointmentId: Types.ObjectId): string => `${env.APP_URL.replace(/\/$/, '')}/book/${String(workspaceId)}/my/${manageToken(workspaceId, appointmentId)}`;

function readLink(workspaceId: Types.ObjectId, token: string): Types.ObjectId | null {
  const id = token.split('.')[0] ?? '';
  if (!/^[a-f0-9]{24}$/.test(id)) return null;
  const appointmentId = new Types.ObjectId(id);
  return same(token, manageToken(workspaceId, appointmentId)) ? appointmentId : null;
}

// ---------------------------------------------------------------------------
// The code on WhatsApp
// ---------------------------------------------------------------------------

/**
 * Sends a code to the number. Says nothing about whether the number is known or has a booking.
 * Outside WhatsApp's 24 hours this needs an approved authentication template.
 */
export async function sendCode(ws: WorkspaceDoc, phone: string, lang: BookingLanguage, door: Door = BOOKING): Promise<void> {
  const workspaceId = ws._id;
  const phoneKey = phoneKeyOf(workspaceId, phone, door);
  const recent = await BookingCode.find({ workspaceId, phoneKey, createdAt: { $gt: new Date(Date.now() - 60 * MIN) } }).sort({ createdAt: -1 }).select('createdAt').lean();
  if (recent.length >= MAX_CODES_PER_HOUR || (recent[0] && Date.now() - recent[0].createdAt.getTime() < 30_000)) {
    throw new AppError(429, 'RATE_LIMITED', 'A code was just sent. Please wait a little before asking for another one.');
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  // Written for unknown numbers too, so the answer and its timing are the same.
  const row = await BookingCode.create({ workspaceId, phoneKey, codeHash: mac('code', `${phoneKey}:${code}`, door.name), expiresAt: new Date(Date.now() + CODE_MINUTES * MIN) });
  const contact = await door.contactOf(workspaceId, phone);
  if (!contact) return;
  try {
    const key = `booking-code:${row.id as string}`;
    if (isInServiceWindow(contact)) {
      await queueOutboundMessage(ws, null, { to: phone, type: 'text', text: door.text(lang, code, ws.name) }, key, { source: 'chatbot', hide: code });
      return;
    }
    const templates = await MessageTemplate.find({ workspaceId, status: 'APPROVED', category: 'AUTHENTICATION' }).sort({ updatedAt: -1 }).limit(20);
    const template = templates.find((t) => !t.notSyncedSince && sendRequirements(t.components as TemplateComponent[]).otp);
    if (template) await queueOutboundMessage(ws, null, { to: phone, type: 'template', templateId: template.id as string, extras: { otpCode: code } }, key, { source: 'chatbot', hide: code });
    else logger.info({ workspaceId: String(workspaceId) }, 'No approved authentication template: the code could not be sent');
  } catch (err) {
    // The page always says the same, so nobody can find out which numbers are customers.
    logger.warn({ err, workspaceId: String(workspaceId) }, 'The code could not be sent');
  }
}

/** Checks the newest code of the number. Five wrong tries end it. */
export async function verifyCode(ws: WorkspaceDoc, phone: string, code: string, door: Door = BOOKING): Promise<{ session: string; minutes: number }> {
  const workspaceId = ws._id;
  const phoneKey = phoneKeyOf(workspaceId, phone, door);
  const wrong = new AppError(400, 'WRONG_CODE', 'This code is wrong or too old. Check it, or ask for a new one.');
  const newest = await BookingCode.findOne({ workspaceId, phoneKey }).sort({ createdAt: -1 }).select('_id').lean();
  if (!newest) throw wrong;
  // Counted before comparing, so tries sent at the same moment all count.
  const row = await BookingCode.findOneAndUpdate({ _id: newest._id, workspaceId, usedAt: null, tries: { $lt: MAX_TRIES }, expiresAt: { $gt: new Date() } }, { $inc: { tries: 1 } }, { new: true });
  if (!row || !same(row.codeHash, mac('code', `${phoneKey}:${code}`, door.name))) throw wrong;
  const used = await BookingCode.updateOne({ _id: row._id, workspaceId, usedAt: null }, { $set: { usedAt: new Date() } });
  if (!used.modifiedCount) throw wrong;
  const session = jwt.sign({ ws: String(workspaceId), phone }, env.JWT_ACCESS_SECRET, { algorithm: 'HS256', audience: door.name, expiresIn: door.minutes * 60 });
  return { session, minutes: door.minutes };
}

/** The number a session was made for. */
export function readSession(workspaceId: Types.ObjectId, token: string, door: Door['name'] = 'booking'): string | null {
  try {
    const d = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'], audience: door });
    return typeof d === 'object' && d.ws === String(workspaceId) && typeof d.phone === 'string' ? d.phone : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------

/** What the caller may see: one booking, or every booking of a number. */
export type BookingAccess = { appointmentId: Types.ObjectId; phone: null } | { appointmentId: null; phone: string };

/** Reads the key from "Authorization: Booking <key>". Throws when it does not open anything. */
export function bookingAccess(workspaceId: Types.ObjectId, header: string | undefined): BookingAccess {
  const key = /^Booking (\S{10,1000})$/.exec(header ?? '')?.[1];
  if (key) {
    const appointmentId = readLink(workspaceId, key);
    if (appointmentId) return { appointmentId, phone: null };
    const phone = readSession(workspaceId, key);
    if (phone) return { appointmentId: null, phone };
  }
  throw unauthorized('Confirm your number with the code we send on WhatsApp to see your booking.', 'BOOKING_LOCKED');
}
