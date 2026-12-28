import type { Types } from 'mongoose';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import { getMailer } from '../../lib/mailer.js';
import { AuditLog } from '../audit/auditLog.model.js';
import { User } from '../auth/user.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Workspace } from '../workspaces/workspace.model.js';
import type { UserDoc } from '../auth/user.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { ProviderConnection, type ConnectionDoc } from './connection.model.js';
import { RegistrationPin } from './registrationPin.model.js';
import { ProviderError, whatsappProvider, type ProviderCredentials } from './provider/index.js';

export interface ConnectInput {
  wabaId: string;
  phoneNumberId: string;
  accessToken: string;
  connectedVia?: 'embedded_signup' | 'manual';
  onBusinessApp?: boolean;
}

export async function getConnection(workspaceId: Types.ObjectId, withToken = false): Promise<ConnectionDoc | null> {
  const query = ProviderConnection.findOne({ workspaceId });
  return withToken ? query.select('+accessTokenEncrypted') : query;
}

export function credentialsOf(conn: ConnectionDoc): ProviderCredentials {
  if (!conn.accessTokenEncrypted) throw new Error('Connection loaded without its access token');
  return { accessToken: decryptSecret(conn.accessTokenEncrypted), wabaId: conn.wabaId, phoneNumberId: conn.phoneNumberId };
}

/**
 * Validates the credentials against the provider before saving anything, then
 * subscribes our app to the business account so webhooks start flowing.
 */
export async function connectWhatsApp(workspace: WorkspaceDoc, user: UserDoc, input: ConnectInput): Promise<ConnectionDoc> {
  const provider = whatsappProvider();
  const taken = await ProviderConnection.findOne({ phoneNumberId: input.phoneNumberId }).setOptions({ skipTenantScope: true }).lean();
  if (taken && !taken.workspaceId.equals(workspace._id)) {
    throw conflict('NUMBER_IN_USE', 'This WhatsApp number is already connected to another workspace.');
  }

  let info;
  try {
    info = await provider.getPhoneNumber(input);
    await provider.subscribeApp(input);
  } catch (err) {
    throw providerToAppError(err, 'Could not verify these credentials with WhatsApp');
  }

  const conn = await ProviderConnection.findOneAndUpdate(
    { workspaceId: workspace._id },
    {
      $set: {
        provider: provider.name,
        wabaId: input.wabaId,
        phoneNumberId: input.phoneNumberId,
        accessTokenEncrypted: encryptSecret(input.accessToken),
        ...info,
        status: 'connected',
        lastError: null,
        lastErrorReason: null,
        lastErrorAt: null,
        lastSyncAt: new Date(),
        connectedBy: user._id,
        connectedVia: input.connectedVia ?? 'manual',
        onBusinessApp: input.onBusinessApp ?? false,
        // Numbers on the Business app are already registered with WhatsApp.
        ...(input.onBusinessApp ? { registeredAt: new Date() } : {}),
      },
    },
    { upsert: true, new: true },
  );

  if (workspace.status === 'setup') {
    workspace.status = 'active';
    await workspace.save();
  }
  return conn!;
}

/**
 * Registers the number for Cloud API messaging (needed once for numbers added through
 * Embedded Signup, within 14 days). The PIN becomes the number's two-step verification code.
 */
export async function registerNumber(conn: ConnectionDoc, pin: string): Promise<ConnectionDoc> {
  try {
    await whatsappProvider().registerPhone(credentialsOf(conn), pin);
  } catch (err) {
    throw providerToAppError(err, 'Could not register the number');
  }
  conn.set({ registeredAt: new Date(), lastError: null });
  await conn.save();
  // Meta keeps this PIN on the number after Disconnect; remember it for the next connect.
  await RegistrationPin.updateOne(
    { phoneNumberId: conn.phoneNumberId },
    { $set: { pinEncrypted: encryptSecret(pin) } },
    { upsert: true },
  );
  return conn;
}

/** The PIN this number was last registered with through us, if any. */
export async function savedRegistrationPin(phoneNumberId: string): Promise<string | null> {
  const saved = await RegistrationPin.findOne({ phoneNumberId }).lean();
  return saved ? decryptSecret(saved.pinEncrypted) : null;
}

