// GET /api/shop/just-for-you?limit=12&seed=<opaque>&cursor=<offset>
// Random "Just For You" feed: every visitor, every visit, a different
// shuffle of IN-STOCK products only.
//
// Low server load: the eligible ID pool (enabled, stock > 0, has name,
// image and price) is cached in server memory for 60s and shared by all
// requests; each request then does one narrow PK lookup for its slice.
// No ORDER BY RANDOM(), no full-catalogue scan per visitor.
// The client keeps `seed` for the visit and passes `cursor` (offset)
// for View More, so pages never repeat within a session.
import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { apiLimiter } from '@/lib/rate-limit';

type CardProduct = {
  id: string;
  name: string;
  price: number;
  originalPrice?: number;
  image: string;
  href: string;
};

const POOL_TTL_MS = 60_000;
let poolCache: { ids: string[]; ts: number } | null = null;
let poolInflight: Promise<string[]> | null = null;

async function loadEligiblePool(): Promise<string[]> {
  const supabase = getSupabaseAdmin();
  const PAGE = 1000;
  const page = (from: number) =>
    supabase
      .from('product')
      .select('product_id', { count: 'exact' })
      .gt('stock', 0)
      .gt('price', 0)
      .not('name', 'is', null)
      .neq('name', '')
      .not('main_image_url', 'is', null)
      .neq('main_image_url', '')
      .or('enabled.is.null,enabled.eq.true')
      .order('product_id', { ascending: true })
      .range(from, from + PAGE - 1);
  const first = await page(0);
  if (first.error) throw new Error(first.error.message);
  const total = first.count ?? (first.data ?? []).length;
  const rest: PromiseLike<{ data: unknown; error: { message: string } | null }>[] = [];
  for (let from = PAGE; from < total; from += PAGE) rest.push(page(from));
  const pages = [first, ...(await Promise.all(rest))];
  const ids: string[] = [];
  for (const p of pages) {
    if (p.error) throw new Error(p.error.message);
    for (const row of (p.data ?? []) as { product_id: unknown }[]) {
      const id = String(row.product_id ?? '').trim();
      if (id) ids.push(id);
    }
  }
  return ids;
}

async function eligiblePool(): Promise<string[]> {
  if (poolCache && Date.now() - poolCache.ts < POOL_TTL_MS) return poolCache.ids;
  if (!poolInflight) {
    poolInflight = loadEligiblePool()
      .then(ids => {
        poolCache = { ids, ts: Date.now() };
        return ids;
      })
      .finally(() => {
        poolInflight = null;
      });
  }
  try {
    return await poolInflight;
  } catch (error) {
    // Serve the stale pool rather than failing the homepage section.
    if (poolCache) return poolCache.ids;
    throw error;
  }
}

function toProductNumber(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed<T>(items: T[], seed: string): T[] {
  const next = [...items];
  const rand = mulberry32(hashSeed(seed));
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function mapCardRow(id: string, row: Record<string, unknown>): CardProduct {
  const price = toProductNumber(row.price);
  const original =
    row.original_price == null || row.original_price === ''
      ? undefined
      : toProductNumber(row.original_price);
  return {
    id,
    name: String(row.name ?? '').trim(),
    price,
    originalPrice: original,
    image: String(row.main_image_url ?? '').trim(),
    href: `/product/${id}`,
  };
}

export async function GET(request: Request) {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  const gate = apiLimiter.check(`just-for-you:${ip}`);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please wait a moment.' },
      { status: 429, headers: { 'retry-after': String(gate.retryAfterSeconds) } },
    );
  }

  const { searchParams } = new URL(request.url);
  const limitRaw = Number(searchParams.get('limit') ?? 12);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 24) : 12;
  const cursorRaw = Number(searchParams.get('cursor') ?? 0);
  const offset = Number.isFinite(cursorRaw) ? Math.max(Math.floor(cursorRaw), 0) : 0;
  const seedParam = String(searchParams.get('seed') ?? '').trim();
  const seed = seedParam && seedParam.length <= 64 ? seedParam : randomUUID();

  try {
    const pool = await eligiblePool();
    if (pool.length === 0) {
      return NextResponse.json(
        { products: [], seed, nextCursor: null, hasMore: false, total: 0 },
        { headers: { 'cache-control': 'private, no-store' } },
      );
    }

    const ordered = shuffleWithSeed(pool, seed);
    const supabase = getSupabaseAdmin();

    // Fill the page from the shuffled order, backfilling past any rows
    // that sold out or were disabled since the pool was cached.
    const products: CardProduct[] = [];
    let cursor = offset;
    for (let round = 0; round < 4 && products.length < limit && cursor < ordered.length; round += 1) {
      const slice = ordered.slice(cursor, cursor + (limit - products.length) + round * 4);
      cursor += slice.length;
      if (slice.length === 0) break;
      const { data, error } = await supabase
        .from('product')
        .select('product_id,name,price,original_price,main_image_url,stock,enabled')
        .in('product_id', slice);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const byId = new Map(
        ((data ?? []) as Record<string, unknown>[]).map(row => [String(row.product_id ?? ''), row]),
      );
      for (const id of slice) {
        if (products.length >= limit) break;
        const row = byId.get(id);
        if (!row) continue;
        if (toProductNumber(row.stock) <= 0) continue;
        if (row.enabled === false) continue;
        const item = mapCardRow(id, row);
        if (item.name !== '' && item.image !== '' && item.price > 0) products.push(item);
      }
    }

    const hasMore = cursor < ordered.length;
    return NextResponse.json(
      {
        products,
        seed,
        nextCursor: hasMore ? String(cursor) : null,
        hasMore,
        total: ordered.length,
      },
      { headers: { 'cache-control': 'private, no-store' } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Just-for-you request failed.' },
      { status: 500 },
    );
  }
}
