import type { Metadata } from 'next';
import PolicyPage from '@/components/PolicyPage';

// Admin edits to cms_items must show up without a redeploy.
export const dynamic = 'force-dynamic';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');

export const metadata: Metadata = {
  alternates: { canonical: `${SITE_URL}/refund-policy` },
  title: 'Refund Policy',
  description: 'Refund policy for Chitra Tech purchases.',
};

export default function RefundPolicyPage() {
  return <PolicyPage slug="refund-policy" fallbackTitle="Refund Policy" />;
}
