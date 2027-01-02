import { useQuery } from '@tanstack/react-query';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';

/** A private picture, loaded with this person's rights. */
export function usePrivateImage(fileId: string | null | undefined): string | null {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['private-image', workspace.id, fileId], queryFn: () => api.dataUrl(`/workspaces/${workspace.id}/private-files/${fileId}`), enabled: !!fileId, staleTime: Infinity });
  return q.data ?? null;
}
