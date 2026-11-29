import { randomInt } from 'node:crypto';

// Promo code domain logic — shared by /api/admin (action=promo-codes) and
// the PromoAdmin UI types. Storage contract for the existing `promo_code`
// table (id, code, discount, discount_type, type, created_at, expire):
//   discount_type: 'amount' (Rs) | 'percent'
//   type (scope):  'all' | 'category:<category-slug-id>' | 'items:<id,id,...>'
// The API builds the scope string itself from structured client input; a
// raw scope string from the client is never accepted. Product IDs are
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

export function decodeScope(type: string | null): PromoScope {
  const value = String(type ?? 'all');
  if (value.startsWith('category:')) return { kind: 'category', categoryId: value.slice('category:'.length) };
  if (value.startsWith('items:')) {
    return { kind: 'items', productIds: value.slice('items:'.length).split(',').map((s) => s.trim()).filter(Boolean) };
  }
  return { kind: 'all' };
}

/** Canonicalize a client-supplied product ID list: strings, trimmed,
 * delimiter-free, deduplicated, sorted. */
export function canonicalProductIds(raw: unknown): { ids: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'Product list must be an array of product IDs.' };
  const cleaned: string[] = [];
  for (const item of raw) {
    const id = String(item ?? '').trim();
    if (!id) return { error: 'Product IDs cannot be empty.' };
    if (id.length > 40 || /[,:]/.test(id)) return { error: `Product ID "${id.slice(0, 40)}" is not valid.` };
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
