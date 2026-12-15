import type { Metadata } from 'next';
import { GUIDES } from '@/lib/guides';
import { SITE_URL } from '@/lib/seo';

export const metadata: Metadata = {
  title: 'Buying Guides — Electronics Advice for Nepal',
  description:
    'Honest buying guides for power banks, earbuds, smart watches and WiFi routers in Nepal, with real in-stock products, prices in NPR and Cash on Delivery nationwide.',
  alternates: { canonical: `${SITE_URL}/guides` },
};

export default function GuidesPage() {
  return (
    <main>
      <section className="py-10 lg:py-16">
        <div className="mx-auto max-w-7xl px-4 lg:px-6">
          <h1 className="mb-2 text-3xl font-medium -tracking-[1px] text-gray-800 lg:text-4xl">Buying Guides</h1>
          <p className="mb-10 max-w-2xl text-base text-gray-500">
            Simple, honest advice for buying electronics in Nepal. Every guide shows real in-stock
            products with prices in NPR, delivered to all 77 districts with Cash on Delivery.
          </p>
          <div className="grid gap-5 sm:grid-cols-2">
            {GUIDES.map(guide => (
              <a
                key={guide.slug}
                href={`/guides/${guide.slug}`}
                className="rounded-2xl border border-gray-100 bg-gray-50 p-6 transition hover:border-violet-200 hover:bg-violet-50"
              >
                <h2 className="mb-2 text-xl font-semibold text-gray-900">{guide.title}</h2>
                <p className="text-base text-gray-500">{guide.description}</p>
              </a>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
