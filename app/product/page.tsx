import type { Metadata } from 'next';
import { fetchShopProducts } from '@/lib/shop-products';
import { getSupabaseAdmin } from '@/lib/supabase';
import { SITE_URL } from '@/lib/seo';
import ProductCatalogClient, { type CatalogSeed } from './ProductCatalogClient';

// Server-rendered listing shell: metadata + a server-fetched first page, so
// the initial HTML already contains real product links for crawlers and AI
// bots that do not run JavaScript. Filtering / infinite scroll stay in the
// client component, seeded with this first page.

// Matches the client component's first load (6 columns x 7 rows).
const FIRST_LOAD_LIMIT = 42;

type PageProps = {
  searchParams: Promise<{ category?: string; search?: string; brand?: string }>;
};

async function resolveCategoryName(category: string): Promise<string> {
  if (!category) return '';
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('category')
      .select('name')
      .eq('id', category)
      .maybeSingle();
    return String((data as { name?: unknown } | null)?.name ?? '').trim();
  } catch {
    return '';
  }
}

async function buildSeed(category: string, search: string): Promise<CatalogSeed> {
  const params = new URLSearchParams({ limit: String(FIRST_LOAD_LIMIT) });
  if (category) params.set('category', category);
  if (search) params.set('search', search);
  const [{ body }, categoryName] = await Promise.all([
    fetchShopProducts(params).catch(() => ({
      status: 500,
      body: { products: [], nextCursor: null, hasMore: false },
    })),
    resolveCategoryName(category),
  ]);
  const result = body as { products?: CatalogSeed['products']; nextCursor?: string | null; hasMore?: boolean; total?: number };
  return {
    category,
    search,
    products: Array.isArray(result.products) ? result.products : [],
    nextCursor: typeof result.nextCursor === 'string' ? result.nextCursor : null,
    hasMore: result.hasMore === true,
    categoryName,
    total: typeof result.total === 'number' ? result.total : undefined,
  };
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const { category = '', search = '', brand = '' } = await searchParams;
  const categoryName = await resolveCategoryName(String(category).trim());
  const brandName = String(brand).split(',')[0].trim();
  const title = search
    ? `Search results for "${String(search).trim()}"`
    : brandName
      ? `${brandName} Products — Buy Online in Nepal`
      : categoryName
        ? `${categoryName} — Buy Online in Nepal`
        : 'Shop All Products — Electronics & Gadgets in Nepal';
  return {
    title,
    description:
      'Browse electronics, gadgets, audio, power banks, mobile accessories and more at Chitra Tech — delivered to all 77 districts of Nepal with Cash on Delivery.',
    alternates: { canonical: `${SITE_URL}/product` },
    // Search-result URLs are infinite variations of the listing — keep them
    // crawlable for the SearchAction but out of the index.
    ...(search ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      type: 'website',
      siteName: 'Chitra Tech',
      title,
      url: `${SITE_URL}/product`,
    },
  };
}

export default async function ProductCatalogPage({ searchParams }: PageProps) {
  const { category = '', search = '' } = await searchParams;
  const seed = await buildSeed(String(category).trim(), String(search).trim());
  return <ProductCatalogClient seed={seed} />;
}
