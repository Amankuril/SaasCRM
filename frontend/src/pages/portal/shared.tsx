import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { Skeleton, useToast } from '../../components/feedback';
import { Alert, Button, Spinner, cn, errorMessage } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { feeMoney } from '../../modules/fees/shared';
import type { Lang } from '../book/text';
import { say, sayError } from './text';

export interface About {
  name: string;
  logoUrl: string | null;
  language: Lang;
  whatsapp: string | null;
}
export interface Child {
  id: string;
  name: string;
  number: string;
  rollNo: string;
  batches: string[];
}
export interface Me {
  name: string;
  logoUrl: string | null;
  currency: string;
  today: string;
  children: Child[];
}
export interface FileInfo {
  id: string;
  name: string;
  size: number;
  mimeType: string;
}

// ---- Requests ----

interface Init {
  method?: string;
  body?: unknown;
  session?: string | null;
  file?: File;
}
export async function request(workspaceId: string, path: string, init: Init = {}): Promise<Response> {
  const res = await fetch(`/api/public/portal/${workspaceId}${path}`, {
    method: init.method ?? (init.body !== undefined || init.file ? 'POST' : 'GET'),
    headers: {
      ...(init.file ? { 'Content-Type': init.file.type, 'X-File-Name': encodeURIComponent(init.file.name) } : init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init.session ? { Authorization: `Portal ${init.session}` } : {}),
    },
    body: init.file ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
  }).catch(() => {
    throw new ApiError(0, 'OFFLINE', 'No connection.');
  });
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Something went wrong.', data?.error?.details);
}
export async function call<T>(workspaceId: string, path: string, init?: Init): Promise<T> {
  const res = await request(workspaceId, path, init);
  return (res.status === 204 ? null : await res.json()) as T;
}
/** An error in the family's language where the page knows it. */
export const problem = (err: unknown, lang: Lang): string => (err instanceof ApiError && sayError(lang, err.code)) || errorMessage(err);
export const lockedOut = (err: unknown): boolean => err instanceof ApiError && err.status === 401;

// ---- Session: stays on this phone until it ends or the family signs out ----

const keyName = (ws: string) => `zc.portal.${ws}`;
export function savedSession(ws: string): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyName(ws)) ?? 'null') as { session: string; until: number } | null;
    return v && v.until > Date.now() ? v.session : null;
  } catch {
    return null;
  }
}
export function saveSession(ws: string, v: { session: string; minutes: number } | null): void {
  try {
    if (v) localStorage.setItem(keyName(ws), JSON.stringify({ session: v.session, until: Date.now() + v.minutes * 60_000 }));
    else localStorage.removeItem(keyName(ws));
  } catch {
    /* asks for a code next time */
  }
}

// ---- The signed-in family ----

export interface Portal {
  workspaceId: string;
  session: string;
  lang: Lang;
  me: Me;
  child: Child;
  /** Address of a page of the portal. */
  to: (page: string) => string;
  money: (minor: number) => string;
}
const Context = createContext<Portal | null>(null);
export const PortalProvider = Context.Provider;
export function usePortal(): Portal {
  const p = useContext(Context);
  if (!p) throw new Error('Outside the portal');
  return p;
}
export const moneyIn = (currency: string) => (minor: number) => feeMoney(minor, currency);

/** Something about the chosen child. Its key holds the child, so that one never shows the other's. */
export function useChild<T>(path: string) {
  const { workspaceId, session, child } = usePortal();
  return useQuery({ queryKey: ['portal', workspaceId, session, child.id, path], queryFn: () => call<T>(workspaceId, `/students/${child.id}${path}`, { session }), retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) });
}

/** What a page shows while it loads, when it fails, and its data. */
export function Load<T>({ q, children }: { q: { data: T | undefined; error: unknown; refetch: () => unknown }; children: (data: T) => ReactNode }) {
  const { lang } = usePortal();
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error && !lockedOut(q.error)) {
    return (
      <div className="space-y-3">
        <Alert>{problem(q.error, lang)}</Alert>
        <Button variant="secondary" onClick={() => void q.refetch()}>
          {say(lang, 'retry')}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3" aria-busy>
      <Skeleton className="h-24 rounded-2xl" />
      <Skeleton className="h-24 rounded-2xl" />
      <Skeleton className="h-24 rounded-2xl" />
    </div>
  );
}

// ---- Small parts ----

export const Box = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn('rounded-2xl border border-slate-200 bg-surface p-4', className)}>{children}</div>;
export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-3" aria-label={title}>
    <h2 className="text-lg font-semibold text-ink">{title}</h2>
    {children}
  </section>
);
export const None = ({ children }: { children: ReactNode }) => <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-600">{children}</p>;
export const Plain = ({ children }: { children: string }) => <p className="text-sm break-words whitespace-pre-wrap text-slate-700">{children}</p>;

/** Files need the session in a header, so they are fetched and then handed to the browser. */
export function FileButton({ path, name, label, onDone, plain = false }: { path: string; name: string; label?: string; onDone?: () => void; /** Like a link in a list instead of a button. */ plain?: boolean }) {
  const { workspaceId, session, child, lang } = usePortal();
  const toast = useToast();
  const get = useMutation({
    mutationFn: async () => (await request(workspaceId, `/students/${child.id}${path}`, { session })).blob(),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      onDone?.();
    },
    onError: (e) => toast.error(problem(e, lang)),
  });
  if (!plain) {
    return (
      <Button variant="secondary" className="min-h-11" loading={get.isPending} onClick={() => get.mutate()}>
        <Download className="size-4" /> {label ?? say(lang, 'download')}
      </Button>
    );
  }
  return (
    <button type="button" disabled={get.isPending} onClick={() => get.mutate()} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium text-brand-700 hover:underline">
      {get.isPending ? <Spinner /> : <FileText className="size-4 shrink-0" aria-hidden />}
      <span className="min-w-0 truncate">{label ?? name}</span>
    </button>
  );
}

/** A month, one step back or forward. */
export const stepMonth = (month: string, by: number): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
export const stepDay = (day: string, by: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
