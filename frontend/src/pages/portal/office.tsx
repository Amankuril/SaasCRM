import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '../../components/feedback';
import { Badge, Button, cn } from '../../components/ui';
import { MyCard } from './learning';
import { Box, FileButton, Load, None, Part, Plain, call, problem, stepMonth, useChild, usePortal } from './shared';
import { atText, dayText, monthText, say, sayCode } from './text';

// ---- Attendance ----

const TONE: Record<string, 'green' | 'red' | 'amber' | 'gray'> = { present: 'green', absent: 'red', late: 'amber', half_day: 'amber', leave: 'gray' };
export function AttendancePage() {
  const { lang, me } = usePortal();
  const last = me.today.slice(0, 7);
  const [month, setMonth] = useState(last);
  const q = useChild<{ month: string; all: number | null; pct: number | null; days: { day: string; status: string }[] }>(`/attendance?month=${month}`);
  return (
    <>
      <MyCard />
      <div className="flex items-center justify-between gap-2">
        <Button variant="secondary" className="min-h-11" aria-label={say(lang, 'previous')} onClick={() => setMonth(stepMonth(month, -1))}>
          <ChevronLeft className="size-4" />
        </Button>
        <p className="font-medium text-ink">{monthText(month, lang)}</p>
        <Button variant="secondary" className="min-h-11" aria-label={say(lang, 'next')} disabled={month >= last} onClick={() => setMonth(stepMonth(month, 1))}>
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <Load q={q}>
        {(d) => (
          <>
            <Box>
              <p className="text-2xl font-bold text-ink tabular-nums">{d.pct === null ? '-' : `${d.pct}%`}</p>
              {d.all !== null && <p className="text-sm text-slate-600">{`${d.all}% ${say(lang, 'overall')}`}</p>}
            </Box>
            {d.days.length ? (
              <Box>
                <ul className="divide-y divide-slate-100 text-sm">
                  {d.days.map((x, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 py-2">
                      <span className="text-ink">{dayText(x.day, lang)}</span>
                      <Badge tone={TONE[x.status] ?? 'gray'}>{sayCode(lang, 'a', x.status)}</Badge>
                    </li>
                  ))}
                </ul>
              </Box>
            ) : (
              <None>{say(lang, 'noDays')}</None>
            )}
          </>
        )}
      </Load>
    </>
  );
}

// ---- Fees ----

