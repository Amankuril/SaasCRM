import { BellRing, BookMarked, Library, Pencil, Plus, RotateCw, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { useToast } from '../../../components/feedback';
import { Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, feeMoney, fromMinor, moneyStep, toMinor, todayIn } from '../../fees/shared';
import { shiftDay } from '../dashboard/range';
import { BranchField, Pager, SearchBox, useEdu, useEducation } from '../shared';
import { FormDialog, PersonCell, StudentPicker, useChange, type Person } from './shared';

interface Book {
  id: string;
  title: string;
  author: string;
  isbn: string;
  category: string;
  shelf: string;
  copies: number;
  out: number;
  active: boolean;
  branchId: string | null;
}
interface Loan {
  id: string;
  book: { id: string; title: string; author: string };
  student: Person;
  issuedOn: string;
  dueOn: string;
  renewals: number;
  returnedOn: string | null;
  lost: boolean;
  late: boolean;
  fineNow: number;
  fine: number;
  fineState: 'none' | 'billed' | 'waived';
  fineNote: string;
  remindedOn: string | null;
}
interface Books {
  books: Book[];
  total: number;
  pages: number;
  categories: string[];
  out: number;
  late: number;
  rules: { days: number; finePerDay: number; max: number };
}
type Tab = 'out' | 'late' | 'returned' | 'books';
type Open = { kind: 'book'; book: Book | null } | { kind: 'lend'; book: Book | null } | { kind: 'return'; loan: Loan } | null;

/** Books, who has them, when they come back and what a late one costs. */
export function LibraryPage() {
  const { branchId } = useEducation();
  const [tab, setTab] = useState<Tab>('out');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [state, setState] = useState<'active' | 'free' | 'archived'>('active');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Open>(null);
  const search = new URLSearchParams({ page: String(page) });
  if (q) search.set('q', q);
  if (branchId) search.set('branchId', branchId);
  if (tab === 'books') (search.set('state', state), category && search.set('category', category));
  // The numbers on the tabs and the rules come with the books.
  const books = useEdu<Books>(`/services/library/books?${tab === 'books' ? search : branchId ? `branchId=${branchId}` : ''}`);
  const go = (t: Tab) => (setTab(t), setPage(1));
  const d = books.data;
  const close = () => setOpen(null);
  return (
    <>
      <PageHeader
        title={tr('Library')}
        actions={
          <>
            <Button variant="secondary" onClick={() => setOpen({ kind: 'book', book: null })}>
              <Plus className="size-4" /> {tr('Add book')}
            </Button>
            <Button onClick={() => setOpen({ kind: 'lend', book: null })}>
              <BookMarked className="size-4" /> {tr('Lend a book')}
            </Button>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs
          label={tr('Library')}
          value={tab}
          onChange={go}
          tabs={[
            { value: 'out', label: tr('Lent out'), count: d?.out },
            { value: 'late', label: tr('Late'), count: d?.late },
            { value: 'books', label: tr('Books') },
            { value: 'returned', label: tr('Returned') },
          ]}
        />
        <SearchBox key={tab === 'books' ? 'b' : 'l'} placeholder={tab === 'books' ? tr('Title, author or ISBN') : tr('Student or title')} onSearch={(t) => (setQ(t), setPage(1))} />
        {tab === 'books' && (
          <>
            {!!d?.categories.length && (
              <Select className="w-auto" aria-label={tr('Subject or kind')} value={category} onChange={(e) => (setCategory(e.target.value), setPage(1))}>
                <option value="">{tr('All kinds')}</option>
                {d.categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            )}
            <Select className="w-auto" aria-label={tr('Which books')} value={state} onChange={(e) => (setState(e.target.value as typeof state), setPage(1))}>
              <option value="active">{tr('All books')}</option>
              <option value="free">{tr('With a free copy')}</option>
              <option value="archived">{tr('Archived')}</option>
            </Select>
          </>
        )}
      </div>
      {tab !== 'books' ? (
        <Loans tab={tab} query={String(search)} page={page} onPage={setPage} onReturn={(loan) => setOpen({ kind: 'return', loan })} />
      ) : books.isPending ? (
        <Spinner />
      ) : books.error ? (
        <LoadError error={books.error} what={tr('the books')} onRetry={() => void books.refetch()} />
      ) : (
        <>
          <Card className="overflow-hidden">
            {books.data.books.length ? (
              <ul className="divide-y divide-slate-100">
                {books.data.books.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                    <span className="min-w-0 flex-1 basis-56">
                      <span className="block truncate font-medium text-ink">{b.title}</span>
                      <span className="block truncate text-xs text-slate-500">{[b.author, b.category, b.shelf && tr('Shelf {x}', { x: b.shelf }), b.isbn].filter(Boolean).join(' · ')}</span>
                    </span>
                    <Badge tone={b.copies > b.out ? 'green' : 'amber'}>{tr('{n} of {of} free', { n: b.copies - b.out, of: b.copies })}</Badge>
                    {b.active && (
                      <Button variant="secondary" disabled={b.copies <= b.out} onClick={() => setOpen({ kind: 'lend', book: b })}>
                        {tr('Lend')}
                      </Button>
                    )}
                    <Button variant="ghost" aria-label={tr('Edit {x}', { x: b.title })} onClick={() => setOpen({ kind: 'book', book: b })}>
                      <Pencil className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={<Library className="size-5" />} title={q || category || state !== 'active' ? tr('No book matches') : tr('No books yet')}>
                {!q && !category && state === 'active' && tr('Add a title once, with the number of copies you have.')}
              </EmptyState>
            )}
          </Card>
          <Pager page={page} pages={books.data.pages} onPage={setPage} />
        </>
      )}
      {open?.kind === 'book' && <BookDialog book={open.book} categories={d?.categories ?? []} onClose={close} />}
      {open?.kind === 'lend' && <LendDialog book={open.book} days={d?.rules.days ?? 14} onClose={close} />}
      {open?.kind === 'return' && <ReturnDialog loan={open.loan} onClose={close} />}
    </>
  );
}

function Loans({ tab, query, page, onPage, onReturn }: { tab: 'out' | 'late' | 'returned'; query: string; page: number; onPage: (p: number) => void; onReturn: (l: Loan) => void }) {
  const { currency } = useEducation();
  const toast = useToast();
  const q = useEdu<{ loans: Loan[]; total: number; pages: number }>(`/services/library/loans?${query}&state=${tab}`);
  const renew = useChange((l: Loan, url) => api.post(`${url}/library/loans/${l.id}/renew`));
  const remind = useChange(
    (loanId: string | undefined, url) => api.post<{ sent: number; failed: number; reason: string | null }>(`${url}/library/remind`, { loanId }),
    (r) => (r.failed ? toast.info(tr('{sent} sent, {failed} not sent: {reason}', { sent: r.sent, failed: r.failed, reason: r.reason ?? '' })) : toast.success(tr('Reminders sent: {n}', { n: r.sent }))),
    { quiet: true },
  );
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the lent books')} onRetry={() => void q.refetch()} />;
  const { loans, total, pages } = q.data;
  return (
    <>
      {tab === 'late' && loans.length > 0 && (
        <div className="mb-3 flex justify-end">
          <Button variant="secondary" loading={remind.isPending && !remind.variables} onClick={() => confirmThen(tr('Send a WhatsApp reminder for all {n} late books?', { n: total }), () => remind.mutate(undefined), 'Send')}>
            <BellRing className="size-4" /> {tr('Remind all')}
          </Button>
        </div>
      )}
      <Card className="overflow-hidden">
        {loans.length ? (
          <ul className="divide-y divide-slate-100">
            {loans.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                <span className="min-w-0 flex-1 basis-52">
                  <span className="block truncate font-medium text-ink">{l.book.title}</span>
                  <span className="block truncate text-xs text-slate-500">{[tr('since {date}', { date: dayLabel(l.issuedOn) }), l.renewals ? tr('extended {n}×', { n: l.renewals }) : '', l.remindedOn && !l.returnedOn ? tr('reminded {date}', { date: dayLabel(l.remindedOn) }) : ''].filter(Boolean).join(' · ')}</span>
                </span>
                <PersonCell p={l.student} />
                {l.returnedOn ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={l.lost ? 'red' : 'green'}>{l.lost ? tr('Lost {date}', { date: dayLabel(l.returnedOn) }) : tr('Back {date}', { date: dayLabel(l.returnedOn) })}</Badge>
                    {l.fine > 0 && <Badge tone={l.fineState === 'waived' ? 'gray' : 'amber'}>{l.fineState === 'waived' ? tr('{amount} let off', { amount: feeMoney(l.fine, currency) }) : tr('{amount} on a bill', { amount: feeMoney(l.fine, currency) })}</Badge>}
                    {l.fineNote && <span className="text-xs text-slate-500">{l.fineNote}</span>}
                  </span>
                ) : (
                  <>
                    <Badge tone={l.late ? 'red' : 'gray'}>{l.late ? tr('Late since {date}', { date: dayLabel(l.dueOn) }) : tr('until {date}', { date: dayLabel(l.dueOn) })}</Badge>
                    {l.fineNow > 0 && <span className="text-xs font-medium text-red-700">{feeMoney(l.fineNow, currency)}</span>}
                    {l.late ? (
                      <Button variant="ghost" loading={remind.isPending && remind.variables === l.id} onClick={() => remind.mutate(l.id)}>
                        <BellRing className="size-4" /> {tr('Remind')}
                      </Button>
                    ) : (
                      <Button variant="ghost" disabled={l.renewals >= 3} loading={renew.isPending && renew.variables?.id === l.id} onClick={() => renew.mutate(l)}>
                        <RotateCw className="size-4" /> {tr('Extend')}
                      </Button>
                    )}
                    <Button variant="secondary" onClick={() => onReturn(l)}>
                      <Undo2 className="size-4" /> {tr('Take back')}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<BookMarked className="size-5" />} title={tab === 'late' ? tr('No book is late') : tab === 'returned' ? tr('Nothing was returned yet') : tr('No book is lent out')} />
        )}
      </Card>
      <Pager page={page} pages={pages} onPage={onPage} />
    </>
  );
}

function BookDialog({ book: b, categories, onClose }: { book: Book | null; categories: string[]; onClose: () => void }) {
  const { branchId } = useEducation();
  const [f, setF] = useState({ title: b?.title ?? '', author: b?.author ?? '', isbn: b?.isbn ?? '', category: b?.category ?? '', shelf: b?.shelf ?? '', copies: String(b?.copies ?? 1), branchId: b ? (b.branchId ?? '') : branchId });
  const set = (c: Partial<typeof f>) => setF({ ...f, ...c });
  const body = { ...f, copies: Number(f.copies), branchId: f.branchId || null };
  const save = useChange((more: object, url) => (b ? api.patch(`${url}/library/books/${b.id}`, { ...body, ...more }) : api.post(`${url}/library/books`, body)), onClose);
  const err = (k: string) => fieldError(save.error, k);
  return (
    <FormDialog title={b ? tr('Edit book') : tr('Add book')} onClose={onClose} save={save} fields={['title', 'copies', 'branchId']} onSubmit={() => save.mutate({})}>
      <Field label={tr('Title')} htmlFor="bk-title" error={err('title')}>
        <Input id="bk-title" required autoFocus maxLength={200} value={f.title} onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Author')} htmlFor="bk-author">
          <Input id="bk-author" maxLength={160} value={f.author} onChange={(e) => set({ author: e.target.value })} />
        </Field>
        <Field label={tr('Copies')} htmlFor="bk-copies" error={err('copies')}>
          <Input id="bk-copies" type="number" required min={1} max={10000} value={f.copies} onChange={(e) => set({ copies: e.target.value })} />
        </Field>
        <Field label={tr('Subject or kind')} htmlFor="bk-cat">
          <Input id="bk-cat" maxLength={60} list="bk-cats" value={f.category} onChange={(e) => set({ category: e.target.value })} />
        </Field>
        <datalist id="bk-cats">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <Field label={tr('Shelf')} htmlFor="bk-shelf">
          <Input id="bk-shelf" maxLength={40} value={f.shelf} onChange={(e) => set({ shelf: e.target.value })} />
        </Field>
        <Field label="ISBN" htmlFor="bk-isbn">
          <Input id="bk-isbn" maxLength={20} value={f.isbn} onChange={(e) => set({ isbn: e.target.value })} />
        </Field>
        <BranchField value={f.branchId} onChange={(x) => set({ branchId: x })} error={err('branchId')} />
      </div>
      {b && (
        <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ active: !b.active })}>
          {b.active ? tr('Archive this book') : tr('Take out of the archive')}
        </Button>
      )}
    </FormDialog>
  );
}

function LendDialog({ book, days, onClose }: { book: Book | null; days: number; onClose: () => void }) {
  const { tz, branchId } = useEducation();
  const today = todayIn(tz);
  const [b, setB] = useState(book);
  const [who, setWho] = useState<Person | null>(null);
  const [dueOn, setDueOn] = useState(shiftDay(today, days));
  const [q, setQ] = useState('');
  const found = useEdu<Books>(`/services/library/books?${new URLSearchParams({ q, state: 'free', ...(branchId ? { branchId } : {}) })}`, !!q && !b);
  const save = useChange((_: void, url) => api.post(`${url}/library/loans`, { bookId: b?.id, studentId: who?.id, dueOn }), onClose, { text: tr('The book is lent.') });
  return (
    <FormDialog title={tr('Lend a book')} onClose={onClose} save={save} fields={['studentId', 'dueOn']} label={tr('Lend')} disabled={!b || !who} onSubmit={() => save.mutate()}>
      <div>
        <p className="mb-1 text-sm font-medium text-slate-700">{tr('Book')}</p>
        {b ? (
          <div className="flex items-center gap-3 rounded-xl border border-slate-300 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-medium text-ink">{b.title}</span>
            <Button type="button" variant="ghost" onClick={() => setB(null)}>
              {tr('Change')}
            </Button>
          </div>
        ) : (
          <>
            <SearchBox placeholder={tr('Title, author or ISBN')} onSearch={setQ} />
            {q && found.data && (
              <ul className="mt-2 max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                {found.data.books.slice(0, 20).map((x) => (
                  <li key={x.id}>
                    <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => setB(x)}>
                      <span className="block font-medium text-ink">{x.title}</span>
                      <span className="block text-xs text-slate-500">{[x.author, tr('{n} of {of} free', { n: x.copies - x.out, of: x.copies })].filter(Boolean).join(' · ')}</span>
                    </button>
                  </li>
                ))}
                {!found.data.books.length && <li className="px-3 py-3 text-sm text-slate-500">{tr('No free copy matches.')}</li>}
              </ul>
            )}
          </>
        )}
      </div>
      <StudentPicker value={who} onPick={setWho} error={fieldError(save.error, 'studentId')} />
      <Field label={tr('Give back until')} htmlFor="ld-due" error={fieldError(save.error, 'dueOn')}>
        <Input id="ld-due" type="date" required min={today} value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function ReturnDialog({ loan: l, onClose }: { loan: Loan; onClose: () => void }) {
  const { currency, fees } = useEducation();
  const [lost, setLost] = useState(false);
  const [fine, setFine] = useState(l.fineNow ? fromMinor(l.fineNow, currency) : '');
  const [waive, setWaive] = useState(false);
  const [note, setNote] = useState('');
  const amount = fine ? toMinor(fine, currency) : 0;
  const save = useChange((_: void, url) => api.post(`${url}/library/loans/${l.id}/return`, { lost, waive, note, fine: waive ? 0 : amount }), onClose);
  return (
    <FormDialog title={tr('Take back {book}', { book: l.book.title })} onClose={onClose} save={save} fields={['note', 'fine']} label={lost ? tr('Book is lost') : tr('Book is back')} onSubmit={() => save.mutate()}>
      <p className="text-sm text-slate-600">{[l.student.name, l.late ? tr('Late since {date}', { date: dayLabel(l.dueOn) }) : tr('until {date}', { date: dayLabel(l.dueOn) })].join(' · ')}</p>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={lost} onChange={(e) => setLost(e.target.checked)} /> {tr('The book is lost or cannot be used any more')}
      </label>
      {l.fineNow > 0 && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={waive} onChange={(e) => setWaive(e.target.checked)} /> {tr('Let off the fine of {amount}', { amount: feeMoney(l.fineNow, currency) })}
        </label>
      )}
      {!waive && (lost || l.fineNow > 0) && fees && (
        <Field label={lost ? tr('Price of the book and fine') : tr('Fine')} htmlFor="rb-fine" error={fieldError(save.error, 'fine')} hint={tr('Goes on a bill of the student.')}>
          <Input id="rb-fine" type="number" min={0} step={moneyStep(currency)} value={fine} onChange={(e) => setFine(e.target.value)} />
        </Field>
      )}
      {(waive || lost || amount < l.fineNow) && (
        <Field label={waive || amount < l.fineNow ? tr('Why?') : tr('Note')} htmlFor="rb-note" error={fieldError(save.error, 'note')}>
          <Input id="rb-note" maxLength={300} required={waive || amount < l.fineNow} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
    </FormDialog>
  );
}
