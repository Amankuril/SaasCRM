import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { WorkspaceForm } from '../../components/WorkspaceForm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Select, cn, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type Workspace, type WorkspaceContextPayload } from '../../lib/api';
import { LANGUAGES } from '../templates/templateForm';
import { Section } from './shared';

export function BusinessTab() {
  const { workspace, can } = useWorkspace();
  const { reload } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const editable = can('workspace:update') && workspace.status !== 'suspended';
  const set = (w: Workspace) => qc.setQueryData<WorkspaceContextPayload>(['workspace', workspace.id], (old) => old && { ...old, workspace: { ...old.workspace, ...w } });
  const patch = async (body: object) => set((await api.patch<WorkspaceContextPayload>(`/workspaces/${workspace.id}`, body)).workspace);
  const logo = useMutation({
    mutationFn: (f: File | null) => (f ? api.upload<{ workspace: Workspace }>(`/workspaces/${workspace.id}/settings/logo`, f) : api.delete<{ workspace: Workspace }>(`/workspaces/${workspace.id}/settings/logo`)),
    onSuccess: (r) => set(r.workspace),
  });
  const language = useMutation({ mutationFn: (l: string) => patch({ language: l }), onSuccess: () => toast.success('Saved.'), onError: toast.error });
  return (
    <div className="space-y-6">
      {!editable && <div className="max-w-3xl"><Alert tone="info">Only workspace owners and admins can change these settings.</Alert></div>}
      <Section title="Logo" description="Shown in the menu next to your business name. JPG or PNG, up to 2 MB.">
        <div className="flex flex-wrap items-center gap-4">
          {workspace.logoUrl ? <img src={workspace.logoUrl} alt="Your logo" className="size-16 rounded-lg border border-slate-200 bg-white object-contain" /> : <span className="flex size-16 items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-500">No logo</span>}
          {editable && (
            <>
              <label className={cn('inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3.5 text-sm font-medium text-slate-700 focus-within:ring-3 focus-within:ring-brand-600/15 hover:bg-slate-100', logo.isPending && 'pointer-events-none opacity-60')}>
                <Upload className="size-4" /> {logo.isPending ? 'Saving' : workspace.logoUrl ? 'Change logo' : 'Upload logo'}
                <input type="file" accept="image/jpeg,image/png" className="sr-only" onChange={(e) => (e.target.files?.[0] && logo.mutate(e.target.files[0]), (e.target.value = ''))} />
              </label>
              {workspace.logoUrl && <Button variant="ghost" disabled={logo.isPending} onClick={() => logo.mutate(null)}>Remove</Button>}
            </>
          )}
        </div>
        {logo.error && <div className="mt-3"><Alert>{errorMessage(logo.error)}</Alert></div>}
      </Section>
      <Section title="Business details">
        <WorkspaceForm
          key={workspace.id}
          disabled={!editable}
          submitLabel="Save changes"
          initial={{ name: workspace.name, industry: workspace.industry ?? '', country: workspace.country, timezone: workspace.timezone, currency: workspace.currency }}
          onSubmit={async (values) => {
            await patch({ ...values, industry: values.industry || null });
            await reload();
            toast.success('Settings saved.');
          }}
        />
      </Section>
      <Section title="Message language">
        <div className="max-w-md">
          <Field label="Language of new templates" htmlFor="biz-lang" hint="You can still pick another one for each template. The language of the app itself is under Appearance.">
            <Select id="biz-lang" disabled={!editable || language.isPending} value={workspace.language} onChange={(e) => language.mutate(e.target.value)}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </Select>
          </Field>
        </div>
      </Section>
    </div>
  );
}
