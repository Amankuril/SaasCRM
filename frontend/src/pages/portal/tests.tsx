import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Check, ChevronLeft, ChevronRight, Clock, FileText, Flag, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { PdfPages } from '../../components/PdfPages';
import { Alert, Badge, Button, Input, Spinner, cn } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { BlobImage } from '../../modules/education/quiz/shared';
import { Box, FileButton, Load, None, Plain, call, problem, request, useChild, usePortal } from './shared';
import { say } from './text';

interface Test {
  id: string;
  name: string;
  mode: 'online' | 'omr';
  subject: string;
  instructions: string;
  opensAt: string;
  closesAt: string;
  minutes: number;
  questions: number;
  maxMarks: number;
  negative: boolean;
  state: 'planned' | 'open' | 'running' | 'done' | 'missed';
  score: number | null;
  answers: boolean;
}
interface Asked {
  id: string;
  kind: 'single' | 'multiple' | 'number' | 'written';
  text: string;
  options: string[];
  imageId: string | null;
  marks: number;
  negative: number;
}
interface AnswerFile {
  id: string;
  name: string;
  type: string;
}
interface PaperFile {
  id: string;
  name: string;
  mimeType: string;
}
type Answer = { c?: number[]; n?: number | null; t?: string; f?: AnswerFile[] };
interface Paper {
  now: string;
  endsAt: string;
  name: string;
  mode: 'online' | 'omr';
  /** The question paper as the teacher uploaded it. */
  papers: PaperFile[];
  answers: Record<string, Answer>;
  questions: Asked[];
}
const LETTERS = 'ABCDEF';
export const when = (iso: string, lang: string) => new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

const useTests = () => useChild<{ now: string; quizzes: Test[] }>('/quizzes');

/** On the first page: a test that can be written now. */
export function OpenTests() {
  const { lang, to } = usePortal();
  const open = useTests().data?.quizzes.filter((t) => t.state === 'open' || t.state === 'running') ?? [];
  return open.map((t) => (
    <Link key={t.id} to={to('tests')} className="flex items-center justify-between gap-3 rounded-2xl border border-brand-600 bg-surface p-4">
      <span className="min-w-0">
        <span className="block font-semibold text-ink">{t.name}</span>
        <span className="block text-sm text-slate-600">{say(lang, 'testUntil', { time: when(t.closesAt, lang) })}</span>
      </span>
      <span className="shrink-0 rounded-full bg-brand-600 px-4 py-2 text-sm font-medium text-white">{say(lang, t.state === 'running' ? 'testGoOn' : 'testStart')}</span>
    </Link>
  ));
}

