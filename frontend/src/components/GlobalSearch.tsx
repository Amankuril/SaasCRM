import { useMutation, useQuery } from '@tanstack/react-query';
import { BadgeCheck, Contact, Filter, GraduationCap, HeartHandshake, IndianRupee, MessageSquare, Phone, ReceiptText, Search, UsersRound, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useWorkspace } from '../layouts/workspaceContext';
import { api, type Panel } from '../lib/api';
import { t } from '../lib/i18n';
import { formatPhone } from '../lib/phone';
import { feeMoney } from '../modules/fees/shared';
import { useToast } from './feedback';
import { Input, cn, errorMessage } from './ui';

interface Hit {
  kind: 'student' | 'patient' | 'enquiry' | 'contact' | 'parent' | 'receipt' | 'staff';
  id: string;
  name: string;
  number: number | null;
  detail: string;
  phone: string | null;
  contactId: string | null;
  chatId: string | null;
  bill: { id: string; amount: number } | null;
}
const KIND: Record<Hit['kind'], { title: string; icon: LucideIcon; to: (h: Hit) => string }> = {
  student: { title: 'Students', icon: GraduationCap, to: (h) => `education/students/${h.id}` },
  patient: { title: 'Patients', icon: UsersRound, to: (h) => `practice/patients/${h.id}` },
  enquiry: { title: 'Enquiries', icon: Filter, to: (h) => `education/admissions?id=${h.id}` },
  contact: { title: 'Contacts', icon: Contact, to: (h) => `contacts/${h.id}` },
  parent: { title: 'Parents', icon: HeartHandshake, to: (h) => `education/parents?id=${h.id}` },
  receipt: { title: 'Receipts', icon: ReceiptText, to: (h) => `fees?bill=${h.id}` },
  staff: { title: 'Staff', icon: BadgeCheck, to: () => 'team' },
};
const HINT: Record<Panel, string> = { general: 'Name or phone number', education: 'Student, parent or phone number', clinic: 'Patient or phone number' };

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** The search button of the top bar. Ctrl+K (or Cmd+K), or / when nothing is being typed, opens it too. */
export function GlobalSearch({ bar = false }: { /** A wide field instead of a small button (institute layout). */ bar?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target) && !document.querySelector('[aria-modal="true"]');
      if (!slash && !((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      {bar ? (
        <button type="button" onClick={() => setOpen(true)} aria-label={t('Search')} aria-keyshortcuts="Control+K Meta+K" className="inline-flex h-[38px] min-w-0 shrink-0 items-center gap-2 rounded-full border border-transparent px-2.5 text-left text-sm text-slate-500 transition-colors hover:border-brand-500 md:max-w-[26rem] md:flex-1 md:shrink md:border-slate-200 md:bg-surface md:px-3.5">
          <Search className="size-[18px] shrink-0" />
          <span className="hidden min-w-0 flex-1 truncate md:block">{t('Search student, lead, receipt')}</span>
          <kbd className="hidden shrink-0 rounded-md border border-slate-200 bg-surface px-1.5 font-sans text-[11px] lg:block">Ctrl K</kbd>
        </button>
      ) : (
        <button type="button" onClick={() => setOpen(true)} aria-label={t('Search people')} aria-keyshortcuts="Control+K Meta+K" className="inline-flex shrink-0 items-center gap-2 rounded-full p-2 text-sm font-medium text-slate-700 hover:text-ink sm:border sm:border-slate-200 sm:bg-surface sm:px-3 sm:py-1.5 sm:text-xs">
          <Search className="size-5 sm:size-3.5" /> <span className="hidden xl:inline">{t('Search')}</span>
        </button>
      )}
      {open && <SearchDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement);
  useEffect(() => {
    const timer = setTimeout(() => (setQ(text.trim()), setAt(0)), 200);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    const from = before.current;
    return () => (from instanceof HTMLElement ? from.focus({ preventScroll: true }) : undefined);
  }, []);
  const ready = q.length >= 2;
  const query = useQuery({
    queryKey: ['people-search', workspace.id, q],
    queryFn: () => api.get<{ results: Hit[] }>(`/workspaces/${workspace.id}/search?${new URLSearchParams({ q })}`),
    enabled: ready,
    staleTime: 10_000,
    // The last results stay while the next letters are looked up.
    placeholderData: (last) => last,
  });
  const hits = ready ? (query.data?.results ?? []) : [];
  const href = (h: Hit) => `/w/${workspace.id}/${KIND[h.kind].to(h)}`;
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') return onClose();
    if (e.target !== document.getElementById('people-search') || !hits.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
      setAt(next);
      list.current?.querySelector(`[data-at="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    if (e.key === 'Enter' && text.trim() === q && hits[at]) {
      e.preventDefault();
      onClose();
      navigate(href(hits[at]));
    }
  };
  return (
    <div className="fade-in fixed inset-0 z-50 flex justify-center bg-black/40 sm:items-start sm:p-4 sm:pt-[10vh]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('Search people')} className="sheet-in flex h-[100dvh] w-full flex-col overflow-hidden bg-surface shadow-xl sm:h-auto sm:max-h-[75vh] sm:max-w-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2.5">
          <Search className="ml-1 size-5 shrink-0 text-slate-500" />
          <input id="people-search" autoFocus autoComplete="off" spellCheck={false} enterKeyHint="search" maxLength={80} aria-label={t('Search people')} placeholder={t(HINT[workspace.panel])} value={text} onChange={(e) => setText(e.target.value)} className="min-w-0 flex-1 bg-transparent py-1.5 text-base text-ink placeholder:text-slate-400 focus:outline-none" />
          <button type="button" onClick={onClose} aria-label={t('Close')} className="rounded-full p-2 text-slate-500 hover:bg-slate-100 hover:text-ink">
            <X className="size-5" />
          </button>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-2" aria-live="polite" aria-busy={query.isFetching}>
          {!ready ? (
            <p className="px-3 py-8 text-center text-sm text-slate-500">{t('Type at least 2 letters or numbers.')}</p>
          ) : query.error ? (
            <p className="px-3 py-8 text-center text-sm text-red-600">{errorMessage(query.error)}</p>
          ) : query.isPending ? (
            <p className="px-3 py-8 text-center text-sm text-slate-500">{t('Loading…')}</p>
          ) : hits.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-slate-500">{t('Nobody found')}</p>
          ) : (
            hits.map((h, i) => (
              <div key={h.kind + h.id}>
                {hits[i - 1]?.kind !== h.kind && <p className="px-3 pt-3 pb-1 text-xs font-medium text-slate-500">{t(KIND[h.kind].title)}</p>}
                <Row hit={h} at={i} active={i === at} href={href(h)} onClose={onClose} />
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ hit: h, at, active, href, onClose }: { hit: Hit; at: number; active: boolean; href: string; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const [link, setLink] = useState('');
  const Icon = KIND[h.kind].icon;
  const pay = useMutation({
    mutationFn: () => api.post<{ url: string }>(`/workspaces/${workspace.id}/fees/invoices/${h.bill!.id}/link`),
    // Some browsers refuse to copy after waiting for the server: the link is shown as well.
    onSuccess: ({ url }) => (setLink(url), void navigator.clipboard?.writeText(url).then(() => toast.success(t('Payment link copied')), () => undefined)),
    onError: toast.error,
  });
  const action = 'grid size-10 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-slate-200/70 hover:text-ink disabled:opacity-50';
  return (
    <div data-at={at} className={cn('rounded-xl', active && 'bg-slate-100')}>
      <div className="flex items-center gap-1 pr-1">
        <Link to={href} onClick={onClose} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2">
          <Icon className="size-4 shrink-0 text-slate-500" strokeWidth={1.75} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-ink">
              {h.name}
              {h.number !== null && <span className="font-normal text-slate-500"> #{h.number}</span>}
            </span>
            <span className="block truncate text-xs text-slate-500">{[h.detail, h.phone && formatPhone(h.phone)].filter(Boolean).join(' · ')}</span>
          </span>
        </Link>
        {h.phone && (
          <a href={`tel:${h.phone}`} className={action} aria-label={t('Call {name}', { name: h.name })} title={t('Call')}>
            <Phone className="size-4" />
          </a>
        )}
        {h.chatId && (
          <Link to={`/w/${workspace.id}/inbox?c=${h.chatId}`} onClick={onClose} className={action} aria-label={t('Chat with {name}', { name: h.name })} title={t('Chat')}>
            <MessageSquare className="size-4" />
          </Link>
        )}
        {h.bill && (
          <button type="button" disabled={pay.isPending} onClick={() => pay.mutate()} className={action} aria-label={t('Copy payment link for {name}', { name: h.name })} title={t('Copy payment link, {amount} due', { amount: feeMoney(h.bill.amount, workspace.currency) })}>
            <IndianRupee className="size-4" />
          </button>
        )}
      </div>
      {link && (
        <div className="px-3 pb-2">
          <Input readOnly aria-label={t('Payment link')} value={link} onFocus={(e) => e.target.select()} />
          <p className="mt-1 text-xs text-slate-500">{t('Not sent to anyone yet: paste it where you need it.')}</p>
        </div>
      )}
    </div>
  );
}
