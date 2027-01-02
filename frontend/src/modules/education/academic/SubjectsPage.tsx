import { useMutation } from '@tanstack/react-query';
import { Pencil, Plus, Shapes, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Spinner, Toggle, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { Actions, useCourses, useEducation } from '../shared';
import { AcademicsNav, BatchChoice, useSubjects, type Subject } from './parts';

export function SubjectsPage() {
  const { base, batches: manage, refresh } = useEducation();
  const toast = useToast();
  const q = useSubjects();
  const courses = useCourses().data?.courses ?? [];
  const [open, setOpen] = useState<Subject | 'new' | null>(null);
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (s: Subject) => api.delete(`${base}/subjects/${s.id}`), onSuccess: refresh, onError: toast.error });
  const names = (s: Subject) => (s.courseIds.length ? courses.filter((c) => s.courseIds.includes(c.id)).map((c) => c.name).join(', ') : tr('All courses'));
  return (
    <>
      <PageHeader
        title={tr('Subjects')}
        description={tr('Used in the timetable, study material, homework and exams.')}
        actions={
          manage && (
            <Button onClick={() => setOpen('new')}>
              <Plus className="size-4" /> {tr('New subject')}
            </Button>
          )
        }
      />
      <AcademicsNav />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the subjects')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {q.data.subjects.length ? (
            <ul className="divide-y divide-slate-100">
              {q.data.subjects.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">
                      {s.name} {s.code && <span className="text-xs font-normal text-slate-500">{s.code}</span>}
                    </p>
                    <p className="truncate text-xs text-slate-500">{names(s)}</p>
                  </div>
                  {!s.active && <Badge>{tr('Off')}</Badge>}
                  {manage && (
                    <>
                      <Button variant="ghost" aria-label={tr('Edit {name}', { name: s.name })} onClick={() => setOpen(s)}>
                        <Pencil className="size-4" />
                      </Button>
                      <Button variant="ghost" aria-label={tr('Delete {name}', { name: s.name })} onClick={() => confirmThen(tr('Delete {name}?', { name: s.name }), () => remove.mutate(s))}>
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Shapes className="size-5" />} title={tr('No subjects yet')}>
              {tr('Add Physics, Maths or whatever you teach. Then a timetable, homework or exam can name the subject.')}
            </EmptyState>
          )}
        </Card>
      )}
      {open && <SubjectDialog subject={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </>
  );
}

function SubjectDialog({ subject: s, onClose }: { subject: Subject | null; onClose: () => void }) {
  const { base, refresh } = useEducation();
  const courses = useCourses().data?.courses.filter((c) => c.active || s?.courseIds.includes(c.id)) ?? [];
  const [f, setF] = useState({ name: s?.name ?? '', code: s?.code ?? '', courseIds: s?.courseIds ?? [], active: s?.active ?? true });
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => (s ? api.patch(`${base}/subjects/${s.id}`, f) : api.post(`${base}/subjects`, f)), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={s ? tr('Edit subject') : tr('New subject')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-[2fr_1fr] gap-4">
          <Field label={tr('Name')} htmlFor="su-name" error={fieldError(save.error, 'name')}>
            <Input id="su-name" required autoFocus maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label={tr('Code')} htmlFor="su-code">
            <Input id="su-code" maxLength={20} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
          </Field>
        </div>
        <BatchChoice label={tr('Courses')} among={courses} value={f.courseIds} onChange={(courseIds) => setF({ ...f, courseIds })} error={fieldError(save.error, 'courseIds')} />
        <p className="text-xs text-slate-500">{tr('Choose none when it is taught in every course.')}</p>
        {s && (
          <div className="flex items-center justify-between text-sm text-slate-700">
            {tr('In use')} <Toggle label={tr('In use')} checked={f.active} onChange={(active) => setF({ ...f, active })} />
          </div>
        )}
        {save.error != null && !fieldError(save.error, 'name') && <Alert>{errorMessage(save.error)}</Alert>}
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
