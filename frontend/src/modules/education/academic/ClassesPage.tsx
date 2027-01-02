import { useMutation } from '@tanstack/react-query';
import { CalendarClock, ExternalLink, Plus, Radio, Trash2, Video } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Spinner, Tabs, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { zonedLocalToIso } from '../../../lib/options';
import { videoEmbed } from '../../../lib/videoEmbed';
import { localIn } from '../quiz/shared';
import { Actions, useBatches, useEdu, useEducation, whenLabel } from '../shared';
import { AcademicsNav, BatchChoice, ListFilter, SubjectField, TextArea, toldText, type Named, type Told } from './parts';

interface Lecture {
  id: string;
  title: string;
  subject: Named | null;
  chapter: string;
  note: string;
  batches: Named[];
  startsAt: string | null;
  minutes: number;
  joinUrl: string;
  videoUrl: string;
  by: string;
  joined: number;
  watched: number;
}
const end = (l: Lecture) => (l.startsAt ? Date.parse(l.startsAt) + l.minutes * 60_000 : 0);
const live = (l: Lecture, now = Date.now()) => !!l.startsAt && Date.parse(l.startsAt) <= now && now < end(l);

/** Live classes on Meet, Zoom or YouTube, and recordings. */
export function ClassesPage() {
  const { marks, tz } = useEducation();
  const [batchId, setBatchId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [tab, setTab] = useState<'next' | 'past'>('next');
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ lectures: Lecture[] }>(`/classes?${new URLSearchParams({ ...(batchId ? { batchId } : {}), ...(subjectId ? { subjectId } : {}) })}`);
  const all = q.data?.lectures ?? [];
  const next = all.filter((l) => end(l) > Date.now()).reverse();
  const past = all.filter((l) => end(l) <= Date.now());
  const list = tab === 'next' ? next : past;
  return (
    <>
      <PageHeader
        title={tr('Live and recorded classes')}
        description={tr('Teach on Google Meet, Zoom or YouTube. Students join and watch from the portal, and you see who came.')}
        actions={
          marks && (
            <Button disabled={!batches.length} onClick={() => setOpen('new')}>
              <Plus className="size-4" /> {tr('Add a class')}
            </Button>
          )
        }
      />
      <AcademicsNav />
      <div className="mb-3">
        <Tabs label={tr('Classes')} value={tab} onChange={setTab} tabs={[{ value: 'next', label: tr('Live and planned'), count: next.length }, { value: 'past', label: tr('Recordings and past'), count: past.length }]} />
      </div>
      <ListFilter batchId={batchId} subjectId={subjectId} onBatch={setBatchId} onSubject={setSubjectId} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the classes')} onRetry={() => void q.refetch()} />
      ) : list.length ? (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((l) => (
            <li key={l.id}>
              <button type="button" onClick={() => setOpen(l.id)} className="flex h-full w-full flex-col gap-3 rounded-2xl border border-slate-200 bg-surface p-4 text-left shadow-card transition-colors hover:border-slate-300">
                <span className="flex w-full items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700">{l.startsAt ? <Radio className="size-4" aria-hidden /> : <Video className="size-4" aria-hidden />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-sm font-semibold text-ink">{l.title}</span>
                    <span className="block truncate text-xs text-slate-500">{[l.subject?.name, l.chapter].filter(Boolean).join(' · ')}</span>
                  </span>
                  {live(l) ? <Badge tone="red">{tr('Live now')}</Badge> : l.videoUrl ? <Badge tone="green">{tr('Recording')}</Badge> : null}
                </span>
                {l.startsAt && (
                  <span className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                    <CalendarClock className="size-4" aria-hidden /> {whenLabel(l.startsAt, tz)}, {tr('{n} min', { n: l.minutes })}
                  </span>
                )}
                <span className="mt-auto flex items-center justify-between gap-3 text-xs text-slate-600">
                  <span className="truncate">{l.batches.map((b) => b.name).join(', ')}</span>
                  <span className="shrink-0">{[l.joined && tr('{n} joined', { n: l.joined }), l.watched && tr('{n} watched', { n: l.watched })].filter(Boolean).join(' · ')}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Card>
          <EmptyState icon={<Video className="size-5" />} title={tab === 'next' ? tr('No live class planned') : tr('No recordings yet')}>
            {tab === 'next' ? tr('Make a meeting in Google Meet or Zoom, and add its link here with the day and time.') : tr('Upload a video to YouTube (as "unlisted") or Google Drive, and add its link here.')}
          </EmptyState>
        </Card>
      )}
      {open === 'new' && <LectureForm lecture={null} initial={batchId} onClose={() => setOpen(null)} onSaved={(l) => setOpen(l.id)} />}
      {open && open !== 'new' && <LectureView key={open} id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function LectureForm({ lecture: l, initial = '', onClose, onSaved }: { lecture: Lecture | null; initial?: string; onClose: () => void; onSaved: (l: Lecture) => void }) {
  const { base, tz, refresh } = useEducation();
  const [kind, setKind] = useState<'live' | 'video'>(l && !l.startsAt ? 'video' : 'live');
  const [f, setF] = useState({ title: l?.title ?? '', subjectId: l?.subject?.id ?? '', chapter: l?.chapter ?? '', note: l?.note ?? '', batchIds: l?.batches.map((b) => b.id) ?? (initial ? [initial] : []), startsAt: l?.startsAt ? localIn(l.startsAt, tz) : '', minutes: String(l?.minutes ?? 60), joinUrl: l?.joinUrl ?? '', videoUrl: l?.videoUrl ?? '' });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, subjectId: f.subjectId || null, minutes: Number(f.minutes), ...(kind === 'live' ? { startsAt: zonedLocalToIso(f.startsAt, tz) } : { startsAt: null, joinUrl: '' }) };
      return l ? api.patch<{ lecture: Lecture }>(`${base}/classes/${l.id}`, body) : api.post<{ lecture: Lecture }>(`${base}/classes`, body);
    },
    onSuccess: (r) => (refresh(), onSaved(r.lecture)),
  });
  const bad = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={l ? tr('Edit class') : tr('Add a class')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Tabs label={tr('Kind')} value={kind} onChange={setKind} tabs={[{ value: 'live', label: tr('Live class') }, { value: 'video', label: tr('Only a recording') }]} />
        <Field label={tr('Title')} htmlFor="le-title" error={bad('title')}>
          <Input id="le-title" required autoFocus maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
        {kind === 'live' && (
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field label={tr('Day and time')} htmlFor="le-start" error={bad('startsAt')}>
              <Input id="le-start" type="datetime-local" required value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} />
            </Field>
            <Field label={tr('Minutes')} htmlFor="le-min" error={bad('minutes')}>
              <Input id="le-min" type="number" required min={5} max={600} value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} />
            </Field>
            <div className="sm:col-span-2">
              <Field label={tr('Link of the meeting')} htmlFor="le-join" error={bad('joinUrl')} hint={tr('From Google Meet, Zoom, Teams or YouTube Live. Students see it in the portal from 15 minutes before the class.')}>
                <Input id="le-join" type="url" placeholder="https://meet.google.com/…" maxLength={1000} value={f.joinUrl} onChange={(e) => setF({ ...f, joinUrl: e.target.value })} />
              </Field>
            </div>
          </div>
        )}
        <Field label={kind === 'live' ? tr('Link of the recording (after the class)') : tr('Link of the recording')} htmlFor="le-video" error={bad('videoUrl')} hint={tr('YouTube (unlisted), Google Drive (shared with the link) or Vimeo play inside the portal. Anybody who has the link can watch it.')}>
          <Input id="le-video" type="url" required={kind === 'video'} placeholder="https://youtu.be/…" maxLength={1000} value={f.videoUrl} onChange={(e) => setF({ ...f, videoUrl: e.target.value })} />
        </Field>
        <BatchChoice value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={bad('batchIds')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <SubjectField id="le-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} error={bad('subjectId')} batchIds={f.batchIds} />
          <Field label={tr('Chapter')} htmlFor="le-chapter">
            <Input id="le-chapter" maxLength={160} value={f.chapter} onChange={(e) => setF({ ...f, chapter: e.target.value })} />
          </Field>
        </div>
        <Field label={tr('Note for the students')} htmlFor="le-note">
          <TextArea id="le-note" rows={2} maxLength={2000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        {save.error != null && !['title', 'startsAt', 'minutes', 'joinUrl', 'videoUrl', 'batchIds', 'subjectId'].some(bad) && <Alert>{errorMessage(save.error)}</Alert>}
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

function LectureView({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, tz, marks, refresh } = useEducation();
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const q = useEdu<{ lecture: Lecture; students: { id: string; name: string; number: number; joinedAt: string | null; watchedAt: string | null }[] }>(`/classes/${id}`);
  const tell = useMutation({ mutationFn: (about: 'live' | 'recording') => api.post<{ told: Told }>(`${base}/classes/${id}/tell`, { about }), onSuccess: (r) => toast.success(toldText(r.told)), onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${base}/classes/${id}`), onSuccess: () => (onClose(), refresh()), onError: toast.error });
  const l = q.data?.lecture;
  if (edit && l) return <LectureForm lecture={l} onClose={() => setEdit(false)} onSaved={() => setEdit(false)} />;
  const player = l?.videoUrl ? videoEmbed(l.videoUrl) : null;
  return (
    <Modal title={l?.title ?? tr('Class')} onClose={onClose} wide>
      {!q.data || !l ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this class')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-slate-600">{[l.startsAt && `${whenLabel(l.startsAt, tz)}, ${tr('{n} min', { n: l.minutes })}`, l.subject?.name, l.chapter, l.batches.map((b) => b.name).join(', '), l.by].filter(Boolean).join(' · ')}</p>
          {l.note && <p className="text-sm break-words whitespace-pre-wrap text-slate-800">{l.note}</p>}
          <div className="flex flex-wrap gap-2">
            {l.joinUrl && end(l) > Date.now() && (
              <a href={l.joinUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">
                <Radio className="size-4" aria-hidden /> {tr('Start the class')}
              </a>
            )}
            {l.videoUrl && !player && (
              <a href={l.videoUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-brand-700 hover:underline">
                <ExternalLink className="size-4" aria-hidden /> {tr('Open the recording')}
              </a>
            )}
          </div>
          {player && <iframe src={player} title={l.title} className="aspect-video w-full rounded-xl bg-black" allow="fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />}
          <section aria-label={tr('Who came')}>
            <h3 className="mb-1.5 text-sm font-medium text-slate-700">
              {tr('Who came')}: {[l.startsAt && tr('{n} joined', { n: l.joined }), l.videoUrl && tr('{n} watched', { n: l.watched })].filter(Boolean).join(', ')}
            </h3>
            {q.data.students.length ? (
              <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 text-sm">
                {q.data.students.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 truncate text-slate-800">{s.name}</span>
                    <span className="flex gap-1.5">
                      {s.joinedAt && <Badge tone="green">{tr('Joined {when}', { when: whenLabel(s.joinedAt, tz) })}</Badge>}
                      {s.watchedAt && <Badge tone="blue">{tr('Watched')}</Badge>}
                      {!s.joinedAt && !s.watchedAt && <span className="text-xs text-slate-500">{tr('Not yet')}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">{tr('Nobody is in these batches.')}</p>
            )}
          </section>
          {marks && (
            <Actions>
              <Button variant="ghost" className="mr-auto" aria-label={tr('Delete class')} onClick={() => confirmThen(tr('Delete {name}? This cannot be undone.', { name: l.title }), () => remove.mutate())}>
                <Trash2 className="size-4" />
              </Button>
              <Button variant="secondary" onClick={() => setEdit(true)}>
                {l.startsAt && !l.videoUrl && end(l) <= Date.now() ? tr('Add the recording') : tr('Edit')}
              </Button>
              {end(l) > Date.now() && (
                <Button loading={tell.isPending} onClick={() => tell.mutate('live')}>
                  {tr('Tell the families on WhatsApp')}
                </Button>
              )}
              {l.videoUrl && end(l) <= Date.now() && (
                <Button loading={tell.isPending} onClick={() => tell.mutate('recording')}>
                  {tr('Tell them about the recording')}
                </Button>
              )}
            </Actions>
          )}
        </div>
      )}
    </Modal>
  );
}
