import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, GraduationCap, Phone, UserRound } from 'lucide-react';
import { useDeferredValue, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, LinkButton, LoadError, Select, Spinner, Tabs, errorMessage, fieldError } from '../../components/ui';
import { api, type Appointment } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { zonedLocalToIso } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { AppointmentDialog } from '../../pages/audience/AppointmentDialog';
import { AdmitDialog } from './AdmitDialog';
import { ApplicationTab, HistoryTab, LeadDetailFields, LeadDetailsForm, detailsOf, toDetails } from './EnquiryExtras';
import { Actions, SOURCES, demoStatus, useCourses, useEdu, useEducation, useStaff, whenLabel, type Enquiry, type Source, type Stage } from './shared';

const area = 'block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-900 focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none';

function Lookup({ phone }: { phone: string }) {
  const q = useDeferredValue(phone.trim());
  const found = useEdu<{ contact: { id: string; name: string } | null; enquiries: { id: string; studentName: string; course: string | null; owner: string | null }[]; students: { id: string; name: string }[] }>(`/enquiries/lookup?${new URLSearchParams({ phone: q })}`, q.replace(/\D/g, '').length >= 10).data;
  if (!found?.contact) return null;
  return (
    <Alert tone="info">
      {tr('This number is already saved as {name}.', { name: found.contact.name })}
      {found.students.length > 0 && ` ${tr('Student: {x}.', { x: found.students.map((s) => s.name).join(', ') })}`}
      {found.enquiries.length > 0 && ` ${tr('Open enquiry: {x}.', { x: found.enquiries.map((e) => [e.studentName, e.course ?? tr('no course yet'), e.owner && tr('with {name}', { name: e.owner })].filter(Boolean).join(', ')).join('; ') })}`}{' '}{tr('It will not be added twice.')}
    </Alert>
  );
}

export function NewEnquiryDialog({ onClose, onSaved, referredBy, initial }: { onClose: () => void; onSaved?: (e: Enquiry) => void; referredBy?: { id: string; name: string }; /** Already written down elsewhere, such as at the reception. */ initial?: { phone: string; contactName: string; note: string } }) {
  const { base, refresh, modern, branchId } = useEducation();
  const toast = useToast();
  const courses = useCourses().data?.courses.filter((c) => c.active) ?? [];
  const [more, setMore] = useState(() => detailsOf(null, branchId));
  const [f, setF] = useState({ phone: '', contactName: '', studentName: '', courseId: '', source: (referredBy ? 'referral' : 'walk_in') as Source, note: '', ...initial });
  const set = (change: Partial<typeof f>) => setF({ ...f, ...change });
  const save = useMutation({
    mutationFn: () => api.post<{ enquiry: Enquiry; merged: boolean }>(`${base}/enquiries`, { ...f, ...(modern ? toDetails(more) : {}), courseId: f.courseId || null, referredBy: referredBy?.id ?? null }),
    onSuccess: (r) => {
      refresh();
      if (r.merged) toast.info(tr('This person already had an open enquiry, so your details were added to it.'));
      else toast.success(tr('Enquiry added.'));
      onClose();
      onSaved?.(r.enquiry);
    },
  });
  return (
    <Modal title={referredBy ? tr('Referred by {name}', { name: referredBy.name }) : tr('New enquiry')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Phone number')} htmlFor="en-phone" error={fieldError(save.error, 'phone')}>
          <Input id="en-phone" type="tel" required autoFocus value={f.phone} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Lookup phone={f.phone} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr("Contact's name")} htmlFor="en-contact" hint={tr('The parent, or the student.')}>
            <Input id="en-contact" maxLength={120} value={f.contactName} onChange={(e) => set({ contactName: e.target.value })} />
          </Field>
          <Field label={tr("Student's name")} htmlFor="en-student" hint={tr('If different.')}>
            <Input id="en-student" maxLength={120} value={f.studentName} onChange={(e) => set({ studentName: e.target.value })} />
          </Field>
          <Field label={tr('Interested in')} htmlFor="en-course">
            <Select id="en-course" value={f.courseId} onChange={(e) => set({ courseId: e.target.value })}>
              <option value="">{tr('Not sure yet')}</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <SourceField value={f.source} onChange={(source) => set({ source })} />
        </div>
        <Field label={tr('Note')} htmlFor="en-note">
          <textarea id="en-note" rows={2} maxLength={2000} className={area} value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </Field>
        {modern && (
          <details className="rounded-xl border border-slate-200 p-4">
            <summary className="cursor-pointer text-sm font-medium text-ink">{tr('More details')}</summary>
            <div className="mt-4">
              <LeadDetailFields value={more} onChange={(c) => setMore({ ...more, ...c })} error={save.error} />
            </div>
          </details>
        )}
        {save.error != null && !fieldError(save.error, 'phone') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Add enquiry')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function SourceField({ value, onChange, disabled }: { value: Source; onChange: (s: Source) => void; disabled?: boolean }) {
  return (
    <Field label={tr('Source')} htmlFor="en-source">
      <Select id="en-source" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Source)}>
        {Object.entries(SOURCES)
          .filter(([k]) => k !== 'import' || value === 'import')
          .map(([k, label]) => (
            <option key={k} value={k}>
              {tr(label)}
            </option>
          ))}
      </Select>
    </Field>
  );
}

