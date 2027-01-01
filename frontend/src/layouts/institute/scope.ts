import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router';
import { useToast } from '../../components/feedback';
import { api, type Institute } from '../../lib/api';
import { t } from '../../lib/i18n';
import { useWorkspace } from '../workspaceContext';

export interface Branch {
  id: string;
  name: string;
  address: string;
  phone: string;
  isMain: boolean;
  active: boolean;
}

/** Small choices of this person in this browser: open menu sections, the chosen branch and year. */
const listeners = new Set<() => void>();
function readSaved(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
export function useSaved(key: string): [string, (v: string) => void] {
  const value = useSyncExternalStore(subscribe, () => readSaved(key));
  return [
    value,
    (v) => {
      try {
        if (v) localStorage.setItem(key, v);
        else localStorage.removeItem(key);
      } catch {
        /* private mode: the choice is not kept */
      }
      listeners.forEach((l) => l());
    },
  ];
}

/** The branch and the academic year chosen in the header. Lists and the dashboard follow the branch. */
export function useScope() {
  const { workspace, can } = useWorkspace();
  const on = !!workspace.institute?.newUi;
  const q = useQuery({
    // Same key as useEdu('/institute'), so a change in Settings shows here at once.
    queryKey: ['education', workspace.id, '/institute'],
    queryFn: () => api.get<{ institute: Institute; branches: Branch[] }>(`/workspaces/${workspace.id}/education/institute`),
    enabled: workspace.panel === 'education' && can('students:view'),
    staleTime: 60_000,
  });
  const [savedBranch, setBranch] = useSaved(`zc.branch.${workspace.id}`);
  const [savedYear, setYear] = useSaved(`zc.year.${workspace.id}`);
  const branches = q.data?.branches.filter((b) => b.active) ?? [];
  const years = q.data?.institute.years ?? [];
  return {
    branches,
    /** '' = all branches. Only in the institute layout, where the choice is visible. */
    branchId: on && branches.length > 1 && branches.some((b) => b.id === savedBranch) ? savedBranch : '',
    setBranch,
    years,
    year: years.find((y) => y.id === savedYear) ?? years.find((y) => y.current) ?? years[0] ?? null,
    setYear,
  };
}

/** Switches the whole institute between the two layouts. Nothing else changes. */
export function useSwitchLayout() {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  return useMutation({
    mutationFn: (newUi: boolean) => api.patch<{ institute: Institute }>(`/workspaces/${workspace.id}/education/institute`, { newUi }),
    onSuccess: async (_r, newUi) => {
      await client.invalidateQueries({ queryKey: ['workspace', workspace.id] });
      void client.invalidateQueries({ queryKey: ['education', workspace.id] });
      toast.success(newUi ? t('The new design is on for everyone in this institute.') : t('The earlier design is back.'));
      void navigate(`/w/${workspace.id}`);
    },
    onError: toast.error,
  });
}
