import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bell, CalendarCheck, CheckCircle2, LogOut, MessageCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ConfirmDialog, Skeleton, useToast } from '../../components/feedback';
import { Alert, Button, LoadError, Select, cn, errorMessage } from '../../components/ui';
import { api, type MessageTemplate } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';

interface CalendarConnection {
  email: string | null;
  calendarId: string;
  calendarName: string;
  reminderMinutes: number[];
  blockBusy: boolean;
  inviteCustomers: boolean;
  lastPulledAt: string | null;
  whatsappReminder: { enabled: boolean; minutesBefore: number; templateId: string | null };
  lastError: string | null;
  lastSyncedAt: string | null;
  connectedAt: string;
}

const REMINDER_CHOICES = [5, 10, 15, 30, 60, 120, 1440];
const minutesText = (m: number) => (m < 60 ? `${m} min` : m < 1440 ? `${m / 60} h` : `${m / 1440} day`);

const RESULT: Record<string, { tone: 'success' | 'error'; text: string }> = {
  connected: { tone: 'success', text: 'Google Calendar is connected. New appointments will appear in your calendar.' },
  denied: { tone: 'error', text: 'Google access was not granted, so nothing was connected. Only owners and admins can connect.' },
  failed: { tone: 'error', text: 'Google could not finish connecting. Try again in a minute.' },
};

