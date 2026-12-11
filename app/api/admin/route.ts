import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { revalidatePath } from 'next/cache';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/supabase';
import { validateOrigin } from '@/lib/csrf';
import {
  adminSessionExpiry,
  buildAdminSessionCookie,
  buildAdminSessionCookieClear,
  clearAdminLoginAttempts,
  isAdminLoginThrottled,
  newAdminSessionToken,
  recordAdminLoginAttempt,
  sha256Hex,
} from '@/lib/admin-auth';
import { emailCustomerId, verifyPassword } from '@/lib/customer-auth';
import type { Product } from '@/data/products';
import { sendOrderStatusEmail } from '@/lib/order-emails';
import { rowToProduct, saveProductRow, type ProductRow } from '@/lib/product-save';
import {
  PROMO_TABLE,
  canonicalProductIds,
  decodePromoType,
  encodePromoType,
  generatePromoCode,
  getRedemptionCounts,
  isUniqueViolation,
  normalizePromoCode,
  promoStatus,
  validateDiscount,
  validateExpire,
  validateMaxUses,
  validateMinOrder,
  type PromoRow,
  type PromoScope,
} from '@/lib/promo-codes';

// The Postgres table is `product` (singular), created by your own CREATE TABLE.
// The properties below marked optional are used when the columns exist
// (see supabase/migrations/0002_product_extend.sql) and safely ignored otherwise.

type OrderRow = {
  id: string;
  customer: Record<string, unknown> | null;
  items: unknown[] | null;
  subtotal: number | string | null;
  discount: number | string | null;
  delivery_fee: number | string | null;
  delivery_label: string | null;
  total: number | string | null;
  payment_method: string | null;
  status: string | null;
  shipping_address: Record<string, string> | null;
  created_at: string | null;
  updated_at: string | null;
};


// Products-table stats cache: aggregates over the whole catalogue,
// computed from narrow price/stock columns in parallel range pages and
// cached 60s in server memory (informational, not authoritative).
type ProductTableStats = {
  totalProducts: number;
  totalStock: number;
  inventoryValue: number;
  lowStock: number;
  cachedAt: string;
};
let productStatsCache: { stats: ProductTableStats; ts: number } | null = null;
let productStatsInFlight: Promise<ProductTableStats> | null = null;

async function getProductTableStats(supabase: SupabaseClient): Promise<ProductTableStats> {
  if (productStatsCache && Date.now() - productStatsCache.ts < 60_000) {
    return productStatsCache.stats;
  }
  if (productStatsInFlight) return productStatsInFlight;
  productStatsInFlight = (async () => {
    const pageSize = 1000;
    const { count } = await supabase
      .from(PRODUCT_TABLE)
      .select('product_id', { count: 'exact', head: true });
    const total = count ?? 0;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const results = await Promise.all(
      Array.from({ length: pages }, (_, i) =>
        supabase
          .from(PRODUCT_TABLE)
          .select('price,stock')
          .order('product_id', { ascending: true })
          .range(i * pageSize, i * pageSize + pageSize - 1),
      ),
    );
    let totalStock = 0;
    let inventoryValue = 0;
    let lowStock = 0;
    for (const { data } of results) {
      for (const row of (data ?? []) as Array<{ price: number | null; stock: number | null }>) {
        const stock = Number(row.stock || 0);
        totalStock += stock;
        inventoryValue += Number(row.price || 0) * stock;
        if (stock <= 5) lowStock += 1;
      }
    }
    const stats: ProductTableStats = {
      totalProducts: total,
      totalStock,
      inventoryValue,
      lowStock,
      cachedAt: new Date().toISOString(),
    };
    productStatsCache = { stats, ts: Date.now() };
    return stats;
  })();
  try {
    return await productStatsInFlight;
  } finally {
    productStatsInFlight = null;
  }
}

function getToken(request: Request): string | null {
  // Login cookie (HttpOnly, Path=/) first — powers the /admin page gate.
  const rawCookie = request.headers.get('cookie') ?? '';
  const match = /(?:^|;\s*)chitra-admin-session=([^;]*)/.exec(rawCookie);
  if (match) {
    try {
      const value = decodeURIComponent(match[1] ?? '').trim();
      if (value) return value;
    } catch {
      /* malformed cookie */
    }
  }
  const authorization = request.headers.get('authorization') ?? '';
  if (authorization.toLowerCase().startsWith('bearer ')) {
    const bearer = authorization.slice(7).trim();
    if (bearer) return bearer;
  }
  const headers = Object.fromEntries(request.headers.entries());
  return headers['x-admin-token'] ?? null;
}

