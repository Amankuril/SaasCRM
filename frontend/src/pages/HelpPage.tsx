import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, Mail, MessageCircle, Phone, Search, Sparkles } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { openAssistant } from '../components/AssistantPanel';
import { Alert, Button, Card, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, errorMessage, fieldError } from '../components/ui';
import { useWorkspace } from '../layouts/workspaceContext';
import { ApiError, api } from '../lib/api';

interface Article {
  id: string;
  category: string;
  kind: 'guide' | 'faq';
  title: string;
  /** Other words for the search, also in Hindi and Hinglish. */
  keywords?: string;
  text: string;
  steps?: string[];
  note?: string;
  link?: { to: string; label: string };
}

interface HelpData {
  categories: { id: string; label: string }[];
  articles: Article[];
  topics: string[];
  contact: { email: string; phones: string[] };
}

const matches = (a: Article, words: string[]) => {
  const text = [a.title, a.keywords ?? '', a.text, ...(a.steps ?? []), a.note ?? ''].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
};

export function HelpPage() {
  const { workspace } = useWorkspace();
  const query = useQuery({ queryKey: ['help', workspace.id], queryFn: () => api.get<HelpData>(`/workspaces/${workspace.id}/help`), staleTime: Infinity });
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  if (query.isPending) return <Spinner />;
  if (query.error) return <LoadError error={query.error} onRetry={() => void query.refetch()} what="the Help Center" />;
  const { categories, articles, topics, contact } = query.data;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = articles.filter((a) => (category === 'all' || a.category === category) && matches(a, words));

  return (
    <>
      <PageHeader
        title="Help Center"
        description="Guides, answers and ways to reach our support team."
        actions={
          <Button variant="secondary" onClick={() => openAssistant()}>
            <Sparkles className="size-4" /> Ask the assistant
          </Button>
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
            <Input type="search" aria-label="Search help" className="pl-9" placeholder="Search, for example: template, campaign, ineligible" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Tabs label="Help topics" value={category} onChange={setCategory} tabs={[{ value: 'all', label: 'All' }, ...categories.map((c) => ({ value: c.id, label: c.label }))]} />
          {found.length === 0 ? (
            <Card className="p-6 text-center text-sm text-slate-600">
              Nothing matches your search. Try another word, or send us a request.
            </Card>
          ) : (
            (['guide', 'faq'] as const).map((kind) => {
              const list = found.filter((a) => a.kind === kind);
              return (
                list.length > 0 && (
                  <section key={kind}>
                    <h2 className="mb-2 text-sm font-semibold text-ink">{kind === 'guide' ? 'Step-by-step guides' : 'Frequently asked questions'}</h2>
                    <Card className="divide-y divide-slate-100">
                      {list.map((a) => (
                        <ArticleRow key={a.id} article={a} base={`/w/${workspace.id}`} />
                      ))}
                    </Card>
                  </section>
                )
              );
            })
          )}
        </div>
        <div className="space-y-6">
          <ContactCard contact={contact} />
          <RequestForm topics={topics} />
        </div>
      </div>
    </>
  );
}

function ArticleRow({ article: a, base }: { article: Article; base: string }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm font-medium text-slate-800 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
        <span className="flex-1">{a.title}</span>
        <ChevronDown className="size-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 px-4 pb-4 text-sm text-slate-600">
        <p>{a.text}</p>
        {a.steps && (
          <ol className="list-decimal space-y-1 pl-5">
            {a.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        )}
        {a.note && <p>{a.note}</p>}
        {a.link && (
          <Link to={`${base}/${a.link.to}`} className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline">
            {a.link.label} <ArrowRight className="size-3.5" />
          </Link>
        )}
      </div>
    </details>
  );
}

const linkButton = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50';

function ContactCard({ contact }: { contact: HelpData['contact'] }) {
  return (
    <Card className="p-5">
      <h2 className="font-semibold text-ink">Contact us</h2>
      <ul className="mt-3 space-y-3">
        {contact.phones.map((p) => {
          const digits = p.replace(/\D/g, '');
          return (
            <li key={p} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-medium text-slate-800 tabular-nums">{p}</span>
              <span className="flex gap-2">
                <a href={`tel:+${digits}`} className={linkButton} aria-label={`Call ${p}`}>
                  <Phone className="size-3.5" /> Call
                </a>
                <a href={`https://wa.me/${digits}`} target="_blank" rel="noreferrer" className={linkButton} aria-label={`WhatsApp ${p}`}>
                  <MessageCircle className="size-3.5" /> WhatsApp
                </a>
              </span>
            </li>
          );
        })}
      </ul>
      <a href={`mailto:${contact.email}`} className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-4 text-sm font-medium break-all text-brand-700 hover:underline">
        <Mail className="size-4 shrink-0" /> {contact.email}
      </a>
    </Card>
  );
}

function RequestForm({ topics }: { topics: string[] }) {
  const { workspace } = useWorkspace();
  const [form, setForm] = useState({ topic: '', message: '', phone: '' });
  const send = useMutation({
    mutationFn: () => api.post<{ reference: string; emailed: boolean }>(`/workspaces/${workspace.id}/help/requests`, { topic: form.topic, message: form.message, ...(form.phone.trim() ? { phone: form.phone } : {}) }),
    onSuccess: () => setForm({ topic: '', message: '', phone: '' }),
  });
  const err = send.error;
  const isFieldError = err instanceof ApiError && err.code === 'VALIDATION_ERROR';
  return (
    <Card className="p-5">
      <h2 className="font-semibold text-ink">Send a request</h2>
      <p className="mt-1 text-sm text-slate-500">We reply to your account email.</p>
      <form
        className="mt-4 space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        {send.data &&
          (send.data.emailed ? (
            <Alert tone="success">Request sent. Your reference is {send.data.reference}.</Alert>
          ) : (
            <Alert tone="info">Your request {send.data.reference} is saved, but our email is not working right now. If it is urgent, please call or WhatsApp us.</Alert>
          ))}
        {err != null && !isFieldError && <Alert>{errorMessage(err)}</Alert>}
        <Field label="Topic" htmlFor="help-topic" error={fieldError(err, 'topic')}>
          <Select id="help-topic" required value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })}>
            <option value="">Choose a topic</option>
            {topics.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="What happened?" htmlFor="help-message" error={fieldError(err, 'message')}>
          <textarea
            id="help-message"
            rows={5}
            required
            minLength={10}
            maxLength={4000}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none"
            value={form.message}
            onChange={(e) => setForm({ ...form, message: e.target.value })}
          />
        </Field>
        <Field label="Phone (optional)" htmlFor="help-phone" error={fieldError(err, 'phone')}>
          <Input id="help-phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        </Field>
        <Button type="submit" className="w-full" loading={send.isPending}>
          Send request
        </Button>
      </form>
    </Card>
  );
}
