import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, Download, FileText, Mail, Pencil, Phone, Plus, Star, Trash2, Upload } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, Field, Input, LoadError, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { api, type Role } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { ROLE_INFO } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { Actions, slotsLabel, timeLabel, whenLabel, type Slot } from '../education/shared';
import { dayLabel, feeMoney, fromMinor, moneyStep, toMinor } from '../fees/shared';
import { MARKS, MARK_KEYS, markLabel } from './marks';
import { StaffDialog } from './StaffDialog';
import { KINDS, LEAVE_KINDS, LeaveBadge, LeaveDialog, StaffBadge, StaffFace, daysText, leaveDates, useStaffAccess, useStaffQuery, type DayMark, type Leave, type Staff } from './shared';

interface Detail {
  staff: Staff;
  role: Role | null;
  batches: { id: string; name: string; course: string; status: string; room: string; slots: Slot[]; students: number }[];
  attendance: DayMark[];
  leaves: Leave[];
  reviews: { id: string; at: string; period: string; rating: number; text: string; by: string | null }[];
  files: { id: string; label: string; name: string; size: number; createdAt: string }[];
}

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <Card className="p-5">
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {action}
    </div>
    {children}
  </Card>
);
const Nothing = ({ children }: { children: ReactNode }) => <p className="text-sm text-slate-500">{children}</p>;
const Stars = ({ n }: { n: number }) => (
  <span className="inline-flex" role="img" aria-label={tr('{n} of 5', { n })}>
    {[1, 2, 3, 4, 5].map((i) => (
      <Star key={i} className={cn('size-4', i <= n ? 'fill-amber-400 text-amber-400' : 'text-slate-300')} />
    ))}
  </span>
);

