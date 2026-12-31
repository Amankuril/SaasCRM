import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, CalendarPlus, Download, FileText, Footprints, MessageSquare, Package, Pencil, ReceiptIndianRupee, Trash2, Upload } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { whenIn } from '../../components/booking';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { PersonalData } from '../../components/privacy';
import { Alert, Badge, Button, Card, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatDate } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { InvoiceList } from '../fees/InvoiceList';
import { dayLabel, useFeeAccess } from '../fees/shared';
import { Testimonials } from '../people/Testimonials';
import { ReferralCard } from './Referral';
import { SessionButton } from './PackagesPage';
import { BillDialog, BookDialog, PatientForm, SellPackageDialog, WalkInDialog } from './dialogs';
import { VisitBadge, aboutPatient, firstError, textarea, useClinic, type Patient, type SoldPackage } from './shared';

interface VisitRow {
  id: string;
  doctorId: string | null;
  doctor: string | null;
  service: string;
  walkIn: boolean;
  day: string;
  token: number;
  status: string;
  nextVisit: string | null;
  notes?: string;
  diagnosis?: string;
  plan?: string;
  editable: boolean;
}
interface PrivateFile {
  id: string;
  scope: 'patient' | 'clinical';
  label: string;
  name: string;
  size: number;
  visitId: string | null;
  createdAt: string;
}
interface Detail {
  patient: Patient;
  family: { id: string; name: string; number: number; relation: string }[];
  visits: VisitRow[];
  files: PrivateFile[];
  packages: SoldPackage[];
  appointments: { id: string; service: string; startAt: string; status: string; doctor: string | null }[];
}

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <Card className="p-5">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-medium text-ink">{title}</h2>
      {action}
    </div>
    {children}
  </Card>
);

