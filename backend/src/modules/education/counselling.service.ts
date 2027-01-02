import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { FeePayment } from '../fees/fees.model.js';
import { RmCall, RmEmployee } from '../rmdialer/rm.model.js';
import { daysBetween } from '../reminders/schedule.js';
import { can, seesOwnOnly } from '../roles.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { branchLimit, has, namesOf, roleOf, today } from './access.js';
import { pct, span, type Period } from './dashboard.service.js';
import { Enquiry } from './education.model.js';
import { DEMO_STATUSES } from './enquiry.service.js';

const median = (v: number[]) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
};
const CAP = 20_000;

/**
 * The work of each counsellor in a period. Enquiries, demos, admissions and fees are of enquiries made in the
 * period (the same cohort everywhere); calls and follow-ups are what happened in it. Someone who works on
 * their own list gets only themselves.
 */
export async function counsellorWork(req: Request, p: Period, branch: Record<string, unknown> = {}) {
  const workspaceId = req.workspace!._id;
  const tz = req.workspace!.timezone;
  const own = seesOwnOnly(roleOf(req));
  const me = req.user!._id;
  const at = span(p, tz);
  const now = new Date();
  const money = has(req, 'finance:view');
  const members = await WorkspaceMember.find({ workspaceId, ...(own ? { userId: me } : {}) }).select('userId role allowed').lean();
  const [employees, enquiries, openNow] = await Promise.all([
    RmEmployee.find({ workspaceId, userId: own ? me : { $ne: null } }).select('rmUserId userId').lean(),
    Enquiry.find({ ...branchLimit(req), workspaceId, $and: [{ archivedAt: null }, branch], createdAt: at, ownerId: own ? me : { $ne: null } }).select('ownerId contactId status studentId createdAt').limit(CAP).lean(),
    Enquiry.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { ...branchLimit(req), workspaceId, $and: [{ archivedAt: null }, branch], status: 'open', ownerId: own ? me : { $ne: null } } }, { $group: { _id: '$ownerId', n: { $sum: 1 } } }]),
  ]);
  const userOf = new Map(employees.map((e) => [e.rmUserId, String(e.userId)]));
  const contactIds = enquiries.map((e) => e.contactId);
  const [calls, followUps, firstCalls, demos, paid] = await Promise.all([
    RmCall.aggregate<{ _id: { who: string; outcome: string | null }; n: number; connected: number; talk: number }>([{ $match: { workspaceId, callAt: at, 'employee.id': { $in: [...userOf.keys()] } } }, { $group: { _id: { who: '$employee.id', outcome: '$outcome' }, n: { $sum: 1 }, connected: { $sum: { $cond: ['$connected', 1, 0] } }, talk: { $sum: '$durationSeconds' } } }]),
    FollowUp.aggregate<{ _id: Types.ObjectId; due: number; done: number; late: number; open: number }>([
      { $match: { workspaceId, assigneeId: own ? me : { $ne: null }, $or: [{ dueAt: at }, { status: 'open' }] } },
      { $group: { _id: '$assigneeId', due: { $sum: { $cond: [{ $and: [{ $gte: ['$dueAt', at.$gte] }, { $lt: ['$dueAt', at.$lt] }] }, 1, 0] } }, done: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'done'] }, { $gte: ['$dueAt', at.$gte] }, { $lt: ['$dueAt', at.$lt] }] }, 1, 0] } }, open: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } }, late: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'open'] }, { $lt: ['$dueAt', now] }] }, 1, 0] } } } },
    ]),
    RmCall.aggregate<{ _id: Types.ObjectId; at: Date[] }>([{ $match: { workspaceId, contactId: { $in: contactIds }, callType: 'outgoing', callAt: { $gte: at.$gte } } }, { $sort: { callAt: 1 } }, { $group: { _id: '$contactId', at: { $push: '$callAt' } } }]),
    Appointment.find({ workspaceId, contactId: { $in: contactIds }, status: { $in: [...DEMO_STATUSES] }, createdAt: { $gte: at.$gte } }).select('contactId createdAt').lean(),
    money ? FeePayment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectId: { $in: enquiries.map((e) => e.studentId).filter((s): s is Types.ObjectId => !!s) } } }, { $group: { _id: '$subjectId', n: { $sum: { $cond: [{ $eq: ['$type', 'payment'] }, '$amount', { $multiply: ['$amount', -1] }] } } } }]) : [],
  ]);
  const ids = new Set([...members.filter((m) => can(m, 'students:manage') && (own || ['counsellor', 'admission_manager'].includes(m.role))).map((m) => String(m.userId)), ...enquiries.map((e) => String(e.ownerId)), ...calls.map((c) => userOf.get(c._id.who)!), ...openNow.map((o) => String(o._id))]);
  if (own) ids.add(String(me));
  const names = await namesOf([...members.map((m) => m.userId), ...enquiries.map((e) => e.ownerId), ...openNow.map((o) => o._id)]);
  const firstOf = new Map(firstCalls.map((c) => [String(c._id), c.at]));
  const paidOf = new Map(paid.map((x) => [String(x._id), x.n]));
  const days = daysBetween(p.from, p.to < today(req) ? p.to : today(req)) + 1;
  const rows = [...ids].map((id) => {
    const mine = enquiries.filter((e) => String(e.ownerId) === id);
    const called = calls.filter((c) => userOf.get(c._id.who) === id);
    const sum = (k: 'n' | 'connected' | 'talk') => called.reduce((n, c) => n + c[k], 0);
    const outcome = (...keys: string[]) => called.filter((c) => keys.includes(c._id.outcome ?? '')).reduce((n, c) => n + c.n, 0);
    const f = followUps.find((x) => String(x._id) === id);
    const waits = mine.flatMap((e) => {
      const first = firstOf.get(String(e.contactId))?.find((t) => t >= e.createdAt);
      return first ? [(first.getTime() - e.createdAt.getTime()) / 60_000] : [];
    });
    const admitted = mine.filter((e) => e.status === 'admitted').length;
    return {
      id,
      name: names.get(id) ?? 'Former member',
      enquiries: mine.length,
      open: openNow.find((o) => String(o._id) === id)?.n ?? 0,
      calls: sum('n'),
      callsPerDay: Math.round((sum('n') / days) * 10) / 10,
      connected: sum('connected'),
      averageSeconds: sum('connected') ? Math.round(sum('talk') / sum('connected')) : 0,
      noResult: called.filter((c) => !c._id.outcome).reduce((n, c) => n + c.n, 0),
      interested: outcome('interested', 'demo_required', 'fees_issue', 'admission_confirmed', 'converted'),
      notInterested: outcome('not_interested', 'do_not_call'),
      /** Half of the enquiries that were called were called within this many minutes. */
      responseMinutes: median(waits),
      neverCalled: mine.filter((e) => e.status === 'open' && !firstOf.get(String(e.contactId))?.some((t) => t >= e.createdAt)).length,
      followUps: f?.due ?? 0,
      followUpsDone: f?.done ?? 0,
      followUpRate: f?.due ? pct(f.done, f.due) : null,
      followUpsOpen: f?.open ?? 0,
      followUpsLate: f?.late ?? 0,
      demos: mine.filter((e) => demos.some((d) => d.contactId.equals(e.contactId) && d.createdAt >= e.createdAt)).length,
      admissions: admitted,
      lost: mine.filter((e) => e.status === 'lost').length,
      conversion: mine.length ? pct(admitted, mine.length) : null,
      /** Fees received so far from the students of these enquiries, minus refunds. */
      revenue: money ? [...new Set(mine.map((e) => String(e.studentId ?? '')).filter(Boolean))].reduce((n, s) => n + (paidOf.get(s) ?? 0), 0) : null,
      rank: 0,
    };
  });
  rows.sort((a, b) => b.admissions - a.admissions || (b.conversion ?? -1) - (a.conversion ?? -1) || b.connected - a.connected || a.name.localeCompare(b.name));
  rows.forEach((r, i) => (r.rank = i + 1));
  return rows;
}
