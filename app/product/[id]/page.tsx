import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { Metadata } from 'next';
import { getSupabaseAdmin } from '@/lib/supabase';
import type { Product } from '@/lib/products';
import { parseDbReviews, parseDbSpecs } from '@/lib/product-fields';
import { toOgImage, OG_WIDTH, OG_HEIGHT } from '@/lib/og-image';
import ProductDetail from './ProductDetail';
import JsonLd from '@/components/JsonLd';
import ShopFaq from '@/components/ShopFaq';
import ProductPrice from '@/components/ProductPrice';
import {
  SITE_URL as SEO_SITE_URL,
  buildProductJsonLd,
  buildBreadcrumbJsonLd,
} from '@/lib/seo';

// Database-only: no hardcoded /product/1 or static params.
// Unknown IDs render the Next.js 404 (notFound) instead of a placeholder.
export async function generateStaticParams() {
  return [];
}

export const dynamicParams = true;

// Admin edits must hit /product/xxx immediately: never statically cache the
// detail page, always render it live from Supabase on each request.
export const dynamic = 'force-dynamic';
export const revalidate = 0;

function toProductNumber(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function toTextList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean);
  if (value == null) return [];
  const raw = String(value).trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(item => String(item).trim()).filter(Boolean);
  } catch {
    /* fall through to comma split */
  }
  return raw.split(',').map(item => item.trim()).filter(Boolean);
}

function toReviewList(value: unknown): { text: string; name: string; avatar?: string }[] {
  return parseDbReviews(value);
}

function supabaseRowToProduct(id: string, row: Record<string, unknown>): Product {
  const dbText = (value: unknown): string => String(value ?? '').trim();
  // Unpack plain text or JSONB (string | string[] | object) into display text.
  const dbRichText = (value: unknown): string => {
    if (value == null) return '';
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) {
      return value.map(dbRichText).filter(Boolean).join('\n');
    }
    if (typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const preferred =
        record.text ?? record.detail ?? record.value ?? record.content ?? record.description;
      if (typeof preferred === 'string' && preferred.trim()) return preferred.trim();
      return Object.values(record).map(dbRichText).filter(Boolean).join('\n');
    }
    return String(value).trim();
  };
  const colors = toTextList(row.color ?? row.colors);
  const sizes = toTextList(row.size ?? row.sizes);
  const stock = row.stock == null || row.stock === '' ? 0 : toProductNumber(row.stock);
  const specifications = parseDbSpecs(row.specifications);
  const gallery = toTextList(row.gallery_images_url ?? row.gallery);
  const name = dbText(row.name);
  const image = dbText(row.main_image_url);
  // Exact contract: Specification tab <- product.specifications.
  // Description <p> + Information tab <- description, then the information
  // column, then seo_description (populated for every product), then a line
  // built from the row's own name/brand/category — never blank, no hardcode.
  const detailed =
    [row.description, row.information].map(dbRichText).find(text => text) ||
    dbRichText(row.seo_description);
  const brandText = dbText(row.brand);
  const categoryText = dbText(row.category);
  const generatedLine = [
    name,
    brandText && brandText.toUpperCase() !== 'NO BRAND' ? `by ${brandText}` : '',
    categoryText ? `in the ${categoryText} range` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const description = detailed || generatedLine;
  const price = toProductNumber(row.price);
  return {
    id,
    name,
    price,
    priceStr: `$${price.toFixed(2)}`,
    image,
    images: gallery.length > 0 ? gallery : undefined,
    description,
    rating: toProductNumber(row.rating),
    reviewCount: row.review_count == null ? 0 : toProductNumber(row.review_count),
    originalPrice: row.original_price == null || row.original_price === '' ? undefined : toProductNumber(row.original_price),
    originalPriceStr:
      row.original_price == null || row.original_price === ''
        ? undefined
        : `$${toProductNumber(row.original_price).toFixed(2)}`,
    colors: colors.length > 0 ? colors : undefined,
    sizes: sizes.length > 0 ? sizes : undefined,
    stock,
    sku: dbText(row.sku) || undefined,
    brand: brandText || undefined,
    category: categoryText || undefined,
    seoDescription: dbRichText(row.seo_description) || undefined,
    specifications: specifications.length > 0 ? specifications : undefined,
    information: description || undefined,
    reviews: toReviewList(row.reviews),
  };
}

