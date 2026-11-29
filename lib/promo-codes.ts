import { randomInt } from 'node:crypto';

// Promo code domain logic — shared by /api/admin (action=promo-codes),
// the PromoAdmin UI, and checkout redemption in /api/customer. Storage
// contract for the existing `promo_code` table (id, code, discount,
// discount_type, type, created_at, expire) — the table has no columns for
// scope detail, minimum order, or usage caps, so `type` carries them:
//   discount_type: 'amount' (Rs) | 'percent'
//   type: '<scope>' optionally followed by '|min:<amount>' and/or
//         '|max:<count>' segments, e.g. 'all|min:5000|max:144',
//         'category:<category-slug-id>|max:50', 'items:<id,id,...>'
//   scope: 'all' | 'category:<category-slug-id>' | 'items:<id,id,...>'
// min = minimum eligible-subtotal (Rs) required to use the code;
// max = maximum total redemptions (absent = unlimited until expiry).
// Each account may redeem a code only once — enforced from the redemption
// log (cms_items rows, path 'promo-redemptions', one per placed order).
// The API builds the type string itself from structured client input; a
// raw type string from the client is never accepted. Product IDs are
// stored as strings (the product table's own format), deduplicated and
// sorted for deterministic storage.

export const PROMO_TABLE = 'promo_code';
export const GENERATED_CODE_LENGTH = 8;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no I/O/0/1
export const MAX_ITEMS_PER_CODE = 100;

export type PromoScope =
  | { kind: 'all' }
  | { kind: 'category'; categoryId: string }
  | { kind: 'items'; productIds: string[] };

export type PromoRow = {
  id: number | string;
  code: string;
  discount: number | string;
  discount_type: string | null;
  type: string | null;
  created_at: string | null;
  expire: string | null;
};

export function generatePromoCode(): string {
  let out = '';
  for (let i = 0; i < GENERATED_CODE_LENGTH; i += 1) {
    out += ALPHABET[randomInt(0, ALPHABET.length)];
  }
  return out;
}

const CODE_RE = /^[A-Z0-9](?:[A-Z0-9_-]{1,30}[A-Z0-9])$/;

/** Normalize + validate a manually entered code. Returns the stored form
 * or an error message. Non-ASCII is rejected before uppercasing so Unicode
 * case-folding cannot smuggle characters past the pattern. */
export function normalizePromoCode(raw: unknown): { code: string } | { error: string } {
  if (typeof raw !== 'string') return { error: 'Promo code must be text.' };
  const trimmed = raw.trim();
  if (!trimmed) return { error: 'Promo code is required.' };
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7F]/.test(trimmed)) return { error: 'Promo code can only use English letters (A-Z), digits, - and _.' };
  const code = trimmed.toUpperCase();
  if (code.length < 3 || code.length > 32) return { error: 'Promo code must be 3-32 characters.' };
  if (!CODE_RE.test(code)) {
    return { error: 'Promo code must start and end with a letter or digit and contain only A-Z, 0-9, - and _.' };
  }
  return { code };
}

const DISCOUNT_RE = /^\d+(\.\d{1,2})?$/;

/** Validate the discount as a decimal string (no float rounding games):
 * > 0, at most 2 decimal places, percent <= 100, amount <= 1,000,000. */
export function validateDiscount(
  raw: unknown,
  discountType: unknown,
): { discount: number; discountType: 'amount' | 'percent' } | { error: string } {
  if (discountType !== 'amount' && discountType !== 'percent') {
    return { error: 'Discount type must be "amount" (Rs) or "percent" (%).' };
  }
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!DISCOUNT_RE.test(text)) {
    return { error: 'Discount must be a plain number with at most 2 decimal places (e.g. 500 or 12.50).' };
  }
  const value = Number(text);
  if (!(value > 0)) return { error: 'Discount must be greater than 0.' };
  if (discountType === 'percent' && value > 100) return { error: 'Percent discount cannot exceed 100.' };
  if (discountType === 'amount' && value > 1_000_000) return { error: 'Amount discount cannot exceed Rs. 1,000,000.' };
  return { discount: value, discountType };
}

