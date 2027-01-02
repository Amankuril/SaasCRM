import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { getMailer } from '../../lib/mailer.js';
import { FollowUp } from '../audience/followUp.model.js';
import { getEntitlements } from '../billing/billing.service.js';
import { escapeHtml, ownerEmails } from '../collections/reminders.service.js';
import { isQuiet, localMinutes } from '../collections/timing.js';
import { Contact } from '../contacts/contact.model.js';
import { attendancePct } from '../education/attendance.service.js';
import { ANNOUNCED, Attendance, Batch, Enrolment, Student, Test } from '../education/education.model.js';
import { dayIn } from '../fees/fees.service.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { addDays } from '../reminders/schedule.js';
import { Workspace, instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { eventReminders, examReminders, homeworkReminders, libraryReminders } from './schoolDay.service.js';
import { claim, end, messageKey } from './log.js';
import { quietOf } from './leads.service.js';
import { AutomationLog, PanelAutomation, type PanelAutomationDoc } from './panelAutomation.model.js';

/** Days in a row each student was absent, up to and including `day`. A day with another class attended is not an absence; leave is passed over. */
export async function absentDays(workspaceId: Types.ObjectId, studentIds: Types.ObjectId[], day: string): Promise<Map<string, string[]>> {
  const rows = await Attendance.aggregate<{ _id: { s: Types.ObjectId; day: string }; all: string[] }>([
    { $match: { workspaceId, 'marks.studentId': { $in: studentIds }, day: { $lte: day, $gte: addDays(day, -60) } } },
    { $unwind: '$marks' },
    { $match: { 'marks.studentId': { $in: studentIds }, 'marks.status': { $ne: 'leave' } } },
    { $group: { _id: { s: '$marks.studentId', day: '$day' }, all: { $addToSet: '$marks.status' } } },
    { $sort: { '_id.day': -1 } },
  ]);
  const out = new Map<string, string[]>();
  const over = new Set<string>();
  for (const r of rows) {
    const s = String(r._id.s);
    if (over.has(s)) continue;
    if (r.all.some((x) => x !== 'absent')) over.add(s);
    else out.set(s, [...(out.get(s) ?? []), r._id.day]);
  }
  return out;
}

/** After attendance was saved: somebody absent for days in a row becomes a call for the team. Once for each such stretch. */
export async function checkAbsences(ws: WorkspaceDoc, studentIds: Types.ObjectId[], day: string): Promise<void> {
  try {
    const workspaceId = ws._id;
    const s = await PanelAutomation.findOne({ workspaceId, 'students.absence.enabled': true }).lean();
    if (!s) return;
    const need = s.students?.absence?.days ?? 3;
    const runs = await absentDays(workspaceId, studentIds, day);
    for (const student of await Student.find({ workspaceId, _id: { $in: studentIds }, status: 'active' }).select('name contactId').lean()) {
      const days = runs.get(String(student._id)) ?? [];
      if (days.length < need) continue;
      const l = await claim(workspaceId, 'absence', `absence:${String(student._id)}:${days.at(-1)}`, student.contactId);
      if (!l) continue;
      const contact = await Contact.findOne({ _id: student.contactId, workspaceId }).select('ownerId').lean();
      if (!contact) {
        await end(l, 'skipped', 'The parent has no contact.');
        continue;
      }
      await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: new Date(), note: `Call the parent of ${student.name}: absent ${days.length} days in a row`, assigneeId: contact.ownerId ?? null, source: 'automation' });
      await end(l, 'done', `${student.name}: absent ${days.length} days in a row`);
    }
  } catch (err) {
    // Attendance is saved either way.
    logger.error({ err, workspaceId: ws.id as string }, 'Absence check failed');
  }
}

