import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Download, Pencil, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Modal } from '../../components/crm';
import { ConfirmDialog, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, Toggle, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { readSpreadsheet, type ParsedFile } from '../../lib/spreadsheet';
import { CatalogSettingsTab } from './CatalogSettingsTab';
import { Photo, money, useCatalogSettings, useProducts, type Product } from './shared';

export function CatalogPage() {
  const { can } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'settings' ? 'settings' : 'products';
  return (
    <>
      <PageHeader title="Catalog" description="Products customers can browse and order inside WhatsApp." />
      {can('catalog:manage') && (
        <div className="mb-6">
          <Tabs label="Catalog" value={tab} onChange={(t) => setParams(t === 'settings' ? { tab: t } : {})} tabs={[{ value: 'products', label: 'Products' }, { value: 'settings', label: 'Settings' }]} />
        </div>
      )}
      {tab === 'settings' && can('catalog:manage') ? <CatalogSettingsTab /> : <Products />}
    </>
  );
}

function SyncBadge({ p, connected }: { p: Product; connected: boolean }) {
  if (!p.active) return <Badge>Hidden</Badge>;
  if (!connected) return <Badge>Not on WhatsApp</Badge>;
  if (p.sync.status === 'error') return <span title={p.sync.error ?? undefined}><Badge tone="red">Needs a fix</Badge></span>;
  if (p.sync.status === 'synced') return <Badge tone="green">On WhatsApp</Badge>;
  return <Badge tone="amber">Being checked by Meta</Badge>;
}

function Products() {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const edit = can('catalog:manage');
  const [params, setParams] = useSearchParams();
  const settings = useCatalogSettings();
  const list = useProducts(params.toString());
  const [open, setOpen] = useState<Product | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const base = `/workspaces/${workspace.id}/catalog`;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['products', workspace.id] });
    void qc.invalidateQueries({ queryKey: ['catalog-settings', workspace.id] });
  };
  const remove = useMutation({ mutationFn: () => api.post<{ deleted: number }>(`${base}/products/delete`, { ids: selected }), onSuccess: (r) => (setSelected([]), setDeleting(false), refresh(), toast.success(`${r.deleted} product(s) deleted.`)) });
  const sync = useMutation({ mutationFn: () => api.post(`${base}/sync`), onSuccess: () => (refresh(), toast.success('Sending all products to Meta. This takes a few minutes.')), onError: toast.error });
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    setParams(p, { replace: true });
  };
  const s = settings.data;
  const page = Number(params.get('page') ?? 1);
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / 50));
  if (list.error) return <LoadError error={list.error} onRetry={() => void list.refetch()} />;
  return (
    <div className="space-y-4">
      {edit && s && (!s.catalog || !s.products || !s.whatsappConnected) && <Wizard whatsapp={s.whatsappConnected} products={s.products} connected={!!s.catalog} onAdd={() => setOpen('new')} onImport={() => setImporting(true)} />}
      {s?.sync.error && <Alert>{s.sync.error}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-full sm:w-56" type="search" aria-label="Search products" placeholder="Search name or SKU" value={params.get('q') ?? ''} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-40" aria-label="Category" value={params.get('category') ?? ''} onChange={(e) => set('category', e.target.value)}>
          <option value="">All categories</option>
          {list.data?.categories.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Select className="w-40" aria-label="Status" value={params.get('status') ?? ''} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any status</option>
          <option value="synced">On WhatsApp</option>
          <option value="error">Needs a fix</option>
          <option value="out">Out of stock</option>
          <option value="hidden">Hidden</option>
        </Select>
        {edit && (
          <div className="ml-auto flex flex-wrap gap-2">
            {s?.catalog && <Button variant="ghost" loading={sync.isPending} onClick={() => sync.mutate()}><RefreshCw className="size-4" /> Sync now</Button>}
            <Button variant="secondary" onClick={() => setImporting(true)}><Upload className="size-4" /> Import</Button>
            <Button onClick={() => setOpen('new')}><Plus className="size-4" /> Add product</Button>
          </div>
        )}
      </div>
      {selected.length > 0 && (
        <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
          <span className="font-medium">{selected.length} selected</span>
          <Button variant="danger" onClick={() => setDeleting(true)}><Trash2 className="size-4" /> Delete</Button>
          <Button variant="ghost" onClick={() => setSelected([])}>Clear</Button>
        </div>
      )}
      <Card className="relative overflow-x-auto">
        {list.isPending ? (
          <Spinner />
        ) : !list.data?.products.length ? (
          <EmptyState title={list.data?.all ? 'No products match' : 'No products yet'}>{list.data?.all ? 'Try clearing the filters.' : 'Add one by hand, or import a CSV or Excel file.'}</EmptyState>
        ) : (
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                {edit && <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Select all" checked={list.data.products.every((p) => selected.includes(p.id))} onChange={(e) => setSelected(e.target.checked ? list.data.products.map((p) => p.id) : [])} /></th>}
                {['Product', 'Category', 'Price', 'Stock', 'WhatsApp'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                {edit && <th className="px-3 py-2"><span className="sr-only">Edit</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.products.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  {edit && <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${p.name}`} checked={selected.includes(p.id)} onChange={() => setSelected(selected.includes(p.id) ? selected.filter((x) => x !== p.id) : [...selected, p.id])} /></td>}
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-3">
                      <Photo src={p.images[0]} className="size-10 shrink-0" />
                      <div className="min-w-0"><p className="max-w-64 truncate font-medium text-ink">{p.name}</p><p className="text-xs text-slate-500">{p.sku}</p></div>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{p.category || '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums">{money(p.salePrice ?? p.price, list.data.currency)}{p.salePrice != null && <s className="ml-1.5 text-xs text-slate-500">{money(p.price, list.data.currency)}</s>}</td>
                  <td className={cn('px-3 py-2 tabular-nums', p.stock === 0 && 'text-red-600')}>{p.stock === null ? 'Not counted' : p.stock === 0 ? 'Out of stock' : p.stock}</td>
                  <td className="px-3 py-2"><SyncBadge p={p} connected={!!s?.catalog} />{p.sync.status === 'error' && <p className="mt-0.5 max-w-56 text-xs text-slate-500">{p.sync.error}</p>}</td>
                  {edit && <td className="px-3 py-2 text-right"><Button variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setOpen(p)}><Pencil className="size-4" /></Button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Previous</Button>
          <span>Page {page} of {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => set('page', String(page + 1))}>Next</Button>
        </div>
      )}
      {open && <ProductForm product={open === 'new' ? null : open} categories={list.data?.categories ?? []} currency={list.data?.currency ?? workspace.currency} onClose={() => setOpen(null)} onSaved={() => (setOpen(null), refresh(), toast.success('Product saved.'))} />}
      {importing && <ImportProducts onClose={() => setImporting(false)} onDone={refresh} />}
      {deleting && (
        <ConfirmDialog title={`Delete ${selected.length} product(s)?`} loading={remove.isPending} onConfirm={() => remove.mutate()} onClose={() => setDeleting(false)}>
          {s?.catalog ? 'They are also removed from your Meta catalog. ' : ''}Past orders keep their product names and prices.
          {remove.error && <div className="mt-3"><Alert>{errorMessage(remove.error)}</Alert></div>}
        </ConfirmDialog>
      )}
    </div>
  );
}

/** "Create your catalog": three steps, each with the button that does it. */
function Wizard({ whatsapp, products, connected, onAdd, onImport }: { whatsapp: boolean; products: number; connected: boolean; onAdd: () => void; onImport: () => void }) {
  const { workspace } = useWorkspace();
  const steps: { done: boolean; title: string; text: string; action: ReactNode }[] = [
    { done: whatsapp, title: 'Connect your WhatsApp number', text: 'Products are shown on this number.', action: <Link to={`/w/${workspace.id}/whatsapp`}><Button variant="secondary">Open WhatsApp</Button></Link> },
    { done: products > 0, title: 'Add your products', text: 'Each one needs a photo, a name and a price.', action: <div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={onAdd}>Add product</Button><Button variant="ghost" onClick={onImport}>Import a file</Button></div> },
    { done: connected, title: 'Connect a Meta catalog', text: 'Meta checks the products and shows them on WhatsApp.', action: <Link to="?tab=settings"><Button variant="secondary">Connect catalog</Button></Link> },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-medium text-ink">Create your catalog</h2>
        <Link to={`/w/${workspace.id}/help`} className="text-sm text-brand-700 hover:underline">Read the guide</Link>
      </div>
      <ol className="mt-4 grid gap-4 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className={cn('rounded-xl border p-4', i === next ? 'border-brand-600' : 'border-slate-200')}>
            <div className="flex items-center gap-2">
              <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium', s.done ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600')}>{s.done ? <Check className="size-3.5" aria-label="Done" /> : i + 1}</span>
              <p className="text-sm font-medium text-ink">{s.title}</p>
            </div>
            <p className="mt-2 text-sm text-slate-500">{s.text}</p>
            {!s.done && <div className="mt-3">{s.action}</div>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function ProductForm({ product, categories, currency, onClose, onSaved }: { product: Product | null; categories: string[]; currency: string; onClose: () => void; onSaved: () => void }) {
  const { workspace } = useWorkspace();
  const base = `/workspaces/${workspace.id}/catalog`;
  const [f, setF] = useState({ sku: product?.sku ?? '', name: product?.name ?? '', description: product?.description ?? '', category: product?.category ?? '', price: product ? String(product.price) : '', salePrice: product?.salePrice != null ? String(product.salePrice) : '', stock: product?.stock != null ? String(product.stock) : '', images: product?.images ?? [], link: product?.link ?? '', active: product?.active ?? true });
  const [url, setUrl] = useState('');
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const urls: string[] = [];
      for (const file of files) urls.push((await api.upload<{ url: string }>(`${base}/images`, file)).url);
      return urls;
    },
    onSuccess: (urls) => setF((x) => ({ ...x, images: [...x.images, ...urls].slice(0, 10) })),
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, sku: f.sku || undefined, price: num(f.price) ?? undefined, salePrice: num(f.salePrice), stock: num(f.stock) };
      return product ? api.put(`${base}/products/${product.id}`, body) : api.post(`${base}/products`, body);
    },
    onSuccess: onSaved,
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal wide title={product ? 'Edit product' : 'Add product'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Photos" htmlFor="p-photo" hint="JPG or PNG, at least 500 × 500 pixels. The first one is shown in chats." error={err('images')}>
          <div className="flex flex-wrap gap-2">
            {f.images.map((src, i) => (
              <span key={src} className="relative">
                <Photo src={src} className="size-20" />
                <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => setF({ ...f, images: f.images.filter((x) => x !== src) })} className="absolute -top-1.5 -right-1.5 rounded-full border border-slate-200 bg-surface p-0.5 shadow-sm"><X className="size-3.5" /></button>
              </span>
            ))}
            {f.images.length < 10 && (
              <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 text-xs text-slate-600 focus-within:border-brand-600 hover:bg-slate-50">
                <Upload className="size-4" /> {upload.isPending ? 'Uploading' : 'Upload'}
                <input id="p-photo" type="file" accept="image/jpeg,image/png" multiple className="sr-only" disabled={upload.isPending} onChange={(e) => (upload.mutate([...(e.target.files ?? [])].slice(0, 10 - f.images.length)), (e.target.value = ''))} />
              </label>
            )}
          </div>
        </Field>
        {upload.error && <Alert>{errorMessage(upload.error)}</Alert>}
        <div className="flex gap-2">
          <Input aria-label="Photo link" placeholder="Or paste a photo link, https://" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button type="button" variant="secondary" disabled={!/^https:\/\/\S+$/.test(url.trim()) || f.images.length >= 10} onClick={() => (setF({ ...f, images: [...new Set([...f.images, url.trim()])] }), setUrl(''))}>Add</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="p-name" error={err('name')}><Input id="p-name" required maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Category" htmlFor="p-cat" error={err('category')}><Input id="p-cat" list="p-cats" maxLength={60} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /><datalist id="p-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></Field>
          <Field label={`Price (${currency})`} htmlFor="p-price" error={err('price')}><Input id="p-price" type="number" min="0" step="any" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label={`Sale price (${currency}, optional)`} htmlFor="p-sale" error={err('salePrice')}><Input id="p-sale" type="number" min="0" step="any" value={f.salePrice} onChange={(e) => setF({ ...f, salePrice: e.target.value })} /></Field>
          <Field label="Stock" htmlFor="p-stock" hint="Leave empty if you do not count it. Orders take from it." error={err('stock')}><Input id="p-stock" type="number" min="0" step="1" value={f.stock} onChange={(e) => setF({ ...f, stock: e.target.value })} /></Field>
          <Field label="SKU" htmlFor="p-sku" hint={product ? 'Cannot be changed: orders and messages point to it.' : 'Your own code. Leave empty to get one.'} error={err('sku')}><Input id="p-sku" disabled={!!product} maxLength={100} value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field>
        </div>
        <Field label="Description" htmlFor="p-desc" error={err('description')}><textarea id="p-desc" rows={3} maxLength={5000} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:outline-none" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Product page (optional)" htmlFor="p-link" error={err('link')}><Input id="p-link" type="url" placeholder="https://" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} /></Field>
        <div className="flex items-center gap-3 text-sm"><Toggle checked={f.active} onChange={(active) => setF({ ...f, active })} label="Available to order" /> Available to order</div>
        {save.error && !['images', 'name', 'category', 'price', 'salePrice', 'stock', 'sku', 'description', 'link'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" loading={save.isPending} disabled={upload.isPending}>Save product</Button></div>
      </form>
    </Modal>
  );
}

const COLUMNS = [
  { key: 'name', label: 'Name', match: /^(product ?)?(name|title)$/i },
  { key: 'price', label: 'Price', match: /^(price|mrp)$/i },
  { key: 'salePrice', label: 'Sale price', match: /sale|offer|discount/i },
  { key: 'sku', label: 'SKU', match: /sku|retailer|^id$|code/i },
  { key: 'category', label: 'Category', match: /categ|type/i },
  { key: 'stock', label: 'Stock', match: /stock|qty|quantity|inventory/i },
  { key: 'images', label: 'Photo links', match: /image|photo|picture/i },
  { key: 'description', label: 'Description', match: /desc/i },
  { key: 'link', label: 'Product page', match: /^(link|url|page)$/i },
] as const;
const SAMPLE = 'data:text/csv;charset=utf-8,' + encodeURIComponent('Name,Price,Sale price,SKU,Category,Stock,Photo links,Description,Link\nMasala tea 250g,199,179,TEA-250,Tea,40,https://example.com/tea.jpg,Strong Assam tea with spices,\n');

function ImportProducts({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const read = useMutation({
    mutationFn: (f: File) => readSpreadsheet(f, 2000),
    onSuccess: (p) => {
      setFile(p);
      const used = new Set<string>();
      setMap(Object.fromEntries(COLUMNS.map((c) => {
        const col = p.columns.find((x) => c.match.test(x.trim()) && !used.has(x)) ?? '';
        used.add(col);
        return [c.key, col];
      })));
    },
  });
  const run = useMutation({
    mutationFn: () => api.post<{ created: number; updated: number; errors: { row: number; message: string }[] }>(`/workspaces/${workspace.id}/catalog/products/import`, { rows: file!.rows.map((r) => Object.fromEntries(COLUMNS.filter((c) => map[c.key]).map((c) => [c.key, r[map[c.key]!]]))) }),
    onSuccess: onDone,
  });
  const r = run.data;
  return (
    <Modal title="Import products" onClose={onClose}>
      {r ? (
        <div className="space-y-4 text-sm">
          <Alert tone="success">{r.created} added, {r.updated} updated.</Alert>
          {r.errors.length > 0 && (
            <div><p className="font-medium text-ink">{r.errors.length} row(s) skipped</p><ul className="mt-1 max-h-48 space-y-1 overflow-y-auto text-slate-600">{r.errors.slice(0, 50).map((e) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul></div>
          )}
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), run.mutate())}>
          <p className="text-sm text-slate-600">CSV or Excel, up to 2,000 rows, headings in the first row. A row with a SKU you already have updates that product.</p>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3.5 text-sm font-medium text-slate-700 focus-within:ring-3 focus-within:ring-brand-600/15 hover:bg-slate-100">
              <Upload className="size-4" /> {file ? 'Choose another file' : 'Choose file'}
              <input type="file" accept=".csv,.xlsx" className="sr-only" onChange={(e) => e.target.files?.[0] && read.mutate(e.target.files[0])} />
            </label>
            <a href={SAMPLE} download="products-sample.csv" className="inline-flex min-h-9 items-center gap-2 px-2 text-sm text-brand-700 hover:underline"><Download className="size-4" /> Sample file</a>
          </div>
          {read.error && <Alert>{errorMessage(read.error)}</Alert>}
          {file && (
            <>
              <p className="text-sm text-slate-600">{file.rows.length} row(s). Match the columns:</p>
              <div className="grid grid-cols-2 gap-3">
                {COLUMNS.map((c) => (
                  <Field key={c.key} label={c.label} htmlFor={`pi-${c.key}`}>
                    <Select id={`pi-${c.key}`} required={c.key === 'name' || c.key === 'price'} value={map[c.key] ?? ''} onChange={(e) => setMap({ ...map, [c.key]: e.target.value })}>
                      <option value="">Not in the file</option>
                      {file.columns.map((x) => <option key={x}>{x}</option>)}
                    </Select>
                  </Field>
                ))}
              </div>
            </>
          )}
          {run.error && <Alert>{errorMessage(run.error)}</Alert>}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!file} loading={run.isPending}>Import</Button></div>
        </form>
      )}
    </Modal>
  );
}
