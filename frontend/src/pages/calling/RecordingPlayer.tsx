import { useQuery } from '@tanstack/react-query';
import { Alert, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { rmBase } from './shared';

/** Plays a call recording in the browser (each play is written to the audit log). */
export function RecordingPlayer({ id }: { id: string }) {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['rm-rec', workspace.id, id], queryFn: () => api.get<{ url: string }>(`${rmBase(workspace.id)}/recordings/${id}/url`), staleTime: 5 * 60_000 });
  if (q.error) return <div className="mt-2"><Alert>{errorMessage(q.error)}</Alert></div>;
  if (!q.data) return <p className="mt-2 text-xs text-slate-400">Loading recording…</p>;
  return <audio className="mt-2 w-full" controls autoPlay preload="none" src={q.data.url} />;
}