/** Running batches whose regular classes of a month were not all marked. Their report would be wrong, so it waits. */
export async function unmarkedClasses(ws: WorkspaceDoc, month: string): Promise<{ batchId: string; name: string; missing: number }[]> {
  const workspaceId = ws._id;
  const working = instituteOf(ws).workingDays;
  const last = addDays(`${nextMonth(month)}-01`, -1);
  const batches = await Batch.find({ workspaceId, startDate: { $lte: last }, $or: [{ endDate: null }, { endDate: { $gte: `${month}-01` } }], 'slots.0': { $exists: true } }).select('name slots startDate endDate').lean();
  const taken = await Attendance.find({ workspaceId, batchId: { $in: batches.map((b) => b._id) }, day: { $gte: `${month}-01`, $lte: last } }).select('batchId day').lean();
  const have = new Set(taken.map((t) => `${String(t.batchId)}:${t.day}`));
  return batches.flatMap((b) => {
    // A batch nobody takes attendance for is not "incomplete": it has no attendance to report.
    if (!taken.some((t) => t.batchId.equals(b._id))) return [];
    let missing = 0;
    for (let d = b.startDate > `${month}-01` ? b.startDate : `${month}-01`; d <= last && (!b.endDate || d <= b.endDate); d = addDays(d, 1)) {
      const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (working.includes(weekday) && b.slots.some((s) => s.day === weekday) && !have.has(`${String(b._id)}:${d}`)) missing++;
    }
    return missing ? [{ batchId: String(b._id), name: b.name, missing }] : [];
  });
}
const nextMonth = (m: string) => (m.endsWith('-12') ? `${Number(m.slice(0, 4)) + 1}-01` : `${m.slice(0, 5)}${String(Number(m.slice(5)) + 1).padStart(2, '0')}`);
const monthLabel = (m: string) => new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));

/** Days after the 1st on which a report that had to wait is still tried. */
const REPORT_DAYS = 10;

async function monthlyReports(ws: WorkspaceDoc, today: string): Promise<void> {
  if (Number(today.slice(8)) > REPORT_DAYS) return;
  const workspaceId = ws._id;
  const month = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const [from, to] = [`${month}-01`, addDays(`${today.slice(0, 7)}-01`, -1)];
  const open = await unmarkedClasses(ws, month);
  const held = new Set(open.map((b) => b.batchId));
  if (open.length) {
    const l = await claim(workspaceId, 'monthly_report', `report-hold:${month}`);
    if (l) {
      const text = `The monthly reports of these batches for ${monthLabel(month)} are on hold, because attendance is missing:\n${open.map((b) => `${b.name}: ${b.missing} ${b.missing === 1 ? 'class' : 'classes'}`).join('\n')}\n\nMark them and the reports go out by themselves, until the ${REPORT_DAYS}th.`;
      for (const to of await ownerEmails(workspaceId)) await getMailer().send({ to, subject: `${ws.name}: monthly reports are waiting`, text, html: `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>` }).catch((err: unknown) => logger.warn({ err }, 'Report hold email failed'));
      await end(l, 'done', `On hold, attendance is missing: ${open.map((b) => b.name).join(', ')}`);
    }
  }
  const enrolments = await Enrolment.find({ workspaceId, startedOn: { $lte: to }, $or: [{ endedOn: null }, { endedOn: { $gte: from } }] }).select('studentId batchId').lean();
  const waiting = new Set(enrolments.filter((e) => held.has(String(e.batchId))).map((e) => String(e.studentId)));
  const sent = new Set((await AutomationLog.find({ workspaceId, key: new RegExp(`^report:[a-f0-9]{24}:${month}$`) }).select('key').lean()).map((l) => l.key.split(':')[1]!));
  const ids = [...new Map(enrolments.map((e) => [String(e.studentId), e.studentId])).values()].filter((i) => !waiting.has(String(i)) && !sent.has(String(i)));
  const [pct, tests] = await Promise.all([attendancePct(workspaceId, ids, { from, to }), Test.find({ ...ANNOUNCED, workspaceId, day: { $gte: from, $lte: to }, 'results.studentId': { $in: ids } }).select('maxMarks results held').lean()]);
  for await (const student of Student.find({ workspaceId, _id: { $in: ids }, status: 'active' }).select('name contactId').lean().cursor()) {
    const id = String(student._id);
    const scores = tests.filter((t) => !t.held?.some((h) => String(h) === id)).flatMap((t) => t.results.filter((r) => String(r.studentId) === id && typeof r.marks === 'number').map((r) => (r.marks! / t.maxMarks) * 100));
    // Nothing on record: an empty report says nothing.
    if (!pct.has(id) && !scores.length) continue;
    const l = await claim(workspaceId, 'monthly_report', `report:${id}:${month}`, student.contactId);
    if (!l) continue;
    const values = { student: student.name, month: monthLabel(month), attendance: pct.has(id) ? `${pct.get(id)}%` : 'not marked', tests: scores.length ? `${scores.length} written, average ${Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)}%` : 'none this month', business: ws.name };
    const r = await sendPanelMessage(ws, await Contact.findOne({ _id: student.contactId, workspaceId }), 'monthly_report', values, messageKey(l));
    await end(l, r.sent ? 'done' : 'skipped', r.sent ? `${student.name}, ${monthLabel(month)}` : `${student.name}: ${r.reason}`, r.sent);
  }
}

