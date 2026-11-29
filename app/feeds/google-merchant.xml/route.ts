import { fetchFeedProducts, buildGoogleMerchantXml } from '@/lib/product-feed';

// Google Merchant Center product feed (RSS 2.0). Public, unauthenticated —
// Merchant Center fetches it on a schedule the account owner configures.
// Cached for an hour at the edge; price/stock changes propagate within that
// window. Note: feed validity does not by itself make Nepal an eligible
// Shopping target country — that is decided in the Merchant Center account.
export const revalidate = 3600;

export async function GET() {
  try {
    const products = await fetchFeedProducts();
    return new Response(buildGoogleMerchantXml(products), {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch {
    return new Response('Feed temporarily unavailable', { status: 503 });
  }
}
