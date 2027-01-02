import { useMutation } from '@tanstack/react-query';
import { Camera, FileDown, ScanLine, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, Field, Input, LoadError, Select, Spinner, cn, errorMessage } from '../../../components/ui';
import { ApiError, api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { useEdu, useEducation } from '../shared';
import { readSheet, type OmrLayout, type SheetRead } from './readSheet';
import { LETTERS, LetterPick } from './shared';

interface Sheets {
  layout: OmrLayout;
  students: { id: string; name: string; number: number; batch: string; done: boolean }[];
}
interface Shot {
  key: number;
  name: string;
  /** The photo as it was read, to compare with. */
  canvas: HTMLCanvasElement | null;
  read: SheetRead | null;
  problem: string;
}
const SIDE = 1400;
/** The photo in the size the reader works with. */
async function load(file: File): Promise<HTMLCanvasElement> {
  const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, SIDE / Math.max(picture.width, picture.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
  const c = canvas.getContext('2d', { willReadFrequently: true })!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return canvas;
}

/** Print the sheets, then photograph them one after the other. Everything is read on this device. */
export function ScanSheets({ quizId, name, closed }: { quizId: string; name: string; closed: boolean }) {
  const { base, marks, refresh } = useEducation();
  const toast = useToast();
  const url = `${base}/quizzes/${quizId}/omr`;
  const q = useEdu<Sheets>(`/quizzes/${quizId}/omr`);
  const input = useRef<HTMLInputElement>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(0);
  const [blank, setBlank] = useState('10');
  const print = useMutation({ mutationFn: (query: string) => api.download(`${url}.pdf${query}`, `omr-${name.replace(/[^\w-]+/g, '-')}.pdf`), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the sheets')} onRetry={() => void q.refetch()} />;
  const { layout, students } = q.data;
  const add = async (files: File[]) => {
    setBusy(files.length);
    for (const [i, f] of files.entries()) {
      const shot: Shot = { key: Date.now() + i, name: f.name, canvas: null, read: null, problem: '' };
      try {
        shot.canvas = await load(f);
        shot.read = readSheet(shot.canvas.getContext('2d')!.getImageData(0, 0, shot.canvas.width, shot.canvas.height), layout);
        if (!shot.read) shot.problem = tr('The sheet was not found. Put it on a flat place, and take the photo from above with all four black squares in it.');
        else if (shot.read.otherTest) shot.problem = tr('This sheet belongs to another test.');
      } catch {
        shot.problem = tr('This file is not a photo that can be opened.');
      }
      setShots((s) => [...s, shot]);
      setBusy(files.length - i - 1);
      // Lets the page draw between two photos.
      await new Promise((r) => setTimeout(r));
    }
  };
  const done = students.filter((s) => s.done).length;
  const now = shots[0];
  const next = () => setShots((s) => s.slice(1));
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="space-y-3 p-5">
          <h2 className="font-semibold text-ink">{tr('1. Print the sheets')}</h2>
          <p className="text-sm text-slate-600">{tr('Every sheet has the name and the admission number filled in. Print on A4 at 100 percent.')}</p>
          <Button variant="secondary" loading={print.isPending && print.variables === ''} disabled={!students.length} onClick={() => print.mutate('')}>
            <FileDown className="size-4" /> {tr('Sheets for {n} students', { n: students.length })}
          </Button>
          <div className="flex items-end gap-2">
            <Field label={tr('Empty sheets')} htmlFor="om-blank">
              <Input id="om-blank" type="number" min={1} max={200} className="w-24" value={blank} onChange={(e) => setBlank(e.target.value)} />
            </Field>
            <Button variant="secondary" loading={print.isPending && print.variables !== ''} onClick={() => print.mutate(`?blank=${Math.min(200, Math.max(1, Number(blank) || 1))}`)}>
              <FileDown className="size-4" /> {tr('Print')}
            </Button>
          </div>
        </Card>
        <Card className="space-y-3 p-5">
          <h2 className="font-semibold text-ink">{tr('2. Read them with the camera')}</h2>
          <p className="text-sm text-slate-600">{tr('Open this page on your phone and take a photo of each sheet, or choose many photos or scans at once. They stay on this device.')}</p>
          <p className="text-sm font-medium text-ink">{tr('{done} of {all} sheets are in', { done, all: students.length })}</p>
          {closed ? (
            <Alert tone="info">{tr('The result is published. Take it back to add sheets.')}</Alert>
          ) : (
            marks && (
              <div className="flex flex-wrap gap-2">
                <Button loading={busy > 0} onClick={() => input.current?.click()}>
                  <Camera className="size-4" /> {busy ? tr('Reading, {n} left', { n: busy }) : tr('Take or choose photos')}
                </Button>
                <input
                  ref={input}
                  type="file"
                  hidden
                  multiple
                  accept="image/*"
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = '';
                    if (files.length) void add(files);
                  }}
                />
              </div>
            )
          )}
        </Card>
      </div>
      {now && (
        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="font-semibold text-ink">{shots.length > 1 ? tr('Check this sheet, {n} more are waiting', { n: shots.length - 1 }) : tr('Check this sheet')}</h2>
            <Button variant="ghost" className="px-2" aria-label={tr('Leave this sheet out')} onClick={next}>
              <X className="size-4" />
            </Button>
          </div>
          {now.read && !now.read.otherTest ? (
            <Checker key={now.key} shot={now} read={now.read} layout={layout} students={students} url={url} onSaved={() => (refresh(), next())} />
          ) : (
            <div className="space-y-3">
              <Alert>{`${now.name}: ${now.problem}`}</Alert>
              <Button variant="secondary" onClick={next}>
                {tr('Next')}
              </Button>
            </div>
          )}
        </Card>
      )}
      <Card className="overflow-hidden">
        <ul className="divide-y divide-slate-100 text-sm">
          {students.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate text-slate-800">
                {s.name} <span className="text-xs text-slate-500">{`#${s.number} · ${s.batch}`}</span>
              </span>
              {s.done ? <Badge tone="green">{tr('Sheet is in')}</Badge> : <Badge>{tr('No sheet yet')}</Badge>}
            </li>
          ))}
          {!students.length && <li className="px-4 py-6 text-center text-slate-500">{tr('There are no students in this batch yet.')}</li>}
        </ul>
      </Card>
    </div>
  );
}

