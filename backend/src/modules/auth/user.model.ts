import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/** Choices of Settings > Appearance; the colours and fonts are in the app's theme.css. */
export const THEMES = ['light', 'dark', 'night'] as const;
export const ACCENTS = ['brand', 'blue', 'violet', 'rose', 'orange', 'teal'] as const;
export const FONTS = ['default', 'system', 'classic', 'readable', 'serif'] as const;
export const SIZES = ['small', 'normal', 'large'] as const;
export const LANGUAGES = ['en', 'hi'] as const;

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    status: { type: String, enum: ['active', 'disabled'], default: 'active' },
    isPlatformAdmin: { type: Boolean, default: false },
    emailVerifiedAt: { type: Date, default: null },
    // The free trial is given once per person, to their first business.
    trialUsedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    // Null until the person picks something: each browser then keeps its own.
    appearance: {
      type: new Schema({ theme: { type: String, enum: THEMES }, accent: { type: String, enum: ACCENTS }, font: { type: String, enum: FONTS }, size: { type: String, enum: SIZES }, compact: Boolean, language: { type: String, enum: LANGUAGES } }, { _id: false }),
      default: null,
    },
    // Login with an authenticator app (twoFactor.service.ts). Only enabledAt is read with the user.
    twoFactor: {
      enabledAt: { type: Date, default: null },
      secretEnc: { type: String, select: false },
      /** Shown for scanning, not confirmed with a code yet. */
      pendingEnc: { type: String, select: false },
      pendingAt: { type: Date, select: false },
      /** The 30-second step of the last accepted code: a code never works twice. */
      lastStep: { type: Number, select: false },
      recovery: { type: [new Schema({ hash: { type: String, required: true }, usedAt: { type: Date, default: null } }, { _id: false })], select: false, default: undefined },
    },
    // Notification groups hidden from the bell, and groups also sent by email.
    notify: { muted: { type: [String], default: [] }, email: { type: [String], default: [] } },
  },
  { timestamps: true },
);

export type UserAttrs = InferSchemaType<typeof userSchema>;
export type UserDoc = HydratedDocument<UserAttrs>;

export const User = model('User', userSchema);

export function toPublicUser(user: UserDoc) {
  return {
    id: user.id as string,
    name: user.name,
    email: user.email,
    isPlatformAdmin: user.isPlatformAdmin,
    emailVerified: Boolean(user.emailVerifiedAt),
    createdAt: user.createdAt,
    twoFactor: Boolean(user.twoFactor?.enabledAt),
    appearance: user.appearance ?? null,
    notify: { muted: user.notify?.muted ?? [], email: user.notify?.email ?? [] },
  };
}
