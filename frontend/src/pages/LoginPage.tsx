import { ArrowLeft, ArrowRight, Loader2, LogIn, Mail, MonitorSmartphone, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { AuthInput, GoogleSignInButton, OtpInput, PasswordInput } from '../components/auth';
import { Alert, Button, errorMessage } from '../components/ui';
import { ApiError, type LoginChallenge } from '../lib/api';
import { AuthLayout } from '../layouts/AuthLayout';
import { brandName } from '../lib/branding';

export function LoginPage() {
  const [params] = useSearchParams();
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [email, setEmail] = useState(params.get('email') ?? '');
  return challenge ? (
    <CodeStep challenge={challenge} onRestart={() => setChallenge(null)} onResent={(c) => setChallenge(c)} />
  ) : (
    <PasswordStep email={email} setEmail={setEmail} onChallenge={setChallenge} />
  );
}

function PasswordStep({ email, setEmail, onChallenge }: { email: string; setEmail: (v: string) => void; onChallenge: (c: LoginChallenge) => void }) {
  const { login, verifyLogin, endedReason, clearEndedReason } = useAuth();
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  // Bypass emails (no code): the pre-verified challenge, kept for "log in here".
  const [direct, setDirect] = useState<{ token: string; elsewhere: { device: string; lastSeenAt: string } } | null>(null);
  const googleError = GOOGLE_ERRORS[params.get('google') ?? ''];

  // Back from "Continue with Google": the server left a ready login in the URL fragment.
  useEffect(() => {
    const token = /[#&]google=([\w-]+)/.exec(window.location.hash)?.[1];
    if (!token) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setSubmitting(true);
    void finish(token);
  }, []);

  async function finish(challengeToken: string, force = false) {
    try {
      // GuestOnly redirects to ?next once the user is authenticated.
      await verifyLogin(challengeToken, undefined, force);
      clearEndedReason();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SESSION_ACTIVE') setDirect({ token: challengeToken, elsewhere: err.details as unknown as { device: string; lastSeenAt: string } });
      else {
        setDirect(null);
        setError(err);
      }
      setSubmitting(false);
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Autofilled fields may not have reached state yet: read what the form actually holds.
    const form = new FormData(e.currentTarget);
    const em = (email || String(form.get('email') ?? '')).trim();
    const pw = password || String(form.get('password') ?? '');
    if (!em || !pw) return setError(new Error('Enter your email and password.'));
    setSubmitting(true);
    setError(null);
    try {
      const start = await login(em, pw);
      if (!start.otpRequired) return void (await finish(start.challengeToken));
      onChallenge(start);
      clearEndedReason();
    } catch (err) {
      setError(err);
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Log in to manage your WhatsApp conversations."
      footer={
        <>
          New to {brandName()}?{' '}
          <Link to={`/signup?${params.toString()}`} className="font-semibold text-brand-700 hover:underline">
            Create a free account
          </Link>
        </>
      }
    >
      <GoogleSignInButton next={params.get('next')} />
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        {endedReason === 'replaced' && (
          <Alert tone="info">
            <span className="flex gap-2">
              <MonitorSmartphone className="mt-0.5 size-4 shrink-0" />
              Your account was logged in on another browser or tab, so you were signed out here.
            </span>
          </Alert>
        )}
        {params.get('reset') === '1' && error == null && <Alert tone="success">Your password was changed. Log in with the new one.</Alert>}
        {googleError && error == null && <Alert>{googleError}</Alert>}
        {endedReason === 'expired' && <Alert tone="info">Your session expired. Please log in again.</Alert>}
        {error != null && <Alert>{errorMessage(error)}</Alert>}
        <div className="space-y-1.5">
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">
            Work email
          </label>
          <AuthInput id="email" name="email" type="email" autoComplete="email" autoFocus={!email} placeholder="you@company.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <Link to={`/forgot-password?email=${encodeURIComponent(email.trim())}`} className="text-sm font-medium text-brand-700 hover:underline">
              Forgot password?
            </Link>
          </div>
          <PasswordInput id="password" name="password" autoComplete="current-password" autoFocus={!!email} placeholder="Your password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {/* Not disabled on empty fields: browser autofill fills them without telling React, and `required` already checks. */}
        <Button type="submit" className="w-full rounded-xl py-3 text-base" loading={submitting}>
          Continue <ArrowRight className="size-4" />
        </Button>
        <p className="flex items-center justify-center gap-1.5 text-xs text-slate-500">
          <ShieldCheck className="size-3.5 text-brand-600" /> We'll email you a 6-digit code to confirm it's you.
        </p>
      </form>

      {direct && (
        <ActiveSessionDialog
          info={direct.elsewhere}
          busy={submitting}
          onCancel={() => setDirect(null)}
          onConfirm={() => {
            setSubmitting(true);
            void finish(direct.token, true);
          }}
        />
      )}
    </AuthLayout>
  );
}

const GOOGLE_ERRORS: Record<string, string> = {
  denied: 'Google sign-in was cancelled.',
  expired: 'The Google sign-in took too long. Please try again.',
  failed: 'Google sign-in did not work. Please try again or use your email.',
  unverified: 'That Google account has no verified email. Please use your email and password.',
  signups_off: 'No account uses that Google email, and new sign-ups are paused right now.',
  disabled: 'Your account has been disabled.',
  maintenance: 'The app is under maintenance. Please try again later.',
  unavailable: 'Google sign-in is not set up yet. Please use your email and password.',
};

function useCountdown(seconds: number, key: unknown) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    setLeft(seconds);
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [seconds, key]);
  return left;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** The emailed 6-digit code, for login and for sign-up. */
export function CodeStep({ challenge, onRestart, onResent, mode = 'login' }: { challenge: LoginChallenge; onRestart: () => void; onResent: (c: LoginChallenge) => void; mode?: 'login' | 'signup' }) {
  const { verifyLogin, resendCode, verifySignup, resendSignupCode } = useAuth();
  const signup = mode === 'signup';
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [elsewhere, setElsewhere] = useState<{ device: string; lastSeenAt: string } | null>(null);
  const expiresIn = useCountdown(challenge.expiresInSeconds, challenge);
  const resendIn = useCountdown(challenge.resendInSeconds, challenge);
  const expired = error instanceof ApiError && error.code === 'CHALLENGE_EXPIRED';

  async function submit(value = code, force = false) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // GuestOnly redirects to ?next once the user is authenticated.
      if (signup) await verifySignup(challenge.challengeToken, value);
      else await verifyLogin(challenge.challengeToken, force ? undefined : value, force);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SESSION_ACTIVE') setElsewhere(err.details as unknown as { device: string; lastSeenAt: string });
      else {
        setError(err);
        if (err instanceof ApiError && err.code === 'INVALID_CODE') setCode('');
      }
      setBusy(false);
    }
  }

  async function resend() {
    setResending(true);
    setError(null);
    try {
      const r = await (signup ? resendSignupCode : resendCode)(challenge.challengeToken);
      onResent({ ...challenge, ...r });
      setCode('');
      setResent(true);
    } catch (err) {
      setError(err);
    }
    setResending(false);
  }

  return (
    <AuthLayout
      title={signup ? 'Verify your email' : 'Check your email'}
      subtitle={
        <>
          We sent a 6-digit code to <b className="text-slate-700">{challenge.email}</b>.{signup && ' Enter it to create your account.'}
        </>
      }
      footer={
        <button type="button" onClick={onRestart} className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-ink">
          <ArrowLeft className="size-4" /> {signup ? 'Change email' : 'Use a different account'}
        </button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-6"
      >
        <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-brand-100">
          <Mail className="size-7" />
        </div>
        {resent && !error && <Alert tone="success">A new code is on its way.</Alert>}
        {error != null && <Alert>{errorMessage(error)}</Alert>}
        <OtpInput value={code} onChange={setCode} onComplete={(v) => void submit(v)} disabled={busy || expired} invalid={error instanceof ApiError && error.code === 'INVALID_CODE'} />
        {expired ? (
          <Button type="button" className="w-full rounded-xl py-3" onClick={onRestart}>
            {signup ? 'Start again' : 'Log in again'}
          </Button>
        ) : (
          <Button type="submit" className="w-full rounded-xl py-3 text-base" loading={busy} disabled={code.length !== 6}>
            {signup ? 'Verify & create account' : 'Verify & log in'}
          </Button>
        )}
        <div className="flex items-center justify-between text-sm">
          <span className="text-slate-500">{expiresIn > 0 ? <>Code expires in {mmss(expiresIn)}</> : 'Code expired'}</span>
          <button type="button" onClick={() => void resend()} disabled={resendIn > 0 || resending || expired} className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline">
            {resending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
          </button>
        </div>
        <p className="text-center text-xs text-slate-400">Can't find it? Check your spam or promotions folder.</p>
      </form>

      {elsewhere && <ActiveSessionDialog info={elsewhere} busy={busy} onCancel={() => setElsewhere(null)} onConfirm={() => void submit(code, true)} />}
    </AuthLayout>
  );
}

function ago(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? 'just now' : `${Math.round(s / 60)} min ago`;
}

/** "Already logged in elsewhere": the other session closes if the user continues here. */
function ActiveSessionDialog({ info, busy, onCancel, onConfirm }: { info: { device: string; lastSeenAt: string }; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 " role="dialog" aria-modal="true" aria-labelledby="session-title">
      <div className="w-full max-w-sm rounded-2xl bg-surface p-6 text-center shadow-xl">
        <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 ring-1 ring-amber-100">
          <MonitorSmartphone className="size-7" />
        </span>
        <h2 id="session-title" className="mt-4 text-lg font-semibold text-ink">
          Already logged in elsewhere
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          This account is open in another session (<b>{info.device}</b>, active {ago(info.lastSeenAt)}). Only one session can be open at a time.
        </p>
        <p className="mt-2 text-sm text-slate-600">Close that session and log in here?</p>
        <div className="mt-6 grid gap-2">
          <Button className="w-full rounded-xl py-2.5" loading={busy} onClick={onConfirm}>
            <LogIn className="size-4" /> Close it &amp; log in here
          </Button>
          <Button variant="ghost" className="w-full rounded-xl" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
