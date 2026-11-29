import type { Metadata } from 'next';
import PolicyPage from '@/components/PolicyPage';

// Admin edits to cms_items must show up without a redeploy.
export const dynamic = 'force-dynamic';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');

export const metadata: Metadata = {
  alternates: { canonical: `${SITE_URL}/shipping-policy` },
  title: 'Shipping Policy',
  description: 'Shipping times, rates, and delivery information for Chitra Tech orders.',
};

export default function ShippingPolicyPage() {
  return <PolicyPage slug="shipping-policy" fallbackTitle="Shipping Policy" />;
}
