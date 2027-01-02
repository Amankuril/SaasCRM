import { ArrowRight, Check, ChevronDown, Rocket } from 'lucide-react';
import { useState } from 'react';
import { LinkButton, LoadError, PageHeader, Spinner, cn } from '../../components/ui';
import { useSaved } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import type { Permission } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { useEdu, useEducation } from './shared';

type Key = 'details' | 'whatsapp' | 'templates' | 'courses' | 'batches' | 'students' | 'fees' | 'team' | 'attendance' | 'payments' | 'portal';
interface State {
  done: boolean;
  count: number;
  waiting?: number;
}
interface Step {
  key: Key;
  title: string;
  /** What to do, in the order it is done. */
  how: string[];
  button: string;
  to: string;
  needs: Permission;
  second?: { label: string; to: string };
}

/** The order matters: a batch needs a course, a student a batch. */
const MAIN: Step[] = [
  { key: 'details', title: 'Fill in your institute', needs: 'workspace:update', to: 'settings?tab=institute', button: 'Open institute settings', how: ['Write the address and phone number. They are printed on receipts, ID cards and report cards.', 'Choose coaching or school, and your working days.'] },
  { key: 'whatsapp', title: 'Connect WhatsApp', needs: 'provider:manage', to: 'whatsapp', button: 'Connect WhatsApp', how: ['Press Connect and log in with the Facebook account of your business.', 'Choose your WhatsApp number and enter the code that Meta sends to it.', 'Come back here: this step turns green by itself.'] },
  { key: 'templates', title: 'Get the ready-made messages approved', needs: 'templates:manage', to: 'templates/ready', button: 'Open ready-made templates', how: ['The texts for fees, absence, results and classes are written already.', 'Press one button to send them all to Meta. Most are approved within a day.', 'You can go on with the next steps while Meta reads them.'] },
  { key: 'courses', title: 'Add a course', needs: 'batches:manage', to: 'education/batches?new=course', button: 'Add a course', how: ['A course is what you teach, like "NEET 2027" or "Class 10".', 'Write its fee and how long it takes.'] },
  { key: 'batches', title: 'Add a batch', needs: 'batches:manage', to: 'education/batches?new=batch', button: 'Add a batch', how: ['A batch is a group of a course, like "Morning batch".', 'Choose its days, time, teacher and number of seats.'] },
  { key: 'students', title: 'Add your students', needs: 'students:manage', to: 'education/students?new=1', button: 'Add a student', second: { label: 'Upload from Excel', to: 'education/imports' }, how: ['Add them one by one, or upload an Excel file with everybody.', "Write the parent's WhatsApp number: messages about absence and fees go there."] },
  { key: 'fees', title: 'Set up the fees', needs: 'fees:view', to: 'fees', button: 'Open fees', how: ['Open a student and make the fee plan: total, discount and installments.', 'When somebody pays, press "Collect" and the receipt is made.', 'Pending fees and reminders then work by themselves.'] },
];
const MORE: Step[] = [
  { key: 'attendance', title: 'Mark attendance for the first time', needs: 'attendance:mark', to: 'education/attendance', button: 'Open attendance', how: ['Choose a batch, tap who is absent and save. Parents can be told with one tap.', 'Or print ID cards with a QR code and let students scan them at the door.'] },
  { key: 'team', title: 'Invite your teachers and staff', needs: 'members:read', to: 'team', button: 'Open team', how: ['Everybody gets their own login and sees only what their work needs.'] },
  { key: 'payments', title: 'Take fees online', needs: 'workspace:update', to: 'settings?tab=payments', button: 'Open payment settings', how: ['Enter the keys of your own Razorpay account. The money goes straight to your bank.', 'Then you can send a payment link on WhatsApp.'] },
  { key: 'portal', title: 'Open the parent and student portal', needs: 'workspace:update', to: 'settings?tab=institute', button: 'Open institute settings', how: ['Switch on "Parent and student portal".', 'Families see attendance, fees, results, online tests and live classes on their phone.'] },
];

const useSetup = (enabled = true) => useEdu<{ steps: Record<Key, State> }>('/setup', enabled);
const progress = (steps: Record<Key, State>) => ({ done: MAIN.filter((s) => steps[s.key].done).length, of: MAIN.length, next: MAIN.find((s) => !steps[s.key].done) });

function Bar({ done, of }: { done: number; of: number }) {
  return (
    <span className="block h-2 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={of} aria-label={tr('{done} of {of} steps done', { done, of })}>
      <span className="block h-full rounded-full bg-emerald-500 transition-[width] duration-500" style={{ width: `${(done / of) * 100}%` }} />
    </span>
  );
}