/** Attach the same opaque admin session token as an HttpOnly login cookie.
 * Delegates to the shared builder in lib/admin-auth so /api/admin and
 * /api/customer set byte-identical cookies (name, Path=/, HttpOnly, 12h). */
function withAdminCookie(response: NextResponse, token: string, request: Request): NextResponse {
  const isSecure = new URL(request.url).protocol === 'https:';
  response.headers.set('Set-Cookie', buildAdminSessionCookie(token, isSecure));
  return response;
}

const PRODUCT_TABLE = 'product';
const CATEGORY_TABLE = 'category';

type CategoryRow = {
  id: string;
  name: string | null;
  text?: string | null;
  image?: string | null;
  enabled?: boolean | string | number | null;
};

const HEROBANNER_TABLE = 'herobanner';

type HeroBannerRow = {
  id: string;
  eyebrow?: string | null;
  title?: string | null;
  subtitle?: string | null;
  image?: string | null;
  button_label?: string | null;
  button_href?: string | null;
  slides?: unknown;
  tone?: string | null;
  position?: number | string | null;
  enabled?: boolean | string | number | null;
};

function rowToHeroBanner(row: HeroBannerRow) {
  const slides = Array.isArray(row.slides)
    ? (row.slides as Record<string, unknown>[]).map(slide => ({
        image: String(slide?.image ?? ''),
        eyebrow: String(slide?.eyebrow ?? ''),
        title: String(slide?.title ?? ''),
        subtitle: String(slide?.subtitle ?? ''),
        buttonLabel: String(slide?.buttonLabel ?? ''),
        buttonHref: String(slide?.buttonHref ?? '/product'),
      })).filter(slide => slide.image || slide.title)
    : [];
  return {
    id: String(row.id ?? ''),
    eyebrow: String(row.eyebrow ?? ''),
    title: String(row.title ?? ''),
    subtitle: String(row.subtitle ?? ''),
    image: String(row.image ?? ''),
    buttonLabel: String(row.button_label ?? ''),
    buttonHref: String(row.button_href ?? '/product'),
    slides,
    tone: String(row.tone ?? ''),
    position: Number(row.position ?? 0),
    enabled: categoryEnabled(row.enabled),
  };
}

// Writes a hero banner row, tolerating a missing table on older databases
// (falls back to the legacy cms_items rows at homepage/heroBanners/items).
// Also tolerates a database where the `slides` column from
// supabase/migrations/0006_herobanner.sql is not applied yet: the row is saved
// without slides and a warning is returned so the admin UI can explain why.
async function saveHeroBannerRow(
  supabase: SupabaseClient,
  row: { id: string; eyebrow: string; title: string; subtitle: string; image: string; buttonLabel: string; buttonHref: string; slides: { image: string; eyebrow: string; title: string; subtitle: string; buttonLabel: string; buttonHref: string }[]; tone: string; position: number; enabled: boolean },
): Promise<{ error: string | null; warning: string | null }> {
  const full: Record<string, unknown> = {
    id: row.id,
    eyebrow: row.eyebrow,
    title: row.title,
    subtitle: row.subtitle,
    image: row.image,
    button_label: row.buttonLabel,
    button_href: row.buttonHref || '/product',
    slides: row.slides,
    tone: row.tone,
    position: Number.isFinite(row.position) ? row.position : 0,
    enabled: row.enabled,
    updated_at: new Date().toISOString(),
  };
  const first = await supabase.from(HEROBANNER_TABLE).upsert(full, { onConflict: 'id' });
  if (!first.error) {
    revalidatePath('/');
    return { error: null, warning: null };
  }
  // `slides` may not exist yet (0006 migration pending) — PostgREST reports
  // PGRST204, or Postgres a passthrough 42703. Retry without that column so
  // the rest of the banner still saves, and tell the caller why.
  if (/\bslides\b/i.test(first.error.message)) {
    const legacy: Record<string, unknown> = { ...full };
    delete legacy.slides;
    const retry = await supabase.from(HEROBANNER_TABLE).upsert(legacy, { onConflict: 'id' });
    if (!retry.error) {
      revalidatePath('/');
      return {
        error: null,
        warning: 'hero slides were not saved — the herobanner.slides column is missing. Run supabase/migrations/0006_herobanner.sql in the Supabase SQL editor, then save again.',
      };
    }
    return { error: retry.error.message, warning: null };
  }
  return { error: first.error.message, warning: null };
}

function categoryEnabled(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.trim().toLowerCase() !== 'false';
  if (typeof value === 'number') return value !== 0;
  return true;
}