/** Asks why before an enquiry is marked as lost. */
export function LostDialog({ enquiry, onClose }: { enquiry: Enquiry; onClose: () => void }) {
  const { base, refresh } = useEducation();
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: tr('Marked as lost') }, mutationFn: () => api.patch(`${base}/enquiries/${enquiry.id}`, { stage: 'lost', lostReason: reason }), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={tr('{name}: why was it lost?', { name: enquiry.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="flex flex-wrap gap-2">
          {['Fees too high', 'Too far away', 'Joined somewhere else', 'Timing does not fit', 'No answer'].map((r) => (
            <Button key={r} type="button" variant={reason === r ? 'primary' : 'secondary'} onClick={() => setReason(r)}>
              {tr(r)}
            </Button>
          ))}
        </div>
        <Field label={tr('Reason')} htmlFor="lost-reason" error={fieldError(save.error, 'lostReason')}>
          <Input id="lost-reason" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {save.error != null && !fieldError(save.error, 'lostReason') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Mark as lost')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
    <dt className="text-slate-500">{label}</dt>
    <dd className="min-w-0 text-right text-slate-800">{children}</dd>
  </div>
);

/** One enquiry: who, what next, and the way to a demo or an admission. */
export function EnquiryDialog({ id, stages, onClose }: { id: string; stages: Stage[]; onClose: () => void }) {
  const { base, home, manage, tz, key, refresh, modern } = useEducation();
  const [tab, setTab] = useState<'overview' | 'application' | 'history'>('overview');
  const client = useQueryClient();
  const toast = useToast();
  const q = useEdu<{ enquiry: Enquiry }>(`/enquiries/${id}`);
  const courses = useCourses().data?.courses ?? [];
  const counsellors = useStaff().data?.counsellors ?? [];
  const [dialog, setDialog] = useState<'admit' | 'lost' | 'demo' | null>(null);
  const [action, setAction] = useState<{ note: string; at: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [studentName, setStudentName] = useState<string | null>(null);
  const done = (r: { enquiry: Enquiry }) => {
    client.setQueryData(key(`/enquiries/${id}`), r);
    refresh();
  };
  const edit = useMutation({ meta: { done: tr('Saved') }, mutationFn: (change: object) => api.patch<{ enquiry: Enquiry }>(`${base}/enquiries/${id}`, change), onSuccess: done });
  const next = useMutation({ meta: { done: tr('Saved') }, mutationFn: (a: { note: string; dueAt: string } | null) => api.put<{ enquiry: Enquiry }>(`${base}/enquiries/${id}/next-action`, { action: a }), onSuccess: (r) => (done(r), setAction(null)) });

  if (!q.data)
    return (
      <Modal title={tr('Enquiry')} onClose={onClose}>
        {q.error ? <LoadError error={q.error} what={tr('this enquiry')} onRetry={() => void q.refetch()} /> : <Spinner />}
      </Modal>
    );
  const e = q.data.enquiry;
  if (dialog === 'admit') return <AdmitDialog target={{ kind: 'enquiry', enquiry: e }} onClose={() => setDialog(null)} />;
  if (dialog === 'lost') return <LostDialog enquiry={e} onClose={() => setDialog(null)} />;
  if (dialog === 'demo')
    return (
      <AppointmentDialog
        appointment={null as Appointment | null}
        defaultAt={null}
        initialContact={e.contact ?? undefined}
        onClose={() => {
          setDialog(null);
          // A new demo moves the enquiry forward, never back.
          void q.refetch().then(({ data }) => {
            const now = data?.enquiry;
            const demo = stages.findIndex((s) => s.key === 'demo');
            if (now?.demo && now.demo.id !== e.demo?.id && now.status === 'open' && demo > stages.findIndex((s) => s.key === now.stage)) edit.mutate({ stage: 'demo' });
            else if (now?.demo && now.demo.id !== e.demo?.id) refresh();
          }, toast.error);
        }}
      />
    );

  const open = manage && e.status !== 'admitted';
  const error = edit.error ?? next.error;
  return (
    <Modal title={e.name} onClose={onClose} wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          {e.contact && (
            <>
              <a href={`tel:${e.contact.phone}`} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 bg-surface px-3.5 py-1.5 text-sm font-medium text-slate-800 shadow-key">
                <Phone className="size-4" /> {formatPhone(e.contact.phone)}
              </a>
              <LinkButton to={`${home}/contacts/${e.contact.id}`}>
                <UserRound className="size-4" />{' '}{tr('Chats and profile')}
              </LinkButton>
            </>
          )}
          {open && e.status === 'open' && (
            <>
              {e.contact && (
                <Button variant="secondary" onClick={() => setDialog('demo')}>
                  <CalendarPlus className="size-4" />{' '}{tr('Book demo')}
                </Button>
              )}
              <Button onClick={() => setDialog('admit')}>
                <GraduationCap className="size-4" />{' '}{tr('Admit')}
              </Button>
            </>
          )}
          {e.studentId && (
            <LinkButton variant="primary" to={`${home}/education/students/${e.studentId}`}>
              <GraduationCap className="size-4" />{' '}{tr('Open student')}
            </LinkButton>
          )}
        </div>
        {error != null && <Alert>{errorMessage(error)}</Alert>}
        {modern && (
          <Tabs
            label={tr('Lead')}
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'overview', label: tr('Overview') },
              { value: 'application', label: tr('Application') },
              { value: 'history', label: tr('Timeline and documents') },
            ]}
          />
        )}
        {tab === 'application' && <ApplicationTab enquiry={e} disabled={!manage || e.status !== 'open'} onSaved={done} />}
        {tab === 'history' && <HistoryTab enquiry={e} disabled={!manage} onSaved={done} />}
        {tab === 'overview' && (
          <>
        {e.status === 'lost' && <Alert tone="info">{tr('Lost: {x}. Move it to another stage to open it again.', { x: e.lostReason || tr('no reason given') })}</Alert>}

        {e.status === 'open' && (
          <section className="rounded-xl border border-slate-200 p-4">
            <h3 className="text-sm font-medium text-ink">{tr('Next action')}</h3>
            {action ? (
              <form
                className="mt-3 space-y-3"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  next.mutate({ note: action.note, dueAt: zonedLocalToIso(action.at, tz) });
                }}
              >
                <Input required maxLength={1000} aria-label={tr('What has to be done')} placeholder={tr('Call about the fees')} value={action.note} onChange={(ev) => setAction({ ...action, note: ev.target.value })} />
                <div className="flex flex-wrap gap-2">
                  <Input type="datetime-local" required className="w-full sm:w-56" aria-label={tr('When')} value={action.at} onChange={(ev) => setAction({ ...action, at: ev.target.value })} />
                  <Button type="submit" loading={next.isPending}>
                    {tr('Save')}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setAction(null)}>
                    {tr('Cancel')}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
                {e.nextAction ? (
                  <span className={new Date(e.nextAction.dueAt) < new Date() ? 'text-red-600' : undefined}>
                    {e.nextAction.note || tr('Follow up')}, {whenLabel(e.nextAction.dueAt, tz)}
                  </span>
                ) : (
                  <span>{tr('Nothing planned.')}</span>
                )}
                {manage && (
                  <span className="flex gap-2">
                    {e.nextAction && (
                      <Button variant="secondary" loading={next.isPending} onClick={() => next.mutate(null)}>
                        {tr('Done')}
                      </Button>
                    )}
                    <Button variant="secondary" onClick={() => setAction({ note: e.nextAction?.note ?? '', at: '' })}>
                      {e.nextAction ? tr('Change') : tr('Plan')}
                    </Button>
                  </span>
                )}
              </div>
            )}
          </section>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Stage')} htmlFor="eq-stage">
            <Select id="eq-stage" value={e.stage} disabled={!open} onChange={(ev) => (ev.target.value === 'lost' ? setDialog('lost') : ev.target.value === 'admitted' ? setDialog('admit') : edit.mutate({ stage: ev.target.value }))}>
              {!stages.some((s) => s.key === e.stage) && <option value={e.stage}>{e.stage}</option>}
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={tr('Interested in')} htmlFor="eq-course">
            <Select id="eq-course" value={e.course?.id ?? ''} disabled={!open} onChange={(ev) => edit.mutate({ courseId: ev.target.value || null })}>
              <option value="">{tr('Not sure yet')}</option>
              {courses
                .filter((c) => c.active || c.id === e.course?.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          </Field>
          <OwnerField value={e.owner} people={counsellors} disabled={!open} onChange={(ownerId) => edit.mutate({ ownerId })} />
          <SourceField value={e.source} disabled={!open} onChange={(source) => edit.mutate({ source })} />
          <Field label={tr("Student's name")} htmlFor="eq-name">
            <Input id="eq-name" maxLength={120} disabled={!open} value={studentName ?? e.studentName} onChange={(ev) => setStudentName(ev.target.value)} onBlur={() => studentName !== null && studentName.trim() !== e.studentName && edit.mutate({ studentName })} />
          </Field>
        </div>
        <Field label={tr('Note')} htmlFor="eq-note">
          <textarea id="eq-note" rows={3} maxLength={2000} className={area} disabled={!open} value={note ?? e.note} onChange={(ev) => setNote(ev.target.value)} onBlur={() => note !== null && note.trim() !== e.note && edit.mutate({ note })} />
        </Field>
        <dl className="divide-y divide-slate-100">
          {e.demo && (
            <Row label={tr('Demo')}>
              {e.demo.service}, {whenLabel(e.demo.startAt, tz)} <Badge tone={e.demo.status === 'no_show' ? 'red' : 'blue'}>{demoStatus(e.demo.status)}</Badge>
            </Row>
          )}
          {e.referredBy && (
            <Row label={tr('Referred by')}>
              <Link className="underline" to={`${home}/education/students/${e.referredBy.id}`}>
                {e.referredBy.name}
              </Link>
            </Row>
          )}
          <Row label={tr('Received')}>{whenLabel(e.createdAt, tz)}</Row>
        </dl>
            {modern && (
              <section className="border-t border-slate-200 pt-4">
                <h3 className="mb-3 text-sm font-semibold text-ink">{tr('More details')}</h3>
                <LeadDetailsForm enquiry={e} disabled={!open} onSaved={done} />
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function OwnerField({ value, people, onChange, disabled }: { value: Enquiry['owner']; people: { id: string; name: string }[]; onChange: (id: string | null) => void; disabled: boolean }) {
  return (
    <Field label={tr('Owner')} htmlFor="eq-owner">
      <Select id="eq-owner" value={value?.id ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{tr('No owner')}</option>
        {value && !people.some((p) => p.id === value.id) && <option value={value.id}>{value.name}</option>}
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}