/** Integrations › Google Calendar: connect, choose the calendar, reminders and the optional WhatsApp reminder. */
export function GoogleCalendarPage() {
  const { workspace, can } = useWorkspace();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const canManage = can('workspace:update');
  const [disconnecting, setDisconnecting] = useState(false);

  // Show the OAuth result once, then drop it from the address bar.
  const result = params.get('google');
  useEffect(() => {
    if (!result) return;
    const r = RESULT[result];
    if (r) (r.tone === 'success' ? toast.success : toast.error)(r.text);
    setParams({}, { replace: true });
  }, [result, setParams, toast]);

  const base = `/workspaces/${workspace.id}/integrations/google-calendar`;
  const state = useQuery({ queryKey: ['google-calendar', workspace.id], queryFn: () => api.get<{ configured: boolean; connection: CalendarConnection | null }>(base) });
  const conn = state.data?.connection ?? null;
  const calendars = useQuery({
    queryKey: ['google-calendar', workspace.id, 'calendars'],
    queryFn: () => api.get<{ calendars: { id: string; name: string; primary: boolean }[] }>(`${base}/calendars`),
    enabled: !!conn,
    retry: false,
  });
  const templates = useQuery({
    queryKey: ['templates', workspace.id, 'APPROVED'],
    queryFn: () => api.get<{ templates: MessageTemplate[] }>(`/workspaces/${workspace.id}/templates?status=APPROVED`),
    enabled: !!conn?.whatsappReminder.enabled,
  });

  const connect = useMutation({
    mutationFn: () => api.get<{ url: string }>(`${base}/auth-url`),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (e) => toast.error(e),
  });
  const update = useMutation({
    mutationFn: (patch: Partial<CalendarConnection>) => api.patch<{ connection: CalendarConnection }>(base, patch),
    onSuccess: ({ connection }) => (queryClient.setQueryData(['google-calendar', workspace.id], { configured: true, connection }), toast.success('Saved')),
    onError: (e) => toast.error(e),
  });
  const sync = useMutation({
    mutationFn: () => api.post<{ synced: number; failed: number }>(`${base}/sync`),
    onSuccess: (r) => {
      void state.refetch();
      if (r.failed) toast.error(`${r.failed} appointment(s) could not be synced. ${conn?.lastError ?? ''}`.trim());
      else toast.success(r.synced ? `${r.synced} upcoming appointment(s) are in your calendar` : 'No upcoming appointments to sync');
    },
    onError: (e) => toast.error(e),
  });
  const disconnect = useMutation({
    mutationFn: () => api.delete(base),
    onSuccess: () => {
      setDisconnecting(false);
      void queryClient.invalidateQueries({ queryKey: ['google-calendar', workspace.id] });
      toast.success('Google Calendar disconnected');
    },
    onError: (e) => toast.error(e),
  });

  const toggleReminder = (m: number) => {
    if (!conn) return;
    const next = conn.reminderMinutes.includes(m) ? conn.reminderMinutes.filter((x) => x !== m) : [...conn.reminderMinutes, m].sort((a, b) => b - a);
    update.mutate({ reminderMinutes: next });
  };
  const setWa = (patch: Partial<CalendarConnection['whatsappReminder']>) => conn && update.mutate({ whatsappReminder: { ...conn.whatsappReminder, ...patch } });

  return (
    <div className="mx-auto max-w-3xl">
      <Link to={`/w/${workspace.id}/integrations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-ink">
        <ArrowLeft className="size-4" /> Integrations
      </Link>
      <div className="mb-6 flex items-center gap-4">
        <img src="/integrations/googlecalendar.svg" alt="" className="size-12" />
        <div>
          <h1 className="text-2xl font-medium text-ink">Google Calendar</h1>
          <p className="text-sm text-slate-500">Every appointment booked in the inbox, a flow or the Appointments page becomes an event in your calendar. If you move or delete the event in Google, the appointment changes here too.</p>
        </div>
      </div>

      {state.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : state.error ? (
        <LoadError error={state.error} what="Google Calendar" onRetry={() => void state.refetch()} />
      ) : !conn ? (
        <section className="rounded-2xl border border-slate-200 bg-surface shadow-card p-6">
          <ul className="mb-5 space-y-2 text-sm text-slate-600">
            {['Events are created as soon as a meeting is booked, and moved or removed when it changes.', 'Google reminds you 30 and 10 minutes before each meeting.', 'Optionally, the customer gets a WhatsApp reminder too.'].map((t) => (
              <li key={t} className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand-600" /> {t}
              </li>
            ))}
          </ul>
          {!state.data.configured ? (
            <Alert tone="info">Google sign-in isn&apos;t set up on this server yet. Ask your administrator to add the Google OAuth keys (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).</Alert>
          ) : !canManage ? (
            <Alert tone="info">Only workspace owners and admins can connect Google Calendar.</Alert>
          ) : (
            <Button onClick={() => connect.mutate()} loading={connect.isPending}>
              <CalendarCheck className="size-4" /> Connect Google Calendar
            </Button>
          )}
        </section>
      ) : (
        <div className="space-y-4">
          <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-surface shadow-card p-5">
            <span className="flex size-10 items-center justify-center rounded-full bg-brand-50 text-brand-700">
              <CheckCircle2 className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink">Connected{conn.email ? ` as ${conn.email}` : ''}</p>
              <p className="text-xs text-slate-500">{conn.lastSyncedAt ? `Last synced ${new Date(conn.lastSyncedAt).toLocaleString()}` : 'Nothing synced yet'}</p>
            </div>
            {canManage && (
              <>
                <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending}>
                  <RefreshCw className="size-4" /> Sync upcoming
                </Button>
                <Button variant="secondary" onClick={() => setDisconnecting(true)} className="text-red-600">
                  <LogOut className="size-4" /> Disconnect
                </Button>
              </>
            )}
            {conn.lastError && (
              <div className="flex w-full items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {conn.lastError}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-surface shadow-card p-5">
            <h2 className="font-medium text-ink">Calendar</h2>
            <p className="mb-3 text-sm text-slate-500">New events go to this calendar. Changes you make there are read every few minutes{conn.lastPulledAt ? ` (last at ${new Date(conn.lastPulledAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})` : ''}.</p>
            {calendars.error ? (
              <Alert>{errorMessage(calendars.error)}</Alert>
            ) : (
              <Select
                aria-label="Calendar"
                disabled={!canManage || calendars.isPending || update.isPending}
                value={conn.calendarId}
                onChange={(e) => {
                  const c = calendars.data?.calendars.find((x) => x.id === e.target.value || (e.target.value === 'primary' && x.primary));
                  if (c) update.mutate({ calendarId: c.id, calendarName: c.name });
                }}
              >
                {calendars.isPending && <option value={conn.calendarId}>Loading calendars…</option>}
                {calendars.data?.calendars.map((c) => (
                  <option key={c.id} value={c.primary && conn.calendarId === 'primary' ? 'primary' : c.id}>
                    {c.name}
                    {c.primary ? ' (primary)' : ''}
                  </option>
                ))}
              </Select>
            )}
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 accent-brand-600" disabled={!canManage || update.isPending} checked={conn.blockBusy} onChange={(e) => update.mutate({ blockBusy: e.target.checked })} />
              <span>
                <span className="font-medium text-ink">Do not offer times when this calendar is busy</span>
                <span className="block text-slate-500">Events shown as &ldquo;Free&rdquo; in Google are ignored. A busy event closes that time for all staff.</span>
              </span>
            </label>
            <label className="mt-3 flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 accent-brand-600" disabled={!canManage || update.isPending} checked={conn.inviteCustomers} onChange={(e) => update.mutate({ inviteCustomers: e.target.checked })} />
              <span>
                <span className="font-medium text-ink">Email customers a Google invitation</span>
                <span className="block text-slate-500">Only customers whose email is saved. Google sends the emails.</span>
              </span>
            </label>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-surface shadow-card p-5">
            <h2 className="flex items-center gap-2 font-medium text-ink">
              <Bell className="size-4 text-slate-500" /> Reminders in Google Calendar
            </h2>
            <p className="mb-3 text-sm text-slate-500">Google notifies you this long before each meeting.</p>
            <div className="flex flex-wrap gap-2">
              {REMINDER_CHOICES.map((m) => {
                const on = conn.reminderMinutes.includes(m);
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={!canManage || update.isPending}
                    onClick={() => toggleReminder(m)}
                    className={cn('rounded-full border px-3 py-1 text-sm font-medium', on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}
                    aria-pressed={on}
                  >
                    {minutesText(m)} before
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-surface shadow-card p-5">
            <label className="flex items-start gap-3">
              <input type="checkbox" className="mt-1 accent-brand-600" disabled={!canManage || update.isPending} checked={conn.whatsappReminder.enabled} onChange={(e) => setWa({ enabled: e.target.checked })} />
              <span>
                <span className="flex items-center gap-2 font-medium text-ink">
                  <MessageCircle className="size-4 text-slate-500" /> WhatsApp reminder to the customer
                </span>
                <span className="block text-sm text-slate-500">Sent once before the meeting. Inside the 24-hour window it&apos;s a normal message; otherwise the approved template below is used.</span>
              </span>
            </label>
            {conn.whatsappReminder.enabled && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="mb-1 block font-medium text-slate-600">Send it</span>
                  <Select value={conn.whatsappReminder.minutesBefore} disabled={!canManage} onChange={(e) => setWa({ minutesBefore: Number(e.target.value) })}>
                    {[10, 30, 60, 120, 1440].map((m) => (
                      <option key={m} value={m}>
                        {minutesText(m)} before
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block font-medium text-slate-600">Template (outside 24 hours)</span>
                  <Select value={conn.whatsappReminder.templateId ?? ''} disabled={!canManage} onChange={(e) => setWa({ templateId: e.target.value || null })}>
                    <option value="">None: skip customers outside the window</option>
                    {templates.data?.templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                  <span className="mt-1 block text-xs text-slate-500">Variables are filled as {'{{1}}'} name, {'{{2}}'} service, {'{{3}}'} date and time.</span>
                </label>
              </div>
            )}
          </section>
        </div>
      )}

      {disconnecting && (
        <ConfirmDialog title="Disconnect Google Calendar?" confirmLabel="Disconnect" loading={disconnect.isPending} onConfirm={() => disconnect.mutate()} onClose={() => setDisconnecting(false)}>
          New appointments stop syncing. Events already in your calendar stay there.
        </ConfirmDialog>
      )}
    </div>
  );
}