export function encodeScope(scope: PromoScope): string {
  if (scope.kind === 'all') return 'all';
  if (scope.kind === 'category') return `category:${scope.categoryId}`;
  return `items:${scope.productIds.join(',')}`;
}

export type PromoTerms = {
  scope: PromoScope;
  /** Minimum eligible subtotal (Rs) required, or null for no minimum. */
  minOrder: number | null;
  /** Maximum total redemptions, or null for unlimited until expiry. */
  maxUses: number | null;
};

export function encodePromoType(scope: PromoScope, opts?: { minOrder?: number | null; maxUses?: number | null }): string {
  let out = encodeScope(scope);
  if (opts?.minOrder != null) out += `|min:${opts.minOrder}`;
  if (opts?.maxUses != null) out += `|max:${opts.maxUses}`;
  return out;
}

function parseScopeSegment(segment: string): PromoScope {
  if (segment.startsWith('category:')) return { kind: 'category', categoryId: segment.slice('category:'.length) };
  if (segment.startsWith('items:')) {
    return { kind: 'items', productIds: segment.slice('items:'.length).split(',').map((s) => s.trim()).filter(Boolean) };
  }
  return { kind: 'all' };
}

export function decodePromoType(type: string | null): PromoTerms {
  const segments = String(type ?? 'all').split('|').map((s) => s.trim()).filter(Boolean);
  const scope = parseScopeSegment(segments[0] ?? 'all');
  let minOrder: number | null = null;
  let maxUses: number | null = null;
  for (const segment of segments.slice(1)) {
    if (segment.startsWith('min:')) {
      const value = Number(segment.slice('min:'.length));
      if (Number.isFinite(value) && value > 0) minOrder = value;
    } else if (segment.startsWith('max:')) {
      const value = Number(segment.slice('max:'.length));
      if (Number.isInteger(value) && value > 0) maxUses = value;
    }
  }
  return { scope, minOrder, maxUses };
}

export function decodeScope(type: string | null): PromoScope {
  return decodePromoType(type).scope;
}

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;

/** Validate the minimum order amount: blank = no minimum; otherwise a
 * plain decimal string, > 0, at most 2 decimal places, <= 10,000,000. */
export function validateMinOrder(raw: unknown): { minOrder: number | null } | { error: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { minOrder: null };
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!AMOUNT_RE.test(text)) {
    return { error: 'Minimum order must be a plain number with at most 2 decimal places (e.g. 2000 or 2500.50).' };
  }
  const value = Number(text);
  if (!(value > 0)) return { error: 'Minimum order must be greater than 0, or left blank for no minimum.' };
  if (value > 10_000_000) return { error: 'Minimum order cannot exceed Rs. 10,000,000.' };
  return { minOrder: value };
}

/** Validate the maximum total uses: blank = unlimited until expiry;
 * otherwise a whole number 1..1,000,000. 0 is rejected — it would make
 * the code unusable; an admin who wants that should delete the code. */
export function validateMaxUses(raw: unknown): { maxUses: number | null } | { error: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { maxUses: null };
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) return { error: 'Maximum uses must be a whole number (e.g. 144), or left blank for unlimited.' };
  const value = Number(text);
  if (!(value >= 1)) return { error: 'Maximum uses must be at least 1, or left blank for unlimited until expiry.' };
  if (value > 1_000_000) return { error: 'Maximum uses cannot exceed 1,000,000.' };
  return { maxUses: value };
}

/** Canonicalize a client-supplied product ID list: strings, trimmed,
 * delimiter-free, deduplicated, sorted. */
