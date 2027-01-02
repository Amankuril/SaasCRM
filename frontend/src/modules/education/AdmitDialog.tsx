import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, Select, errorMessage, fieldError } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { CONSENT_METHOD } from '../../components/privacy';
import { METHOD_LABEL, feeMoney, fromMinor, moneyStep, toMinor, todayIn, type FeeMethod } from '../fees/shared';
import { PlanFields, newPlan, planGap, toPlan } from './PlanFields';
import { Actions, BranchField, CourseBatchFields, sendNote, useCourses, useEducation, type Enquiry, type SendResult } from './shared';

type Target = { kind: 'enquiry'; enquiry: Enquiry } | { kind: 'new' } | { kind: 'next'; student: { id: string; name: string } };
const TITLE = { enquiry: 'Admit student', new: 'Add student', next: 'Join another course' };

function ageOn(birthDate: string, day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  return Number(day.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (day.slice(5) < birthDate.slice(5) ? 1 : 0);
}

/** Course, batch and fee plan: for an enquiry, a new student, or a student's next course. */
export function AdmitDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const { base, home, currency, tz, fees, refresh, modern, branchId, discount: cashier, workspace } = useEducation();
  const navigate = useNavigate();
  const toast = useToast();
  const courses = useCourses().data?.courses ?? [];
  const enquiry = target.kind === 'enquiry' ? target.enquiry : null;
  const [key] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(enquiry ? enquiry.studentName || (enquiry.contact?.name !== enquiry.contact?.phone ? (enquiry.contact?.name ?? '') : '') : '');
  const [guardianName, setGuardianName] = useState(enquiry?.parentName || (enquiry?.studentName && enquiry.contact?.name !== enquiry.contact?.phone ? (enquiry.contact?.name ?? '') : ''));
  const [extra, setExtra] = useState({ gender: '', rollNo: '', birthDate: '', branchId });
  const required = !!workspace.institute?.requirePayment;
  /** Null: no money is taken now. */
  const [pay, setPay] = useState<{ amount: string; method: FeeMethod; reference: string } | null>(null);
  const rules = workspace.institute?.admission;
  /** Whole years on today's date; null without a date of birth. */
  const age = ageOn(extra.birthDate, todayIn(tz));
  const [ageNote, setAgeNote] = useState('');
  const [consent, setConsent] = useState<{ method: string; note: string } | null>(null);
  const minor = target.kind !== 'next' && age !== null && age < 18;
  const young = target.kind !== 'next' && age !== null && !!rules?.minAge && age < rules.minAge;
  const [relation, setRelation] = useState('');
  const [phone, setPhone] = useState('');
  const [startedOn, setStartedOn] = useState(todayIn(tz));
  const [place, setPlace] = useState({ courseId: enquiry?.course?.id ?? '', batchId: '' });
  const [plan, setPlan] = useState(() => newPlan(enquiry?.course?.fee, currency, tz, fees));
  const [welcome, setWelcome] = useState(target.kind !== 'new');

  const bills = fees ? toPlan(plan, currency) : null;
  const net = bills ? bills.fee - bills.discount : 0;
  const canPay = modern && target.kind === 'enquiry' && cashier && net > 0;
  const firstPart = () => fromMinor(bills?.installments[0]?.amount ?? net, currency);
  const taking = canPay ? (pay ?? (required ? { amount: firstPart(), method: 'cash' as FeeMethod, reference: '' } : null)) : null;

  const save = useMutation({
    mutationFn: () => {
      const common = { ...place, batchId: place.batchId || null, startedOn, plan: fees ? toPlan(plan, currency) : null, welcome };
      const person = { guardianName, guardianRelation: relation, birthDate: extra.birthDate || null, ageNote: young ? ageNote : '', consent: minor ? consent : null };
      if (target.kind === 'enquiry') return api.post<{ studentId: string; already: boolean; message: SendResult | null }>(`${base}/enquiries/${target.enquiry.id}/admit`, { ...common, ...person, studentName: name, payment: taking ? { ...taking, amount: toMinor(taking.amount, currency) } : null });
      if (target.kind === 'new') return api.post<{ studentId: string; already: boolean; message: SendResult | null }>(`${base}/students`, { ...common, ...person, ...(modern ? { gender: extra.gender || null, rollNo: extra.rollNo, branchId: extra.branchId || null } : {}), name, phone, key });
      return api.post<{ message: SendResult | null }>(`${base}/students/${target.student.id}/enrolments`, { ...common, key }).then((r) => ({ studentId: target.student.id, already: false, message: r.message }));
    },
    onSuccess: (r) => {
      refresh();
      const text = `${r.already ? tr('This student was already admitted.') : target.kind === 'next' ? tr('Course added.') : tr('Student added.')}${sendNote(r.message, tr('The welcome message'))}`;
      if (r.message && !r.message.sent) toast.info(text);
      else toast.success(text);
      onClose();
      void navigate(`${home}/education/students/${r.studentId}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const err = (f: string) => fieldError(save.error, f);
  const known = ['studentName', 'name', 'phone', 'birthDate', 'guardianName', 'batchId', 'installments', 'fee', 'discount'].some((f) => err(f));

  return (
    <Modal title={target.kind === 'next' ? `${tr(TITLE.next)}: ${target.student.name}` : tr(TITLE[target.kind])} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        {target.kind !== 'next' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr("Student's name")} htmlFor="ad-name" error={err('studentName') ?? err('name')}>
              <Input id="ad-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            {target.kind === 'new' && (
              <Field label={tr("Parent's WhatsApp number")} htmlFor="ad-phone" error={err('phone')} hint={tr('Alerts and fee reminders go here.')}>
                <Input id="ad-phone" type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} />
              </Field>
            )}
            <Field label={tr("Parent's name")} htmlFor="ad-guardian" error={err('guardianName')}>
              <Input id="ad-guardian" maxLength={120} required={!!consent && minor} value={guardianName} onChange={(e) => setGuardianName(e.target.value)} />
            </Field>
            <Field label={tr('Relation')} htmlFor="ad-relation">
              <Input id="ad-relation" maxLength={40} placeholder={tr('Mother, father…')} value={relation} onChange={(e) => setRelation(e.target.value)} />
            </Field>
            <Field label={tr('Date of birth')} htmlFor="ad-born" error={err('birthDate')} hint={age !== null && age >= 0 ? tr('{n} years old', { n: age }) : undefined}>
              <Input id="ad-born" type="date" max={todayIn(tz)} required={rules?.needConsent} value={extra.birthDate} onChange={(e) => setExtra({ ...extra, birthDate: e.target.value })} />
            </Field>
            {modern && target.kind === 'new' && (
              <>
                <Field label={tr('Gender')} htmlFor="ad-gender">
                  <Select id="ad-gender" value={extra.gender} onChange={(e) => setExtra({ ...extra, gender: e.target.value })}>
                    <option value="">{tr('Not given')}</option>
                    <option value="male">{tr('Male')}</option>
                    <option value="female">{tr('Female')}</option>
                    <option value="other">{tr('Other')}</option>
                  </Select>
                </Field>
                <Field label={tr('Roll number')} htmlFor="ad-roll">
                  <Input id="ad-roll" maxLength={30} value={extra.rollNo} onChange={(e) => setExtra({ ...extra, rollNo: e.target.value })} />
                </Field>
                <BranchField value={extra.branchId} onChange={(id) => setExtra({ ...extra, branchId: id })} error={err('branchId')} />
              </>
            )}
          </div>
        )}
        {young && (
          <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <p className="font-medium">{tr('This student is {age}. Your institute admits from {min} years.', { age, min: rules!.minAge })}</p>
            <Field label={tr('Why are they admitted?')} htmlFor="ad-age">
              <Input id="ad-age" required maxLength={300} placeholder={tr('For example: has passed class 10')} value={ageNote} onChange={(e) => setAgeNote(e.target.value)} />
            </Field>
          </div>
        )}
        {minor && (
          <fieldset className="space-y-3 rounded-xl border border-slate-200 p-4">
            <label className="flex items-start gap-2 text-sm font-medium text-slate-800">
              <input type="checkbox" className="mt-0.5" required={rules?.needConsent} checked={!!consent} onChange={(e) => setConsent(e.target.checked ? { method: 'signed_form', note: '' } : null)} /> {tr('The parent agrees that the institute keeps the details of this student')}
            </label>
            {consent ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={tr('How did they agree?')} htmlFor="ad-consent">
                  <Select id="ad-consent" value={consent.method} onChange={(e) => setConsent({ ...consent, method: e.target.value })}>
                    {Object.entries(CONSENT_METHOD).filter(([k]) => k !== 'portal').map(([k, label]) => (
                      <option key={k} value={k}>
                        {tr(label)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={tr('Note')} htmlFor="ad-consent-note">
                  <Input id="ad-consent-note" maxLength={300} value={consent.note} onChange={(e) => setConsent({ ...consent, note: e.target.value })} />
                </Field>
              </div>
            ) : (
              !rules?.needConsent && <p className="text-xs text-slate-500">{tr('You can also ask the parent later on WhatsApp, from the list of students.')}</p>
            )}
          </fieldset>
        )}
        <CourseBatchFields
          {...place}
          errors={{ batch: err('batchId') }}
          onChange={(v) => {
            if (v.courseId !== place.courseId) setPlan(newPlan(courses.find((c) => c.id === v.courseId)?.fee, currency, tz, fees));
            setPlace(v);
          }}
        />
        <Field label={tr('Starts on')} htmlFor="ad-start">
          <Input id="ad-start" type="date" required className="w-full sm:w-48" value={startedOn} onChange={(e) => setStartedOn(e.target.value)} />
        </Field>
        {place.courseId && <PlanFields value={plan} onChange={setPlan} error={err('installments') ?? err('fee') ?? err('discount')} />}
        {canPay && (
          <fieldset className="space-y-4 rounded-xl border border-slate-200 p-4">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <input type="checkbox" checked={!!taking} disabled={required} onChange={(e) => setPay(e.target.checked ? { amount: firstPart(), method: 'cash', reference: '' } : null)} /> {tr('Payment received now')}
            </label>
            {taking && (
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label={tr('Amount')} htmlFor="ad-pay" error={err('payment')} hint={tr('Up to {amount}', { amount: feeMoney(net, currency) })}>
                  <Input id="ad-pay" type="number" required min={moneyStep(currency)} max={fromMinor(net, currency)} step={moneyStep(currency)} value={taking.amount} onChange={(e) => setPay({ ...taking, amount: e.target.value })} />
                </Field>
                <Field label={tr('Method')} htmlFor="ad-method">
                  <Select id="ad-method" value={taking.method} onChange={(e) => setPay({ ...taking, method: e.target.value as FeeMethod })}>
                    {Object.entries(METHOD_LABEL).map(([k, label]) => (
                      <option key={k} value={k}>
                        {tr(label)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={tr('Reference')} htmlFor="ad-ref">
                  <Input id="ad-ref" maxLength={100} value={taking.reference} onChange={(e) => setPay({ ...taking, reference: e.target.value })} />
                </Field>
              </div>
            )}
          </fieldset>
        )}
        {required && target.kind === 'enquiry' && !canPay && place.courseId && net > 0 && <Alert tone="info">{tr('Your institute confirms an admission only with its first payment. Ask someone who manages fees to admit this student.')}</Alert>}
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={welcome} onChange={(e) => setWelcome(e.target.checked)} />{' '}{tr('Send the welcome message on WhatsApp')}
        </label>
        {save.error != null && !known && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!place.courseId || (fees && planGap(plan, currency) !== 0)}>
            {tr(TITLE[target.kind])}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
