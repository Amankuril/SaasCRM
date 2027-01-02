import type { Types } from 'mongoose';
import { tellFamilies, type Told } from '../education/notify.service.js';
import { dayLabel } from '../fees/fees.service.js';
import { daysBetween } from '../reminders/schedule.js';
import { instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Book, HostelRoom, HostelStay, Loan, Rider, TransportRoute, Vehicle, type LoanDoc } from './services.model.js';

/** What a late book costs on a day. */
export const fineOf = (dueOn: string, day: string, perDay: number): number => (day > dueOn ? daysBetween(dueOn, day) * perDay : 0);

export async function remindLoan(ws: WorkspaceDoc, l: LoanDoc, day: string): Promise<Told> {
  const book = await Book.findOne({ _id: l.bookId, workspaceId: ws._id }).select('title').lean();
  const r = await tellFamilies(ws, [l.studentId], 'library_due', (s) => ({ student: s.name, title: book?.title ?? 'a book', date: dayLabel(l.dueOn) }), () => `library:${l.id as string}:${day}`);
  if (r.sent) await Loan.updateOne({ _id: l._id, workspaceId: ws._id }, { $set: { remindedOn: day } });
  return r;
}

/** What a family sees in the portal: seat, books and bed of one student. Services that are off are left out. */
export async function servicesOf(ws: WorkspaceDoc, studentId: Types.ObjectId, day: string) {
  const on = instituteOf(ws).services;
  const workspaceId = ws._id;
  const live = { workspaceId, studentId, liveKey: { $type: 'string' as const } };
  const [rider, loans, stay] = await Promise.all([on.transport ? Rider.findOne(live).lean() : null, on.library ? Loan.find({ workspaceId, studentId, returnedOn: null }).sort({ dueOn: 1 }).lean() : [], on.hostel ? HostelStay.findOne(live).lean() : null]);
  const [route, books, room] = await Promise.all([rider ? TransportRoute.findOne({ _id: rider.routeId, workspaceId }).lean() : null, Book.find({ workspaceId, _id: { $in: loans.map((l) => l.bookId) } }).select('title author').lean(), stay ? HostelRoom.findOne({ _id: stay.roomId, workspaceId }).lean() : null]);
  const vehicle = route?.vehicleId ? await Vehicle.findOne({ _id: route.vehicleId, workspaceId }).lean() : null;
  const stop = route?.stops.find((s) => s._id.equals(rider!.stopId));
  const { finePerDay } = instituteOf(ws).library;
  return {
    transport: route
      ? { route: route.name, stop: stop?.name ?? '', pickup: stop?.pickup ?? null, drop: stop?.drop ?? null, vehicle: vehicle?.number ?? null, driver: vehicle?.driverName ?? '', driverPhone: vehicle?.driverPhone ?? null, notices: route.notices.filter((n) => n.at.getTime() > Date.now() - 60 * 86_400_000).reverse().slice(0, 10).map((n) => ({ at: n.at, text: n.text })) }
      : null,
    books: loans.map((l) => {
      const b = books.find((x) => x._id.equals(l.bookId));
      return { title: b?.title ?? '', author: b?.author ?? '', dueOn: l.dueOn, late: l.dueOn < day, fine: fineOf(l.dueOn, day, finePerDay) };
    }),
    hostel: room ? { room: room.name, block: room.block, from: stay!.from } : null,
  };
}
