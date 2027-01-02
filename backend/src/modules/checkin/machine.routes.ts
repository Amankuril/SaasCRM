import express, { Router, type Request, type Response } from 'express';
import { limit } from '../../lib/ipLimit.js';
import { logger } from '../../lib/logger.js';
import { Student } from '../education/education.model.js';
import { isRealDate, zonedToUtc } from '../reminders/schedule.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { Machine, type MachineDoc } from './checkin.model.js';
import { checkIn } from './checkin.service.js';

/**
 * Attendance machines in "push" (ADMS) mode call these fixed paths by themselves. They know no password, only their
 * serial number: a machine counts when somebody of the institute added that number.
 */
export const machineRouter = Router();
machineRouter.use(express.text({ type: () => true, limit: '2mb' }));
const text = (res: Response, body: string, status = 200) => void res.status(status).type('text/plain').send(body);

async function machine(req: Request): Promise<MachineDoc | null> {
  limit(req, 'machine', 3000);
  const serial = typeof req.query.SN === 'string' ? req.query.SN.trim().toUpperCase() : '';
  if (!/^[A-Z0-9_-]{5,40}$/.test(serial)) return null;
  // The serial number is all a machine sends, so this looks across institutes. It is unique.
  return Machine.findOneAndUpdate({ serial }, { $set: { lastSeenAt: new Date() } }, { new: true }).setOptions({ skipTenantScope: true });
}

/** First contact: how the machine should send. */
machineRouter.get('/cdata', async (req, res) => {
  const m = await machine(req);
  if (!m) return text(res, 'UNKNOWN DEVICE', 404);
  text(res, [`GET OPTION FROM: ${m.serial}`, 'ATTLOGStamp=None', 'OPERLOGStamp=9999', 'ATTPHOTOStamp=None', 'ErrorDelay=60', 'Delay=10', 'TransTimes=00:00;14:05', 'TransInterval=1', 'TransFlag=TransData AttLog', 'Realtime=1', 'Encrypt=None', ''].join('\n'));
});
/** One record a line: number, local time, kind, how it was checked, separated by tabs. */
machineRouter.post('/cdata', async (req, res) => {
  const m = await machine(req);
  // Not "OK": the machine keeps its records and sends them again once it was added here.
  if (!m) return text(res, 'UNKNOWN DEVICE', 404);
  const lines = typeof req.body === 'string' ? req.body.split(/\r?\n/).filter((l) => l.trim()) : [];
  if (String(req.query.table).toUpperCase() !== 'ATTLOG') return text(res, `OK: ${lines.length}`);
  const ws = await Workspace.findById(m.workspaceId);
  if (!ws) return text(res, 'UNKNOWN DEVICE', 404);
  const now = Date.now();
  const unknown = new Set<string>();
  const rows = lines.slice(0, 20_000).flatMap((line) => {
    const r = /^\s*(\d{1,9})\t(\d{4}-\d\d-\d\d) ([01]\d:[0-5]\d|2[0-3]:[0-5]\d):([0-5]\d)/.exec(line);
    if (!r || !isRealDate(r[2]!)) return [];
    const at = new Date(zonedToUtc(r[2]!, r[3]!, ws.timezone).getTime() + Number(r[4]) * 1000);
    // A machine with a wrong clock, or one that sends its whole past.
    return at.getTime() > now + 10 * 60_000 || at.getTime() < now - 31 * 86_400_000 ? [] : [{ number: Number(r[1]), at }];
  });
  const students = new Map((await Student.find({ workspaceId: ws._id, number: { $in: [...new Set(rows.map((r) => r.number))] }, status: 'active' }).select('name contactId number').lean()).map((s) => [s.number, s]));
  for (const r of rows) {
    const s = students.get(r.number);
    if (s) await checkIn(ws, s, r.at, 'machine', m.name);
    else unknown.add(String(r.number));
  }
  const last = rows.reduce((a, r) => Math.max(a, r.at.getTime()), m.lastPunchAt?.getTime() ?? 0);
  await Machine.updateOne({ _id: m._id, workspaceId: ws._id }, { $set: { ...(last ? { lastPunchAt: new Date(last) } : {}), unknown: [...new Set([...unknown, ...m.unknown])].filter((n) => !students.has(Number(n))).slice(0, 30) } });
  logger.info({ machine: String(m._id), records: rows.length, unknown: unknown.size }, 'attendance machine records');
  text(res, `OK: ${lines.length}`);
});
/** Machines ask for orders all the time. There are none. */
machineRouter.get(['/getrequest', '/ping'], async (req, res) => {
  text(res, (await machine(req)) ? 'OK' : 'UNKNOWN DEVICE');
});
machineRouter.post('/devicecmd', (_req, res) => text(res, 'OK'));
