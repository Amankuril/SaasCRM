import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, Field, Input, Select, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { KnowledgeTab } from './KnowledgeTab';
import { TestTab } from './ReviewTabs';
import { LANGUAGES } from './SettingsTabs';
import { textarea, type AiConfig, type LeadField, type SetConfig, type Studio } from './shared';

const LEAD: Record<LeadField, string> = { name: 'Name', course: 'Course', class: 'Class', city: 'City or area' };
const NO_DISCOUNT = 'Fee discounts';

const Column = ({ n, title, text }: { n: number; title: string; text: string }) => (
  <div className="mb-3 flex items-start gap-3">
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700">{n}</span>
    <div>
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      <p className="text-xs text-slate-500">{text}</p>
    </div>
  </div>
);

/** The whole training on one page: what it knows, how it behaves, and a chat to try it. */
export function TrainTab({ studio, form, set, error, saveDraft }: { studio: Studio; form: AiConfig; set: SetConfig; error: unknown; saveDraft: () => Promise<unknown> }) {
  const { workspace } = useWorkspace();
  const [fixing, setFixing] = useState<string | null>(null);
  const noDiscount = form.handoffRules.toLowerCase().includes(NO_DISCOUNT.toLowerCase());
  const link = (to: string, text: string) => (
    <Link className="font-medium text-brand-700 hover:underline" to={to}>
      {text}
    </Link>
  );
  return (
    <div className="grid items-start gap-6 xl:grid-cols-3">
      <section aria-label={tr('Knowledge')} className="min-w-0">
        <Column n={1} title={tr('Knowledge')} text={tr('It answers only from what you add here.')} />
        <KnowledgeTab stacked />
      </section>

      <section aria-label={tr('Rules and tone')} className="min-w-0">
        <Column n={2} title={tr('Rules and tone')} text={tr('How it talks and when a person takes over.')} />
        <Card className="space-y-4 p-5">
          <Field label={tr('Assistant name')} htmlFor="tr-name" error={fieldError(error, 'name')}>
            <Input id="tr-name" maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label={tr('Language')} htmlFor="tr-lang">
              <Select id="tr-lang" value={form.language} onChange={(e) => set({ language: e.target.value })}>
                {LANGUAGES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {tr(l)}
                  </option>
                ))}
                {!LANGUAGES.some(([v]) => v === form.language) && <option value={form.language}>{form.language}</option>}
              </Select>
            </Field>
            <Field label={tr('Tone')} htmlFor="tr-tone">
              <Select id="tr-tone" value={form.tone} onChange={(e) => set({ tone: e.target.value as AiConfig['tone'] })}>
                <option value="friendly">{tr('Friendly')}</option>
                <option value="professional">{tr('Professional')}</option>
                <option value="concise">{tr('Concise')}</option>
              </Select>
            </Field>
          </div>
          {workspace.panel === 'education' && (
            <fieldset>
              <legend className="text-sm font-medium text-slate-700">{tr('Ask new people for')}</legend>
              <p className="mb-2 text-xs text-slate-500">{tr('It asks politely while answering and saves the answers on the contact and the enquiry.')}</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {studio.leadFields.map((k) => (
                  <label key={k} className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" checked={form.leadFields.includes(k)} onChange={(e) => set({ leadFields: e.target.checked ? [...form.leadFields, k] : form.leadFields.filter((x) => x !== k) })} /> {tr(LEAD[k])}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              className="mt-1"
              checked={noDiscount}
              onChange={(e) =>
                set({
                  handoffRules: e.target.checked
                    ? [form.handoffRules.trim(), NO_DISCOUNT].filter(Boolean).join('\n')
                    : form.handoffRules
                        .split('\n')
                        .map((l) => l.replace(new RegExp(NO_DISCOUNT, 'gi'), '').replace(/^[\s,;.]+|[\s,;]+$/g, ''))
                        .filter(Boolean)
                        .join('\n'),
                })
              }
            />
            {tr('Questions about discounts always go to a person')}
          </label>
          <Field label={tr('Also hand over in these cases')} htmlFor="tr-rules" error={fieldError(error, 'handoffRules')}>
            <textarea id="tr-rules" rows={3} maxLength={2000} className={textarea} value={form.handoffRules} onChange={(e) => set({ handoffRules: e.target.value })} />
          </Field>
          <Field label={tr('Extra instructions')} htmlFor="tr-ins" error={fieldError(error, 'instructions')}>
            <textarea id="tr-ins" rows={3} maxLength={4000} className={textarea} value={form.instructions} onChange={(e) => set({ instructions: e.target.value })} />
          </Field>
          <ul className="space-y-1 border-t border-slate-200 pt-4 text-xs text-slate-600">
            <li>{tr('When it does not know, it says so and hands the chat to your team.')}</li>
            <li>{tr('Outside your working hours the hand-over also becomes a task for the morning.')}</li>
            <li>{tr('It answers on WhatsApp.')}</li>
            <li className="pt-1">{link('?tab=behaviour', tr('All rules'))}</li>
          </ul>
        </Card>
      </section>

      <section aria-label={tr('Test chat')} className="min-w-0">
        <Column n={3} title={tr('Test chat')} text={workspace.panel === 'education' ? tr('Ask like a parent would. Then publish.') : tr('Ask like a customer would. Then publish.')} />
        <TestTab studio={studio} saveDraft={saveDraft} onFix={setFixing} />
      </section>
      {fixing !== null && <FixDialog question={fixing} onClose={() => setFixing(null)} />}
    </div>
  );
}

/** A wrong answer becomes knowledge: question and right answer together. */
function FixDialog({ question: first, onClose }: { question: string; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const [question, setQuestion] = useState(first);
  const [answer, setAnswer] = useState('');
  const save = useMutation({
    mutationFn: () => api.post(`/workspaces/${workspace.id}/ai/knowledge`, { type: 'faq', question, answer }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['ai-knowledge', workspace.id] });
      toast.success(tr('Saved as knowledge. Ask again to check it.'));
      onClose();
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={tr('Correct this answer')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Question')} htmlFor="fx-q" error={err('question')}>
          <Input id="fx-q" required maxLength={500} value={question} onChange={(e) => setQuestion(e.target.value)} />
        </Field>
        <Field label={tr('The right answer')} htmlFor="fx-a" error={err('answer')}>
          <textarea id="fx-a" required autoFocus rows={5} maxLength={5000} className={textarea} value={answer} onChange={(e) => setAnswer(e.target.value)} />
        </Field>
        <p className="text-xs text-slate-500">{tr('New knowledge is used at once, also by the assistant customers talk to.')}</p>
        {save.error != null && !err('question') && !err('answer') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