const getLiveProduct = cache(async function getLiveProduct(id: string): Promise<Product | null> {
  try {
    const supabase = getSupabaseAdmin();
    // Fetch the product and its live reviews in parallel — they're independent,
    // so this turns two sequential round trips into one. Also select only the
    // columns this page actually renders: `select('*')` additionally pulled the
    // heavy search columns (notably the 384-dim `embedding` vector plus
    // `search_vector`/`search_text`/`name_norm`), bloating every payload.
    const [productRes, reviewRes] = await Promise.all([
      supabase
        .from('product')
        .select(
          'name, main_image_url, price, original_price, rating, review_count, stock, description, information, seo_description, brand, category, sku, color, size, specifications, gallery_images_url, reviews',
        )
        .eq('product_id', id)
        .maybeSingle(),
      // Live customer reviews from the reviews table (newest first). This is the
      // real source; the product.reviews JSONB column is only a fallback for
      // admin-entered testimonials when no live reviews exist yet.
      supabase
        .from('reviews')
        .select('rating, text, user_name, user_photo, created_at')
        .eq('product_id', id)
        .order('created_at', { ascending: false }),
    ]);
    const { data, error } = productRes;
    if (error || !data) return null;
    const row = data as Record<string, unknown>;
    const liveReviews = (reviewRes.data ?? [])
      .map(item => ({
        text: String(item.text ?? '').trim(),
        name: String(item.user_name ?? '').trim() || 'Verified buyer',
        avatar: String(item.user_photo ?? '').trim() || undefined,
        rating: Number(item.rating ?? 0) || undefined,
      }))
      .filter(item => item.text);

    const base = supabaseRowToProduct(id, row);
    // Prefer live reviews; fall back to the admin-entered JSONB reviews column.
    const reviews = liveReviews.length > 0 ? liveReviews : base.reviews ?? [];
    // Headline rating + count come from the live reviews when present,
    // otherwise fall back to the stored product.rating / review_count columns.
    const rated = liveReviews
      .map(item => item.rating)
      .filter((n): n is number => typeof n === 'number' && n > 0);
    const rating =
      rated.length > 0
        ? Math.round((rated.reduce((sum, n) => sum + n, 0) / rated.length) * 10) / 10
        : base.rating;
    const reviewCount = liveReviews.length > 0 ? liveReviews.length : base.reviewCount;

    return { ...base, reviews, rating, reviewCount };
  } catch {
    /* database unreachable — treat as missing so the route 404s */
  }
  return null;
});

// Social sharing (Open Graph / Twitter) — per-product preview card.
// WhatsApp/Facebook read these so a shared product link shows the product
// image + name + price. metadataBase in the root layout resolves relative URLs.
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');
const DEFAULT_OG = `${SITE_URL}/images/og-default.jpg`;