export function TestsPage() {
  const { lang, child, workspaceId, session } = usePortal();
  const q = useTests();
  const client = useQueryClient();
  const toast = useToast();
  const [ask, setAsk] = useState<Test | null>(null);
  const [paper, setPaper] = useState<{ id: string; paper: Paper } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const reload = () => client.invalidateQueries({ queryKey: ['portal', workspaceId, session, child.id] });
  // Whoever waits on this page for the start gets the button without loading it again.
  const planned = q.data?.quizzes.filter((t) => t.state === 'planned').map((t) => Date.parse(t.opensAt)) ?? [];
  const wait = planned.length ? Math.min(...planned) - Date.parse(q.data!.now) + 1000 : 0;
  const refetch = q.refetch;
  useEffect(() => {
    if (wait <= 0 || wait > 86_400_000) return;
    const t = setTimeout(() => void refetch(), wait);
    return () => clearTimeout(t);
  }, [wait, refetch]);
  const start = useMutation({
    mutationFn: (id: string) => call<Paper>(workspaceId, `/students/${child.id}/quizzes/${id}/start`, { session, method: 'POST' }),
    onSuccess: (p, id) => (setAsk(null), setPaper({ id, paper: p })),
    onError: (e) => (setAsk(null), toast.error(problem(e, lang)), void reload()),
  });
  return (
    <>
      <Load q={q}>
        {(d) =>
          d.quizzes.length ? (
            <div className="space-y-3">
              {d.quizzes.map((t) => (
                <Box key={t.id} className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="font-semibold break-words text-ink">{t.name}</h2>
                      <p className="text-sm text-slate-600">{[t.subject, say(lang, 'testSize', { n: t.questions, max: t.maxMarks }), say(lang, 'testMinutes', { n: t.minutes })].filter(Boolean).join(' · ')}</p>
                      {t.state !== 'done' && <p className="text-sm text-slate-600">{say(lang, t.state === 'planned' ? 'testFrom' : 'testUntil', { time: when(t.state === 'planned' ? t.opensAt : t.closesAt, lang) })}</p>}
                    </div>
                    {t.score !== null ? (
                      <span className="shrink-0 text-right text-lg font-bold text-ink tabular-nums">
                        {t.score}
                        <span className="text-sm font-normal text-slate-600">/{t.maxMarks}</span>
                      </span>
                    ) : (
                      (t.state === 'missed' || t.state === 'planned') && <Badge tone={t.state === 'planned' ? 'blue' : 'gray'}>{say(lang, t.state === 'planned' ? 'testPlanned' : 'testMissed')}</Badge>
                    )}
                  </div>
                  {(t.state === 'open' || t.state === 'running') && (
                    <Button className="min-h-11 w-full sm:w-auto" loading={start.isPending && start.variables === t.id} onClick={() => (t.state === 'running' ? start.mutate(t.id) : setAsk(t))}>
                      {say(lang, t.state === 'running' ? 'testGoOn' : 'testStart')}
                    </Button>
                  )}
                  {t.state === 'done' &&
                    (t.score === null ? (
                      <p className="text-sm text-slate-600">{say(lang, 'testWait')}</p>
                    ) : (
                      <Button variant="secondary" className="min-h-11" onClick={() => setResult(result === t.id ? null : t.id)}>
                        {say(lang, result === t.id ? 'testHide' : 'testResult')}
                      </Button>
                    ))}
                  {result === t.id && <Result id={t.id} />}
                </Box>
              ))}
            </div>
          ) : (
            <None>{say(lang, 'noTests')}</None>
          )
        }
      </Load>
      {ask && (
        <Modal title={ask.name} onClose={() => setAsk(null)}>
          <div className="space-y-4 text-sm text-slate-700">
            <ul className="list-disc space-y-1.5 pl-5">
              <li>{say(lang, 'testRule1', { n: ask.minutes })}</li>
              <li>{say(lang, 'testRule2')}</li>
              <li>{say(lang, ask.negative ? 'testRule3' : 'testRule4')}</li>
              <li>{say(lang, 'testRule5')}</li>
            </ul>
            {ask.instructions && <Plain>{ask.instructions}</Plain>}
            <Button className="min-h-11 w-full" loading={start.isPending} onClick={() => start.mutate(ask.id)}>
              {say(lang, 'testStart')}
            </Button>
          </div>
        </Modal>
      )}
      {paper && (
        <Writing
          id={paper.id}
          paper={paper.paper}
          onDone={(r) => {
            setPaper(null);
            toast.success(r && r.score !== null ? say(lang, 'testDoneScore', { score: r.score, max: r.maxMarks }) : say(lang, 'testDone'));
            void reload();
          }}
        />
      )}
    </>
  );
}

function Picture({ quizId, id }: { quizId: string; id: string }) {
  const { workspaceId, session, child } = usePortal();
  const q = useQuery({ queryKey: ['portal', workspaceId, session, child.id, 'quiz-image', id], queryFn: async () => (await request(workspaceId, `/students/${child.id}/quizzes/${quizId}/image/${id}`, { session })).blob(), staleTime: Infinity });
  return q.data ? <BlobImage blob={q.data} /> : <span className="block h-32 animate-pulse rounded-lg bg-slate-100" />;
}

