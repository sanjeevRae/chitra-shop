import type { Metadata } from 'next';
import { SITE_URL } from '@/lib/seo';

// Just For You is a randomised, per-visitor selection — crawlable (so the
// product links in it can be discovered) but kept out of the index.
export const metadata: Metadata = {
  title: 'Just For You',
  description: 'A changing selection of electronics and gadgets picked for you at Chitra Tech, Nepal.',
  alternates: { canonical: `${SITE_URL}/shop/just-for-you` },
  robots: { index: false, follow: true },
};

export default function JustForYouLayout({ children }: { children: React.ReactNode }) {
  return children;
}
