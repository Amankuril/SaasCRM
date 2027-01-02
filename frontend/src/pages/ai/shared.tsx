import { useQuery } from '@tanstack/react-query';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type AiSettings } from '../../lib/api';

export const textarea = 'block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none disabled:bg-slate-100';

export type AiMode = 'off' | 'suggest' | 'auto';
/** Everything a version holds. */
export interface AiConfig extends Omit<AiSettings, 'enabled' | 'autoReply' | 'apiKey'> {
  strict: boolean;
  shareRecords: boolean;
  neverSay: string[];
  handoffRules: string;
  profile: Record<string, string>;
  /** What it asks new people for. */
  leadFields: LeadField[];
}
export type LeadField = 'name' | 'course' | 'class' | 'city';
export interface AiVersionRow {
  number: number;
  kind: 'initial' | 'publish' | 'settings' | 'restore';
  note: string;
  restoredFrom: number | null;
  by: string | null;
  at: string;
  live: boolean;
}
export interface Studio {
  mode: AiMode;
  live: AiConfig | null;
  liveVersion: number | null;
  draft: AiConfig;
  hasDraft: boolean;
  profileFields: { key: string; label: string }[];
  platformRules: string[];
  /** All it can ask for. */
  leadFields: LeadField[];
  versions: AiVersionRow[];
  openQuestions: number;
}
export type SetConfig = (patch: Partial<AiConfig>) => void;

export function useStudio(enabled: boolean) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['ai-studio', workspace.id], queryFn: () => api.get<Studio>(`/workspaces/${workspace.id}/ai/studio`), enabled });
}
