import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, LogOut, ShieldCheck, Smartphone } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError, api, type Role } from '../lib/api';
import { brandName } from '../lib/branding';
import { t } from '../lib/i18n';
import { ROLE_INFO, formatDate } from '../lib/options';
import { OtpInput } from './auth';
import { confirmThen } from './confirm';
import { Modal } from './crm';
import { useToast } from './feedback';
import { Alert, Badge, Button, Field, Input, LoadError, Spinner, Toggle, errorMessage, fieldError } from './ui';

export const needsAppCode = (err: unknown) => err instanceof ApiError && err.code === 'TWO_FACTOR_REQUIRED';

/** The last login step: a code of the authenticator app, or a recovery code when the phone is gone. */
export function AppCodeForm({ error, busy, onSubmit, onRestart }: { error: unknown; busy: boolean; onSubmit: (code: string) => void; onRestart: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const expired = error instanceof ApiError && error.code === 'CHALLENGE_EXPIRED';
  const wrong = error instanceof ApiError && error.code === 'INVALID_CODE';
  useEffect(() => {
    if (wrong) setCode('');
  }, [wrong, error]);
  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onSubmit(code.trim());
      }}
    >
      <p className="text-sm text-slate-600">{recovery ? t('Enter one of the recovery codes you saved. Each works once.') : t('Open the authenticator app on your phone and enter the 6-digit code for {app}.', { app: brandName() })}</p>
      {error != null && <Alert>{errorMessage(error)}</Alert>}
      {recovery ? (
        <Input autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={20} aria-label={t('Recovery code')} placeholder="abcde-fghij" className="w-full text-center text-lg tracking-widest" value={code} onChange={(e) => setCode(e.target.value)} />
      ) : (
        <OtpInput value={code} onChange={setCode} onComplete={onSubmit} disabled={busy || expired} invalid={wrong} />
      )}
      {expired ? (
        <Button type="button" className="w-full rounded-xl py-3" onClick={onRestart}>
          {t('Log in again')}
        </Button>
      ) : (
        <Button type="submit" className="w-full rounded-xl py-3 text-base" loading={busy} disabled={recovery ? code.trim().length < 10 : code.length !== 6}>
          {t('Log in')}
        </Button>
      )}
      <button type="button" className="text-sm font-semibold text-brand-700 hover:underline" onClick={() => (setRecovery(!recovery), setCode(''))}>
        {recovery ? t('Use the app code') : t('Lost your phone? Use a recovery code')}
      </button>
    </form>
  );
}

interface State {
  enabled: boolean;
  enabledAt: string | null;
  recoveryLeft: number;
  requiredBy: string[];
}
const KEY = ['two-factor'];

/** Settings > Profile & security, and the Super Admin's own security page. */
export function TwoFactorSettings() {
  const { reload } = useAuth();
  const client = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<State>('/auth/me/two-factor') });
  const [open, setOpen] = useState<'setup' | 'codes' | 'off' | null>(null);
  const changed = () => {
    void client.invalidateQueries({ queryKey: KEY });
    void client.invalidateQueries({ queryKey: ['workspace-security'] });
    void client.invalidateQueries({ queryKey: ['workspace'] });
    void reload();
  };
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what="your security settings" onRetry={() => void q.refetch()} />;
  const s = q.data;
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 text-sm">
        <Badge tone={s.enabled ? 'green' : 'gray'}>{s.enabled ? t('On') : t('Off')}</Badge>
        <div>
          <p className="font-medium text-ink">{t('Authenticator app')}</p>
          <p className="text-slate-600">{s.enabled ? t('On since {date}. {n} recovery codes left.', { date: formatDate(s.enabledAt!), n: s.recoveryLeft }) : t('Safer than a code by email: a free app on your phone, such as Google Authenticator, shows a new code every 30 seconds.')}</p>
        </div>
      </div>
      {s.enabled && s.recoveryLeft < 3 && <Alert tone="info">{t('Few recovery codes are left. Make new ones, so you can still log in without your phone.')}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button variant={s.enabled ? 'secondary' : 'primary'} onClick={() => setOpen('setup')}>
          <Smartphone className="size-4" /> {s.enabled ? t('Move to another phone') : t('Set up authenticator app')}
        </Button>
        {s.enabled && (
          <Button variant="secondary" onClick={() => setOpen('codes')}>
            {t('New recovery codes')}
          </Button>
        )}
        {s.enabled && !s.requiredBy.length && (
          <Button variant="danger" onClick={() => setOpen('off')}>
            {t('Turn off')}
          </Button>
        )}
      </div>
      {s.enabled && s.requiredBy.length > 0 && <p className="text-xs text-slate-500">{t('{business} requires it for owners and admins, so it cannot be turned off.', { business: s.requiredBy.join(', ') })}</p>}
      {open === 'setup' && (
        <Modal title={t('Set up authenticator app')} onClose={() => (setOpen(null), changed())}>
          <Setup onDone={() => (setOpen(null), changed())} />
        </Modal>
      )}
      {open === 'codes' && (
        <Modal title={t('New recovery codes')} onClose={() => (setOpen(null), changed())}>
          <NewCodes onDone={() => (setOpen(null), changed())} />
        </Modal>
      )}
      {open === 'off' && (
        <Modal title={t('Turn off the authenticator app')} onClose={() => setOpen(null)}>
          <Password note={t('You will get a code by email again when you log in.')} submit={t('Turn off')} danger call={(password) => api.post<State>('/auth/me/two-factor/disable', { password })} onDone={() => (setOpen(null), changed())} />
        </Modal>
      )}
    </div>
  );
}

