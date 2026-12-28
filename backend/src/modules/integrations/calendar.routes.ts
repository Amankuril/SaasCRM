import { Router } from 'express';
import { z } from 'zod';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { CalendarBusy, CalendarConnection, type CalendarConnectionDoc } from './calendar.model.js';
import { pullCalendar } from './calendarPull.service.js';
import { calendarToken, syncAppointment } from './calendar.service.js';
import { calendarClient } from './googleCalendar.js';
import { CALENDAR_SCOPES, SheetAccessError, encodeState, googleAuthUrl, googleOAuthConfigured } from './googleSheets.js';
import { GoogleAccount } from './sheets.model.js';

/** Mounted at /api/workspaces/:workspaceId/integrations/google-calendar. */
export const calendarRouter = Router({ mergeParams: true });

async function serialize(conn: CalendarConnectionDoc | null) {
  if (!conn) return null;
  const account = await GoogleAccount.findOne({ _id: conn.googleAccountId, workspaceId: conn.workspaceId }).select('email').lean();
  return {
    email: account?.email ?? null,
    calendarId: conn.calendarId,
    calendarName: conn.calendarName,
    reminderMinutes: conn.reminderMinutes,
    whatsappReminder: {
      enabled: conn.whatsappReminder?.enabled ?? false,
      minutesBefore: conn.whatsappReminder?.minutesBefore ?? 30,
      templateId: conn.whatsappReminder?.templateId?.toString() ?? null,
    },
    blockBusy: conn.blockBusy,
    inviteCustomers: conn.inviteCustomers,
    lastPulledAt: conn.lastPulledAt,
    lastError: conn.lastError,
    lastSyncedAt: conn.lastSyncedAt,
    connectedAt: conn.createdAt,
  };
}

/** Google errors as API errors the UI can show as they are. */
const asAppError = (err: unknown) => (err instanceof SheetAccessError ? new AppError(err.code === 'GOOGLE_AUTH' ? 409 : 502, err.code, err.message) : err);

calendarRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const conn = await CalendarConnection.findOne({ workspaceId: req.workspace!._id });
  res.json({ configured: googleOAuthConfigured(), connection: await serialize(conn) });
});

calendarRouter.get('/auth-url', requirePermission('workspace:update'), async (req, res) => {
  if (!googleOAuthConfigured()) throw conflict('GOOGLE_NOT_CONFIGURED', 'Google sign-in is not set up on this server yet. Ask your administrator to add the Google OAuth keys.');
  const state = encodeState({ workspaceId: req.workspace!.id as string, userId: req.user!.id as string, campaignId: '', purpose: 'calendar' });
  res.json({ url: googleAuthUrl(state, CALENDAR_SCOPES) });
});

calendarRouter.get('/calendars', requirePermission('workspace:read'), async (req, res) => {
  const conn = await CalendarConnection.findOne({ workspaceId: req.workspace!._id });
  if (!conn) throw notFound('Google Calendar is not connected.');
  try {
    res.json({ calendars: await calendarClient().calendars(await calendarToken(conn)) });
  } catch (err) {
    throw asAppError(err);
  }
});

const settingsSchema = z.object({
  calendarId: z.string().trim().min(1).max(300),
  calendarName: z.string().trim().max(300),
  reminderMinutes: z.array(z.number().int().min(0).max(7 * 24 * 60)).max(5),
  blockBusy: z.boolean(),
  inviteCustomers: z.boolean(),
  whatsappReminder: z.object({
    enabled: z.boolean(),
    minutesBefore: z.number().int().min(5).max(7 * 24 * 60),
    templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable(),
  }),
});

calendarRouter.patch('/', requirePermission('workspace:update'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const conn = await CalendarConnection.findOne({ workspaceId });
  if (!conn) throw notFound('Google Calendar is not connected.');
  const input = parse(settingsSchema.partial(), req.body);
  if (input.whatsappReminder?.templateId && !(await MessageTemplate.exists({ _id: input.whatsappReminder.templateId, workspaceId, status: 'APPROVED' }))) {
    throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { 'whatsappReminder.templateId': ['Choose an approved template.'] });
  }
  const moved = input.calendarId !== undefined && input.calendarId !== conn.calendarId;
  conn.set(input);
  if (moved) conn.set({ syncToken: null, lastPulledAt: null, fullPullAt: null });
  await conn.save();
  // A new calendar starts clean: upcoming appointments are created there.
  if (moved) await Appointment.updateMany({ workspaceId, startAt: { $gte: new Date() } }, { googleEventId: null, googleStartAt: null, googleEndAt: null });
  if (moved) await CalendarBusy.deleteMany({ workspaceId });
  res.json({ connection: await serialize(conn) });
});

/** Pushes every upcoming appointment to the calendar (after connecting or switching calendars). */
calendarRouter.post('/sync', requirePermission('workspace:update'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const conn = await CalendarConnection.findOne({ workspaceId });
  if (!conn) throw notFound('Google Calendar is not connected.');
  await pullCalendar(conn);
  const upcoming = await Appointment.find({ workspaceId, startAt: { $gte: new Date() }, status: { $in: ['scheduled', 'confirmed'] } }).select('_id').limit(500).lean();
  for (const a of upcoming) await syncAppointment(workspaceId, a._id);
  const failed = await Appointment.countDocuments({ workspaceId, _id: { $in: upcoming.map((a) => a._id) }, calendarError: { $ne: null } });
  const fresh = await CalendarConnection.findOne({ workspaceId });
  res.json({ synced: upcoming.length - failed, failed, connection: await serialize(fresh) });
});

/** Disconnect: stops syncing. Events already in Google Calendar stay there. */
calendarRouter.delete('/', requirePermission('workspace:update'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  await CalendarConnection.deleteOne({ workspaceId });
  await CalendarBusy.deleteMany({ workspaceId });
  res.status(204).end();
});
