import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { ActiveDevices } from '../../components/devices';
import { TwoFactorRule, TwoFactorSettings } from '../../components/TwoFactor';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { Section } from './shared';

export function ProfileTab() {
  const { user, reload } = useAuth();
  const { workspace, membership, can } = useWorkspace();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? '');
  const [pw, setPw] = useState({ current: '', password: '' });
  const profile = useMutation({ mutationFn: () => api.patch('/auth/me', { name }), onSuccess: async () => (await reload(), toast.success('Profile saved.')) });
  const password = useMutation({
    mutationFn: () => api.post<{ loggedOut: number }>('/auth/me/password', pw),
    onSuccess: (r) => (setPw({ current: '', password: '' }), toast.success(r.loggedOut ? 'Password changed. Your other devices were logged out.' : 'Password changed.')),
  });
  const pwFields = fieldError(password.error, 'current') || fieldError(password.error, 'password');
  return (
    <div className="space-y-6">
      <Section title="Profile">
        <form className="max-w-md space-y-4" onSubmit={(e) => (e.preventDefault(), profile.mutate())}>
          <Field label="Your name" htmlFor="me-name" hint="Teammates see this on chats and notes." error={fieldError(profile.error, 'name')}><Input id="me-name" autoComplete="name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Email" htmlFor="me-email" hint="Used to log in. Contact support to change it."><Input id="me-email" value={user?.email ?? ''} disabled /></Field>
          {profile.error && !fieldError(profile.error, 'name') && <Alert>{errorMessage(profile.error)}</Alert>}
          <Button type="submit" loading={profile.isPending} disabled={!name.trim() || name === user?.name}>Save profile</Button>
        </form>
      </Section>
      <Section title="Password" description="Changing it logs out your other devices. Signed up with Google? Use “Forgot password” on the login page to set one.">
        <form className="max-w-md space-y-4" onSubmit={(e) => (e.preventDefault(), password.mutate())}>
          <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
          <Field label="Current password" htmlFor="pw-now" error={fieldError(password.error, 'current')}><Input id="pw-now" type="password" autoComplete="current-password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="New password" htmlFor="pw-new" hint="At least 8 characters, with a letter and a number." error={fieldError(password.error, 'password')}><Input id="pw-new" type="password" autoComplete="new-password" required value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} /></Field>
          {password.error && !pwFields && <Alert>{errorMessage(password.error)}</Alert>}
          <Button type="submit" loading={password.isPending}>Change password</Button>
        </form>
      </Section>
      <Section title="Two-step login">
        <div className="flex items-start gap-3 text-sm"><Badge tone="green">On</Badge><p className="text-slate-600">{user?.twoFactor ? 'After your password you enter the code from your authenticator app.' : `After your password we email a 6-digit code to ${user?.email}. This is always on, for everyone.`}</p></div>
        <div className="mt-5 border-t border-slate-100 pt-5"><TwoFactorSettings /></div>
      </Section>
      {can('workspace:update') && (
        <Section title={t('Login rule for this business')}><TwoFactorRule workspaceId={workspace.id} owner={membership.role === 'owner'} /></Section>
      )}
      <div id="security" className="max-w-3xl [&>*]:max-w-none"><ActiveDevices /></div>
    </div>
  );
}
