import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ImageOff } from 'lucide-react';
import { useState } from 'react';
import { Badge, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  price: number;
  salePrice: number | null;
  stock: number | null;
  images: string[];
  link: string;
  active: boolean;
  sync: { status: 'pending' | 'processing' | 'synced' | 'error'; error: string | null };
}
export interface ProductList {
  products: Product[];
  total: number;
  all: number;
  categories: string[];
  currency: string;
}
export const UPDATE_KEYS = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled', 'paid'] as const;
export type UpdateKey = (typeof UPDATE_KEYS)[number];
export interface CatalogSettings {
  whatsappConnected: boolean;
  catalog: { id: string; name: string } | null;
  products: number;
  sync: { failed: number; waiting: number; lastAt: string | null; error: string | null };
  storeUrl: string;
  codEnabled: boolean;
  online: 'none' | 'razorpay' | 'link';
  paymentLink: string;
  razorpay: { keyId: string; saved: boolean; webhookUrl: string; webhookSecret: string | null };
  askAddress: boolean;
  updates: Record<UpdateKey, { enabled: boolean; text: string; templateId: string | null }>;
  currency: string;
}

export const ORDER_STATUSES = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const STATUS_LABEL: Record<OrderStatus, string> = { new: 'New', confirmed: 'Confirmed', packed: 'Packed', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' };
const STATUS_TONE: Record<OrderStatus, 'blue' | 'amber' | 'green' | 'gray'> = { new: 'blue', confirmed: 'amber', packed: 'amber', shipped: 'amber', delivered: 'green', cancelled: 'gray' };
export const OrderBadge = ({ status }: { status: OrderStatus }) => <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;

export interface Order {
  id: string;
  number: string;
  contact: { id: string; name: string; phone: string } | null;
  items: { sku: string; name: string; quantity: number; price: number; short: boolean }[];
  currency: string;
  total: number;
  status: OrderStatus;
  customerNote: string;
  address: string;
  trackingUrl: string;
  payment: { method: 'cod' | 'online' | null; status: 'unpaid' | 'paid' | 'refunded'; linkUrl: string | null; paidAt: string | null };
  fromWhatsApp: boolean;
  history: { at: string; text: string; by: string | null }[];
  createdAt: string;
}

export function money(n: number, currency: string): string {
  const f = (min?: number) => new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : undefined, { style: 'currency', currency, ...(min === undefined ? {} : { minimumFractionDigits: min }) }).format(n);
  return Number.isInteger(n) ? f(0) : f();
}

export function useCatalogSettings(enabled = true) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['catalog-settings', workspace.id], queryFn: () => api.get<CatalogSettings>(`/workspaces/${workspace.id}/catalog/settings`), enabled, refetchInterval: (q) => (q.state.data?.sync.waiting ? 15_000 : false) });
}

export function useProducts(params: string, enabled = true) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['products', workspace.id, params], queryFn: () => api.get<ProductList>(`/workspaces/${workspace.id}/catalog/products?${params}`), placeholderData: keepPreviousData, enabled });
}

export function Photo({ src, className }: { src: string | undefined; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className={cn('flex items-center justify-center rounded-lg bg-slate-100 text-slate-400', className)}><ImageOff className="size-4" /></span>;
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className={cn('rounded-lg bg-slate-100 object-cover', className)} />;
}

/** Search and tick products; used in chats, flows and new orders. */
export function ProductPicker({ value, onChange, max = 30, by = 'sku' }: { value: string[]; onChange: (v: string[], products: Product[]) => void; max?: number; by?: 'sku' | 'id' }) {
  const [q, setQ] = useState('');
  const list = useProducts(`limit=100&q=${encodeURIComponent(q)}`);
  return (
    <div>
      <input type="search" aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} className="mb-2 block min-h-9 w-full rounded-lg border border-slate-300 bg-surface px-3 text-sm focus:border-brand-600 focus:outline-none" />
      <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
        {list.data?.products.map((p) => {
          const checked = value.includes(p[by]);
          return (
            <li key={p.id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50">
                <input type="checkbox" checked={checked} disabled={!checked && value.length >= max} onChange={() => onChange(checked ? value.filter((v) => v !== p[by]) : [...value, p[by]], list.data.products)} />
                <Photo src={p.images[0]} className="size-9 shrink-0" />
                <span className="min-w-0 flex-1"><span className="block truncate text-ink">{p.name}</span><span className="block truncate text-xs text-slate-500">{p.sku}{p.sync.status === 'error' && ' · not on WhatsApp'}</span></span>
                <span className="shrink-0 tabular-nums">{money(p.salePrice ?? p.price, list.data.currency)}</span>
              </label>
            </li>
          );
        })}
        {list.data && !list.data.products.length && <li className="px-3 py-6 text-center text-sm text-slate-500">{list.data.all ? 'No product matches.' : 'No products yet. Add them in Catalog.'}</li>}
        {list.isPending && <li className="px-3 py-6 text-center text-sm text-slate-500">Loading…</li>}
      </ul>
      <p className="mt-1 text-xs text-slate-500">{value.length} chosen{max < 100 && `, up to ${max}`}</p>
    </div>
  );
}
