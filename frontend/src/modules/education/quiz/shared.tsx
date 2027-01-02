import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Badge, cn } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import type { Named } from '../academic/parts';
import { Link } from 'react-router';
import { useEducation } from '../shared';

export type QuestionKind = 'single' | 'multiple' | 'number' | 'written';
export type Level = 'easy' | 'medium' | 'hard';
export const KIND: Record<QuestionKind, string> = { single: 'One right option', multiple: 'Several right options', number: 'A number', written: 'In words, or a photo of the page' };
export const LEVEL: Record<Level, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
export const LETTERS = 'ABCDEF';

export interface QuestionContent {
  kind: QuestionKind;
  text: string;
  options: string[];
  answer: number[];
  number: number | null;
  tolerance: number;
  explanation: string;
  imageId: string | null;
}
export interface Question extends QuestionContent {
  id: string;
  subject: Named | null;
  chapter: string;
  level: Level;
  by: string;
}
export interface QuizItem extends QuestionContent {
  id: string;
  questionId: string | null;
  marks: number;
  negative: number;
  bonus: boolean;
}
export interface Quiz {
  id: string;
  name: string;
  mode: 'online' | 'omr';
  /** OMR: the circles are filled in the portal. */
  onPhone: boolean;
  /** Is it written in the portal, with a clock? */
  portal: boolean;
  /** The result goes out by itself. */
  autoResult: boolean;
  state: 'draft' | 'planned' | 'open' | 'closed' | 'results';
  batches: Named[];
  subject: Named | null;
  instructions: string;
  opensAt: string;
  closesAt: string;
  minutes: number;
  shuffle: boolean;
  show: 'now' | 'later';
  questions: number;
  maxMarks: number;
  publishedAt: string | null;
  resultsAt: string | null;
  by: string;
  taken: number;
  /** Written answers without marks. */
  toMark: number;
}

/** Which WhatsApp messages about tests are switched on. */
export interface QuizMessages {
  link: boolean;
  marks: boolean;
}
/** Says that a message will not go out, and where to switch it on. */
export function OffNote({ what, messages }: { what: keyof QuizMessages; messages?: QuizMessages }) {
  const { home } = useEducation();
  if (!messages || messages[what]) return null;
  return (
    <Alert>
      {what === 'marks' ? tr('The WhatsApp message "Test marks to parent" is switched off, so nobody gets the result on WhatsApp.') : tr('The WhatsApp message "Online test planned" is switched off, so nobody gets the link on WhatsApp.')}{' '}
      <Link className="font-medium underline" to={`${home}/settings?tab=panel`}>
        {tr('Switch it on')}
      </Link>
    </Alert>
  );
}

const STATE = { draft: ['Draft', 'amber'], planned: ['Planned', 'blue'], open: ['Open now', 'green'], closed: ['Over', 'gray'], results: ['Result out', 'green'] } as const;
export const QuizBadge = ({ quiz }: { quiz: Quiz }) => <Badge tone={STATE[quiz.state][1]}>{tr(!quiz.portal && quiz.state === 'open' ? 'Sheets ready' : STATE[quiz.state][0])}</Badge>;

/** A moment as the date box wants it, on the clock of the institute. */
export const localIn = (iso: string, timeZone: string): string => new Date(iso).toLocaleString('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).replace(' ', 'T');
export const answerText = (q: Pick<QuestionContent, 'kind' | 'answer' | 'number' | 'tolerance'>): string => (q.kind === 'written' ? tr('you give the marks') : q.kind === 'number' ? `${q.number}${q.tolerance ? ` ± ${q.tolerance}` : ''}` : q.answer.map((a) => LETTERS[a]).join(', '));

/** A picture that needs the sign-in, so it is fetched and not linked. */
export function QuestionImage({ id, className }: { id: string; className?: string }) {
  const { base, key } = useEducation();
  const q = useQuery({ queryKey: key('question-image', id), queryFn: () => api.blob(`${base}/questions/image/${id}`), staleTime: Infinity });
  return q.data ? <BlobImage blob={q.data} className={className} /> : <span className="block h-24 w-40 animate-pulse rounded-lg bg-slate-100" />;
}
export function BlobImage({ blob, className }: { blob: globalThis.Blob; className?: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url ? <img src={url} alt={tr('Picture of the question')} className={cn('max-h-64 max-w-full rounded-lg object-contain', className)} /> : null;
}

/** A question as the team sees it, with the right answer marked. */
export function QuestionBody({ q, children }: { q: QuestionContent; children?: ReactNode }) {
  return (
    <div className="min-w-0 space-y-2 text-sm">
      {q.text && <p className="break-words whitespace-pre-wrap text-ink">{q.text}</p>}
      {q.imageId && <QuestionImage id={q.imageId} />}
      {q.kind === 'written' ? (
        <p className="text-slate-600">{tr('Answered in words or with a photo. You give the marks.')}</p>
      ) : q.kind === 'number' ? (
        <p className="text-slate-600">{tr('Answer: {x}', { x: answerText(q) })}</p>
      ) : (
        <ul className={cn('grid gap-1', q.text && 'sm:grid-cols-2')}>
          {q.options.map((o, i) => {
            const right = q.answer.includes(i);
            // A test with only the key has just the letters.
            if (!q.text && !right) return null;
            return (
              <li key={i} className={cn('flex items-start gap-1.5', right ? 'font-medium text-emerald-700' : 'text-slate-600')}>
                <span className="w-5 shrink-0">{LETTERS[i]}.</span>
                {q.text && <span className="min-w-0 break-words">{o}</span>}
                {right && <Check className="mt-0.5 size-4 shrink-0" aria-label={tr('Right answer')} />}
              </li>
            );
          })}
        </ul>
      )}
      {children}
    </div>
  );
}

/** Letters to press: one, or several where that is allowed. */
export function LetterPick({ count, value, onChange, multiple, label, alert }: { count: number; value: number[]; onChange: (v: number[]) => void; multiple?: boolean; label: string; alert?: boolean }) {
  return (
    <span className="flex gap-1" role="group" aria-label={label}>
      {Array.from({ length: count }, (_, i) => {
        const on = value.includes(i);
        return (
          <button
            key={i}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== i) : multiple ? [...value, i].sort() : [i])}
            className={cn('grid size-8 place-items-center rounded-full border text-xs font-semibold', on ? 'border-brand-600 bg-brand-600 text-white' : alert ? 'border-amber-500 text-slate-700' : 'border-slate-300 text-slate-700 hover:border-slate-400')}
          >
            {LETTERS[i]}
          </button>
        );
      })}
    </span>
  );
}
