/**
 * Turns the authenticator app off for an account, for a platform admin who lost the phone and the
 * recovery codes and has no second admin to do it in Super Admin > Users:
 *   npm --prefix backend run reset-two-factor -- someone@example.com
 */
import '../loadEnv.js';
import { env } from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../db/connect.js';
import { AdminAction } from '../modules/admin/admin.model.js';
import { removeTwoFactor } from '../modules/auth/twoFactor.service.js';
import { User } from '../modules/auth/user.model.js';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('Usage: npm --prefix backend run reset-two-factor -- <email>');
  process.exit(1);
}

await connectDatabase(env.MONGODB_URI);
const user = await User.findOne({ email });
const done = !!user && (await removeTwoFactor(user));
if (done) await AdminAction.create({ action: 'admin.user_two_factor_reset', targetType: 'user', targetId: user.id, metadata: { email, by: 'command line' }, actorUserId: user._id });
console.log(!user ? `No user found with email ${email}.` : done ? `${email} can now log in without the authenticator app.` : `${email} does not use an authenticator app.`);
await disconnectDatabase();
process.exit(user ? 0 : 1);
