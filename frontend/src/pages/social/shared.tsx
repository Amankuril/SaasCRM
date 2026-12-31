import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Button, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { rememberReturn } from '../facebook/hubShared';

export type Platform = 'facebook' | 'instagram';
export const PLATFORM: Record<Platform, string> = { facebook: 'Facebook', instagram: 'Instagram' };
export interface SocialPage {
  id: string;
  name: string;
  active: boolean;
  instagram: { id: string; username: string | null } | null;
}
export interface SocialSetup {
  connected: boolean;
  status: string | null;
  pages: SocialPage[];
  features: { key: string; label: string; needs: string[]; missing: string[] }[] | null;
  error: string | null;
  businessLogin: boolean;
  webhookUrl: string;
}
export interface SocialFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: string;
  url: string;
}
export interface Creative {
  id: string;
  name: string;
  kind: string;
  label: string;
  file: SocialFile;
}
export interface Brand {
  kit: { logo: SocialFile | null; colors: { name: string; hex: string }[]; font: string; notes: string };
  creatives: Creative[];
}

export const socialBase = (id: string) => `/workspaces/${id}/social`;
export function useSocialSetup(enabled = true) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['social', workspace.id, 'setup'], queryFn: () => api.get<SocialSetup>(`${socialBase(workspace.id)}/setup`), enabled, staleTime: 60_000 });
}
export function useBrand() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['social', workspace.id, 'brand'], queryFn: () => api.get<Brand>(`${socialBase(workspace.id)}/brand`) });
}

/** Asks Facebook for the Page and Instagram permissions, then comes back here. */
export function AllowButton({ label = 'Allow on Facebook' }: { label?: string }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const go = useMutation({ mutationFn: () => api.post<{ url: string }>(`/workspaces/${workspace.id}/facebook-ads/connect`, { social: true }), onSuccess: (r) => (rememberReturn(), window.location.assign(r.url)), onError: (e) => toast.error(e) });
  return (
    <Button onClick={() => go.mutate()} loading={go.isPending}>
      {label}
    </Button>
  );
}

/** Says what stops a feature before the person tries it. */
export function SetupNotice({ features, needsPage }: { features: string[]; needsPage?: boolean }) {
  const { workspace } = useWorkspace();
  const setup = useSocialSetup();
  const s = setup.data;
  if (!s) return null;
  const missing = [...new Set((s.features ?? []).filter((f) => features.includes(f.key)).flatMap((f) => f.missing))];
  const text = !s.connected
    ? 'Facebook is not connected yet.'
    : s.error
      ? s.error
      : missing.length
        ? `Facebook has not given these permissions yet: ${missing.join(', ')}.`
        : needsPage && !s.pages.some((p) => p.active)
          ? 'No Page is switched on yet, so no comment or message arrives.'
          : null;
  if (!text) return null;
  return (
    <div className="mb-4">
      <Alert tone="info">
        {text}{' '}
        <Link to={`/w/${workspace.id}/ads-manager/social/setup`} className="font-medium underline">
          Open Setup
        </Link>
      </Alert>
    </div>
  );
}

export function FileView({ file, className }: { file: SocialFile; className?: string }) {
  return file.kind === 'video' ? <video src={file.url} className={className} controls preload="metadata" /> : <img src={file.url} alt={file.name} className={className} loading="lazy" />;
}

/** A file button that uploads straight away and shows how far it is. */
export function UploadButton({ accept, label, library = true, onDone, disabled }: { accept: string; label: string; library?: boolean; onDone: (f: SocialFile) => void; disabled?: boolean }) {
  const { workspace } = useWorkspace();
  const [part, setPart] = useState<number | null>(null);
  const up = useMutation({
    mutationFn: (file: File) => {
      if (!accept.split(',').includes(file.type)) throw new Error(accept.includes('video') ? 'Choose an MP4 video.' : 'Choose a JPG or PNG picture.');
      if (file.size > 16 * 1024 * 1024) throw new Error('This file is larger than 16 MB.');
      return api.uploadWithProgress<{ file: SocialFile }>(`${socialBase(workspace.id)}/files${library ? '' : '?library=no'}`, file, setPart);
    },
    onSuccess: (r) => onDone(r.file),
    onSettled: () => setPart(null),
  });
  return (
    <div>
      <label className={`inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-slate-300 bg-surface px-3.5 text-sm font-medium text-slate-700 focus-within:ring-2 focus-within:ring-brand-600 hover:bg-slate-50 ${disabled || up.isPending ? 'pointer-events-none opacity-60' : ''}`}>
        {up.isPending ? `Uploading ${Math.round((part ?? 0) * 100)}%` : label}
        <input type="file" accept={accept} className="sr-only" disabled={disabled || up.isPending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) up.mutate(f); }} />
      </label>
      {up.error && <p className="mt-1 text-xs text-red-600">{errorMessage(up.error)}</p>}
    </div>
  );
}
