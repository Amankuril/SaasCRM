import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Eye,
  Bold,
  ChevronLeft,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Italic,
  Loader2,
  MapPin,
  MessageSquareDashed,
  MousePointerClick,
  Phone,
  Plus,
  Reply,
  Strikethrough,
  Trash2,
  Type,
  Upload,
  Video,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Modal } from '../../components/crm';
import { TemplatePreview } from '../../components/TemplatePreview';
import { Alert, Button, Input, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { ApiError, api, type MessageTemplate, type TemplateType, type WaForm, type StoredFile } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import {
  BUTTON_LIMITS,
  CATEGORY_LABEL,
  LANGUAGES,
  TYPE_INFO,
  buttonTypesFor,
  componentsToForm,
  defaultButtonText,
  emptyCard,
  coordsFromText,
  emptyForm,
  emptyLocation,
  examplesFor,
  parsedLocation,
  fixedCategory,
  headerFormatsFor,
  previewComponents,
  toDraft,
  toPayload,
  typeInfo,
  variableCount,
  type ButtonDraft,
  type ButtonType,
  type CardDraft,
  type HeaderFormat,
  type LocationDraft,
  type TemplateForm,
} from './templateForm';
import { NotConnectedAlert, StatusPill, TemplatesHeader, useConnection } from './shared';

/** /templates/new (type picker, then builder) and /templates/:templateId/edit. */
export function CreateTemplatePage() {
  const { templateId } = useParams();
  const { workspace } = useWorkspace();
  const location = useLocation();
  const prefill = (location.state as { prefill?: TemplateForm } | null)?.prefill;
  const [form, setForm] = useState<TemplateForm | null>(prefill ?? null);

  const existing = useQuery({
    queryKey: ['templates', workspace.id, 'one', templateId],
    queryFn: () => api.get<{ template: MessageTemplate }>(`/workspaces/${workspace.id}/templates/${templateId}`),
    enabled: !!templateId,
    staleTime: Infinity,
  });

  if (templateId) {
    if (existing.isPending) return <Spinner />;
    if (existing.error) {
      return (
        <div className="p-6">
          <Alert>{errorMessage(existing.error)}</Alert>
        </div>
      );
    }
    const t = existing.data.template;
    const initial = t.status === 'DRAFT' && t.draft ? { ...emptyForm((t.draft.type as TemplateType) ?? t.type), ...(t.draft as Partial<TemplateForm>) } : componentsToForm(t);
    return <Builder key={t.id} initial={initial} existing={t} />;
  }

  if (!form) return <TypePicker onPick={(type) => setForm(emptyForm(type, workspace.language))} />;
  return <Builder key={form.type} initial={form} onChangeType={() => setForm(null)} />;
}

function BackToAll() {
  const { workspace } = useWorkspace();
  return (
    <Link to={`/w/${workspace.id}/templates`} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-surface px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50">
      <ChevronLeft className="size-4" /> All templates
    </Link>
  );
}

function TypePicker({ onPick }: { onPick: (type: TemplateType) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TemplatesHeader title="Create template" description="Design a new template — choose from 8 types including carousel, OTP, and more" actions={<BackToAll />} />
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mb-4 flex items-center gap-3">
            <StepNumber n={1} />
            <div>
              <h2 className="font-semibold text-ink">Choose a template type</h2>
              <p className="text-xs text-slate-500">Click a type below to get started</p>
            </div>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
            {TYPE_INFO.map((t) => (
              <button
                key={t.type}
                onClick={() => onPick(t.type)}
                className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-surface shadow-card p-4 text-left transition-colors hover:border-slate-400"
              >
                <t.icon className="mt-0.5 size-[18px] shrink-0 text-slate-500" strokeWidth={1.5} />
                <span>
                  <span className="block text-sm font-medium text-ink">{t.label}</span>
                  <span className="mt-0.5 block text-sm text-slate-500">{t.description}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <PreviewPanel>
          <div className="wa-wallpaper flex aspect-[4/5] flex-col items-center justify-center gap-2 rounded-xl text-center text-xs text-slate-400">
            <MessageSquareDashed className="size-6" />
            Type in the form to see
            <br />
            your template preview
          </div>
        </PreviewPanel>
      </div>
    </div>
  );
}

function PreviewPanel({ children }: { children: ReactNode }) {
  return (
    <aside className="hidden w-80 shrink-0 flex-col border-l border-slate-200 bg-surface p-4 lg:flex xl:w-96">
      <p className="mb-3 text-center text-xs font-semibold text-slate-500">Preview</p>
      {/* The column stays put while the form scrolls; a long message scrolls inside it. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl">{children}</div>
      <p className="mt-3 text-center text-xs text-slate-500">This needs to be approved by WhatsApp before sending.</p>
    </aside>
  );
}

function StepNumber({ n }: { n: number }) {
  return <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">{n}</span>;
}

function Section({ n, title, optional, children }: { n: number; title: string; optional?: boolean; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-surface shadow-card p-4 sm:p-5">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="flex size-6 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">{n}</span>
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
        </div>
        {optional && <span className="text-xs text-slate-400">optional</span>}
      </div>
      {children}
    </section>
  );
}

function Label({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-slate-600">
      {children}
    </label>
  );
}

function FieldErr({ err, field }: { err: unknown; field: string }) {
  const msg = fieldError(err, field);
  return msg ? <p className="mt-2 text-xs text-red-600">{msg}</p> : null;
}

const HEADER_ICONS: Record<HeaderFormat, LucideIcon | null> = { NONE: null, TEXT: Type, IMAGE: ImageIcon, VIDEO: Video, DOCUMENT: FileText, LOCATION: MapPin };

const BUTTON_CHIPS: Record<ButtonType, { label: string; icon: LucideIcon; style: string }> = {
  URL: { label: 'Website URL', icon: ExternalLink, style: 'border-sky-200 bg-sky-50 text-sky-700' },
  PHONE_NUMBER: { label: 'Phone number', icon: Phone, style: 'border-emerald-200 bg-brand-50 text-brand-700' },
  COPY_CODE: { label: 'Copy code', icon: Copy, style: 'border-slate-200 bg-slate-100 text-slate-600' },
  QUICK_REPLY: { label: 'Quick reply', icon: Reply, style: 'border-slate-200 bg-slate-100 text-slate-600' },
  FLOW: { label: 'Form', icon: Workflow, style: 'border-slate-200 bg-slate-100 text-slate-600' },
};

function Builder({ initial, existing, onChangeType }: { initial: TemplateForm; existing?: MessageTemplate; onChangeType?: () => void }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const connection = useConnection();
  const [form, setForm] = useState<TemplateForm>(initial);
  const set = (patch: Partial<TemplateForm>) => setForm((f) => ({ ...f, ...patch }));

  const isDraft = !existing || existing.status === 'DRAFT';
  const submitted = !!existing && !isDraft;
  const canManage = can('templates:manage') && workspace.status !== 'suspended';
  const info = typeInfo(form.type);
  const lockedCategory = fixedCategory(form.type);
  const headerFormats = headerFormatsFor(form.type);
  const listPath = `/w/${workspace.id}/templates`;

  const done = (flash: string) => {
    void queryClient.invalidateQueries({ queryKey: ['templates', workspace.id] });
    navigate(listPath, { state: { flash } });
  };
  const submit = useMutation({
    meta: { done: 'Saved' },
    mutationFn: () =>
      submitted
        ? api.put<{ template: MessageTemplate }>(`/workspaces/${workspace.id}/templates/${existing.id}`, toPayload(form))
        : api.post<{ template: MessageTemplate }>(`/workspaces/${workspace.id}/templates${existing ? `?draftId=${existing.id}` : ''}`, toPayload(form)),
    onSuccess: ({ template }) => done(`"${template.name}" was ${submitted ? 'updated and resubmitted' : 'submitted'} for WhatsApp review.`),
  });
  const saveDraft = useMutation({
    mutationFn: () => api.post<{ template: MessageTemplate }>(`/workspaces/${workspace.id}/templates/drafts${existing ? `?draftId=${existing.id}` : ''}`, toDraft(form)),
    onSuccess: ({ template }) => done(`Draft "${template.name}" saved.`),
  });
  const err = submit.error ?? saveDraft.error;
  const isFieldError = err instanceof ApiError && err.code === 'VALIDATION_ERROR';

  const [previewing, setPreviewing] = useState(false);
  const preview = (
    <TemplatePreview
      components={previewComponents(form)}
      headerParams={[form.headerExample]}
      bodyParams={examplesFor(form.body, form.bodyExamples)}
      mediaUrl={form.headerPreviewUrl}
      location={form.headerFormat === 'LOCATION' ? parsedLocation(form.headerLocation) : null}
      documentName={form.headerFormat === 'DOCUMENT' ? form.headerFileName : undefined}
      cardMediaUrls={form.cards.map((c) => c.previewUrl)}
      cardBodyParams={form.cards.map((c) => examplesFor(c.body, c.examples))}
    />
  );

  let step = 1;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TemplatesHeader
        title={existing ? (isDraft ? 'Edit draft' : 'Edit template') : 'Create Template'}
        description={
          submitted ? 'Edits are sent to WhatsApp for review again. Name and language cannot change.' : 'Design a new template — choose from 8 types including carousel, OTP, and more'
        }
        actions={<BackToAll />}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
            <div className="flex flex-wrap items-center gap-3">
              <span className={cn('inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium', info.tint)}>
                <info.icon className="size-4" /> {info.label}
              </span>
              {onChangeType && (
                <button onClick={onChangeType} className="text-sm text-slate-500 hover:text-ink hover:underline">
                  Change type
                </button>
              )}
              {existing && <StatusPill status={existing.status} />}
            </div>

            {connection.loaded && !connection.connected && <NotConnectedAlert />}
            {existing?.rejectedReason && <Alert>Rejected by WhatsApp: {existing.rejectedReason.replace(/_/g, ' ').toLowerCase()}. Fix the content and resubmit.</Alert>}
            {err != null && !isFieldError && <Alert>{errorMessage(err)}</Alert>}
            {isFieldError && <Alert>Some fields need attention — see the highlighted sections below.</Alert>}

            <Section n={step++} title="Template details">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <Label htmlFor="tpl-name">
                    Template name * <span className="float-right font-normal text-slate-400">{form.name.length}/512</span>
                  </Label>
                  <Input
                    id="tpl-name"
                    placeholder="my_template_name"
                    maxLength={512}
                    value={form.name}
                    disabled={submitted}
                    invalid={!!fieldError(err, 'name')}
                    onChange={(e) => set({ name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })}
                  />
                  <FieldErr err={err} field="name" />
                </div>
                <div>
                  <Label htmlFor="tpl-cat">Category</Label>
                  <Select
                    id="tpl-cat"
                    value={form.category}
                    disabled={!!lockedCategory || existing?.status === 'APPROVED'}
                    onChange={(e) => set({ category: e.target.value as TemplateForm['category'] })}
                  >
                    {(lockedCategory ? [lockedCategory] : (['MARKETING', 'UTILITY'] as const)).map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_LABEL[c]}
                      </option>
                    ))}
                  </Select>
                  <FieldErr err={err} field="category" />
                </div>
                <div>
                  <Label htmlFor="tpl-lang">Language</Label>
                  <Select id="tpl-lang" value={form.language} disabled={submitted} onChange={(e) => set({ language: e.target.value })}>
                    {!LANGUAGES.some((l) => l.code === form.language) && <option value={form.language}>{form.language}</option>}
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              {form.category === 'MARKETING' && form.type === 'CUSTOM' && (
                <p className="mt-3 text-xs text-slate-500">Marketing templates are for offers and promotions. Use Utility for order updates, reminders and alerts.</p>
              )}
            </Section>

            {form.type === 'AUTHENTICATION' ? (
              <OtpSection n={step++} form={form} set={set} err={err} />
            ) : (
              <>
                {headerFormats.length > 0 && (
                  <Section n={step++} title="Header" optional={headerFormats.includes('NONE')}>
                    <Label>Format{headerFormats.includes('NONE') ? ' (optional)' : ''}</Label>
                    <div className="flex flex-wrap gap-2">
                      {headerFormats.map((f) => {
                        const Icon = HEADER_ICONS[f];
                        return (
                          <button
                            key={f}
                            type="button"
                            onClick={() => set({ headerFormat: f, headerHandle: '', headerFileId: undefined, headerPreviewUrl: undefined, headerFileName: undefined })}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors',
                              form.headerFormat === f ? 'border-slate-600 bg-slate-600 text-white' : 'border-slate-200 text-slate-600 hover:bg-slate-50',
                            )}
                          >
                            {Icon && <Icon className="size-3.5" />}
                            {f === 'NONE' ? 'None' : f.charAt(0) + f.slice(1).toLowerCase()}
                          </button>
                        );
                      })}
                    </div>

                    {form.headerFormat === 'TEXT' && (
                      <div className="mt-4 space-y-3">
                        <div>
                          <Label htmlFor="tpl-header">
                            Header text <span className="float-right font-normal text-slate-400">{form.headerText.length}/60</span>
                          </Label>
                          <div className="flex gap-2">
                            <Input id="tpl-header" maxLength={60} value={form.headerText} onChange={(e) => set({ headerText: e.target.value })} placeholder="e.g. Your order is on its way" />
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={variableCount(form.headerText) > 0 || form.headerText.length > 54}
                              onClick={() => set({ headerText: `${form.headerText}{{1}}` })}
                              title="Add variable"
                            >
                              <Plus className="size-4" /> Variable
                            </Button>
                          </div>
                        </div>
                        {variableCount(form.headerText) > 0 && (
                          <div>
                            <Label htmlFor="tpl-hex">Example for {'{{1}}'}</Label>
                            <Input id="tpl-hex" value={form.headerExample} onChange={(e) => set({ headerExample: e.target.value })} placeholder="e.g. Priya" />
                          </div>
                        )}
                      </div>
                    )}
                    {(form.headerFormat === 'IMAGE' || form.headerFormat === 'VIDEO' || form.headerFormat === 'DOCUMENT') && (
                      <div className="mt-4">
                        <MediaUpload
                          format={form.headerFormat}
                          handle={form.headerHandle}
                          previewUrl={form.headerPreviewUrl}
                          fileName={form.headerFileName}
                          tooBig={form.headerFileId === null}
                          disabled={!connection.connected}
                          onChange={(m) => set({ headerHandle: m.handle, headerFileId: m.fileId, headerPreviewUrl: m.previewUrl, headerFileName: m.fileName })}
                        />
                      </div>
                    )}
                    {form.headerFormat === 'LOCATION' && (
                      <LocationFields value={form.headerLocation ?? emptyLocation()} onChange={(headerLocation) => set({ headerLocation })} />
                    )}
                    <FieldErr err={err} field="header" />
                  </Section>
                )}

                {form.type === 'LIMITED_TIME_OFFER' && (
                  <Section n={step++} title="Offer">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="tpl-offer">
                          Offer headline * <span className="float-right font-normal text-slate-400">{form.offerText.length}/16</span>
                        </Label>
                        <Input id="tpl-offer" maxLength={16} value={form.offerText} onChange={(e) => set({ offerText: e.target.value })} placeholder="e.g. Flash sale" />
                      </div>
                      <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
                        <input type="checkbox" checked={form.offerHasExpiration} onChange={(e) => set({ offerHasExpiration: e.target.checked })} className="size-4 rounded border-slate-300" />
                        Show a countdown (expiry is set when sending)
                      </label>
                    </div>
                    <FieldErr err={err} field="offer" />
                  </Section>
                )}

                <Section n={step++} title="Message">
                  <BodyEditor
                    id="tpl-body"
                    label={`Body * (max ${form.type === 'LIMITED_TIME_OFFER' ? 600 : 1024} chars)`}
                    max={form.type === 'LIMITED_TIME_OFFER' ? 600 : 1024}
                    text={form.body}
                    examples={form.bodyExamples}
                    onText={(body) => set({ body })}
                    onExamples={(bodyExamples) => set({ bodyExamples })}
                  />
                  <FieldErr err={err} field="body" />
                  {!['LIMITED_TIME_OFFER', 'CAROUSEL'].includes(form.type) && (
                    <div className="mt-4">
                      <Label htmlFor="tpl-footer">Footer (optional, max 60 chars)</Label>
                      <Input id="tpl-footer" maxLength={60} value={form.footer} onChange={(e) => set({ footer: e.target.value })} />
                      {form.category === 'MARKETING' && <p className="mt-1 text-xs text-slate-500">Default opt-out text — recommended for compliance.</p>}
                      <FieldErr err={err} field="footer" />
                    </div>
                  )}
                </Section>

                {form.type === 'CAROUSEL' ? (
                  <CardsSection n={step++} form={form} set={set} err={err} disabled={!connection.connected} />
                ) : (
                  <Section n={step++} title="Buttons" optional={!['FLOW', 'LIMITED_TIME_OFFER'].includes(form.type)}>
                    {form.type === 'FLOW' ? (
                      <FlowButton button={form.buttons[0] ?? { type: 'FLOW', text: 'Open form', formId: '' }} onChange={(b) => set({ buttons: [b] })} />
                    ) : form.type === 'CATALOG' || form.type === 'MULTI_PRODUCT' ? (
                      <p className="text-sm text-slate-600">
                        A <strong>{form.type === 'CATALOG' ? 'View catalog' : 'View items'}</strong> button is added automatically. It opens products from the catalog connected to your WhatsApp
                        Business account; {form.type === 'MULTI_PRODUCT' ? 'the products are chosen when you send.' : 'the thumbnail product is chosen when you send.'}
                      </p>
                    ) : form.type === 'CALL_PERMISSION' ? (
                      <p className="text-sm text-slate-600">WhatsApp adds an “Allow calls” prompt under the message. Customers who accept can receive business calls from you.</p>
                    ) : (
                      <ButtonsEditor buttons={form.buttons} allowed={buttonTypesFor(form.type)} onChange={(buttons) => set({ buttons })} />
                    )}
                    <FieldErr err={err} field="buttons" />
                  </Section>
                )}
              </>
            )}

            {!canManage && (
              <div className="lg:hidden">
                <p className="mb-2 text-xs font-semibold text-slate-500">Preview</p>
                {preview}
              </div>
            )}
          </div>

          {canManage && (
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 bg-surface px-4 py-3 sm:px-6">
              {isDraft && (
                <Button variant="secondary" onClick={() => saveDraft.mutate()} loading={saveDraft.isPending} disabled={submit.isPending}>
                  Save as Draft
                </Button>
              )}
              <Button
                onClick={() => submit.mutate()}
                loading={submit.isPending}
                disabled={saveDraft.isPending || !connection.connected}
              >
                {submitted ? 'Save & Resubmit' : 'Submit for Approval'}
              </Button>
              {!connection.connected && connection.loaded && <span className="text-xs text-slate-500">Connect WhatsApp to submit. You can still save a draft.</span>}
              <Button variant="secondary" className="ml-auto lg:hidden" onClick={() => setPreviewing(true)}>
                <Eye className="size-4" /> Preview
              </Button>
            </div>
          )}
        </div>
        <PreviewPanel>{preview}</PreviewPanel>
        {previewing && (
          <Modal title="Preview" onClose={() => setPreviewing(false)}>
            {preview}
            <p className="mt-3 text-center text-xs text-slate-500">This needs to be approved by WhatsApp before sending.</p>
          </Modal>
        )}
      </div>
    </div>
  );
}

/** Body textarea with formatting/variable toolbar and one example input per variable. */
function BodyEditor({
  id,
  label,
  max,
  text,
  examples,
  onText,
  onExamples,
}: {
  id: string;
  label: string;
  max: number;
  text: string;
  examples: string[];
  onText: (text: string) => void;
  onExamples: (examples: string[]) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const values = examplesFor(text, examples);
  // Grows with the text between 6 and 14 lines, then scrolls.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 136), 296)}px`;
  }, [text]);

  const wrap = (mark: string) => {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const selected = text.slice(s, e) || 'text';
    onText(`${text.slice(0, s)}${mark}${selected}${mark}${text.slice(e)}`);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + mark.length, s + mark.length + selected.length);
    });
  };
  const addVariable = () => {
    const el = ref.current;
    const at = el?.selectionStart ?? text.length;
    const token = `{{${variableCount(text) + 1}}}`;
    onText(`${text.slice(0, at)}${token}${text.slice(at)}`);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };

  const tool = 'rounded p-1.5 text-slate-500 hover:bg-slate-200 hover:text-ink';
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="overflow-hidden rounded-lg border border-slate-300 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/40">
        <div className="flex items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1">
          <button type="button" className={tool} onClick={() => wrap('*')} title="Bold" aria-label="Bold">
            <Bold className="size-3.5" />
          </button>
          <button type="button" className={tool} onClick={() => wrap('_')} title="Italic" aria-label="Italic">
            <Italic className="size-3.5" />
          </button>
          <button type="button" className={tool} onClick={() => wrap('~')} title="Strikethrough" aria-label="Strikethrough">
            <Strikethrough className="size-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-slate-300" />
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 rounded-md border border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100"
            onClick={addVariable}
            title="Insert the next variable at the cursor"
          >
            <Plus className="size-3.5" /> Add variable
          </button>
        </div>
        <textarea
          ref={ref}
          id={id}
          rows={6}
          maxLength={max}
          value={text}
          onChange={(e) => onText(e.target.value)}
          placeholder="Hi {{1}}, thanks for your order! ..."
          className="block max-h-[296px] min-h-[136px] w-full resize-y overflow-y-auto border-0 px-3 py-2 text-sm leading-5 text-slate-900 placeholder:text-slate-400 focus:outline-none"
        />
        <div className="flex justify-between border-t border-slate-100 bg-slate-50 px-3 py-1.5 text-xs text-slate-500">
          <span>Use {'{{1}}'}, {'{{2}}'} for variables</span>
          <span className={cn('tabular-nums', text.length > max * 0.88 && 'font-medium text-red-600')}>
            {text.length}/{max}
          </span>
        </div>
      </div>
      {values.length > 0 && (
        <div className="mt-3 rounded-lg bg-slate-50 p-3">
          <p className="mb-2 text-xs font-medium text-slate-600">Sample values * (required by WhatsApp for review; shown in the preview)</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {values.map((v, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-10 shrink-0 font-mono text-xs text-slate-500">{`{{${i + 1}}}`}</span>
                <Input aria-label={`Example for {{${i + 1}}}`} value={v} onChange={(e) => onExamples(values.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Sample ${i + 1}`} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ButtonsEditor({ buttons, allowed, onChange }: { buttons: ButtonDraft[]; allowed: ButtonType[]; onChange: (b: ButtonDraft[]) => void }) {
  const count = (t: ButtonType) => buttons.filter((b) => b.type === t).length;
  const canAdd = (t: ButtonType) => buttons.length < 10 && count(t) < (BUTTON_LIMITS[t] ?? 10);
  const update = (i: number, patch: Partial<ButtonDraft>) => onChange(buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)));

  return (
    <div>
      <div className="flex flex-wrap justify-center gap-2">
        {allowed.map((t) => {
          const chip = BUTTON_CHIPS[t];
          return (
            <button
              key={t}
              type="button"
              disabled={!canAdd(t)}
              onClick={() => onChange([...buttons, { type: t, text: '', ...(t === 'URL' ? { url: '' } : t === 'PHONE_NUMBER' ? { phone: '' } : {}) }])}
              className={cn('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40', chip.style)}
            >
              <chip.icon className="size-3.5" /> {chip.label}
            </button>
          );
        })}
      </div>
      {buttons.length === 0 ? (
        <div className="flex flex-col items-center py-6 text-center">
          <span className="mb-2 rounded-full bg-slate-100 p-2.5 text-slate-500">
            <MousePointerClick className="size-5" />
          </span>
          <p className="text-sm font-semibold text-slate-800">No buttons added yet</p>
          <p className="mt-1 text-xs text-slate-500">Max 10 total · 2 URL · 1 Call · 1 Copy Code · 10 Quick Reply</p>
        </div>
      ) : (
        <div className="mt-4 space-y-2">
          {buttons.map((b, i) => (
            <ButtonRow key={i} button={b} onChange={(patch) => update(i, patch)} onRemove={() => onChange(buttons.filter((_, j) => j !== i))} />
          ))}
          {buttons.length > 3 && <p className="text-xs text-slate-500">With more than 3 buttons, WhatsApp shows the first two and a “See all options” list.</p>}
        </div>
      )}
    </div>
  );
}

function ButtonRow({ button: b, onChange, onRemove, removable = true }: { button: ButtonDraft; onChange: (patch: Partial<ButtonDraft>) => void; onRemove: () => void; removable?: boolean }) {
  const chip = BUTTON_CHIPS[b.type];
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-2">
      <span className={cn('inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium', chip.style)}>
        <chip.icon className="size-3" /> {chip.label}
      </span>
      {b.type === 'COPY_CODE' ? (
        <Input aria-label="Offer code" placeholder="Offer code, e.g. SAVE20" maxLength={15} value={b.example ?? ''} className="min-w-40 flex-1" onChange={(e) => onChange({ example: e.target.value })} />
      ) : (
        <Input aria-label="Button text" placeholder={defaultButtonText(b.type)} maxLength={25} value={b.text} className="w-40" onChange={(e) => onChange({ text: e.target.value })} />
      )}
      {b.type === 'URL' && (
        <>
          <Input aria-label="URL" placeholder="https://example.com/{{1}}" value={b.url ?? ''} className="min-w-48 flex-1" onChange={(e) => onChange({ url: e.target.value.trim() })} />
          {!b.url?.includes('{{1}}') ? (
            <button type="button" className="text-xs font-medium text-sky-700 hover:underline" onClick={() => onChange({ url: `${b.url ?? ''}{{1}}` })} title="Personalise the end of the link">
              + Variable
            </button>
          ) : (
            <Input aria-label="URL variable example" placeholder="Example for {{1}}" value={b.example ?? ''} className="w-40" onChange={(e) => onChange({ example: e.target.value })} />
          )}
        </>
      )}
      {b.type === 'PHONE_NUMBER' && (
        <Input aria-label="Phone" placeholder="+919876543210" value={b.phone ?? ''} className="min-w-40 flex-1" onChange={(e) => onChange({ phone: e.target.value.replace(/[^\d+]/g, '') })} />
      )}
      {removable && (
        <button type="button" onClick={onRemove} className="ml-auto rounded p-1 text-slate-400 hover:text-red-600" aria-label="Remove button">
          <Trash2 className="size-4" />
        </button>
      )}
    </div>
  );
}

function FlowButton({ button, onChange }: { button: ButtonDraft; onChange: (b: ButtonDraft) => void }) {
  const { workspace } = useWorkspace();
  const forms = useQuery({ queryKey: ['forms', workspace.id], queryFn: () => api.get<{ forms: WaForm[] }>(`/workspaces/${workspace.id}/forms`) });
  const published = forms.data?.forms.filter((f) => f.status === 'published') ?? [];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <Label htmlFor="tpl-flow-form">Form (WhatsApp Flow) *</Label>
        <Select id="tpl-flow-form" value={button.formId ?? ''} onChange={(e) => onChange({ ...button, formId: e.target.value })}>
          <option value="">{forms.isPending ? 'Loading…' : published.length ? 'Choose a published form' : 'No published forms yet'}</option>
          {published.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-xs text-slate-500">
          Build and publish forms under{' '}
          <Link to={`/w/${workspace.id}/forms`} className="underline">
            Forms
          </Link>
          .
        </p>
      </div>
      <div>
        <Label htmlFor="tpl-flow-text">Button text *</Label>
        <Input id="tpl-flow-text" maxLength={25} value={button.text} onChange={(e) => onChange({ ...button, text: e.target.value })} placeholder="Open form" />
      </div>
    </div>
  );
}

function OtpSection({ n, form, set, err }: { n: number; form: TemplateForm; set: (p: Partial<TemplateForm>) => void; err: unknown }) {
  return (
    <Section n={n} title="Code delivery">
      <p className="mb-4 text-sm text-slate-600">
        WhatsApp writes the message for you: “<strong>123456</strong> is your verification code.” You choose how the code is delivered and what is added.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {(
          [
            ['COPY_CODE', 'Copy code', 'Customer taps a button to copy the code.'],
            ['ONE_TAP', 'One-tap autofill', 'Your Android app fills the code in automatically.'],
          ] as const
        ).map(([value, title, hint]) => (
          <label key={value} className={cn('cursor-pointer rounded-lg border p-3', form.otpType === value ? 'border-slate-600 bg-slate-50' : 'border-slate-200')}>
            <span className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <input type="radio" name="otp-type" checked={form.otpType === value} onChange={() => set({ otpType: value })} />
              {title}
            </span>
            <span className="mt-1 block text-xs text-slate-500">{hint}</span>
          </label>
        ))}
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="otp-btn">Button text</Label>
          <Input id="otp-btn" maxLength={25} value={form.otpButtonText} onChange={(e) => set({ otpButtonText: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="otp-exp">Code expires after (minutes, optional)</Label>
          <Input id="otp-exp" type="number" min={1} max={90} value={form.expiryMinutes} onChange={(e) => set({ expiryMinutes: e.target.value })} />
        </div>
        {form.otpType === 'ONE_TAP' && (
          <>
            <div>
              <Label htmlFor="otp-pkg">Android package name *</Label>
              <Input id="otp-pkg" placeholder="com.example.app" value={form.packageName} onChange={(e) => set({ packageName: e.target.value.trim() })} />
            </div>
            <div>
              <Label htmlFor="otp-hash">App signature hash *</Label>
              <Input id="otp-hash" placeholder="11-character hash" maxLength={11} value={form.signatureHash} onChange={(e) => set({ signatureHash: e.target.value.trim() })} />
            </div>
            <div>
              <Label htmlFor="otp-fill">Autofill button text</Label>
              <Input id="otp-fill" maxLength={25} value={form.autofillText} onChange={(e) => set({ autofillText: e.target.value })} />
            </div>
          </>
        )}
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.securityRecommendation} onChange={(e) => set({ securityRecommendation: e.target.checked })} className="size-4 rounded border-slate-300" />
        Add “For your security, do not share this code.”
      </label>
      <FieldErr err={err} field="otp" />
    </Section>
  );
}

function CardsSection({ n, form, set, err, disabled }: { n: number; form: TemplateForm; set: (p: Partial<TemplateForm>) => void; err: unknown; disabled: boolean }) {
  const cards = form.cards;
  const updateCard = (i: number, patch: Partial<CardDraft>) => set({ cards: cards.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  // Every card must share the same media type and button layout, so those change on all cards at once.
  const layout = cards[0]?.buttons.map((b) => b.type) ?? [];
  const addButton = (t: ButtonType) => set({ cards: cards.map((c) => ({ ...c, buttons: [...c.buttons, { type: t, text: '', ...(t === 'URL' ? { url: '' } : t === 'PHONE_NUMBER' ? { phone: '' } : {}) }] })) });
  const removeButton = (k: number) => set({ cards: cards.map((c) => ({ ...c, buttons: c.buttons.filter((_, j) => j !== k) })) });
  const setFormat = (format: CardDraft['format']) => set({ cards: cards.map((c) => ({ ...c, format, handle: '', fileId: undefined, previewUrl: undefined })) });

  return (
    <Section n={n} title={`Cards (${cards.length}/10)`}>
      <div className="mb-4 flex flex-wrap items-center gap-4 rounded-lg bg-slate-50 p-3 text-sm">
        <span className="text-xs font-medium text-slate-600">All cards use</span>
        <div className="flex gap-1">
          {(['IMAGE', 'VIDEO'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFormat(f)}
              className={cn('rounded-full border px-3 py-0.5 text-xs', cards[0]?.format === f ? 'border-slate-600 bg-slate-600 text-white' : 'border-slate-200 bg-surface text-slate-600')}
            >
              {f === 'IMAGE' ? 'Images' : 'Videos'}
            </button>
          ))}
        </div>
        <span className="text-xs font-medium text-slate-600">Buttons</span>
        <div className="flex flex-wrap gap-1">
          {layout.map((t, k) => (
            <span key={k} className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs', BUTTON_CHIPS[t].style)}>
              {BUTTON_CHIPS[t].label}
              {layout.length > 1 && (
                <button type="button" onClick={() => removeButton(k)} aria-label={`Remove ${BUTTON_CHIPS[t].label}`}>
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))}
          {layout.length < 2 &&
            (['QUICK_REPLY', 'URL', 'PHONE_NUMBER'] as const)
              .filter((t) => !(t === 'PHONE_NUMBER' && layout.includes(t)))
              .map((t) => (
                <button key={t} type="button" onClick={() => addButton(t)} className="rounded-full border border-dashed border-slate-300 bg-surface px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-50">
                  + {BUTTON_CHIPS[t].label}
                </button>
              ))}
        </div>
      </div>

      <div className="space-y-4">
        {cards.map((card, i) => (
          <div key={i} className="rounded-lg border border-slate-200 p-3">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-700">Card {i + 1}</p>
              {cards.length > 2 && (
                <button type="button" onClick={() => set({ cards: cards.filter((_, j) => j !== i) })} className="rounded p-1 text-slate-400 hover:text-red-600" aria-label={`Remove card ${i + 1}`}>
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
            <div className="grid gap-3 md:grid-cols-[180px_1fr]">
              <MediaUpload
                format={card.format}
                handle={card.handle}
                previewUrl={card.previewUrl}
                tooBig={card.fileId === null}
                disabled={disabled}
                compact
                onChange={(m) => updateCard(i, { handle: m.handle, fileId: m.fileId, previewUrl: m.previewUrl })}
              />
              <div className="space-y-2">
                <BodyEditor
                  id={`card-body-${i}`}
                  label="Card text * (max 160 chars)"
                  max={160}
                  text={card.body}
                  examples={card.examples}
                  onText={(body) => updateCard(i, { body })}
                  onExamples={(examples) => updateCard(i, { examples })}
                />
                {card.buttons.map((b, k) => (
                  <ButtonRow key={k} button={b} removable={false} onRemove={() => {}} onChange={(patch) => updateCard(i, { buttons: card.buttons.map((x, j) => (j === k ? { ...x, ...patch } : x)) })} />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
      {cards.length < 10 && (
        <Button
          type="button"
          variant="secondary"
          className="mt-3"
          onClick={() => set({ cards: [...cards, { ...emptyCard(), format: cards[0]?.format ?? 'IMAGE', buttons: (cards[0]?.buttons ?? []).map((b) => ({ ...b, text: '', url: b.url ? '' : undefined, example: undefined })) }] })}
        >
          <Plus className="size-4" /> Add card
        </Button>
      )}
      <FieldErr err={err} field="cards" />
    </Section>
  );
}

/** LOCATION header: saved with the template and filled in for every send (it can still be changed when sending). */
function LocationFields({ value, onChange }: { value: LocationDraft; onChange: (v: LocationDraft) => void }) {
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const set = (patch: Partial<LocationDraft>) => onChange({ ...value, ...patch });
  const applyLink = (text: string) => {
    setLink(text);
    if (!text.trim()) return setLinkError(null);
    const coords = coordsFromText(text);
    if (coords) {
      set(coords);
      setLinkError(null);
    } else {
      setLinkError(
        /goo\.gl|maps\.app/.test(text)
          ? 'Short links have no coordinates. Open the link, then copy the full address-bar URL (with @lat,long) or type latitude and longitude below.'
          : 'No coordinates found in this text. Paste a Google Maps link or "latitude, longitude".',
      );
    }
  };
  const lat = value.latitude.trim() ? Number(value.latitude) : null;
  const lng = value.longitude.trim() ? Number(value.longitude) : null;
  const latBad = lat !== null && (!Number.isFinite(lat) || Math.abs(lat) > 90);
  const lngBad = lng !== null && (!Number.isFinite(lng) || Math.abs(lng) > 180);
  const mapsUrl = lat !== null && lng !== null && !latBad && !lngBad ? `https://www.google.com/maps?q=${lat},${lng}` : 'https://www.google.com/maps';

  return (
    <div className="mt-4 space-y-3">
      <div>
        <Label htmlFor="tpl-loc-link">Paste a Google Maps link (fills latitude and longitude)</Label>
        <div className="flex gap-2">
          <Input id="tpl-loc-link" value={link} placeholder="https://www.google.com/maps/place/…/@19.0760,72.8777,15z" onChange={(e) => applyLink(e.target.value)} />
          <a href={mapsUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <MapPin className="size-4" /> Pick on map
          </a>
        </div>
        {linkError && <p className="mt-1 text-xs text-amber-700">{linkError}</p>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="tpl-loc-name">Location name</Label>
          <Input id="tpl-loc-name" maxLength={100} value={value.name} placeholder="e.g. Aman Clinic" onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="tpl-loc-address">Address</Label>
          <Input id="tpl-loc-address" maxLength={300} value={value.address} placeholder="e.g. 12 MG Road, Indore" onChange={(e) => set({ address: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="tpl-loc-lat">Latitude *</Label>
          <Input id="tpl-loc-lat" inputMode="decimal" value={value.latitude} invalid={latBad} placeholder="e.g. 22.7196" onChange={(e) => set({ latitude: e.target.value.replace(/[^\d.-]/g, '') })} />
          {latBad && <p className="mt-1 text-xs text-red-600">Latitude must be between -90 and 90.</p>}
        </div>
        <div>
          <Label htmlFor="tpl-loc-lng">Longitude *</Label>
          <Input id="tpl-loc-lng" inputMode="decimal" value={value.longitude} invalid={lngBad} placeholder="e.g. 75.8577" onChange={(e) => set({ longitude: e.target.value.replace(/[^\d.-]/g, '') })} />
          {lngBad && <p className="mt-1 text-xs text-red-600">Longitude must be between -180 and 180.</p>}
        </div>
      </div>
      <p className="text-xs text-slate-500">This location is sent with every message from this template. You can still change it when sending a campaign or flow.</p>
    </div>
  );
}

const MB = 1024 * 1024;
/** Our upload limits. Meta accepts template header images up to 5 MB, so bigger photos are shrunk first. */
const MEDIA_ACCEPT: Record<string, { accept: string; maxMb: number; metaMb?: number; hint: string; types: string }> = {
  IMAGE: { accept: 'image/jpeg,image/png', maxMb: 10, metaMb: 5, hint: 'JPG or PNG, up to 10 MB', types: 'a JPG or PNG image' },
  VIDEO: { accept: 'video/mp4', maxMb: 40, hint: 'MP4, up to 40 MB', types: 'an MP4 video' },
  DOCUMENT: { accept: 'application/pdf', maxMb: 40, hint: 'PDF, up to 40 MB', types: 'a PDF document' },
};

const formatSize = (bytes: number) => (bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Re-encodes a photo as JPEG, stepping quality and size down until it fits under `maxBytes`. */
async function shrinkImage(file: File, maxBytes: number): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    for (const [scale, quality] of [[1, 0.9], [1, 0.8], [0.8, 0.8], [0.65, 0.75], [0.5, 0.7]] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
      if (blob && blob.size <= maxBytes) return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
    }
  } finally {
    bitmap.close();
  }
  throw new Error(`This image could not be made smaller than ${Math.round(maxBytes / MB)} MB. Try a smaller photo.`);
}

/** Uploads a sample file to WhatsApp (Meta needs one for review) and keeps a local preview. */
function MediaUpload({
  format,
  handle,
  previewUrl,
  fileName,
  tooBig = false,
  disabled,
  compact = false,
  onChange,
}: {
  format: string;
  handle: string;
  previewUrl?: string;
  fileName?: string;
  /** Fine as Meta's review sample, but over WhatsApp's limit for sending. */
  tooBig?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChange: (m: { handle: string; fileId: string | null; previewUrl?: string; fileName?: string }) => void;
}) {
  const { workspace } = useWorkspace();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [stage, setStage] = useState<string>('');
  const [failed, setFailed] = useState<File | null>(null);
  const spec = MEDIA_ACCEPT[format] ?? MEDIA_ACCEPT.IMAGE!;
  const upload = useMutation({
    mutationFn: async (original: File) => {
      let file = original;
      if (spec.metaMb && file.size > spec.metaMb * MB) {
        setStage('Making the image smaller…');
        file = await shrinkImage(file, spec.metaMb * MB);
      }
      setStage('Uploading to WhatsApp…');
      setProgress(0);
      const res = await api.uploadWithProgress<{ handle: string; file: StoredFile | null }>(`/workspaces/${workspace.id}/templates/media`, file, setProgress);
      return { handle: res.handle, fileId: res.file?.id ?? null, file };
    },
    onSettled: () => setProgress(null),
  });

  // Release object URLs we created when they are replaced.
  useEffect(() => () => void (previewUrl?.startsWith('blob:') && URL.revokeObjectURL(previewUrl)), [previewUrl]);

  const pick = (file: File | undefined) => {
    setError(null);
    setFailed(null);
    if (!file) return;
    if (!spec.accept.split(',').includes(file.type)) {
      return setError(`Wrong file type (${file.type || file.name.split('.').pop() || 'unknown'}). Upload ${spec.types}.`);
    }
    if (file.size > spec.maxMb * MB) return setError(`The file is ${formatSize(file.size)}, larger than ${spec.maxMb} MB. Choose a smaller file.`);
    upload.mutate(file, {
      onSuccess: ({ handle, fileId, file: sent }) =>
        onChange({ handle, fileId, previewUrl: format === 'DOCUMENT' ? undefined : URL.createObjectURL(sent), fileName: sent.name }),
      onError: (e) => {
        setError(errorMessage(e));
        setFailed(file);
      },
    });
  };

  const hasFile = !!handle;
  return (
    <div>
      <input ref={input} type="file" accept={spec.accept} className="hidden" onChange={(e) => pick(e.target.files?.[0] ?? undefined)} />
      <button
        type="button"
        disabled={disabled || upload.isPending}
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!disabled) pick(e.dataTransfer.files[0]);
        }}
        className={cn(
          'flex w-full flex-col items-center justify-center gap-1.5 overflow-hidden rounded-lg border-2 border-dashed text-center text-xs text-slate-500 transition-colors hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-60',
          compact ? 'aspect-square' : 'py-6',
          hasFile ? 'border-emerald-300 bg-brand-50/40' : 'border-slate-300',
        )}
      >
        {upload.isPending ? (
          <span className="flex w-full flex-col items-center gap-2 px-6">
            <span className="flex items-center gap-1.5">
              <Loader2 className="size-4 animate-spin" /> {stage}
              {progress !== null && <span className="tabular-nums">{Math.round(progress * 100)}%</span>}
            </span>
            {progress !== null && (
              <span className="h-1.5 w-full max-w-60 overflow-hidden rounded-full bg-slate-200">
                <span className="block h-full rounded-full bg-brand-600 transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
            )}
          </span>
        ) : hasFile && previewUrl && format === 'IMAGE' ? (
          <>
            <img src={previewUrl} alt="" className="max-h-40 rounded object-contain" />
            {!compact && <span>{fileName ? `${fileName} · ` : ''}Click to replace</span>}
          </>
        ) : hasFile && previewUrl && format === 'VIDEO' ? (
          <>
            <video src={previewUrl} className="max-h-40 rounded bg-black" muted />
            {!compact && <span>{fileName ? `${fileName} · ` : ''}Click to replace</span>}
          </>
        ) : hasFile ? (
          <>
            <FileText className="size-5 text-brand-600" />
            <span className="font-medium text-slate-700">{fileName ?? 'Sample uploaded'}</span>
            <span>Click to replace</span>
          </>
        ) : (
          <>
            <Upload className="size-5" />
            <span className="font-medium text-slate-700">Upload sample {format.toLowerCase()}</span>
            <span>{spec.hint}</span>
          </>
        )}
      </button>
      {tooBig && hasFile && <p className="mt-1 text-xs text-amber-700">WhatsApp cannot send a {format.toLowerCase()} this big (limit {format === 'VIDEO' ? 16 : format === 'IMAGE' ? 5 : 40} MB), so it will not be saved for sending. Upload a smaller file.</p>}
      {disabled && !hasFile && <p className="mt-1 text-xs text-slate-500">Connect WhatsApp to upload media.</p>}
      {error && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-red-600" role="alert">
          <span>{error}</span>
          {failed && (
            <button type="button" className="rounded border border-red-200 px-2 py-0.5 font-medium hover:bg-red-50" onClick={() => pick(failed)}>
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}
