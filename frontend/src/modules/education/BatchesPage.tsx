import { useMutation } from '@tanstack/react-query';
import { BookOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { askFirst, confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, Toggle, cn, errorMessage, fieldError } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { ApiError, api } from '../../lib/api';
import { dayLabel, feeMoney, fromMinor, moneyStep, toMinor, todayIn } from '../fees/shared';
import { AcademicsNav, useSubjects } from './academic/parts';
import { Actions, AttendancePct, BranchField, DAYS, slotsLabel, timeLabel, seatsLeft, useBatches, useCourses, useEdu, useEducation, useStaff, type Batch, type Course, type Slot, roomLabel } from './shared';

type Tab = 'batches' | 'timetable' | 'courses' | 'closed';

export function BatchesPage() {
  const { batches: manage, teacher } = useEducation();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('batches');
  const [course, setCourse] = useState<Course | 'new' | null>(params.get('new') === 'course' ? 'new' : null);
  const [batch, setBatch] = useState<Batch | 'new' | null>(params.get('new') === 'batch' ? 'new' : null);
  const courses = useCourses();
  const list = useBatches(tab === 'closed' ? 'closed' : 'active');
  const openId = params.get('batch');
  const open = (id: string | null) => setParams(id ? { batch: id } : {}, { replace: true });
  const current = tab === 'courses' ? courses : list;
  const rows = list.data?.batches ?? [];

  return (
    <>
      <PageHeader
        title={tr('Courses & batches')}
        actions={
          manage && (
            <>
              <Button variant="secondary" onClick={() => setCourse('new')}>
                <Plus className="size-4" />{' '}{tr('New course')}
              </Button>
              <Button disabled={!courses.data?.courses.length} title={courses.data?.courses.length ? undefined : tr('Add a course first')} onClick={() => setBatch('new')}>
                <Plus className="size-4" />{' '}{tr('New batch')}
              </Button>
            </>
          )
        }
      />
      <AcademicsNav />
      <div className="mb-4">
        <Tabs
          label={tr('Courses and batches')}
          value={tab}
          onChange={setTab}
          tabs={[{ value: 'batches', label: tr('Batches') }, { value: 'timetable', label: tr('Timetable') }, { value: 'courses', label: tr('Courses') }, ...(teacher ? [] : [{ value: 'closed' as const, label: tr('Closed batches') }])]}
        />
      </div>
      {current.isPending ? (
        <Spinner />
      ) : current.error ? (
        <LoadError error={current.error} onRetry={() => void current.refetch()} />
      ) : tab === 'courses' ? (
        <Card className="overflow-hidden">
          {!courses.data?.courses.length ? (
            <EmptyState icon={<BookOpen className="size-5" />} title={tr('No courses yet')}>
              {tr('A course has a fee and a duration. Batches and admissions are made in a course.')}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {courses.data.courses.map((c) => (
                <CourseRow key={c.id} course={c} onEdit={() => setCourse(c)} />
              ))}
            </ul>
          )}
        </Card>
      ) : tab === 'timetable' ? (
        <Timetable batches={rows} onOpen={open} />
      ) : !rows.length ? (
        <Card>
          <EmptyState icon={<BookOpen className="size-5" />} title={tab === 'closed' ? tr('No closed batches') : tr('No batches yet')}>
            {tab === 'closed' ? tr('Batches you close are kept here.') : teacher ? tr('Batches given to you appear here.') : tr('Add a course, then a batch with its days, seats and teacher.')}
          </EmptyState>
        </Card>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((b) => (
            <li key={b.id}>
              <button type="button" onClick={() => open(b.id)} className="h-full w-full rounded-2xl border border-slate-200 bg-surface p-4 text-left shadow-card hover:border-slate-300">
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-ink">{b.name}</span>
                    <span className="block truncate text-xs text-slate-500">{b.course.name}</span>
                  </span>
                  {b.status === 'active' && <Badge tone={b.taken >= b.seats ? 'red' : b.seats - b.taken <= 3 ? 'amber' : 'green'}>{b.taken >= b.seats ? tr('Full') : `${seatsLeft(b)}`}</Badge>}
                </span>
                <span className="mt-3 block text-xs text-slate-600">{b.slots.length ? slotsLabel(b.slots) : tr('No class times yet')}</span>
                <span className="mt-1 block text-xs text-slate-500">
                  {b.teacher?.name ?? tr('No teacher yet')}
                  {b.room && ` · ${roomLabel(b.room)}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {course && (course !== 'new' || manage) && <CourseDialog course={course === 'new' ? null : course} onClose={() => setCourse(null)} />}
      {batch && (batch !== 'new' || (manage && !!courses.data?.courses.length)) && <BatchDialog batch={batch === 'new' ? null : batch} onClose={() => setBatch(null)} />}
      {openId && !batch && <BatchDetails id={openId} onClose={() => open(null)} onEdit={setBatch} />}
    </>
  );
}

function CourseRow({ course: c, onEdit }: { course: Course; onEdit: () => void }) {
  const { base, batches: manage, currency, refresh } = useEducation();
  const toast = useToast();
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${base}/courses/${c.id}`), onSuccess: refresh, onError: toast.error });
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-ink">{c.name}</p>
        <p className="truncate text-xs text-slate-500">{[c.department, c.fee !== null && feeMoney(c.fee, currency), c.duration, c.description].filter(Boolean).join(' · ')}</p>
      </div>
      {!c.active && <Badge>{tr('Off')}</Badge>}
      {manage && (
        <>
          <Button variant="ghost" aria-label={tr('Edit {name}', { name: c.name })} onClick={onEdit}>
            <Pencil className="size-4" />
          </Button>
          <Button variant="ghost" aria-label={tr('Delete {name}', { name: c.name })} onClick={() => confirmThen(tr('Delete {name}?', { name: c.name }), () => remove.mutate())}>
            <Trash2 className="size-4" />
          </Button>
        </>
      )}
    </li>
  );
}

function CourseDialog({ course, onClose }: { course: Course | null; onClose: () => void }) {
  const { base, currency, refresh, workspace } = useEducation();
  const departments = [...new Set([...(workspace.institute?.departments ?? []), ...(course?.department ? [course.department] : [])])];
  const [f, setF] = useState({ department: course?.department ?? '', name: course?.name ?? '', fee: course ? fromMinor(course.fee ?? 0, currency) : '', duration: course?.duration ?? '', description: course?.description ?? '', active: course?.active ?? true });
  const save = useMutation({
    meta: { done: tr('Course saved') },
    mutationFn: () => {
      const body = { ...f, fee: toMinor(f.fee || '0', currency) };
      return course ? api.patch(`${base}/courses/${course.id}`, body) : api.post(`${base}/courses`, body);
    },
    onSuccess: () => (refresh(), onClose()),
  });
  return (
    <Modal title={course ? tr('Edit course') : tr('New course')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Name')} htmlFor="co-name" error={fieldError(save.error, 'name')}>
          <Input id="co-name" required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Fee')} htmlFor="co-fee" error={fieldError(save.error, 'fee')} hint={course ? tr('Counts for new admissions only.') : undefined}>
            <Input id="co-fee" type="number" required min="0" step={moneyStep(currency)} value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} />
          </Field>
          <Field label={tr('Duration')} htmlFor="co-duration">
            <Input id="co-duration" maxLength={60} placeholder={tr('6 months')} value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} />
          </Field>
        </div>
        {departments.length > 0 && (
          <Field label={tr('Department')} htmlFor="co-department">
            <Select id="co-department" value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })}>
              <option value="">{tr('No department')}</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={tr('Description')} htmlFor="co-text">
          <Input id="co-text" maxLength={1000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
        {course && (
          <div className="flex items-center justify-between text-sm text-slate-700">
            {tr('Open for new admissions')}{' '}<Toggle label={tr('Open for new admissions')} checked={f.active} onChange={(active) => setF({ ...f, active })} />
          </div>
        )}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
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

function BatchDialog({ batch, onClose }: { batch: Batch | null; onClose: () => void }) {
  const { base, tz, refresh } = useEducation();
  const courses = useCourses().data?.courses.filter((c) => c.active || c.id === batch?.course.id) ?? [];
  const teachers = useStaff().data?.teachers ?? [];
  const subjects = useSubjects().data?.subjects ?? [];
  const [f, setF] = useState({ section: batch?.section ?? '', stream: batch?.stream ?? '', branchId: batch?.branchId ?? '', courseId: batch?.course.id ?? '', name: batch?.name ?? '', teacherId: batch?.teacher?.id ?? '', room: batch?.room ?? '', seats: String(batch?.seats ?? 30), startDate: batch?.startDate ?? todayIn(tz), endDate: batch?.endDate ?? '' });
  const [slots, setSlots] = useState<Slot[]>(batch?.slots ?? []);
  const [notify, setNotify] = useState(false);
  const toast = useToast();
  // Parents need to know when, where or with whom the class is from now on.
  const moved = !!batch && (JSON.stringify(slots) !== JSON.stringify(batch.slots) || f.room !== batch.room || f.teacherId !== (batch.teacher?.id ?? ''));
  const save = useMutation({
    meta: { done: tr('Batch saved') },
    mutationFn: async (): Promise<boolean> => {
      const report = ({ told }: { told?: { sent: number; failed: number; reason: string | null } | null }) => {
        if (told) toast.info([tr('Class message: {sent} sent, {failed} not sent.', { sent: told.sent, failed: told.failed }), told.reason].filter(Boolean).join(' '));
      };
      const send = (allowClash: boolean) => {
        const body = { ...f, branchId: f.branchId || null, teacherId: f.teacherId || null, endDate: f.endDate || null, seats: Number(f.seats), slots, allowClash, ...(moved && notify ? { notify: true } : {}) };
        return batch ? api.patch<{ told?: { sent: number; failed: number; reason: string | null } | null }>(`${base}/batches/${batch.id}`, body) : api.post<{ told?: null }>(`${base}/batches`, body);
      };
      try {
        report(await send(false));
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'TIMETABLE_CLASH') throw err;
        if (!(await askFirst(tr('Save with a timetable clash? {message}', { message: err.message }), tr('Save anyway')))) throw new Error('Not saved. Change the time, teacher or room.');
        report(await send(true));
      }
      return true;
    },
    onSuccess: () => (refresh(), onClose()),
  });
  const slot = (i: number, c: Partial<Slot>) => setSlots(slots.map((s, j) => (j === i ? { ...s, ...c } : s)));
  const last = slots.at(-1);
  // A subject set for another course is kept, but only fitting ones are offered.
  const offered = (s: Slot) => subjects.filter((x) => x.id === s.subjectId || (x.active && (!x.courseIds.length || x.courseIds.includes(f.courseId))));
  return (
    <Modal title={batch ? tr('Edit batch') : tr('New batch')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Course')} htmlFor="ba-course" error={fieldError(save.error, 'courseId')}>
            <Select id="ba-course" required value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value })}>
              <option value="">{tr('Choose a course')}</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={tr('Batch name')} htmlFor="ba-name" error={fieldError(save.error, 'name')}>
            <Input id="ba-name" required maxLength={120} placeholder={tr('Morning A')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label={tr('Teacher')} htmlFor="ba-teacher" error={fieldError(save.error, 'teacherId')} hint={tr('Invite teachers on the Team page.')}>
            <Select id="ba-teacher" value={f.teacherId} onChange={(e) => setF({ ...f, teacherId: e.target.value })}>
              <option value="">{tr('No teacher yet')}</option>
              {batch?.teacher && !teachers.some((t) => t.id === batch.teacher!.id) && <option value={batch.teacher.id}>{batch.teacher.name}</option>}
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label={tr('Seats')} htmlFor="ba-seats" error={fieldError(save.error, 'seats')}>
              <Input id="ba-seats" type="number" required min={1} max={5000} value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value })} />
            </Field>
            <Field label={tr('Room')} htmlFor="ba-room">
              <Input id="ba-room" maxLength={60} value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} />
            </Field>
          </div>
          <Field label={tr('Section')} htmlFor="ba-section" error={fieldError(save.error, 'section')}>
            <Input id="ba-section" maxLength={40} placeholder="A" value={f.section} onChange={(e) => setF({ ...f, section: e.target.value })} />
          </Field>
          <Field label={tr('Stream')} htmlFor="ba-stream" error={fieldError(save.error, 'stream')}>
            <Input id="ba-stream" maxLength={60} placeholder={tr('Science')} value={f.stream} onChange={(e) => setF({ ...f, stream: e.target.value })} />
          </Field>
          <BranchField value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} error={fieldError(save.error, 'branchId')} />
          <Field label={tr('Starts on')} htmlFor="ba-start">
            <Input id="ba-start" type="date" required value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} />
          </Field>
          <Field label={tr('Ends on')} htmlFor="ba-end" error={fieldError(save.error, 'endDate')} hint={tr('Optional. Used to plan the next course.')}>
            <Input id="ba-end" type="date" min={f.startDate} value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} />
          </Field>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-700">{tr('Weekly classes')}</p>
          {slots.map((s, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-slate-200 p-2">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <Select className="w-auto" aria-label={tr('Day')} value={s.day} onChange={(e) => slot(i, { day: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                  <option key={d} value={d}>
                    {tr(DAYS[d]!)}
                  </option>
                ))}
              </Select>
              <Input type="time" required className="w-full min-w-0" aria-label={tr('From')} value={s.start} onChange={(e) => slot(i, { start: e.target.value })} />
              <Input type="time" required className="w-full min-w-0" aria-label={tr('To')} value={s.end} onChange={(e) => slot(i, { end: e.target.value })} />
              <Button type="button" variant="ghost" className="px-2" aria-label={tr('Remove class')} onClick={() => setSlots(slots.filter((_, j) => j !== i))}>
                <Trash2 className="size-4" />
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 sm:gap-2">
              <Select aria-label={tr('Subject')} value={s.subjectId ?? ''} onChange={(e) => slot(i, { subjectId: e.target.value || null })}>
                <option value="">{tr('No subject')}</option>
                {offered(s).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
              <Select aria-label={tr('Teacher')} value={s.teacherId ?? ''} onChange={(e) => slot(i, { teacherId: e.target.value || null })}>
                <option value="">{tr('Teacher of the batch')}</option>
                {teachers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
              <Input className="max-sm:col-span-2" maxLength={60} aria-label={tr('Room')} placeholder={tr('Room, if another one')} value={s.room ?? ''} onChange={(e) => slot(i, { room: e.target.value })} />
            </div>
            </div>
          ))}
          <Button type="button" variant="secondary" disabled={slots.length >= 70} onClick={() => setSlots([...slots, last ? { ...last, day: (last.day + 1) % 7 } : { day: 1, start: '10:00', end: '11:00' }])}>
            <Plus className="size-4" />{' '}{tr('Add a class')}
          </Button>
          {fieldError(save.error, 'slots') && <p className="text-xs text-red-600">{fieldError(save.error, 'slots')}</p>}
        </div>
        {moved && (
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-1" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> {tr('Tell the parents and the teacher about this change on WhatsApp')}
          </label>
        )}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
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

