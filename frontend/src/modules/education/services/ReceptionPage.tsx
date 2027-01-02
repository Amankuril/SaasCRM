import { ConciergeBell, LogOut, Plus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { formatPhone } from '../../../lib/phone';
import { NewEnquiryDialog } from '../EnquiryDialog';
import { BranchField, Pager, SearchBox, useEdu, useEducation, whenLabel } from '../shared';
import { FormDialog, useChange } from './shared';

interface Visitor {
  id: string;
  number: number;
  name: string;
  phone: string | null;
  toMeet: string;
  purpose: keyof typeof PURPOSE;
  people: number;
  note: string;
  inAt: string;
  outAt: string | null;
  enquiryId: string | null;
}
const PURPOSE = { admission: 'Admission', meeting: 'Meeting', parent: 'Parent visit', delivery: 'Delivery', interview: 'Interview', other: 'Other' } as const;
type Tab = 'inside' | 'today' | 'all';

/** Who came, whom they met, and who is still in the building. */
export function ReceptionPage() {
  const { branchId, manage, tz } = useEducation();
  const [tab, setTab] = useState<Tab>('today');
  const [q, setQ] = useState('');
  const [day, setDay] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [enquiry, setEnquiry] = useState<Visitor | null>(null);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const search = new URLSearchParams({ page: String(page) });
  if (q) search.set('q', q);
  if (branchId) search.set('branchId', branchId);
  if (tab === 'inside') search.set('state', 'inside');
  const only = tab === 'today' ? today : tab === 'all' ? day : '';
  if (only) (search.set('from', only), search.set('to', only));
  const list = useEdu<{ visitors: Visitor[]; total: number; pages: number; inside: number; todays: number }>(`/services/visitors?${search}`);
  const out = useChange((v: Visitor, url) => api.post(`${url}/visitors/${v.id}/out`));
  const link = useChange(({ id, enquiryId }: { id: string; enquiryId: string }, url) => api.patch(`${url}/visitors/${id}`, { enquiryId }), undefined, { quiet: true });
  const d = list.data;
  return (
    <>
      <PageHeader
        title={tr('Reception')}
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" /> {tr('New visitor')}
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs
          label={tr('Visitors')}
          value={tab}
          onChange={(t) => (setTab(t), setPage(1))}
          tabs={[
            { value: 'today', label: tr('Today'), count: d?.todays },
            { value: 'inside', label: tr('Inside now'), count: d?.inside },
            { value: 'all', label: tr('All visitors') },
          ]}
        />
        <SearchBox placeholder={tr('Name, number or whom they met')} onSearch={(t) => (setQ(t), setPage(1))} />
        {tab === 'all' && <Input type="date" className="w-auto" aria-label={tr('Only this day')} max={today} value={day} onChange={(e) => (setDay(e.target.value), setPage(1))} />}
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} what={tr('the visitors')} onRetry={() => void list.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {list.data.visitors.length ? (
            <ul className="divide-y divide-slate-100">
              {list.data.visitors.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                  <span className="min-w-0 flex-1 basis-52">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-ink">{v.name}</span>
                      <Badge tone={v.purpose === 'admission' ? 'blue' : 'gray'}>{tr(PURPOSE[v.purpose])}</Badge>
                      {v.people > 1 && <span className="text-xs text-slate-500">{tr('{n} people', { n: v.people })}</span>}
                    </span>
                    <span className="block truncate text-xs text-slate-500">{[`#${v.number}`, v.phone && formatPhone(v.phone), v.toMeet && tr('to meet {name}', { name: v.toMeet }), v.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="text-xs text-slate-600 tabular-nums">
                    {tr('In {time}', { time: whenLabel(v.inAt, tz) })}
                    {v.outAt && <span className="block">{tr('Out {time}', { time: whenLabel(v.outAt, tz) })}</span>}
                  </span>
                  {v.enquiryId ? (
                    <Badge tone="green">{tr('Enquiry added')}</Badge>
                  ) : (
                    manage &&
                    v.phone && (
                      <Button variant="secondary" onClick={() => setEnquiry(v)}>
                        <UserPlus className="size-4" /> {tr('Make an enquiry')}
                      </Button>
                    )
                  )}
                  {!v.outAt && (
                    <Button variant="secondary" loading={out.isPending && out.variables?.id === v.id} onClick={() => out.mutate(v)}>
                      <LogOut className="size-4" /> {tr('Has left')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<ConciergeBell className="size-5" />} title={q || day ? tr('No visitor matches') : tab === 'inside' ? tr('Nobody is inside') : tr('No visitors yet')}>
              {!q && !day && tab !== 'inside' && tr('Write down who comes in, and whom they want to meet.')}
            </EmptyState>
          )}
        </Card>
      )}
      <Pager page={page} pages={d?.pages ?? 1} onPage={setPage} />
      {adding && <VisitorDialog onClose={() => setAdding(false)} onEnquiry={setEnquiry} />}
      {enquiry && <NewEnquiryDialog initial={{ phone: enquiry.phone ?? '', contactName: enquiry.name, note: enquiry.note }} onClose={() => setEnquiry(null)} onSaved={(e) => link.mutate({ id: enquiry.id, enquiryId: e.id })} />}
    </>
  );
}

function VisitorDialog({ onClose, onEnquiry }: { onClose: () => void; onEnquiry: (v: Visitor) => void }) {
  const { branchId, manage } = useEducation();
  const [f, setF] = useState({ name: '', phone: '', toMeet: '', purpose: 'admission' as Visitor['purpose'], people: '1', note: '', branchId });
  const set = (c: Partial<typeof f>) => setF({ ...f, ...c });
  const save = useChange(
    (_: void, url) => api.post<{ visitor: Visitor }>(`${url}/visitors`, { ...f, people: Number(f.people), branchId: f.branchId || null }),
    ({ visitor: v }) => {
      onClose();
      // Somebody who asks about admission goes on to the enquiry at once.
      if (v.purpose === 'admission' && v.phone && manage) onEnquiry(v);
    },
  );
  const err = (k: string) => fieldError(save.error, k);
  return (
    <FormDialog title={tr('New visitor')} onClose={onClose} save={save} fields={['name', 'phone', 'people', 'branchId']} label={tr('Visitor is in')} onSubmit={() => save.mutate()}>
      <Field label={tr('Name')} htmlFor="vs-name" error={err('name')}>
        <Input id="vs-name" required autoFocus maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Phone')} htmlFor="vs-phone" error={err('phone')}>
          <Input id="vs-phone" type="tel" maxLength={30} value={f.phone} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label={tr('Purpose')} htmlFor="vs-purpose">
          <Select id="vs-purpose" value={f.purpose} onChange={(e) => set({ purpose: e.target.value as Visitor['purpose'] })}>
            {Object.entries(PURPOSE).map(([k, l]) => (
              <option key={k} value={k}>
                {tr(l)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr('To meet')} htmlFor="vs-meet">
          <Input id="vs-meet" maxLength={120} value={f.toMeet} onChange={(e) => set({ toMeet: e.target.value })} />
        </Field>
        <Field label={tr('Number of people')} htmlFor="vs-people" error={err('people')}>
          <Input id="vs-people" type="number" required min={1} max={100} value={f.people} onChange={(e) => set({ people: e.target.value })} />
        </Field>
      </div>
      <BranchField value={f.branchId} onChange={(b) => set({ branchId: b })} error={err('branchId')} />
      <Field label={tr('Note')} htmlFor="vs-note">
        <Input id="vs-note" maxLength={500} value={f.note} onChange={(e) => set({ note: e.target.value })} />
      </Field>
    </FormDialog>
  );
}