function rowToCategory(row: CategoryRow) {
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    text: String(row.text ?? ''),
    image: String(row.image ?? ''),
    enabled: categoryEnabled(row.enabled),
  };
}

// Writes a category row, tolerating a missing `text` column on older tables.
async function saveCategoryRow(
  supabase: SupabaseClient,
  row: { id: string; name: string; text: string; image: string; enabled: boolean },
): Promise<string | null> {
  const full: Record<string, unknown> = {
    id: row.id,
    name: row.name,
    text: row.text,
    image: row.image,
    enabled: row.enabled,
    updated_at: new Date().toISOString(),
  };
  const first = await supabase.from(CATEGORY_TABLE).upsert(full, { onConflict: 'id' });
  if (!first.error) return null;
  if (/column "text"|column text of relation/i.test(first.error.message)) {
    const legacy: Record<string, unknown> = { ...full };
    delete legacy.text;
    const retry = await supabase.from(CATEGORY_TABLE).upsert(legacy, { onConflict: 'id' });
    if (!retry.error) return null;
    return retry.error.message;
  }
  return first.error.message;
}


function adminUser(value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const customer = value as Record<string, unknown>;
    if (customer.user && typeof customer.user === 'object') return customer.user;
    return customer;
  }
  return value ?? null;
}

