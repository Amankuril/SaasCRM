import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { formatDay } from '../../components/DateTimePicker';
import { Input, Select } from '../../components/ui';
import { lastDays } from './InsightsPage';

export const SOURCES = [
  { value: 'all', label: 'All online' },
  { value: 'meta', label: 'Meta' },
  { value: 'facebook', label: 'Facebook forms' },
  { value: 'instagram', label: 'Instagram forms' },
  { value: 'whatsapp_ad', label: 'Click to WhatsApp' },
  { value: 'google', label: 'Google' },
  { value: 'google_search', label: 'Search' },
  { value: 'google_youtube', label: 'YouTube' },
  { value: 'google_form', label: 'Other Google forms' },
  { value: 'website', label: 'Website' },
] as const;
export type Source = (typeof SOURCES)[number]['value'];
export const sourceLabel = (s: string) => SOURCES.find((x) => x.value === s)?.label ?? s;

export type Step = 'lead' | 'connected' | 'qualified' | 'booked' | 'won' | 'paid';
export function stepLabel(step: Step, panel: string | undefined): string {
  if (step === 'booked') return panel === 'education' ? 'Demo' : panel === 'clinic' ? 'Appointment' : 'Booked';
  if (step === 'won') return panel === 'education' ? 'Admission' : panel === 'clinic' ? 'Visit' : 'Converted';
  return { lead: 'Leads', connected: 'Connected', qualified: 'Qualified', paid: 'Paid' }[step];
}

export const JUNK = [
  { value: 'wrong_number', label: 'Wrong number' },
  { value: 'fake', label: 'Fake details' },
  { value: 'not_interested', label: 'Never asked for it' },
  { value: 'other_area', label: 'Too far away' },
  { value: 'job_seeker', label: 'Looking for a job' },
  { value: 'spam', label: 'Spam' },
  { value: 'other', label: 'Something else' },
] as const;
export const junkLabel = (r: string | null) => JUNK.find((j) => j.value === r)?.label ?? 'AI spam check';

/** Dates and source live in the address, so a link from a card keeps them. */
export function useHubFilter() {
  const [params, setParams] = useSearchParams();
  const fallback = lastDays(30);
  const from = params.get('from') ?? fallback.from;
  const to = params.get('to') ?? fallback.to;
  const source = (SOURCES.find((s) => s.value === params.get('source'))?.value ?? 'all') as Source;
  const set = (v: Record<string, string | null>) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      for (const [k, x] of Object.entries(v)) {
        if (x === null) next.delete(k);
        else next.set(k, x);
      }
      return next;
    }, { replace: true });
  return { from, to, source, params, set, query: `from=${from}&to=${to}&source=${source}`, range: `${formatDay(from)} to ${formatDay(to)}` };
}

const PRESETS = [7, 14, 30, 90];
export function RangePicker({ from, to, onChange }: { from: string; to: string; onChange: (v: { from: string; to: string }) => void }) {
  const match = PRESETS.find((n) => lastDays(n).from === from && lastDays(n).to === to);
  const [custom, setCustom] = useState(!match);
  return (
    <>
      <Select
        aria-label="Date range"
        className="w-auto"
        value={custom ? 'custom' : String(match ?? 'custom')}
        onChange={(e) => {
          setCustom(e.target.value === 'custom');
          if (e.target.value !== 'custom') onChange(lastDays(Number(e.target.value)));
        }}
      >
        {PRESETS.map((n) => (
          <option key={n} value={n}>
            Last {n} days
          </option>
        ))}
        <option value="custom">Custom range</option>
      </Select>
      {custom && (
        <>
          <Input type="date" aria-label="From" className="w-auto" value={from} max={to} onChange={(e) => e.target.value && onChange({ from: e.target.value, to })} />
          <Input type="date" aria-label="To" className="w-auto" value={to} min={from} max={lastDays(1).to} onChange={(e) => e.target.value && onChange({ from, to: e.target.value })} />
        </>
      )}
    </>
  );
}

const BACK = 'zc-login-return';
/** Facebook and Google always come back to their own setup page; this remembers where the person came from. */
export const rememberReturn = () => sessionStorage.setItem(BACK, window.location.pathname);
export function takeReturn(): string | null {
  const path = sessionStorage.getItem(BACK);
  sessionStorage.removeItem(BACK);
  return path?.startsWith('/w/') && path !== window.location.pathname ? path : null;
}