export function canonicalProductIds(raw: unknown): { ids: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'Product list must be an array of product IDs.' };
  const cleaned: string[] = [];
  for (const item of raw) {
    const id = String(item ?? '').trim();
    if (!id) return { error: 'Product IDs cannot be empty.' };
    if (id.length > 40 || /[,:|]/.test(id)) return { error: `Product ID "${id.slice(0, 40)}" is not valid.` };
    cleaned.push(id);
  }
  const ids = [...new Set(cleaned)].sort();
  if (ids.length === 0) return { error: 'Pick at least one product for a product-specific code.' };
  if (ids.length > MAX_ITEMS_PER_CODE) return { error: `A promo code can cover at most ${MAX_ITEMS_PER_CODE} products.` };
  return { ids };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date (YYYY-MM-DD) in the store's timezone, Asia/Kathmandu. */
export function todayKathmandu(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(now);
}

/** Validate an expiry date: real calendar date, not before today (NPT).
 * Expiry is inclusive — a code expiring today stays valid all day. */
export function validateExpire(raw: unknown): { expire: string | null } | { error: string } {
  if (raw === null || raw === undefined || raw === '') return { expire: null };
  const text = String(raw).trim();
  if (!DATE_RE.test(text)) return { error: 'Expiry must be a date in YYYY-MM-DD format.' };
  const [y, m, d] = text.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return { error: 'Expiry is not a real calendar date.' };
  }
  if (text < todayKathmandu()) return { error: 'Expiry date cannot be in the past.' };
  return { expire: text };
}

export function promoStatus(row: Pick<PromoRow, 'expire'>): 'unexpired' | 'expired' | 'no-expiry' {
  if (!row.expire) return 'no-expiry';
  return String(row.expire).slice(0, 10) < todayKathmandu() ? 'expired' : 'unexpired';
}

export function isUniqueViolation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '23505' || /duplicate key|unique constraint/i.test(String(error.message ?? ''));
}

// ---------------------------------------------------------------------------
// Redemption: evaluation + the redemption ledger.
//
// Two storage modes, chosen per call by whether the dedicated table
// exists yet:
//   STRICT (after supabase/migrations/0008 is run): the promo_redemptions
//     table, with UNIQUE(promo_code_id, customer_id) and a
//     claim_promo_redemption() RPC that locks the promo row, re-checks
//     both limits and inserts the redemption in ONE transaction —
//     once-per-account and the usage cap are database-guaranteed.
//   FALLBACK (before the migration): one cms_items row per placed order
//     (path = 'promo-redemptions', item_id = order id, data = { code,
//     discount, eligibleSubtotal, customerId, scope, appliedAt }), with
//     application-level count-then-insert checks. Same behaviour, but
//     two perfectly simultaneous checkouts could both pass a limit
//     check — the migration removes that window.
// Either way the ledger is the source of truth for both usage limits
// (once per account, maximum total uses) and the admin "Used" counts,
// and a placed order consumes the use permanently: cancellation or
// refund never restores it.

export const REDEMPTION_PATH = 'promo-redemptions';
export const REDEMPTION_TABLE = 'promo_redemptions';

/** The one message shown for every promo failure except a minimum
 * shortfall — unknown, expired, scope mismatch, already used by this
 * account, and usage cap reached are indistinguishable on purpose. */
export const PROMO_INVALID_MESSAGE = "This promo code can't be applied to your order.";

export type PromoCartLine = {
  productId: string;
  /** The product's category display name (product.category), or ''. */
  categoryName: string;
  unitPrice: number;
  qty: number;
};

export type PromoEvaluation =
  | { ok: true; discount: number; eligibleSubtotal: number }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'shortfall'; shortfall: number; eligibleSubtotal: number };

/**
 * Evaluate a promo row against a priced cart. `categoryName` is the
 * CURRENT display name for the code's category scope (resolved live from
 * the category table by the caller), or null when the scope is not a
 * category / the category no longer exists (then nothing is eligible).
 * Delivery fees are never part of any line, so they never count toward
 * the minimum and are never discounted.
 */