function orderToAdmin(row: OrderRow) {
  return {
    id: row.id,
    user: adminUser(row.customer),
    items: row.items ?? [],
    subtotal: Number(row.subtotal ?? 0),
    discount: Number(row.discount ?? 0),
    deliveryFee: Number(row.delivery_fee ?? 0),
    deliveryLabel: row.delivery_label,
    total: Number(row.total ?? 0),
    paymentMethod: row.payment_method,
    status: row.status,
    shippingAddress: row.shipping_address,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');
  const gate = await requireAdminSession(getSupabaseAdmin(), getToken(request));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: 401 });

  try {
    const supabase = getSupabaseAdmin();

    if (action === 'products' && searchParams.get('id')) {
      // One full product for the editor (list views use products-table).
      const { data, error } = await supabase
        .from(PRODUCT_TABLE)
        .select('*')
        .eq('product_id', searchParams.get('id'))
        .maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      if (!data) return NextResponse.json({ error: 'Product not found.' }, { status: 404 });
      return NextResponse.json(
        { product: rowToProduct(data as ProductRow) },
        { headers: { 'cache-control': 'private, no-store' } },
      );
    }

    if (action === 'products') {
      // Paginated: PostgREST caps every query at 1,000 rows by default and
      // this table has 8,413+ rows. Page with .range(from, to) + exact count
      // so the admin UI can walk the whole catalog (?page=&perPage=).
      const rawPage = Number(searchParams.get('page') ?? 1);
      const rawPerPage = Number(searchParams.get('perPage') ?? searchParams.get('limit') ?? 100);
      const page = Number.isFinite(rawPage) ? Math.max(Math.floor(rawPage), 1) : 1;
      const perPage = Number.isFinite(rawPerPage) ? Math.min(Math.max(Math.floor(rawPerPage), 1), 500) : 100;
      const from = (page - 1) * perPage;
      const to = from + perPage - 1;
      const { data, error, count } = await supabase
        .from(PRODUCT_TABLE)
        .select('*', { count: 'exact' })
        .order('product_id', { ascending: true })
        .range(from, to);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const total = typeof count === 'number' ? count : from + (data as ProductRow[]).length;
      return NextResponse.json({
        products: (data as ProductRow[]).map(rowToProduct),
        total,
        page,
        perPage,
        hasMore: from + (data as ProductRow[]).length < total,
      });
    }

    if (action === 'products-table') {
      // Server-paginated inventory table: 50 narrow rows per page +
      // server-side search + cached catalogue stats. Replaces the old
      // client-side full-catalogue download (11 sequential requests,
      // ~5,249 DOM rows) that made the tab slow and crash-prone.
      const rawPage = Number(searchParams.get('page') ?? 1);
      const rawPerPage = Number(searchParams.get('perPage') ?? 50);
      const page = Number.isFinite(rawPage) ? Math.max(Math.floor(rawPage), 1) : 1;
      const perPage = Number.isFinite(rawPerPage) ? Math.min(Math.max(Math.floor(rawPerPage), 1), 100) : 50;
      const q = (searchParams.get('q') ?? '').trim().slice(0, 100);
      const from = (page - 1) * perPage;
      const to = from + perPage - 1;
      let query = supabase
        .from(PRODUCT_TABLE)
        .select(
          'product_id,name,category,brand,sku,price,original_price,stock,rating,size,main_image_url,enabled,cloudinary_account',
          { count: 'exact' },
        )
        .order('name', { ascending: true })
        .order('product_id', { ascending: true })
        .range(from, to);
      if (q) {
        // Escape PostgREST or() delimiters and ILIKE wildcards.
        const safe = q.replace(/[%_\\]/g, '\\$&').replace(/[,()]/g, ' ');
        const like = `%${safe}%`;
        query = query.or(
          [
            `name.ilike.${like}`,
            `product_id.ilike.${like}`,
            `category.ilike.${like}`,
            `brand.ilike.${like}`,
            `sku.ilike.${like}`,
            `tag.ilike.${like}`,
            `description.ilike.${like}`,
          ].join(','),
        );
      }
      const [{ data, error, count }, stats] = await Promise.all([
        query,
        getProductTableStats(supabase),
      ]);
      // PostgREST returns 416 for a range past the last row — that is an
      // empty page, not a server error.
      if (error && !/range/i.test(error.message)) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      const total = typeof count === 'number' ? count : (q ? (data ?? []).length : stats.totalProducts);
      return NextResponse.json(
        {
          products: (data ?? []).map((row: Record<string, unknown>) => ({
            id: String(row.product_id ?? ''),
            name: String(row.name ?? ''),
            category: String(row.category ?? ''),
            brand: String(row.brand ?? ''),
            sku: String(row.sku ?? ''),
            price: Number(row.price || 0),
            originalPrice: row.original_price == null ? undefined : Number(row.original_price),
            stock: Number(row.stock || 0),
            rating: Number(row.rating || 0),
            sizes: typeof row.size === 'string' && row.size ? row.size.split(',').map((s) => s.trim()).filter(Boolean) : [],
            image: typeof row.main_image_url === 'string' ? row.main_image_url : '',
            enabled: row.enabled !== false,
            cloudinaryAccount: typeof row.cloudinary_account === 'string' ? row.cloudinary_account : 'general',
          })),
          total,
          page,
          perPage,
          totalPages: Math.max(1, Math.ceil(total / perPage)),
          stats,
        },
        { headers: { 'cache-control': 'private, no-store' } },
      );
    }

    if (action === 'promo-codes') {
      const { data, error } = await supabase
        .from(PROMO_TABLE)
        .select('id,code,discount,discount_type,type,created_at,expire')
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) return NextResponse.json({ error: 'Could not load promo codes.' }, { status: 500 });
      const counts = await getRedemptionCounts(supabase);
      const promos = ((data ?? []) as PromoRow[]).map((row) => {
        const terms = decodePromoType(row.type);
        return {
          ...row,
          status: promoStatus(row),
          minOrder: terms.minOrder,
          maxUses: terms.maxUses,
          usedCount: counts.get(String(row.code)) ?? 0,
        };
      });
      return NextResponse.json({ promos });
    }

    if (action === 'orders') {
      // Latest 500 orders + exact total. Overview metrics are computed
      // from these rows; the UI warns when total exceeds the cap so
      // numbers never silently truncate (PostgREST caps at 1,000).
      // Before order volume nears 500, move metrics to a server
      // aggregate; the cap + banner keep them honest until then.
      const { data, error, count } = await supabase
        .from('orders')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(500);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json(
        { orders: (data as OrderRow[]).map(orderToAdmin), total: count ?? (data ?? []).length },
        { headers: { 'cache-control': 'private, no-store' } },
      );
    }

    if (action === 'tracking') {
      // Meta Pixel settings (admin-only read of the shared `settings` row).
      // Public browsers instead use the whitelisted
      // GET /api/storefront?action=tracking endpoint.
      const { data, error } = await supabase
        .from('cms_items')
        .select('data,updated_at')
        .eq('path', 'settings')
        .eq('item_id', 'meta-pixel')
        .maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const record = ((data as { data?: unknown } | null)?.data ?? {}) as Record<string, unknown>;
      return NextResponse.json({
        pixelId: String(record.pixelId ?? '').trim(),
        enabled: record.enabled === true,
        updatedAt: (data as { updated_at?: string } | null)?.updated_at ?? null,
      });
    }

    if (action === 'cms') {
      const path = searchParams.get('path');
      if (!path) return NextResponse.json({ error: 'Missing cms path.' }, { status: 400 });
      // Categories live in the dedicated `category` table — serve it here so the
      // admin editor and the storefront read the same source.
      if (path === 'categories') {
        const { data, error } = await supabase.from(CATEGORY_TABLE).select('*').order('name', { ascending: true });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ items: ((data ?? []) as CategoryRow[]).map(rowToCategory) });
      }

      if (path === 'herobanners') {
        const { data, error } = await supabase
          .from(HEROBANNER_TABLE)
          .select('*')
          .order('position', { ascending: true })
          .order('id', { ascending: true });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ items: ((data ?? []) as HeroBannerRow[]).map(rowToHeroBanner) });
      }
      const { data, error } = await supabase.from('cms_items').select('item_id,data').eq('path', path);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ items: (data ?? []).map(item => ({ id: item.item_id, ...(item.data ?? {}) })) });
    }

    return NextResponse.json({ error: 'Unsupported admin action.' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Admin request failed.' }, { status: 500 });
  }
}

