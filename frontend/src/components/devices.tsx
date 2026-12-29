import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor, Smartphone } from 'lucide-react';
import { api, type Device } from '../lib/api';
import { Alert, Badge, Button, Card, Spinner, errorMessage } from './ui';

function lastActive(iso: string) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 3) return 'Active now';
  if (minutes < 60) return `Last active ${minutes} min ago`;
  if (minutes < 24 * 60) return `Last active ${Math.round(minutes / 60)} h ago`;
  return `Last active ${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
}

export function DeviceInfo({ device: d }: { device: Device }) {
  const Icon = /Android|iOS/.test(d.device) ? Smartphone : Monitor;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <Icon className="size-5 shrink-0 text-slate-500" />
      <div className="min-w-0 text-sm">
        <p className="truncate font-medium text-slate-800">{d.device.charAt(0).toUpperCase() + d.device.slice(1)}</p>
        <p className="text-xs text-slate-500">
          {d.current ? 'Active now' : lastActive(d.lastSeenAt)}
          {d.ip && ` · IP ${d.ip}`}
        </p>
      </div>
    </div>
  );
}

/** Settings > Security: every device this account is logged in on. */
export function ActiveDevices() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['auth-sessions'], queryFn: () => api.get<{ limit: number; devices: Device[] }>('/auth/sessions') });
  const remove = useMutation({
    meta: { done: 'Deleted' },
    mutationFn: (id: string) => api.delete(`/auth/sessions/${id}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['auth-sessions'] }),
  });
  const error = query.error ?? remove.error;
  return (
    <Card className="max-w-2xl p-5 sm:p-6">
      <h2 className="font-semibold text-ink">Active devices</h2>
      <p className="mt-1 text-sm text-slate-500">{query.data ? `Your account can be logged in on ${query.data.limit} devices at the same time.` : 'Where your account is logged in.'}</p>
      {error != null && (
        <div className="mt-4">
          <Alert>{errorMessage(error)}</Alert>
        </div>
      )}
      {query.isPending ? (
        <Spinner />
      ) : (
        <ul className="mt-4 divide-y divide-slate-100">
          {query.data?.devices.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-3">
              <DeviceInfo device={d} />
              {d.current ? (
                <Badge tone="green">This device</Badge>
              ) : (
                <Button variant="secondary" loading={remove.isPending && remove.variables === d.id} disabled={remove.isPending} onClick={() => remove.mutate(d.id)}>
                  Log out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