function BatchDetails({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (b: Batch) => void }) {
  const { base, home, batches: manage, marks, refresh } = useEducation();
  const toast = useToast();
  const q = useEdu<{ batch: Batch; students: { id: string; name: string; number: number; attendance: number | null }[] }>(`/batches/${id}`);
  const finish = () => (refresh(), onClose());
  const close = useMutation({ mutationFn: () => api.post<{ completed: number }>(`${base}/batches/${id}/close`), onSuccess: (r) => (toast.success(tr('Batch closed. {completed} students completed the course.', { completed: r.completed })), finish()), onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${base}/batches/${id}`), onSuccess: finish, onError: toast.error });
  const b = q.data?.batch;
  return (
    <Modal title={b?.name ?? tr('Batch')} onClose={onClose} wide>
      {!q.data || !b ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this batch')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-slate-600">
            {[b.course.name, b.stream, b.section && tr('Section {x}', { x: b.section })].filter(Boolean).join(' · ')} · {b.teacher?.name ?? tr('No teacher yet')}
            {b.room && ` · ${roomLabel(b.room)}`}
            <br />
            {b.slots.length ? slotsLabel(b.slots) : tr('No class times yet')}
            <br />
            {tr('From {date}', { date: dayLabel(b.startDate) })}
            {b.endDate && ` ${tr('to {date}', { date: dayLabel(b.endDate) })}`}{' · '}{tr('{taken} of {seats} seats taken', { taken: b.taken, seats: b.seats })}
          </p>
          {b.status === 'active' && (
            <div className="flex flex-wrap gap-2">
              {marks && (
                <LinkButton variant="primary" to={`${home}/education/attendance?batch=${b.id}`}>
                  {tr('Mark attendance')}
                </LinkButton>
              )}
              {manage && (
                <>
                  <Button variant="secondary" onClick={() => onEdit(b)}>
                    <Pencil className="size-4" />{' '}{tr('Edit')}
                  </Button>
                  {b.taken > 0 ? (
                    <Button variant="secondary" loading={close.isPending} onClick={() => confirmThen(tr('Close {name}? Its {taken} students are marked as completed. Unpaid bills stay open. This cannot be undone.', { name: b.name, taken: b.taken }), () => close.mutate(), 'Close batch')}>
                      {tr('Close batch')}
                    </Button>
                  ) : (
                    <Button variant="danger" loading={remove.isPending} onClick={() => confirmThen(tr('Delete {name}?', { name: b.name }), () => remove.mutate())}>
                      {tr('Delete')}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {q.data.students.length ? (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {q.data.students.map((s) => (
                <li key={s.id}>
                  <Link to={`${home}/education/students/${s.id}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-slate-50">
                    <span className="truncate text-slate-800">
                      {s.name} <span className="text-xs text-slate-500">#{s.number}</span>
                    </span>
                    <AttendancePct value={s.attendance} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">{b.status === 'closed' ? tr('No students in this batch any more.') : tr('No students in this batch yet.')}</p>
          )}
        </div>
      )}
    </Modal>
  );
}

