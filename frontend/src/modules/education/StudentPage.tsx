import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Camera, Download, Pencil, Phone, Plus, Trash2, Upload, UserRound } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal, initials } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { ParentConsentCard, PersonalData } from '../../components/privacy';
import { Alert, Badge, Button, Card, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { InvoiceList } from '../fees/InvoiceList';
import { MARKS, markLabel } from '../staff/marks';
import { dayLabel, feeMoney, moneyStep, toMinor, todayIn, useFeeAccess } from '../fees/shared';
import { Testimonials } from '../people/Testimonials';
import { AdmitDialog } from './AdmitDialog';
import { RefundList, SettlementDialog } from './Refunds';
import { NewEnquiryDialog } from './EnquiryDialog';
import { PlanFields, newPlan, planGap, toPlan } from './PlanFields';
import { Actions, AttendancePct, StudentBadge, seatsLeft, useBatches, useCourses, useEdu, useEducation, whenLabel, BranchField } from './shared';
import { StatusDialog } from './StudentDialogs';
import { usePrivateImage } from './privateImage';
import { StudentPaper, type Paper } from './StudentPapers';
import type { Enrolment, StudentDetail as Detail } from './studentTypes';

type Dialog = { kind: 'edit' | 'next' | 'charge' | 'refer' | 'status' } | { kind: 'move' | 'left' | 'plan' | 'settle'; enrolment: Enrolment } | null;

const KIND: Record<string, string> = { event: 'Update', note: 'Note', complaint: 'Complaint', discipline: 'Discipline', message_in: 'Message received', message_out: 'Message sent', call: 'Call', visit: 'Appointment', payment: 'Payment', absent: 'Attendance' };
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
  const { base, home, tz, teacher, staff, manage, fees, key, refresh, modern, archiver, branches, workspace } = useEducation();
  const { can } = useWorkspace();
  const navigate = useNavigate();
  const toast = useToast();
  const [paper, setPaper] = useState<Paper | null>(null);
  const money = useFeeAccess();
  const client = useQueryClient();
  const q = useEdu<Detail>(`/students/${studentId}`);
  const [tab, setTab] = useState<'overview' | 'fees' | 'timeline'>('overview');
  const [dialog, setDialog] = useState<Dialog>(null);
  const url = `${base}/students/${studentId}`;
  const update = (d: Detail) => {
    client.setQueryData(key(`/students/${studentId}`), d);
    // Whether a parent has to agree depends on the date of birth.
    void client.invalidateQueries({ queryKey: ['parent-consent', workspace.id, studentId] });
    refresh();
  };
  const complete = useMutation({ meta: { done: tr('Course completed') }, mutationFn: (e: Enrolment) => api.post<Detail>(`${url}/enrolments/${e.id}/end`, { as: 'completed' }), onSuccess: update });
  const archive = useMutation({ meta: { done: tr('Saved') }, mutationFn: (archived: boolean) => api.post<Detail>(`${url}/archive`, { archived }), onSuccess: update, onError: toast.error });

  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this student')} onRetry={() => void q.refetch()} />;
  const { student: s, enrolments, attendance, tests, files, referred, timeline } = q.data;
  const close = () => setDialog(null);
  const facts = [
    s.contact && [tr('Parent'), [s.guardianName, s.guardianRelation && `(${s.guardianRelation})`, formatPhone(s.contact.phone)].filter(Boolean).join(' ')],
    s.phone && [tr('Own number'), formatPhone(s.phone)],
    s.email && [tr('Email'), s.email],
    s.birthDate && [tr('Date of birth'), dayLabel(s.birthDate)],
    s.gender && [tr('Gender'), tr({ male: 'Male', female: 'Female', other: 'Other' }[s.gender])],
    s.rollNo && [tr('Roll number'), s.rollNo],
    modern && s.branchId && [tr('Branch'), branches.find((b) => b.id === s.branchId)?.name ?? ''],
    (s.emergencyName || s.emergencyPhone) && [tr('Emergency contact'), [s.emergencyName, formatPhone(s.emergencyPhone ?? undefined)].filter(Boolean).join(' ')],
    s.address && [tr('Address'), s.address],
    [tr('Joined'), dayLabel(s.joinedOn)],
  ].filter((x): x is [string, string] => !!x);

  return (
    <>
      <PageHeader
        title={s.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {tr('Student #{number}', { number: s.number })}{' '}<StudentBadge status={s.status} /> <AttendancePct value={attendance.pct} /> {s.archived && <Badge tone="amber">{tr('Archived')}</Badge>}
          </span>
        }
        actions={
          <>
            {s.contact && (
              <a href={`tel:${s.contact.phone}`} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 bg-surface px-3.5 py-1.5 text-sm font-medium text-slate-800 shadow-key">
                <Phone className="size-4" />{' '}{tr('Call')}
              </a>
            )}
            {s.contact && staff && (
              <LinkButton to={`${home}/contacts/${s.contact.id}`}>
                <UserRound className="size-4" />{' '}{tr('Chats')}
              </LinkButton>
            )}
            {manage && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'edit' })}>
                <Pencil className="size-4" />{' '}{tr('Edit')}
              </Button>
            )}
          </>
        }
      />
      {modern && !teacher && (
        <Card className="mb-4 flex flex-wrap items-center gap-3 p-4">
          <StudentPhoto student={s} url={url} manage={manage} onSaved={update} />
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <Select
              className="w-auto"
              aria-label={tr('Print')}
              value=""
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'form') void api.download(`${base}/certificates/admission-form.pdf?studentId=${s.id}`, `admission-form-${s.number}.pdf`).catch(toast.error);
                else if (v === 'certificate') void navigate(`${home}/education/certificates`, { state: { student: { id: s.id, name: s.name, number: s.number } } });
                else if (v) setPaper(v as Paper);
              }}
            >
              <option value="">{tr('Print…')}</option>
              <option value="id">{tr('ID card')}</option>
              <option value="bonafide">{tr('Bonafide certificate')}</option>
              <option value="report">{tr('Student report')}</option>
              {can('certificates:manage') && (
                <>
                  <option value="certificate">{tr('Certificate with a number…')}</option>
                  <option value="form">{tr('Admission form')}</option>
                </>
              )}
            </Select>
            {manage && !s.archived && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'status' })}>
                {tr('Change status')}
              </Button>
            )}
            {archiver && (
              <Button variant="ghost" loading={archive.isPending} onClick={() => (s.archived ? archive.mutate(false) : confirmThen(tr('Archive {name}? Nothing is deleted, and you can take the student out of the archive again.', { name: s.name }), () => archive.mutate(true), 'Archive'))}>
                {s.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />} {s.archived ? tr('Take out of the archive') : tr('Archive')}
              </Button>
            )}
            {s.contact && (
              <Link className="text-sm text-brand-700 hover:underline sm:ml-auto" to={`${home}/education/parents?id=${s.contact.id}`}>
                {tr('Parent and brothers or sisters')}
              </Link>
            )}
          </div>
        </Card>
      )}
      {paper && <StudentPaper kind={paper} d={q.data} onClose={() => setPaper(null)} />}
      {!teacher && (
        <div className="mb-4">
          <Tabs label={tr('Student')} value={tab} onChange={setTab} tabs={[{ value: 'overview', label: tr('Overview') }, ...(money.view ? [{ value: 'fees' as const, label: tr('Fees') }] : []), ...(timeline ? [{ value: 'timeline' as const, label: tr('Timeline') }] : [])]} />
        </div>
      )}

      {tab === 'fees' && (
        <>
          {money.manage && (
            <div className="mb-3 flex justify-end">
              <Button variant="secondary" onClick={() => setDialog({ kind: 'charge' })}>
                <Plus className="size-4" />{' '}{tr('Add a charge')}
              </Button>
            </div>
          )}
          <RefundList studentId={s.id} />
          <InvoiceList subjectId={s.id} />
        </>
      )}
      {tab === 'timeline' && timeline && <Timeline items={timeline} tz={tz} url={url} manage={manage} onSaved={update} />}
      {tab === 'overview' && (
        <div className="grid items-start grid-cols-1 gap-4 lg:grid-cols-2">
          <Section
            title={tr('Courses')}
            action={
              manage && (
                <Button variant="secondary" onClick={() => setDialog({ kind: 'next' })}>
                  <Plus className="size-4" />{' '}{tr('Next course')}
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
                        {tr('{x} · from {date}{x2}{x3}', { x: e.batch?.name ?? tr('No batch yet'), date: dayLabel(e.startedOn), x2: e.endedOn ? ` ${tr('to {date}', { date: dayLabel(e.endedOn) })}` : e.endsOn ? tr(', batch ends {date}', { date: dayLabel(e.endsOn) }) : '', x3: e.endReason && ` · ${e.endReason}` })}
                      </p>
                    </div>
                    <StudentBadge status={e.status} />
                  </div>
                  {money.manage && e.status === 'left' && e.hasPlan && (
                    <Button variant="ghost" className="mt-2" onClick={() => setDialog({ kind: 'settle', enrolment: e })}>
                      {tr('Work out the refund')}
                    </Button>
                  )}
                  {manage && e.status === 'active' && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setDialog({ kind: 'move', enrolment: e })}>
                        {e.batch ? tr('Move batch') : tr('Choose batch')}
                      </Button>
                      {!e.hasPlan && fees && (
                        <Button variant="secondary" onClick={() => setDialog({ kind: 'plan', enrolment: e })}>
                          {tr('Add fee plan')}
                        </Button>
                      )}
                      <Button variant="secondary" loading={complete.isPending} onClick={() => confirmThen(tr('Complete {name}? The seat becomes free. Unpaid bills stay open.', { name: e.course.name }), () => complete.mutate(e), 'Complete')}>
                        {tr('Completed')}
                      </Button>
                      <Button variant="ghost" onClick={() => setDialog({ kind: 'left', enrolment: e })}>
                        {tr('Left')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Section>

          {!teacher && (
            <Section title={tr('Details')}>
              <dl className="divide-y divide-slate-100 text-sm">
                {facts.map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-4 py-2">
                    <dt className="text-slate-500">{label}</dt>
                    <dd className="min-w-0 text-right break-words text-slate-800">{value}</dd>
                  </div>
                ))}
                {s.referredBy && (
                  <div className="flex justify-between gap-4 py-2">
                    <dt className="text-slate-500">{tr('Referred by')}</dt>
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

          {manage && (
            <Section title={tr('Privacy')}>
              <div className="space-y-4">
                <ParentConsentCard studentId={s.id} guardian={s.guardianName} relation={s.guardianRelation} />
                <PersonalData kind="student" id={s.id} name={s.name} />
              </div>
            </Section>
          )}

          {staff && <Testimonials kind="students" id={s.id} />}

          <Section title={tr('Attendance')}>
            {attendance.recent.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {attendance.recent.map((a, i) => (
                  <li key={a.day + i} className={cn('rounded-lg px-2 py-1 text-xs', MARKS[a.status].cell)}>
                    {dayLabel(a.day).replace(/ \d{4}$/, '')} {markLabel(a.status)}
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>{tr('Not marked yet.')}</Nothing>
            )}
          </Section>

          <Section title={tr('Test marks')}>
            {tests.length ? (
              <ul className="divide-y divide-slate-100 text-sm">
                {tests.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3 py-2">
                    <span className="min-w-0 truncate text-slate-700">
                      {t.name} <span className="text-xs text-slate-500">{dayLabel(t.day)}</span>
                    </span>
                    <span className="shrink-0 font-medium text-ink tabular-nums">{t.marks === null ? tr('Not taken') : `${t.marks} / ${t.maxMarks}`}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>{tr('No tests yet.')}</Nothing>
            )}
          </Section>

          {modern && !teacher && !!q.data.discipline?.length && (
            <Section title={tr('Discipline')}>
              <ul className="space-y-3 text-sm">
                {q.data.discipline.map((x, i) => (
                  <li key={i}>
                    <p className="text-xs text-slate-500">{[whenLabel(x.at, tz), x.by].filter(Boolean).join(' · ')}</p>
                    <p className="break-words whitespace-pre-wrap text-slate-800">{x.text}</p>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Remarks studentId={s.id} />

          {staff && <Files files={files} url={url} manage={manage} />}

          {referred && (
            <Section
              title={tr('Referrals')}
              action={
                manage && (
                  <Button variant="secondary" onClick={() => setDialog({ kind: 'refer' })}>
                    <Plus className="size-4" />{' '}{tr('Add a referral')}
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
                <Nothing>{tr('Nobody admitted through this student yet.')}</Nothing>
              )}
              {referred.openEnquiries > 0 && <p className="mt-2 text-xs text-slate-500">{tr('{openEnquiries} open enquiries', { openEnquiries: referred.openEnquiries })}</p>}
            </Section>
          )}
        </div>
      )}

      {dialog?.kind === 'edit' && <EditDialog student={s} url={url} onClose={close} onSaved={update} />}
      {dialog?.kind === 'status' && <StatusDialog student={s} url={url} onClose={close} onSaved={update} />}
      {dialog?.kind === 'next' && <AdmitDialog target={{ kind: 'next', student: s }} onClose={close} />}
      {dialog?.kind === 'refer' && <NewEnquiryDialog referredBy={s} onClose={close} />}
      {dialog?.kind === 'charge' && <ChargeDialog url={url} onClose={close} />}
      {dialog?.kind === 'move' && <MoveDialog enrolment={dialog.enrolment} url={url} onClose={close} onSaved={update} />}
      {dialog?.kind === 'left' && <LeftDialog enrolment={dialog.enrolment} url={url} onClose={close} onSaved={update} onRefund={money.manage && dialog.enrolment.hasPlan ? () => setDialog({ kind: 'settle', enrolment: dialog.enrolment }) : undefined} />}
      {dialog?.kind === 'settle' && <SettlementDialog enrolment={dialog.enrolment} onClose={close} />}
      {dialog?.kind === 'plan' && <PlanDialog enrolment={dialog.enrolment} url={url} onClose={close} onSaved={update} />}
    </>
  );
}

function StudentPhoto({ student: s, url, manage, onSaved }: { student: Detail['student']; url: string; manage: boolean; onSaved: (d: Detail) => void }) {
  const toast = useToast();
  const src = usePrivateImage(s.photoId);
  const input = useRef<HTMLInputElement>(null);
  const save = useMutation({
    meta: { done: tr('Photo saved') },
    mutationFn: async (f: File) => {
      const { file } = await api.upload<{ file: { id: string } }>(`${url}/files?label=Photo`, f);
      return api.patch<Detail>(url, { photoId: file.id });
    },
    onSuccess: onSaved,
    onError: toast.error,
  });
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!['image/jpeg', 'image/png'].includes(f.type)) return toast.error(tr('Choose a JPG or PNG picture.'));
    if (f.size > 10 * 1024 * 1024) return toast.error(tr('Files can be up to 10 MB.'));
    save.mutate(f);
  };
  const face = src ? <img src={src} alt={tr('Photo of {name}', { name: s.name })} className="size-16 rounded-2xl object-cover" /> : <span className="grid size-16 place-items-center rounded-2xl bg-brand-50 text-lg font-semibold text-brand-700">{initials(s.name)}</span>;
  if (!manage) return face;
  return (
    <button type="button" disabled={save.isPending} onClick={() => input.current?.click()} aria-label={tr('Change the photo')} className={cn('relative rounded-2xl', save.isPending && 'animate-pulse')}>
      {face}
      <span className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full border border-slate-200 bg-surface text-slate-600 shadow-key">
        <Camera className="size-3.5" aria-hidden />
      </span>
      <input ref={input} type="file" hidden accept="image/jpeg,image/png" onClick={(e) => e.stopPropagation()} onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} />
    </button>
  );
}

function Timeline({ items, tz, url, manage, onSaved }: { items: NonNullable<Detail['timeline']>; tz: string; url: string; manage: boolean; onSaved: (d: Detail) => void }) {
  const toast = useToast();
  const { modern } = useEducation();
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: (kind: 'note' | 'complaint' | 'discipline') => api.post<Detail & { ticket: number | null }>(`${url}/notes`, { kind, text }),
    onSuccess: (r) => {
      setText('');
      toast.success(r.ticket ? tr('Complaint saved. Ticket #{ticket} is on the task board.', { ticket: r.ticket }) : tr('Note saved.'));
      onSaved(r);
    },
  });
  return (
    <Card className="p-5">
      {manage && (
        <div className="mb-5 space-y-2">
          <textarea rows={2} maxLength={2000} className={area} aria-label={tr('Note')} placeholder={tr('Write a note or a complaint')} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={!text.trim()} loading={save.isPending && save.variables === 'note'} onClick={() => save.mutate('note')}>
              {tr('Save note')}
            </Button>
            <Button variant="secondary" disabled={!text.trim()} loading={save.isPending && save.variables === 'complaint'} onClick={() => save.mutate('complaint')}>
              {tr('Save as complaint')}
            </Button>
            {modern && (
              <Button variant="secondary" disabled={!text.trim()} loading={save.isPending && save.variables === 'discipline'} onClick={() => save.mutate('discipline')}>
                {tr('Save as discipline')}
              </Button>
            )}
          </div>
          {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        </div>
      )}
      {items.length ? (
        <ol className="space-y-3 border-l border-slate-200 pl-4">
          {items.map((t, i) => (
            <li key={i} className="text-sm">
              <p className="text-xs text-slate-500">
                {tr(KIND[t.kind] ?? 'Update')} · {whenLabel(t.at, tz)}
                {t.by && ` · ${t.by}`}
              </p>
              <p className={cn('break-words whitespace-pre-wrap text-slate-800', t.kind === 'complaint' && 'font-medium text-red-700')}>{t.text}</p>
            </li>
          ))}
        </ol>
      ) : (
        <Nothing>{tr('Nothing yet.')}</Nothing>
      )}
    </Card>
  );
}

/** What teachers say about the student. Families read it in the portal. */
function Remarks({ studentId }: { studentId: string }) {
  const { base, tz, marks, refresh, workspace } = useEducation();
  const toast = useToast();
  const [text, setText] = useState('');
  const q = useEdu<{ remarks: { id: string; text: string; by: string; at: string; mine: boolean }[] }>(`/remarks/${studentId}`, marks);
  const add = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.post(`${base}/remarks/${studentId}`, { text }), onSuccess: () => (setText(''), refresh()), onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${base}/remarks/${studentId}/${id}`), onSuccess: refresh, onError: toast.error });
  if (!marks) return null;
  return (
    <Section title={tr('Teacher remarks')}>
      {q.data?.remarks.length ? (
        <ul className="divide-y divide-slate-100 text-sm">
          {q.data.remarks.map((r) => (
            <li key={r.id} className="flex items-start gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="block break-words whitespace-pre-wrap text-slate-800">{r.text}</span>
                <span className="block text-xs text-slate-500">{`${r.by} · ${whenLabel(r.at, tz)}`}</span>
              </span>
              {r.mine && (
                <Button variant="ghost" aria-label={tr('Delete remark')} onClick={() => confirmThen(tr('Delete this remark?'), () => remove.mutate(r.id))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>{tr('No remarks yet.')}</Nothing>
      )}
      <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), add.mutate())}>
        <Input className="min-w-0 flex-1 basis-48" required maxLength={1000} aria-label={tr('New remark')} placeholder={tr('Good progress in Physics…')} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" variant="secondary" loading={add.isPending} disabled={!text.trim()}>
          {tr('Add')}
        </Button>
      </form>
      {workspace.institute?.portal && <p className="mt-2 text-xs text-slate-500">{tr('The family reads remarks in the portal.')}</p>}
    </Section>
  );
}

function Files({ files, url, manage }: { files: Detail['files']; url: string; manage: boolean }) {
  const { base, refresh, workspace } = useEducation();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const add = useMutation({ meta: { done: tr('Uploaded') }, mutationFn: (file: File) => api.upload(`${url}/files?${new URLSearchParams({ label })}`, file), onSuccess: () => (setLabel(''), refresh()) });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${url}/files/${id}`), onSuccess: refresh, onError: toast.error });
  const share = useMutation({ meta: { done: tr('Saved') }, mutationFn: ({ id, shared }: { id: string; shared: boolean }) => api.patch(`${url}/files/${id}`, { shared }), onSuccess: refresh, onError: toast.error });
  const portal = !!workspace.institute?.portal;
  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) return toast.error(tr('Upload a PDF, JPG or PNG file.'));
    if (file.size > 10 * 1024 * 1024) return toast.error(tr('Files can be up to 10 MB.'));
    add.mutate(file);
  };
  return (
    <Section title={tr('Documents')}>
      {files.length ? (
        <ul className="divide-y divide-slate-100">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-slate-800">{f.label || f.name}</span>
                <span className="block text-xs text-slate-500">{tr('{x} KB', { x: Math.max(1, Math.round(f.size / 1024)) })}</span>
                {portal && (
                  <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
                    <input type="checkbox" checked={!!f.shared} disabled={!manage || share.isPending} onChange={(e) => share.mutate({ id: f.id, shared: e.target.checked })} /> {tr('The family can download it in the portal')}
                  </label>
                )}
              </span>
              <Button variant="ghost" aria-label={tr('Download {x}', { x: f.label || f.name })} onClick={() => void api.download(`${base.replace(/\/education$/, '')}/private-files/${f.id}`, f.name).catch(toast.error)}>
                <Download className="size-4" />
              </Button>
              {manage && (
                <Button variant="ghost" aria-label={tr('Delete {x}', { x: f.label || f.name })} onClick={() => confirmThen(tr('Delete {x}? This cannot be undone.', { x: f.label || f.name }), () => remove.mutate(f.id))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>{tr('No documents yet.')}</Nothing>
      )}
      {manage && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Input className="w-full sm:w-44" maxLength={100} aria-label={tr('Document name')} placeholder={tr('ID card, marksheet…')} value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button variant="secondary" loading={add.isPending} onClick={() => input.current?.click()}>
            <Upload className="size-4" />{' '}{tr('Upload')}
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
            {tr('Cancel')}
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
  const save = useMutation({ meta: { done: tr('Batch changed') }, mutationFn: () => api.post<Detail>(`${url}/enrolments/${e.id}/move`, { batchId }), onSuccess: (d) => (onSaved(d), onClose()) });
  return (
    <FormDialog title={tr('Batch for {name}', { name: e.course.name })} submit={tr('Save')} save={save} disabled={!batchId} onClose={onClose}>
      <Field label={e.batch ? tr('Move from {name} to', { name: e.batch.name }) : tr('Batch')} htmlFor="mv-batch" hint={batches.length ? undefined : tr('There is no other running batch of this course.')}>
        <Select id="mv-batch" value={batchId} onChange={(ev) => setBatchId(ev.target.value)}>
          <option value="">{tr('Choose a batch')}</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id} disabled={b.taken >= b.seats}>
              {b.name} ({b.taken >= b.seats ? tr('full') : `${seatsLeft(b)}`})
            </option>
          ))}
        </Select>
      </Field>
    </FormDialog>
  );
}

function LeftDialog({ enrolment: e, url, onClose, onSaved, onRefund }: EnrolmentDialogProps & { onRefund?: () => void }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.post<Detail>(`${url}/enrolments/${e.id}/end`, { as: 'left', reason }), onSuccess: (d) => (onSaved(d), onClose()) });
  return (
    <FormDialog title={tr('Left {name}', { name: e.course.name })} submit={tr('Mark as left')} save={save} onClose={onClose}>
      {onRefund && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          <p>{tr('Did the family pay? The calculator shows what was used and what goes back, and closes the open bills.')}</p>
          <Button type="button" className="mt-2" onClick={onRefund}>
            {tr('Work out the refund')}
          </Button>
        </div>
      )}
      <p className="text-sm text-slate-600">{tr('The seat becomes free. Unpaid bills stay open: cancel or refund them under Fees.')}</p>
      <Field label={tr('Reason')} htmlFor="lf-reason">
        <Input id="lf-reason" required maxLength={300} value={reason} onChange={(ev) => setReason(ev.target.value)} />
      </Field>
    </FormDialog>
  );
}

