import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../../lib/errors.js';
import { parse, passwordSchema } from '../../lib/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { NOTICE_GROUPS } from '../workspaces/notificationGroups.js';
import { assertNotLocked, clearFailedLogins, hashPassword, recordFailedLogin, verifyPassword } from './auth.service.js';
import { Session } from './session.model.js';
import { ACCENTS, FONTS, LANGUAGES, SIZES, THEMES, User, toPublicUser } from './user.model.js';

/** The signed-in person's own settings, at /api/auth/me. They follow the person to every device. */
export const accountRouter = Router();
accountRouter.use(requireAuth);

accountRouter.patch('/', async (req, res) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1, 'Name is required.').max(100) }), req.body);
  req.user!.name = name;
  await req.user!.save();
  res.json({ user: toPublicUser(req.user!) });
});

const preferencesSchema = z
  .object({
    appearance: z.object({ theme: z.enum(THEMES), accent: z.enum(ACCENTS), font: z.enum(FONTS), size: z.enum(SIZES), compact: z.boolean(), language: z.enum(LANGUAGES).optional() }),
    notify: z.object({ muted: z.array(z.enum(NOTICE_GROUPS)).max(NOTICE_GROUPS.length), email: z.array(z.enum(NOTICE_GROUPS)).max(NOTICE_GROUPS.length) }),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

accountRouter.patch('/preferences', async (req, res) => {
  const changes = parse(preferencesSchema, req.body);
  // One part at a time, so two devices changing different things do not undo each other.
  const user = await User.findByIdAndUpdate(req.user!._id, { $set: changes }, { new: true });
  res.json({ user: toPublicUser(user!) });
});

/** Changing the password logs out every other device. */
accountRouter.post('/password', async (req, res) => {
  const body = parse(z.object({ current: z.string().min(1, 'Enter your current password.').max(128), password: passwordSchema }), req.body);
  const user = (await User.findById(req.user!._id).select('+passwordHash'))!;
  await assertNotLocked('app', user.email);
  if (!(await verifyPassword(body.current, user.passwordHash))) {
    if ((await recordFailedLogin('app', user.email)) === 0) await assertNotLocked('app', user.email);
    throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { current: ['That is not your current password.'] });
  }
  if (body.current === body.password) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { password: ['Choose a password you are not using now.'] });
  user.passwordHash = await hashPassword(body.password);
  await user.save();
  await clearFailedLogins('app', user.email);
  const closed = await Session.updateMany({ userId: user._id, _id: { $ne: req.sessionId }, revokedAt: null }, { revokedAt: new Date(), revokedReason: 'logout' });
  res.json({ loggedOut: closed.modifiedCount });
});
