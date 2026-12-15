import { ArrowLeft, ArrowRight, Check, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthInput, OtpInput, PasswordInput, PasswordStrength } from '../components/auth';
import { Alert, Button, cn, errorMessage, fieldError } from '../components/ui';
import { api, ApiError, type LoginChallenge } from '../lib/api';
import { AuthLayout } from '../layouts/AuthLayout';

const RULES = [
  { label: 'At least 8 characters', test: (p: string) => p.length >= 8 },
  { label: 'A letter and a number', test: (p: string) => /[A-Za-z]/.test(p) && /\d/.test(p) },
];

/** Forgot password: email -> emailed code + new password -> back to login. */
export function ForgotPasswordPage() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  return challenge ? (
    <ResetStep email={email} challenge={challenge} onRestart={() => setChallenge(null)} onResent={setChallenge} />
  ) : (
    <EmailStep email={email} setEmail={setEmail} onSent={setChallenge} />
  );
}

function EmailStep({ email, setEmail, onSent }: { email: string; setEmail: (v: string) => void; onSent: (c: LoginChallenge) => void }) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSent(await api.post<LoginChallenge>('/auth/password/forgot', { email: email.trim() }));
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Forgot your password?"
      subtitle="Enter your account email and we'll send you a code to set a new one."
      footer={
        <Link to={`/login?email=${encodeURIComponent(email.trim())}`} className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-ink">
          <ArrowLeft className="size-4" /> Back to log in
        </Link>
      }
    >
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        {error != null && <Alert>{errorMessage(error)}</Alert>}
        <div className="space-y-1.5">
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">
            Work email
          </label>
          <AuthInput id="email" type="email" autoComplete="email" autoFocus placeholder="you@company.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Button type="submit" className="w-full rounded-xl py-3 text-base" loading={busy} disabled={!email.trim()}>
          Send code <ArrowRight className="size-4" />
        </Button>
      </form>
    </AuthLayout>
  );
}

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

function ResetStep({ email, challenge, onRestart, onResent }: { email: string; challenge: LoginChallenge; onRestart: () => void; onResent: (c: LoginChallenge) => void }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const expiresIn = useCountdown(challenge.expiresInSeconds, challenge);
  const resendIn = useCountdown(challenge.resendInSeconds, challenge);
  const expired = error instanceof ApiError && error.code === 'CHALLENGE_EXPIRED';
  const rulesOk = RULES.every((r) => r.test(password));
  const mismatch = confirm.length > 0 && confirm !== password;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password/reset', { challengeToken: challenge.challengeToken, code, password });
      navigate(`/login?email=${encodeURIComponent(email.trim())}&reset=1`, { replace: true });
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && err.code === 'INVALID_CODE') setCode('');
      setBusy(false);
    }
  }

  async function resend() {
    setResending(true);
    setError(null);
    try {
      const r = await api.post<Pick<LoginChallenge, 'expiresInSeconds' | 'resendInSeconds'>>('/auth/password/resend', { challengeToken: challenge.challengeToken });
      onResent({ ...challenge, ...r });
      setCode('');
      setResent(true);
    } catch (err) {
      setError(err);
    }
    setResending(false);
  }

  const isFieldError = error instanceof ApiError && error.code === 'VALIDATION_ERROR';

  return (
    <AuthLayout
      title="Set a new password"
      subtitle={
        <>
          If <b className="text-slate-700">{challenge.email}</b> has an account, we sent it a 6-digit code.
        </>
      }
      footer={
        <button type="button" onClick={onRestart} className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-ink">
          <ArrowLeft className="size-4" /> Use a different email
        </button>
      }
    >
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-brand-100">
          <KeyRound className="size-7" />
        </div>
        {resent && !error && <Alert tone="success">A new code is on its way.</Alert>}
        {error != null && !isFieldError && <Alert>{errorMessage(error)}</Alert>}
        <div className="space-y-2">
          <span className="block text-sm font-medium text-slate-700">Code from the email</span>
          <OtpInput value={code} onChange={setCode} disabled={busy || expired} invalid={error instanceof ApiError && error.code === 'INVALID_CODE'} />
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-500">{expiresIn > 0 ? <>Code expires in {mmss(expiresIn)}</> : 'Code expired'}</span>
            <button type="button" onClick={() => void resend()} disabled={resendIn > 0 || resending || expired} className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline">
              {resending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
            </button>
          </div>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="password" className="block text-sm font-medium text-slate-700">
            New password
          </label>
          <PasswordInput id="password" autoComplete="new-password" placeholder="Create a new password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <PasswordStrength password={password} />
          <ul className="grid gap-1 pt-1 sm:grid-cols-2">
            {RULES.map((r) => (
              <li key={r.label} className={cn('flex items-center gap-1.5 text-xs', r.test(password) ? 'text-brand-700' : 'text-slate-500')}>
                <span className={cn('flex size-4 items-center justify-center rounded-full', r.test(password) ? 'bg-brand-100' : 'bg-slate-100')}>
                  <Check className="size-3" />
                </span>
                {r.label}
              </li>
            ))}
          </ul>
          {fieldError(error, 'password') && <p className="text-xs text-red-600">{fieldError(error, 'password')}</p>}
        </div>
        <div className="space-y-1.5">
          <label htmlFor="confirm" className="block text-sm font-medium text-slate-700">
            Confirm new password
          </label>
          <PasswordInput id="confirm" autoComplete="new-password" placeholder="Type it again" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          {mismatch && <p className="text-xs text-red-600">The passwords don't match.</p>}
        </div>
        {expired ? (
          <Button type="button" className="w-full rounded-xl py-3" onClick={onRestart}>
            Send a new code
          </Button>
        ) : (
          <Button type="submit" className="w-full rounded-xl py-3 text-base" loading={busy} disabled={code.length !== 6 || !rulesOk || confirm !== password}>
            Save new password
          </Button>
        )}
        <p className="text-center text-xs text-slate-400">Can't find it? Check your spam or promotions folder. Saving signs you out everywhere.</p>
      </form>
    </AuthLayout>
  );
}
