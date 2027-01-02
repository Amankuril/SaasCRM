import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, LoadError, Select, Spinner, Toggle, cn, errorMessage, fieldError } from '../../components/ui';
import { useSwitchLayout, type Branch } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type Institute, type ServiceKey } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { fromMinor, moneyStep, toMinor } from '../../modules/fees/shared';
import { Section } from './shared';

interface Answer {
  institute: Institute;
  branches: Branch[];
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function useInstitute() {
  const { workspace } = useWorkspace();
  const base = `/workspaces/${workspace.id}/education`;
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['education', workspace.id, '/institute'], queryFn: () => api.get<Answer>(`${base}/institute`) });
  /** The menu, the words and the header all follow these settings. */
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['workspace', workspace.id] });
    void client.invalidateQueries({ queryKey: ['education', workspace.id] });
  };
  return { base, q, refresh };
}

/** Everything about the institute itself: kind, contact, branches, years, working days and rules. */
export function InstituteTab() {
  const { workspace, can } = useWorkspace();
  const { q } = useInstitute();
  const editable = can('workspace:update') && workspace.status !== 'suspended';
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the institute settings')} onRetry={() => void q.refetch()} />;
  const { institute, branches } = q.data;
  return (
    <div className="space-y-6" key={workspace.id}>
      {!editable && (
        <div className="max-w-3xl">
          <Alert tone="info">{tr('Only owners and admins can change these settings.')}</Alert>
        </div>
      )}
      <Design institute={institute} editable={editable} />
      <Details institute={institute} editable={editable} />
      <Branches branches={branches} editable={editable} />
      <Years institute={institute} editable={editable} />
      <Terms institute={institute} editable={editable} />
      <Departments institute={institute} editable={editable} />
      <Grades institute={institute} editable={editable} />
      <Services institute={institute} editable={editable} />
      <Portal institute={institute} editable={editable} />
      <Rules institute={institute} editable={editable} />
    </div>
  );
}

function usePatch(done?: () => void) {
  const { base, refresh } = useInstitute();
  return useMutation({ meta: { done: tr('Saved') }, mutationFn: (body: Partial<Institute> | object) => api.patch(`${base}/institute`, body), onSuccess: () => (refresh(), done?.()) });
}

function Design({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const change = useSwitchLayout();
  return (
    <Section title={tr('Design')} description={tr('The institute design has its own menu, dashboard and header. It changes for everyone here, and no data changes. You can switch back at any time.')}>
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={i.newUi ? 'green' : 'gray'}>{i.newUi ? tr('New design') : tr('Earlier design')}</Badge>
        {editable && (
          <Button variant="secondary" loading={change.isPending} onClick={() => change.mutate(!i.newUi)}>
            {i.newUi ? tr('Go back to the earlier design') : tr('Switch to the new design')}
          </Button>
        )}
      </div>
    </Section>
  );
}

function Details({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const [f, setF] = useState({ mode: i.mode, address: i.address, phone: i.phone, email: i.email, website: i.website, workingDays: i.workingDays });
  const save = usePatch();
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Section title={tr('Institute')} description={tr('The address and contact are printed on ID cards, certificates and reports. Name, logo and time zone are under Business.')}>
      <form className="max-w-3xl space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate(f))}>
        <fieldset disabled={!editable} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('Kind of institute')} htmlFor="in-mode" hint={f.mode === 'school' ? tr('The app says class and section.') : tr('The app says course and batch.')}>
              <Select id="in-mode" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as Institute['mode'] })}>
                <option value="coaching">{tr('Coaching')}</option>
                <option value="school">{tr('School')}</option>
              </Select>
            </Field>
            <Field label={tr('Phone')} htmlFor="in-phone" error={err('phone')}>
              <Input id="in-phone" type="tel" maxLength={30} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
            </Field>
            <Field label={tr('Email')} htmlFor="in-email" error={err('email')}>
              <Input id="in-email" type="email" maxLength={254} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            </Field>
            <Field label={tr('Website')} htmlFor="in-web" error={err('website')}>
              <Input id="in-web" type="url" placeholder="https://" maxLength={300} value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
            </Field>
          </div>
          <Field label={tr('Address')} htmlFor="in-address" error={err('address')}>
            <Input id="in-address" maxLength={500} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
          </Field>
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">{tr('Working days')}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {DAYS.map((d, n) => {
                const on = f.workingDays.includes(n);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => setF({ ...f, workingDays: on ? f.workingDays.filter((x) => x !== n) : [...f.workingDays, n].sort() })} className={cn('h-9 rounded-full border px-3.5 text-sm font-medium', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 text-slate-600 hover:border-slate-400')}>
                    {tr(d)}
                  </button>
                );
              })}
            </div>
            {err('workingDays') && <p className="mt-1 text-xs text-red-600">{err('workingDays')}</p>}
          </fieldset>
        </fieldset>
        {save.error != null && !['phone', 'email', 'website', 'address', 'workingDays'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        {editable && (
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        )}
      </form>
    </Section>
  );
}

