import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/** Choices of Settings > Appearance; the colours and fonts are in the app's theme.css. */
export const THEMES = ['light', 'dark', 'night'] as const;
export const ACCENTS = ['brand', 'blue', 'violet', 'rose', 'orange', 'teal'] as const;
export const FONTS = ['default', 'system', 'classic', 'readable', 'serif'] as const;
export const SIZES = ['small', 'normal', 'large'] as const;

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
      type: new Schema({ theme: { type: String, enum: THEMES }, accent: { type: String, enum: ACCENTS }, font: { type: String, enum: FONTS }, size: { type: String, enum: SIZES }, compact: Boolean }, { _id: false }),
      default: null,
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
    appearance: user.appearance ?? null,
    notify: { muted: user.notify?.muted ?? [], email: user.notify?.email ?? [] },
  };
}
