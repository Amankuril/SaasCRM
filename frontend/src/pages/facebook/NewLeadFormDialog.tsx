import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, X } from 'lucide-react';
import { useState } from 'react';
import { Dialog } from '../../components/Dialog';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, Toggle, errorMessage, fieldError } from '../../components/ui';
import { ApiError, api } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';

/** Makes an Instant Form on the Page. Meta does not allow changing a form later. */
export function NewLeadFormDialog({ pageId, onClose, onCreated }: { pageId: string; onClose: () => void; onCreated?: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ name: '', headline: '', text: '', email: false, questions: [] as string[], privacyUrl: '', thanks: 'Thank you. We will contact you soon.', website: '' });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/workspaces/${workspace.id}/facebook-ads/lead-forms`, { ...f, pageId, questions: f.questions.map((q) => q.trim()).filter(Boolean) }),
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['lead-setup', workspace.id] });
      toast.success('Form created on Facebook.');
      onCreated?.(r.id);
      onClose();
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Dialog
      icon={<FileText className="size-5" strokeWidth={1.5} />}
      title="New lead form"
      subtitle="Opens inside Facebook and Instagram"
      width="max-w-lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!f.name.trim() || !f.privacyUrl || !f.website}>
            Create form
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.error != null && <Alert>{save.error instanceof ApiError && save.error.code === 'VALIDATION_ERROR' ? 'Some fields need attention (see below).' : errorMessage(save.error)}</Alert>}
        <Field label="Form name" htmlFor="lf-name" hint="Only you see this." error={err('name')}>
          <Input id="lf-name" maxLength={100} value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Heading" htmlFor="lf-head" hint="Optional" error={err('headline')}>
          <Input id="lf-head" maxLength={60} placeholder="Free dental check-up" value={f.headline} onChange={(e) => set({ headline: e.target.value })} />
        </Field>
        <Field label="Short text" htmlFor="lf-text" hint="Optional" error={err('text')}>
          <Input id="lf-text" maxLength={500} value={f.text} onChange={(e) => set({ text: e.target.value })} />
        </Field>
        <div>
          <p className="text-sm font-medium text-slate-700">Questions</p>
          <p className="mb-2 text-xs text-slate-500">Name and phone number are always asked.</p>
          <div className="mb-2 flex items-center justify-between text-sm text-slate-700">
            Also ask for email <Toggle checked={f.email} onChange={(email) => set({ email })} label="Also ask for email" />
          </div>
          <div className="space-y-2">
            {f.questions.map((q, i) => (
              <div key={i} className="flex gap-2">
                <Input aria-label={`Question ${i + 1}`} maxLength={80} placeholder="Which treatment do you need?" value={q} onChange={(e) => set({ questions: f.questions.map((x, j) => (j === i ? e.target.value : x)) })} />
                <Button variant="ghost" aria-label={`Remove question ${i + 1}`} onClick={() => set({ questions: f.questions.filter((_, j) => j !== i) })}>
                  <X className="size-4" />
                </Button>
              </div>
            ))}
            {f.questions.length < 5 && (
              <Button variant="secondary" onClick={() => set({ questions: [...f.questions, ''] })}>
                Add a question
              </Button>
            )}
          </div>
        </div>
        <Field label="Privacy policy link" htmlFor="lf-priv" hint="Meta requires one." error={err('privacyUrl')}>
          <Input id="lf-priv" type="url" placeholder="https://…" value={f.privacyUrl} onChange={(e) => set({ privacyUrl: e.target.value.trim() })} />
        </Field>
        <Field label="Thank-you text" htmlFor="lf-thanks" error={err('thanks')}>
          <Input id="lf-thanks" maxLength={150} value={f.thanks} onChange={(e) => set({ thanks: e.target.value })} />
        </Field>
        <Field label="Website" htmlFor="lf-web" hint="Opens from the thank-you page." error={err('website')}>
          <Input id="lf-web" type="url" placeholder="https://…" value={f.website} onChange={(e) => set({ website: e.target.value.trim() })} />
        </Field>
      </div>
    </Dialog>
  );
}