async function lowAttendanceWarnings(ws: WorkspaceDoc, below: number, today: string): Promise<void> {
  const workspaceId = ws._id;
  const ids = await Enrolment.distinct('studentId', { workspaceId, status: 'active', batchId: { $ne: null } });
  const pct = await attendancePct(workspaceId, ids, { from: addDays(today, -30) }, 5);
  for (const student of await Student.find({ workspaceId, _id: { $in: ids.filter((i) => (pct.get(String(i)) ?? 100) < below) }, status: 'active' }).select('name contactId').lean()) {
    // Once a month is enough for the same student.
    const l = await claim(workspaceId, 'low_attendance', `low:${String(student._id)}:${today.slice(0, 7)}`, student.contactId);
    if (!l) continue;
    const percent = `${pct.get(String(student._id))}%`;
    const r = await sendPanelMessage(ws, await Contact.findOne({ _id: student.contactId, workspaceId }), 'low_attendance', { student: student.name, percent, business: ws.name }, messageKey(l));
    await end(l, r.sent ? 'done' : 'skipped', r.sent ? `${student.name}: ${percent}` : `${student.name}: ${r.reason}`, r.sent);
  }
}

async function birthdays(ws: WorkspaceDoc, today: string): Promise<void> {
  const workspaceId = ws._id;
  // 29 February is kept on the 28th in other years.
  const leap = today.endsWith('-02-28') && !addDays(today, 1).endsWith('-02-29');
  for (const student of await Student.find({ workspaceId, status: 'active', archivedAt: null, birthDate: new RegExp(`-(${today.slice(5)}${leap ? '|02-29' : ''})$`) }).select('name contactId').lean()) {
    const l = await claim(workspaceId, 'birthday', `birthday:${String(student._id)}:${today.slice(0, 4)}`, student.contactId);
    if (!l) continue;
    const r = await sendPanelMessage(ws, await Contact.findOne({ _id: student.contactId, workspaceId }), 'birthday', { student: student.name, business: ws.name }, messageKey(l));
    await end(l, r.sent ? 'done' : 'skipped', r.sent ? student.name : `${student.name}: ${r.reason}`, r.sent);
  }
}

/** Not before this, whatever the quiet hours say: nobody wants a report at breakfast. */
const FROM = 9 * 60;

async function round(s: PanelAutomationDoc, now: Date): Promise<void> {
  const ws = await Workspace.findById(s.workspaceId);
  if (!ws || ws.panel !== 'education' || ws.status === 'suspended') return;
  const today = dayIn(ws.timezone, now);
  if (s.students?.doneOn === today || localMinutes(now, ws.timezone) < FROM || isQuiet(now, ws.timezone, quietOf(s)) || !(await getEntitlements(ws._id)).access) return;
  if (s.students?.birthday?.enabled) await birthdays(ws, today);
  if (s.students?.low?.enabled) await lowAttendanceWarnings(ws, s.students.low.below, today);
  if (s.students?.homework?.enabled) await homeworkReminders(ws, today);
  if (s.students?.exam?.enabled) await examReminders(ws, today);
  if (s.students?.event?.enabled) await eventReminders(ws, today);
  if (s.students?.library?.enabled) await libraryReminders(ws, today);
  if (s.students?.report?.enabled) await monthlyReports(ws, today);
  // Last: after a crash the round starts again, and the log keeps anybody from hearing it twice.
  await PanelAutomation.updateOne({ workspaceId: ws._id }, { $set: { 'students.doneOn': today } });
}

/** What the daily round does. Switching one on lets today's round run again. */
export const DAILY = ['birthday', 'low', 'report', 'homework', 'exam', 'event', 'library'] as const;
/** Every minute: once a day for each institute, in its own morning. */
export async function studentAutomationTick(now = new Date()): Promise<void> {
  const all = await PanelAutomation.find({ $or: DAILY.map((k) => ({ [`students.${k}.enabled`]: true })) }).setOptions({ skipTenantScope: true });
  for (const s of all) await round(s, now).catch((err: unknown) => logger.error({ err, workspaceId: String(s.workspaceId) }, 'Student automations failed'));
}