export function StaffMember() {
  const { staffId = '' } = useParams();
  const { base, home, tz, currency, manage, salary, refresh, workspace } = useStaffAccess();
  const toast = useToast();
  const q = useStaffQuery<Detail>(`/${staffId}`);
  const [dialog, setDialog] = useState<'edit' | 'leave' | 'review' | 'salary' | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const paper = useRef<HTMLInputElement>(null);
  const url = `${base}/${staffId}`;
  const upload = useMutation({
    meta: { done: tr('File saved') },
    mutationFn: ({ file, asPhoto }: { file: File; asPhoto: boolean }) => api.upload(`${url}/files?${asPhoto ? 'photo=1' : ''}`, file),
    onSuccess: refresh,
    onError: toast.error,
  });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${url}/files/${id}`), onSuccess: refresh, onError: toast.error });
  const pick = (file: File | undefined, asPhoto: boolean) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', ...(asPhoto ? [] : ['application/pdf'])].includes(file.type)) return toast.error(asPhoto ? tr('Choose a JPG or PNG picture.') : tr('Choose a PDF, JPG or PNG file.'));
    if (file.size > 10 * 1024 * 1024) return toast.error(tr('Files can be up to 10 MB.'));
    upload.mutate({ file, asPhoto });
  };
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this person')} onRetry={() => void q.refetch()} />;
  const { staff: s, role, batches, attendance, leaves, reviews, files } = q.data;
  const close = () => setDialog(null);
  const facts: [string, string | null | undefined][] = [
    [tr('Employee ID'), s.employeeId],
    [tr('Kind of work'), tr(KINDS[s.kind])],
    [tr('Designation'), s.designation],
    [tr('Department'), s.department],
    [tr('Subjects'), s.subjects.join(', ')],
    [tr('Qualification'), s.qualification],
    [tr('Experience'), s.experience],
    [tr('Joined on'), s.joinedOn && dayLabel(s.joinedOn)],
    [tr('Last day at work'), s.leftOn && dayLabel(s.leftOn)],
    [tr('Address'), s.address],
    [tr('Emergency contact'), [s.emergencyName, s.emergencyPhone && formatPhone(s.emergencyPhone)].filter(Boolean).join(', ')],
    [tr('Login'), role ? tr(ROLE_INFO[role].label) : tr('Does not log in')],
  ];
  return (
    <>
      <Link to={home} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-ink">
        <ArrowLeft className="size-4" /> {tr('Staff')}
      </Link>
      <Card className="mb-4 flex flex-wrap items-center gap-4 p-5">
        <StaffFace staff={s} big />
        <div className="min-w-0 flex-1 basis-52">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-ink">
            {s.name} <StaffBadge status={s.status} />
          </h1>
          <p className="text-sm text-slate-500">{[s.designation, s.department].filter(Boolean).join(' · ') || tr(KINDS[s.kind])}</p>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {s.phone && (
              <a href={`tel:${s.phone}`} className="inline-flex items-center gap-1.5 text-slate-700 hover:underline">
                <Phone className="size-3.5" /> {formatPhone(s.phone)}
              </a>
            )}
            {s.email && (
              <a href={`mailto:${s.email}`} className="inline-flex items-center gap-1.5 break-all text-slate-700 hover:underline">
                <Mail className="size-3.5" /> {s.email}
              </a>
            )}
          </p>
        </div>
        {manage && (
          <span className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={upload.isPending && upload.variables?.asPhoto} onClick={() => photo.current?.click()}>
              {s.photoId ? tr('Change photo') : tr('Add photo')}
            </Button>
            <Button onClick={() => setDialog('edit')}>
              <Pencil className="size-4" /> {tr('Edit')}
            </Button>
            <input ref={photo} type="file" hidden accept="image/jpeg,image/png" onChange={(e) => (pick(e.target.files?.[0], true), (e.target.value = ''))} />
          </span>
        )}
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Section title={tr('Details')}>
          <dl className="space-y-2 text-sm">
            {facts.map(
              ([label, value]) =>
                value && (
                  <div key={label} className="flex gap-3">
                    <dt className="w-36 shrink-0 text-slate-500">{label}</dt>
                    <dd className="min-w-0 break-words text-ink">{value}</dd>
                  </div>
                ),
            )}
          </dl>
        </Section>

        <div className="space-y-4">
          <Section title={tr('Classes')}>
            {batches.length ? (
              <ul className="space-y-3 text-sm">
                {batches.map((b) => (
                  <li key={b.id}>
                    <Link to={`/w/${workspace.id}/education/attendance?batch=${b.id}`} className="font-medium text-ink hover:underline">
                      {b.name}
                    </Link>{' '}
                    {b.status !== 'active' && <Badge>{tr('Closed')}</Badge>}
                    <span className="block text-xs text-slate-500">{[b.course, tr('{n} students', { n: b.students }), b.slots.length && slotsLabel(b.slots), b.room].filter(Boolean).join(' · ')}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>{s.userId ? tr('No classes. Choose the teacher on the batch.') : tr('Only people who log in can be given classes.')}</Nothing>
            )}
          </Section>

          {salary && (
            <Section
              title={tr('Salary')}
              action={
                <Button variant="secondary" onClick={() => setDialog('salary')}>
                  {s.salary ? tr('Change') : tr('Add')}
                </Button>
              }
            >
              {s.salary ? <p className="text-lg font-semibold text-ink tabular-nums">{tr('{amount} a month', { amount: feeMoney(s.salary, currency) })}</p> : <Nothing>{tr('No salary saved.')}</Nothing>}
            </Section>
          )}
        </div>

        <Section title={tr('Attendance, last 90 days')}>
          {attendance.length ? (
            <>
              <p className="mb-3 flex flex-wrap gap-2">
                {MARK_KEYS.map((k) => {
                  const n = attendance.filter((a) => a.status === k).length;
                  return n ? (
                    <span key={k} className={cn('rounded-lg px-2.5 py-1 text-xs font-medium', MARKS[k].cell)}>
                      {markLabel(k)}: {n}
                    </span>
                  ) : null;
                })}
              </p>
              <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto text-sm">
                {attendance.map((a) => (
                  <li key={a.day} className="flex justify-between gap-3 py-1.5">
                    <span className="text-slate-700">{dayLabel(a.day)}</span>
                    <span className="text-slate-500">{[a.in && timeLabel(a.in), a.out && timeLabel(a.out)].filter(Boolean).join('–')}</span>
                    <span className="w-20 text-right">{markLabel(a.status)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <Nothing>{tr('Nothing marked yet.')}</Nothing>
          )}
        </Section>

        <Section
          title={tr('Leave')}
          action={
            manage && (
              <Button variant="secondary" onClick={() => setDialog('leave')}>
                <Plus className="size-4" /> {tr('Add leave')}
              </Button>
            )
          }
        >
          {leaves.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {leaves.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block text-ink">{leaveDates(l)}</span>
                    <span className="block truncate text-xs text-slate-500">{[tr(LEAVE_KINDS[l.kind]), daysText(l.days), l.reason].filter(Boolean).join(' · ')}</span>
                  </span>
                  <LeaveBadge status={l.status} />
                </li>
              ))}
            </ul>
          ) : (
            <Nothing>{tr('No leave yet.')}</Nothing>
          )}
          {leaves.some((l) => l.status === 'pending') && manage && (
            <Link to={`${home}?tab=leave`} className="mt-2 inline-block text-sm font-medium text-brand-700 hover:underline">
              {tr('Answer requests')}
            </Link>
          )}
        </Section>

        {manage && (
          <>
            <Section
              title={tr('Performance reviews')}
              action={
                <Button variant="secondary" onClick={() => setDialog('review')}>
                  <Plus className="size-4" /> {tr('Add review')}
                </Button>
              }
            >
              {reviews.length ? (
                <ul className="space-y-3 text-sm">
                  {reviews.map((r) => (
                    <li key={r.id}>
                      <span className="flex items-center gap-2">
                        <Stars n={r.rating} /> <span className="text-ink">{r.period}</span>
                      </span>
                      {r.text && <p className="mt-1 break-words whitespace-pre-wrap text-slate-700">{r.text}</p>}
                      <p className="text-xs text-slate-500">{[r.by, whenLabel(r.at, tz)].filter(Boolean).join(' · ')}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <Nothing>{tr('No reviews yet. Only people who manage staff can see them.')}</Nothing>
              )}
            </Section>
            <Section
              title={tr('Documents')}
              action={
                <Button variant="secondary" loading={upload.isPending && !upload.variables?.asPhoto} onClick={() => paper.current?.click()}>
                  <Upload className="size-4" /> {tr('Upload')}
                </Button>
              }
            >
              <input ref={paper} type="file" hidden accept="application/pdf,image/jpeg,image/png" onChange={(e) => (pick(e.target.files?.[0], false), (e.target.value = ''))} />
              {files.length ? (
                <ul className="divide-y divide-slate-100 text-sm">
                  {files.map((f) => (
                    <li key={f.id} className="flex items-center gap-2 py-2">
                      <FileText className="size-4 shrink-0 text-slate-400" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-ink">{f.label || f.name}</span>
                      <Button variant="ghost" className="px-2" aria-label={tr('Download {x}', { x: f.name })} onClick={() => void api.download(`${url}/files/${f.id}`, f.name).catch(toast.error)}>
                        <Download className="size-4" />
                      </Button>
                      <Button variant="ghost" className="px-2" aria-label={tr('Delete {x}', { x: f.name })} onClick={() => confirmThen(tr('Delete {x}? This cannot be undone.', { x: f.name }), () => remove.mutate(f.id))}>
                        <Trash2 className="size-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <Nothing>{tr('No documents yet. Only people who manage staff can see them.')}</Nothing>
              )}
            </Section>
          </>
        )}
      </div>
      {dialog === 'edit' && <StaffDialog staff={s} onClose={close} />}
      {dialog === 'leave' && <LeaveDialog path={`/${s.id}/leaves`} title={tr('Leave of {name}', { name: s.name })} onClose={close} />}
      {dialog === 'review' && <ReviewDialog url={url} onClose={close} />}
      {dialog === 'salary' && <SalaryField url={url} salary={s.salary ?? 0} onClose={close} />}
    </>
  );
}

function ReviewDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { refresh } = useStaffAccess();
  const [f, setF] = useState({ period: '', rating: 0, text: '' });
  const save = useMutation({ meta: { done: tr('Review saved') }, mutationFn: () => api.post(`${url}/reviews`, f), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={tr('Add review')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Period')} htmlFor="rv-period">
          <Input id="rv-period" autoFocus maxLength={60} placeholder={tr('April to September')} value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} />
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-slate-700">{tr('Rating')}</legend>
          <div className="flex gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} type="button" aria-pressed={f.rating === n} aria-label={tr('{n} of 5', { n })} onClick={() => setF({ ...f, rating: n })} className="rounded-md p-1.5">
                <Star className={cn('size-6', n <= f.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300')} />
              </button>
            ))}
          </div>
        </fieldset>
        <Field label={tr('What went well, what to improve')} htmlFor="rv-text">
          <textarea id="rv-text" rows={4} maxLength={2000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} className="block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm" />
        </Field>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" disabled={!f.rating} loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function SalaryField({ url, salary, onClose }: { url: string; salary: number; onClose: () => void }) {
  const { currency, refresh } = useStaffAccess();
  const [v, setV] = useState(salary ? fromMinor(salary, currency) : '');
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.patch(url, { salary: toMinor(v, currency) }), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={tr('Salary')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Each month ({currency})', { currency })} htmlFor="sf-salary" error={fieldError(save.error, 'salary')} hint={tr('Months already prepared stay as they are.')}>
          <Input id="sf-salary" type="number" inputMode="decimal" required autoFocus min={0} step={moneyStep(currency)} value={v} onChange={(e) => setV(e.target.value)} />
        </Field>
        {save.error != null && !fieldError(save.error, 'salary') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
