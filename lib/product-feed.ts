// Product feeds built from the same Supabase source of truth as the shop
// itself. One paged, lean fetch feeds both adapters:
//   - Google Merchant Center RSS 2.0 XML  (/feeds/google-merchant.xml)
//   - OpenAI product-feed JSONL           (/feeds/chatgpt-products.jsonl)
//     (built for future onboarding — OpenAI does not currently list Nepal
//     as a supported target market, so nothing is submitted yet.)
//
// Data rules (both reviewers' corrections applied):
//   - never emit a product with price <= 0, no name or no image;
//   - the displayed selling price is `price`; when original_price is a
//     genuine higher displayed reference price, Google gets price =
//     original_price + sale_price = price (its sale semantics);
//   - 'NO BRAND' is a catalogue placeholder, not a brand — branded items
//     carry g:brand, unbranded ones declare identifier_exists = no;
//   - availability maps from live stock: > 0 in stock, 0 out of stock.

import { getSupabaseAdmin } from '@/lib/supabase';
import { SITE_URL, realBrand } from '@/lib/seo';

export type FeedProduct = {
  id: string;
  title: string;
  description: string;
  link: string;
  image: string;
  additionalImages: string[];
  price: number;
  originalPrice?: number;
  inStock: boolean;
  brand: string;
  category: string;
  sku: string;
};

const BATCH_SIZE = 1000;
const MAX_PRODUCTS = 10000;

function toNumber(value: unknown): number {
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
    /* fall through */
  }
  return raw.split(',').map(item => item.trim()).filter(Boolean);
}

function absoluteUrl(url: string): string {
  const value = (url || '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  return `${SITE_URL}${value.startsWith('/') ? '' : '/'}${value}`;
}

function plainText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(plainText).filter(Boolean).join(' ');
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = record.text ?? record.detail ?? record.value ?? record.content ?? record.description;
    if (typeof preferred === 'string' && preferred.trim()) return preferred.trim();
    return Object.values(record).map(plainText).filter(Boolean).join(' ');
  }
  return String(value).trim();
}

export async function fetchFeedProducts(): Promise<FeedProduct[]> {
  const supabase = getSupabaseAdmin();
  const products: FeedProduct[] = [];

  for (let offset = 0; offset < MAX_PRODUCTS; offset += BATCH_SIZE) {
    const { data, error } = await supabase
      .from('product')
      .select(
        'product_id, name, description, seo_description, main_image_url, gallery_images_url, price, original_price, stock, brand, category, sku',
      )
      .order('product_id', { ascending: true })
      .range(offset, offset + BATCH_SIZE - 1);

    if (error) throw new Error(`Feed product fetch failed: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data as Record<string, unknown>[]) {
      const id = String(row.product_id ?? '').trim();
      const title = String(row.name ?? '').trim();
      const price = toNumber(row.price);
      const image = absoluteUrl(String(row.main_image_url ?? ''));
      if (!id || !title || price <= 0 || !image) continue;

      const original = row.original_price == null || row.original_price === '' ? NaN : toNumber(row.original_price);
      const description =
        plainText(row.seo_description) ||
        plainText(row.description) ||
        `${title} — buy online in Nepal at Chitra Tech with Cash on Delivery.`;
      const gallery = toTextList(row.gallery_images_url)
        .map(absoluteUrl)
        .filter(value => value && value !== image)
        .slice(0, 5);

      products.push({
        id,
        title,
        description: description.slice(0, 5000),
        link: `${SITE_URL}/product/${encodeURIComponent(id)}`,
        image,
        additionalImages: gallery,
        price,
        originalPrice: Number.isFinite(original) && original > price ? original : undefined,
        inStock: toNumber(row.stock) > 0,
        brand: realBrand(row.brand),
        category: String(row.category ?? '').trim(),
        sku: String(row.sku ?? '').trim(),
      });
    }

    if (data.length < BATCH_SIZE) break;
  }

  return products;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatNpr(value: number): string {
  return `${value.toFixed(2)} NPR`;
}

export function buildGoogleMerchantXml(products: FeedProduct[]): string {
  const items = products
    .map(product => {
      const lines = [
        '    <item>',
        `      <g:id>${escapeXml(product.id)}</g:id>`,
        `      <title>${escapeXml(product.title)}</title>`,
        `      <description>${escapeXml(product.description)}</description>`,
        `      <link>${escapeXml(product.link)}</link>`,
        `      <g:image_link>${escapeXml(product.image)}</g:image_link>`,
        ...product.additionalImages.map(
          url => `      <g:additional_image_link>${escapeXml(url)}</g:additional_image_link>`,
        ),
        `      <g:availability>${product.inStock ? 'in_stock' : 'out_of_stock'}</g:availability>`,
        `      <g:condition>new</g:condition>`,
      ];
      if (product.originalPrice) {
        lines.push(`      <g:price>${formatNpr(product.originalPrice)}</g:price>`);
        lines.push(`      <g:sale_price>${formatNpr(product.price)}</g:sale_price>`);
      } else {
        lines.push(`      <g:price>${formatNpr(product.price)}</g:price>`);
      }
      if (product.brand) {
        lines.push(`      <g:brand>${escapeXml(product.brand)}</g:brand>`);
      } else {
        // Genuinely unbranded catalogue items: declare it instead of
        // inventing identifiers.
        lines.push('      <g:identifier_exists>no</g:identifier_exists>');
      }
      if (product.category) {
        lines.push(`      <g:product_type>${escapeXml(product.category)}</g:product_type>`);
      }
      lines.push('    </item>');
      return lines.join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    '  <channel>',
    '    <title>Chitra Tech — Product Feed</title>',
    `    <link>${SITE_URL}</link>`,
    '    <description>Electronics and gadgets from Chitra Tech, Kapan, Kathmandu, Nepal. Prices in NPR, Cash on Delivery available.</description>',
    items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

export function buildChatGptJsonl(products: FeedProduct[]): string {
  // OpenAI product feed shape (their published spec): nine core fields plus
  // geo fields. Availability values per spec: in_stock / out_of_stock.
  return products
    .map(product =>
      JSON.stringify({
        item_id: product.id,
        title: product.title,
        description: product.description,
        url: product.link,
        ...(product.brand ? { brand: product.brand } : {}),
        seller_name: 'Chitra Tech',
        image_url: product.image,
        availability: product.inStock ? 'in_stock' : 'out_of_stock',
        price: formatNpr(product.price),
        target_countries: ['NP'],
        store_country: 'NP',
      }),
    )
    .join('\n');
}
