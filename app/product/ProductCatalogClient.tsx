'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import ProductPrice from '@/components/ProductPrice';

type ShopProduct = {
  id: string;
  name: string;
  price: number;
  originalPrice?: number;
  image: string;
  href: string;
  brand?: string;
  stock?: number;
};

type Facets = {
  categories: { id: string; name: string; count: number }[];
  brands: { name: string; count: number; logo?: string | null }[];
  priceMin: number;
  priceMax: number;
  total: number;
  inStock: number;
  unbranded?: number;
};

const FIRST_LOAD_LIMIT = 42;
const NEXT_LOAD_LIMIT = 24;

const SORT_OPTIONS = [
  { value: 'featured', label: 'Featured' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
  { value: 'name', label: 'Name: A to Z' },
] as const;

const PRICE_PRESETS: { label: string; min?: number; max?: number }[] = [
  { label: 'Under Rs. 1,000', max: 1000 },
  { label: 'Rs. 1,000 – 5,000', min: 1000, max: 5000 },
  { label: 'Rs. 5,000 – 20,000', min: 5000, max: 20000 },
  { label: 'Rs. 20,000 – 100,000', min: 20000, max: 100000 },
  { label: 'Above Rs. 100,000', min: 100000 },
];

// First page rendered by the server (app/product/page.tsx) so crawlers and
// AI bots see real product links in the initial HTML. It only applies when
// the URL filters still match the ones the seed was fetched for.
export type CatalogSeed = {
  category: string;
  search: string;
  products: ShopProduct[];
  nextCursor: string | null;
  hasMore: boolean;
  categoryName: string;
  total?: number;
};

type FilterState = {
  category: string;
  search: string;
  brands: string[];
  minPrice: string;
  maxPrice: string;
  inStock: boolean;
  onSale: boolean;
  sort: string;
};

function readFilters(params: URLSearchParams): FilterState {
  return {
    category: String(params.get('category') ?? '').trim(),
    search: String(params.get('search') ?? '').trim(),
    brands: String(params.get('brand') ?? '').split(',').map(v => v.trim()).filter(Boolean),
    minPrice: String(params.get('minPrice') ?? '').trim(),
    maxPrice: String(params.get('maxPrice') ?? '').trim(),
    inStock: params.get('inStock') === '1',
    onSale: params.get('onSale') === '1',
    sort: String(params.get('sort') ?? 'featured').trim() || 'featured',
  };
}

function filtersToParams(f: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (f.category) params.set('category', f.category);
  if (f.search) params.set('search', f.search);
  if (f.brands.length) params.set('brand', f.brands.join(','));
  if (f.minPrice) params.set('minPrice', f.minPrice);
  if (f.maxPrice) params.set('maxPrice', f.maxPrice);
  if (f.inStock) params.set('inStock', '1');
  if (f.onSale) params.set('onSale', '1');
  if (f.sort && f.sort !== 'featured') params.set('sort', f.sort);
  return params;
}

export default function ProductCatalogClient({ seed }: { seed?: CatalogSeed }) {
  return (
    <Suspense fallback={<p className="mx-auto max-w-7xl px-4 py-10 text-base text-gray-500 lg:px-6">Loading products…</p>}>
      <ProductCatalogRouter seed={seed} />
    </Suspense>
  );
}

function ProductCatalogRouter({ seed }: { seed?: CatalogSeed }) {
  const searchParams = useSearchParams();
  const filters = readFilters(new URLSearchParams(searchParams.toString()));
  const seedMatches =
    seed &&
    seed.category === filters.category &&
    seed.search === filters.search &&
    filters.brands.length === 0 &&
    !filters.minPrice && !filters.maxPrice && !filters.inStock && !filters.onSale &&
    filters.sort === 'featured';
  const key = filtersToParams(filters).toString();
  return <ProductCatalog key={key} filters={filters} seed={seedMatches ? seed : undefined} />;
}

function ProductCatalog({ filters, seed }: { filters: FilterState; seed?: CatalogSeed }) {
  const router = useRouter();
  const [products, setProducts] = useState<ShopProduct[]>(seed?.products ?? []);
  const [categoryName, setCategoryName] = useState(seed?.categoryName ?? '');
  const [nextCursor, setNextCursor] = useState<string | null>(seed?.nextCursor ?? null);
  const [hasMore, setHasMore] = useState(seed?.hasMore ?? true);
  const [total, setTotal] = useState<number | undefined>(seed?.total);
  const [loading, setLoading] = useState(!seed);
  const [loadingMore, setLoadingMore] = useState(false);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [brandQuery, setBrandQuery] = useState('');
  const [showAllBrands, setShowAllBrands] = useState(false);
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [priceDraft, setPriceDraft] = useState({ min: filters.minPrice, max: filters.maxPrice });
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef({ loadingMore: false, hasMore, nextCursor });
  stateRef.current = { loadingMore, hasMore, nextCursor };

  const applyFilters = useCallback(
    (next: FilterState) => {
      const params = filtersToParams(next);
      router.replace(params.toString() ? `/product?${params.toString()}` : '/product', { scroll: false });
    },
    [router],
  );

  const activeCount =
    filters.brands.length +
    (filters.minPrice || filters.maxPrice ? 1 : 0) +
    (filters.inStock ? 1 : 0) +
    (filters.onSale ? 1 : 0);

  // Facets for the sidebar (brand counts scoped to the chosen category).
  useEffect(() => {
    let cancelled = false;
    const qs = filters.category ? `?category=${encodeURIComponent(filters.category)}` : '';
    fetch(`/api/shop/facets${qs}`)
      .then(res => res.json())
      .then(data => {
        if (!cancelled && data && Array.isArray(data.categories)) setFacets(data as Facets);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [filters.category]);

  const fetchPage = useCallback(
    async (cursor: string | null, limit: number) => {
      const params = filtersToParams(filters);
      params.set('limit', String(limit));
      if (cursor) params.set('cursor', cursor);
      const res = await fetch(`/api/shop/products?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      return data as {
        products?: ShopProduct[];
        nextCursor?: string | null;
        hasMore?: boolean;
        total?: number;
      };
    },
    [filters],
  );

  useEffect(() => {
    if (seed) return;
    let cancelled = false;
    setLoading(true);
    fetchPage(null, FIRST_LOAD_LIMIT)
      .then(data => {
        if (cancelled) return;
        setProducts(Array.isArray(data.products) ? data.products : []);
        setNextCursor(typeof data.nextCursor === 'string' ? data.nextCursor : null);
        setHasMore(data.hasMore === true);
        setTotal(typeof data.total === 'number' ? data.total : undefined);
      })
      .catch(() => {
        if (!cancelled) setProducts([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Runs once per mount; the parent remounts on filter change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Category display name for the heading when the seed did not carry it.
  useEffect(() => {
    if (!filters.category || categoryName) return;
    const match = facets?.categories.find(c => c.id === filters.category);
    if (match) setCategoryName(match.name);
  }, [facets, filters.category, categoryName]);

  const loadMore = useCallback(async () => {
    const state = stateRef.current;
    if (state.loadingMore || !state.hasMore || !state.nextCursor) return;
    setLoadingMore(true);
    try {
      const data = await fetchPage(state.nextCursor, NEXT_LOAD_LIMIT);
      const incoming = Array.isArray(data.products) ? data.products : [];
      setProducts(prev => {
        const seen = new Set(prev.map(p => p.id));
        return [...prev, ...incoming.filter(p => !seen.has(p.id))];
      });
      setNextCursor(typeof data.nextCursor === 'string' ? data.nextCursor : null);
      setHasMore(data.hasMore === true && incoming.length > 0);
    } catch {
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: '600px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore, loading]);

  const visibleBrands = useMemo(() => {
    const all = facets?.brands ?? [];
    const filtered = brandQuery
      ? all.filter(b => b.name.toLowerCase().includes(brandQuery.toLowerCase()))
      : all;
    return showAllBrands || brandQuery ? filtered : filtered.slice(0, 12);
  }, [facets, brandQuery, showAllBrands]);

  const visibleCategories = useMemo(() => {
    const all = facets?.categories ?? [];
    return showAllCategories ? all : all.slice(0, 14);
  }, [facets, showAllCategories]);

  const toggleBrand = (name: string) => {
    const brands = filters.brands.includes(name)
      ? filters.brands.filter(b => b !== name)
      : [...filters.brands, name];
    applyFilters({ ...filters, brands });
  };

  const clearAll = () =>
    applyFilters({ ...filters, brands: [], minPrice: '', maxPrice: '', inStock: false, onSale: false });

  const heading = filters.search
    ? `Results for “${filters.search}”`
    : filters.brands.length === 1
      ? `${filters.brands[0]} Products`
      : categoryName || filters.category || 'Shop All Products';

  const filterPanel = (
    <div className="space-y-7 text-sm">
      <div>
        <h2 className="mb-3 font-semibold text-gray-900">Categories</h2>
        <ul className="space-y-1.5">
          <li>
            <button
              type="button"
              onClick={() => applyFilters({ ...filters, category: '' })}
              className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-gray-50 ${!filters.category ? 'font-semibold text-violet-700' : 'text-gray-700'}`}
            >
              <span>All Products</span>
              {facets ? <span className="text-xs text-gray-400">{facets.total.toLocaleString()}</span> : null}
            </button>
          </li>
          {visibleCategories.map(c => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => applyFilters({ ...filters, category: c.id, brands: [] })}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-gray-50 ${filters.category === c.id ? 'font-semibold text-violet-700' : 'text-gray-700'}`}
              >
                <span>{c.name}</span>
                <span className="text-xs text-gray-400">{c.count.toLocaleString()}</span>
              </button>
            </li>
          ))}
        </ul>
        {facets && facets.categories.length > 14 ? (
          <button type="button" onClick={() => setShowAllCategories(v => !v)} className="mt-2 px-2 text-violet-700 hover:underline">
            {showAllCategories ? 'Show less' : `Show all ${facets.categories.length} categories`}
          </button>
        ) : null}
      </div>

      <div>
        <h2 className="mb-3 font-semibold text-gray-900">Brand</h2>
        <input
          value={brandQuery}
          onChange={e => setBrandQuery(e.target.value)}
          placeholder="Search brands"
          className="mb-3 w-full rounded-lg border border-gray-200 px-3 py-2 outline-none focus:border-violet-400"
        />
        <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {visibleBrands.map(b => (
            <li key={b.name}>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-gray-50">
                <span className="flex items-center gap-2 text-gray-700">
                  <input
                    type="checkbox"
                    checked={filters.brands.includes(b.name)}
                    onChange={() => toggleBrand(b.name)}
                    className="h-4 w-4 accent-violet-600"
                  />
                  {b.logo ? (
                    <img src={b.logo} alt="" loading="lazy" className="h-6 w-10 shrink-0 rounded object-contain" />
                  ) : null}
                  {b.name}
                </span>
                <span className="text-xs text-gray-400">{b.count.toLocaleString()}</span>
              </label>
            </li>
          ))}
          {visibleBrands.length === 0 ? <li className="px-2 text-gray-400">No brands found.</li> : null}
          {facets && (facets.unbranded ?? 0) > 0 && !brandQuery ? (
            <li>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-gray-50">
                <span className="flex items-center gap-2 text-gray-700">
                  <input
                    type="checkbox"
                    checked={filters.brands.includes('__unbranded')}
                    onChange={() => toggleBrand('__unbranded')}
                    className="h-4 w-4 accent-violet-600"
                  />
                  Unbranded / Generic
                </span>
                <span className="text-xs text-gray-400">{(facets.unbranded ?? 0).toLocaleString()}</span>
              </label>
            </li>
          ) : null}
        </ul>
        {facets && facets.brands.length > 12 && !brandQuery ? (
          <button type="button" onClick={() => setShowAllBrands(v => !v)} className="mt-2 px-2 text-violet-700 hover:underline">
            {showAllBrands ? 'Show less' : `Show all ${facets.brands.length} brands`}
          </button>
        ) : null}
      </div>

      <div>
        <h2 className="mb-3 font-semibold text-gray-900">Price</h2>
        <ul className="mb-3 space-y-1.5">
          {PRICE_PRESETS.map(p => {
            const active =
              filters.minPrice === String(p.min ?? '') && filters.maxPrice === String(p.max ?? '');
            return (
              <li key={p.label}>
                <button
                  type="button"
                  onClick={() =>
                    applyFilters({
                      ...filters,
                      minPrice: active ? '' : String(p.min ?? ''),
                      maxPrice: active ? '' : String(p.max ?? ''),
                    })
                  }
                  className={`w-full rounded-lg px-2 py-1.5 text-left hover:bg-gray-50 ${active ? 'font-semibold text-violet-700' : 'text-gray-700'}`}
                >
                  {p.label}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2">
          <input
            value={priceDraft.min}
            onChange={e => setPriceDraft(d => ({ ...d, min: e.target.value.replace(/[^0-9]/g, '') }))}
            placeholder="Min"
            inputMode="numeric"
            className="w-full rounded-lg border border-gray-200 px-3 py-2 outline-none focus:border-violet-400"
          />
          <span className="text-gray-400">–</span>
          <input
            value={priceDraft.max}
            onChange={e => setPriceDraft(d => ({ ...d, max: e.target.value.replace(/[^0-9]/g, '') }))}
            placeholder="Max"
            inputMode="numeric"
            className="w-full rounded-lg border border-gray-200 px-3 py-2 outline-none focus:border-violet-400"
          />
          <button
            type="button"
            onClick={() => applyFilters({ ...filters, minPrice: priceDraft.min, maxPrice: priceDraft.max })}
            className="shrink-0 rounded-lg bg-violet-600 px-3 py-2 font-medium text-white hover:bg-violet-700"
          >
            Go
          </button>
        </div>
      </div>

      <div>
        <h2 className="mb-3 font-semibold text-gray-900">Availability & Offers</h2>
        <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 hover:bg-gray-50">
          <span className="flex items-center gap-2 text-gray-700">
            <input
              type="checkbox"
              checked={filters.inStock}
              onChange={e => applyFilters({ ...filters, inStock: e.target.checked })}
              className="h-4 w-4 accent-violet-600"
            />
            In stock only
          </span>
          {facets ? <span className="text-xs text-gray-400">{facets.inStock.toLocaleString()}</span> : null}
        </label>
        <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-gray-50">
          <input
            type="checkbox"
            checked={filters.onSale}
            onChange={e => applyFilters({ ...filters, onSale: e.target.checked })}
            className="h-4 w-4 accent-violet-600"
          />
          <span className="text-gray-700">On sale</span>
        </label>
      </div>

      {activeCount > 0 ? (
        <button type="button" onClick={clearAll} className="w-full rounded-lg border border-gray-200 px-3 py-2 font-medium text-gray-700 hover:bg-gray-50">
          Clear all filters
        </button>
      ) : null}
    </div>
  );

  const chips: { label: string; clear: () => void }[] = [
    ...filters.brands.map(b => ({ label: b === '__unbranded' ? 'Unbranded / Generic' : b, clear: () => toggleBrand(b) })),
    ...(filters.minPrice || filters.maxPrice
      ? [{
          label: `Rs. ${filters.minPrice || '0'} – ${filters.maxPrice || '∞'}`,
          clear: () => applyFilters({ ...filters, minPrice: '', maxPrice: '' }),
        }]
      : []),
    ...(filters.inStock ? [{ label: 'In stock', clear: () => applyFilters({ ...filters, inStock: false }) }] : []),
    ...(filters.onSale ? [{ label: 'On sale', clear: () => applyFilters({ ...filters, onSale: false }) }] : []),
  ];

  return (
    <main>
      <section className="py-8 lg:py-14">
        <div className="mx-auto max-w-7xl px-4 lg:px-6">
          <div className="mb-6">
            <h1 className="mb-1 text-2xl font-medium -tracking-[1px] text-gray-800 sm:text-3xl lg:text-4xl">{heading}</h1>
            <p className="text-base text-gray-500">
              {typeof total === 'number'
                ? `${total.toLocaleString()} product${total === 1 ? '' : 's'}`
                : 'Browse electronics and gadgets, delivered across Nepal.'}
            </p>
          </div>

          <div className="flex gap-8">
            <aside className="sticky top-24 hidden max-h-[calc(100vh-7rem)] w-60 shrink-0 overflow-y-auto pb-4 pr-2 lg:block">{filterPanel}</aside>

            <div className="min-w-0 flex-1">
              <div className="mb-5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 lg:hidden"
                >
                  Filters{activeCount > 0 ? ` (${activeCount})` : ''}
                </button>
                {chips.map(chip => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={chip.clear}
                    className="rounded-full bg-violet-50 px-3 py-1.5 text-sm font-medium text-violet-700 hover:bg-violet-100"
                  >
                    {chip.label} ✕
                  </button>
                ))}
                <label className="ml-auto flex items-center gap-2 text-sm text-gray-600">
                  Sort by
                  <select
                    value={filters.sort}
                    onChange={e => applyFilters({ ...filters, sort: e.target.value })}
                    className="rounded-lg border border-gray-200 px-3 py-2 outline-none focus:border-violet-400"
                  >
                    {SORT_OPTIONS.map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              {loading ? (
                <p className="text-base text-gray-500">Loading products…</p>
              ) : products.length === 0 ? (
                <div className="py-16 text-center">
                  <p className="mb-4 text-base text-gray-500">No products match these filters.</p>
                  <button type="button" onClick={clearAll} className="rounded-lg bg-violet-600 px-5 py-2.5 font-medium text-white hover:bg-violet-700">
                    Clear filters
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 items-stretch gap-x-5 gap-y-10 sm:grid-cols-3 xl:grid-cols-4">
                    {products.map(item => {
                      const discount =
                        item.originalPrice && item.originalPrice > item.price
                          ? Math.round((1 - item.price / item.originalPrice) * 100)
                          : 0;
                      const outOfStock = typeof item.stock === 'number' && item.stock <= 0;
                      return (
                        <article key={item.id} className="flex h-full flex-col">
                          <div className="group relative mb-4 block overflow-hidden rounded-xl bg-gray-50">
                            <a className="relative z-10 flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl" href={item.href}>
                              <img
                                className={`h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-110 ${outOfStock ? 'opacity-60' : ''}`}
                                alt={item.name}
                                src={item.image}
                                loading="lazy"
                              />
                            </a>
                            {discount > 0 ? (
                              <span className="absolute left-2 top-2 z-20 rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">
                                -{discount}%
                              </span>
                            ) : null}
                            {outOfStock ? (
                              <span className="absolute bottom-2 left-2 z-20 rounded-full bg-gray-800/85 px-2 py-0.5 text-xs font-medium text-white">
                                Out of stock
                              </span>
                            ) : null}
                          </div>
                          <div className="mb-4 flex flex-1 flex-col">
                            {item.brand ? (
                              <a
                                href={`/product?brand=${encodeURIComponent(item.brand)}`}
                                className="mb-1 text-xs font-semibold uppercase tracking-wide text-violet-600 hover:underline"
                              >
                                {item.brand}
                              </a>
                            ) : null}
                            <h3 className="flex min-h-12 items-start text-base font-medium text-gray-900">
                              <a className="line-clamp-2" href={item.href}>{item.name}</a>
                            </h3>
                            <ProductPrice price={item.price} originalPrice={item.originalPrice} size="sm" />
                          </div>
                        </article>
                      );
                    })}
                  </div>
                  {hasMore ? (
                    <div ref={sentinelRef} className="mt-12 flex min-h-10 items-center justify-center">
                      {loadingMore ? <p className="text-base text-gray-500">Loading more products…</p> : null}
                    </div>
                  ) : (
                    <p className="mt-12 text-center text-base text-gray-500">You have reached the end.</p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawerOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-80 max-w-[85vw] overflow-y-auto bg-white p-5 shadow-xl">
            <div className="mb-5 flex items-center justify-between">
              <span className="text-lg font-semibold text-gray-900">Filters</span>
              <button type="button" onClick={() => setDrawerOpen(false)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium">
                Done
              </button>
            </div>
            {filterPanel}
          </div>
        </div>
      ) : null}
    </main>
  );
}