function Password<T>({ note, submit, danger, call, onDone }: { note: ReactNode; submit: string; danger?: boolean; call: (password: string) => Promise<T>; onDone: (r: T) => void }) {
  const [password, setPassword] = useState('');
  const save = useMutation({ mutationFn: () => call(password), onSuccess: onDone });
  const field = fieldError(save.error, 'password');
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())}>
      <p className="text-sm text-slate-600">{note}</p>
      <Field label={t('Your password')} htmlFor="tf-password" error={field} hint={t('Signed up with Google? Use “Forgot password” on the login page to set one.')}>
        <Input id="tf-password" type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      {save.error != null && !field && <Alert>{errorMessage(save.error)}</Alert>}
      <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={save.isPending} disabled={!password}>
        {submit}
      </Button>
    </form>
  );
}

function NewCodes({ onDone }: { onDone: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  return <Password note={t('The old recovery codes stop working.')} submit={t('Make new codes')} call={(password) => api.post<{ recoveryCodes: string[] }>('/auth/me/two-factor/recovery-codes', { password })} onDone={(r) => setCodes(r.recoveryCodes)} />;
}

/** Password, then the picture to scan, then the recovery codes. */
function Setup({ onDone }: { onDone: () => void }) {
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  if (secret) return <Scan {...secret} onDone={setCodes} />;
  return <Password note={t('Install an authenticator app on your phone first, for example Google Authenticator or Microsoft Authenticator.')} submit={t('Continue')} call={(password) => api.post<{ secret: string; uri: string }>('/auth/me/two-factor/setup', { password })} onDone={setSecret} />;
}

function Scan({ secret, uri, onDone }: { secret: string; uri: string; onDone: (codes: string[]) => void }) {
  const [picture, setPicture] = useState<string | null>(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    // Drawn here in the browser: the secret is not sent to any other service.
    void import('qrcode').then((m) => m.default.toDataURL(uri, { width: 440, margin: 2 })).then(setPicture, () => undefined);
  }, [uri]);
  const save = useMutation({ mutationFn: (value: string) => api.post<{ recoveryCodes: string[] }>('/auth/me/two-factor/confirm', { code: value }), onSuccess: (r) => onDone(r.recoveryCodes), onError: () => setCode('') });
  return (
    <form className="space-y-5" onSubmit={(e) => (e.preventDefault(), save.mutate(code))}>
      <p className="text-sm text-slate-600">{t('1. In the app, tap the plus sign and scan this picture.')}</p>
      <div className="mx-auto size-52 rounded-xl border border-slate-200 bg-white p-1">{picture && <img src={picture} alt={t('QR code for the authenticator app')} className="size-full" />}</div>
      <p className="text-center text-xs text-slate-500">
        {t('On this phone already? Enter this key in the app instead:')}
        <span className="mt-1 block font-mono text-sm break-all text-ink select-all">{secret.replace(/(.{4})/g, '$1 ').trim()}</span>
      </p>
      <p className="text-sm text-slate-600">{t('2. Enter the 6-digit code the app shows.')}</p>
      <OtpInput value={code} onChange={setCode} onComplete={(v) => save.mutate(v)} disabled={save.isPending} invalid={save.error != null} />
      {save.error != null && <Alert>{fieldError(save.error, 'code') ?? errorMessage(save.error)}</Alert>}
      <Button type="submit" className="w-full" loading={save.isPending} disabled={code.length !== 6}>
        {t('Turn on')}
      </Button>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const toast = useToast();
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${brandName()} recovery codes. Each works once.\n\n${text}\n`], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), { href: url, download: 'recovery-codes.txt' }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">{t('Save these recovery codes somewhere safe, not only on your phone. If you lose the phone, each of them lets you in once. They are not shown again.')}</p>
      <ul className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-4 text-center font-mono text-sm text-ink select-all">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success(t('Copied')), toast.error)}>
          <Copy className="size-4" /> {t('Copy')}
        </Button>
        <Button type="button" variant="secondary" onClick={download}>
          <Download className="size-4" /> {t('Download')}
        </Button>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> {t('I have saved these codes')}
      </label>
      <Button type="button" disabled={!saved} onClick={onDone}>
        {t('Done')}
      </Button>
    </div>
  );
}

interface Rule {
  required: boolean;
  graceDays: number;
  people: { id: string; name: string; role: Role; on: boolean }[];
}
/** Owners: an authenticator app for every owner and admin of this business. */
export function TwoFactorRule({ workspaceId, owner }: { workspaceId: string; owner: boolean }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const key = ['workspace-security', workspaceId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Rule>(`/workspaces/${workspaceId}/security`) });
  const save = useMutation({ mutationFn: (required: boolean) => api.put<Rule>(`/workspaces/${workspaceId}/security`, { required }), onSuccess: (r) => (client.setQueryData(key, r), void client.invalidateQueries({ queryKey: KEY }), toast.success(t('Saved'))), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what="this setting" onRetry={() => void q.refetch()} />;
  const r = q.data;
  const change = (on: boolean) => {
    const missing = r.people.filter((p) => !p.on).length;
    if (on && missing) return confirmThen(t('Require it for everyone? People without the app have {n} days to set it up. After that they set it up before they can go on working.', { n: r.graceDays }), () => save.mutate(on), 'Require');
    save.mutate(on);
  };
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start gap-3">
        <Toggle checked={r.required} disabled={!owner || save.isPending || (!r.required && !user?.twoFactor)} onChange={change} label={t('Require for owners and admins')} />
        <div>
          <p className="font-medium text-ink">{t('Require for owners and admins')}</p>
          <p className="text-slate-500">{owner ? (user?.twoFactor || r.required ? t('New people get {n} days to set it up. Other roles are not asked.', { n: r.graceDays }) : t('Turn on the authenticator app for yourself first.')) : t('Only an owner can change this.')}</p>
        </div>
      </div>
      <ul className="divide-y divide-slate-100">
        {r.people.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 truncate text-slate-800">
              {p.name} <span className="text-slate-500">{t(ROLE_INFO[p.role].label)}</span>
            </span>
            <Badge tone={p.on ? 'green' : 'gray'}>{p.on ? t('On') : t('Not set up')}</Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Instead of the workspace, once the days to set it up are over. */
export function TwoFactorSetupScreen({ onDone }: { onDone: () => void }) {
  const { user, reload, logout } = useAuth();
  const done = () => void reload().then(onDone, onDone);
  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-6 px-4 py-10">
      <div>
        <ShieldCheck className="mb-3 size-8 text-ink" strokeWidth={1.5} />
        <h1 className="text-xl font-semibold text-ink">{t('Set up authenticator app')}</h1>
        <p className="mt-1 text-sm text-slate-600">{t('This business asks its owners and admins to log in with an authenticator app. It takes a minute, and then you can go on.')}</p>
      </div>
      {user?.twoFactor ? <Button onClick={onDone}>{t('Continue')}</Button> : <Setup onDone={done} />}
      <button type="button" className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-ink" onClick={() => void logout()}>
        <LogOut className="size-4" /> {t('Log out')}
      </button>
    </div>
  );
}
