import { fetchFeedProducts, buildChatGptJsonl } from '@/lib/product-feed';

// OpenAI product feed (JSONL), generated and ready for a future merchant
// onboarding. OpenAI's published spec currently targets the US/CA/MX — Nepal
// is not a supported target market yet, so this feed is prepared, not
// submitted. Cached for an hour at the edge.
export const revalidate = 3600;

export async function GET() {
  try {
    const products = await fetchFeedProducts();
    return new Response(buildChatGptJsonl(products), {
      headers: {
        'Content-Type': 'application/jsonl; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch {
    return new Response('Feed temporarily unavailable', { status: 503 });
  }
}
