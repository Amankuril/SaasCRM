import { TwoFactorSettings } from '../../components/TwoFactor';
import { PageHeader } from '../../components/ui';
import { Section } from '../settings/shared';

/** The platform admin's own login: the same account settings businesses have under Profile & security. */
export function AdminSecurityPage() {
  return (
    <>
      <PageHeader title="My login security" description="Your account can open every business, so protect it with more than a password." />
      <Section title="Two-step login">
        <TwoFactorSettings />
      </Section>
    </>
  );
}