function Branches({ branches, editable }: { branches: Branch[]; editable: boolean }) {
  const { base, refresh } = useInstitute();
  const toast = useToast();
  const [open, setOpen] = useState<Branch | 'new' | null>(null);
  const change = useMutation({ meta: { done: tr('Saved') }, mutationFn: ({ b, active }: { b: Branch; active: boolean }) => api.patch(`${base}/branches/${b.id}`, { active }), onSuccess: refresh, onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (b: Branch) => api.delete(`${base}/branches/${b.id}`), onSuccess: refresh, onError: toast.error });
  return (
    <Section title={tr('Branches')} description={tr('With two or more branches, a branch choice appears in the header. Team members can be limited to their branches under Team.')}>
      <ul className="max-w-3xl divide-y divide-slate-100">
        {branches.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
            <span className="min-w-0 flex-1 basis-48">
              <span className="font-medium text-ink">{b.name}</span> {b.isMain && <Badge>{tr('Main')}</Badge>} {!b.active && <Badge tone="amber">{tr('Closed')}</Badge>}
              <span className="block truncate text-xs text-slate-500">{[b.address, b.phone].filter(Boolean).join(' · ')}</span>
            </span>
            {editable && (
              <>
                <Button variant="secondary" onClick={() => setOpen(b)}>
                  {tr('Edit')}
                </Button>
                {!b.isMain && (
                  <>
                    <Button variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ b, active: !b.active })}>
                      {b.active ? tr('Close') : tr('Open again')}
                    </Button>
                    <Button variant="ghost" aria-label={tr('Delete {x}', { x: b.name })} disabled={remove.isPending} onClick={() => confirmThen(tr('Delete {x}? This cannot be undone.', { x: b.name }), () => remove.mutate(b))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
        {!branches.length && <li className="py-2 text-sm text-slate-500">{tr('No branches yet: everything belongs to the one institute.')}</li>}
      </ul>
      {editable && (
        <Button variant="secondary" className="mt-3" onClick={() => setOpen('new')}>
          <Plus className="size-4" /> {tr('Add branch')}
        </Button>
      )}
      {open && <BranchDialog branch={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </Section>
  );
}

function BranchDialog({ branch: b, onClose }: { branch: Branch | null; onClose: () => void }) {
  const { base, refresh } = useInstitute();
  const [f, setF] = useState({ name: b?.name ?? '', address: b?.address ?? '', phone: b?.phone ?? '' });
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => (b ? api.patch(`${base}/branches/${b.id}`, f) : api.post(`${base}/branches`, f)), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={b ? tr('Edit branch') : tr('Add branch')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Name')} htmlFor="br-name" error={fieldError(save.error, 'name')}>
          <Input id="br-name" required autoFocus maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={tr('Address')} htmlFor="br-address">
          <Input id="br-address" maxLength={500} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
        </Field>
        <Field label={tr('Phone')} htmlFor="br-phone">
          <Input id="br-phone" type="tel" maxLength={30} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
        {save.error != null && !fieldError(save.error, 'name') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type Year = Omit<Institute['years'][number], 'id'> & { id?: string };
function Years({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const [years, setYears] = useState<Year[]>(i.years);
  const save = usePatch();
  const set = (n: number, c: Partial<Year>) => setYears(years.map((y, j) => (j === n ? { ...y, ...c } : c.current ? { ...y, current: false } : y)));
  const add = () => {
    const last = years.at(-1);
    const from = last ? Number(last.start.slice(0, 4)) + 1 : new Date().getFullYear() - (new Date().getMonth() < 3 ? 1 : 0);
    setYears([...years, { name: `${from}-${String((from + 1) % 100).padStart(2, '0')}`, start: `${from}-04-01`, end: `${from + 1}-03-31`, current: !years.length }]);
  };
  return (
    <Section title={tr('Academic years')} description={tr('The current year is used on the dashboard and on printed papers.')}>
      <form className="max-w-3xl space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate({ years }))}>
        <fieldset disabled={!editable} className="space-y-3">
          {years.map((y, n) => (
            <div key={y.id ?? `new-${n}`} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
              <Input aria-label={tr('Name')} required maxLength={40} value={y.name} onChange={(e) => set(n, { name: e.target.value })} />
              <Input aria-label={tr('First day')} type="date" required value={y.start} onChange={(e) => set(n, { start: e.target.value })} />
              <Input aria-label={tr('Last day')} type="date" required min={y.start} value={y.end} onChange={(e) => set(n, { end: e.target.value })} />
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="radio" name="current-year" checked={y.current} onChange={() => set(n, { current: true })} /> {tr('Current')}
              </label>
              {editable && (
                <Button type="button" variant="ghost" aria-label={tr('Remove {x}', { x: y.name })} onClick={() => setYears(years.filter((_, j) => j !== n))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
          ))}
          {!years.length && <p className="text-sm text-slate-500">{tr('No academic year yet.')}</p>}
        </fieldset>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        {editable && (
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={add}>
              <Plus className="size-4" /> {tr('Add year')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {tr('Save')}
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

function Terms({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const [terms, setTerms] = useState<(Omit<Institute['terms'][number], 'id'> & { id?: string })[]>(i.terms);
  const save = usePatch();
  const set = (n: number, c: Partial<Institute['terms'][number]>) => setTerms(terms.map((x, j) => (j === n ? { ...x, ...c } : x)));
  return (
    <Section title={tr('Terms or semesters')} description={tr('Optional. An exam can belong to a term.')}>
      <form className="max-w-3xl space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate({ terms }))}>
        <fieldset disabled={!editable} className="space-y-3">
          {terms.map((x, n) => (
            <div key={x.id ?? `new-${n}`} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
              <Input className="max-sm:col-span-2" aria-label={tr('Name')} required maxLength={40} placeholder={tr('Term 1')} value={x.name} onChange={(e) => set(n, { name: e.target.value })} />
              <Input aria-label={tr('First day')} type="date" required value={x.start} onChange={(e) => set(n, { start: e.target.value })} />
              <Input aria-label={tr('Last day')} type="date" required min={x.start} value={x.end} onChange={(e) => set(n, { end: e.target.value })} />
              {editable && (
                <Button type="button" variant="ghost" aria-label={tr('Remove {x}', { x: x.name })} onClick={() => setTerms(terms.filter((_, j) => j !== n))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
          ))}
          {!terms.length && <p className="text-sm text-slate-500">{tr('No terms yet.')}</p>}
        </fieldset>
        {save.error != null && <Alert>{fieldError(save.error, 'terms') ?? errorMessage(save.error)}</Alert>}
        {editable && (
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={() => setTerms([...terms, { name: '', start: terms.at(-1)?.end ?? '', end: '' }])}>
              <Plus className="size-4" /> {tr('Add term')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {tr('Save')}
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

function Departments({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const [name, setName] = useState('');
  const save = usePatch(() => setName(''));
  return (
    <Section title={tr('Departments')} description={tr('Optional. A course can belong to a department, such as Science or Commerce.')}>
      <div className="max-w-3xl space-y-3">
        <ul className="flex flex-wrap gap-2">
          {i.departments.map((d) => (
            <li key={d} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-1 pr-1 pl-3 text-sm text-slate-700">
              {d}
              {editable && (
                <button type="button" disabled={save.isPending} className="rounded-full p-1 hover:bg-slate-200" aria-label={tr('Remove {x}', { x: d })} onClick={() => save.mutate({ departments: i.departments.filter((x) => x !== d) })}>
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
          {!i.departments.length && <li className="text-sm text-slate-500">{tr('No departments yet.')}</li>}
        </ul>
        {editable && (
          <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), save.mutate({ departments: [...i.departments, name.trim()] }))}>
            <Input className="max-w-xs" required maxLength={60} aria-label={tr('New department')} placeholder={tr('Science')} value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" variant="secondary" loading={save.isPending} disabled={!name.trim() || i.departments.includes(name.trim())}>
              {tr('Add')}
            </Button>
          </form>
        )}
        {save.error != null && <Alert>{fieldError(save.error, 'departments') ?? errorMessage(save.error)}</Alert>}
      </div>
    </Section>
  );
}

function Grades({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const [grades, setGrades] = useState(i.grades.map((g) => ({ name: g.name, from: String(g.from) })));
  const [pass, setPass] = useState(String(i.passPercent));
  const save = usePatch();
  const set = (n: number, c: Partial<{ name: string; from: string }>) => setGrades(grades.map((g, j) => (j === n ? { ...g, ...c } : g)));
  return (
    <Section title={tr('Grades and passing')} description={tr('Used in exam results and report cards. A result that is already published keeps its grades.')}>
      <form className="max-w-md space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate({ grades: grades.map((g) => ({ name: g.name.trim(), from: Number(g.from) })).sort((a, b) => b.from - a.from), passPercent: Number(pass) }))}>
        <fieldset disabled={!editable} className="space-y-3">
          <Field label={tr('Percent needed to pass')} htmlFor="gr-pass" error={fieldError(save.error, 'passPercent')}>
            <Input id="gr-pass" type="number" className="max-w-32" required min={0} max={100} value={pass} onChange={(e) => setPass(e.target.value)} />
          </Field>
          {grades.map((g, n) => (
            <div key={n} className="flex items-center gap-2 text-sm text-slate-600">
              <Input className="w-24" aria-label={tr('Grade')} required maxLength={10} value={g.name} onChange={(e) => set(n, { name: e.target.value })} />
              <span className="shrink-0">{tr('from')}</span>
              <Input className="w-24" type="number" aria-label={tr('From percent')} required min={0} max={100} step="any" value={g.from} onChange={(e) => set(n, { from: e.target.value })} />
              <span>%</span>
              {editable && (
                <Button type="button" variant="ghost" aria-label={tr('Remove {x}', { x: g.name })} onClick={() => setGrades(grades.filter((_, j) => j !== n))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
          ))}
        </fieldset>
        {save.error != null && !fieldError(save.error, 'passPercent') && <Alert>{fieldError(save.error, 'grades') ?? errorMessage(save.error)}</Alert>}
        {editable && (
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={() => setGrades([...grades, { name: '', from: '' }])}>
              <Plus className="size-4" /> {tr('Add grade')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {tr('Save')}
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

const SERVICES: [ServiceKey, string, string][] = [
  ['reception', 'Reception', 'A register of visitors at the front desk.'],
  ['transport', 'Transport', 'Buses, routes, stops and the monthly transport fee.'],
  ['library', 'Library', 'Books, lending and fines for late books.'],
  ['hostel', 'Hostel', 'Rooms, beds, roll call and the monthly hostel fee.'],
];
/** What the institute has. A part that is off is in nobody's menu; its data stays. */
function Services({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const { workspace } = useWorkspace();
  const save = usePatch();
  const rules = usePatch();
  const [f, setF] = useState({ days: String(i.library.days), max: String(i.library.max), fine: fromMinor(i.library.finePerDay, workspace.currency) });
  return (
    <Section title={tr('School services')} description={tr('Switch on only what you have. Nothing is deleted when you switch a service off.')}>
      <div className="max-w-3xl space-y-4">
        {SERVICES.map(([k, label, hint]) => (
          <div key={k} className={cn('flex items-start gap-3', !editable && 'pointer-events-none opacity-60')}>
            <Toggle label={tr(label)} checked={i.services[k]} disabled={save.isPending} onChange={(on) => save.mutate({ services: { [k]: on } })} />
            <span className="text-sm">
              <span className="block font-medium text-ink">{tr(label)}</span>
              <span className="block text-slate-500">{tr(hint)}</span>
            </span>
          </div>
        ))}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        {i.services.library && (
          <form className="space-y-3 border-t border-slate-100 pt-4" onSubmit={(e) => (e.preventDefault(), rules.mutate({ library: { days: Number(f.days), max: Number(f.max), finePerDay: toMinor(f.fine || '0', workspace.currency) } }))}>
            <h3 className="text-sm font-medium text-slate-700">{tr('Rules of the library')}</h3>
            <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-3">
              <Field label={tr('Days for a book')} htmlFor="lb-days">
                <Input id="lb-days" type="number" required min={1} max={365} value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} />
              </Field>
              <Field label={tr('Books for one student')} htmlFor="lb-max">
                <Input id="lb-max" type="number" required min={1} max={50} value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} />
              </Field>
              <Field label={tr('Fine for each late day')} htmlFor="lb-fine">
                <Input id="lb-fine" type="number" min={0} step={moneyStep(workspace.currency)} value={f.fine} onChange={(e) => setF({ ...f, fine: e.target.value })} />
              </Field>
            </fieldset>
            {rules.error != null && <Alert>{fieldError(rules.error, 'library') ?? errorMessage(rules.error)}</Alert>}
            {editable && (
              <Button type="submit" variant="secondary" loading={rules.isPending}>
                {tr('Save')}
              </Button>
            )}
          </form>
        )}
      </div>
    </Section>
  );
}

/** The page families sign in to. Off until the institute turns it on. */
function Portal({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const save = usePatch();
  const link = `${window.location.origin}/portal/${workspace.id}`;
  return (
    <Section title={tr('Parent and student portal')} description={tr('Families sign in with their WhatsApp number and a code. They see only their own children: timetable, homework, study material, attendance, results, fees and notices.')}>
      <div className="max-w-3xl space-y-4">
        <div className={cn('flex items-start gap-3', !editable && 'pointer-events-none opacity-60')}>
          <Toggle label={tr('Portal is open')} checked={i.portal} onChange={(portal) => save.mutate({ portal })} />
          <span className="text-sm">
            <span className="block font-medium text-ink">{tr('Portal is open')}</span>
            <span className="block text-slate-500">{tr('The code goes out on WhatsApp, so your number must be connected and a code template approved.')}</span>
          </span>
        </div>
        {i.portal && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <a href={link} target="_blank" rel="noreferrer" className="min-w-0 font-medium break-all text-brand-700 hover:underline">
              {link}
            </a>
            <Button type="button" variant="secondary" onClick={() => void navigator.clipboard.writeText(link).then(() => toast.success(tr('Link copied')), toast.error)}>
              {tr('Copy link')}
            </Button>
          </div>
        )}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
      </div>
    </Section>
  );
}

/** Age, consent and refunds. */
function Admission({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const { workspace } = useWorkspace();
  const save = usePatch();
  const a = i.admission;
  const [f, setF] = useState({ minAge: String(a.minAge), refundDays: String(a.refundDays), refundKeep: fromMinor(a.refundKeep, workspace.currency) });
  return (
    <div className={cn('space-y-4 rounded-xl border border-slate-200 p-4', !editable && 'pointer-events-none opacity-60')}>
      <div className="flex items-start gap-3">
        <Toggle label={tr('Admit students under 18 only with the consent of a parent')} checked={a.needConsent} onChange={(needConsent) => save.mutate({ admission: { needConsent } })} />
        <span className="text-sm">
          <span className="block font-medium text-ink">{tr('Admit students under 18 only with the consent of a parent')}</span>
          <span className="block text-slate-500">{tr('The admission form then asks for the date of birth and for the answer of the parent.')}</span>
        </span>
      </div>
      <form
        className="grid items-end gap-4 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ admission: { minAge: Number(f.minAge || 0), refundDays: Number(f.refundDays), refundKeep: toMinor(f.refundKeep || '0', workspace.currency) } });
        }}
      >
        <Field label={tr('Youngest age (0 = any)')} htmlFor="ru-age">
          <Input id="ru-age" type="number" min={0} max={30} value={f.minAge} onChange={(e) => setF({ ...f, minAge: e.target.value })} />
        </Field>
        <Field label={tr('Refund within days')} htmlFor="ru-days">
          <Input id="ru-days" type="number" required min={1} max={90} value={f.refundDays} onChange={(e) => setF({ ...f, refundDays: e.target.value })} />
        </Field>
        <Field label={tr('Charge not returned')} htmlFor="ru-keep">
          <Input id="ru-keep" type="number" min={0} step={moneyStep(workspace.currency)} value={f.refundKeep} onChange={(e) => setF({ ...f, refundKeep: e.target.value })} />
        </Field>
        <Button type="submit" variant="secondary" loading={save.isPending}>
          {tr('Save')}
        </Button>
      </form>
      {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
    </div>
  );
}

function Rules({ institute: i, editable }: { institute: Institute; editable: boolean }) {
  const save = usePatch();
  const row = (k: 'requirePayment' | 'showCatalog', label: string, hint: string) => (
    <div className={cn('flex items-start gap-3', !editable && 'pointer-events-none opacity-60')}>
      <Toggle label={label} checked={i[k]} onChange={(on) => save.mutate({ [k]: on })} />
      <span className="text-sm">
        <span className="block font-medium text-ink">{label}</span>
        <span className="block text-slate-500">{hint}</span>
      </span>
    </div>
  );
  return (
    <Section title={tr('Rules')}>
      <div className="max-w-3xl space-y-4">
        {row('requirePayment', tr('Confirm an admission only with its first payment'), tr('An enquiry becomes a student only when a payment is recorded with it. A full discount needs no payment.'))}
        <Admission institute={i} editable={editable} />
        {row('showCatalog', tr('Show products and orders in the menu'), tr('For institutes that sell books or uniforms on WhatsApp. Hidden pages keep working.'))}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
      </div>
    </Section>
  );
}
