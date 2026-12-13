// Shared catalogue query behind GET /api/shop/products
// (?limit=42&cursor=<product_id>&category=<slug>&search=<term>) — extracted
// so server components (homepage, /product listing) can seed their first
// render with the same first page the client would fetch, putting real
// product links into the initial HTML for crawlers and AI bots.
// Infinite-scroll catalog over the existing `public.product` table.
//
// Performance: keyset pagination on the indexed `product_id` (no OFFSET, no
// ORDER BY RANDOM). An optional `category` filter is applied at the database
// level (indexed `product.category` column, see product_category_idx) before
// pagination, so filtered pages stay cheap. An optional `search` term runs
// the hybrid `search_products_ranked` RPC (10-source RRF fusion: keyword,
// synonyms, weighted FTS, typo tolerance + optional vector tail, see
// 0011_search_v2.sql) at the database level — the browser never downloads the catalog. The RPC returns ranked ids; the
// route hydrates the current page slice with one narrow PK lookup.
// Each request selects only the narrow card columns and returns
// a cursor + hasMore.
// Lean card shape only: { id, name, price, originalPrice, image, href }.
import { getSupabaseAdmin } from '@/lib/supabase';
import { embedText } from '@/lib/product-embeddings';
import { fetchQueryExpansions } from '@/lib/groq-expansions';

export type CardProduct = {
  id: string;
  name: string;
  price: number;
  originalPrice?: number;
  image: string;
  href: string;
  brand?: string;
  stock?: number;
};

export type CatalogSort = 'featured' | 'price-asc' | 'price-desc' | 'name';

const PLACEHOLDER_BRANDS = new Set(['NO BRAND', 'GENERIC', 'UNKNOWN', '']);

export function realBrand(value: unknown): string {
  const brand = String(value ?? '').trim();
  return PLACEHOLDER_BRANDS.has(brand.toUpperCase()) ? '' : brand;
}

