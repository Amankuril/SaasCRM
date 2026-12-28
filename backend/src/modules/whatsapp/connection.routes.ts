import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env, isProd } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { ProviderConnection, toPublicConnection } from './connection.model.js';
import { connectWhatsApp, getConnection, refreshConnection, registerNumber, savedRegistrationPin } from './connection.service.js';
import { whatsappProvider } from './provider/index.js';
import { processEvents } from './events.service.js';
import { findSignupNumbers, logSignupFailure, readResumeToken, resumeTokenFor, signupStep } from './signup.service.js';
import { requestSync } from '../templates/templateSync.js';

const connectSchema = z.object({
  wabaId: z.string().trim().regex(/^\d{5,30}$/, 'Enter the numeric WhatsApp Business Account ID.'),
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, 'Enter the numeric Phone number ID.'),
  accessToken: z.string().trim().min(20, 'Paste the full access token.').max(1000),
});

const metaId = z.string().trim().regex(/^\d{5,30}$/);
const embeddedSignupSchema = z
  .object({
    code: z.string().trim().min(10).max(2000).optional(),
    // Facebook does not always name the account or the number: we then look them up.
    wabaId: metaId.optional(),
    phoneNumberId: metaId.optional(),
    // Second step, after the user picked one of several numbers.
    resumeToken: z.string().max(5000).optional(),
    // The popup connected a number that stays on the WhatsApp Business app.
    onBusinessApp: z.boolean().default(false),
    // Optional: the number's existing two-step PIN. Otherwise we set a new one.
    pin: z.string().trim().regex(/^\d{6}$/, 'The PIN is 6 digits.').optional(),
  })
  .refine((v) => !!v.code !== !!v.resumeToken, 'Send either the code or the resume token.')
  .refine((v) => !v.resumeToken || (v.wabaId && v.phoneNumberId), 'Choose a number.');

/** What the Facebook popup said when it failed; nothing reached the server otherwise. */
const signupErrorSchema = z.object({
  message: z.string().trim().min(1).max(500),
  code: z.string().trim().max(50).optional(),
  sessionId: z.string().trim().max(200).optional(),
  step: z.string().trim().max(100).optional(),
});

const registerSchema = z.object({ pin: z.string().trim().regex(/^\d{6}$/, 'The PIN is 6 digits.') });

const simulateSchema = z.object({
  from: z.string().trim().min(5),
  text: z.string().trim().min(1).max(4096),
  profileName: z.string().trim().max(100).optional(),
});

/** Mounted at /api/workspaces/:workspaceId/whatsapp (workspace already loaded). */
export const connectionRouter = Router({ mergeParams: true });

connectionRouter.get('/connection', requirePermission('workspace:read'), async (req, res) => {
  const conn = await getConnection(req.workspace!._id);
  res.json({
    connection: conn ? toPublicConnection(conn) : null,
    sandbox: env.WHATSAPP_PROVIDER === 'sandbox',
    // "Connect WhatsApp with Facebook" needs the Meta App ID + Embedded Signup configuration id.
    embeddedSignup:
      env.WHATSAPP_PROVIDER === 'meta' && env.META_APP_ID && env.META_ES_CONFIG_ID
        ? { enabled: true, appId: env.META_APP_ID, configId: env.META_ES_CONFIG_ID, graphVersion: env.META_GRAPH_VERSION }
        : { enabled: false },
  });
});

/**
 * Embedded Signup finished in the browser: exchange the code (valid a few minutes, once) for the
 * business's token, verify + subscribe like a manual connect, then register the number.
 */
connectionRouter.post('/connection/embedded-signup', requirePermission('provider:manage'), async (req, res) => {
  const input = parse(embeddedSignupSchema, req.body);
  const workspace = req.workspace!;
  let accessToken: string;
  let onBusinessApp = input.onBusinessApp;
  if (input.resumeToken) ({ accessToken, onBusinessApp } = readResumeToken(workspace, input.resumeToken));
  else {
    accessToken = await signupStep(req, 'exchange_code', {}, 'Facebook sign-in expired or was already used. Click "Connect WhatsApp with Facebook" again', () => whatsappProvider().exchangeSignupCode(input.code!));
  }

  let wabaId = input.wabaId;
  let phoneNumberId = input.phoneNumberId;
  if (!wabaId || !phoneNumberId) {
    const numbers = await signupStep(req, 'find_number', { wabaId }, 'Could not read your WhatsApp numbers from Meta', () => findSignupNumbers(workspace, accessToken, wabaId));
    if (numbers.length > 1) return void res.json({ connection: null, choices: numbers, resumeToken: resumeTokenFor(workspace, { accessToken, onBusinessApp }) });
    ({ wabaId, phoneNumberId } = numbers[0]!);
  }

  const ids = { wabaId, phoneNumberId };
  const creds = { ...ids, accessToken };
  onBusinessApp = (await whatsappProvider().isOnBusinessApp(creds)) ?? onBusinessApp;
  const conn = await signupStep(req, 'connect', ids, 'Could not connect this number', () => connectWhatsApp(workspace, req.user!, { ...creds, connectedVia: 'embedded_signup', onBusinessApp }));

  await requestSync(workspace._id, 'connect');

  // Register for Cloud API. A number that already has two-step verification needs its existing PIN:
  // the one typed in, else the one we registered it with before (it survives Disconnect), else a new one.
  // A number on the WhatsApp Business app is left alone: registering would take it off the phone.
  let warning: string | null = null;
  let newPin: string | null = null;
  if (!onBusinessApp) {
    const saved = input.pin ? null : await savedRegistrationPin(conn.phoneNumberId);
    const pin = input.pin ?? saved ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
    try {
      await registerNumber((await getConnection(workspace._id, true))!, pin);
      if (!input.pin && !saved) newPin = pin;
    } catch (err) {
      const message = (err as Error).message;
      warning = `${message}. If this number already has a two-step verification PIN, enter it below and click "Register number".`;
      await logSignupFailure(req, 'register', { message, ...ids });
    }
  }

  await audit(req, {
    workspaceId: workspace._id,
    action: 'whatsapp.connected',
    targetType: 'connection',
    targetId: conn.id,
    metadata: { via: 'embedded_signup', phoneNumberId: conn.phoneNumberId, displayPhoneNumber: conn.displayPhoneNumber, registered: !warning, onBusinessApp },
  });
  const [fresh, otherApps] = await Promise.all([getConnection(workspace._id), whatsappProvider().listOtherApps(creds)]);
  // A PIN we generated is shown once so the business can keep it (Meta asks for it to move the number later).
  res.json({ connection: toPublicConnection(fresh!), warning, pin: newPin, otherApps });
});

