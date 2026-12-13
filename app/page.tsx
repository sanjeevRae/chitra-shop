import type { Metadata } from 'next';
import HomePage from '@/components/HomePage';
import ShopFaq from '@/components/ShopFaq';
import { fetchShopProducts, type CardProduct } from '@/lib/shop-products';
import { fetchHeroBannerItems } from '@/lib/hero-banners';
import { SITE_URL } from '@/lib/seo';

// Server shell for the homepage: canonical metadata + a server-fetched
// product seed for the Just For You grid, so the initial HTML contains real
// product links for crawlers and AI bots. All interactive sections stay in
// the client HomePage component. The FAQ section below it is plain
// server-rendered HTML (delivery / COD / returns answers).

export const metadata: Metadata = {
  alternates: { canonical: `${SITE_URL}/` },
};

async function getSeedProducts(): Promise<CardProduct[]> {
  try {
    const { body } = await fetchShopProducts(new URLSearchParams({ limit: '12', inStock: '1' }));
    const result = body as { products?: CardProduct[] };
    return Array.isArray(result.products) ? result.products : [];
  } catch {
    return [];
  }
}

export default async function Page() {
  const [seed, heroItems] = await Promise.all([getSeedProducts(), fetchHeroBannerItems()]);
  return (
    <>
      <HomePage
        initialJustForYou={seed.length > 0 ? seed : undefined}
        initialHeroItems={heroItems.length > 0 ? heroItems : undefined}
      />
      <ShopFaq />
    </>
  );
}
