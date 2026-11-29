import type { SupabaseClient } from '@supabase/supabase-js';
import type { Product } from '@/data/products';
import { parseDbReviews, parseDbSpecs } from '@/lib/product-fields';
import { buildSemanticText, embedText } from '@/lib/product-embeddings';

// Shared product row <-> Product mapping and save path. Used by /api/admin
// (single-product save) and /api/admin/products-import (bulk CSV import) so
// both write products through exactly the same mapper.

export const PRODUCT_TABLE = 'product';

export type ProductRow = {
  product_id: string;
  sku?: string | null;
  name: string;
  description?: string | null;
  information?: string | null;
  category?: string | null;
  brand?: string | null;
  price?: number | string | null;
  specifications?: unknown;
  reviews?: unknown;
  variants?: unknown;
  variant_prices?: unknown;
  main_image_url?: string | null;
  gallery_images_url?: string | null;
  color?: string | null;
  cloudinary_account?: 'products_1' | 'products_2' | 'general';
  size?: string | null;
  original_price?: number | string | null;
  rating?: number | string | null;
  review_count?: number | string | null;
  stock?: number | string | null;
  tag?: string | null;
  link_href?: string | null;
  enabled?: boolean | null;
  featured_order?: number | string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  seo_keywords?: string[] | null;
  og_image?: string | null;
  canonical_path?: string | null;
};

export function asText(value: unknown): string | undefined {
  if (value == null) return undefined;
  const text = String(value).trim();
  return text ? text : undefined;
}

export function asList(value: unknown): string[] | undefined {
  const raw = asText(value);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(item => String(item)).filter(Boolean);
  } catch {
    /* not JSON — fall through to comma split */
  }
  return raw.split(',').map(item => item.trim()).filter(Boolean);
}

export function rowToProduct(row: ProductRow): Product {
  const color = asText(row.color);
  return {
    id: String(row.product_id),
    sku: asText(row.sku),
    brand: asText(row.brand),
    name: row.name,
    category: row.category ?? '',
    price: Number(row.price ?? 0),
    originalPrice: row.original_price == null ? undefined : Number(row.original_price),
    image: row.main_image_url ?? '',
    images: asList(row.gallery_images_url),
    description: row.description ?? '',
    information: asText(row.information),
    sizes: asList(row.size),
    colors: color ? [{ name: color, hex: '' }] : undefined,
    specifications: parseDbSpecs(row.specifications).length > 0 ? parseDbSpecs(row.specifications) : undefined,
    reviews: parseDbReviews(row.reviews).length > 0 ? parseDbReviews(row.reviews) : undefined,
    rating: Number(row.rating ?? 0),
    reviewCount: row.review_count == null ? undefined : Number(row.review_count),
    stock: row.stock == null ? undefined : Number(row.stock),
    tag: row.tag ?? undefined,
    linkHref: row.link_href ?? undefined,
    enabled: row.enabled ?? undefined,
    featuredOrder: row.featured_order == null ? undefined : Number(row.featured_order),
    seoTitle: row.seo_title ?? undefined,
    seoDescription: row.seo_description ?? undefined,
    seoKeywords: row.seo_keywords ?? undefined,
    ogImage: row.og_image ?? undefined,
    canonicalPath: row.canonical_path ?? undefined,
    cloudinaryAccount: row.cloudinary_account ?? undefined,
  };
}

export function productToRow(product: Product) {
  const row: Record<string, unknown> = {
    product_id: product.id,
    name: product.name,
  };
  const put = (column: string, value: unknown) => {
    if (value !== undefined) row[column] = value;
  };
  put('description', product.description);
  put('information', product.information);
  put('category', product.category);
  put('brand', asText(product.brand));
  put('sku', asText(product.sku));
  put('price', product.price === undefined ? undefined : Number(product.price));
  put(
    'specifications',
    product.specifications?.length
      ? JSON.stringify(
          product.specifications
            .map(item => ({
              label: String(item?.label ?? '').trim(),
              value: String(item?.value ?? '').trim(),
            }))
            .filter(item => item.label || item.value),
        )
      : undefined,
  );
  put(
    'reviews',
    product.reviews?.length
      ? JSON.stringify(
          product.reviews
            .map(item => ({
              text: String(item?.text ?? '').trim(),
              name: String(item?.name ?? 'Verified buyer').trim() || 'Verified buyer',
              ...(String(item?.avatar ?? '').trim() ? { avatar: String(item?.avatar).trim() } : {}),
            }))
            .filter(item => item.text),
        )
      : undefined,
  );
  put('main_image_url', product.image);
  put('gallery_images_url', product.images ? JSON.stringify(product.images) : undefined);
  put('color', product.colors?.length ? product.colors.map(color => color.name).join(', ') : undefined);
  put('size', product.sizes?.length ? product.sizes.join(', ') : undefined);
  put('original_price', product.originalPrice);
  put('rating', product.rating);
  put('review_count', product.reviewCount);
  put('stock', product.stock);
  put('tag', product.tag);
  put('link_href', product.linkHref);
  put('enabled', product.enabled);
  put('featured_order', product.featuredOrder);
  put('seo_title', product.seoTitle);
  put('seo_description', product.seoDescription);
  put('seo_keywords', product.seoKeywords);
  put('og_image', product.ogImage);
  put('canonical_path', product.canonicalPath);
  put('cloudinary_account', product.cloudinaryAccount);
  return row;
}

// The BEFORE UPDATE trigger nulls `embedding` when semantic fields change
// (name/brand/category/tag/description); regenerate it right after each admin
// save with the local server-only model so semantic search stays fresh
// without re-running the backfill. Best effort: on failure the row keeps
// embedding = null and scripts/backfill-embeddings.mjs heals it later.
export async function refreshProductEmbedding(supabase: SupabaseClient, productId: string): Promise<void> {
  if (!productId) return;
  try {
    const { data } = await supabase
      .from(PRODUCT_TABLE)
      .select('name,brand,category,tag,description')
      .eq('product_id', productId)
      .maybeSingle();
    if (!data) return;
    const vector = await embedText(buildSemanticText(data as Record<string, unknown>));
    if (!vector) return;
    await supabase.from(PRODUCT_TABLE).update({ embedding: vector }).eq('product_id', productId);
  } catch {
    // Leave embedding null; the backfill script regenerates it later.
  }
}

// Writes a product row, tolerating columns that do not exist on the `product`
// table by dropping the column named in the Postgres error and retrying.
// opts.skipEmbedding: bulk imports pass true when no semantic field changed
// (the BEFORE UPDATE trigger only nulls the embedding on semantic changes).
// opts.insertOnly: creates use a plain INSERT so a raced duplicate
// product_id fails instead of silently overwriting an existing product.
export async function saveProductRow(
  supabase: SupabaseClient,
  product: Product,
  opts?: { skipEmbedding?: boolean; insertOnly?: boolean },
): Promise<string | null> {
  const working: Record<string, unknown> = productToRow(product);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const query = supabase.from(PRODUCT_TABLE);
    const { error } = opts?.insertOnly
      ? await query.insert(working)
      : await query.upsert(working, { onConflict: 'product_id' });
    if (!error) {
      if (!opts?.skipEmbedding) {
        await refreshProductEmbedding(supabase, String(working.product_id ?? ''));
      }
      return null;
    }
    const message = String(error.message ?? '');
    const match = /column "([^"]+)"/i.exec(message) ?? /'([^']+)' column/i.exec(message) ?? /column (\S+) of relation/i.exec(message);
    const column = match?.[1];
    if (column && column in working) {
      delete working[column];
      continue;
    }
    return error.message;
  }
  return 'Could not save product row.';
}