/** Re-reads number health (quality rating, messaging tier) and confirms the token still works. */
export async function refreshConnection(conn: ConnectionDoc): Promise<ConnectionDoc> {
  try {
    const info = await whatsappProvider().getPhoneNumber(credentialsOf(conn));
    conn.set({ ...info, status: 'connected', lastError: null, lastSyncAt: new Date() });
  } catch (err) {
    if (err instanceof ProviderError && err.kind === 'auth') {
      await markConnectionAuthError(conn, err.message);
      return (await getConnection(conn.workspaceId, true)) ?? conn;
    }
    throw providerToAppError(err, 'Could not reach WhatsApp');
  }
  await conn.save();
  return conn;
}

export type DisconnectReason = 'token_expired' | 'access_revoked' | 'number_changed' | 'unknown';

export const DISCONNECT_REASON_TEXT: Record<DisconnectReason, string> = {
  token_expired: 'The access token expired.',
  access_revoked: 'Access was removed in Meta (the app was removed from the business portfolio or the permission was revoked).',
  number_changed: 'The phone number was moved, deleted or re-registered in Meta.',
  unknown: 'WhatsApp rejected the saved credentials.',
};

/** Reads Meta's error text and says, in plain words, why the connection dropped. */
export function classifyDisconnect(message: string): DisconnectReason {
  const m = message.toLowerCase();
  if (/expired|session has expired|code 463|subcode 463/.test(m)) return 'token_expired';
  if (/phone number|phone_number|does not exist|unsupported get request|object with id/.test(m)) return 'number_changed';
  if (/revoked|not authorized|has not authorized|permission|changed the password|deauthor|logged out|code 190/.test(m)) return 'access_revoked';
  return 'unknown';
}

/**
 * Called when the provider rejects our token: stop sending until the owner reconnects.
 * Only the change from connected to error is recorded and emailed, so repeated failures stay quiet.
 */
export async function markConnectionAuthError(conn: ConnectionDoc, message: string): Promise<void> {
  const reason = classifyDisconnect(message);
  logger.warn({ workspaceId: conn.workspaceId.toString(), reason }, 'WhatsApp credentials rejected; connection paused');
  const changed = await ProviderConnection.updateOne(
    { _id: conn._id, workspaceId: conn.workspaceId, status: { $ne: 'error' } },
    { status: 'error', lastError: message, lastErrorReason: reason, lastErrorAt: new Date() },
  );
  if (!changed.modifiedCount) {
    await ProviderConnection.updateOne({ _id: conn._id, workspaceId: conn.workspaceId }, { lastError: message });
    return;
  }
  try {
    await AuditLog.create({
      workspaceId: conn.workspaceId,
      actorUserId: null,
      action: 'whatsapp.connection_lost',
      targetType: 'connection',
      targetId: conn.id,
      metadata: { reason, detail: message, displayPhoneNumber: conn.displayPhoneNumber },
    });
    await notifyOwners(conn, reason);
  } catch (err) {
    logger.error({ err, workspaceId: conn.workspaceId.toString() }, 'Could not record or announce a lost WhatsApp connection');
  }
}

async function notifyOwners(conn: ConnectionDoc, reason: DisconnectReason): Promise<void> {
  const [workspace, owners] = await Promise.all([
    Workspace.findById(conn.workspaceId).select('name').lean(),
    WorkspaceMember.find({ workspaceId: conn.workspaceId, role: 'owner' }).select('userId').lean(),
  ]);
  const users = await User.find({ _id: { $in: owners.map((o) => o.userId) } }).select('email').lean();
  const number = conn.displayPhoneNumber ?? 'Your WhatsApp number';
  const url = `${env.APP_URL.replace(/\/$/, '')}/w/${conn.workspaceId.toString()}/whatsapp`;
  const text = `${number} was disconnected from ${workspace?.name ?? 'your workspace'}. ${DISCONNECT_REASON_TEXT[reason]}\n\nMessages, broadcasts and automations are paused until you reconnect: ${url}`;
  for (const u of users) {
    try {
      const html = text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\n/g, '<br>');
      await getMailer().send({ to: u.email, subject: `WhatsApp disconnected${workspace ? ` (${workspace.name})` : ''}`, text, html });
    } catch (err) {
      logger.warn({ err }, 'Disconnect email failed');
    }
  }
}

export function providerToAppError(err: unknown, prefix: string): AppError {
  if (err instanceof ProviderError) {
    const status = err.kind === 'auth' ? 400 : err.retryable ? 503 : 400;
    return new AppError(status, err.kind === 'auth' ? 'PROVIDER_AUTH_FAILED' : 'PROVIDER_ERROR', `${prefix}: ${err.message}`);
  }
  return err instanceof AppError ? err : new AppError(502, 'PROVIDER_ERROR', prefix);
}