/** The question paper: photos and PDFs, shown here so that nobody has to leave the test. */
function PaperFiles({ quizId, files }: { quizId: string; files: PaperFile[] }) {
  return (
    <div className="space-y-2">
      {files.map((f) => (
        <PaperFileView key={f.id} quizId={quizId} file={f} />
      ))}
    </div>
  );
}
function PaperFileView({ quizId, file }: { quizId: string; file: PaperFile }) {
  const { workspaceId, session, child, lang } = usePortal();
  const q = useQuery({ queryKey: ['portal', workspaceId, session, child.id, 'quiz-file', file.id], queryFn: async () => (await request(workspaceId, `/students/${child.id}/quizzes/${quizId}/files/${file.id}`, { session })).blob(), staleTime: Infinity });
  const wait = <span className="block h-96 animate-pulse rounded-lg bg-slate-100" />;
  if (q.data) return file.mimeType === 'application/pdf' ? <PdfPages blob={q.data} loading={wait} failed={<Alert>{say(lang, 'testNoOpen', { x: file.name })}</Alert>} /> : <BlobImage blob={q.data} className="max-h-none w-full" />;
  if (!q.error) return wait;
  return (
    <div className="space-y-2">
      <Alert>{problem(q.error, lang)}</Alert>
      <Button variant="secondary" onClick={() => void q.refetch()}>
        {say(lang, 'retry')}
      </Button>
    </div>
  );
}

