import { Download, ExternalLink, FileText, ImageIcon, Loader2, Mic, Play, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type TimelineItem } from '../../lib/api';
import { t } from '../../lib/i18n';

type Item = Extract<TimelineItem, { kind: 'message' }>;
type Kind = 'image' | 'video' | 'audio' | 'document' | 'sticker';
const LABEL: Record<Kind, string> = { image: 'Photo', video: 'Video', audio: 'Voice note', document: 'Document', sticker: 'Sticker' };
const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'application/pdf': 'pdf' };

interface Loaded {
  url: string;
  type: string;
  size: number;
}
const sizeOf = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The photo, video, voice note or document of a message: shown in the chat, and it can be downloaded. */
export function ChatFile({ item, conversationId }: { item: Item; conversationId: string }) {
  const { workspace } = useWorkspace();
  const c = item.content as { filename?: string; mediaType?: string; mimeType?: string; link?: string; extras?: { headerMedia?: { link?: string } } };
  const header = item.type === 'template' ? ((item.content.template as { components?: { type: string; format?: string }[] } | undefined)?.components ?? []).find((x) => x.type === 'HEADER')?.format?.toLowerCase() : null;
  const kind = ((header ?? c.mediaType ?? item.type) as Kind) in LABEL ? ((header ?? c.mediaType ?? item.type) as Kind) : 'document';
  const link = c.link ?? c.extras?.headerMedia?.link ?? null;
  const [file, setFile] = useState<Loaded | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [problem, setProblem] = useState('');
  const [big, setBig] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const picture = kind === 'image' || kind === 'sticker';

  async function load(): Promise<Loaded | null> {
    if (file) return file;
    setState('loading');
    try {
      const blob = await api.blob(`/workspaces/${workspace.id}/conversations/${conversationId}/messages/${item.id}/file`);
      if (!alive.current) return null;
      const next = { url: URL.createObjectURL(blob), type: blob.type, size: blob.size };
      setFile(next);
      setState('idle');
      return next;
    } catch (err) {
      if (alive.current) {
        setProblem(errorMessage(err));
        setState('failed');
      }
      return null;
    }
  }

  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  useEffect(() => () => void (file && URL.revokeObjectURL(file.url)), [file]);
  // Pictures load when they come into view; the rest waits for a click, to save mobile data.
  useEffect(() => {
    if (!picture || !item.hasFile || !box.current) return;
    const seen = new IntersectionObserver((e) => {
      if (!e[0]?.isIntersecting) return;
      seen.disconnect();
      void load();
    });
    seen.observe(box.current);
    return () => seen.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.hasFile]);

  const name = (type: string) => c.filename || `${LABEL[kind].toLowerCase().replace(' ', '-')}-${item.createdAt.slice(0, 10)}${EXTENSION[type] ? `.${EXTENSION[type]}` : ''}`;
  async function save() {
    const f = await load();
    if (f) Object.assign(document.createElement('a'), { href: f.url, download: name(f.type) }).click();
  }
  async function open() {
    // The tab is opened by the click itself, or the browser blocks it.
    const tab = window.open('', '_blank');
    const f = await load();
    if (f && tab) tab.location.href = f.url;
    else tab?.close();
  }

  if (!item.hasFile) {
    if (!link) return <Row icon={<FileText className="size-4" />} name={c.filename ?? t(LABEL[kind])} />;
    if (picture) {
      return (
        <a href={link} target="_blank" rel="noreferrer">
          <img src={link} alt={t(LABEL[kind])} loading="lazy" className="mb-1.5 max-h-72 w-auto max-w-full rounded-lg object-contain" />
        </a>
      );
    }
    return (
      <Row icon={<FileText className="size-4" />} name={c.filename ?? t(LABEL[kind])}>
        <a href={link} target="_blank" rel="noreferrer" className={tool} aria-label={t('Open file')}>
          <ExternalLink className="size-4" />
        </a>
      </Row>
    );
  }

  const again = state === 'failed' && (
    <p className="mt-1 flex items-start gap-1.5 text-xs text-red-600">
      <span className="min-w-0">{t(problem)}</span>
      <button type="button" className="shrink-0 underline" onClick={() => void load()}>
        {t('Try again')}
      </button>
    </p>
  );
  const saveButton = (
    <button type="button" className={tool} onClick={() => void save()} disabled={state === 'loading'} aria-label={t('Download {x}', { x: c.filename ?? t(LABEL[kind]) })} title={t('Download')}>
      {state === 'loading' ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
    </button>
  );

  return (
    <div ref={box} className="mb-1.5 max-w-full">
      {picture ? (
        file ? (
          <div className="group relative w-fit max-w-full">
            <button type="button" onClick={() => setBig(true)} aria-label={t('Open photo')} className="block max-w-full">
              <img src={file.url} alt={t(LABEL[kind])} className={kind === 'sticker' ? 'size-32 object-contain' : 'max-h-72 min-h-16 w-auto max-w-full rounded-lg object-contain'} />
            </button>
            <button type="button" onClick={() => void save()} aria-label={t('Download photo')} title={t('Download')} className="absolute top-2 right-2 flex size-8 items-center justify-center rounded-full bg-black/60 text-[#fff] hover:bg-black/80">
              <Download className="size-4" />
            </button>
          </div>
        ) : (
          <div className="flex h-40 w-56 max-w-full items-center justify-center rounded-lg bg-black/5 text-slate-500">
            {state === 'failed' ? <ImageIcon className="size-6" /> : <Loader2 className="size-5 animate-spin" aria-label={t('Loading…')} />}
          </div>
        )
      ) : kind === 'audio' ? (
        file ? (
          <div className="flex items-center gap-1">
            <audio controls autoPlay src={file.url} className="h-10 w-60 max-w-full" />
            {saveButton}
          </div>
        ) : (
          <Row icon={<Mic className="size-4" />} name={t(LABEL.audio)}>
            <button type="button" className={tool} onClick={() => void load()} disabled={state === 'loading'} aria-label={t('Play')}>
              {state === 'loading' ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            </button>
          </Row>
        )
      ) : kind === 'video' ? (
        file ? (
          <div>
            <video controls src={file.url} className="max-h-72 max-w-full rounded-lg bg-[#000]" />
            <div className="mt-1 flex justify-end">{saveButton}</div>
          </div>
        ) : (
          <button type="button" onClick={() => void load()} disabled={state === 'loading'} className="flex h-40 w-56 max-w-full flex-col items-center justify-center gap-2 rounded-lg bg-black/70 text-sm text-[#fff]">
            {state === 'loading' ? <Loader2 className="size-7 animate-spin" /> : <Play className="size-7" />}
            {t('Play video')}
          </button>
        )
      ) : (
        <Row icon={<FileText className="size-4" />} name={c.filename ?? t(LABEL.document)} note={file ? sizeOf(file.size) : undefined}>
          {(c.mimeType === 'application/pdf' || /\.pdf$/i.test(c.filename ?? '')) && (
            <button type="button" className={tool} onClick={() => void open()} aria-label={t('Open file')} title={t('Open file')}>
              <ExternalLink className="size-4" />
            </button>
          )}
          {saveButton}
        </Row>
      )}
      {again}
      {big && file && <Lightbox file={file} onClose={() => setBig(false)} onSave={() => void save()} />}
    </div>
  );
}

const tool = 'flex size-8 shrink-0 items-center justify-center rounded-full text-slate-600 hover:bg-black/10 hover:text-ink';

function Row({ icon, name, note, children }: { icon: React.ReactNode; name: string; note?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-1 flex max-w-full min-w-52 items-center gap-2 rounded-lg bg-black/5 py-1.5 pr-1.5 pl-2.5 text-slate-700">
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 text-[13px]">
        <span className="block truncate font-medium">{name}</span>
        {note && <span className="block text-xs text-slate-500">{note}</span>}
      </span>
      {children}
    </div>
  );
}

function Lightbox({ file, onClose, onSave }: { file: Loaded; onClose: () => void; onSave: () => void }) {
  const [turn, setTurn] = useState(0);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const button = 'flex size-10 items-center justify-center rounded-full bg-[#ffffff26] text-[#fff] hover:bg-[#ffffff40]';
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t('Photo')} className="fade-in fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-4" onClick={onClose}>
      <img src={file.url} alt={t('Photo')} style={{ rotate: `${turn * 90}deg` }} className="max-h-full max-w-full object-contain transition-[rotate]" onClick={(e) => e.stopPropagation()} />
      <div className="absolute top-4 right-4 flex gap-2" onClick={(e) => e.stopPropagation()}>
        <button type="button" className={button} onClick={() => setTurn(turn + 1)} aria-label={t('Turn photo')}>
          <RotateCw className="size-5" />
        </button>
        <button type="button" className={button} onClick={onSave} aria-label={t('Download photo')}>
          <Download className="size-5" />
        </button>
        <button ref={close} type="button" className={button} onClick={onClose} aria-label={t('Close')}>
          <X className="size-5" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