connectionRouter.post('/connection/signup-error', requirePermission('provider:manage'), async (req, res) => {
  await logSignupFailure(req, 'facebook_popup', parse(signupErrorSchema, req.body));
  res.status(204).end();
});

connectionRouter.post('/connection/register', requirePermission('provider:manage'), async (req, res) => {
  const { pin } = parse(registerSchema, req.body);
  const conn = await getConnection(req.workspace!._id, true);
  if (!conn) throw notFound('No WhatsApp number is connected.');
  if (conn.onBusinessApp) throw new AppError(400, 'ON_BUSINESS_APP', 'This number is used in the WhatsApp Business app and is already registered.');
  const updated = await registerNumber(conn, pin);
  await audit(req, { workspaceId: req.workspace!._id, action: 'whatsapp.number_registered', targetType: 'connection', targetId: conn.id });
  res.json({ connection: toPublicConnection(updated) });
});

connectionRouter.put('/connection', requirePermission('provider:manage'), async (req, res) => {
  const input = parse(connectSchema, req.body);
  const conn = await connectWhatsApp(req.workspace!, req.user!, input);
  await requestSync(req.workspace!._id, 'connect');
  await audit(req, {
    workspaceId: req.workspace!._id,
    action: 'whatsapp.connected',
    targetType: 'connection',
    targetId: conn.id,
    metadata: { phoneNumberId: conn.phoneNumberId, displayPhoneNumber: conn.displayPhoneNumber },
  });
  res.json({ connection: toPublicConnection(conn) });
});

connectionRouter.post('/connection/refresh', requirePermission('provider:manage'), async (req, res) => {
  const conn = await getConnection(req.workspace!._id, true);
  if (!conn) throw notFound('No WhatsApp number is connected.');
  res.json({ connection: toPublicConnection(await refreshConnection(conn)) });
});

connectionRouter.delete('/connection', requirePermission('provider:manage'), async (req, res) => {
  const workspace = req.workspace!;
  const conn = await getConnection(workspace._id);
  if (!conn) throw notFound('No WhatsApp number is connected.');

  await ProviderConnection.deleteOne({ _id: conn._id, workspaceId: workspace._id });
  if (workspace.status === 'active') {
    workspace.status = 'setup';
    await workspace.save();
  }
  await audit(req, {
    workspaceId: workspace._id,
    action: 'whatsapp.disconnected',
    targetType: 'connection',
    targetId: conn.id,
    metadata: { phoneNumberId: conn.phoneNumberId, displayPhoneNumber: conn.displayPhoneNumber },
  });
  res.status(204).end();
});

/**
 * Development aid: inject an inbound customer message without Meta (e.g. to open
 * the 24h window or test flows). Disabled in production.
 */
connectionRouter.post('/simulate-inbound', requirePermission('provider:manage'), async (req, res) => {
  if (isProd) throw notFound();
  const input = parse(simulateSchema, req.body);
  const conn = await getConnection(req.workspace!._id);
  if (!conn) throw new AppError(409, 'WHATSAPP_NOT_CONNECTED', 'Connect a WhatsApp number first.');
  const phone = normalizePhone(input.from, req.workspace!.country);
  if (!phone) throw new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { from: ['Enter a valid phone number.'] });

  await processEvents([
    {
      kind: 'message',
      phoneNumberId: conn.phoneNumberId,
      providerMessageId: `wamid.simulated.${Date.now()}`,
      from: phone.slice(1),
      profileName: input.profileName ?? null,
      timestamp: new Date(),
      type: 'text',
      content: { text: input.text },
    },
  ]);
  res.status(202).json({ ok: true });
});
