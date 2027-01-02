import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, Circle, CircleDot, Play, QrCode as QrIcon, Radio } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button } from '../../components/ui';
import { videoEmbed } from '../../lib/videoEmbed';
import { Box, Load, None, Part, Plain, call, problem, useChild, usePortal } from './shared';
import { when } from './tests';
import { dayText, say } from './text';

// ---- Syllabus ----

interface Syllabus {
  batches: { id: string; name: string; subjects: { name: string; done: number; chapters: { id: string; name: string; state: 'open' | 'doing' | 'done'; doneOn: string | null }[] }[] }[];
}
export function SyllabusPage() {
  const { lang } = usePortal();
  const q = useChild<Syllabus>('/syllabus');
  return (
    <Load q={q}>
      {(d) =>
        d.batches.length ? (
          <div className="space-y-5">
            {d.batches.map((b) => (
              <Part key={b.id} title={b.name}>
                <div className="space-y-3">
                  {b.subjects.map((s) => {
                    const pct = Math.round((s.done / s.chapters.length) * 100);
                    return (
                      <Box key={s.name}>
                        <details className="group">
                          <summary className="cursor-pointer list-none space-y-2">
                            <span className="flex items-center justify-between gap-3">
                              <span className="font-semibold text-ink">{s.name || say(lang, 'allChapters')}</span>
                              <span className="flex items-center gap-2 text-sm text-slate-600 tabular-nums">
                                {s.done}/{s.chapters.length} <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
                              </span>
                            </span>
                            <span className="block h-2 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={s.name || say(lang, 'allChapters')}>
                              <span className="block h-full rounded-full bg-brand-600" style={{ width: `${pct}%` }} />
                            </span>
                          </summary>
                          <ul className="mt-3 divide-y divide-slate-100 text-sm">
                            {s.chapters.map((c) => (
                              <li key={c.id} className="flex items-center gap-2.5 py-2">
                                {c.state === 'done' ? <CheckCircle2 className="size-4 shrink-0 text-green-700" aria-hidden /> : c.state === 'doing' ? <CircleDot className="size-4 shrink-0 text-amber-600" aria-hidden /> : <Circle className="size-4 shrink-0 text-slate-400" aria-hidden />}
                                <span className="min-w-0 flex-1 text-ink">{c.name}</span>
                                <span className="shrink-0 text-xs text-slate-600">{c.state === 'done' ? (c.doneOn ? dayText(c.doneOn, lang) : say(lang, 'chapterDone')) : c.state === 'doing' ? say(lang, 'chapterNow') : ''}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </Box>
                    );
                  })}
                </div>
              </Part>
            ))}
          </div>
        ) : (
          <None>{say(lang, 'noSyllabus')}</None>
        )
      }
    </Load>
  );
}

// ---- Live and recorded classes ----

interface Lecture {
  id: string;
  title: string;
  subject: string;
  chapter: string;
  note: string;
  startsAt: string | null;
  minutes: number;
  live: boolean;
  over: boolean;
  video: boolean;
  watched: boolean;
}
export function ClassesPage() {
  const { lang } = usePortal();
  const q = useChild<{ classes: Lecture[] }>('/classes');
  // The button to join appears by itself when the time comes.
  const { refetch } = q;
  useEffect(() => {
    const t = setInterval(() => void refetch(), 60_000);
    return () => clearInterval(t);
  }, [refetch]);
  return (
    <Load q={q}>
      {(d) => {
        const next = d.classes.filter((c) => !c.over).reverse();
        const videos = d.classes.filter((c) => c.over && c.video);
        if (!next.length && !videos.length) return <None>{say(lang, 'noClassesOnline')}</None>;
        return (
          <>
            {next.length > 0 && (
              <Part title={say(lang, 'liveClasses')}>
                <div className="space-y-3">
                  {next.map((c) => (
                    <One key={c.id} c={c} />
                  ))}
                </div>
              </Part>
            )}
            {videos.length > 0 && (
              <Part title={say(lang, 'recordings')}>
                <div className="space-y-3">
                  {videos.map((c) => (
                    <One key={c.id} c={c} />
                  ))}
                </div>
              </Part>
            )}
          </>
        );
      }}
    </Load>
  );
}
function One({ c }: { c: Lecture }) {
  const { workspaceId, session, child, lang } = usePortal();
  const [player, setPlayer] = useState<string | null>(null);
  const open = useMutation({ mutationFn: (what: 'join' | 'watch') => call<{ url: string }>(workspaceId, `/students/${child.id}/classes/${c.id}/open`, { session, body: { what } }) });
  function go(what: 'join' | 'watch') {
    // Opened at once: a phone blocks a window that opens after the answer.
    const tab = window.open('', '_blank');
    open.mutate(what, {
      onSuccess: ({ url }) => {
        const inside = what === 'watch' ? videoEmbed(url) : null;
        if (inside) {
          tab?.close();
          setPlayer(inside);
        } else if (tab) {
          tab.opener = null;
          tab.location.href = url;
        } else window.location.href = url;
      },
      onError: () => tab?.close(),
    });
  }
  return (
    <Box className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold break-words text-ink">{c.title}</h3>
          <p className="text-sm text-slate-600">{[c.startsAt && when(c.startsAt, lang), c.subject, c.chapter].filter(Boolean).join(' · ')}</p>
        </div>
        {c.live ? <Badge tone="red">{say(lang, 'liveNow')}</Badge> : c.watched ? <Badge tone="green">{say(lang, 'watched')}</Badge> : null}
      </div>
      {c.note && <Plain>{c.note}</Plain>}
      {open.error != null && <Alert>{problem(open.error, lang)}</Alert>}
      {player ? (
        <iframe src={player} title={c.title} className="aspect-video w-full rounded-xl bg-black" allow="fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
      ) : (
        <div className="flex flex-wrap gap-2">
          {c.live && (
            <Button className="min-h-11" loading={open.isPending} onClick={() => go('join')}>
              <Radio className="size-4" /> {say(lang, 'joinClass')}
            </Button>
          )}
          {c.video && (
            <Button className="min-h-11" variant={c.live ? 'secondary' : 'primary'} loading={open.isPending} onClick={() => go('watch')}>
              <Play className="size-4" /> {say(lang, 'watchClass')}
            </Button>
          )}
          {!c.live && !c.over && !c.video && <p className="text-sm text-slate-600">{say(lang, 'joinSoon')}</p>}
        </div>
      )}
    </Box>
  );
}

/** The code of the ID card: shown at the door when the card was left at home. */
export function MyCard() {
  const { workspaceId, session, child, lang } = usePortal();
  const [src, setSrc] = useState('');
  const show = useMutation({
    mutationFn: async () => QRCode.toDataURL((await call<{ code: string }>(workspaceId, `/students/${child.id}/card`, { session })).code, { width: 480, margin: 2 }),
    onSuccess: setSrc,
  });
  return (
    <Box>
      {src ? (
        <div className="text-center">
          <img src={src} alt={say(lang, 'cardCode')} className="mx-auto size-56 rounded-xl bg-white" />
          <p className="mt-2 font-semibold text-ink">
            {child.name} #{child.number}
          </p>
          <p className="text-sm text-slate-600">{say(lang, 'cardHint')}</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-40 text-sm text-slate-700">{say(lang, 'cardHint')}</p>
          <Button variant="secondary" className="min-h-11" loading={show.isPending} onClick={() => show.mutate()}>
            <QrIcon className="size-4" /> {say(lang, 'cardCode')}
          </Button>
          {show.error != null && <Alert>{problem(show.error, lang)}</Alert>}
        </div>
      )}
    </Box>
  );
}