/** The week, one list per day: reads the same on a phone and on a wide screen. */
function Timetable({ batches, onOpen }: { batches: Batch[]; onOpen: (id: string) => void }) {
  const { tz } = useEducation();
  const today = new Date(`${todayIn(tz)}T00:00:00Z`).getUTCDay();
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
      {[1, 2, 3, 4, 5, 6, 0].map((day) => {
        const classes = batches.flatMap((b) => b.slots.filter((s) => s.day === day).map((s) => ({ ...s, b }))).sort((a, b) => a.start.localeCompare(b.start));
        return (
          <section key={day} className={cn('rounded-2xl border bg-surface p-3', day === today ? 'border-brand-600' : 'border-slate-200')}>
            <h2 className="mb-2 text-sm font-semibold text-ink">
              {tr(DAYS[day]!)}
              {day === today && <span className="ml-1.5 text-xs font-normal text-slate-500">{tr('today')}</span>}
            </h2>
            <ul className="space-y-1.5">
              {classes.map((c, i) => (
                <li key={i}>
                  <button type="button" onClick={() => onOpen(c.b.id)} className="w-full rounded-lg bg-slate-50 px-2.5 py-2 text-left text-xs hover:bg-slate-100">
                    <span className="block text-slate-500">
                      {timeLabel(c.start)}–{timeLabel(c.end)}
                    </span>
                    <span className="block truncate font-medium text-ink">{c.b.name}</span>
                    <span className="block truncate text-slate-500">{[c.b.teacher?.name, roomLabel(c.b.room)].filter(Boolean).join(' · ')}</span>
                  </button>
                </li>
              ))}
              {!classes.length && <li className="text-xs text-slate-500">{tr('No classes')}</li>}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