export function PatientPage() {
  const { id = '' } = useParams();
  const { base, key, home, tz, manage, front, clinical, write, refresh } = useClinic();
  const fees = useFeeAccess();
  const [dialog, setDialog] = useState<'edit' | 'book' | 'walkin' | 'bill' | 'package' | null>(null);
  const q = useQuery({ queryKey: key('patient', id), queryFn: () => api.get<Detail>(`${base}/patients/${id}`) });
  const consent = useMutation({ meta: { done: tr('Consent saved') }, mutationFn: (given: boolean) => api.post(`${base}/patients/${id}/consent`, { given }), onSuccess: refresh });
  const archive = useMutation({ meta: { done: tr('Saved') }, mutationFn: (archived: boolean) => api.patch(`${base}/patients/${id}`, { archived }), onSuccess: refresh });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this patient')} onRetry={() => void q.refetch()} />;
  const { patient: p, family, visits, files, packages, appointments } = q.data;
  const close = () => setDialog(null);
  const care = front || clinical;
  const problem = consent.error ?? archive.error;
  return (
    <>
      <PageHeader
        title={p.name}
        description={[tr('No. {number}', { number: p.number }), aboutPatient(p), formatPhone(p.phone)].filter(Boolean).join(' · ')}
        actions={
          <>
            {manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog('book')}>
                  <CalendarPlus className="size-4" />{' '}{tr('Book')}
                </Button>
                <Button variant="secondary" onClick={() => setDialog('walkin')}>
                  <Footprints className="size-4" />{' '}{tr('Walk-in')}
                </Button>
              </>
            )}
            {fees.link && (
              <Button onClick={() => setDialog('bill')}>
                <ReceiptIndianRupee className="size-4" />{' '}{tr('New bill')}
              </Button>
            )}
          </>
        }
      />
      {problem && (
        <div className="mb-4">
          <Alert>{firstError(problem)}</Alert>
        </div>
      )}
      {p.archived && (
        <div className="mb-4">
          <Alert tone="info">{tr('This patient is archived and hidden from the list.')}</Alert>
        </div>
      )}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="order-2 space-y-5 lg:order-1 lg:col-span-2">
          {clinical && <ClinicalNotes key={p.id} patient={p} />}
          {care && (
            <Section title={tr('Visits')}>
              {visits.length ? (
                <ul className="space-y-3">
                  {visits.map((v) => (
                    <VisitCard key={v.id} visit={v} patientId={p.id} files={files.filter((f) => f.visitId === v.id)} />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">{tr('No visits yet.')}</p>
              )}
            </Section>
          )}
          {fees.view && (
            <Section title={tr('Bills')}>
              <InvoiceList subjectId={p.id} />
            </Section>
          )}
        </div>
        <div className="order-1 space-y-5 lg:order-2">
          <Section
            title={tr('Details')}
            action={
              manage && (
                <Button variant="ghost" onClick={() => setDialog('edit')}>
                  <Pencil className="size-4" />{' '}{tr('Edit')}
                </Button>
              )
            }
          >
            <dl className="space-y-2.5 text-sm">
              <Row label={tr('Phone')}>{formatPhone(p.phone)}</Row>
              {p.birthDate && <Row label={tr('Born')}>{dayLabel(p.birthDate)}</Row>}
              {p.address && <Row label={tr('Address')}>{p.address}</Row>}
              <Row label={tr('Consent')}>
                {p.consent ? (
                  <>
                    <Badge tone={p.consent.given ? 'green' : 'red'}>{p.consent.given ? tr('Given') : tr('Withdrawn')}</Badge>
                    <span className="mt-1 block text-xs text-slate-500">
                      {formatDate(p.consent.at)}
                      {p.consent.by && tr(', recorded by {by}', { by: p.consent.by })}
                    </span>
                  </>
                ) : (
                  <Badge tone="amber">{tr('Not recorded')}</Badge>
                )}
              </Row>
            </dl>
            {manage && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="secondary" loading={consent.isPending} onClick={() => (p.consent?.given ? confirmThen(tr('Withdraw this consent? The change is kept with the date and your name.'), () => consent.mutate(false), 'Withdraw') : consent.mutate(true))}>
                  {p.consent?.given ? tr('Withdraw consent') : tr('Record consent')}
                </Button>
                <Button variant="ghost" loading={archive.isPending} onClick={() => archive.mutate(!p.archived)}>
                  <Archive className="size-4" /> {p.archived ? tr('Restore') : tr('Archive')}
                </Button>
              </div>
            )}
            {front && (
              <LinkButton variant="ghost" className="mt-2 -ml-3" to={`${home}/contacts/${p.contactId}`}>
                <MessageSquare className="size-4" />{' '}{tr('Chats and calls')}
              </LinkButton>
            )}
          </Section>
          {manage && (
            <Section title={tr('Privacy')}>
              <PersonalData kind="patient" id={p.id} name={p.name} />
            </Section>
          )}
          {front && <ReferralCard patient={p} />}
          {front && <Testimonials kind="patients" id={p.id} />}
          {family.length > 0 && (
            <Section title={tr('Family on this phone')}>
              <ul className="space-y-1.5 text-sm">
                {family.map((f) => (
                  <li key={f.id}>
                    <Link className="font-medium text-ink hover:underline" to={`${home}/practice/patients/${f.id}`}>
                      {f.name}
                    </Link>
                    <span className="text-slate-500">{[`  ${tr('No. {number}', { number: f.number })}`, f.relation].filter(Boolean).join(' · ')}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {appointments.length > 0 && (
            <Section title={tr('Next appointments')}>
              <ul className="space-y-2 text-sm">
                {appointments.map((a) => (
                  <li key={a.id}>
                    <p className="font-medium text-ink">{whenIn(a.startAt, tz)}</p>
                    <p className="text-xs text-slate-500">{[a.service, a.doctor].filter(Boolean).join(' · ')}</p>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {care && (packages.length > 0 || (manage && fees.link)) && (
            <Section
              title={tr('Packages')}
              action={
                manage &&
                fees.link && (
                  <Button variant="ghost" onClick={() => setDialog('package')}>
                    <Package className="size-4" />{' '}{tr('Sell')}
                  </Button>
                )
              }
            >
              {packages.length ? (
                <ul className="space-y-3">
                  {packages.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>
                        <span className="block font-medium text-ink">{s.name}</span>
                        <span className="block text-xs text-slate-500">{s.status === 'cancelled' ? tr('Cancelled') : tr('{used} of {total} sessions used', { used: s.used, total: s.total })}</span>
                      </span>
                      <SessionButton sold={s} visitId={visits.find((v) => ['waiting', 'with_doctor'].includes(v.status))?.id} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">{tr('None yet.')}</p>
              )}
            </Section>
          )}
          {care && (
            <Section title={clinical ? tr('Reports and documents') : tr('Documents')}>
              <FileList files={files.filter((f) => !f.visitId)} patientId={p.id} />
              <UploadFile patientId={p.id} scopes={[...(write ? (['clinical'] as const) : []), ...(manage ? (['patient'] as const) : [])]} />
              {!clinical && <p className="mt-2 text-xs text-slate-500">{tr('Reports and prescriptions are visible to the doctor and owner only.')}</p>}
            </Section>
          )}
        </div>
      </div>
      {dialog === 'edit' && <PatientForm patient={p} onClose={close} onSaved={close} />}
      {dialog === 'book' && <BookDialog who={{ name: p.name, patientId: p.id }} onClose={close} />}
      {dialog === 'walkin' && <WalkInDialog patient={p} onClose={close} />}
      {dialog === 'bill' && <BillDialog patient={p} onClose={close} />}
      {dialog === 'package' && <SellPackageDialog patient={p} onClose={close} />}
    </>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[5.5rem_1fr] gap-2">
    <dt className="text-slate-500">{label}</dt>
    <dd className="min-w-0 break-words text-ink">{children}</dd>
  </div>
);

function ClinicalNotes({ patient }: { patient: Patient }) {
  const { base, write, refresh } = useClinic();
  const saved = { allergies: patient.allergies ?? '', clinicalNotes: patient.clinicalNotes ?? '' };
  // null = nothing typed yet, so a change by someone else still shows.
  const [draft, setDraft] = useState<typeof saved | null>(null);
  const f = draft ?? saved;
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.patch(`${base}/patients/${patient.id}/clinical`, f), onSuccess: () => (setDraft(null), refresh()) });
  return (
    <Section title={tr('Allergies and clinical notes')}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && <Alert>{firstError(save.error)}</Alert>}
        {saved.allergies && !draft && <p className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">{tr('Allergies: {allergies}', { allergies: saved.allergies })}</p>}
        <Field label={tr('Allergies')} htmlFor="cn-allergies">
          <Input id="cn-allergies" maxLength={1000} disabled={!write} placeholder={tr('None recorded')} value={f.allergies} onChange={(e) => setDraft({ ...f, allergies: e.target.value })} />
        </Field>
        <Field label={tr('Notes')} htmlFor="cn-notes" hint={tr("Seen only by the owner and this patient's doctors.")}>
          <textarea id="cn-notes" rows={3} maxLength={5000} disabled={!write} className={textarea} value={f.clinicalNotes} onChange={(e) => setDraft({ ...f, clinicalNotes: e.target.value })} />
        </Field>
        {draft && (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
              {tr('Undo')}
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

function VisitCard({ visit: v, patientId, files }: { visit: VisitRow; patientId: string; files: PrivateFile[] }) {
  const { base, clinical, write, manage, refresh } = useClinic();
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ diagnosis: '', notes: '', plan: '', nextVisit: '' });
  const open = () => {
    setF({ diagnosis: v.diagnosis ?? '', notes: v.notes ?? '', plan: v.plan ?? '', nextVisit: v.nextVisit ?? '' });
    setEditing(true);
  };
  const doctorEdit = write && v.editable;
  const save = useMutation({
    meta: { done: tr('Visit saved') },
    // The front desk sets only the date to come back.
    mutationFn: () => api.patch(`${base}/visits/${v.id}`, { nextVisit: f.nextVisit || null, ...(doctorEdit ? { diagnosis: f.diagnosis, notes: f.notes, plan: f.plan } : {}) }),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
  });
  const text = (label: string, value?: string) =>
    value ? (
      <div>
        <p className="text-xs font-medium text-slate-500">{tr(label)}</p>
        <p className="text-sm whitespace-pre-wrap text-ink">{value}</p>
      </div>
    ) : null;
  return (
    <li className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium text-ink">{dayLabel(v.day)}</p>
        <VisitBadge status={v.status} />
        <p className="min-w-0 flex-1 truncate text-xs text-slate-500">{[v.service, v.doctor, tr('token {token}', { token: v.token }), v.walkIn && tr('walk-in')].filter(Boolean).join(' · ')}</p>
        {!editing && (doctorEdit || manage) && (
          <Button variant="ghost" onClick={open}>
            <Pencil className="size-4" /> {doctorEdit ? tr('Write') : tr('Next visit')}
          </Button>
        )}
      </div>
      {editing ? (
        <form className="mt-3 space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          {save.error && <Alert>{firstError(save.error)}</Alert>}
          {doctorEdit && (
            <>
              <Field label={tr('Diagnosis')} htmlFor={`d-${v.id}`}>
                <Input id={`d-${v.id}`} maxLength={1000} value={f.diagnosis} onChange={(e) => setF({ ...f, diagnosis: e.target.value })} />
              </Field>
              <Field label={tr('Notes')} htmlFor={`n-${v.id}`}>
                <textarea id={`n-${v.id}`} rows={3} maxLength={5000} className={textarea} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
              </Field>
              <Field label={tr('Treatment plan')} htmlFor={`p-${v.id}`}>
                <textarea id={`p-${v.id}`} rows={2} maxLength={5000} className={textarea} value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })} />
              </Field>
            </>
          )}
          <Field label={tr('Next visit on')} htmlFor={`x-${v.id}`} hint={tr('The patient shows up under Recall when the date comes near.')}>
            <Input id={`x-${v.id}`} type="date" className="w-44" min={v.day} value={f.nextVisit} onChange={(e) => setF({ ...f, nextVisit: e.target.value })} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {tr('Save visit')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-2 space-y-2.5">
          {text('Diagnosis', v.diagnosis)}
          {text('Notes', v.notes)}
          {text('Treatment plan', v.plan)}
          {v.nextVisit && <p className="text-sm text-slate-600">{tr('Next visit: {date}', { date: dayLabel(v.nextVisit) })}</p>}
        </div>
      )}
      {clinical && (
        <div className="mt-3">
          <FileList files={files} patientId={patientId} />
          {doctorEdit && <UploadFile patientId={patientId} visitId={v.id} scopes={['clinical']} />}
        </div>
      )}
    </li>
  );
}

const sizeLabel = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function FileList({ files, patientId }: { files: PrivateFile[]; patientId: string }) {
  const { base, workspace, write, manage, refresh } = useClinic();
  const toast = useToast();
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${base}/patients/${patientId}/files/${id}`), onSuccess: refresh, onError: (e) => toast.error(firstError(e)) });
  if (!files.length) return null;
  return (
    <ul className="mb-3 space-y-1.5">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
          <FileText className="size-4 shrink-0 text-slate-500" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-ink">{f.label || f.name}</span>
            <span className="block truncate text-xs text-slate-500">
              {formatDate(f.createdAt)} · {sizeLabel(f.size)}
            </span>
          </span>
          <Button variant="ghost" className="px-2" aria-label={tr('Download {x}', { x: f.label || f.name })} onClick={() => void api.download(`/workspaces/${workspace.id}/private-files/${f.id}`, f.name).catch((e: unknown) => toast.error(firstError(e)))}>
            <Download className="size-4" />
          </Button>
          {(f.scope === 'clinical' ? write : manage) && (
            <Button variant="ghost" className="px-2" aria-label={tr('Delete {x}', { x: f.label || f.name })} onClick={() => confirmThen(tr('Delete {x}? This cannot be undone.', { x: f.label || f.name }), () => remove.mutate(f.id))}>
              <Trash2 className="size-4" />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function UploadFile({ patientId, visitId, scopes }: { patientId: string; visitId?: string; scopes: ('clinical' | 'patient')[] }) {
  const { base, refresh } = useClinic();
  const input = useRef<HTMLInputElement>(null);
  const kinds = visitId ? [{ label: 'Prescription', scope: 'clinical' }, { label: 'Report', scope: 'clinical' }] : [{ label: 'Report', scope: 'clinical' }, { label: 'Prescription', scope: 'clinical' }, { label: 'Consent form', scope: 'patient' }, { label: 'ID or other paper', scope: 'patient' }].filter((k) => scopes.includes(k.scope as 'clinical'));
  const [n, setN] = useState(0);
  const kind = kinds[n] ?? kinds[0];
  const send = useMutation({ meta: { done: tr('File added') }, mutationFn: (file: File) => api.upload(`${base}/patients/${patientId}/files?${new URLSearchParams({ scope: kind!.scope, label: kind!.label, ...(visitId ? { visitId } : {}) })}`, file), onSuccess: refresh });
  if (!kind) return null;
  return (
    <div className="space-y-2">
      {send.error && <Alert>{firstError(send.error)}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-44" aria-label={tr('Kind of file')} value={n} onChange={(e) => setN(Number(e.target.value))}>
          {kinds.map((k, i) => (
            <option key={k.label} value={i}>
              {tr(k.label)}
            </option>
          ))}
        </Select>
        <Button type="button" variant="secondary" loading={send.isPending} onClick={() => input.current?.click()}>
          <Upload className="size-4" />{' '}{tr('Upload')}
        </Button>
        <input
          ref={input}
          type="file"
          hidden
          accept="application/pdf,image/jpeg,image/png"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) send.mutate(file);
          }}
        />
        <span className="text-xs text-slate-500">{tr('PDF, JPG or PNG, up to 10 MB')}</span>
      </div>
    </div>
  );
}
