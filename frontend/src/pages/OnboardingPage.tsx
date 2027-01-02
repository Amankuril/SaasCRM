import { useQuery } from '@tanstack/react-query';
import { BriefcaseBusiness, Check, GraduationCap, Stethoscope } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { WorkspaceForm, defaultWorkspaceValues } from '../components/WorkspaceForm';
import { Alert, cn } from '../components/ui';
import { api, type Panel, type WorkspaceSummary } from '../lib/api';
import { AuthLayout } from '../layouts/AuthLayout';

const CHOICES: { panel: Panel; label: string; text: string; icon: typeof Check; industry: string | null }[] = [
  { panel: 'education', label: 'Education', text: 'Coaching, school or institute: admissions, students, batches and fees.', icon: GraduationCap, industry: 'Education' },
  { panel: 'clinic', label: 'Clinic', text: 'Clinic or hospital: appointments, patients, bills and recall.', icon: Stethoscope, industry: 'Healthcare / Clinic' },
  { panel: 'general', label: 'Other business', text: 'WhatsApp inbox, broadcasts, automations, calling and ads.', icon: BriefcaseBusiness, industry: null },
];
const nameOf = (p: Panel) => CHOICES.find((c) => c.panel === p)!.label;

export function OnboardingPage() {
  const { reload, workspaces, logout } = useAuth();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<Panel[]>([]);
  const [mode, setMode] = useState<'coaching' | 'school'>('coaching');
  const [half, setHalf] = useState<string | null>(null);
  // Panels created from this form, so trying again after a failure adds only what is missing.
  const [known] = useState(() => new Set(workspaces.map((w) => w.id)));
  const done = useRef(new Map<Panel, string>());
  const tried = useRef(false);
  const existing = workspaces.filter((w) => known.has(w.id));
  const offer = useQuery({ queryKey: ['workspace-offer'], queryFn: () => api.get<{ trial: boolean; trialDays: number }>('/workspaces/offer'), staleTime: 0 });

  const toggle = (panel: Panel) => {
    if (done.current.has(panel)) return;
    if (panel === 'general') return setPicked(picked.includes('general') ? [] : ['general']);
    const rest: Panel[] = picked.filter((p) => p !== 'general');
    setPicked(rest.includes(panel) ? rest.filter((p) => p !== panel) : CHOICES.map((c) => c.panel).filter((p) => p === panel || rest.includes(p)));
  };

  const [first, second] = picked;
  const { trial, trialDays } = offer.data ?? {};
  const next =
    !first || !offer.data || half
      ? null
      : trial
        ? `${nameOf(first)} starts with a free trial of ${trialDays} days.${second ? ` ${nameOf(second)} opens after you choose a plan and pay.` : ''}`
        : `Next you choose a plan. ${second ? 'Each panel opens after its' : 'It opens after your'} first payment.`;

  return (
    <AuthLayout title={existing.length ? 'Add a new panel' : 'Set up your business'} subtitle="Each panel has its own WhatsApp number, contacts, team and plan.">
      <fieldset className="mb-6">
        <legend className="text-sm font-medium text-slate-700">What is it for?</legend>
        <p className="mt-0.5 mb-2 text-xs text-slate-500">Run both an institute and a clinic? Choose both.</p>
        <div className="space-y-2">
          {CHOICES.map(({ panel, label, text, icon: Icon }) => {
            const on = picked.includes(panel);
            return (
              <button
                key={panel}
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(panel)}
                className={cn('flex w-full items-start gap-3 rounded-xl border bg-surface px-3.5 py-3 text-left transition-colors', on ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200 hover:border-slate-400')}
              >
                <Icon className="mt-0.5 size-5 shrink-0 text-slate-600" strokeWidth={1.5} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink">{label}</span>
                  <span className="block text-xs text-slate-500">{text}</span>
                </span>
                {on && <Check className="mt-0.5 size-4 shrink-0 text-brand-700" />}
              </button>
            );
          })}
        </div>
      </fieldset>

      {picked.includes('education') && (
        <fieldset className="mb-6">
          <legend className="text-sm font-medium text-slate-700">Which kind of institute?</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {(
              [
                ['coaching', 'Coaching', 'Courses and batches'],
                ['school', 'School', 'Classes and sections'],
              ] as const
            ).map(([value, label, text]) => (
              <label key={value} className={cn('cursor-pointer rounded-xl border bg-surface px-3.5 py-3 focus-within:ring-3 focus-within:ring-brand-600/15', mode === value ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200 hover:border-slate-400')}>
                <input type="radio" name="institute-kind" className="sr-only" checked={mode === value} onChange={() => setMode(value)} />
                <span className="block text-sm font-medium text-ink">{label}</span>
                <span className="block text-xs text-slate-500">{text}</span>
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-slate-500">You can change this later in Settings.</p>
        </fieldset>
      )}

      {picked.length > 0 && (
        <WorkspaceForm
          initial={{ ...defaultWorkspaceValues(), name: existing.find((w) => w.role === 'owner')?.name ?? '' }}
          showIndustry={first === 'general'}
          submitLabel={half ? 'Try again' : picked.length > 1 ? 'Create both panels' : 'Create'}
          onSubmit={async (values) => {
            // An earlier try may have reached the server without its answer reaching us.
            if (tried.current) for (const w of await reload()) if (!known.has(w.id) && w.role === 'owner') done.current.set(w.panel, w.id);
            tried.current = true;
            for (const panel of picked) {
              if (done.current.has(panel)) continue;
              try {
                const { workspace } = await api.post<{ workspace: WorkspaceSummary }>('/workspaces', { ...values, panel, ...(panel === 'education' ? { mode } : {}), industry: CHOICES.find((c) => c.panel === panel)!.industry ?? (values.industry || null) });
                done.current.set(panel, workspace.id);
              } catch (err) {
                if (done.current.size) setHalf(`${[...done.current.keys()].map(nameOf).join(' and ')} is ready. ${nameOf(panel)} could not be created yet.`);
                throw err;
              }
            }
            await reload();
            navigate(picked.length > 1 ? '/panels' : `/w/${done.current.get(picked[0]!)}`);
          }}
        >
          {half && <Alert tone="info">{half}</Alert>}
          {next && <p className="text-sm text-slate-600">{next}</p>}
        </WorkspaceForm>
      )}

      <div className="mt-6 flex justify-between gap-4 text-sm">
        {workspaces[0] ? (
          <button type="button" onClick={() => navigate('/')} className="text-slate-500 hover:text-slate-700">
            ← Back to {existing.length ? 'your panel' : 'the app'}
          </button>
        ) : (
          <span />
        )}
        <button type="button" onClick={() => void logout()} className="text-slate-500 hover:text-slate-700">
          Log out
        </button>
      </div>
    </AuthLayout>
  );
}