/** From an empty account to a working institute, one step after the other. */
export function SetupPage() {
  const q = useSetup();
  const [open, setOpen] = useState<Key | null | undefined>(undefined);
  if (q.isPending) return <Spinner />;
  if (!q.data) return <LoadError error={q.error} what={tr('the setup guide')} onRetry={() => void q.refetch()} />;
  const { steps } = q.data;
  const { done, of, next } = progress(steps);
  // The next step is open until the person opens another one.
  const shown = open === undefined ? next?.key : open;
  const row = (s: Step, n: number | null) => <Row key={s.key} step={s} n={n} state={steps[s.key]} open={shown === s.key} onToggle={() => setOpen(shown === s.key ? null : s.key)} />;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={tr('Setup guide')} description={tr('Do these steps from top to bottom. Each one turns green by itself when it is done.')} />
      <div className="mb-5 rounded-2xl border border-slate-200 bg-surface p-5 shadow-card">
        <p className="mb-3 flex items-baseline justify-between gap-3 text-sm text-slate-600">
          <span className="text-base font-semibold text-ink">{next ? tr('{done} of {of} steps done', { done, of }) : tr('Everything is ready. Well done!')}</span>
          {next && <span className="truncate">{tr('Next: {step}', { step: tr(next.title) })}</span>}
        </p>
        <Bar done={done} of={of} />
      </div>
      <ol className="space-y-3">{MAIN.map((s, i) => row(s, i + 1))}</ol>
      <h2 className="mt-8 mb-3 text-base font-semibold text-ink">{tr('After that')}</h2>
      <ul className="space-y-3">{MORE.map((s) => row(s, null))}</ul>
    </div>
  );
}

function Row({ step, n, state, open, onToggle }: { step: Step; n: number | null; state: State; open: boolean; onToggle: () => void }) {
  const { can } = useWorkspace();
  const { home } = useEducation();
  const note = state.waiting ? tr('{n} with Meta', { n: state.waiting }) : state.done && state.count ? tr('{n} so far', { n: state.count }) : '';
  return (
    <li className={cn('rounded-2xl border bg-surface shadow-card transition-colors', open ? 'border-slate-300' : 'border-slate-200')}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-h-16 w-full items-center gap-4 rounded-2xl px-4 py-3 text-left sm:px-5">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-full text-sm font-semibold', state.done ? 'bg-emerald-600 text-white' : open ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-700')}>{state.done ? <Check className="size-5" aria-label={tr('Done')} /> : (n ?? <span className="size-2 rounded-full bg-slate-400" />)}</span>
        <span className="min-w-0 flex-1 text-[15px] font-medium text-ink">{tr(step.title)}</span>
        {note && <span className="shrink-0 text-sm text-slate-500">{note}</span>}
        <ChevronDown className={cn('size-4 shrink-0 text-slate-500 transition-[rotate]', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="fade-in px-4 pb-5 sm:pr-5 sm:pl-[4.75rem]">
          <ul className="list-disc space-y-1.5 pl-4 text-sm text-slate-600">
            {step.how.map((h) => (
              <li key={h}>{tr(h)}</li>
            ))}
          </ul>
          {can(step.needs) ? (
            <div className="mt-4 flex flex-wrap gap-2">
              <LinkButton variant={state.done ? 'secondary' : 'primary'} to={`${home}/${step.to}`}>
                {tr(step.button)} <ArrowRight className="size-4" />
              </LinkButton>
              {step.second && <LinkButton to={`${home}/${step.second.to}`}>{tr(step.second.label)}</LinkButton>}
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-500">{tr('The owner or an admin does this step.')}</p>
          )}
        </div>
      )}
    </li>
  );
}

/** On the dashboard until the main steps are done, or until somebody hides it. */
export function SetupStrip() {
  const { workspace, can } = useWorkspace();
  const { home } = useEducation();
  const [hidden, hide] = useSaved(`zc.setup.hidden.${workspace.id}`);
  const q = useSetup(can('batches:manage') && !hidden);
  if (hidden || !q.data) return null;
  const { done, of, next } = progress(q.data.steps);
  if (!next) return null;
  return (
    <section aria-label={tr('Setup guide')} className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border border-slate-200 bg-surface p-4 shadow-card sm:px-5">
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700">
        <Rocket className="size-5" aria-hidden />
      </span>
      <div className="min-w-48 flex-1">
        <p className="mb-2 text-sm text-slate-600">
          <span className="font-semibold text-ink">{tr('{done} of {of} steps done', { done, of })}</span> · {tr('Next: {step}', { step: tr(next.title) })}
        </p>
        <Bar done={done} of={of} />
      </div>
      <LinkButton variant="primary" to={`${home}/education/setup`}>
        {tr('Open the setup guide')} <ArrowRight className="size-4" />
      </LinkButton>
      <button type="button" onClick={() => hide('1')} className="text-sm text-slate-500 hover:text-ink">
        {tr('Hide')}
      </button>
    </section>
  );
}