type AdminAuthPayload = { email?: string; password?: string; name?: string };

function authError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

// Friendly message when 0010_admin_login.sql has not been applied yet.
function migrationHint(error: { message?: string } | null): string | null {
  const message = error?.message ?? '';
  if (message.includes('admin_sessions') || message.includes('customers_method_check')) {
    return 'Database migration missing. Run supabase/migrations/0010_admin_login.sql in the Supabase SQL Editor.';
  }
  return null;
}

// POST ?action=login — email + password, role must be 'admin'.
async function adminLogin(request: Request) {
  const supabase = getSupabaseAdmin();
  const payload = (await request.json().catch(() => ({}))) as AdminAuthPayload;
  const email = String(payload.email ?? '').trim().toLowerCase();
  const password = String(payload.password ?? '');

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return authError('Enter a valid email address.');
  if (!password) return authError('Enter your password.');
  if (isAdminLoginThrottled(email)) {
    return authError('Too many attempts. Please wait 10 minutes and try again.', 429);
  }

  const id = emailCustomerId(email);
  const { data: admin, error } = await supabase
    .from('customers')
    .select('id,role,name,email,password_hash')
    .eq('id', id)
    .maybeSingle();
  if (error) return authError(migrationHint(error) ?? error.message, 500);

  // One generic message for unknown email, non-admin account, or wrong
  // password — never reveals which of the three happened.
  if (!admin || admin.role !== 'admin' || !verifyPassword(password, admin.password_hash)) {
    recordAdminLoginAttempt(email);
    return authError('Invalid email or password.', 401);
  }

  clearAdminLoginAttempts(email);
  const token = newAdminSessionToken(admin.id);
  const { error: sessionError } = await supabase.from('admin_sessions').insert({
    id: token,
    customer_id: admin.id,
    secret_hash: sha256Hex(token.slice(token.lastIndexOf('.') + 1)),
    expires_at: adminSessionExpiry(),
  });
  if (sessionError) return authError(migrationHint(sessionError) ?? sessionError.message, 500);

  const response = NextResponse.json({
    admin: { id: admin.id, name: admin.name ?? '', email: admin.email ?? '' },
    token,
  });
  // Same opaque session as an HttpOnly cookie: /admin's server gate reads
  // exactly this value and re-checks role='admin' from customers. Path=/ so
  // the browser actually stores it on /api/admin and sends it to /admin;
  // HttpOnly keeps it away from JS (XSS-safe).
  return withAdminCookie(response, token, request);
}

// POST ?action=logout — revoke the current admin session (idempotent).
async function adminLogout(request: Request) {
  const token = getToken(request);
  if (token) {
    const { error } = await getSupabaseAdmin().from('admin_sessions').delete().eq('id', token);
    if (error) return authError(error.message, 500);
  }
  // Expire the HttpOnly login cookie (same Path=/ the login set) so the
  // /admin gate 404s immediately.
  const isSecure = new URL(request.url).protocol === 'https:';
  const response = NextResponse.json({ ok: true });
  response.headers.set('Set-Cookie', buildAdminSessionCookieClear(isSecure));
  return response;
}

// POST ?action=me — validate the stored session and return the admin profile.
async function adminMe(request: Request) {
  const supabase = getSupabaseAdmin();
  const gate = await requireAdminSession(supabase, getToken(request));
  if (!gate.ok) return authError(gate.error, 401);
  const { data, error } = await supabase
    .from('customers')
    .select('id,name,email')
    .eq('id', gate.adminId)
    .eq('role', 'admin')
    .maybeSingle();
  if (error) return authError(error.message, 500);
  if (!data) return authError('Unauthorized.', 401);
  return NextResponse.json({ admin: { id: data.id, name: data.name ?? '', email: data.email ?? '' } });
}