function toProductNumber(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function mapCardRow(id: string, row: Record<string, unknown>): CardProduct {
  const price = toProductNumber(row.price);
  const originalRaw = row.original_price;
  const original = originalRaw == null || originalRaw === '' ? NaN : toProductNumber(originalRaw);
  return {
    id,
    name: String(row.name ?? '').trim(),
    price,
    originalPrice: Number.isFinite(original) && original > 0 ? original : undefined,
    image: String(row.main_image_url ?? '').trim(),
    href: `/product/${encodeURIComponent(id)}`,
    brand: realBrand(row.brand) || undefined,
    stock: row.stock == null ? undefined : toProductNumber(row.stock),
  };
}

// Server-side query embedding cache (local model, 384d — see
// lib/product-embeddings). Promises are cached so concurrent pages and
// infinite-scroll requests embed each term exactly once; capped at 30 terms.
const queryEmbeddingCache = new Map<string, Promise<number[] | null>>();

async function cachedQueryEmbedding(term: string): Promise<number[] | null> {
  const key = term.trim().toLowerCase().slice(0, 200);
  if (key.length < 3) return null;
  let pending = queryEmbeddingCache.get(key);
  if (!pending) {
    pending = embedText(key).catch(() => null);
    queryEmbeddingCache.set(key, pending);
    if (queryEmbeddingCache.size > 30) {
      const oldest = queryEmbeddingCache.keys().next().value;
      if (oldest) queryEmbeddingCache.delete(oldest);
    }
  }
  return pending;
}

export type ShopProductsResult = {
  products: CardProduct[];
  nextCursor: string | null;
  hasMore: boolean;
  total?: number;
};

const CARD_COLUMNS = 'product_id,name,price,original_price,main_image_url,brand,stock';

type CatalogFilters = {
  brands: string[];
  minPrice: number | null;
  maxPrice: number | null;
  inStock: boolean;
  onSale: boolean;
  sort: CatalogSort;
};

function parseFilters(searchParams: URLSearchParams): CatalogFilters {
  const brands = String(searchParams.get('brand') ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
    .slice(0, 20);
  const num = (key: string) => {
    const value = searchParams.get(key);
    if (value == null || value.trim() === '') return null;
    const raw = Number(value);
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  };
  const sortRaw = String(searchParams.get('sort') ?? 'featured');
  const sort: CatalogSort = (['featured', 'price-asc', 'price-desc', 'name'] as const).includes(
    sortRaw as CatalogSort,
  )
    ? (sortRaw as CatalogSort)
    : 'featured';
  return {
    brands,
    minPrice: num('minPrice'),
    maxPrice: num('maxPrice'),
    inStock: searchParams.get('inStock') === '1',
    onSale: searchParams.get('onSale') === '1',
    sort,
  };
}

function rowPassesFilters(row: Record<string, unknown>, filters: CatalogFilters): boolean {
  const price = toProductNumber(row.price);
  if (filters.brands.length > 0) {
    const brand = String(row.brand ?? '').trim().toLowerCase();
    const match = filters.brands.some(b =>
      b === '__unbranded'
        ? brand === '' || brand === 'no brand' || brand === 'generic' || brand === 'unknown'
        : b.toLowerCase() === brand,
    );
    if (!match) return false;
  }
  if (filters.minPrice != null && price < filters.minPrice) return false;
  if (filters.maxPrice != null && price > filters.maxPrice) return false;
  if (filters.inStock && toProductNumber(row.stock) <= 0) return false;
  if (filters.onSale) {
    const original = toProductNumber(row.original_price);
    if (!(original > price && price > 0)) return false;
  }
  return true;
}

function sortCards(cards: CardProduct[], sort: CatalogSort): CardProduct[] {
  const next = [...cards];
  if (sort === 'price-asc') next.sort((a, b) => a.price - b.price);
  else if (sort === 'price-desc') next.sort((a, b) => b.price - a.price);
  else if (sort === 'name') next.sort((a, b) => a.name.localeCompare(b.name));
  return next;
}

export async function fetchShopProducts(searchParams: URLSearchParams): Promise<{ status: number; body: ShopProductsResult | { error: string } }> {
  const limitRaw = Number(searchParams.get('limit') ?? 42);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 60) : 42;
  const cursor = String(searchParams.get('cursor') ?? '').trim();
  const category = String(searchParams.get('category') ?? '').trim();
  const search = String(searchParams.get('search') ?? '').trim();
  const filters = parseFilters(searchParams);
  // `ids` hydrates cart lines: narrow PK lookup of specific products
  // (used by the store's cartProducts sync — never loads the catalog).
  const ids = String(searchParams.get('ids') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 60);

  try {
    const supabase = getSupabaseAdmin();
    if (ids.length > 0) {
      const { data, error } = await supabase
        .from('product')
        .select(CARD_COLUMNS)
        .in('product_id', ids);
      if (error) return { status: 500, body: { error: error.message } };
      const products = ((data ?? []) as Record<string, unknown>[])
        .map(row => mapCardRow(String(row.product_id ?? '').trim(), row))
        .filter(item => item.id && item.name);
      return { status: 200, body: { products, nextCursor: null, hasMore: false } };
    }
    // Full-text path: hybrid ranked RPC (keyword + concepts always, vector
    // tail when product embeddings exist). Paginate the ranked id list in
    // memory (tiny) and hydrate the slice with one narrow PK lookup.
    if (search) {
      // Deep candidate list: the RPC fuses 10 sources server-side and applies
      // the final limit only AFTER ranking. The semantic tail comes from a
      // server-side, per-term-cached query embedding (local model — the browser
      // never embeds). Groq expansions (server-only, memory -> DB -> API,
      // 4s timeout) enrich the synonym candidates; on any failure the search
      // silently degrades to keyword + DB synonyms + vector search.
      const searchLimit = Math.min(300, Math.max(limit * 6, 60));
      const [embedding, expansions] = await Promise.all([
        cachedQueryEmbedding(search),
        fetchQueryExpansions(supabase, search),
      ]);
      const baseArgs: Record<string, unknown> = {
        search_query: search,
        result_limit: searchLimit,
        ...(embedding ? { query_embedding: embedding } : {}),
      };
      let { data, error } = await supabase.rpc('search_products_ranked', {
        ...baseArgs,
        ...(expansions ? { expansions } : {}),
      });
      if (error && expansions) {
        // 0012_search_groq.sql not applied yet (unknown parameter) -> retry
        // without expansions so search never breaks.
        ({ data, error } = await supabase.rpc('search_products_ranked', baseArgs));
      }
      if (error) return { status: 500, body: { error: error.message } };
      const rankedRows = ((data ?? []) as Record<string, unknown>[]).filter(
        row => String(row.product_id ?? '').trim() && String(row.name ?? '').trim(),
      );
      // The RPC row lacks stock/original_price detail for filtering;
      // hydrate the ranked ids once (narrow columns) and apply the
      // catalog filters + sort over the ranked set.
      let cards: CardProduct[];
      const needsHydration =
        filters.brands.length > 0 || filters.minPrice != null || filters.maxPrice != null ||
        filters.inStock || filters.onSale || filters.sort !== 'featured';
      if (needsHydration && rankedRows.length > 0) {
        const idsRanked = rankedRows.map(row => String(row.product_id).trim());
        const { data: hydrated, error: hydrateError } = await supabase
          .from('product')
          .select(CARD_COLUMNS)
          .in('product_id', idsRanked);
        if (hydrateError) return { status: 500, body: { error: hydrateError.message } };
        const byId = new Map(
          ((hydrated ?? []) as Record<string, unknown>[]).map(row => [String(row.product_id ?? ''), row]),
        );
        cards = idsRanked
          .map(id => byId.get(id))
          .filter((row): row is Record<string, unknown> => Boolean(row))
          .filter(row => rowPassesFilters(row, filters))
          .map(row => mapCardRow(String(row.product_id ?? '').trim(), row));
        cards = sortCards(cards, filters.sort);
      } else {
        cards = rankedRows.map(row => mapCardRow(String(row.product_id ?? '').trim(), row));
      }
      const start = cursor ? cards.findIndex(item => item.id === cursor) + 1 : 0;
      const from = start < 0 ? cards.length : start;
      const page = cards.slice(from, from + limit);
      const lastIndex = from + page.length;
      return {
        status: 200,
        body: {
          products: page,
          nextCursor: lastIndex < cards.length && page.length > 0 ? page[page.length - 1].id : null,
          hasMore: lastIndex < cards.length,
          total: cards.length,
        },
      };
    }
    // The URL carries the category *id* (e.g. ?category=batteries) but
    // `product.category` may store the display name (e.g. "Batteries").
    // Resolve the id -> name via the `category` table, then match either,
    // case-insensitively, so both conventions work.
    let categoryNames: string[] = [];
    if (category) {
      const { data } = await supabase.from('category').select('id,name').eq('id', category).maybeSingle();
      const row = (data ?? null) as { id?: unknown; name?: unknown } | null;
      const names = [category, row?.name == null ? '' : String(row.name)];
      categoryNames = [...new Set(names.map(name => name.trim()).filter(Boolean))];
    }
    // Narrow select: only what the card needs. `gt` on the PK keeps every
    // page a cheap indexed range scan — stable even with ID gaps.
    // The category filter (existing `product.category` column) is applied
    // here at the database level, before pagination.
    let query = supabase
      .from('product')
      .select(CARD_COLUMNS, { count: 'exact' })
      .gt('price', 0)
      .or('enabled.is.null,enabled.eq.true');
    if (categoryNames.length > 0) {
      // ILIKE has no regex alternation: use exact case-insensitive matches.
      const clauses = categoryNames.map(name => `category.ilike.${name.replace(/[%\\,]/g, '')}`);
      query = query.or(clauses.join(','));
    }
    if (filters.brands.length > 0) {
      const clauses: string[] = [];
      for (const brand of filters.brands) {
        if (brand === '__unbranded') {
          clauses.push('brand.is.null', 'brand.ilike.NO BRAND', 'brand.ilike.Generic', 'brand.ilike.Unknown', 'brand.eq.');
        } else {
          clauses.push(`brand.ilike.${brand.replace(/[%\\,()]/g, '')}`);
        }
      }
      query = query.or(clauses.join(','));
    }
    if (filters.minPrice != null) query = query.gte('price', filters.minPrice);
    if (filters.maxPrice != null) query = query.lte('price', filters.maxPrice);
    if (filters.inStock) query = query.gt('stock', 0);
    if (filters.onSale) query = query.gt('original_price', 0);
    // Featured keeps cheap keyset pagination on product_id. Sorted views
    // use an offset cursor (catalog is a few thousand rows; range scans
    // stay cheap) with product_id as the stable tiebreaker.
    const sorted = filters.sort !== 'featured';
    if (filters.sort === 'price-asc') query = query.order('price', { ascending: true });
    else if (filters.sort === 'price-desc') query = query.order('price', { ascending: false });
    else if (filters.sort === 'name') query = query.order('name', { ascending: true });
    query = query.order('product_id', { ascending: true });
    let offset = 0;
    if (sorted) {
      const parsed = Number(cursor);
      offset = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
      query = query.range(offset, offset + limit);
    } else {
      if (cursor) query = query.gt('product_id', cursor);
      query = query.limit(limit + 1);
    }
    const { data, error, count } = await query;
    if (error) return { status: 500, body: { error: error.message } };

    let rows = (data ?? []) as Record<string, unknown>[];
    // onSale needs original_price > price, which PostgREST cannot compare
    // column-to-column; the gt(0) prefilter plus this check covers it.
    if (filters.onSale) rows = rows.filter(row => rowPassesFilters(row, { ...filters, brands: [], minPrice: null, maxPrice: null, inStock: false }));
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const products = page
      .map(row => mapCardRow(String(row.product_id ?? '').trim(), row))
      .filter(item => item.id && item.name);
    const nextCursor = sorted
      ? hasMore
        ? String(offset + page.length)
        : null
      : products.length > 0
        ? products[products.length - 1].id
        : null;
    return {
      status: 200,
      body: { products, nextCursor, hasMore, total: count ?? undefined },
    };
  } catch (error) {
    return { status: 500, body: { error: error instanceof Error ? error.message : 'Shop request failed.' } };
  }
}
