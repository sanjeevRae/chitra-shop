'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { adminCacheGet, adminCacheSet } from '@/lib/admin-cache';

type Promo = {
  id: number | string;
  code: string;
  discount: number | string;
  discount_type: string | null;
  type: string | null;
  created_at: string | null;
  expire: string | null;
  status?: 'unexpired' | 'expired' | 'no-expiry';
  minOrder?: number | null;
  maxUses?: number | null;
  usedCount?: number;
};

type Category = { id: string; name: string };
type PickedProduct = { id: string; name: string };
type ScopeKind = 'all' | 'category' | 'items';

const GEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateCode(): string {
  const values = new Uint32Array(8);
  crypto.getRandomValues(values);
  return Array.from(values, (v) => GEN_ALPHABET[v % GEN_ALPHABET.length]).join('');
}

function scopeLabel(promo: Promo, categories: Category[]): string {
  // `type` may carry '|min:…' / '|max:…' segments after the scope segment.
  const type = String(promo.type ?? 'all').split('|')[0];
  if (type.startsWith('category:')) {
    const id = type.slice('category:'.length);
    const cat = categories.find((c) => c.id === id);
    return cat ? `Category: ${cat.name}` : 'Category (removed)';
  }
  if (type.startsWith('items:')) {
    const count = type.slice('items:'.length).split(',').filter(Boolean).length;
    return `${count} selected product${count === 1 ? '' : 's'}`;
  }
  return 'All products';
}

function discountLabel(promo: Promo): string {
  const value = Number(promo.discount);
  return promo.discount_type === 'percent' ? `${value}% off` : `Rs. ${value} off`;
}

function statusLabel(promo: Promo): string {
  if (promo.status === 'expired') return 'Expired';
  if (promo.status === 'no-expiry') return 'No expiry';
  return 'Unexpired';
}

