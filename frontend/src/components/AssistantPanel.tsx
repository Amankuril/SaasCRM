import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, LifeBuoy, Loader2, SendHorizontal, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useWorkspace } from '../layouts/workspaceContext';
import { api, type AssistantChat } from '../lib/api';
import { Alert, Button, cn, errorMessage } from './ui';

const OPEN = 'zc:assistant';
/** Opens the help assistant from anywhere, optionally with a question to send. */
export const openAssistant = (question?: string) => window.dispatchEvent(new CustomEvent(OPEN, { detail: question }));

const EXAMPLES = ['How do I send my first campaign?', 'Template kaise banaye?', 'आज कितना खर्च हुआ, कहाँ देखें?'];

/** Help chat about the software itself. The answers come from the Help Center articles. */
export function AssistantPanel() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const base = `/w/${workspace.id}`;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const key = ['assistant', workspace.id];
  const history = useQuery({ queryKey: key, queryFn: () => api.get<{ chats: AssistantChat[] }>(`/workspaces/${workspace.id}/assistant`), enabled: open, staleTime: Infinity });
  const ask = useMutation({
    mutationFn: (question: string) => api.post<{ chat: AssistantChat }>(`/workspaces/${workspace.id}/assistant`, { question }),
    onSuccess: ({ chat }) => queryClient.setQueryData<{ chats: AssistantChat[] }>(key, (d) => ({ chats: [...(d?.chats ?? []).filter((c) => c.id !== chat.id), chat] })),
    onError: (_e, question) => setText((t) => t || question),
  });
  const send = (question: string) => {
    const q = question.trim();
    if (q.length < 2 || ask.isPending) return;
    setText('');
    ask.mutate(q);
  };
  const latestSend = useRef(send);
  latestSend.current = send;

  useEffect(() => {
    const onOpen = (e: Event) => {
      setOpen(true);
      const q = (e as CustomEvent<string | undefined>).detail;
      if (q) latestSend.current(q);
    };
    window.addEventListener(OPEN, onOpen);
    return () => window.removeEventListener(OPEN, onOpen);
  }, []);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const chats = history.data?.chats ?? [];
  useEffect(() => {
    if (open) end.current?.scrollIntoView({ block: 'end' });
  }, [open, chats.length, ask.isPending]);

  if (!open) return null;
  return (
    <aside className="no-print animate-slide-in-right fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-slate-200 bg-surface shadow-xl sm:w-[26rem]" role="dialog" aria-label="Help assistant">
      <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
        <span className="flex size-9 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
          <Sparkles className="size-[18px]" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">Help assistant</p>
          <p className="text-xs text-slate-500">Ask how to do something, in English, हिंदी or Hinglish</p>
        </div>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close assistant">
          <X className="size-5" />
        </button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
        {chats.length === 0 && !ask.isPending && !history.isLoading && (
          <div className="space-y-2">
            <p className="text-sm text-slate-600">For example:</p>
            {EXAMPLES.map((q) => (
              <button key={q} type="button" onClick={() => send(q)} className="block w-full rounded-xl border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
                {q}
              </button>
            ))}
          </div>
        )}
        {chats.map((c) => (
          <Exchange key={c.id} chat={c} base={base} onNavigate={() => window.innerWidth < 640 && setOpen(false)} />
        ))}
        {ask.isPending && (
          <>
            <Question text={ask.variables} />
            <p className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="size-4 animate-spin" /> Looking it up…
            </p>
          </>
        )}
        {history.error != null && <Alert>{errorMessage(history.error)}</Alert>}
        {ask.error != null && <Alert>{errorMessage(ask.error)}</Alert>}
        <div ref={end} />
      </div>

      <form
        className="border-t border-slate-200 p-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send(text);
        }}
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={input}
            rows={2}
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send(text);
            }}
            aria-label="Your question"
            placeholder="Ask a question"
            className="block min-w-0 flex-1 resize-none rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm text-ink placeholder:text-slate-400 focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none"
          />
          <Button type="submit" disabled={text.trim().length < 2 || ask.isPending} aria-label="Send question">
            <SendHorizontal className="size-4" />
          </Button>
        </div>
        <p className="mt-2 text-xs text-slate-500">AI can be wrong. It cannot see your customers or messages, so do not write private data here.</p>
      </form>
    </aside>
  );
}

const Question = ({ text }: { text: string }) => <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-bubble px-3 py-2 text-sm break-words text-ink">{text}</p>;

function Exchange({ chat: c, base, onNavigate }: { chat: AssistantChat; base: string; onNavigate: () => void }) {
  const link = 'inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline';
  return (
    <div className="space-y-2">
      <Question text={c.question} />
      <div className="max-w-[95%] space-y-2 rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2.5">
        <p className="text-sm break-words whitespace-pre-line text-slate-800">{c.outcome === 'search' ? (c.articles.length ? 'The assistant cannot answer right now. These help articles match your question:' : 'The assistant cannot answer right now. Please look in the Help Center.') : c.answer}</p>
        <div className={cn('flex flex-col items-start gap-1', c.articles.length === 0 && c.outcome === 'answered' && 'hidden')}>
          {c.articles.map(
            (a) =>
              a.link && (
                <Link key={a.id} to={`${base}/${a.link.to}`} onClick={onNavigate} className={link}>
                  {c.outcome === 'search' ? a.title : a.link.label} <ArrowRight className="size-3.5" />
                </Link>
              ),
          )}
          {c.outcome !== 'answered' && (
            <Link to={`${base}/help`} onClick={onNavigate} className={link}>
              <LifeBuoy className="size-3.5" /> Open Help Center
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
