import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, Pencil, Phone, Plus, Trash2, Upload, UserRound } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { InvoiceList } from '../fees/InvoiceList';
import { dayLabel, feeMoney, moneyStep, toMinor, todayIn, useFeeAccess } from '../fees/shared';
import { AdmitDialog } from './AdmitDialog';
import { NewEnquiryDialog } from './EnquiryDialog';
import { PlanFields, newPlan, planGap, toPlan } from './PlanFields';
import { Actions, AttendancePct, StudentBadge, seatsLeft, useBatches, useCourses, useEdu, useEducation, whenLabel, type StudentStatus } from './shared';

interface Enrolment {
  id: string;
  course: { id: string; name: string };
  batch: { id: string; name: string } | null;
  status: StudentStatus;
  startedOn: string;
  endedOn: string | null;
  endReason: string;
  hasPlan: boolean;
  endsOn: string | null;
}
interface Detail {
  student: { id: string; number: number; name: string; status: StudentStatus; joinedOn: string; guardianName: string; guardianRelation: string; contact: { id: string; name: string; phone: string } | null; phone: string | null; birthDate: string | null; address: string; referredBy: { id: string; name: string } | null };
  enrolments: Enrolment[];
  attendance: { pct: number | null; recent: { day: string; status: 'present' | 'absent' | 'late' }[] };
  tests: { id: string; name: string; day: string; maxMarks: number; marks: number | null }[];
  files: { id: string; label: string; name: string; size: number; createdAt: string }[];
  referred: { students: { id: string; name: string }[]; openEnquiries: number } | null;
  timeline: { at: string; kind: string; text: string; by: string | null }[] | null;
}
type Dialog = { kind: 'edit' | 'next' | 'charge' | 'refer' } | { kind: 'move' | 'left' | 'plan'; enrolment: Enrolment } | null;

const KIND: Record<string, string> = { event: 'Update', note: 'Note', complaint: 'Complaint', message_in: 'Message received', message_out: 'Message sent', call: 'Call', visit: 'Appointment', payment: 'Payment', absent: 'Attendance' };
const area = 'block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-900 focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none';

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-medium text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}
const Nothing = ({ children }: { children: ReactNode }) => <p className="text-sm text-slate-500">{children}</p>;

