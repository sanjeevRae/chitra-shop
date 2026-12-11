'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { Product } from '@/data/products';
import MediaPicker from './MediaPicker';

type Props = {};
type Tab = 'list' | 'edit';

const EMPTY_PRODUCT: Product = {
  id: '',
  sku: '',
  brand: '',
  name: '',
  price: 0,
  originalPrice: undefined,
  category: '',
  image: '',
  images: [],
  description: '',
  information: '',
  sizes: [],
  colors: [],
  specifications: [],
  reviews: [],
  rating: 0,
  reviewCount: 0,
  stock: 0,
  tag: undefined,
  linkHref: undefined,
  enabled: undefined,
  featuredOrder: undefined,
  seoTitle: undefined,
  seoDescription: undefined,
  seoKeywords: [],
  ogImage: undefined,
  canonicalPath: undefined,
  cloudinaryAccount: 'products_1',
};


// ---- Bulk CSV import -------------------------------------------------------
type ImportMode = 'create' | 'update' | 'upsert';
type ImportPreviewRow = {
  row: number;
  action: 'create' | 'update';
  productId: string | null;
  name: string;
  price: number | null;
  changedFields: string[];
  priceChange: { from: number; to: number } | null;
};
type ImportSummary = {
  totalRows: number; validRows: number; creates: number; updates: number;
  errorRows: number; created: number; updated: number; failed: number;
};
type ImportPreview = {
  importId: string;
  mode: string;
  summary: ImportSummary;
  rows: ImportPreviewRow[];
  errors: { row: number; message: string }[];
};
type ImportRowResult = { row: number; status: string; productId?: string; message?: string };

const CSV_TEMPLATE = [
  'product_id,name,price,original_price,stock,brand,sku,category,image_url,gallery_urls,description,information,sizes,colors,specifications,tag,enabled,seo_description',
  ',Example Wireless Earbuds,2499,3499,25,SoundCore,EXAMPLE-001,Earbuds,https://example.com/earbuds.jpg,https://example.com/earbuds-2.jpg;https://example.com/earbuds-3.jpg,Short product description.,"Battery and care information.",,,Battery: 30 hours;Bluetooth: 5.3,New,true,Buy wireless earbuds online in Nepal.',
].join('\n');

function csvCell(value: unknown): string {
  let text = String(value ?? '');
  // Spreadsheet formula-injection guard for downloaded reports.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadTextFile(filename: string, text: string, type = 'text/csv') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}


// Server-paginated list (50/page) with a small module-level cache so
// switching admin tabs and back renders instantly (stale-while-
// revalidate). The old version downloaded the whole catalogue
// (~5,249 products, 53 sequential requests) and rendered every row.
interface ListProduct {
  id: string;
  name: string;
  category: string;
  sku: string;
  price: number;
  stock: number;
  image: string;
  cloudinaryAccount: string;
}
interface ListResponse {
  products: ListProduct[];
  total: number;
  page: number;
  totalPages: number;
}
const PER_PAGE = 50;
const CACHE_TTL_MS = 60_000;
const listCache = new Map<string, { data: ListResponse; ts: number }>();
const listCacheKey = (page: number, q: string) => `${page}|${q.trim().toLowerCase()}`;

function money(value?: number) {
  return `Rs. ${Number(value || 0).toFixed(2)}`;
}

function thumb(url: string): string {
  if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
    return url.replace('/upload/', '/upload/w_96,h_96,c_fill,q_auto,f_auto/');
  }
  return url;
}