function Checker({ shot, read, layout, students, url, onSaved }: { shot: Shot; read: SheetRead; layout: OmrLayout; students: Sheets['students']; url: string; onSaved: () => void }) {
  const toast = useToast();
  const found = students.find((s) => String(s.number).padStart(6, '0') === read.digits);
  const [studentId, setStudentId] = useState(found?.id ?? '');
  const [answers, setAnswers] = useState(read.answers);
  const [all, setAll] = useState(false);
  const view = useRef<HTMLCanvasElement>(null);
  const person = students.find((s) => s.id === studentId);
  // What was read is drawn on the photo, so a wrong one is seen at once.
  useEffect(() => {
    const c = view.current?.getContext('2d');
    if (!c || !shot.canvas) return;
    c.canvas.width = shot.canvas.width;
    c.canvas.height = shot.canvas.height;
    c.drawImage(shot.canvas, 0, 0);
    c.lineWidth = 3;
    const ring = (at: [number, number], color: string) => {
      const [x, y] = read.place(at);
      const [x2, y2] = read.place([at[0] + layout.radius + 2, at[1]]);
      c.strokeStyle = color;
      c.beginPath();
      c.arc(x, y, Math.hypot(x2 - x, y2 - y), 0, 7);
      c.stroke();
    };
    for (const q of layout.items) for (const o of answers[q.id] ?? []) if (q.bubbles[o]) ring(q.bubbles[o], read.doubtful.includes(q.id) ? '#f59e0b' : '#16a34a');
    [...read.digits].forEach((d, i) => d !== '?' && ring(layout.number[i]![Number(d)]!, '#2563eb'));
  }, [shot, read, layout, answers]);
  const save = useMutation({
    mutationFn: () => api.post<{ student: { name: string }; score: number; maxMarks: number }>(url, { studentId, answers, replace: !!person?.done }),
    onSuccess: (r) => (toast.success(tr('{name}: {score} of {max}', { name: r.student.name, score: r.score, max: r.maxMarks })), onSaved()),
  });
  const shown = layout.items.filter((q) => all || read.doubtful.includes(q.id));
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <canvas ref={view} className="h-auto max-h-[70vh] w-full rounded-xl border border-slate-200 object-contain" role="img" aria-label={tr('Photo of the sheet')} />
      <div className="space-y-4">
        <Field label={tr('Student')} htmlFor="om-student" hint={found ? tr('Found by the admission number {n}.', { n: found.number }) : undefined}>
          <Select id="om-student" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
            <option value="">{tr('Choose the student')}</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {`${s.name} #${s.number}${s.done ? ` (${tr('Sheet is in')})` : ''}`}
              </option>
            ))}
          </Select>
        </Field>
        {!found && <Alert tone="info">{tr('The admission number on the sheet ({x}) fits nobody in this test. Choose the student yourself.', { x: read.digits })}</Alert>}
        {person?.done && <Alert tone="info">{tr('A sheet of {name} is in already. Saving replaces it.', { name: person.name })}</Alert>}
        <p className="text-sm text-slate-600">{tr('{n} of {all} questions are answered.', { n: layout.items.filter((q) => answers[q.id]?.length).length, all: layout.items.length })}</p>
        {read.doubtful.length > 0 && <Alert tone="info">{tr('Please look at {n} questions: the mark is faint, or there are two.', { n: read.doubtful.length })}</Alert>}
        {shown.length > 0 && (
          <ul className={cn('grid max-h-96 gap-x-4 gap-y-2 overflow-y-auto', all && 'sm:grid-cols-2')}>
            {shown.map((q) => (
              <li key={q.id} className="flex items-center gap-2 text-sm">
                <span className="w-9 shrink-0 text-right font-medium text-slate-700 tabular-nums">{q.n}</span>
                <LetterPick count={q.bubbles.length} multiple value={answers[q.id] ?? []} onChange={(v) => setAnswers({ ...answers, [q.id]: v })} alert={read.doubtful.includes(q.id)} label={tr('Question {n}', { n: q.n })} />
                <span className="sr-only">{(answers[q.id] ?? []).map((o) => LETTERS[o]).join(', ')}</span>
              </li>
            ))}
          </ul>
        )}
        {!all && (
          <button type="button" className="text-sm font-medium text-brand-700 hover:underline" onClick={() => setAll(true)}>
            {tr('Show all answers')}
          </button>
        )}
        {save.error != null && <Alert>{save.error instanceof ApiError ? save.error.message : errorMessage(save.error)}</Alert>}
        <Button className="w-full" disabled={!studentId} loading={save.isPending} onClick={() => save.mutate()}>
          <ScanLine className="size-4" /> {person?.done ? tr('Replace the sheet') : tr('Save and go on')}
        </Button>
      </div>
    </div>
  );
}