export async function POST(request: Request) {
  // CSRF: fail closed on missing/invalid Origin/Referer
  const csrf = validateOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  // Public auth actions - handled BEFORE the session gate.
  if (action === 'login') return adminLogin(request);
  if (action === 'logout') return adminLogout(request);
  if (action === 'me') return adminMe(request);

  const gate = await requireAdminSession(getSupabaseAdmin(), getToken(request));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: 401 });

  if (action !== 'products' && action !== 'seed') {
    return NextResponse.json({ error: 'Unsupported admin action.' }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();

    if (action === 'seed') {
      return NextResponse.json({
        ok: true,
        uploadedAssets: 0,
        counts: {},
        message: 'Seed is inert: Supabase Postgres is now the source of truth. Populate products/orders/cms_items directly (see supabase/migrations/0001_admin_dashboard.sql).',
      });
    }

    const product = (await request.json()) as Product;
    if (!product?.id || !product?.name?.trim()) {
      return NextResponse.json({ error: 'Product ID and name are required.' }, { status: 400 });
    }
    const message = await saveProductRow(supabase, product);
    if (message) return NextResponse.json({ error: message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Admin request failed.' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  // CSRF: fail closed on missing/invalid Origin/Referer
  const csrf = validateOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');
  const gate = await requireAdminSession(getSupabaseAdmin(), getToken(request));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: 401 });

  try {
    const supabase = getSupabaseAdmin();
    const body = await request.json();

    if (action === 'tracking') {
      // Meta Pixel settings save (admin-only). Validates before upserting the
      // shared `settings` / `meta-pixel` row. A future Conversions API token
      // must never be written to this row — it stays server-side only.
      const record = (body ?? {}) as Record<string, unknown>;
      const pixelId = String(record.pixelId ?? '').trim();
      const enabled = record.enabled === true;
      if (pixelId && !/^\d{6,20}$/.test(pixelId)) {
        return NextResponse.json({ error: 'Enter a valid Meta Pixel ID (digits only).' }, { status: 400 });
      }
      if (enabled && !/^\d{6,20}$/.test(pixelId)) {
        return NextResponse.json({ error: 'Add your Pixel ID before enabling tracking.' }, { status: 400 });
      }
      const { error } = await supabase.from('cms_items').upsert(
        { path: 'settings', item_id: 'meta-pixel', data: { pixelId, enabled }, updated_at: new Date().toISOString() },
        { onConflict: 'path,item_id' },
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, pixelId, enabled });
    }

    if (action === 'promo-codes') {
      // Create a promo code. Everything is validated server-side; the scope
      // string stored in `type` is built here, never taken from the client.
      const discountCheck = validateDiscount(body?.discount, body?.discountType);
      if ('error' in discountCheck) return NextResponse.json({ error: discountCheck.error }, { status: 400 });
      const expireCheck = validateExpire(body?.expire);
      if ('error' in expireCheck) return NextResponse.json({ error: expireCheck.error }, { status: 400 });
      const minOrderCheck = validateMinOrder(body?.minOrder);
      if ('error' in minOrderCheck) return NextResponse.json({ error: minOrderCheck.error }, { status: 400 });
      const maxUsesCheck = validateMaxUses(body?.maxUses);
      if ('error' in maxUsesCheck) return NextResponse.json({ error: maxUsesCheck.error }, { status: 400 });

      const scopeRaw = (body?.scope ?? {}) as { kind?: string; categoryId?: string; productIds?: unknown };
      let scope: PromoScope;
      if (scopeRaw.kind === 'category') {
        const categoryId = String(scopeRaw.categoryId ?? '').trim();
        if (!categoryId) return NextResponse.json({ error: 'Choose a category.' }, { status: 400 });
        const { data: cat } = await supabase.from(CATEGORY_TABLE).select('id').eq('id', categoryId).maybeSingle();
        if (!cat) return NextResponse.json({ error: 'That category does not exist.' }, { status: 400 });
        scope = { kind: 'category', categoryId };
      } else if (scopeRaw.kind === 'items') {
        const idsCheck = canonicalProductIds(scopeRaw.productIds);
        if ('error' in idsCheck) return NextResponse.json({ error: idsCheck.error }, { status: 400 });
        const { data: found } = await supabase.from(PRODUCT_TABLE).select('product_id').in('product_id', idsCheck.ids);
        const foundIds = new Set((found ?? []).map((r: { product_id: string }) => String(r.product_id)));
        const missing = idsCheck.ids.filter((id) => !foundIds.has(id));
        if (missing.length > 0) {
          return NextResponse.json({ error: `These product IDs do not exist: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}` }, { status: 400 });
        }
        scope = { kind: 'items', productIds: idsCheck.ids };
      } else if (scopeRaw.kind === undefined || scopeRaw.kind === 'all') {
        scope = { kind: 'all' };
      } else {
        return NextResponse.json({ error: 'Invalid applies-to scope.' }, { status: 400 });
      }

      const base = {
        discount: discountCheck.discount,
        discount_type: discountCheck.discountType,
        type: encodePromoType(scope, { minOrder: minOrderCheck.minOrder, maxUses: maxUsesCheck.maxUses }),
        expire: expireCheck.expire,
      };

      const manualRaw = typeof body?.code === 'string' ? body.code.trim() : '';
      if (manualRaw) {
        const codeCheck = normalizePromoCode(body.code);
        if ('error' in codeCheck) return NextResponse.json({ error: codeCheck.error }, { status: 400 });
        const { data, error } = await supabase.from(PROMO_TABLE).insert({ ...base, code: codeCheck.code }).select('*').single();
        if (isUniqueViolation(error)) {
          return NextResponse.json({ error: `Promo code "${codeCheck.code}" already exists. Try a different code.` }, { status: 409 });
        }
        if (error) return NextResponse.json({ error: 'Could not create the promo code.' }, { status: 500 });
        console.log(`[promo] created id=${(data as PromoRow).id} code=${codeCheck.code} admin=${gate.adminId}`);
        return NextResponse.json({ ok: true, promo: { ...(data as PromoRow), status: promoStatus(data as PromoRow) } });
      }

      // Auto-generate: 8-char code, retry only on the unique constraint.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const code = generatePromoCode();
        const { data, error } = await supabase.from(PROMO_TABLE).insert({ ...base, code }).select('*').single();
        if (!error) {
          console.log(`[promo] created id=${(data as PromoRow).id} code=${code} admin=${gate.adminId} (generated)`);
          return NextResponse.json({ ok: true, promo: { ...(data as PromoRow), status: promoStatus(data as PromoRow) } });
        }
        if (!isUniqueViolation(error)) {
          return NextResponse.json({ error: 'Could not create the promo code.' }, { status: 500 });
        }
      }
      return NextResponse.json({ error: 'Could not generate a unique code. Please try again.' }, { status: 500 });
    }

    if (action === 'products') {
      const product = body as Product;
      if (!product?.id) return NextResponse.json({ error: 'Product ID is required.' }, { status: 400 });
      const message = await saveProductRow(supabase, product);
      if (message) return NextResponse.json({ error: message }, { status: 500 });
      // Live sync: bust cached copies so /product/xxx shows the new
      // description + specs on the very next visit, no manual step.
      revalidatePath(`/product/${String(product.id)}`);
      revalidatePath('/shop');
      revalidatePath('/');
      return NextResponse.json({ ok: true });
    }

    if (action === 'cms') {
      const path = String(body?.path ?? '');
      const id = String(body?.id ?? '');
      if (!path || !id) return NextResponse.json({ error: 'CMS path and ID are required.' }, { status: 400 });

      if (path === 'herobanners') {
        const payload = body.data ?? {};
        // Only the hero-main slot rotates offer slides; other slots never store them.
        const slides = id === 'hero-main' && Array.isArray(payload.slides)
          ? (payload.slides as Record<string, unknown>[]).map(slide => ({
              image: String(slide?.image ?? ''),
              eyebrow: String(slide?.eyebrow ?? ''),
              title: String(slide?.title ?? ''),
              subtitle: String(slide?.subtitle ?? ''),
              buttonLabel: String(slide?.buttonLabel ?? ''),
              buttonHref: String(slide?.buttonHref ?? '/product'),
            })).filter(slide => slide.image || slide.title)
          : [];
        const result = await saveHeroBannerRow(supabase, {
          id,
          eyebrow: String(payload.eyebrow ?? ''),
          title: String(payload.title ?? ''),
          subtitle: String(payload.subtitle ?? payload.description ?? ''),
          image: String(payload.image ?? ''),
          buttonLabel: String(payload.buttonLabel ?? payload.primaryLabel ?? ''),
          buttonHref: String(payload.buttonHref ?? payload.primaryHref ?? '/product'),
          slides,
          tone: String(payload.tone ?? ''),
          position: Number(payload.position ?? 0),
          enabled: categoryEnabled(payload.enabled),
        });
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });
        return NextResponse.json(result.warning ? { ok: true, warning: result.warning } : { ok: true });
      }
      // Categories live in the dedicated `category` table — sync admin edits there
      // so the storefront slider updates on the next load.
      if (path === 'categories') {
        const form = (body?.data ?? {}) as Record<string, unknown>;
        const message = await saveCategoryRow(supabase, {
          id,
          name: String(form.name ?? '').trim(),
          text: String(form.text ?? ''),
          image: String(form.image ?? ''),
          enabled: categoryEnabled(form.enabled),
        });
        if (message) return NextResponse.json({ error: message }, { status: 500 });
        revalidatePath('/');
        return NextResponse.json({ ok: true });
      }
      const { error } = await supabase.from('cms_items').upsert(
        { path, item_id: id, data: body?.data ?? {}, updated_at: new Date().toISOString() },
        { onConflict: 'path,item_id' },
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Unsupported admin action.' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Admin request failed.' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  // CSRF: fail closed on missing/invalid Origin/Referer
  const csrf = validateOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');
  const gate = await requireAdminSession(getSupabaseAdmin(), getToken(request));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: 401 });

  try {
    const supabase = getSupabaseAdmin();

    if (action === 'products') {
      const id = searchParams.get('id');
      if (!id) return NextResponse.json({ error: 'Product ID is required.' }, { status: 400 });
      const { error } = await supabase.from(PRODUCT_TABLE).delete().eq('product_id', id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (action === 'promo-codes') {
      const id = String(searchParams.get('id') ?? '');
      if (!/^\d{1,19}$/.test(id)) return NextResponse.json({ error: 'A valid promo code ID is required.' }, { status: 400 });
      // A code customers have already redeemed is a historical record:
      // deleting it would let the same code text be recreated and break
      // the once-per-account rule, so it can no longer be removed.
      const { data: existing } = await supabase.from(PROMO_TABLE).select('id,code').eq('id', id).maybeSingle();
      if (!existing) return NextResponse.json({ error: 'Promo code not found.' }, { status: 404 });
      const counts = await getRedemptionCounts(supabase);
      const usedCount = counts.get(String((existing as { code?: string }).code ?? '')) ?? 0;
      if (usedCount > 0) {
        return NextResponse.json(
          { error: `This code has been used by ${usedCount} customer${usedCount === 1 ? '' : 's'} and can't be deleted. Let it expire instead — its history must stay intact.` },
          { status: 409 },
        );
      }
      const { data, error } = await supabase.from(PROMO_TABLE).delete().eq('id', id).select('id,code');
      if (error) return NextResponse.json({ error: 'Could not delete the promo code.' }, { status: 500 });
      if (!data || data.length === 0) return NextResponse.json({ error: 'Promo code not found.' }, { status: 404 });
      console.log(`[promo] deleted id=${id} code=${(data[0] as { code?: string }).code ?? ''} admin=${gate.adminId}`);
      return NextResponse.json({ ok: true });
    }

    if (action === 'cms') {
      const path = searchParams.get('path');
      const id = searchParams.get('id');
      if (!path || !id) return NextResponse.json({ error: 'CMS path and ID are required.' }, { status: 400 });
      // Categories live in the dedicated `category` table — delete there too.
      if (path === 'categories') {
        const { error } = await supabase.from(CATEGORY_TABLE).delete().eq('id', id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        revalidatePath('/');
        return NextResponse.json({ ok: true });
      }
      if (path === 'herobanners') {
        const { error } = await supabase.from(HEROBANNER_TABLE).delete().eq('id', id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        revalidatePath('/');
        return NextResponse.json({ ok: true });
      }
      const { error } = await supabase.from('cms_items').delete().eq('path', path).eq('item_id', id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Unsupported admin action.' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Admin request failed.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  // CSRF: fail closed on missing/invalid Origin/Referer
  const csrf = validateOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');
  const gate = await requireAdminSession(getSupabaseAdmin(), getToken(request));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: 401 });

  try {
    const supabase = getSupabaseAdmin();

    if (action === 'orders') {
      const body = await request.json();
      const id = String(body?.id ?? '');
      const status = String(body?.status ?? '');
      if (!id || !status) return NextResponse.json({ error: 'Order ID and status are required.' }, { status: 400 });

      // Capture the previous status + customer before overwriting, so we only
      // email when the status genuinely changes (not on every save).
      const { data: previous } = await supabase
        .from('orders')
        .select('status, customer, items, total')
        .eq('id', id)
        .single();

      const { data, error } = await supabase
        .from('orders')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('*')
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      const order = orderToAdmin(data as OrderRow);

      // Notify the customer by email when the status actually changed.
      // Fire-and-forget (never throws); the update response is already 200.
      if (previous?.status !== status) {
        void sendOrderStatusEmail(data as OrderRow, status);
      }

      return NextResponse.json({ order });
    }

    return NextResponse.json({ error: 'Unsupported admin action.' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Admin request failed.' }, { status: 500 });
  }
}