export default function ProductAdmin() {
  const [tab, setTab] = useState<Tab>('list');
  const [listData, setListData] = useState<ListResponse | null>(null);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [cloudinaryAccount, setCloudinaryAccount] = useState<'products_1' | 'products_2' | 'general'>('products_1');
  const [form, setForm] = useState<Product>(EMPTY_PRODUCT);
  const [galleryImages, setGalleryImages] = useState<string[]>([]);
  const [importMode, setImportMode] = useState<ImportMode>('upsert');
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [importResults, setImportResults] = useState<ImportRowResult[] | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const load = useCallback(async (targetPage: number, q: string, force = false) => {
    const key = listCacheKey(targetPage, q);
    const cached = listCache.get(key);
    if (cached && !force) {
      setListData(cached.data);
      setStatus('');
      if (Date.now() - cached.ts < CACHE_TTL_MS) return;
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
      const data = await response.json().catch(() => ({}));
      if (id !== requestId.current) return;
      if (!response.ok) {
        setStatus(data.error || 'Could not load products.');
        return;
      }
      const fresh = data as ListResponse;
      listCache.set(key, { data: fresh, ts: Date.now() });
      if (listCache.size > 20) {
        const oldest = [...listCache.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
        if (oldest) listCache.delete(oldest[0]);
      }
      setListData(fresh);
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

  useEffect(() => { void load(page, debouncedQuery); }, [load, page, debouncedQuery]);

  // After any mutation: drop cached pages and reload the current view.
  const reload = useCallback(() => {
    listCache.clear();
    void load(page, debouncedQuery, true);
  }, [load, page, debouncedQuery]);

  const items = listData?.products ?? [];
  const totalPages = listData?.totalPages ?? 1;

  const openEditor = useCallback((product: Product | null) => {
    if (product) {
      setForm({ ...product, cloudinaryAccount: product.cloudinaryAccount ?? 'products_1' });
      setCloudinaryAccount(product.cloudinaryAccount ?? 'products_1');
    } else {
      setForm({ ...EMPTY_PRODUCT, id: '', name: '', cloudinaryAccount: 'products_1' });
      setCloudinaryAccount('products_1');
    }
    setEditing(product);
    setTab('edit');
    setStatus('');
  }, []);

  const editProduct = useCallback(async (id: string) => {
    setBusy(true);
    setStatus('Loading product...');
    try {
      const response = await fetch(`/api/admin?action=products&id=${encodeURIComponent(id)}`, {
        credentials: 'include',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.product) {
        setStatus(data.error || 'Could not load this product.');
        return;
      }
      setStatus('');
      openEditor(data.product as Product);
    } catch {
      setStatus('Could not load this product. Check your connection.');
    } finally {
      setBusy(false);
    }
  }, [openEditor]);

  const closeEditor = useCallback(() => {
    setTab('list');
    setEditing(null);
    setForm(EMPTY_PRODUCT);
    setGalleryImages([]);
    setStatus('');
  }, []);

  const handleInput = useCallback(
    (key: keyof Product, value: unknown) => {
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  const handleCloudinaryAccount = useCallback(
    (value: 'products_1' | 'products_2' | 'general') => {
      setCloudinaryAccount(value);
      setForm((prev) => ({ ...prev, cloudinaryAccount: value }));
    },
    []
  );

  const addGalleryImage = useCallback((url: string) => {
    setGalleryImages((prev) => [...prev, url]);
    setForm((prev) => ({ ...prev, images: [...(prev.images ?? []), url] }));
  }, []);

  const removeGalleryImage = useCallback((url: string) => {
    setGalleryImages((prev) => prev.filter((u) => u !== url));
    setForm((prev) => ({ ...prev, images: (prev.images ?? []).filter((u) => u !== url) }));
  }, []);

  useEffect(() => {
    setGalleryImages(form.images ?? []);
  }, [form.images]);

  const saveProduct = useCallback(async () => {
    if (!form.name?.trim()) {
      setStatus('Product name is required.');
      return;
    }
    setBusy(true);
    setStatus('Saving...');
    try {
      const response = await fetch('/api/admin?action=products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
        credentials: 'include',
      });
      const data = await response.json();
      if (!response.ok) {
        setStatus(data.error || 'Save failed.');
        setBusy(false);
        return;
      }
      setStatus('Saved.');
      setBusy(false);
      reload();
      setTab('list');
      setEditing(null);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Save failed.');
      setBusy(false);
    }
  }, [form, reload]);

  const deleteProduct = useCallback(async (id: string) => {
    setBusy(true);
    try {
      const response = await fetch(`/api/admin?action=products&id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await response.json();
      if (!response.ok) {
        setStatus(data.error || 'Delete failed.');
        setBusy(false);
        return;
      }
      setBusy(false);
      reload();
      if (editing?.id === id) closeEditor();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Delete failed.');
      setBusy(false);
    }
  }, [reload, editing, closeEditor]);

  const handleCsvFile = useCallback(async (file: File) => {
    setImportBusy(true);
    setImportPreview(null);
    setImportResults(null);
    setImportProgress('Checking CSV...');
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('mode', importMode);
      const response = await fetch('/api/admin/products-import?phase=validate', {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setStatus(data.error || 'CSV check failed.');
        return;
      }
      setImportPreview(data as ImportPreview);
      setStatus('');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'CSV check failed.');
    } finally {
      setImportBusy(false);
      setImportProgress('');
    }
  }, [importMode]);

  const runImport = useCallback(async () => {
    if (!importPreview) return;
    setImportBusy(true);
    setImportProgress('Importing...');
    try {
      for (let guard = 0; guard < 25; guard += 1) {
        const response = await fetch('/api/admin/products-import?phase=commit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ importId: importPreview.importId }),
          credentials: 'include',
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          setStatus(data.error || 'Import failed.');
          return;
        }
        if (Array.isArray(data.results)) setImportResults(data.results as ImportRowResult[]);
        if (data.done) {
          const s = data.summary as ImportSummary;
          setStatus(`Import finished: ${s.created} created, ${s.updated} updated, ${s.failed} failed.`);
          setImportPreview(null);
          reload();
          return;
        }
        setImportProgress(`Importing... ${data.processed} of ${data.total} rows`);
      }
      setStatus('Import is taking too long — check the product list, then try again.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImportBusy(false);
      setImportProgress('');
    }
  }, [importPreview, reload]);

  const downloadFailedRows = useCallback(() => {
    const lines: string[] = ['row,product_id,status,message'];
    for (const e of importPreview?.errors ?? []) {
      lines.push([e.row, '', 'invalid', e.message].map(csvCell).join(','));
    }
    for (const r of importResults ?? []) {
      if (r.status === 'failed') {
        lines.push([r.row, r.productId ?? '', 'failed', r.message ?? ''].map(csvCell).join(','));
      }
    }
    downloadTextFile('product-import-failed-rows.csv', lines.join('\n'));
  }, [importPreview, importResults]);

  return (
    <section className="border border-[#e0dbd4] bg-white shadow-[0_18px_50px_rgba(0,0,0,0.06)]">
      {tab === 'list' && (
        <>
          <div className="border-b border-[#eee8e1] p-5 md:p-7">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#8f1f35]">
                  Product Admin (Inventory)
                </p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">Manage Products</h1>
                <p className="mt-2 text-sm text-[#666]">
                  Create, edit, and delete products. Images upload to Cloudinary
                  (products_1 / products_2 / general).
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => openEditor(null)}
                  className="bg-[#111] px-5 py-2.5 text-sm font-semibold text-white rounded hover:bg-[#333]"
                >
                  + Add Product
                </button>
                <button
                  type="button"
                  onClick={() => reload()}
                  className="border border-[#ded8d0] px-4 py-2.5 text-sm font-semibold hover:bg-[#faf8f5]"
                >
                  Refresh
                </button>
                <select
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value as ImportMode)}
                  disabled={importBusy}
                  title="Create only: every row is a new product. Update only: every row must name an existing product_id. Create + update: blank product_id creates, existing product_id updates."
                  className="h-[42px] border border-[#ded8d0] bg-white px-3 text-sm font-semibold"
                >
                  <option value="upsert">CSV: create + update</option>
                  <option value="create">CSV: create only</option>
                  <option value="update">CSV: update only</option>
                </select>
                <button
                  type="button"
                  onClick={() => csvInputRef.current?.click()}
                  disabled={importBusy}
                  className="bg-[#8f1f35] px-5 py-2.5 text-sm font-semibold text-white rounded hover:bg-[#741829] disabled:opacity-50"
                >
                  Upload CSV
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile('product-import-template.csv', CSV_TEMPLATE)}
                  className="border border-[#ded8d0] px-4 py-2.5 text-sm font-semibold hover:bg-[#faf8f5]"
                >
                  Template
                </button>
                <input
                  ref={csvInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleCsvFile(file);
                  }}
                />
                <Link
                  href="/admin"
                  className="border border-[#ded8d0] px-4 py-2 text-sm font-semibold hover:border-[#111]"
                >
                  Back to admin
                </Link>
              </div>
            </div>
          </div>

          {(importPreview || importResults || importProgress) && (
            <div className="border-b border-[#eee8e1] bg-[#fbfaf8] p-5 md:p-7">
              <h2 className="text-lg font-semibold">CSV product import</h2>
              <p className="mt-1 text-sm text-[#666]">
                Blank cells never overwrite existing product data. Use <code>__CLEAR__</code> in a cell to clear that
                field. Ratings and reviews are never changed by an import. The preview expires after 30 minutes.
              </p>
              {importProgress && <p className="mt-3 text-sm font-semibold">{importProgress}</p>}
              {importPreview && (
                <>
                  <p className="mt-3 text-sm">
                    <strong>{importPreview.summary.validRows}</strong> rows ready:{' '}
                    <strong>{importPreview.summary.creates}</strong> new products,{' '}
                    <strong>{importPreview.summary.updates}</strong> updates,{' '}
                    <strong>{importPreview.summary.errorRows}</strong> rows with errors (skipped).
                  </p>
                  {importPreview.rows.length > 0 && (
                    <div className="mt-3 max-h-72 overflow-auto border border-[#eee8e1] bg-white">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#111] text-white">
                          <tr>
                            <th className="px-3 py-2">Row</th>
                            <th className="px-3 py-2">Action</th>
                            <th className="px-3 py-2">Product</th>
                            <th className="px-3 py-2">Price</th>
                            <th className="px-3 py-2">Changes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {importPreview.rows.map((r) => (
                            <tr key={r.row} className="border-t border-[#f0ebe4]">
                              <td className="px-3 py-2">{r.row}</td>
                              <td className="px-3 py-2 font-semibold">{r.action === 'create' ? 'NEW' : 'UPDATE'}</td>
                              <td className="px-3 py-2">{r.name}{r.productId ? ` (#${r.productId})` : ''}</td>
                              <td className="px-3 py-2">
                                {r.priceChange
                                  ? <span className="font-semibold text-[#8f1f35]">Rs. {r.priceChange.from} → Rs. {r.priceChange.to}</span>
                                  : r.price != null ? `Rs. ${r.price}` : '—'}
                              </td>
                              <td className="px-3 py-2">{r.changedFields.length ? r.changedFields.join(', ') : 'no changes'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {importPreview.rows.length < importPreview.summary.validRows && (
                    <p className="mt-2 text-xs text-[#666]">Showing the first {importPreview.rows.length} of {importPreview.summary.validRows} ready rows.</p>
                  )}
                  {importPreview.errors.length > 0 && (
                    <div className="mt-3 max-h-48 overflow-auto border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                      {importPreview.errors.map((e) => (
                        <p key={e.row}>Row {e.row}: {e.message}</p>
                      ))}
                    </div>
                  )}
                  <div className="mt-4 flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => void runImport()}
                      disabled={importBusy || importPreview.summary.validRows === 0}
                      className="bg-[#111] px-5 py-2.5 text-sm font-semibold text-white rounded hover:bg-[#333] disabled:opacity-50"
                    >
                      Import {importPreview.summary.validRows} products
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportPreview(null)}
                      disabled={importBusy}
                      className="border border-[#ded8d0] px-4 py-2.5 text-sm font-semibold hover:bg-white"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )}
              {importResults && (
                <div className="mt-3">
                  <p className="text-sm">
                    Results: <strong>{importResults.filter((r) => r.status === 'created').length}</strong> created,{' '}
                    <strong>{importResults.filter((r) => r.status === 'updated').length}</strong> updated,{' '}
                    <strong>{importResults.filter((r) => r.status === 'failed').length}</strong> failed.
                  </p>
                  {importResults.some((r) => r.status === 'failed') && (
                    <>
                      <div className="mt-2 max-h-48 overflow-auto border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                        {importResults.filter((r) => r.status === 'failed').map((r) => (
                          <p key={r.row}>Row {r.row}{r.productId ? ` (#${r.productId})` : ''}: {r.message}</p>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={downloadFailedRows}
                        className="mt-3 border border-[#ded8d0] px-4 py-2 text-sm font-semibold hover:bg-white"
                      >
                        Download failed rows
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="p-5 md:p-7">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name, ID, SKU, brand, category..."
                className="h-11 w-full border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111] sm:max-w-md"
              />
              <p className="text-sm text-[#666]">{status || (listData ? `${listData.total} products · page ${listData.page} of ${totalPages}${refreshing ? ' · updating...' : ''}` : '')}</p>
            </div>

            <div className="overflow-x-auto border border-[#eee8e1]">
              <table className="min-w-[1100px] w-full border-collapse text-left text-sm">
                <thead className="bg-[#111] text-white">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Image</th>
                    <th className="px-4 py-3 font-semibold">Title</th>
                    <th className="px-4 py-3 font-semibold">Category</th>
                    <th className="px-4 py-3 font-semibold">Cloudinary</th>
                    <th className="px-4 py-3 font-semibold">Cost</th>
                    <th className="px-4 py-3 font-semibold">Qty</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((product) => {
                    const stock = Number(product.stock || 0);
                    const acct = product.cloudinaryAccount || 'general';
                    return (
                      <tr key={product.id} className="border-b border-[#eee8e1] last:border-b-0 hover:bg-[#faf8f5]">
                        <td className="px-4 py-3">
                          {product.image ? (
                            <img src={thumb(product.image)} alt="" width={48} height={48} loading="lazy" className="h-12 w-12 bg-[#eee9e2] object-cover rounded" />
                          ) : (
                            <span className="flex h-12 w-12 items-center justify-center bg-[#eee9e2] text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777] rounded">
                              No image
                            </span>
                          )}
                        </td>
                        <td className="max-w-[240px] px-4 py-3">
                          <p className="font-semibold text-[#111]">{product.name}</p>
                          <p className="mt-1 text-xs text-[#777]">ID: {product.id}</p>
                          {product.sku && <p className="text-xs text-[#777]">SKU: {product.sku}</p>}
                        </td>
                        <td className="px-4 py-3">{product.category}</td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-1 text-xs font-bold rounded-full border ${acct === 'products_1' ? 'bg-[#dcfce7] text-[#166534] border-[#86efac]' : acct === 'products_2' ? 'bg-[#dbeafe] text-[#1d4ed8] border-[#93c5fd]' : 'bg-[#fef3c7] text-[#92400e] border-[#fcd34d]'}`}>
                            {acct}
                          </span>
                        </td>
                        <td className="px-4 py-3">{money(product.price)}</td>
                        <td className="px-4 py-3">{stock}</td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-1 text-xs font-semibold ${stock > 5 ? 'bg-[#dcfce7] text-[#166534]' : stock > 0 ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#fee2e2] text-[#991b1b]'}`}>
                            {stock > 5 ? 'Active' : stock > 0 ? 'Low stock' : 'Out'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void editProduct(product.id)}
                            className="text-xs font-semibold text-[#111] underline underline-offset-4 hover:text-[#8f1f35] mr-3"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteProduct(product.id)}
                            className="text-xs font-semibold text-[#8f1f35] hover:text-[#991b1b] underline underline-offset-4"
                          >
                            {busy ? 'Deleting\u2026' : 'Delete'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {items.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-[#777]">
                        No products found.
                      </td>
                    </tr>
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
        </>
      )}
      {tab === 'edit' && (
        <>
          <div className="border-b border-[#eee8e1] p-5 md:p-7">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#8f1f35]">
                  Product Editor
                </p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">
                  {editing ? 'Edit Product' : 'Add New Product'}
                </h1>
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={closeEditor}
                  className="border border-[#ded8d0] px-4 py-2.5 text-sm font-semibold hover:bg-[#faf8f5]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveProduct}
                  disabled={busy}
                  className="bg-[#111] px-5 py-2.5 text-sm font-semibold text-white rounded hover:bg-[#333] disabled:opacity-60"
                >
                  {busy ? 'Saving\u2026' : 'Save Product'}
                </button>
              </div>
            </div>
          </div>

          {status && (
            <div className="p-4 md:p-7 bg-[#fdf2f2] border border-[#fee2e2] text-[#991b1b] text-sm">
              {status}
            </div>
          )}

          <div className="p-5 md:p-7 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="col-span-1 md:col-span-2">
                <label className="block text-sm font-medium mb-1 text-[#333]">Product Name *</label>
                <input
                  value={form.name}
                  onChange={(e) => handleInput('name', e.target.value)}
                  placeholder="e.g. Meta Quest 2 VR Headset"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">SKU</label>
                <input
                  value={form.sku ?? ''}
                  onChange={(e) => handleInput('sku', e.target.value)}
                  placeholder="e.g. MQ2-001"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Brand</label>
                <input
                  value={form.brand ?? ''}
                  onChange={(e) => handleInput('brand', e.target.value)}
                  placeholder="e.g. Meta"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Category</label>
                <input
                  value={form.category}
                  onChange={(e) => handleInput('category', e.target.value)}
                  placeholder="e.g. Electronics"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Price</label>
                <input
                  type="number"
                  step="0.01"
                  value={form.price ?? 0}
                  onChange={(e) => handleInput('price', Number(e.target.value) || 0)}
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Original Price</label>
                <input
                  type="number"
                  step="0.01"
                  value={form.originalPrice ?? 0}
                  onChange={(e) => handleInput('originalPrice', e.target.value ? Number(e.target.value) : undefined)}
                  placeholder="0.00"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Stock</label>
                <input
                  type="number"
                  value={form.stock ?? 0}
                  onChange={(e) => handleInput('stock', Number(e.target.value) || 0)}
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Sizes (comma-separated)</label>
                <input
                  value={form.sizes?.join(', ') ?? ''}
                  onChange={(e) =>
                    handleInput(
                      'sizes',
                      e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                    )
                  }
                  placeholder="XS, S, M, L, XL"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>
              <div className="col-span-1 md:col-span-2">
                <label className="block text-sm font-medium mb-1 text-[#333]">Description</label>
                <textarea
                  value={form.description}
                  onChange={(e) => handleInput('description', e.target.value)}
                  rows={3}
                  className="w-full h-32 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>

              <div className="col-span-1 md:col-span-2">
                <label className="block text-sm font-medium mb-1 text-[#333]">Information / Details</label>
                <textarea
                  value={form.information ?? ''}
                  onChange={(e) => handleInput('information', e.target.value)}
                  rows={2}
                  className="w-full h-24 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>
            </div>
            <div className="border border-[#e0dbd4] rounded p-4 bg-[#faf8f5]">
              <div className="flex items-center justify-between gap-4 mb-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#8f1f35]">
                    Cloudinary Account
                  </p>
                  <p className="text-sm text-[#666]">Images for this product upload to this account.</p>
                </div>
                <select
                  value={cloudinaryAccount}
                  onChange={(e) => handleCloudinaryAccount(e.target.value as any)}
                  className="border rounded px-3 py-2 bg-white text-sm font-medium">
                  <option value="products_1">products_1 (gntooplg) \u2014 Primary product images</option>
                  <option value="products_2">products_2 (wd55wmrq) \u2014 Secondary product images</option>
                  <option value="general">general (fsyjkhhl) \u2014 Banners / general</option>
                </select>
              </div>

              <div className="grid gap-4">
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[#333]">Main Image</label>
                  <MediaPicker
                    label="Main product image"
                    value={form.image}
                    folder="products"
                    account={cloudinaryAccount}
                    onChange={(url) => handleInput('image', url)}
                    helper="Uploads to the selected Cloudinary account."
                  />
                </div>

                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[#333]">Gallery Images</label>
                  <div className="grid gap-3">
                    {galleryImages.map((url, idx) => (
                      <div key={idx} className="relative group">
                        <img
                          src={url}
                          alt=""
                          className="h-24 w-24 object-cover rounded border border-[#ded8d0]"
                        />
                        <button
                          type="button"
                          onClick={() => removeGalleryImage(url)}
                          className="absolute -top-2 -right-2 bg-[#fee2e2] text-[#991b1b] text-xs font-bold rounded-full p-1 hover:bg-[#991b1b] hover:text-white"
                          aria-label="Remove gallery image"
                        >
                          \u00d7
                        </button>
                      </div>
                    ))}
                    <MediaPicker
                      label="Add gallery image"
                      value=""
                      folder="products/gallery"
                      account={cloudinaryAccount}
                      onChange={addGalleryImage}
                      helper="Additional product images."
                    />
                  </div>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">SEO Title</label>
                <input
                  value={form.seoTitle ?? ''}
                  onChange={(e) => handleInput('seoTitle', e.target.value || undefined)}
                  placeholder="Meta title"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">SEO Description</label>
                <input
                  value={form.seoDescription ?? ''}
                  onChange={(e) => handleInput('seoDescription', e.target.value || undefined)}
                  placeholder="Meta description"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Link Href</label>
                <input
                  value={form.linkHref ?? ''}
                  onChange={(e) => handleInput('linkHref', e.target.value || undefined)}
                  placeholder="/product/xxx"
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 text-[#333]">Tag</label>
                <input
                  value={form.tag ?? ''}
                  onChange={(e) => handleInput('tag', e.target.value || undefined)}
                  placeholder="Best Seller, New, etc."
                  className="w-full h-11 border border-[#ded8d0] bg-[#fbfaf8] px-4 text-sm outline-none focus:border-[#111]"
                />
              </div>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={form.enabled ?? true}
                onChange={(e) => handleInput('enabled', e.target.checked)}
                className="rounded border-[#ded8d0] text-[#111] focus:ring-[#111]"
              />
              <label className="text-sm font-medium text-[#333]">
                Enabled (visible on storefront)
              </label>
            </div>
          </div>
        </>
      )}
    </section>
  );
}