/** Photos of a phone are far larger than needed to read them. */
async function smaller(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  try {
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 2000 / Math.max(picture.width, picture.height));
    if (scale === 1 && file.size < 1_500_000 && ['image/jpeg', 'image/png'].includes(file.type)) return file;
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
    const c = canvas.getContext('2d')!;
    c.imageSmoothingQuality = 'high';
    c.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    return blob ? new File([blob], `${file.name.replace(/\.\w+$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
}
const MAX_FILES = 5;
/** An answer in words, as photos of the page, or both. */
function WrittenAnswer({ path, value, onText, onFiles, onPick, onBusy }: { path: string; value: Answer | undefined; onText: (t: string) => void; onFiles: (change: (f: AnswerFile[]) => AnswerFile[]) => void; /** The camera is about to open. */ onPick: () => void; onBusy: (by: 1 | -1) => void }) {
  const { lang, workspaceId, session } = usePortal();
  const input = useRef<HTMLInputElement>(null);
  const files = value?.f ?? [];
  const add = useMutation({
    mutationFn: async (list: File[]) => {
      onBusy(1);
      try {
        for (const f of list) {
          const { file } = await call<{ file: AnswerFile }>(workspaceId, `${path}/files`, { session, file: await smaller(f) });
          onFiles((all) => [...all, file]);
        }
      } finally {
        onBusy(-1);
      }
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => call(workspaceId, `${path}/files/${id}`, { session, method: 'DELETE' }),
    onSuccess: (_, id) => onFiles((all) => all.filter((x) => x.id !== id)),
  });
  const error = add.error ?? remove.error;
  return (
    <div className="space-y-3">
      <textarea rows={8} maxLength={20_000} aria-label={say(lang, 'testWrite')} placeholder={say(lang, 'testWrite')} className="block w-full rounded-2xl border border-slate-300 bg-surface px-4 py-3 text-base text-ink focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none" defaultValue={value?.t ?? ''} onChange={(e) => onText(e.target.value)} />
      {files.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-surface px-3">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2">
              <FileButton plain path={`${path.replace(/^\/students\/[^/]+/, '').replace(/\/items\/.*$/, '')}/files/${f.id}`} name={f.name} />
              <Button variant="ghost" className="min-h-11 px-3" aria-label={say(lang, 'removeFile', { x: f.name })} disabled={remove.isPending} onClick={() => remove.mutate(f.id)}>
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error != null && <Alert>{problem(error, lang)}</Alert>}
      {files.length < MAX_FILES && (
        <div>
          <Button variant="secondary" className="min-h-11" loading={add.isPending} onClick={() => (onPick(), input.current?.click())}>
            <Camera className="size-4" /> {say(lang, 'testAddFile')}
          </Button>
          <input
            ref={input}
            type="file"
            hidden
            multiple
            accept="image/*,application/pdf"
            onChange={(e) => {
              const list = [...(e.target.files ?? [])].slice(0, MAX_FILES - files.length);
              e.target.value = '';
              if (list.length) add.mutate(list);
            }}
          />
          <p className="mt-1.5 text-xs text-slate-600">{say(lang, 'fileRule')}</p>
        </div>
      )}
    </div>
  );
}

const answered = (a: Answer | undefined) => !!a && (!!a.c?.length || typeof a.n === 'number' || !!a.t?.trim() || !!a.f?.length);

/** The running test, over the whole screen. Every answer is saved as soon as it is given. */
function Writing({ id, paper, onDone }: { id: string; paper: Paper; onDone: (r: { score: number | null; maxMarks: number } | null) => void }) {
  const { lang, child, workspaceId, session } = usePortal();
  const path = `/students/${child.id}/quizzes/${id}`;
  const { questions, papers } = paper;
  const omr = paper.mode === 'omr';
  const [answers, setAnswers] = useState(paper.answers);
  /** On a phone there is room for the paper or for the answers. */
  const [view, setView] = useState<'paper' | 'answers'>(papers.length && omr ? 'paper' : 'answers');
  const [uploads, setUploads] = useState(0);
  const picking = useRef(0);
  const [at, setAt] = useState(0);
  const [flags, setFlags] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState<'saved' | 'saving' | 'offline'>('saved');
  const [asking, setAsking] = useState(false);
  // The clock of the server counts: a phone may be wrong by minutes.
  const [offset] = useState(() => Date.parse(paper.now) - Date.now());
  const [ends, setEnds] = useState(() => Date.parse(paper.endsAt));
  const [left, setLeft] = useState(() => ends - Date.now() - offset);
  const dirty = useRef<Record<string, Answer>>({});
  const away = useRef(0);
  const done = useRef(false);

  const submit = useMutation({
    mutationFn: () => {
      const body = { answers: dirty.current, left: away.current };
      return call<{ score: number | null; maxMarks: number }>(workspaceId, `${path}/submit`, { session, body });
    },
    onSuccess: (r) => ((done.current = true), onDone(r)),
    onError: (e) => {
      // Handed in by the clock, or on another phone.
      if (e instanceof ApiError && e.code === 'QUIZ_DONE') {
        done.current = true;
        onDone(null);
      }
    },
  });
  const busy = useRef(false);
  const flush = useCallback(async () => {
    if (busy.current || done.current || (!Object.keys(dirty.current).length && !away.current)) return;
    busy.current = true;
    const [now, gone] = [dirty.current, away.current];
    dirty.current = {};
    away.current = 0;
    setSending('saving');
    try {
      const r = await call<{ endsAt: string }>(workspaceId, `${path}/answers`, { session, method: 'PUT', body: { answers: now, left: gone } });
      setEnds(Date.parse(r.endsAt));
      setSending(Object.keys(dirty.current).length ? 'saving' : 'saved');
    } catch (e) {
      // Kept for the next try; what was answered since then stays newer.
      dirty.current = { ...now, ...dirty.current };
      away.current += gone;
      if (e instanceof ApiError && e.code === 'QUIZ_DONE') {
        done.current = true;
        onDone(null);
      } else setSending('offline');
    } finally {
      busy.current = false;
    }
  }, [workspaceId, path, session, onDone]);

  const over = left <= 0;
  const { mutate } = submit;
  useEffect(() => {
    const clock = setInterval(() => setLeft(ends - Date.now() - offset), 500);
    const saver = setInterval(() => void flush(), 2500);
    return () => (clearInterval(clock), clearInterval(saver));
  }, [ends, offset, flush]);
  useEffect(() => {
    if (!over) return;
    mutate();
    // No connection at the end: tries again until the server answers.
    const again = setInterval(() => mutate(), 5000);
    return () => clearInterval(again);
  }, [over, mutate]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState !== 'hidden') return;
      // The camera for a photo of the answer is not leaving the test.
      if (Date.now() - picking.current > 10_000) away.current++;
      picking.current = 0;
      void flush();
    };
    const leaving = (e: BeforeUnloadEvent) => e.preventDefault();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('beforeunload', leaving);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('beforeunload', leaving);
      document.body.style.overflow = '';
    };
  }, [flush]);

  const q = questions[at]!;
  const mine = answers[q.id];
  const give = (a: Answer, to = q.id) => {
    dirty.current[to] = a;
    setAnswers((all) => ({ ...all, [to]: { ...all[to], ...a } }));
    setSending('saving');
  };
  const choose = (o: number, x = q) => {
    const c = answers[x.id]?.c ?? [];
    give({ c: x.kind === 'single' ? (c.includes(o) ? [] : [o]) : c.includes(o) ? c.filter((y) => y !== o) : [...c, o] }, x.id);
  };
  const count = questions.filter((x) => answered(answers[x.id])).length;
  const s = Math.max(0, Math.ceil(left / 1000));
  const time = `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return createPortal(
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas" role="dialog" aria-modal="true" aria-label={paper.name} lang={lang === 'hi' ? 'hi' : 'en'}>
      <header className="flex items-center gap-3 border-b border-slate-200 bg-surface px-4 py-3">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-ink">{paper.name}</span>
          <span className={cn('block text-xs', sending === 'offline' ? 'font-medium text-red-700' : 'text-slate-600')} role="status">
            {say(lang, sending === 'offline' ? 'testOffline' : sending === 'saving' ? 'testSaving' : 'testSaved')}
          </span>
        </span>
        <span role="timer" aria-label={say(lang, 'testLeft')} className={cn('flex items-center gap-1.5 rounded-full px-3 py-1.5 text-base font-semibold tabular-nums', s < 300 ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-ink')}>
          <Clock className="size-4" aria-hidden /> {time}
        </span>
      </header>
      {papers.length > 0 && (
        <div className="flex gap-1 border-b border-slate-200 bg-surface px-4 py-2 lg:hidden" role="group" aria-label={paper.name}>
          {([['paper', 'testPaper'], ['answers', omr ? 'testSheet' : 'testQuestions']] as const).map(([v, word]) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn('min-h-11 flex-1 rounded-xl px-3 text-sm font-semibold', view === v ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-700')}>
              {say(lang, word)}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
      {papers.length > 0 && (
        <section aria-label={say(lang, 'testPaper')} className={cn('min-w-0 flex-1 overflow-y-auto overscroll-contain p-2 lg:border-r lg:border-slate-200 lg:p-4', view !== 'paper' && 'max-lg:hidden')}>
          <PaperFiles quizId={id} files={papers} />
        </section>
      )}
      <div className={cn('min-w-0 flex-1 overflow-y-auto overscroll-contain', papers.length > 0 && view === 'paper' && 'max-lg:hidden')}>
        {omr ? (
          <ol className="mx-auto max-w-3xl divide-y divide-slate-200 p-4" aria-label={say(lang, 'testSheet')}>
            {questions.map((x, i) => (
              <li key={x.id} className="space-y-3 py-3">
                {x.text && (
                  <p className="text-base break-words whitespace-pre-wrap text-ink">
                    <b>{i + 1}.</b> {x.text}
                  </p>
                )}
                {x.imageId && <Picture quizId={id} id={x.imageId} />}
                {x.text && (
                  <ul className="space-y-1 text-sm text-slate-700">
                    {x.options.map((o, k) => (
                      <li key={k} className="break-words">{`(${LETTERS[k]}) ${o}`}</li>
                    ))}
                  </ul>
                )}
                <div className="flex items-center gap-2" role="group" aria-label={say(lang, 'testQuestion', { n: i + 1, all: questions.length })}>
                  <span className="w-9 shrink-0 text-base font-semibold text-slate-700 tabular-nums">{i + 1}.</span>
                  {x.options.map((_, k) => {
                    const on = !!answers[x.id]?.c?.includes(k);
                    return (
                      <button key={k} type="button" aria-pressed={on} aria-label={LETTERS[k]} onClick={() => choose(k, x)} className={cn('grid size-11 shrink-0 place-items-center rounded-full border-2 text-sm font-semibold', on ? 'border-ink bg-ink text-surface' : 'border-slate-400 bg-surface text-slate-700')}>
                        {LETTERS[k]}
                      </button>
                    );
                  })}
                </div>
                {x.kind === 'multiple' && <p className="pl-11 text-xs text-slate-600">{say(lang, 'testSeveral')}</p>}
              </li>
            ))}
          </ol>
        ) : (
        <div className="mx-auto max-w-3xl space-y-4 p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-600">{say(lang, 'testQuestion', { n: at + 1, all: questions.length })}</h2>
            <span className="text-sm text-slate-600">{`+${q.marks}${q.negative ? ` / -${q.negative}` : ''}`}</span>
          </div>
          <p className="text-base break-words whitespace-pre-wrap text-ink">{q.text}</p>
          {q.imageId && <Picture quizId={id} id={q.imageId} />}
          {q.kind === 'number' ? (
            <Input key={q.id} aria-label={say(lang, 'testNumber')} placeholder={say(lang, 'testNumber')} type="number" inputMode="decimal" step="any" className="min-h-12 max-w-60 text-lg" defaultValue={mine?.n ?? ''} onChange={(e) => give({ n: e.target.value === '' ? null : Number(e.target.value) })} />
          ) : q.kind === 'written' ? (
            <WrittenAnswer
              key={q.id}
              path={`${path}/items/${q.id}`}
              value={mine}
              onText={(t) => give({ t })}
              onFiles={(change) => setAnswers((all) => ({ ...all, [q.id]: { ...all[q.id], f: change(all[q.id]?.f ?? []) } }))}
              onPick={() => (picking.current = Date.now())}
              onBusy={(by) => setUploads((n) => n + by)}
            />
          ) : (
            <div className="space-y-2">
              {q.kind === 'multiple' && <p className="text-sm text-slate-600">{say(lang, 'testSeveral')}</p>}
              {q.options.map((o, i) => {
                const on = !!mine?.c?.includes(i);
                return (
                  <button key={i} type="button" aria-pressed={on} onClick={() => choose(i)} className={cn('flex min-h-12 w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left text-base', on ? 'border-brand-600 bg-brand-50 font-medium text-ink ring-1 ring-brand-600' : 'border-slate-200 bg-surface text-slate-800')}>
                    <span className={cn('grid size-7 shrink-0 place-items-center rounded-full border text-sm font-semibold', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300')}>{LETTERS[i]}</span>
                    <span className="min-w-0 break-words">{o}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" aria-pressed={flags.has(q.id)} onClick={() => setFlags((f) => (f.has(q.id) ? new Set([...f].filter((x) => x !== q.id)) : new Set([...f, q.id])))}>
              <Flag className={cn('size-4', flags.has(q.id) && 'fill-amber-500 text-amber-600')} /> {say(lang, 'testLater')}
            </Button>
            {q.kind !== 'number' && q.kind !== 'written' && answered(mine) && (
              <Button variant="ghost" onClick={() => give({ c: [] })}>
                <X className="size-4" /> {say(lang, 'testClear')}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-4" role="group" aria-label={say(lang, 'testAll')}>
            {questions.map((x, i) => (
              <button
                key={x.id}
                type="button"
                aria-current={i === at ? 'true' : undefined}
                aria-label={`${i + 1}${answered(answers[x.id]) ? ` ${say(lang, 'testAnswered')}` : ''}`}
                onClick={() => setAt(i)}
                className={cn('relative grid size-10 place-items-center rounded-xl border text-sm font-medium tabular-nums', answered(answers[x.id]) ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-surface text-slate-700', i === at && 'ring-2 ring-brand-600 ring-offset-2')}
              >
                {i + 1}
                {flags.has(x.id) && <span className="absolute -top-1 -right-1 size-3 rounded-full border-2 border-surface bg-amber-500" />}
              </button>
            ))}
          </div>
        </div>
        )}
      </div>
      </div>
      <footer className="flex items-center gap-2 border-t border-slate-200 bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {omr ? (
          <span className="flex-1 text-sm text-slate-700">{say(lang, 'testCount', { done: count, all: questions.length })}</span>
        ) : (
          <>
            <Button variant="secondary" className="min-h-11" disabled={!at} aria-label={say(lang, 'previous')} onClick={() => setAt(at - 1)}>
              <ChevronLeft className="size-4" />
            </Button>
            <Button variant="secondary" className="min-h-11 flex-1" disabled={at === questions.length - 1} onClick={() => setAt(at + 1)}>
              {say(lang, 'testNext')} <ChevronRight className="size-4" />
            </Button>
          </>
        )}
        <Button className="min-h-11 flex-1" disabled={uploads > 0} onClick={() => setAsking(true)}>
          {uploads > 0 && <Spinner />} {say(lang, 'testSubmit')}
        </Button>
      </footer>
      {over ? (
        <div className="absolute inset-0 grid place-items-center bg-black/50 p-4">
          <div className="max-w-sm space-y-3 rounded-2xl bg-surface p-5 text-center" role="alert">
            <p className="font-semibold text-ink">{say(lang, 'testTimeOver')}</p>
            <p className="text-sm text-slate-600">{submit.error ? problem(submit.error, lang) : say(lang, 'testSaving')}</p>
          </div>
        </div>
      ) : (
        asking && (
          <div className="absolute inset-0 grid place-items-end bg-black/50 sm:place-items-center sm:p-4" onClick={() => setAsking(false)}>
            <div className="w-full max-w-md space-y-4 rounded-t-2xl bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-2xl" role="alertdialog" aria-label={say(lang, 'testSubmit')} onClick={(e) => e.stopPropagation()}>
              <p className="font-semibold text-ink">{say(lang, 'testSure')}</p>
              <p className="text-sm text-slate-700">{say(lang, 'testCount', { done: count, all: questions.length })}</p>
              {submit.error != null && <Alert>{problem(submit.error, lang)}</Alert>}
              <div className="flex gap-2">
                <Button variant="secondary" className="min-h-11 flex-1" onClick={() => setAsking(false)}>
                  {say(lang, 'testBack')}
                </Button>
                <Button className="min-h-11 flex-1" loading={submit.isPending} onClick={() => submit.mutate()}>
                  {say(lang, 'testSubmit')}
                </Button>
              </div>
            </div>
          </div>
        )
      )}
    </div>,
    document.body,
  );
}

interface Reviewed extends Asked {
  answer: number[];
  number: number | null;
  explanation: string;
  bonus: boolean;
  chosen: number[];
  given: number | null;
  written: string;
  files: AnswerFile[];
  note: string;
  state: 'right' | 'wrong' | 'blank' | 'open' | 'part';
  got: number;
}
function Result({ id }: { id: string }) {
  const { lang } = usePortal();
  const q = useChild<{ papers: PaperFile[]; score: number; maxMarks: number; correct: number; wrong: number; blank: number; rank: number | null; of: number; items: Reviewed[] | null }>(`/quizzes/${id}/result`);
  return (
    <Load q={q}>
      {(r) => (
        <div className="space-y-4 border-t border-slate-100 pt-3">
          <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
            {[
              [say(lang, 'testRank'), r.rank ? `${r.rank} / ${r.of}` : '-'],
              [say(lang, 'testRight'), r.correct],
              [say(lang, 'testWrong'), r.wrong],
              [say(lang, 'testBlank'), r.blank],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-slate-100 px-2 py-2.5">
                <p className="text-lg font-bold text-ink tabular-nums">{value}</p>
                <p className="text-xs text-slate-600">{label}</p>
              </div>
            ))}
          </div>
          {r.papers.length > 0 && (
            <div>
              {r.papers.map((f) => (
                <FileButton key={f.id} plain path={`/quizzes/${id}/files/${f.id}`} name={f.name} label={`${say(lang, 'testPaper')}: ${f.name}`} />
              ))}
            </div>
          )}
          {r.items ? (
            <ol className="divide-y divide-slate-100">
              {r.items.map((x, i) => (
                <li key={x.id} className="space-y-1.5 py-3 text-sm">
                  <p className="flex items-start justify-between gap-3">
                    <span className="min-w-0 break-words whitespace-pre-wrap text-ink">
                      <b>{i + 1}.</b> {x.text}
                    </span>
                    <Badge tone={x.got > 0 ? 'green' : x.state === 'blank' ? 'gray' : 'red'}>{`${x.got > 0 ? '+' : ''}${x.got}`}</Badge>
                  </p>
                  {x.imageId && <Picture quizId={id} id={x.imageId} />}
                  {x.kind === 'number' ? (
                    <p className="text-slate-700">{say(lang, 'testYours', { x: x.given ?? '-', right: x.number ?? '-' })}</p>
                  ) : x.kind === 'written' ? (
                    <div className="space-y-1.5">
                      {x.written && <p className="rounded-lg border border-slate-200 px-3 py-2 break-words whitespace-pre-wrap text-slate-800">{x.written}</p>}
                      {x.files.map((f) => (
                        <FileButton key={f.id} plain path={`/quizzes/${id}/files/${f.id}`} name={f.name} />
                      ))}
                      {x.note && (
                        <p className="flex items-start gap-1.5 text-slate-800">
                          <FileText className="mt-0.5 size-4 shrink-0" aria-hidden /> {say(lang, 'testNote', { x: x.note })}
                        </p>
                      )}
                    </div>
                  ) : x.text ? (
                    <ul className="space-y-0.5">
                      {x.options.map((o, k) => {
                        const right = x.answer.includes(k);
                        const chosen = x.chosen.includes(k);
                        return (
                          <li key={k} className={cn('flex items-start gap-1.5', right ? 'font-medium text-emerald-700' : chosen ? 'text-red-700' : 'text-slate-600')}>
                            <span className="w-5 shrink-0">{LETTERS[k]}.</span>
                            <span className="min-w-0 break-words">{o}</span>
                            {right ? <Check className="mt-0.5 size-4 shrink-0" aria-hidden /> : chosen && <X className="mt-0.5 size-4 shrink-0" aria-hidden />}
                            {chosen && <span className="shrink-0 text-xs">({say(lang, 'testChosen')})</span>}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="text-slate-700">{say(lang, 'testYours', { x: x.chosen.map((o) => LETTERS[o]).join(', ') || '-', right: x.answer.map((o) => LETTERS[o]).join(', ') })}</p>
                  )}
                  {x.bonus && <p className="text-slate-600">{say(lang, 'testBonus')}</p>}
                  {x.explanation && <p className="rounded-lg bg-slate-100 px-3 py-2 whitespace-pre-wrap text-slate-700">{x.explanation}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-slate-600">{say(lang, 'testAnswersLater')}</p>
          )}
        </div>
      )}
    </Load>
  );
}
