import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, errorMessage, fieldError } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { todayIn } from '../fees/shared';
import { PlanFields, newPlan, planGap, toPlan } from './PlanFields';
import { Actions, CourseBatchFields, sendNote, useCourses, useEducation, type Enquiry, type SendResult } from './shared';

type Target = { kind: 'enquiry'; enquiry: Enquiry } | { kind: 'new' } | { kind: 'next'; student: { id: string; name: string } };
const TITLE = { enquiry: 'Admit student', new: 'Add student', next: 'Join another course' };

/** Course, batch and fee plan: for an enquiry, a new student, or a student's next course. */
export function AdmitDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const { base, home, currency, tz, fees, refresh } = useEducation();
  const navigate = useNavigate();
  const toast = useToast();
  const courses = useCourses().data?.courses ?? [];
  const enquiry = target.kind === 'enquiry' ? target.enquiry : null;
  const [key] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(enquiry ? enquiry.studentName || (enquiry.contact?.name !== enquiry.contact?.phone ? (enquiry.contact?.name ?? '') : '') : '');
  const [guardianName, setGuardianName] = useState(enquiry?.studentName && enquiry.contact?.name !== enquiry.contact?.phone ? (enquiry.contact?.name ?? '') : '');
  const [relation, setRelation] = useState('');
  const [phone, setPhone] = useState('');
  const [startedOn, setStartedOn] = useState(todayIn(tz));
  const [place, setPlace] = useState({ courseId: enquiry?.course?.id ?? '', batchId: '' });
  const [plan, setPlan] = useState(() => newPlan(enquiry?.course?.fee, currency, tz, fees));
  const [welcome, setWelcome] = useState(target.kind !== 'new');

  const save = useMutation({
    mutationFn: () => {
      const common = { ...place, batchId: place.batchId || null, startedOn, plan: fees ? toPlan(plan, currency) : null, welcome };
      const person = { guardianName, guardianRelation: relation };
      if (target.kind === 'enquiry') return api.post<{ studentId: string; already: boolean; message: SendResult | null }>(`${base}/enquiries/${target.enquiry.id}/admit`, { ...common, ...person, studentName: name });
      if (target.kind === 'new') return api.post<{ studentId: string; already: boolean; message: SendResult | null }>(`${base}/students`, { ...common, ...person, name, phone, key });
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
  const known = ['studentName', 'name', 'phone', 'batchId', 'installments', 'fee', 'discount'].some((f) => err(f));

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
            <Field label={tr("Parent's name")} htmlFor="ad-guardian">
              <Input id="ad-guardian" maxLength={120} value={guardianName} onChange={(e) => setGuardianName(e.target.value)} />
            </Field>
            <Field label={tr('Relation')} htmlFor="ad-relation">
              <Input id="ad-relation" maxLength={40} placeholder={tr('Mother, father…')} value={relation} onChange={(e) => setRelation(e.target.value)} />
            </Field>
          </div>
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