function absoluteUrl(url: string): string {
  const value = (url || '').trim();
  if (!value) return DEFAULT_OG;
  if (/^https?:\/\//i.test(value)) return value;
  return `${SITE_URL}${value.startsWith('/') ? '' : '/'}${value}`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const product = await getLiveProduct(id);
  const url = `${SITE_URL}/product/${id}`;

  if (!product) {
    return {
      title: 'Product not found',
      alternates: { canonical: url },
      openGraph: {
        title: 'Product not found',
        images: [{ url: DEFAULT_OG, width: OG_WIDTH, height: OG_HEIGHT, type: 'image/jpeg', alt: 'Chitra Tech' }],
      },
    };
  }

  const title = product.name || 'Product';
  // Price first in the preview text: WhatsApp/Facebook show title +
  // description + image, so the price has to live in the description.
  const priceText =
    Number(product.price) > 0
      ? `Rs.${Number(product.price).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
      : '';
  const detail = (product.seoDescription || product.description || '')
    .replace(/\s+/g, ' ')
    .trim();
  const blurb = [priceText, detail || `Buy ${title} at Chitra Tech. Fast delivery across Nepal.`]
    .filter(Boolean)
    .join(' — ')
    .slice(0, 200);
  // Share image: a 1200x630 JPEG derived from the product's Cloudinary
  // image (see lib/og-image.ts). The page's own <img> keeps the original.
  const og = toOgImage(absoluteUrl(product.image), DEFAULT_OG);
  const ogImage = {
    url: og.url,
    ...(og.width ? { width: og.width } : {}),
    ...(og.height ? { height: og.height } : {}),
    ...(og.type ? { type: og.type } : {}),
    alt: title,
  };

  return {
    title,
    description: blurb,
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      siteName: 'Chitra Tech',
      title,
      description: blurb,
      url,
      images: [ogImage],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description: blurb,
      images: [og.url],
    },
  };
}

type RelatedProduct = {
  id: string;
  name: string;
  price: number;
  originalPrice?: number;
  image: string;
  href: string;
};

// Same-category products for internal linking (server-rendered links help
// crawlers discover the catalogue from every product page).
async function getRelatedProducts(product: Product): Promise<RelatedProduct[]> {
  const category = (product.category ?? '').trim();
  if (!category) return [];
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('product')
      .select('product_id, name, price, original_price, main_image_url, stock')
      .ilike('category', category)
      .neq('product_id', String(product.id))
      .order('stock', { ascending: false })
      .limit(6);
    return ((data ?? []) as Record<string, unknown>[])
      .map(row => {
        const rid = String(row.product_id ?? '').trim();
        const price = toProductNumber(row.price);
        const original = row.original_price == null || row.original_price === '' ? NaN : toProductNumber(row.original_price);
        return {
          id: rid,
          name: String(row.name ?? '').trim(),
          price,
          originalPrice: Number.isFinite(original) && original > price ? original : undefined,
          image: String(row.main_image_url ?? '').trim(),
          href: `/product/${encodeURIComponent(rid)}`,
        };
      })
      .filter(item => item.id && item.name);
  } catch {
    return [];
  }
}

export default async function ProductPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const product = await getLiveProduct(id);
  if (!product) notFound();

  const url = `${SEO_SITE_URL}/product/${id}`;
  const images = [product.image, ...(product.images ?? [])]
    .map(item => absoluteUrl(item))
    .filter((value, index, all) => value && all.indexOf(value) === index);
  const productJsonLd = buildProductJsonLd({
    id,
    name: product.name,
    description: (product.seoDescription || product.description || '').replace(/\s+/g, ' ').trim(),
    images,
    price: Number(product.price) || 0,
    stock: Number(product.stock) || 0,
    brand: product.brand,
    sku: product.sku,
    category: product.category,
    rating: Number(product.rating) || 0,
    reviewCount: Number(product.reviewCount) || 0,
    reviews: product.reviews,
  });
  const breadcrumbJsonLd = buildBreadcrumbJsonLd([
    { name: 'Home', url: `${SEO_SITE_URL}/` },
    { name: 'Product', url: `${SEO_SITE_URL}/product` },
    { name: product.name, url },
  ]);
  const related = await getRelatedProducts(product);

  return (
    <>
      {productJsonLd ? <JsonLd data={productJsonLd} /> : null}
      <JsonLd data={breadcrumbJsonLd} />
      <ProductDetail key={id} product={product} />
      {related.length > 0 ? (
        <section className="pb-10 lg:pb-16">
          <div className="max-w-7xl mx-auto px-4 lg:px-6">
            <h2 className="mb-8 text-2xl sm:text-3xl lg:text-4xl font-medium text-gray-800 -tracking-[1px]">
              Related products
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-y-11 gap-x-6 items-stretch">
              {related.map(item => (
                <article key={item.id} className="flex h-full flex-col">
                  <div className="bg-gray-50 block mb-5 rounded-xl relative group overflow-hidden">
                    <a className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl relative z-10" href={item.href}>
                      <img className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-110" alt={item.name} src={item.image} loading="lazy" />
                    </a>
                  </div>
                  <div className="mb-4 flex flex-1 flex-col">
                    <h3 className="flex min-h-12 items-start text-base font-medium text-gray-900">
                      <a className="line-clamp-2" href={item.href}>
                        {item.name}
                      </a>
                    </h3>
                    <ProductPrice price={item.price} originalPrice={item.originalPrice} size="sm" />
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      ) : null}
      <ShopFaq heading="Good to know before you order" />
    </>
  );
}
