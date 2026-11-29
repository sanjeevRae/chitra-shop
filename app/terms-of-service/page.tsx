import type { Metadata } from 'next';
import PolicyPage from '@/components/PolicyPage';

// Admin edits to cms_items must show up without a redeploy.
export const dynamic = 'force-dynamic';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');

export const metadata: Metadata = {
  alternates: { canonical: `${SITE_URL}/terms-of-service` },
  title: 'Terms of Service',
  description: 'Terms of service for using Chitra Tech.',
};

export default function TermsOfServicePage() {
  return <PolicyPage slug="terms-of-service" fallbackTitle="Terms of Service" />;
}
