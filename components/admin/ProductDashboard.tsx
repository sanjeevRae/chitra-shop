'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import ProductPrice from '@/components/ProductPrice';

// Server-paginated inventory table. The old version downloaded the whole
// catalogue (~5,249 full products, 11 sequential requests) and rendered
// every row, which made the tab slow and crash-prone; its localStorage
// cache silently failed on quota. Now: one 50-row page per request,
// server-side search, server-computed stats, and a small module-level
// cache so switching tabs and back renders instantly (stale-while-
// revalidate) instead of reloading from zero.

interface TableProduct {
  id: string;
  name: string;
  category: string;
  brand: string;
  sku: string;
  price: number;
  originalPrice?: number;
  stock: number;
  rating: number;
  sizes: string[];
  image: string;
  enabled: boolean;
}

interface TableStats {
  totalProducts: number;
  totalStock: number;
  inventoryValue: number;
  lowStock: number;
  cachedAt: string;
}

interface TableResponse {
  products: TableProduct[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
  stats: TableStats;
}

const PER_PAGE = 50;
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { data: TableResponse; ts: number }>();

function cacheKey(page: number, q: string) {
  return `${page}|${q.trim().toLowerCase()}`;
}

function thumb(url: string): string {
  // Cloudinary thumbnail transform so 50 rows don't pull full-size images.
  if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
    return url.replace('/upload/', '/upload/w_112,h_112,c_fill,q_auto,f_auto/');
  }
  return url;
}