interface Fees {
  canPay: boolean;
  bills: { id: string; number: number | string; title: string; total: number; paid: number; left: number; dueDate: string; status: string; overdue: boolean }[];
  receipts: { id: string; receipt: string; type: string; amount: number; method: string; day: string }[];
}
export function FeesPage() {
  const { lang, money, workspaceId, session, child } = usePortal();
  const toast = useToast();
  const q = useChild<Fees>('/fees');
  const pay = useMutation({
    mutationFn: (id: string) => call<{ url: string }>(workspaceId, `/students/${child.id}/fees/${id}/pay`, { session, method: 'POST' }),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (e) => toast.error(problem(e, lang)),
  });
  return (
    <Load q={q}>
      {(d) => {
        const left = d.bills.reduce((n, b) => n + b.left, 0);
        if (!d.bills.length) return <None>{say(lang, 'noFees')}</None>;
        return (
          <>
            <Box>
              <p className="text-2xl font-bold text-ink tabular-nums">{left ? say(lang, 'feesLeft', { amount: money(left) }) : say(lang, 'feesClear')}</p>
              {left > 0 && !d.canPay && <p className="mt-1 text-sm text-slate-600">{say(lang, 'payOffline')}</p>}
            </Box>
            <div className="space-y-3">
              {d.bills.map((b) => {
                const state = b.status === 'refunded' ? 'refunded' : b.left <= 0 ? 'paid' : b.overdue ? 'overdue' : 'open';
                return (
                  <Box key={b.id} className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="font-semibold break-words text-ink">{b.title}</h2>
                        <p className="text-sm text-slate-600">{[`#${b.number}`, b.left > 0 && say(lang, 'due', { date: dayText(b.dueDate, lang) })].filter(Boolean).join(' · ')}</p>
                      </div>
                      <Badge tone={state === 'paid' ? 'green' : state === 'overdue' ? 'red' : state === 'open' ? 'amber' : 'gray'}>{sayCode(lang, 'f', state)}</Badge>
                    </div>
                    <p className="text-sm text-slate-700 tabular-nums">{say(lang, 'paidOf', { paid: money(b.paid), total: money(b.total) })}</p>
                    {d.canPay && b.left > 0 && (
                      <Button className="min-h-11" loading={pay.isPending && pay.variables === b.id} disabled={pay.isPending} onClick={() => pay.mutate(b.id)}>
                        {say(lang, 'payNow', { amount: money(b.left) })}
                      </Button>
                    )}
                  </Box>
                );
              })}
            </div>
            {d.receipts.length > 0 && (
              <Part title={say(lang, 'receipts')}>
                <Box>
                  <ul className="divide-y divide-slate-100 text-sm">
                    {d.receipts.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-3">
                        <FileButton plain path={`/receipts/${r.id}`} name={`receipt-${r.receipt}.pdf`.replace(/[^\w.-]/g, '-')} label={say(lang, 'receipt', { x: r.receipt })} />
                        <span className="shrink-0 py-2 text-right text-slate-700 tabular-nums">
                          <span className="block font-medium text-ink">{money(r.amount)}</span>
                          <span className="block text-xs">{[r.type === 'refund' && say(lang, 'refund'), dayText(r.day, lang, true)].filter(Boolean).join(' · ')}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </Box>
              </Part>
            )}
          </>
        );
      }}
    </Load>
  );
}

// ---- Notices and events ----

interface News {
  notices: { id: string; title: string; text: string; at: string }[];
  events: { id: string; title: string; type: string; when: string; from: string; to: string; place: string; text: string; cancelled: boolean; rsvp: boolean; answer: 'yes' | 'no' | null }[];
}
export function NewsPage() {
  const { lang, workspaceId, session, child } = usePortal();
  const client = useQueryClient();
  const toast = useToast();
  const q = useChild<News>('/news');
  const answer = useMutation({
    mutationFn: ({ id, value }: { id: string; value: 'yes' | 'no' }) => call(workspaceId, `/students/${child.id}/events/${id}/answer`, { session, body: { answer: value } }),
    onError: (e) => toast.error(problem(e, lang)),
    onSettled: () => client.invalidateQueries({ queryKey: ['portal', workspaceId, session] }),
  });
  return (
    <Load q={q}>
      {(d) => (
        <>
          <Part title={say(lang, 'events')}>
            {d.events.length ? (
              d.events.map((e) => {
                const time = /\d\d:\d\d(-\d\d:\d\d)?$/.exec(e.when)?.[0];
                return (
                  <Box key={e.id} className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className={cn('font-semibold break-words text-ink', e.cancelled && 'line-through decoration-slate-400')}>{e.title}</h3>
                        <p className="text-sm text-slate-600">{[e.from === e.to ? dayText(e.from, lang) : say(lang, 'week', { from: dayText(e.from, lang), to: dayText(e.to, lang) }), time, e.type !== 'holiday' && e.place].filter(Boolean).join(' · ')}</p>
                      </div>
                      <Badge tone={e.cancelled ? 'red' : 'gray'}>{e.cancelled ? say(lang, 'cancelled') : sayCode(lang, 'e', e.type)}</Badge>
                    </div>
                    {e.text && <Plain>{e.text}</Plain>}
                    {e.rsvp && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">{say(lang, 'coming')}</span>
                        {(['yes', 'no'] as const).map((value) => (
                          <Button key={value} variant={e.answer === value ? 'primary' : 'secondary'} className="min-h-11 px-5" aria-pressed={e.answer === value} disabled={answer.isPending} onClick={() => answer.mutate({ id: e.id, value })}>
                            {say(lang, value)}
                          </Button>
                        ))}
                      </div>
                    )}
                  </Box>
                );
              })
            ) : (
              <None>{say(lang, 'noEvents')}</None>
            )}
          </Part>
          <Part title={say(lang, 'notices')}>
            {d.notices.length ? (
              d.notices.map((n) => (
                <Box key={n.id} className="space-y-1">
                  <h3 className="font-semibold break-words text-ink">{n.title}</h3>
                  <p className="text-xs text-slate-600">{atText(n.at, lang)}</p>
                  <Plain>{n.text}</Plain>
                </Box>
              ))
            ) : (
              <None>{say(lang, 'noNotices')}</None>
            )}
          </Part>
        </>
      )}
    </Load>
  );
}

// ---- Remarks and documents ----

export function RemarksPage() {
  const { lang } = usePortal();
  const q = useChild<{ remarks: { id: string; text: string; by: string; at: string }[] }>('/remarks');
  return (
    <Load q={q}>
      {(d) =>
        d.remarks.length ? (
          <div className="space-y-3">
            {d.remarks.map((r) => (
              <Box key={r.id} className="space-y-1">
                <Plain>{r.text}</Plain>
                <p className="text-xs text-slate-600">{`${r.by} · ${atText(r.at, lang)}`}</p>
              </Box>
            ))}
          </div>
        ) : (
          <None>{say(lang, 'noRemarks')}</None>
        )
      }
    </Load>
  );
}

export function DocumentsPage() {
  const { lang } = usePortal();
  const q = useChild<{ documents: { id: string; label: string; name: string; at: string }[] }>('/documents');
  return (
    <Load q={q}>
      {(d) =>
        d.documents.length ? (
          <Box>
            <ul className="divide-y divide-slate-100">
              {d.documents.map((f) => (
                <li key={f.id} className="flex items-center gap-3">
                  <FileButton plain path={`/documents/${f.id}`} name={f.name} label={f.label} />
                  <span className="shrink-0 text-xs text-slate-600">{atText(f.at, lang)}</span>
                </li>
              ))}
            </ul>
          </Box>
        ) : (
          <None>{say(lang, 'noDocuments')}</None>
        )
      }
    </Load>
  );
}