export function StudentPage() {
  const { studentId = '' } = useParams();
  const { base, home, tz, teacher, staff, manage, fees, key, refresh } = useEducation();
  const money = useFeeAccess();
  const client = useQueryClient();
  const q = useEdu<Detail>(`/students/${studentId}`);
  const [tab, setTab] = useState<'overview' | 'fees' | 'timeline'>('overview');
  const [dialog, setDialog] = useState<Dialog>(null);
  const url = `${base}/students/${studentId}`;
  const update = (d: Detail) => {
    client.setQueryData(key(`/students/${studentId}`), d);
    refresh();
  };
  const complete = useMutation({ meta: { done: 'Course completed' }, mutationFn: (e: Enrolment) => api.post<Detail>(`${url}/enrolments/${e.id}/end`, { as: 'completed' }), onSuccess: update });

  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what="this student" onRetry={() => void q.refetch()} />;
  const { student: s, enrolments, attendance, tests, files, referred, timeline } = q.data;
  const close = () => setDialog(null);
  const facts = [
    s.contact && ['Parent', [s.guardianName, s.guardianRelation && `(${s.guardianRelation})`, formatPhone(s.contact.phone)].filter(Boolean).join(' ')],
    s.phone && ['Own number', formatPhone(s.phone)],
    s.birthDate && ['Date of birth', dayLabel(s.birthDate)],
    s.address && ['Address', s.address],
    ['Joined', dayLabel(s.joinedOn)],
  ].filter((x): x is [string, string] => !!x);

  return (
    <>
      <PageHeader
        title={s.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Student #{s.number} <StudentBadge status={s.status} /> <AttendancePct value={attendance.pct} />
          </span>
        }
        actions={
          <>
            {s.contact && (
              <a href={`tel:${s.contact.phone}`} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 bg-surface px-3.5 py-1.5 text-sm font-medium text-slate-800 shadow-key">
                <Phone className="size-4" /> Call
              </a>
            )}
            {s.contact && staff && (
              <LinkButton to={`${home}/contacts/${s.contact.id}`}>
                <UserRound className="size-4" /> Chats
              </LinkButton>
            )}
            {manage && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'edit' })}>
                <Pencil className="size-4" /> Edit
              </Button>
            )}
          </>
        }
      />
      {!teacher && (
        <div className="mb-4">
          <Tabs label="Student" value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, ...(money.view ? [{ value: 'fees' as const, label: 'Fees' }] : []), ...(timeline ? [{ value: 'timeline' as const, label: 'Timeline' }] : [])]} />
        </div>
      )}

      {tab === 'fees' && (
        <>
          {money.manage && (
            <div className="mb-3 flex justify-end">
              <Button variant="secondary" onClick={() => setDialog({ kind: 'charge' })}>
                <Plus className="size-4" /> Add a charge
              </Button>
            </div>
          )}
          <InvoiceList subjectId={s.id} />
        </>
      )}
      {tab === 'timeline' && timeline && <Timeline items={timeline} tz={tz} url={url} manage={manage} onSaved={update} />}
      {tab === 'overview' && (
        <div className="grid items-start grid-cols-1 gap-4 lg:grid-cols-2">
          <Section
            title="Courses"
            action={
              manage && (
                <Button variant="secondary" onClick={() => setDialog({ kind: 'next' })}>
                  <Plus className="size-4" /> Next course
                </Button>
              )
            }
          >
            {complete.error != null && <Alert>{errorMessage(complete.error)}</Alert>}
            <ul className="divide-y divide-slate-100">
              {enrolments.map((e) => (
                <li key={e.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{e.course.name}</p>
                      <p className="text-xs text-slate-500">
                        {e.batch?.name ?? 'No batch yet'} · from {dayLabel(e.startedOn)}
                        {e.endedOn ? ` to ${dayLabel(e.endedOn)}` : e.endsOn ? `, batch ends ${dayLabel(e.endsOn)}` : ''}
                        {e.endReason && ` · ${e.endReason}`}
                      </p>
                    </div>
                    <StudentBadge status={e.status} />
                  </div>
                  {manage && e.status === 'active' && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setDialog({ kind: 'move', enrolment: e })}>
                        {e.batch ? 'Move batch' : 'Choose batch'}
                      </Button>
                      {!e.hasPlan && fees && (
                        <Button variant="secondary" onClick={() => setDialog({ kind: 'plan', enrolment: e })}>
                          Add fee plan
                        </Button>
                      )}
                      <Button variant="secondary" loading={complete.isPending} onClick={() => confirmThen(`Complete ${e.course.name}? The seat becomes free. Unpaid bills stay open.`, () => complete.mutate(e), 'Complete')}>
                        Completed
                      </Button>
                      <Button variant="ghost" onClick={() => setDialog({ kind: 'left', enrolment: e })}>
                        Left
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Section>

          {!teacher && (
            <Section title="Details">
              <dl className="divide-y divide-slate-100 text-sm">
                {facts.map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-4 py-2">
                    <dt className="text-slate-500">{label}</dt>
                    <dd className="min-w-0 text-right break-words text-slate-800">{value}</dd>
                  </div>
                ))}
                {s.referredBy && (
                  <div className="flex justify-between gap-4 py-2">
                    <dt className="text-slate-500">Referred by</dt>
                    <dd>
                      <Link className="underline" to={`${home}/education/students/${s.referredBy.id}`}>
                        {s.referredBy.name}
                      </Link>
                    </dd>
                  </div>
                )}
              </dl>
            </Section>
          )}

          <Section title="Attendance">
            {attendance.recent.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {attendance.recent.map((a, i) => (
                  <li key={a.day + i} className={cn('rounded-lg px-2 py-1 text-xs', a.status === 'absent' ? 'bg-red-50 text-red-700' : a.status === 'late' ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700')}>
                    {dayLabel(a.day).replace(/ \d{4}$/, '')} {a.status}
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>Not marked yet.</Nothing>
            )}
          </Section>

          <Section title="Test marks">
            {tests.length ? (
              <ul className="divide-y divide-slate-100 text-sm">
                {tests.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3 py-2">
                    <span className="min-w-0 truncate text-slate-700">
                      {t.name} <span className="text-xs text-slate-500">{dayLabel(t.day)}</span>
                    </span>
                    <span className="shrink-0 font-medium text-ink tabular-nums">{t.marks === null ? 'Not taken' : `${t.marks} / ${t.maxMarks}`}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>No tests yet.</Nothing>
            )}
          </Section>

          {staff && <Files files={files} url={url} manage={manage} />}

          {referred && (
            <Section
              title="Referrals"
              action={
                manage && (
                  <Button variant="secondary" onClick={() => setDialog({ kind: 'refer' })}>
                    <Plus className="size-4" /> Add a referral
                  </Button>
                )
              }
            >
              {referred.students.length ? (
                <ul className="space-y-1 text-sm">
                  {referred.students.map((r) => (
                    <li key={r.id}>
                      <Link className="underline" to={`${home}/education/students/${r.id}`}>
                        {r.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Nothing>Nobody admitted through this student yet.</Nothing>
              )}
              {referred.openEnquiries > 0 && <p className="mt-2 text-xs text-slate-500">{referred.openEnquiries} open enquiries</p>}
            </Section>
          )}
        </div>
      )}

      {dialog?.kind === 'edit' && <EditDialog student={s} url={url} onClose={close} onSaved={update} />}
      {dialog?.kind === 'next' && <AdmitDialog target={{ kind: 'next', student: s }} onClose={close} />}
      {dialog?.kind === 'refer' && <NewEnquiryDialog referredBy={s} onClose={close} />}
      {dialog?.kind === 'charge' && <ChargeDialog url={url} onClose={close} />}
      {dialog?.kind === 'move' && <MoveDialog enrolment={dialog.enrolment} url={url} onClose={close} onSaved={update} />}
      {dialog?.kind === 'left' && <LeftDialog enrolment={dialog.enrolment} url={url} onClose={close} onSaved={update} />}
      {dialog?.kind === 'plan' && <PlanDialog enrolment={dialog.enrolment} url={url} onClose={close} onSaved={update} />}
    </>
  );
}

function Timeline({ items, tz, url, manage, onSaved }: { items: NonNullable<Detail['timeline']>; tz: string; url: string; manage: boolean; onSaved: (d: Detail) => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: (kind: 'note' | 'complaint') => api.post<Detail & { ticket: number | null }>(`${url}/notes`, { kind, text }),
    onSuccess: (r) => {
      setText('');
      toast.success(r.ticket ? `Complaint saved. Ticket #${r.ticket} is on the task board.` : 'Note saved.');
      onSaved(r);
    },
  });
  return (
    <Card className="p-5">
      {manage && (
        <div className="mb-5 space-y-2">
          <textarea rows={2} maxLength={2000} className={area} aria-label="Note" placeholder="Write a note or a complaint" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={!text.trim()} loading={save.isPending && save.variables === 'note'} onClick={() => save.mutate('note')}>
              Save note
            </Button>
            <Button variant="secondary" disabled={!text.trim()} loading={save.isPending && save.variables === 'complaint'} onClick={() => save.mutate('complaint')}>
              Save as complaint
            </Button>
          </div>
          {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        </div>
      )}
      {items.length ? (
        <ol className="space-y-3 border-l border-slate-200 pl-4">
          {items.map((t, i) => (
            <li key={i} className="text-sm">
              <p className="text-xs text-slate-500">
                {KIND[t.kind] ?? 'Update'} · {whenLabel(t.at, tz)}
                {t.by && ` · ${t.by}`}
              </p>
              <p className={cn('break-words whitespace-pre-wrap text-slate-800', t.kind === 'complaint' && 'font-medium text-red-700')}>{t.text}</p>
            </li>
          ))}
        </ol>
      ) : (
        <Nothing>Nothing yet.</Nothing>
      )}
    </Card>
  );
}

function Files({ files, url, manage }: { files: Detail['files']; url: string; manage: boolean }) {
  const { base, refresh } = useEducation();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const add = useMutation({ meta: { done: 'Uploaded' }, mutationFn: (file: File) => api.upload(`${url}/files?${new URLSearchParams({ label })}`, file), onSuccess: () => (setLabel(''), refresh()) });
  const remove = useMutation({ meta: { done: 'Deleted' }, mutationFn: (id: string) => api.delete(`${url}/files/${id}`), onSuccess: refresh, onError: toast.error });
  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) return toast.error('Upload a PDF, JPG or PNG file.');
    if (file.size > 10 * 1024 * 1024) return toast.error('Files can be up to 10 MB.');
    add.mutate(file);
  };
  return (
    <Section title="Documents">
      {files.length ? (
        <ul className="divide-y divide-slate-100">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-slate-800">{f.label || f.name}</span>
                <span className="block text-xs text-slate-500">{Math.max(1, Math.round(f.size / 1024))} KB</span>
              </span>
              <Button variant="ghost" aria-label={`Download ${f.label || f.name}`} onClick={() => void api.download(`${base.replace(/\/education$/, '')}/private-files/${f.id}`, f.name).catch(toast.error)}>
                <Download className="size-4" />
              </Button>
              {manage && (
                <Button variant="ghost" aria-label={`Delete ${f.label || f.name}`} onClick={() => confirmThen(`Delete ${f.label || f.name}? This cannot be undone.`, () => remove.mutate(f.id))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>No documents yet.</Nothing>
      )}
      {manage && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Input className="w-full sm:w-44" maxLength={100} aria-label="Document name" placeholder="ID card, marksheet…" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button variant="secondary" loading={add.isPending} onClick={() => input.current?.click()}>
            <Upload className="size-4" /> Upload
          </Button>
          <input ref={input} type="file" hidden accept="application/pdf,image/jpeg,image/png" onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} />
        </div>
      )}
      {add.error != null && (
        <div className="mt-3">
          <Alert>{errorMessage(add.error)}</Alert>
        </div>
      )}
    </Section>
  );
}

/** Title, fields, error and buttons of the small forms below. */
function FormDialog({ title, submit, save, disabled, onClose, wide, children }: { title: string; submit: string; save: { mutate: () => void; isPending: boolean; error: unknown }; disabled?: boolean; onClose: () => void; wide?: boolean; children: ReactNode }) {
  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {children}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending} disabled={disabled}>
            {submit}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
interface EnrolmentDialogProps {
  enrolment: Enrolment;
  url: string;
  onClose: () => void;
  onSaved: (d: Detail) => void;
}

function MoveDialog({ enrolment: e, url, onClose, onSaved }: EnrolmentDialogProps) {
  const batches = useBatches().data?.batches.filter((b) => b.course.id === e.course.id && b.id !== e.batch?.id) ?? [];
  const [batchId, setBatchId] = useState('');
  const save = useMutation({ meta: { done: 'Batch changed' }, mutationFn: () => api.post<Detail>(`${url}/enrolments/${e.id}/move`, { batchId }), onSuccess: (d) => (onSaved(d), onClose()) });
  return (
    <FormDialog title={`Batch for ${e.course.name}`} submit="Save" save={save} disabled={!batchId} onClose={onClose}>
      <Field label={e.batch ? `Move from ${e.batch.name} to` : 'Batch'} htmlFor="mv-batch" hint={batches.length ? undefined : 'There is no other running batch of this course.'}>
        <Select id="mv-batch" value={batchId} onChange={(ev) => setBatchId(ev.target.value)}>
          <option value="">Choose a batch</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id} disabled={b.taken >= b.seats}>
              {b.name} ({b.taken >= b.seats ? 'full' : `${seatsLeft(b)}`})
            </option>
          ))}
        </Select>
      </Field>
    </FormDialog>
  );
}

function LeftDialog({ enrolment: e, url, onClose, onSaved }: EnrolmentDialogProps) {
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: 'Saved' }, mutationFn: () => api.post<Detail>(`${url}/enrolments/${e.id}/end`, { as: 'left', reason }), onSuccess: (d) => (onSaved(d), onClose()) });
  return (
    <FormDialog title={`Left ${e.course.name}`} submit="Mark as left" save={save} onClose={onClose}>
      <p className="text-sm text-slate-600">The seat becomes free. Unpaid bills stay open: cancel or refund them under Fees.</p>
      <Field label="Reason" htmlFor="lf-reason">
        <Input id="lf-reason" required maxLength={300} value={reason} onChange={(ev) => setReason(ev.target.value)} />
      </Field>
    </FormDialog>
  );
}

function PlanDialog({ enrolment: e, url, onClose, onSaved }: EnrolmentDialogProps) {
  const courses = useCourses();
  const course = courses.data?.courses.find((c) => c.id === e.course.id);
  if (!course) return courses.error ? <Modal title="Fee plan" onClose={onClose}><LoadError error={courses.error} what="the course" /></Modal> : null;
  return <PlanForm fee={course.fee} enrolment={e} url={url} onClose={onClose} onSaved={onSaved} />;
}
function PlanForm({ fee, enrolment: e, url, onClose, onSaved }: EnrolmentDialogProps & { fee: number | null }) {
  const { currency, tz } = useEducation();
  const [plan, setPlan] = useState(() => newPlan(fee, currency, tz, true));
  const save = useMutation({ meta: { done: 'Fee plan added' }, mutationFn: () => api.post<Detail>(`${url}/enrolments/${e.id}/plan`, { plan: toPlan(plan, currency) }), onSuccess: (d) => (onSaved(d), onClose()) });
  return (
    <FormDialog title={`Fee plan for ${e.course.name}`} submit="Add fee plan" save={save} disabled={!plan.on || planGap(plan, currency) !== 0} onClose={onClose} wide>
      <PlanFields value={plan} onChange={setPlan} />
    </FormDialog>
  );
}

function ChargeDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { currency, tz, refresh } = useEducation();
  const [f, setF] = useState({ title: '', amount: '', dueDate: todayIn(tz) });
  const save = useMutation({ mutationFn: () => api.post(`${url}/charges`, { ...f, amount: toMinor(f.amount, currency) }), meta: { done: 'Charge added' }, onSuccess: () => (refresh(), onClose()) });
  return (
    <FormDialog title="Add a charge" submit={Number(f.amount) ? `Add ${feeMoney(toMinor(f.amount, currency), currency)}` : 'Add'} save={save} onClose={onClose}>
      <Field label="For" htmlFor="ch-title">
        <Input id="ch-title" required maxLength={200} placeholder="Books, exam fee…" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Amount" htmlFor="ch-amount" error={fieldError(save.error, 'amount')}>
          <Input id="ch-amount" type="number" required min={moneyStep(currency)} step={moneyStep(currency)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        </Field>
        <Field label="Due on" htmlFor="ch-due">
          <Input id="ch-due" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
        </Field>
      </div>
    </FormDialog>
  );
}

function EditDialog({ student: s, url, onClose, onSaved }: { student: Detail['student']; url: string; onClose: () => void; onSaved: (d: Detail) => void }) {
  const [f, setF] = useState({ name: s.name, guardianName: s.guardianName, guardianRelation: s.guardianRelation, contactPhone: s.contact?.phone ?? '', phone: s.phone ?? '', birthDate: s.birthDate ?? '', address: s.address });
  const save = useMutation({
    meta: { done: 'Saved' },
    // The parent's number is only sent when it changed.
    mutationFn: () => api.patch<Detail>(url, { ...f, birthDate: f.birthDate || null, contactPhone: f.contactPhone === s.contact?.phone ? undefined : f.contactPhone }),
    onSuccess: (d) => (onSaved(d), onClose()),
  });
  const field = (k: keyof typeof f, label: string, props: { type?: string; required?: boolean; maxLength?: number; hint?: string } = {}) => {
    const { hint, ...input } = props;
    return (
      <Field label={label} htmlFor={`st-${k}`} error={fieldError(save.error, k)} hint={hint}>
        <Input id={`st-${k}`} {...input} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      </Field>
    );
  };
  return (
    <FormDialog title="Edit student" submit="Save" save={save} onClose={onClose} wide>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('name', "Student's name", { required: true, maxLength: 120 })}
        {field('contactPhone', "Parent's WhatsApp number", { type: 'tel', required: true, hint: 'Alerts and fee reminders go here.' })}
        {field('guardianName', "Parent's name", { maxLength: 120 })}
        {field('guardianRelation', 'Relation', { maxLength: 40 })}
        {field('phone', "Student's own number", { type: 'tel' })}
        {field('birthDate', 'Date of birth', { type: 'date' })}
      </div>
      {field('address', 'Address', { maxLength: 500 })}
    </FormDialog>
  );
}