export function evaluatePromo(args: {
  row: PromoRow;
  lines: PromoCartLine[];
  categoryName: string | null;
  usedByCustomer: boolean;
  totalUses: number;
}): PromoEvaluation {
  const { row, lines } = args;
  if (promoStatus(row) === 'expired') return { ok: false, reason: 'invalid' };
  const terms = decodePromoType(row.type);
  const eligible = lines.filter((line) => {
    if (terms.scope.kind === 'all') return true;
    if (terms.scope.kind === 'category') {
      return args.categoryName != null && line.categoryName === args.categoryName;
    }
    return terms.scope.productIds.includes(line.productId);
  });
  const eligibleSubtotal = eligible.reduce((sum, line) => sum + line.unitPrice * line.qty, 0);
  if (eligible.length === 0 || eligibleSubtotal <= 0) return { ok: false, reason: 'invalid' };
  if (args.usedByCustomer) return { ok: false, reason: 'invalid' };
  if (terms.maxUses != null && args.totalUses >= terms.maxUses) return { ok: false, reason: 'invalid' };
  if (terms.minOrder != null && eligibleSubtotal < terms.minOrder) {
    return { ok: false, reason: 'shortfall', shortfall: terms.minOrder - eligibleSubtotal, eligibleSubtotal };
  }
  const discountValue = Number(row.discount);
  if (!Number.isFinite(discountValue) || discountValue <= 0) return { ok: false, reason: 'invalid' };
  const discount = row.discount_type === 'percent'
    ? Math.round((eligibleSubtotal * discountValue) / 100)
    : Math.min(discountValue, eligibleSubtotal);
  if (!(discount > 0)) return { ok: false, reason: 'invalid' };
  return { ok: true, discount, eligibleSubtotal };
}

type SupabaseLike = {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rpc?: (fn: string, args: Record<string, unknown>) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' || /relation .* does not exist/i.test(String(error.message ?? ''));
}

/** Which ledger is live: the dedicated table once migration 0008 has
 * been run, the cms_items log until then. */
export async function redemptionLedger(supabase: SupabaseLike): Promise<'table' | 'cms'> {
  const { error } = await supabase.from(REDEMPTION_TABLE).select('id').limit(1);
  return isMissingTableError(error) ? 'cms' : 'table';
}

/** Usage counts for one code: total redemptions + whether this customer
 * has already redeemed it. Reads whichever ledger is live. */
export async function getPromoUsage(
  supabase: SupabaseLike,
  row: Pick<PromoRow, 'id' | 'code'>,
  customerId: string,
): Promise<{ totalUses: number; usedByCustomer: boolean }> {
  if ((await redemptionLedger(supabase)) === 'table') {
    const { data, error } = await supabase
      .from(REDEMPTION_TABLE)
      .select('customer_id')
      .eq('promo_code_id', row.id);
    if (error) throw new Error('Could not check promo code usage.');
    const rows = (data ?? []) as Array<{ customer_id?: unknown }>;
    return {
      totalUses: rows.length,
      usedByCustomer: rows.some((r) => String(r.customer_id ?? '') === customerId),
    };
  }
  const { data, error } = await supabase
    .from('cms_items')
    .select('data')
    .eq('path', REDEMPTION_PATH)
    .filter('data->>code', 'eq', String(row.code));
  if (error) throw new Error('Could not check promo code usage.');
  const rows = (data ?? []) as Array<{ data?: { customerId?: unknown } }>;
  return {
    totalUses: rows.length,
    usedByCustomer: rows.some((r) => String(r.data?.customerId ?? '') === customerId),
  };
}

