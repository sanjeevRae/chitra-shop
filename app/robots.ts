import type { MetadataRoute } from 'next';

// Same resolution order as app/layout.tsx so the declared sitemap origin always
// matches the canonical origin used by metadataBase / our OG tags.
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');

// Private / transactional paths no crawler needs. /thank-you is NOT here:
// it carries a noindex meta tag, which Google can only see if it may crawl
// the page. Repeated in every group — robots groups do not inherit the
// wildcard group's disallows.
const DISALLOW = ['/admin', '/api/', '/cart', '/checkout', '/orders', '/profile'];

// Search and answer-engine crawlers are named explicitly so their access
// never depends on wildcard interpretation: OAI-SearchBot (ChatGPT search),
// PerplexityBot (Perplexity search), Claude-SearchBot (Claude search).
const SEARCH_BOTS = ['OAI-SearchBot', 'PerplexityBot', 'Claude-SearchBot'];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        // /admin 404s without a session cookie; /api/ is not for crawlers; the
        // rest are logged-in or transactional pages with no index value.
        disallow: DISALLOW,
      },
      ...SEARCH_BOTS.map(userAgent => ({
        userAgent,
        allow: '/',
        disallow: DISALLOW,
      })),
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