export default function PromoAdmin() {
  const [promos, setPromos] = useState<Promo[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState('Loading promo codes...');
  const [busy, setBusy] = useState(false);

  const [code, setCode] = useState('');
  const [discount, setDiscount] = useState('');
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('percent');
  const [scopeKind, setScopeKind] = useState<ScopeKind>('all');
  const [categoryId, setCategoryId] = useState('');
  const [picked, setPicked] = useState<PickedProduct[]>([]);
  const [minOrder, setMinOrder] = useState('');
  const [maxUses, setMaxUses] = useState('');
  const [expire, setExpire] = useState('');
  const [formError, setFormError] = useState('');

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PickedProduct[]>([]);
  const [searching, setSearching] = useState(false);
  const requestRef = useRef(0);

  const [pendingDelete, setPendingDelete] = useState<Promo | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    const cached = adminCacheGet<{ promos: Promo[]; categories: Category[] }>('promos');
    if (cached && !force) {
      setPromos(cached.data.promos);
      setCategories(cached.data.categories);
      setStatus('');
      if (cached.fresh) return;
    }
    const [promoRes, catRes] = await Promise.all([
      fetch('/api/admin?action=promo-codes', { credentials: 'include' }),
      fetch('/api/admin?action=cms&path=categories', { credentials: 'include' }),
    ]);
    const promoData = await promoRes.json().catch(() => ({}));
    if (!promoRes.ok) {
      setStatus(promoData.error || 'Could not load promo codes.');
      return;
    }
    const nextPromos: Promo[] = Array.isArray(promoData.promos) ? promoData.promos : [];
    setPromos(nextPromos);
    const catData = await catRes.json().catch(() => ({}));
    let nextCategories: Category[] = cached?.data.categories ?? [];
    if (catRes.ok && Array.isArray(catData.items)) {
      nextCategories = catData.items.map((c: Category) => ({ id: String(c.id), name: String(c.name) }));
      setCategories(nextCategories);
    }
    adminCacheSet('promos', { promos: nextPromos, categories: nextCategories });
    setStatus('');
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Product search (debounced) for the "specific products" scope.
  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) { setResults([]); return; }
    const timer = setTimeout(async () => {
      setSearching(true);
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      try {
        const res = await fetch(`/api/admin/product-lookup?search=${encodeURIComponent(term)}&limit=12`, { credentials: 'include' });
        const data = await res.json().catch(() => ({}));
        if (requestRef.current !== requestId) return;
        setResults(Array.isArray(data.products) ? data.products.map((p: PickedProduct) => ({ id: String(p.id), name: String(p.name) })) : []);
      } catch {
        if (requestRef.current === requestId) setResults([]);
      } finally {
        if (requestRef.current === requestId) setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const create = useCallback(async () => {
    setFormError('');
    if (!discount.trim()) { setFormError('Enter a discount amount.'); return; }
    if (scopeKind === 'category' && !categoryId) { setFormError('Choose a category.'); return; }
    if (scopeKind === 'items' && picked.length === 0) { setFormError('Pick at least one product.'); return; }
    setBusy(true);
    try {
      const scope = scopeKind === 'all'
        ? { kind: 'all' }
        : scopeKind === 'category'
          ? { kind: 'category', categoryId }
          : { kind: 'items', productIds: picked.map((p) => p.id) };
      const response = await fetch('/api/admin?action=promo-codes', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          code: code.trim() || undefined,
          discount: discount.trim(),
          discountType,
          scope,
          minOrder: minOrder.trim() || undefined,
          maxUses: maxUses.trim() || undefined,
          expire: expire || null,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setFormError(data.error || 'Could not create the promo code.');
        return;
      }
      setStatus(`Promo code ${data.promo?.code ?? ''} created.`);
      setCode('');
      setDiscount('');
      setPicked([]);
      setMinOrder('');
      setMaxUses('');
      setExpire('');
      setQuery('');
      await load(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not create the promo code.');
    } finally {
      setBusy(false);
    }
  }, [code, discount, discountType, scopeKind, categoryId, picked, minOrder, maxUses, expire, load]);

  const remove = useCallback(async (promo: Promo) => {
    setBusy(true);
    try {
      const response = await fetch(`/api/admin?action=promo-codes&id=${encodeURIComponent(String(promo.id))}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setStatus(data.error || 'Could not delete the promo code.');
        return;
      }
      setStatus(`Promo code ${promo.code} deleted.`);
      setPendingDelete(null);
      await load(true);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not delete the promo code.');
    } finally {
      setBusy(false);
    }
  }, [load]);

  const copyCode = useCallback(async (promo: Promo) => {
    try {
      await navigator.clipboard.writeText(promo.code);
      setCopiedId(String(promo.id));
      setTimeout(() => setCopiedId(null), 1500);
    } catch { /* clipboard unavailable */ }
  }, []);

  const inputCls = 'h-11 w-full border border-[#ded8d0] bg-[#fbfaf8] px-3 text-sm outline-none focus:border-[#111]';

  return (
    <section className="border border-[#e0dbd4] bg-white shadow-[0_18px_50px_rgba(0,0,0,0.06)]">
      <div className="border-b border-[#eee8e1] p-5 md:p-7">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#8f1f35]">Promo codes</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Promo code</h1>
        <p className="mt-2 text-sm text-[#666]">Create and remove discount codes stored in the promo_code table.</p>
        <p className="mt-3 border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          Live at checkout: customers can apply these codes in the cart. Each account can use a code only once,
          and a cancelled order does not give the use back.
        </p>
      </div>

      <div className="grid gap-8 p-5 md:p-7 lg:grid-cols-[380px_1fr]">
        <form
          onSubmit={(e) => { e.preventDefault(); void create(); }}
          className="space-y-4"
        >
          <h2 className="text-lg font-semibold">Create a code</h2>
          <div>
            <label className="mb-1 block text-sm font-semibold">Promo code</label>
            <div className="flex gap-2">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="Leave blank to auto-generate"
                maxLength={32}
                className={inputCls}
              />
              <button
                type="button"
                onClick={() => setCode(generateCode())}
                className="shrink-0 border border-[#ded8d0] px-3 text-sm font-semibold hover:bg-[#faf8f5]"
              >
                Generate
              </button>
            </div>
            <p className="mt-1 text-xs text-[#666]">3-32 characters: A-Z, 0-9, - and _. Auto-generated codes are 8 characters.</p>
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold">Discount</label>
            <div className="flex gap-2">
              <input
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                placeholder={discountType === 'percent' ? 'e.g. 10' : 'e.g. 500'}
                inputMode="decimal"
                className={inputCls}
              />
              <select
                value={discountType}
                onChange={(e) => setDiscountType(e.target.value as 'amount' | 'percent')}
                className="h-11 shrink-0 border border-[#ded8d0] bg-white px-3 text-sm font-semibold"
              >
                <option value="percent">% off</option>
                <option value="amount">Rs. off</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold">Applies to</label>
            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" checked={scopeKind === 'all'} onChange={() => setScopeKind('all')} />
                All products
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={scopeKind === 'category'} onChange={() => setScopeKind('category')} />
                One category
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={scopeKind === 'items'} onChange={() => setScopeKind('items')} />
                Specific products
              </label>
            </div>
            {scopeKind === 'category' && (
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="mt-2 h-11 w-full border border-[#ded8d0] bg-white px-3 text-sm"
              >
                <option value="">Choose a category…</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            )}
            {scopeKind === 'items' && (
              <div className="mt-2">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search products by name or ID (2+ characters)…"
                  className={inputCls}
                />
                {searching && <p className="mt-1 text-xs text-[#666]">Searching…</p>}
                {results.length > 0 && (
                  <div className="mt-1 max-h-48 overflow-auto border border-[#eee8e1]">
                    {results.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setPicked((prev) => (prev.some((x) => x.id === p.id) ? prev : [...prev, p]));
                          setQuery('');
                          setResults([]);
                        }}
                        className="block w-full px-3 py-2 text-left text-sm hover:bg-[#faf8f5]"
                      >
                        {p.name} <span className="text-[#999]">#{p.id}</span>
                      </button>
                    ))}
                  </div>
                )}
                {picked.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {picked.map((p) => (
                      <span key={p.id} className="inline-flex items-center gap-2 border border-[#ded8d0] bg-[#fbfaf8] px-2 py-1 text-xs">
                        {p.name} #{p.id}
                        <button
                          type="button"
                          onClick={() => setPicked((prev) => prev.filter((x) => x.id !== p.id))}
                          className="font-bold text-[#8f1f35]"
                          aria-label={`Remove ${p.name}`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold">Minimum order amount (Rs, optional)</label>
            <input
              value={minOrder}
              onChange={(e) => setMinOrder(e.target.value)}
              placeholder="e.g. 2000 — blank = no minimum"
              inputMode="decimal"
              className={inputCls}
            />
            <p className="mt-1 text-xs text-[#666]">The code only works when the eligible items total at least this much. The delivery fee never counts toward it.</p>
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold">Maximum total uses (optional)</label>
            <input
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
              placeholder="e.g. 144 — blank = unlimited until expiry"
              inputMode="numeric"
              className={inputCls}
            />
            <p className="mt-1 text-xs text-[#666]">How many customers can use this code in total. Each account can use a code only once.</p>
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold">Expiry date (optional)</label>
            <input
              type="date"
              value={expire}
              onChange={(e) => setExpire(e.target.value)}
              className={inputCls}
            />
            <p className="mt-1 text-xs text-[#666]">The code stays valid through this date (Nepal time). Blank = never expires.</p>
          </div>

          {formError && <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{formError}</p>}
          <button
            type="submit"
            disabled={busy}
            className="bg-[#111] px-5 py-2.5 text-sm font-semibold text-white rounded hover:bg-[#333] disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Create promo code'}
          </button>
        </form>

        <div>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Existing codes</h2>
            <p className="text-sm text-[#666]">{status || `${promos.length} codes`}</p>
          </div>

          {pendingDelete && (
            <div className="mb-4 border border-red-300 bg-red-50 p-4 text-sm text-red-950">
              <p className="font-semibold">Delete promo code?</p>
              <p className="mt-1">
                <strong>{pendingDelete.code}</strong> — {discountLabel(pendingDelete)} — {scopeLabel(pendingDelete, categories)}
                {' '}— expires {pendingDelete.expire ? String(pendingDelete.expire).slice(0, 10) : 'never'}. This cannot be undone.
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void remove(pendingDelete)}
                  disabled={busy}
                  className="bg-red-700 px-4 py-2 text-sm font-semibold text-white rounded hover:bg-red-800 disabled:opacity-50"
                >
                  {busy ? 'Deleting…' : 'Delete'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDelete(null)}
                  disabled={busy}
                  className="border border-[#ded8d0] bg-white px-4 py-2 text-sm font-semibold"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto border border-[#eee8e1]">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead className="bg-[#111] text-white">
                <tr>
                  <th className="px-4 py-3 font-semibold">Code</th>
                  <th className="px-4 py-3 font-semibold">Discount</th>
                  <th className="px-4 py-3 font-semibold">Applies to</th>
                  <th className="px-4 py-3 font-semibold">Used</th>
                  <th className="px-4 py-3 font-semibold">Expires</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Created</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {promos.map((promo) => (
                  <tr key={String(promo.id)} className="border-t border-[#f0ebe4]">
                    <td className="px-4 py-3">
                      <span className="font-mono font-semibold">{promo.code}</span>
                      <button
                        type="button"
                        onClick={() => void copyCode(promo)}
                        className="ml-2 text-xs font-semibold text-[#8f1f35] hover:underline"
                      >
                        {copiedId === String(promo.id) ? 'Copied' : 'Copy'}
                      </button>
                    </td>
                    <td className="px-4 py-3">{discountLabel(promo)}</td>
                    <td className="px-4 py-3">
                      {scopeLabel(promo, categories)}
                      {promo.minOrder != null && (
                        <span className="block text-xs text-[#666]">Min. order Rs. {promo.minOrder}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {promo.usedCount ?? 0}
                      {promo.maxUses != null ? ` / ${promo.maxUses}` : ''}
                      {promo.maxUses == null && <span className="block text-xs text-[#666]">unlimited</span>}
                    </td>
                    <td className="px-4 py-3">{promo.expire ? String(promo.expire).slice(0, 10) : 'No expiry'}</td>
                    <td className="px-4 py-3">
                      <span className={promo.status === 'expired' ? 'font-semibold text-red-700' : 'font-semibold text-emerald-700'}>
                        {statusLabel(promo)}
                      </span>
                    </td>
                    <td className="px-4 py-3">{promo.created_at ? new Date(promo.created_at).toLocaleDateString('en-GB') : ''}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setPendingDelete(promo)}
                        className="border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
                {promos.length === 0 && !status && (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-[#666]">No promo codes yet. Create the first one.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
