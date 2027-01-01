import { useMutation, useQueryClient } from '@tanstack/react-query';
import { HeartHandshake, MessageCircle, Phone, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Modal } from '../../components/crm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LinkButton, LoadError, PageHeader, Spinner, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { feeMoney } from '../fees/shared';
import { Actions, Pager, SearchBox, StudentBadge, useEdu, useEducation, type StudentStatus } from './shared';

interface Child {
  id: string;
  name: string;
  number: number;
  status: StudentStatus;
  consent: boolean | null;
}
interface ParentRow {
  id: string;
  name: string;
  relation: string;
  phone: string | null;
  email: string | null;
  children: Child[];
  due: number | null;
}
interface Parent {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  optedOut: boolean;
  chatId: string | null;
  fatherName: string;
  motherName: string;
  relation: string;
  altPhone: string | null;
  occupation: string;
  address: string;
  emergencyName: string;
  emergencyPhone: string | null;
}
interface Detail {
  parent: Parent;
  children: (Child & { joinedOn: string; due: number | null })[];
}

/** Families: one number is one parent, with all their children. */
export function ParentsPage() {
  const { home, currency, branchId, importer } = useEducation();
  const [params, setParams] = useSearchParams();
  const openId = params.get('id');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const search = new URLSearchParams({ page: String(page) });
  if (q) search.set('q', q);
  if (branchId) search.set('branchId', branchId);
  const list = useEdu<{ parents: ParentRow[]; total: number; pages: number }>(`/parents?${search}`);
  return (
    <>
      <PageHeader
        title={tr('Parents')}
        actions={
          importer && (
            <LinkButton to={`${home}/education/imports?kind=parents`}>
              <Upload className="size-4" /> {tr('Bulk upload')}
            </LinkButton>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SearchBox placeholder={tr('Search parent, child or number')} onSearch={(text) => (setQ(text), setPage(1))} />
        {list.data && <span className="text-sm text-slate-500">{tr('{n} parents', { n: list.data.total.toLocaleString('en-IN') })}</span>}
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} what={tr('the parents')} onRetry={() => void list.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {list.data.parents.length ? (
            <ul className="divide-y divide-slate-100">
              {list.data.parents.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => setParams({ id: p.id })} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-sm font-medium text-ink">
                        {p.name} {p.relation && <span className="font-normal text-slate-500">({p.relation})</span>}
                      </span>
                      <span className="block truncate text-xs text-slate-500">{[p.phone && formatPhone(p.phone), p.email].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="min-w-0 basis-56 truncate text-xs text-slate-600">{p.children.map((c) => c.name).join(', ')}</span>
                    {p.children.some((c) => c.consent === null) && <Badge tone="amber">{tr('Consent missing')}</Badge>}
                    {!!p.due && <span className="text-xs font-medium text-amber-700">{tr('{amount} to pay', { amount: feeMoney(p.due, currency) })}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<HeartHandshake className="size-5" />} title={q ? tr('No parents match') : tr('No parents yet')}>
              {q ? tr('Try a name, a child’s name or a number.') : tr('A parent appears here as soon as you add a student with their number.')}
              {!q && (
                <LinkButton variant="primary" to={`${home}/education/students?new=1`}>
                  {tr('Add student')}
                </LinkButton>
              )}
            </EmptyState>
          )}
        </Card>
      )}
      <Pager page={page} pages={list.data?.pages ?? 1} onPage={setPage} />
      {openId && <ParentDialog key={openId} id={openId} onClose={() => setParams({}, { replace: true })} />}
    </>
  );
}

function ParentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useEdu<Detail>(`/parents/${id}`);
  return (
    <Modal title={q.data?.parent.name ?? tr('Parent')} onClose={onClose} wide>
      {q.data ? <ParentForm d={q.data} onClose={onClose} /> : q.error ? <LoadError error={q.error} what={tr('this parent')} onRetry={() => void q.refetch()} /> : <Spinner />}
    </Modal>
  );
}

const FIELDS = [
  ['name', 'Name', 120],
  ['relation', 'Relation', 40],
  ['email', 'Email', 254],
  ['altPhone', 'Second number', 30],
  ['fatherName', "Father's name", 120],
  ['motherName', "Mother's name", 120],
  ['occupation', 'Occupation', 120],
  ['address', 'Address', 500],
  ['emergencyName', 'Emergency contact', 120],
  ['emergencyPhone', 'Emergency number', 30],
] as const;

function ParentForm({ d, onClose }: { d: Detail; onClose: () => void }) {
  const { base, home, currency, manage, key, refresh } = useEducation();
  const client = useQueryClient();
  const { parent: p, children } = d;
  const [f, setF] = useState<Record<string, string>>(Object.fromEntries(FIELDS.map(([k]) => [k, p[k] ?? ''])));
  const changes = Object.fromEntries(Object.entries(f).filter(([k, v]) => v.trim() !== (p[k as keyof Parent] ?? '')));
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => api.patch<Detail>(`${base}/parents/${p.id}`, changes),
    onSuccess: (r) => {
      client.setQueryData(key(`/parents/${p.id}`), r);
      refresh();
      onClose();
    },
  });
  const known = FIELDS.some(([k]) => fieldError(save.error, k));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {p.phone && (
          <a href={`tel:${p.phone}`} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 bg-surface px-3.5 py-1.5 text-sm font-medium text-slate-800 shadow-key">
            <Phone className="size-4" /> {formatPhone(p.phone)}
          </a>
        )}
        <LinkButton to={`${home}/contacts/${p.id}`}>
          <MessageCircle className="size-4" /> {tr('Chats and profile')}
        </LinkButton>
        {p.optedOut && <Badge tone="red">{tr('Asked for no messages')}</Badge>}
      </div>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-ink">{tr('Children')}</h3>
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {children.map((c) => (
            <li key={c.id}>
              <Link to={`${home}/education/students/${c.id}`} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 text-sm hover:bg-slate-50">
                <span className="min-w-0 flex-1 truncate font-medium text-ink">
                  {c.name} <span className="font-normal text-slate-500">#{c.number}</span>
                </span>
                {!!c.due && <span className="text-xs font-medium text-amber-700">{tr('{amount} to pay', { amount: feeMoney(c.due, currency) })}</span>}
                <Badge tone={c.consent ? 'green' : c.consent === false ? 'red' : 'amber'}>{c.consent ? tr('Consent given') : c.consent === false ? tr('Consent refused') : tr('Consent missing')}</Badge>
                <StudentBadge status={c.status} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <fieldset disabled={!manage} className="grid gap-4 sm:grid-cols-2">
          {FIELDS.map(([k, label, max]) => (
            <Field key={k} label={tr(label)} htmlFor={`pr-${k}`} error={fieldError(save.error, k)}>
              <Input id={`pr-${k}`} type={k === 'email' ? 'email' : k.endsWith('Phone') ? 'tel' : 'text'} required={k === 'name'} maxLength={max} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </Field>
          ))}
        </fieldset>
        {save.error != null && !known && <Alert>{errorMessage(save.error)}</Alert>}
        {manage && (
          <Actions>
            <Button type="button" variant="secondary" onClick={onClose}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!Object.keys(changes).length}>
              {tr('Save')}
            </Button>
          </Actions>
        )}
      </form>
    </div>
  );
}
