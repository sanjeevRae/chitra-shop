import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { GUIDES, guideBySlug } from '@/lib/guides';
import { fetchShopProducts } from '@/lib/shop-products';
import { SITE_URL } from '@/lib/seo';
import JsonLd from '@/components/JsonLd';
import ProductPrice from '@/components/ProductPrice';

export const revalidate = 3600;

export function generateStaticParams() {
  return GUIDES.map(g => ({ slug: g.slug }));
}

type PageProps = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const guide = guideBySlug(slug);
  if (!guide) return {};
  return {
    title: guide.title,
    description: guide.description,
    alternates: { canonical: `${SITE_URL}/guides/${guide.slug}` },
    openGraph: {
      type: 'article',
      siteName: 'Chitra Tech',
      title: guide.title,
      description: guide.description,
      url: `${SITE_URL}/guides/${guide.slug}`,
    },
  };
}

export default async function GuidePage({ params }: PageProps) {
  const { slug } = await params;
  const guide = guideBySlug(slug);
  if (!guide) notFound();

  const categorySlug = guide.category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const guideParams = new URLSearchParams({ limit: '12', category: categorySlug, inStock: '1', sort: 'price-asc' });
  if (guide.maxPrice) guideParams.set('maxPrice', String(guide.maxPrice));
  if (guide.minPrice) guideParams.set('minPrice', String(guide.minPrice));
  const { body } = await fetchShopProducts(guideParams).catch(() => ({ body: { products: [] } }));
  const products = Array.isArray((body as { products?: unknown[] }).products)
    ? ((body as { products: { id: string; name: string; price: number; originalPrice?: number; image: string; href: string; brand?: string }[] }).products)
    : [];

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article',
        headline: guide.title,
        description: guide.description,
        author: { '@type': 'Organization', name: 'Chitra Tech' },
        publisher: { '@type': 'Organization', name: 'Chitra Tech', url: SITE_URL },
        mainEntityOfPage: `${SITE_URL}/guides/${guide.slug}`,
      },
      {
        '@type': 'ItemList',
        name: guide.title,
        itemListElement: products.map((p, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          url: `${SITE_URL}${p.href}`,
          name: p.name,
        })),
      },
      {
        '@type': 'FAQPage',
        mainEntity: guide.faqs.map(f => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };

  return (
    <main>
      <JsonLd data={jsonLd} />
      <section className="py-10 lg:py-16">
        <div className="mx-auto max-w-4xl px-4 lg:px-6">
          <p className="mb-3 text-sm text-gray-500">
            <a href="/guides" className="text-violet-700 hover:underline">Buying Guides</a> / {guide.category}
          </p>
          <h1 className="mb-6 text-3xl font-medium -tracking-[1px] text-gray-800 lg:text-4xl">{guide.title}</h1>
          {guide.intro.map((para, i) => (
            <p key={i} className="mb-5 text-base leading-7 text-gray-600">{para}</p>
          ))}

          <h2 className="mb-4 mt-10 text-2xl font-semibold text-gray-900">Quick tips before you buy</h2>
          <ul className="mb-10 list-disc space-y-2 pl-6 text-base leading-7 text-gray-600">
            {guide.tips.map(tip => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>

          {products.length > 0 ? (
            <>
              <h2 className="mb-4 mt-10 text-2xl font-semibold text-gray-900">
                {guide.category} price in Nepal
              </h2>
              <div className="mb-10 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-gray-500">
                      <th className="py-2 pr-4 font-medium">Model</th>
                      <th className="py-2 pr-4 font-medium">Brand</th>
                      <th className="py-2 font-medium">Price in Nepal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.slice(0, 8).map(p => (
                      <tr key={p.id} className="border-b border-gray-100">
                        <td className="py-2 pr-4">
                          <a className="text-violet-700 hover:underline" href={p.href}>{p.name}</a>
                        </td>
                        <td className="py-2 pr-4 text-gray-600">{p.brand ?? '—'}</td>
                        <td className="py-2 font-medium text-gray-900">
                          Rs. {Number(p.price).toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          <h2 className="mb-6 text-2xl font-semibold text-gray-900">
            In-stock {guide.category} options in Nepal
          </h2>
          {products.length === 0 ? (
            <p className="text-base text-gray-500">
              Stock changes daily. <a className="text-violet-700 hover:underline" href={`/product?category=${categorySlug}`}>See the current {guide.category} range</a>.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-x-5 gap-y-10 sm:grid-cols-3">
              {products.map(item => (
                <article key={item.id} className="flex h-full flex-col">
                  <div className="group relative mb-4 block overflow-hidden rounded-xl bg-gray-50">
                    <a className="relative z-10 flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl" href={item.href}>
                      <img className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-110" alt={item.name} src={item.image} loading="lazy" />
                    </a>
                  </div>
                  <div className="mb-4 flex flex-1 flex-col">
                    {item.brand ? (
                      <span className="mb-1 text-xs font-semibold uppercase tracking-wide text-violet-600">{item.brand}</span>
                    ) : null}
                    <h3 className="flex min-h-12 items-start text-base font-medium text-gray-900">
                      <a className="line-clamp-2" href={item.href}>{item.name}</a>
                    </h3>
                    <ProductPrice price={item.price} originalPrice={item.originalPrice} size="sm" />
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className="mt-8 text-base text-gray-600">
            <a className="font-medium text-violet-700 hover:underline" href={`/product?category=${categorySlug}`}>
              Browse all {guide.category} products with filters
            </a>{' '}
            — Cash on Delivery, delivery to all 77 districts, fee Rs. 100 to Rs. 185 by district.
          </p>

          <h2 className="mb-4 mt-12 text-2xl font-semibold text-gray-900">Common questions</h2>
          <div className="space-y-5">
            {guide.faqs.map(f => (
              <div key={f.q}>
                <h3 className="mb-1 font-semibold text-gray-900">{f.q}</h3>
                <p className="text-base leading-7 text-gray-600">{f.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
