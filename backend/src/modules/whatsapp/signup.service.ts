import type { Request } from 'express';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { AppError, badRequest } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { audit } from '../audit/audit.service.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { ProviderConnection } from './connection.model.js';
import { providerToAppError } from './connection.service.js';
import { ProviderError, whatsappProvider } from './provider/index.js';

/** Embedded Signup helpers: finding the number when Facebook does not name it, and logging what went wrong. */

export type SignupStage = 'facebook_popup' | 'exchange_code' | 'find_number' | 'connect' | 'register';

/** Every failed signup is kept, so support can see why without asking the customer to try again. */
export async function logSignupFailure(req: Request, stage: SignupStage, details: { message: string; code?: string | null; [key: string]: unknown }) {
  const workspaceId = req.workspace!._id;
  logger.error({ workspaceId: workspaceId.toString(), stage, ...details }, 'WhatsApp signup failed');
  await audit(req, { workspaceId, action: 'whatsapp.signup_failed', targetType: 'connection', metadata: { stage, ...details } });
}

/** Runs one signup step; a failure is logged with its stage before the user sees it. */
export async function signupStep<T>(req: Request, stage: SignupStage, ids: Record<string, unknown>, prefix: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const appError = providerToAppError(err, prefix);
    await logSignupFailure(req, stage, { message: appError.message, code: err instanceof ProviderError ? err.code : appError.code, ...ids });
    throw appError;
  }
}

export interface NumberChoice {
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName: string | null;
  /** Connected to another workspace here, so it cannot be picked. */
  inUse: boolean;
}

/** The numbers of the account(s) shared in the popup, when Facebook did not say which was chosen. */
export async function findSignupNumbers(workspace: WorkspaceDoc, accessToken: string, wabaId?: string): Promise<NumberChoice[]> {
  const provider = whatsappProvider();
  const accounts = wabaId ? [wabaId] : await provider.listSharedAccounts(accessToken);
  if (!accounts.length) {
    throw badRequest('NO_WHATSAPP_ACCOUNT', 'You logged in, but no WhatsApp Business account was shared. Try again and choose the business portfolio that owns your WhatsApp number');
  }
  const numbers = (await Promise.all(accounts.map(async (id) => (await provider.listAccountNumbers({ accessToken, wabaId: id })).map((n) => ({ ...n, wabaId: id }))))).flat();
  if (!numbers.length) {
    throw badRequest('NO_PHONE_NUMBER', 'The WhatsApp Business account you chose has no phone number. Try again and add your number, or choose the account that already has it');
  }
  const taken = await ProviderConnection.find({ phoneNumberId: { $in: numbers.map((n) => n.phoneNumberId) } })
    .setOptions({ skipTenantScope: true })
    .select('phoneNumberId workspaceId')
    .lean();
  return numbers.map((n) => ({ ...n, inUse: taken.some((t) => t.phoneNumberId === n.phoneNumberId && !t.workspaceId.equals(workspace._id)) }));
}

const RESUME_MINUTES = 15;

/** Facebook's code works once, so while the user picks a number the token travels encrypted, tied to this workspace. */
export function resumeTokenFor(workspace: WorkspaceDoc, data: { accessToken: string; onBusinessApp: boolean }): string {
  return encryptSecret(JSON.stringify({ use: 'wa-signup', workspaceId: workspace.id, expiresAt: Date.now() + RESUME_MINUTES * 60_000, ...data }));
}

export function readResumeToken(workspace: WorkspaceDoc, token: string): { accessToken: string; onBusinessApp: boolean } {
  try {
    const d = JSON.parse(decryptSecret(token)) as { use: string; workspaceId: string; expiresAt: number; accessToken: string; onBusinessApp: boolean };
    if (d.use === 'wa-signup' && d.workspaceId === workspace.id && d.expiresAt > Date.now()) return d;
  } catch {
    // Falls through to the same message as an expired one.
  }
  throw new AppError(400, 'SIGNUP_EXPIRED', 'This signup took too long. Click "Connect WhatsApp with Facebook" again.');
}
