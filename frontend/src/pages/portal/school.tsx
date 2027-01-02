import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ExternalLink, Paperclip, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, cn } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { Box, FileButton, Load, None, Part, Plain, call, problem, stepDay, useChild, usePortal, type FileInfo } from './shared';
import { dayText, roomText, say, sayCode } from './text';

interface Class {
  day: string;
  start: string;
  end: string;
  batch: string;
  subject: string;
  teacher: string;
  room: string;
  state: 'normal' | 'cancelled' | 'changed' | 'extra' | 'holiday';
  note: string;
}

function ClassRow({ c }: { c: Class }) {
  const { lang } = usePortal();
  const off = c.state === 'cancelled' || c.state === 'holiday';
  return (
    <li className="flex gap-3 py-2.5">
      <span className={cn('w-24 shrink-0 text-sm font-medium text-ink tabular-nums', off && 'line-through decoration-slate-400')}>
        {c.start}-{c.end}
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className={cn('block font-medium text-ink', off && 'line-through decoration-slate-400')}>{c.subject || c.batch}</span>
        <span className="block break-words text-slate-600">{[c.subject && c.batch, c.teacher, roomText(c.room, lang)].filter(Boolean).join(' · ')}</span>
        {c.note && <span className="block break-words text-slate-600">{c.note}</span>}
      </span>
      {c.state !== 'normal' && (
        <span className="shrink-0">
          <Badge tone={off ? 'red' : 'amber'}>{sayCode(lang, 'c', c.state)}</Badge>
        </span>
      )}
    </li>
  );
}