export default function ProductDashboard() {
  const [data, setData] = useState<TableResponse | null>(null);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [status, setStatus] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const load = useCallback(async (targetPage: number, q: string, force = false) => {
    const key = cacheKey(targetPage, q);
    const cached = cache.get(key);
    if (cached && !force) {
      setData(cached.data);
      setStatus('');
      if (Date.now() - cached.ts < CACHE_TTL_MS) return;
      // Stale: show instantly, revalidate in background below.
    }
    const id = ++requestId.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRefreshing(true);
    if (!cached) setStatus('Loading products...');
    try {
      const params = new URLSearchParams({
        action: 'products-table',
        page: String(targetPage),
        perPage: String(PER_PAGE),
      });
      if (q.trim()) params.set('q', q.trim());
      const response = await fetch(`/api/admin?${params}`, {
        credentials: 'include',
        signal: controller.signal,
      });
      const json = await response.json().catch(() => ({}));
      if (id !== requestId.current) return; // superseded by a newer request
      if (!response.ok) {
        setStatus(json.error || 'Could not load products.');
        return;
      }
      const fresh = json as TableResponse;
      cache.set(key, { data: fresh, ts: Date.now() });
      if (cache.size > 20) {
        const oldest = [...cache.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
        if (oldest) cache.delete(oldest[0]);
      }
      setData(fresh);
      setStatus('');
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (id === requestId.current && !cached) {
        setStatus('Could not load products. Check your connection and refresh.');
      }
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(page, debouncedQuery);
  }, [load, page, debouncedQuery]);

  const stats = data?.stats;
  const products = data?.products ?? [];
  const totalPages = data?.totalPages ?? 1;

  return (
    <section className="border border-[#e0dbd4] bg-white shadow-[0_18px_50px_rgba(0,0,0,0.06)]">
      <div className="border-b border-[#eee8e1] p-5 md:p-7">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#8f1f35]">Products dashboard</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight">All product inventory</h1>
            <p className="mt-2 text-sm text-[#666]">Table view for image, title, category, cost, quantity, rating, and status.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => { cache.clear(); void load(page, debouncedQuery, true); }}
              className="border border-[#ded8d0] px-4 py-2 text-sm font-semibold hover:border-[#111]"
            >
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
            <Link href="/admin" className="border border-[#ded8d0] px-4 py-2 text-sm font-semibold hover:border-[#111]">Back to admin</Link>
            <Link href="/main-product" className="bg-[#111] px-4 py-2 text-sm font-semibold text-white">View shop</Link>
          </div>
        </div>

        <div className="mt-6 grid gap-3 md:grid-cols-4">
          <div className="border border-[#eee8e1] bg-[#faf8f5] p-4"><p className="text-2xl font-semibold">{stats ? stats.totalProducts : '…'}</p><p className="text-xs uppercase tracking-[0.14em] text-[#777]">Products</p></div>
          <div className="border border-[#eee8e1] bg-[#faf8f5] p-4"><p className="text-2xl font-semibold">{stats ? stats.totalStock : '…'}</p><p className="text-xs uppercase tracking-[0.14em] text-[#777]">Total stock</p></div>
          <div className="border border-[#eee8e1] bg-[#faf8f5] p-4"><p className="text-2xl font-semibold">{stats ? `Rs. ${stats.inventoryValue.toFixed(2)}` : '…'}</p><p className="text-xs uppercase tracking-[0.14em] text-[#777]">Inventory value</p></div>
          <div className="border border-[#eee8e1] bg-[#faf8f5] p-4"><p className="text-2xl font-semibold">{stats ? stats.lowStock : '…'}</p><p className="text-xs uppercase tracking-[0.14em] text-[#777]">Low stock</p></div>
        </div>
      </div>

      <div className="p-5 md:p-7">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by name, ID, SKU, brand, category..." className="h-11 w-full border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111] sm:max-w-md" />
          <p className="text-sm text-[#666]">
            {status || (data ? `${data.total} products · page ${data.page} of ${totalPages}${refreshing ? ' · updating...' : ''}` : '')}
          </p>
        </div>

        <div className="overflow-x-auto border border-[#eee8e1]">
          <table className="min-w-[980px] w-full border-collapse text-left text-sm">
            <thead className="bg-[#111] text-white">
              <tr>
                <th className="px-4 py-3 font-semibold">Image</th>
                <th className="px-4 py-3 font-semibold">Title</th>
                <th className="px-4 py-3 font-semibold">Category</th>
                <th className="px-4 py-3 font-semibold">Cost</th>
                <th className="px-4 py-3 font-semibold">Quantity</th>
                <th className="px-4 py-3 font-semibold">Rating</th>
                <th className="px-4 py-3 font-semibold">Sizes</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Link</th>
              </tr>
            </thead>
            <tbody>
              {products.map(product => {
                const stock = Number(product.stock || 0);
                return (
                  <tr key={product.id} className="border-b border-[#eee8e1] last:border-b-0 hover:bg-[#faf8f5]">
                    <td className="px-4 py-3">
                      {product.image ? (
                        <img src={thumb(product.image)} alt="" width={56} height={56} loading="lazy" className="h-14 w-14 bg-[#eee9e2] object-cover" />
                      ) : (
                        <span className="flex h-14 w-14 items-center justify-center bg-[#eee9e2] text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777]">No image</span>
                      )}
                    </td>
                    <td className="max-w-[260px] px-4 py-3"><p className="font-semibold text-[#111]">{product.name}</p><p className="mt-1 text-xs text-[#777]">ID: {product.id}</p></td>
                    <td className="px-4 py-3">{product.category}</td>
                    <td className="px-4 py-3"><ProductPrice price={product.price} originalPrice={product.originalPrice} size="sm" /></td>
                    <td className="px-4 py-3">{stock}</td>
                    <td className="px-4 py-3">{Number(product.rating || 0).toFixed(1)}</td>
                    <td className="px-4 py-3">{product.sizes?.join(', ') || '-'}</td>
                    <td className="px-4 py-3"><span className={`px-2 py-1 text-xs font-semibold ${stock > 5 ? 'bg-[#dcfce7] text-[#166534]' : stock > 0 ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#fee2e2] text-[#991b1b]'}`}>{stock > 5 ? 'Active' : stock > 0 ? 'Low stock' : 'Out'}</span></td>
                    <td className="px-4 py-3"><Link href={`/product/${product.id}`} className="font-semibold underline underline-offset-4">Open</Link></td>
                  </tr>
                );
              })}
              {products.length === 0 && (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-[#777]">{status || 'No products found.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex items-center justify-between">
          <button
            type="button"
            disabled={page <= 1 || refreshing}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            className="border border-[#ded8d0] px-4 py-2 text-sm font-semibold hover:border-[#111] disabled:opacity-40"
          >
            Previous
          </button>
          <p className="text-sm text-[#666]">Page {page} of {totalPages}</p>
          <button
            type="button"
            disabled={page >= totalPages || refreshing}
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            className="border border-[#ded8d0] px-4 py-2 text-sm font-semibold hover:border-[#111] disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