/** Redemption counts for every code at once (admin list "Used" column). */
export async function getRedemptionCounts(supabase: SupabaseLike): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if ((await redemptionLedger(supabase)) === 'table') {
    const { data, error } = await supabase.from(REDEMPTION_TABLE).select('code_snapshot').limit(10000);
    if (error) return counts;
    for (const row of (data ?? []) as Array<{ code_snapshot?: unknown }>) {
      const code = String(row.code_snapshot ?? '');
      if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return counts;
  }
  const { data, error } = await supabase
    .from('cms_items')
    .select('data')
    .eq('path', REDEMPTION_PATH)
    .limit(10000);
  if (error) return counts;
  for (const row of (data ?? []) as Array<{ data?: { code?: unknown } }>) {
    const code = String(row.data?.code ?? '');
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return counts;
}

export type RedemptionClaim =
  | { mode: 'strict' }
  | { mode: 'deferred' }
  | { mode: 'rejected' };

/**
 * Claim a redemption for an order that is about to be placed.
 * STRICT mode: the claim_promo_redemption RPC locks the promo row,
 * re-checks once-per-account + the usage cap and inserts the redemption
 * atomically — 'rejected' means a limit was hit at claim time. The
 * caller must releaseRedemption() if the order insert then fails.
 * FALLBACK mode: returns 'deferred' — the caller records the redemption
 * with recordRedemption() after the order insert succeeds (the
 * evaluation checks already ran; the tiny simultaneous-checkout window
 * is the documented pre-migration trade-off).
 */
export async function claimRedemption(
  supabase: SupabaseLike,
  args: {
    promoId: number | string;
    code: string;
    customerId: string;
    orderId: string;
    discount: number;
    eligibleSubtotal: number;
    maxUses: number | null;
  },
): Promise<RedemptionClaim> {
  if ((await redemptionLedger(supabase)) !== 'table' || typeof supabase.rpc !== 'function') {
    return { mode: 'deferred' };
  }
  const { data, error } = await supabase.rpc('claim_promo_redemption', {
    p_promo_id: Number(args.promoId),
    p_customer_id: args.customerId,
    p_order_id: args.orderId,
    p_code: args.code,
    p_discount: args.discount,
    p_eligible: args.eligibleSubtotal,
    p_max_uses: args.maxUses,
  });
  if (error) {
    // RPC missing (partial migration) — fall back rather than break checkout.
    if (error.code === 'PGRST202' || /function .* does not exist/i.test(String(error.message ?? ''))) {
      return { mode: 'deferred' };
    }
    console.error(`[promo] claim RPC failed for code=${args.code} order=${args.orderId}: ${String(error.message ?? error)}`);
    return { mode: 'rejected' };
  }
  const result = (data ?? {}) as { ok?: unknown };
  return result.ok === true ? { mode: 'strict' } : { mode: 'rejected' };
}

/** Undo a strict-mode claim when the order insert failed afterwards. */
export async function releaseRedemption(supabase: SupabaseLike, orderId: string): Promise<void> {
  const { error } = await supabase.from(REDEMPTION_TABLE).delete().eq('order_id', orderId);
  if (error) {
    console.error(`[promo] CRITICAL: could not release redemption for failed order=${orderId}: ${String(error.message ?? error)}`);
  }
}

/** Record a redemption in fallback mode, after the order insert
 * succeeds. Returns an error message or null; callers log failures
 * loudly but keep the order — the discount was valid when placed. */
export async function recordRedemption(
  supabase: SupabaseLike,
  args: { orderId: string; code: string; discount: number; eligibleSubtotal: number; customerId: string; scope: string },
): Promise<string | null> {
  const { error } = await supabase.from('cms_items').insert({
    path: REDEMPTION_PATH,
    item_id: args.orderId,
    data: {
      code: args.code,
      discount: args.discount,
      eligibleSubtotal: args.eligibleSubtotal,
      customerId: args.customerId,
      scope: args.scope,
      appliedAt: new Date().toISOString(),
    },
    updated_at: new Date().toISOString(),
  });
  return error ? String(error.message ?? 'redemption log write failed') : null;
}
