import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarPlus, Check, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { whenIn } from '../../components/booking';
import { useToast } from '../../components/feedback';
import { Badge, Button, Card, EmptyState, LoadError, PageHeader, Select, Spinner, Tabs } from '../../components/ui';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { dayLabel } from '../fees/shared';
import { BookDialog } from './dialogs';
import { firstError, useClinic, type PatientRef, type SendResult } from './shared';

interface Row {
  visitId: string;
  patient: PatientRef;
  phone: string;
  doctor: string | null;
  day: string;
  nextVisit: string | null;
  overdue: boolean;
  bookedAt: string | null;
  messages: { key: string; at: string; by: string | null }[];
}
const SENT: Record<string, string> = { recall: 'Reminder', report_ready: 'Report ready', review: 'Review request' };

export function RecallPage() {
  const { base, key, home, tz, manage, refresh } = useClinic();
  const toast = useToast();
  const [tab, setTab] = useState<'due' | 'recent'>('due');
  const [days, setDays] = useState('7');
  const [booking, setBooking] = useState<PatientRef | null>(null);
  const q = useQuery({ queryKey: key('recall', days), queryFn: () => api.get<{ due: Row[]; recent: Row[] }>(`${base}/recall?days=${days}`) });
  const send = useMutation({
    mutationFn: (p: { row: Row; kind: string }) => api.post<SendResult>(`${base}/visits/${p.row.visitId}/message`, { kind: p.kind }),
    onSuccess: (r, p) => (r.sent ? toast.success(`Handed to WhatsApp for ${p.row.patient.name}`) : toast.error(`Not sent to ${p.row.patient.name}. ${r.reason}`)),
    onError: (e, p) => toast.error(`Not sent to ${p.row.patient.name}. ${firstError(e)}`),
    onSettled: refresh,
  });
  const done = useMutation({ meta: { done: 'Taken off the list' }, mutationFn: (id: string) => api.post(`${base}/visits/${id}/recall-done`), onSuccess: refresh, onError: (e) => toast.error(firstError(e)) });
  const rows = q.data?.[tab] ?? [];
  const sender = (row: Row, kind: string, label: string) => {
    const already = kind === 'review' && row.messages.some((m) => m.key === 'review');
    return (
      <Button key={kind} variant="secondary" disabled={send.isPending || already} loading={send.isPending && send.variables?.row.visitId === row.visitId && send.variables.kind === kind} onClick={() => send.mutate({ row, kind })}>
        {already ? 'Review asked' : label}
      </Button>
    );
  };
  return (
    <>
      <PageHeader title="Recall" />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Tabs label="List" value={tab} onChange={setTab} tabs={[{ value: 'due', label: 'Visit due', count: q.data?.due.length }, { value: 'recent', label: 'After a visit', count: q.data?.recent.length }]} />
        {tab === 'due' && (
          <Select className="w-48" aria-label="How far ahead" value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="0">Due today or earlier</option>
            <option value="7">Next 7 days</option>
            <option value="30">Next 30 days</option>
          </Select>
        )}
      </div>
      <p className="mb-3 text-sm text-slate-500">{tab === 'due' ? 'Patients whose next visit date is near or has passed. They leave the list when they come in.' : 'Visits of the last 14 days. Everyone gets the same review link, once per visit.'}</p>
      <Card className="overflow-hidden">
        {q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <LoadError error={q.error} what="the recall list" onRetry={() => void q.refetch()} />
        ) : !rows.length ? (
          <EmptyState icon={<RotateCcw className="size-5" />} title={tab === 'due' ? 'Nobody is due' : 'No finished visits lately'}>
            {tab === 'due' && 'Set a next visit date on a visit, and the patient shows up here in time.'}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((r) => (
              <li key={r.visitId} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-2 text-sm">
                    <Link to={`${home}/practice/patients/${r.patient.id}`} className="font-medium text-ink hover:underline">
                      {r.patient.name}
                    </Link>
                    {tab === 'due' && (r.bookedAt ? <Badge tone="green">Booked {whenIn(r.bookedAt, tz)}</Badge> : r.overdue ? <Badge tone="red">Overdue</Badge> : <Badge tone="amber">Due soon</Badge>)}
                  </p>
                  <p className="text-xs text-slate-500">{[tab === 'due' && r.nextVisit ? `Next visit ${dayLabel(r.nextVisit)}` : `Visit ${dayLabel(r.day)}`, r.doctor, formatPhone(r.phone)].filter(Boolean).join(' · ')}</p>
                  {r.messages.length > 0 && <p className="mt-0.5 text-xs text-slate-500">{r.messages.slice(-2).map((m) => `${SENT[m.key] ?? m.key} ${formatDate(m.at, true)}`).join(' · ')}</p>}
                </div>
                {manage && (
                  <div className="flex flex-wrap gap-2">
                    {tab === 'due' ? (
                      <>
                        {!r.bookedAt && sender(r, 'recall', 'Send reminder')}
                        {!r.bookedAt && (
                          <Button variant="secondary" onClick={() => setBooking(r.patient)}>
                            <CalendarPlus className="size-4" /> Book
                          </Button>
                        )}
                        <Button variant="ghost" disabled={done.isPending} onClick={() => done.mutate(r.visitId)}>
                          <Check className="size-4" /> No longer needed
                        </Button>
                      </>
                    ) : (
                      [sender(r, 'report_ready', 'Report ready'), sender(r, 'review', 'Ask for a review')]
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {booking && <BookDialog who={{ name: booking.name, patientId: booking.id }} onClose={() => setBooking(null)} />}
    </>
  );
}