function PlanDialog({ enrolment: e, url, onClose, onSaved }: EnrolmentDialogProps) {
  const courses = useCourses();
  const course = courses.data?.courses.find((c) => c.id === e.course.id);
  if (!course) return courses.error ? <Modal title={tr('Fee plan')} onClose={onClose}><LoadError error={courses.error} what={tr('the course')} /></Modal> : null;
  return <PlanForm fee={course.fee} enrolment={e} url={url} onClose={onClose} onSaved={onSaved} />;
}
function PlanForm({ fee, enrolment: e, url, onClose, onSaved }: EnrolmentDialogProps & { fee: number | null }) {
  const { currency, tz } = useEducation();
  const [plan, setPlan] = useState(() => newPlan(fee, currency, tz, true));
  const save = useMutation({ meta: { done: tr('Fee plan added') }, mutationFn: () => api.post<Detail>(`${url}/enrolments/${e.id}/plan`, { plan: toPlan(plan, currency) }), onSuccess: (d) => (onSaved(d), onClose()) });
  return (
    <FormDialog title={tr('Fee plan for {name}', { name: e.course.name })} submit={tr('Add fee plan')} save={save} disabled={!plan.on || planGap(plan, currency) !== 0} onClose={onClose} wide>
      <PlanFields value={plan} onChange={setPlan} />
    </FormDialog>
  );
}

function ChargeDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { currency, tz, refresh } = useEducation();
  const [f, setF] = useState({ title: '', amount: '', dueDate: todayIn(tz) });
  const save = useMutation({ mutationFn: () => api.post(`${url}/charges`, { ...f, amount: toMinor(f.amount, currency) }), meta: { done: tr('Charge added') }, onSuccess: () => (refresh(), onClose()) });
  return (
    <FormDialog title={tr('Add a charge')} submit={Number(f.amount) ? tr('Add {amount}', { amount: feeMoney(toMinor(f.amount, currency), currency) }) : tr('Add')} save={save} onClose={onClose}>
      <Field label={tr('For')} htmlFor="ch-title">
        <Input id="ch-title" required maxLength={200} placeholder={tr('Books, exam fee…')} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Amount')} htmlFor="ch-amount" error={fieldError(save.error, 'amount')}>
          <Input id="ch-amount" type="number" required min={moneyStep(currency)} step={moneyStep(currency)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        </Field>
        <Field label={tr('Due on')} htmlFor="ch-due">
          <Input id="ch-due" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
        </Field>
      </div>
    </FormDialog>
  );
}

function EditDialog({ student: s, url, onClose, onSaved }: { student: Detail['student']; url: string; onClose: () => void; onSaved: (d: Detail) => void }) {
  const [f, setF] = useState({ name: s.name, guardianName: s.guardianName, guardianRelation: s.guardianRelation, contactPhone: s.contact?.phone ?? '', phone: s.phone ?? '', birthDate: s.birthDate ?? '', address: s.address });
  const { modern } = useEducation();
  const start = { gender: s.gender ?? '', rollNo: s.rollNo, email: s.email, emergencyName: s.emergencyName, emergencyPhone: s.emergencyPhone ?? '', branchId: s.branchId ?? '' };
  const [more, setMore] = useState(start);
  const changed = Object.fromEntries(Object.entries(more).filter(([k, v]) => v !== start[k as keyof typeof start]).map(([k, v]) => [k, k === 'gender' || k === 'branchId' ? v || null : v]));
  const save = useMutation({
    meta: { done: tr('Saved') },
    // The parent's number is only sent when it changed.
    mutationFn: () => api.patch<Detail>(url, { ...f, ...changed, birthDate: f.birthDate || null, contactPhone: f.contactPhone === s.contact?.phone ? undefined : f.contactPhone }),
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
    <FormDialog title={tr('Edit student')} submit={tr('Save')} save={save} onClose={onClose} wide>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('name', tr("Student's name"), { required: true, maxLength: 120 })}
        {field('contactPhone', tr("Parent's WhatsApp number"), { type: 'tel', required: true, hint: tr('Alerts and fee reminders go here.') })}
        {field('guardianName', tr("Parent's name"), { maxLength: 120 })}
        {field('guardianRelation', tr('Relation'), { maxLength: 40 })}
        {field('phone', tr("Student's own number"), { type: 'tel' })}
        {field('birthDate', tr('Date of birth'), { type: 'date' })}
        {modern && (
          <>
            <Field label={tr('Gender')} htmlFor="st-gender">
              <Select id="st-gender" value={more.gender} onChange={(e) => setMore({ ...more, gender: e.target.value as typeof more.gender })}>
                <option value="">{tr('Not given')}</option>
                <option value="male">{tr('Male')}</option>
                <option value="female">{tr('Female')}</option>
                <option value="other">{tr('Other')}</option>
              </Select>
            </Field>
            {(
              [
                ['rollNo', 'Roll number', 'text', 30],
                ['email', 'Email', 'email', 254],
                ['emergencyName', 'Emergency contact', 'text', 120],
                ['emergencyPhone', 'Emergency number', 'tel', 30],
              ] as const
            ).map(([k, label, type, max]) => (
              <Field key={k} label={tr(label)} htmlFor={`st-${k}`} error={fieldError(save.error, k)}>
                <Input id={`st-${k}`} type={type} maxLength={max} value={more[k]} onChange={(e) => setMore({ ...more, [k]: e.target.value })} />
              </Field>
            ))}
            <BranchField value={more.branchId} onChange={(branchId) => setMore({ ...more, branchId })} error={fieldError(save.error, 'branchId')} />
          </>
        )}
      </div>
      {field('address', tr('Address'), { maxLength: 500 })}
    </FormDialog>
  );
}
