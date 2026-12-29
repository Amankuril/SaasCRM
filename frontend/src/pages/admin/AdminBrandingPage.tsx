import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ImageUp, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AButton, AdminHeader, Panel, useConfirm } from '../../components/admin';
import { Alert, Field, Input, cn, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { SURFACES, applyBranding, contrastWithWhite, useBranding, type Branding, type Surface } from '../../lib/branding';

const PRESETS = ['#080808', '#0b7a53', '#0f766e', '#1d4ed8', '#4338ca', '#7c3aed', '#be185d', '#c2410c', '#b45309', '#334155'];
const MAX_LOGO = 300 * 1024;

interface Draft {
  appName: string;
  brandColor: string;
  surface: Surface;
  // undefined: unchanged. null: remove. string: new data: URL.
  logo?: string | null;
}

/** /admin/branding: white-label name, logo and theme. Changes preview live across the panel. */
export function AdminBrandingPage() {
  const saved = useBranding();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft>({ appName: saved.appName, brandColor: saved.brandColor, surface: saved.surface });
  const [logoError, setLogoError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => setDraft({ appName: saved.appName, brandColor: saved.brandColor, surface: saved.surface }), [saved.appName, saved.brandColor, saved.surface]);

  const previewLogo = draft.logo === undefined ? saved.logoUrl : draft.logo;
  const preview: Branding = { appName: draft.appName.trim() || saved.appName, brandColor: draft.brandColor, surface: draft.surface, logoUrl: previewLogo };
  const validColor = /^#[0-9a-fA-F]{6}$/.test(draft.brandColor);

  // Live preview while editing; back to the saved brand when leaving the page.
  useEffect(() => {
    if (validColor) applyBranding(preview);
  }, [preview.appName, preview.brandColor, preview.surface, preview.logoUrl, validColor]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => applyBranding(queryClient.getQueryData<{ branding: Branding }>(['branding'])?.branding ?? saved), []); // eslint-disable-line react-hooks/exhaustive-deps

  const onSaved = (b: { branding: Branding }) => {
    queryClient.setQueryData(['branding'], b);
    setDraft({ appName: b.branding.appName, brandColor: b.branding.brandColor, surface: b.branding.surface });
  };
  const save = useMutation({
    meta: { done: 'Saved' },
    mutationFn: () => api.patch<{ branding: Branding }>('/admin/branding', { appName: draft.appName, brandColor: draft.brandColor, surface: draft.surface, ...(draft.logo !== undefined ? { logo: draft.logo } : {}) }),
    onSuccess: onSaved,
  });
  const reset = useMutation({ mutationFn: () => api.post<{ branding: Branding }>('/admin/branding/reset'), onSuccess: onSaved });

  const dirty = draft.appName !== saved.appName || draft.brandColor !== saved.brandColor || draft.surface !== saved.surface || draft.logo !== undefined;
  const contrast = validColor ? contrastWithWhite(draft.brandColor) : 0;

  const pickLogo = (file: File | undefined) => {
    setLogoError(null);
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) return setLogoError('Upload a PNG, JPG, WebP or SVG image.');
    if (file.size > MAX_LOGO) return setLogoError('The logo must be 300 KB or smaller.');
    const reader = new FileReader();
    reader.onload = () => setDraft((d) => ({ ...d, logo: String(reader.result) }));
    reader.readAsDataURL(file);
  };

  return (
    <>
      <AdminHeader
        eyebrow="Platform"
        title="Branding"
        description="Your product name, logo and colours. Businesses see them on every page, the login screens, the browser tab and in emails."
        actions={
          <>
            <AButton
              icon={RotateCcw}
              loading={reset.isPending}
              onClick={async () => {
                if ((await confirm({ title: 'Reset branding?', message: 'Name, logo, colour and surface go back to the defaults.', confirmLabel: 'Reset' })) === null) return;
                reset.mutate();
              }}
            >
              Reset
            </AButton>
            <AButton variant="primary" icon={Save} disabled={!dirty || !validColor} loading={save.isPending} onClick={() => save.mutate()}>
              Save branding
            </AButton>
          </>
        }
      />
      <div className="space-y-5">
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        {save.isSuccess && !dirty && <Alert tone="success">Saved. Businesses see the new branding on their next page load.</Alert>}

        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <Panel title="Name and logo">
              <div className="space-y-4">
                <Field label="Product name" htmlFor="br-name" hint="Shown in the sidebar, login pages, browser tab and email subjects." error={fieldError(save.error, 'appName')}>
                  <Input id="br-name" maxLength={40} value={draft.appName} onChange={(e) => setDraft({ ...draft, appName: e.target.value })} />
                </Field>
                <div>
                  <p className="mb-1.5 text-sm font-medium text-slate-700">Logo</p>
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="grid size-16 place-items-center overflow-hidden rounded-xl bg-slate-100 ring-1 ring-slate-200">
                      {previewLogo ? (
                        <img src={previewLogo} alt="Logo preview" className="size-full object-contain p-1.5" />
                      ) : (
                        <span className="grid size-10 place-items-center rounded-lg bg-brand-600 text-lg font-bold text-white">{(preview.appName[0] ?? 'A').toUpperCase()}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={(e) => pickLogo(e.target.files?.[0])} />
                      <AButton icon={ImageUp} onClick={() => fileRef.current?.click()}>
                        Upload logo
                      </AButton>
                      {previewLogo && (
                        <AButton icon={Trash2} onClick={() => setDraft({ ...draft, logo: null })}>
                          Remove
                        </AButton>
                      )}
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500">Square image, PNG, JPG, WebP or SVG, up to 300 KB. Also used as the browser tab icon. Without a logo, the first letter of the name is shown.</p>
                  {(logoError || fieldError(save.error, 'logo')) && <p className="mt-1 text-xs text-red-600">{logoError ?? fieldError(save.error, 'logo')}</p>}
                </div>
              </div>
            </Panel>

            <Panel title="Accent colour" description="Buttons, links, the active menu item and highlights.">
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  {PRESETS.map((c) => (
                    <button key={c} type="button" aria-label={`Use ${c}`} onClick={() => setDraft({ ...draft, brandColor: c })} className="grid size-9 place-items-center rounded-full ring-2 ring-offset-2 ring-offset-surface transition" style={{ backgroundColor: c, ['--tw-ring-color' as string]: draft.brandColor.toLowerCase() === c ? c : 'transparent' }}>
                      {draft.brandColor.toLowerCase() === c && <Check className="size-4 text-white" />}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input type="color" aria-label="Custom colour" value={validColor ? draft.brandColor : '#000000'} onChange={(e) => setDraft({ ...draft, brandColor: e.target.value })} className="h-9 w-12 cursor-pointer rounded-md border border-slate-300 bg-surface p-1" />
                  <Input aria-label="Hex colour" className="w-32 font-mono" value={draft.brandColor} onChange={(e) => setDraft({ ...draft, brandColor: e.target.value.trim() })} invalid={!validColor} />
                </div>
                {!validColor && <p className="text-xs text-red-600">Use a colour like #1d4ed8.</p>}
                {validColor && contrast < 4.5 && <p className="text-xs text-amber-700">This colour is light: white button text on it is hard to read (contrast {contrast.toFixed(1)}:1, aim for 4.5). Pick a darker shade.</p>}
              </div>
            </Panel>

            <Panel title="Surface tone" description="How bright the page and cards are, for businesses and this admin panel.">
              <div className="grid gap-3 sm:grid-cols-3">
                {(Object.keys(SURFACES) as Surface[]).map((key) => {
                  const s = SURFACES[key];
                  const active = draft.surface === key;
                  return (
                    <button key={key} type="button" onClick={() => setDraft({ ...draft, surface: key })} className={cn('rounded-xl p-3 text-left ring-1 transition', active ? 'ring-2 ring-brand-600' : 'ring-slate-200 hover:ring-slate-300')}>
                      <div className="mb-2.5 rounded-lg p-2" style={{ backgroundColor: s.vars.canvas }}>
                        <div className="space-y-1.5 rounded-md p-2 shadow-xs" style={{ backgroundColor: s.vars.surface }}>
                          <div className="h-1.5 w-2/3 rounded-full" style={{ backgroundColor: s.vars['slate-200'] }} />
                          <div className="h-1.5 w-1/2 rounded-full" style={{ backgroundColor: s.vars['slate-100'] }} />
                          <div className="h-3 w-10 rounded" style={{ backgroundColor: validColor ? draft.brandColor : '#0a7d55' }} />
                        </div>
                      </div>
                      <p className="flex items-center gap-1.5 text-sm font-medium text-slate-800">
                        {s.label} {key === 'soft' && <span className="text-xs font-normal text-slate-500">(default)</span>}
                        {active && <Check className="ml-auto size-4 text-brand-600" />}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">{s.description}</p>
                    </button>
                  );
                })}
              </div>
            </Panel>
          </div>

          <Panel title="Preview" description="The whole panel already shows your changes. Save to publish them.">
            <div className="overflow-hidden rounded-xl ring-1 ring-slate-200">
              <div className="flex items-center gap-2 bg-surface px-3 py-2.5 ring-1 ring-slate-200">
                {previewLogo ? <img src={previewLogo} alt="" className="size-6 rounded-md object-contain" /> : <span className="grid size-6 place-items-center rounded-md bg-brand-600 text-xs font-bold text-white">{(preview.appName[0] ?? 'A').toUpperCase()}</span>}
                <span className="truncate text-sm font-semibold text-ink">{preview.appName}</span>
              </div>
              <div className="space-y-3 bg-canvas p-3">
                <div className="space-y-2 rounded-lg bg-surface p-3 ring-1 ring-slate-200">
                  <p className="text-sm font-semibold text-ink">Welcome back</p>
                  <p className="text-xs text-slate-500">Log in to {preview.appName}.</p>
                  <div className="h-8 rounded-md bg-surface ring-1 ring-slate-300" />
                  <div className="grid h-8 place-items-center rounded-md bg-brand-600 text-xs font-medium text-white">Continue</div>
                  <p className="text-xs text-brand-700">Create a free account</p>
                </div>
                <div className="flex gap-2">
                  <span className="rounded-md bg-brand-50 px-2 py-1 text-xs font-medium text-brand-700">Active</span>
                  <span className="rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600">Draft</span>
                </div>
              </div>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
