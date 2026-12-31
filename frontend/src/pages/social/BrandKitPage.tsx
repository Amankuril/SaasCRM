import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Images, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { FileView, UploadButton, socialBase, useBrand, type Brand, type Creative } from './shared';

/** Social > Brand kit: logo, colours and font, and the pictures and videos to reuse. */
export function BrandKitPage() {
  const brand = useBrand();
  if (brand.isPending) return <Spinner />;
  if (brand.error) return <LoadError error={brand.error} onRetry={() => void brand.refetch()} />;
  return (
    <>
      <PageHeader title="Brand kit" description="Your logo, colours and font in one place, with the pictures and videos you use again." />
      <Kit key={JSON.stringify(brand.data.kit)} kit={brand.data.kit} />
      <Library items={brand.data.creatives} />
    </>
  );
}

function Kit({ kit }: { kit: Brand['kit'] }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const edit = can('campaigns:manage');
  const [v, setV] = useState(kit);
  const save = useMutation({ mutationFn: () => api.put(`${socialBase(workspace.id)}/brand`, { logoFileId: v.logo?.id ?? null, colors: v.colors, font: v.font, notes: v.notes }), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'brand'] }), meta: { done: 'Brand kit saved.' } });
  return (
    <Card className="mb-6 p-4 sm:p-5">
      <fieldset disabled={!edit} className="space-y-5">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">Logo</p>
            <div className="flex items-center gap-3">
              <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white text-xs text-slate-500">{v.logo ? <img src={v.logo.url} alt="Logo" className="max-h-full max-w-full object-contain" /> : 'No logo'}</div>
              {edit && (
                <div className="flex flex-wrap gap-2">
                  <UploadButton accept="image/jpeg,image/png" library={false} label={v.logo ? 'Change' : 'Upload logo'} onDone={(logo) => setV((x) => ({ ...x, logo }))} />
                  {v.logo && <Button type="button" variant="ghost" onClick={() => setV({ ...v, logo: null })}>Remove</Button>}
                </div>
              )}
            </div>
          </div>
          <Field label="Font" htmlFor="brand-font">
            <Input id="brand-font" value={v.font} maxLength={80} placeholder="Poppins" onChange={(e) => setV({ ...v, font: e.target.value })} />
          </Field>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700">Colours</p>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {v.colors.map((c, i) => {
              const set = (p: Partial<typeof c>) => setV({ ...v, colors: v.colors.map((x, n) => (n === i ? { ...x, ...p } : x)) });
              return (
                <li key={i} className="flex items-center gap-2">
                  <input type="color" aria-label={`Colour ${i + 1}`} value={c.hex} className="size-9 shrink-0 cursor-pointer rounded border border-slate-300" onChange={(e) => set({ hex: e.target.value })} />
                  <Input aria-label={`Name of colour ${i + 1}`} value={c.name} maxLength={40} placeholder="Name" onChange={(e) => set({ name: e.target.value })} />
                  <span className="font-mono text-xs text-slate-500">{c.hex}</span>
                  <button type="button" aria-label={`Remove colour ${i + 1}`} className="rounded-md p-2 text-slate-500 hover:bg-slate-100" onClick={() => setV({ ...v, colors: v.colors.filter((_, n) => n !== i) })}>
                    <X className="size-4" />
                  </button>
                </li>
              );
            })}
          </ul>
          {edit && v.colors.length < 12 && (
            <Button type="button" variant="ghost" className="mt-2" onClick={() => setV({ ...v, colors: [...v.colors, { name: '', hex: '#1a7f5a' }] })}>
              <Plus className="size-4" /> Add a colour
            </Button>
          )}
        </div>
        <Field label="Notes for the team" htmlFor="brand-notes">
          <textarea id="brand-notes" rows={3} maxLength={2000} className="w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm text-ink focus:border-brand-600 focus:outline-none" value={v.notes} placeholder="Always write the city. No capital letters in headings." onChange={(e) => setV({ ...v, notes: e.target.value })} />
        </Field>
        {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        {edit && <Button onClick={() => save.mutate()} loading={save.isPending}>Save</Button>}
      </fieldset>
    </Card>
  );
}

function Library({ items }: { items: Creative[] }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const edit = can('campaigns:manage');
  const [find, setFind] = useState('');
  const done = () => queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'brand'] });
  const base = `${socialBase(workspace.id)}/creatives`;
  const change = useMutation({ mutationFn: (v: { id: string; name: string; label: string }) => api.patch(`${base}/${v.id}`, { name: v.name, label: v.label }), onSuccess: done, onError: (e) => toast.error(e), meta: { done: 'Saved.' } });
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`${base}/${id}`), onSuccess: done, onError: (e) => toast.error(e), meta: { done: 'Removed from the library.' } });
  const q = find.trim().toLowerCase();
  const shown = items.filter((i) => !q || `${i.name} ${i.label}`.toLowerCase().includes(q));
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
        <h2 className="mr-auto font-medium text-ink">Pictures and videos</h2>
        {items.length > 8 && <Input aria-label="Search the library" className="w-44" placeholder="Search" value={find} onChange={(e) => setFind(e.target.value)} />}
        {edit && <UploadButton accept="image/jpeg,image/png,video/mp4" label="Upload" onDone={() => void done()} />}
      </div>
      {!shown.length ? (
        <EmptyState icon={<Images className="size-6" strokeWidth={1.5} />} title={items.length ? 'Nothing found' : 'The library is empty'}>
          {items.length ? 'Try another word.' : 'Upload JPG or PNG pictures and MP4 videos, up to 16 MB each.'}
        </EmptyState>
      ) : (
        <ul className="grid grid-cols-1 gap-4 p-4 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
          {shown.map((c) => (
            <li key={c.id} className="min-w-0">
              <FileView file={c.file} className="aspect-square w-full rounded-lg bg-slate-100 object-contain" />
              {edit ? (
                <div className="mt-2 space-y-1.5">
                  <Input aria-label="Name" defaultValue={c.name} maxLength={120} onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && change.mutate({ id: c.id, name: e.target.value, label: c.label })} />
                  <div className="flex gap-1.5">
                    <Input aria-label="Label" defaultValue={c.label} maxLength={40} placeholder="Label" onBlur={(e) => e.target.value !== c.label && change.mutate({ id: c.id, name: c.name, label: e.target.value })} />
                    <button type="button" aria-label={`Remove ${c.name}`} className="rounded-md p-2 text-slate-500 hover:bg-slate-100" onClick={() => confirmThen(`Remove “${c.name}” from the library? Posts that use it keep it.`, () => remove.mutate(c.id), 'Remove')}>
                      <X className="size-4" />
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 truncate text-sm text-slate-700">{c.name}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
