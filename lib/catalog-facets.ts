// Catalog facets: category counts, brand counts, price bounds for the
// filter sidebar. Computed from one narrow scan (category, brand, price,
// stock) cached in server memory for 60s and shared by all visitors.
import { getSupabaseAdmin } from '@/lib/supabase';
import { realBrand } from '@/lib/shop-products';

export type FacetRow = { category: string; brand: string; price: number; stock: number };

const TTL_MS = 60_000;
let cache: { rows: FacetRow[]; ts: number } | null = null;
let inflight: Promise<FacetRow[]> | null = null;

async function loadRows(): Promise<FacetRow[]> {
  const supabase = getSupabaseAdmin();
  const PAGE = 1000;
  const page = (from: number) =>
    supabase
      .from('product')
      .select('category,brand,price,stock', { count: 'exact' })
      .or('enabled.is.null,enabled.eq.true')
      .order('product_id', { ascending: true })
      .range(from, from + PAGE - 1);
  const first = await page(0);
  if (first.error) throw new Error(first.error.message);
  const total = first.count ?? (first.data ?? []).length;
  const rest = [];
  for (let from = PAGE; from < total; from += PAGE) rest.push(page(from));
  const pages = [first, ...(await Promise.all(rest))];
  const rows: FacetRow[] = [];
  for (const p of pages) {
    if (p.error) throw new Error(p.error.message);
    for (const row of (p.data ?? []) as Record<string, unknown>[]) {
      rows.push({
        category: String(row.category ?? '').trim(),
        brand: realBrand(row.brand),
        price: Number(row.price ?? 0) || 0,
        stock: Number(row.stock ?? 0) || 0,
      });
    }
  }
  return rows;
}

export async function facetRows(): Promise<FacetRow[]> {
  if (cache && Date.now() - cache.ts < TTL_MS) return cache.rows;
  if (!inflight) {
    inflight = loadRows()
      .then(rows => {
        cache = { rows, ts: Date.now() };
        return rows;
      })
      .finally(() => {
        inflight = null;
      });
  }
  try {
    return await inflight;
  } catch (error) {
    if (cache) return cache.rows;
    throw error;
  }
}

export type CatalogFacets = {
  categories: { name: string; count: number }[];
  brands: { name: string; count: number }[];
  priceMin: number;
  priceMax: number;
  total: number;
  inStock: number;
  unbranded: number;
};

// Brand counts respect the selected category (so the sidebar only offers
// brands that exist there); category counts are global.
export function buildFacets(rows: FacetRow[], categoryName: string): CatalogFacets {
  const catCounts = new Map<string, number>();
  const brandCounts = new Map<string, number>();
  let priceMin = Infinity;
  let priceMax = 0;
  let inStock = 0;
  let unbranded = 0;
  for (const row of rows) {
    if (row.category) catCounts.set(row.category, (catCounts.get(row.category) ?? 0) + 1);
    if (row.stock > 0) inStock += 1;
    if (row.price > 0) {
      priceMin = Math.min(priceMin, row.price);
      priceMax = Math.max(priceMax, row.price);
    }
    if (!categoryName || row.category.toLowerCase() === categoryName.toLowerCase()) {
      if (row.brand) brandCounts.set(row.brand, (brandCounts.get(row.brand) ?? 0) + 1);
      else unbranded += 1;
    }
  }
  const byCount = (a: { count: number }, b: { count: number }) => b.count - a.count;
  return {
    categories: [...catCounts].map(([name, count]) => ({ name, count })).sort(byCount),
    brands: [...brandCounts].map(([name, count]) => ({ name, count })).sort(byCount),
    priceMin: Number.isFinite(priceMin) ? Math.floor(priceMin) : 0,
    priceMax: Math.ceil(priceMax),
    total: rows.length,
    inStock,
    unbranded,
  };
}
