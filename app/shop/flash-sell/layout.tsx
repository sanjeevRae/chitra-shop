import type { Metadata } from 'next';
import { SITE_URL } from '@/lib/seo';

// The flash-sell page is a client component (no metadata export possible),
// so its metadata lives here.
export const metadata: Metadata = {
  title: 'Flash Sell — Deals & Discounts',
  description:
    'Limited-time deals on electronics and gadgets at Chitra Tech, Nepal. Discounted prices with delivery to all 77 districts and Cash on Delivery.',
  alternates: { canonical: `${SITE_URL}/shop/flash-sell` },
  openGraph: {
    type: 'website',
    siteName: 'Chitra Tech',
    title: 'Flash Sell — Deals & Discounts | Chitra Tech',
    url: `${SITE_URL}/shop/flash-sell`,
  },
};

export default function FlashSellLayout({ children }: { children: React.ReactNode }) {
  return children;
}
