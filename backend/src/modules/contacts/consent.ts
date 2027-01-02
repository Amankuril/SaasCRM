/** service: about their own fees, class, booking or question. offer: marketing, wishes, follow-ups of a lead. */
export type Purpose = 'service' | 'offer';

interface WithConsent {
  consent?: { status?: string | null; scope?: string | null } | null;
}

/**
 * May this person not be sent this? STOP ends offers only; STOP ALL ends everything automatic.
 * People who opted out before the two were told apart have no scope: nothing goes to them, as before.
 */
export function refuses(contact: WithConsent, purpose: Purpose): boolean {
  if (contact.consent?.status !== 'opted_out') return false;
  return purpose === 'offer' || contact.consent.scope !== 'offers';
}
