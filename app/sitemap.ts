import type { MetadataRoute } from 'next';
import { getSupabaseAdmin } from '@/lib/supabase';

// Same resolution order as app/layout.tsx — keeps sitemap URLs aligned with
// metadataBase so every entry resolves to the same origin as our OG tags.
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');

// Regenerate hourly so newly added products land in the sitemap without a
// redeploy, without hammering Supabase on every request.
export const revalidate = 3600;

const BATCH_SIZE = 1000; // PostgREST hard-caps a single page at 1000 rows.
const MAX_PRODUCTS = 10000;

// Public, crawl-worthy pages only. Admin (404s without a session) and the
// logged-in / transactional flows are excluded and also disallowed in robots.txt.
const STATIC_PAGES: MetadataRoute.Sitemap = [
  { url: `${SITE_URL}/`, changeFrequency: 'daily', priority: 1 },
  { url: `${SITE_URL}/product`, changeFrequency: 'daily', priority: 0.9 },
  { url: `${SITE_URL}/shop/flash-sell`, changeFrequency: 'daily', priority: 0.7 },
  { url: `${SITE_URL}/guides`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/guides/best-power-bank-nepal`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/guides/best-wireless-earbuds-nepal`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/guides/best-smart-watch-nepal`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/guides/best-wifi-router-nepal`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/guides/best-earbuds-under-3000-nepal`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/guides/best-power-bank-under-5000-nepal`, changeFrequency: 'weekly', priority: 0.8 },
  { url: `${SITE_URL}/delivery`, changeFrequency: 'monthly', priority: 0.8 },
  { url: `${SITE_URL}/shipping-policy`, changeFrequency: 'yearly', priority: 0.3 },
  { url: `${SITE_URL}/refund-policy`, changeFrequency: 'yearly', priority: 0.3 },
  { url: `${SITE_URL}/terms-of-service`, changeFrequency: 'yearly', priority: 0.3 },
];

// Walks public.product in 1000-row pages and turns each product_id into a
// /product/<id> URL. Never throws: if Supabase is unreachable or env vars are
// missing at build time we simply ship the static pages, so /sitemap.xml always
// renders. Only `product_id` is selected — the table is wide (embedding vector,
// search_vector) and none of that belongs in a sitemap.
async function getProductUrls(): Promise<MetadataRoute.Sitemap> {
  try {
    const supabase = getSupabaseAdmin();
    const urls: MetadataRoute.Sitemap = [];

    for (let offset = 0; offset < MAX_PRODUCTS; offset += BATCH_SIZE) {
      const { data, error } = await supabase
        .from('product')
        .select('product_id, updated_at')
        .order('product_id', { ascending: true })
        .range(offset, offset + BATCH_SIZE - 1);

      if (error || !data || data.length === 0) break;

      const rows = data as unknown as Array<{
        product_id: string | number | null;
        updated_at: string | null;
      }>;
      for (const row of rows) {
        const id = String(row.product_id ?? '').trim();
        if (!id) continue;
        const updated = row.updated_at ? new Date(row.updated_at) : null;
        urls.push({
          url: `${SITE_URL}/product/${encodeURIComponent(id)}`,
          ...(updated && !Number.isNaN(updated.getTime())
            ? { lastModified: updated }
            : {}),
          changeFrequency: 'weekly',
          priority: 0.8,
        });
      }

      if (data.length < BATCH_SIZE) break;
    }

    return urls;
  } catch {
    return [];
  }
}

async function getCategoryAndBrandUrls(): Promise<MetadataRoute.Sitemap> {
  try {
    const supabase = getSupabaseAdmin();
    const urls: MetadataRoute.Sitemap = [];
    const { data: cats } = await supabase.from('category').select('id').limit(200);
    for (const row of (cats ?? []) as { id: unknown }[]) {
      const id = String(row.id ?? '').trim();
      if (id) urls.push({ url: `${SITE_URL}/product?category=${encodeURIComponent(id)}`, changeFrequency: 'daily', priority: 0.85 });
    }
    const { data: brands } = await supabase.from('brand').select('name').limit(300);
    for (const row of (brands ?? []) as { name: unknown }[]) {
      const name = String(row.name ?? '').trim();
      if (name && name.toUpperCase() !== 'NO BRAND') {
        urls.push({ url: `${SITE_URL}/product?brand=${encodeURIComponent(name)}`, changeFrequency: 'weekly', priority: 0.7 });
      }
    }
    return urls;
  } catch {
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [products, landings] = await Promise.all([getProductUrls(), getCategoryAndBrandUrls()]);
  return [...STATIC_PAGES, ...landings, ...products];
}