/** The classes of some days, a card for each day. */
function Days({ days, classes, today }: { days: string[]; classes: Class[]; today: string }) {
  const { lang } = usePortal();
  return (
    <div className="space-y-3">
      {days.map((d) => {
        const list = classes.filter((c) => c.day === d);
        return (
          <Box key={d}>
            <h3 className="font-semibold text-ink">{`${d === today ? `${say(lang, 'today')}, ` : d === stepDay(today, 1) ? `${say(lang, 'tomorrow')}, ` : ''}${dayText(d, lang)}`}</h3>
            {list.length ? (
              <ul className="mt-1 divide-y divide-slate-100">
                {list.map((c, i) => (
                  <ClassRow key={i} c={c} />
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-slate-600">{say(lang, 'noClasses')}</p>
            )}
          </Box>
        );
      })}
    </div>
  );
}

// ---- Home ----

interface Home {
  today: string;
  classes: Class[];
  homeworkPending: number;
  attendance: { all: number | null; month: number | null };
  fees: { left: number; overdue: number; nextDue: string | null };
}
export function HomePage() {
  const { lang, to, money } = usePortal();
  const q = useChild<Home>('/home');
  return (
    <Load q={q}>
      {(h) => {
        const tiles = [
          { to: 'homework', label: say(lang, 'homework'), value: h.homeworkPending ? say(lang, 'pending', { n: h.homeworkPending }) : say(lang, 'nothingPending'), hint: '', alert: h.homeworkPending > 0 },
          { to: 'attendance', label: say(lang, 'attendance'), value: h.attendance.month !== null ? `${h.attendance.month}% ${say(lang, 'thisMonth')}` : say(lang, 'notMarked'), hint: h.attendance.all !== null ? `${h.attendance.all}% ${say(lang, 'overall')}` : '', alert: false },
          { to: 'fees', label: say(lang, 'fees'), value: h.fees.left ? say(lang, 'feesLeft', { amount: money(h.fees.left) }) : say(lang, 'feesClear'), hint: h.fees.overdue ? say(lang, 'overdueAmount', { amount: money(h.fees.overdue) }) : h.fees.nextDue ? say(lang, 'nextDue', { date: dayText(h.fees.nextDue, lang) }) : '', alert: h.fees.overdue > 0 },
        ];
        return (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              {tiles.map((t) => (
                <Link key={t.to} to={to(t.to)} className="rounded-2xl border border-slate-200 bg-surface p-4 transition-colors hover:border-brand-600">
                  <span className="block text-sm text-slate-600">{t.label}</span>
                  <span className="mt-0.5 block text-base font-semibold text-ink">{t.value}</span>
                  {t.hint && <span className={cn('block text-sm', t.alert ? 'font-medium text-red-700' : 'text-slate-600')}>{t.hint}</span>}
                </Link>
              ))}
            </div>
            <Days days={[h.today, stepDay(h.today, 1)]} classes={h.classes} today={h.today} />
          </>
        );
      }}
    </Load>
  );
}

// ---- Timetable ----

export function TimetablePage() {
  const { lang, me } = usePortal();
  const [from, setFrom] = useState(me.today);
  const q = useChild<{ from: string; to: string; classes: Class[] }>(`/timetable?from=${from}`);
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <Button variant="secondary" className="min-h-11" onClick={() => setFrom(stepDay(from, -7))}>
          <ChevronLeft className="size-4" /> <span className="max-sm:sr-only">{say(lang, 'previous')}</span>
        </Button>
        <p className="text-center text-sm font-medium text-ink">{say(lang, 'week', { from: dayText(from, lang), to: dayText(stepDay(from, 6), lang) })}</p>
        <Button variant="secondary" className="min-h-11" onClick={() => setFrom(stepDay(from, 7))}>
          <span className="max-sm:sr-only">{say(lang, 'next')}</span> <ChevronRight className="size-4" />
        </Button>
      </div>
      <Load q={q}>{(d) => <Days days={Array.from({ length: 7 }, (_, i) => stepDay(d.from, i))} classes={d.classes} today={me.today} />}</Load>
    </>
  );
}

// ---- Homework ----

interface Work {
  id: string;
  title: string;
  text: string;
  subject: string;
  dueOn: string;
  late: boolean;
  maxMarks: number | null;
  by: string;
  files: FileInfo[];
  submission: { status: 'submitted' | 'checked' | 'redo'; via: 'portal' | 'paper'; text: string; submittedAt: string; late: boolean; marks: number | null; feedback: string; files: FileInfo[] } | null;
}
export function HomeworkPage() {
  const { lang } = usePortal();
  const q = useChild<{ homework: Work[] }>('/homework');
  return (
    <Load q={q}>
      {(d) =>
        d.homework.length ? (
          <div className="space-y-3">
            {d.homework.map((h) => (
              <HomeworkCard key={h.id} h={h} />
            ))}
          </div>
        ) : (
          <None>{say(lang, 'noHomework')}</None>
        )
      }
    </Load>
  );
}

const MAX_FILES = 5;
const TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
function HomeworkCard({ h }: { h: Work }) {
  const { lang, workspaceId, session, child } = usePortal();
  const client = useQueryClient();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const s = h.submission;
  const waiting = !s || s.status === 'redo';
  const [open, setOpen] = useState(waiting && !h.late);
  const [text, setText] = useState(s?.text ?? '');
  const path = `/students/${child.id}/homework/${h.id}`;
  const refresh = () => client.invalidateQueries({ queryKey: ['portal', workspaceId, session, child.id] });
  const send = useMutation({ mutationFn: () => call(workspaceId, path, { session, body: { text } }), onSuccess: () => (toast.success(say(lang, 'handedIn')), refresh()) });
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      // Before anything is sent: a wrong file must not leave half of them behind.
      if ((s?.files.length ?? 0) + files.length > MAX_FILES) throw new ApiError(409, 'TOO_MANY_FILES', '');
      if (files.some((f) => !TYPES.includes(f.type))) throw new ApiError(400, 'INVALID_FILE', '');
      if (files.some((f) => f.size > 10 * 1024 * 1024)) throw new ApiError(400, 'FILE_SIZE', '');
      for (const file of files) await call(workspaceId, `${path}/files`, { session, file });
    },
    onSuccess: () => toast.success(say(lang, 'handedIn')),
    // Also after an error: some of the files may have arrived.
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: (id: string) => call(workspaceId, `${path}/files/${id}`, { session, method: 'DELETE' }), onSettled: refresh });
  const error = send.error ?? upload.error ?? remove.error;
  const editable = s?.status !== 'checked' && s?.via !== 'paper';
  const label = s ? sayCode(lang, 'h', s.status) : say(lang, h.late ? 'lateNow' : 'toDo');
  return (
    <Box>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-start justify-between gap-3 text-left">
        <span className="min-w-0">
          <span className="block font-semibold break-words text-ink">{h.title}</span>
          <span className="block text-sm text-slate-600">{[h.subject, say(lang, 'due', { date: dayText(h.dueOn, lang) })].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="shrink-0">
          <Badge tone={s?.status === 'checked' ? 'green' : s?.status === 'submitted' ? 'blue' : h.late ? 'red' : 'amber'}>{label}</Badge>
        </span>
      </button>
      {s && s.marks !== null && <p className="mt-2 text-sm font-semibold text-ink">{h.maxMarks ? say(lang, 'marksOf', { marks: s.marks, max: h.maxMarks }) : s.marks}</p>}
      {s?.feedback && <p className="mt-1 text-sm break-words whitespace-pre-wrap text-slate-800">{say(lang, 'feedback', { text: s.feedback })}</p>}
      {open && (
        <div className="mt-3 space-y-4">
          {h.text && <Plain>{h.text}</Plain>}
          {h.files.length > 0 && (
            <ul>
              {h.files.map((f) => (
                <li key={f.id} className="flex">
                  <FileButton plain path={`/homework/${h.id}/files/${f.id}`} name={f.name} />
                </li>
              ))}
            </ul>
          )}
          {s?.via === 'paper' ? (
            <p className="text-sm text-slate-600">{say(lang, 'onPaper')}</p>
          ) : (
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <label className="block text-sm font-medium text-ink" htmlFor={`hw-${h.id}`}>
                {say(lang, 'yourAnswer')}
              </label>
              {editable ? (
                <textarea id={`hw-${h.id}`} rows={4} maxLength={10_000} value={text} onChange={(e) => setText(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-base text-ink" />
              ) : (
                s?.text && <Plain>{s.text}</Plain>
              )}
              {!!s?.files.length && (
                <ul>
                  {s.files.map((f) => (
                    <li key={f.id} className="flex items-center gap-2">
                      <FileButton plain path={`/homework/${h.id}/files/${f.id}`} name={f.name} />
                      {editable && (
                        <button type="button" disabled={remove.isPending} aria-label={say(lang, 'removeFile', { x: f.name })} onClick={() => remove.mutate(f.id)} className="flex size-11 shrink-0 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100">
                          <X className="size-4" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {error != null && <Alert>{problem(error, lang)}</Alert>}
              {editable && (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button className="min-h-11" loading={send.isPending} disabled={!text.trim() || (s?.status === 'submitted' && text.trim() === s.text)} onClick={() => send.mutate()}>
                      {say(lang, s?.status === 'submitted' ? 'saveAnswer' : 'handIn')}
                    </Button>
                    <Button variant="secondary" className="min-h-11" loading={upload.isPending} disabled={(s?.files.length ?? 0) >= MAX_FILES} onClick={() => input.current?.click()}>
                      <Paperclip className="size-4" /> {say(lang, 'addPhoto')}
                    </Button>
                    <input
                      ref={input}
                      type="file"
                      multiple
                      hidden
                      accept={TYPES.join(',')}
                      onChange={(e) => {
                        const files = [...(e.target.files ?? [])];
                        e.target.value = '';
                        if (files.length) upload.mutate(files);
                      }}
                    />
                  </div>
                  <p className="text-xs text-slate-600">{say(lang, 'fileRule')}</p>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </Box>
  );
}

// ---- Study material ----

interface Material {
  id: string;
  title: string;
  kind: string;
  subject: string;
  chapter: string;
  text: string;
  url: string;
  publishedAt: string;
  files: FileInfo[];
}
export function MaterialsPage() {
  const { lang, workspaceId, session, child } = usePortal();
  const [subject, setSubject] = useState('');
  const q = useChild<{ materials: Material[] }>('/materials');
  // Only a note for the teachers: when it fails, the family still reads the material.
  const opened = (id: string) => void call(workspaceId, `/students/${child.id}/materials/${id}/open`, { session, method: 'POST' }).catch(() => undefined);
  return (
    <Load q={q}>
      {(d) => {
        const subjects = [...new Set(d.materials.map((m) => m.subject).filter(Boolean))].sort();
        const list = d.materials.filter((m) => !subject || m.subject === subject);
        if (!list.length) return <None>{say(lang, 'noMaterials')}</None>;
        return (
          <div className="space-y-3">
            {subjects.length > 1 && (
              <select aria-label={say(lang, 'subject')} value={subject} onChange={(e) => setSubject(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-300 bg-surface px-3 text-ink sm:w-64">
                <option value="">{say(lang, 'allSubjects')}</option>
                {subjects.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            )}
            {list.map((m) => (
              <Box key={m.id} className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-semibold break-words text-ink">{m.title}</h3>
                    <p className="text-sm text-slate-600">{[m.subject, m.chapter].filter(Boolean).join(' · ')}</p>
                  </div>
                  <Badge>{sayCode(lang, 'm', m.kind)}</Badge>
                </div>
                {m.text && <Plain>{m.text}</Plain>}
                {/^https?:\/\//i.test(m.url) && (
                  <a href={m.url} target="_blank" rel="noopener noreferrer" onClick={() => opened(m.id)} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-brand-700 hover:underline">
                    <ExternalLink className="size-4" aria-hidden /> {say(lang, 'openLink')}
                  </a>
                )}
                {m.files.map((f) => (
                  <div key={f.id} className="flex">
                    <FileButton plain path={`/materials/${m.id}/files/${f.id}`} name={f.name} onDone={() => opened(m.id)} />
                  </div>
                ))}
              </Box>
            ))}
          </div>
        );
      }}
    </Load>
  );
}

// ---- Results ----

interface Paper {
  subject: string;
  day: string;
  max: number;
  pass: number;
  marks: number | null;
  state: 'marks' | 'absent' | 'missing';
  passed: boolean;
}
type Result = { id: string; name: string; publishedAt: string | null } & ({ held: true } | { held: false; batch: string; papers: Paper[]; total: number; max: number; percent: number | null; grade: string | null; rank: number | null; passed: boolean; complete: boolean });
interface Results {
  upcoming: { id: string; name: string; instructions: string; papers: { subject: string; day: string; start: string; end: string; room: string }[] }[];
  exams: Result[];
  tests: { id: string; name: string; subject: string; day: string; max: number; marks: number | null }[];
  progress: { day: string; name: string; percent: number }[];
}
export function ResultsPage() {
  const { lang, child } = usePortal();
  const q = useChild<Results>('/results');
  return (
    <Load q={q}>
      {(d) => (
        <>
          {d.upcoming.length > 0 && (
            <Part title={say(lang, 'upcoming')}>
              {d.upcoming.map((e) => (
                <Box key={e.id} className="space-y-3">
                  <h3 className="font-semibold text-ink">{e.name}</h3>
                  <ul className="divide-y divide-slate-100 text-sm">
                    {e.papers.map((p, i) => (
                      <li key={i} className="flex flex-wrap justify-between gap-x-3 py-2">
                        <span className="font-medium text-ink">{p.subject}</span>
                        <span className="text-slate-600 tabular-nums">{[dayText(p.day, lang), p.start && (p.end ? `${p.start}-${p.end}` : p.start), roomText(p.room, lang)].filter(Boolean).join(' · ')}</span>
                      </li>
                    ))}
                  </ul>
                  {e.instructions && <Plain>{e.instructions}</Plain>}
                  <FileButton path={`/exams/${e.id}/admit-card.pdf`} name={`admit-card-${child.number}.pdf`} label={say(lang, 'admitCard')} />
                </Box>
              ))}
            </Part>
          )}
          {d.exams.map((e) => (
            <ResultCard key={e.id} e={e} />
          ))}
          {d.progress.length > 1 && (
            <Part title={say(lang, 'progress')}>
              <Box>
                <ol className="space-y-3">
                  {d.progress.slice(-10).map((p, i) => (
                    <li key={i} className="text-sm">
                      <span className="flex justify-between gap-3">
                        <span className="min-w-0 truncate text-slate-700">{`${p.name}, ${dayText(p.day, lang)}`}</span>
                        <span className="shrink-0 font-semibold text-ink tabular-nums">{p.percent}%</span>
                      </span>
                      <span className="mt-1 block h-2 rounded-r bg-slate-100" aria-hidden>
                        <span className="block h-2 rounded-r" style={{ width: `${Math.min(100, p.percent)}%`, background: 'var(--chart-1)' }} />
                      </span>
                    </li>
                  ))}
                </ol>
              </Box>
            </Part>
          )}
          {d.tests.length > 0 && (
            <Part title={say(lang, 'tests')}>
              <Box>
                <ul className="divide-y divide-slate-100 text-sm">
                  {d.tests.map((t) => (
                    <li key={t.id} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="block break-words text-ink">{t.name}</span>
                        <span className="block text-slate-600">{[t.subject, dayText(t.day, lang)].filter(Boolean).join(' · ')}</span>
                      </span>
                      <span className="shrink-0 font-medium text-ink tabular-nums">{t.marks === null ? say(lang, 'absent') : `${t.marks} / ${t.max}`}</span>
                    </li>
                  ))}
                </ul>
              </Box>
            </Part>
          )}
          {!d.upcoming.length && !d.exams.length && !d.tests.length && <None>{say(lang, 'noResults')}</None>}
        </>
      )}
    </Load>
  );
}

function ResultCard({ e }: { e: Result }) {
  const { lang, child } = usePortal();
  if (e.held) {
    return (
      <Box>
        <h2 className="font-semibold text-ink">{e.name}</h2>
        <p className="mt-1 text-sm text-slate-600">{say(lang, 'held')}</p>
      </Box>
    );
  }
  const line = [e.grade && say(lang, 'grade', { x: e.grade }), e.rank && say(lang, 'rank', { x: e.rank })].filter(Boolean).join(' · ');
  return (
    <Box className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold break-words text-ink">{e.name}</h2>
          <p className="text-2xl font-bold text-ink tabular-nums">{e.percent === null ? '-' : `${Math.round(e.percent * 10) / 10}%`}</p>
          {line && <p className="text-sm text-slate-700">{line}</p>}
        </div>
        {e.complete && <Badge tone={e.passed ? 'green' : 'red'}>{say(lang, e.passed ? 'passed' : 'failed')}</Badge>}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-600">
            <th className="py-2 font-medium">{say(lang, 'subject')}</th>
            <th className="py-2 text-right font-medium">{say(lang, 'marks')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {e.papers.map((p, i) => (
            <tr key={i}>
              <td className="py-2 pr-3 break-words text-ink">{p.subject}</td>
              <td className={cn('py-2 text-right tabular-nums', p.state !== 'missing' && !p.passed ? 'font-medium text-red-700' : 'text-ink')}>{p.state === 'marks' ? `${p.marks} / ${p.max}` : say(lang, p.state)}</td>
            </tr>
          ))}
          <tr className="font-semibold text-ink">
            <td className="py-2">{say(lang, 'total')}</td>
            <td className="py-2 text-right tabular-nums">{`${e.total} / ${e.max}`}</td>
          </tr>
        </tbody>
      </table>
      <FileButton path={`/exams/${e.id}/report-card.pdf`} name={`report-card-${child.number}.pdf`} label={say(lang, 'reportCard')} />
    </Box>
  );
}
