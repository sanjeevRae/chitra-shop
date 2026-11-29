import { createHash, randomUUID } from 'node:crypto';
import Papa from 'papaparse';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Product } from '@/data/products';
import { rowToProduct, saveProductRow, type ProductRow } from '@/lib/product-save';

// Bulk CSV product import — server-side core.
//
// Flow: validate (parse + validate + stage the normalized rows server-side
// in cms_items under an opaque import id) -> commit (chunked; the client
// sends only the import id, never product data, so what was previewed is
// exactly what gets written). Updates use PATCH semantics: a blank cell
// leaves the existing value untouched; the literal __CLEAR__ clears a field.
// Protected fields (rating, reviews, embeddings, order data) are never
// touched: the import builds products through the shared rowToProduct /
// productToRow mapper and only overrides allow-listed fields.

export const IMPORT_COLUMNS = [
  'product_id', 'name', 'price', 'original_price', 'stock', 'brand', 'sku',
  'category', 'image_url', 'gallery_urls', 'description', 'information',
  'sizes', 'colors', 'specifications', 'tag', 'enabled', 'seo_description',
] as const;

export type ImportMode = 'create' | 'update' | 'upsert';
export const IMPORT_MODES: ImportMode[] = ['create', 'update', 'upsert'];

const MAX_ROWS = 1000;
const STAGE_TTL_MS = 30 * 60 * 1000;
const CHUNK_SIZE = 100;
const CLEAR = '__CLEAR__';
const SEMANTIC_FIELDS = new Set(['name', 'brand', 'category', 'tag', 'description']);

export type StagedRow = {
  row: number;
  action: 'create' | 'update';
  productId: string | null;
  name: string;
  price: number | null;
  patch: Record<string, unknown>;
  changedFields: string[];
  clears: string[];
  priceChange: { from: number; to: number } | null;
  baseUpdatedAt: string | null;
};

export type ImportRowError = { row: number; message: string };
export type ImportRowResult = {
  row: number;
  status: 'created' | 'updated' | 'failed';
  productId?: string;
  message?: string;
};

export type ImportStage = {
  id: string;
  adminId: string;
  mode: ImportMode;
  fileHash: string;
  status: 'previewed' | 'committed';
  createdAt: string;
  expiresAt: string;
  rows: StagedRow[];
  errors: ImportRowError[];
  results: ImportRowResult[];
  processed: number;
};

const STAGE_PATH = 'product-imports';

async function saveStage(supabase: SupabaseClient, stage: ImportStage): Promise<void> {
  await supabase.from('cms_items').upsert(
    { path: STAGE_PATH, item_id: stage.id, data: stage, updated_at: new Date().toISOString() },
    { onConflict: 'path,item_id' },
  );
}

export async function loadStage(supabase: SupabaseClient, id: string): Promise<ImportStage | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await supabase
    .from('cms_items')
    .select('data')
    .eq('path', STAGE_PATH)
    .eq('item_id', id)
    .maybeSingle();
  return (data?.data as ImportStage) ?? null;
}

function isValidUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    return true;
  } catch {
    return false;
  }
}

const PRICE_RE = /^\d+(\.\d{1,2})?$/;
const STOCK_RE = /^\d+$/;

function splitList(cell: string): string[] {
  return cell.split(';').map((item) => item.trim()).filter(Boolean);
}

type ExistingInfo = {
  product: Product;
  updatedAt: string | null;
  price: number;
  sku: string;
};

export async function parseAndStage(
  supabase: SupabaseClient,
  adminId: string,
  csvText: string,
  mode: ImportMode,
): Promise<{ stage: ImportStage } | { error: string }> {
  if (csvText.includes('\0')) return { error: 'File contains NUL bytes — not a valid CSV.' };

  const parsed = Papa.parse<string[]>(csvText, { skipEmptyLines: 'greedy' });
  const structural = parsed.errors.filter((e) => e.type === 'Quotes' || e.type === 'Delimiter');
  if (structural.length > 0) {
    return { error: `Malformed CSV: ${structural[0]?.message ?? 'bad quoting'} (row ${(structural[0]?.row ?? 0) + 1}). Fix the file structure and upload again.` };
  }
  const grid = parsed.data.filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (grid.length < 2) return { error: 'CSV has a header row but no data rows.' };

  const headers = grid[0].map((h) => String(h ?? '').trim().toLowerCase());
  const seenHeaders = new Set<string>();
  for (const h of headers) {
    if (!h) return { error: 'CSV header contains an empty column name.' };
    if (seenHeaders.has(h)) return { error: `Duplicate column in header: "${h}".` };
    seenHeaders.add(h);
    if (!(IMPORT_COLUMNS as readonly string[]).includes(h)) {
      return { error: `Unknown column: "${h}". Allowed columns: ${IMPORT_COLUMNS.join(', ')}.` };
    }
  }
  if (!seenHeaders.has('name') || !seenHeaders.has('price')) {
    return { error: 'CSV must include the "name" and "price" columns.' };
  }

  const dataRows = grid.slice(1);
  if (dataRows.length > MAX_ROWS) {
    return { error: `Too many rows: ${dataRows.length}. Maximum is ${MAX_ROWS} data rows per file.` };
  }

  const colIndex = new Map(headers.map((h, i) => [h, i]));
  const cell = (rowArr: string[], col: string): string => {
    const i = colIndex.get(col);
    if (i === undefined) return '';
    return String(rowArr[i] ?? '').trim();
  };

  // ---- Lookups: existing products referenced by id, SKU owners, categories.
  const wantedIds = new Set<string>();
  const wantedSkus = new Set<string>();
  for (const r of dataRows) {
    const id = cell(r, 'product_id');
    if (id) wantedIds.add(id);
    const sku = cell(r, 'sku');
    if (sku && sku !== CLEAR) wantedSkus.add(sku.toLowerCase());
  }
  const existingById = new Map<string, ExistingInfo>();
  const idList = [...wantedIds];
  for (let i = 0; i < idList.length; i += 200) {
    const chunk = idList.slice(i, i + 200);
    const { data } = await supabase.from('product').select('*').in('product_id', chunk);
    for (const row of (data ?? []) as (ProductRow & { updated_at?: string | null })[]) {
      const product = rowToProduct(row);
      existingById.set(String(row.product_id), {
        product,
        updatedAt: row.updated_at ?? null,
        price: Number(row.price ?? 0),
        sku: String(row.sku ?? '').trim().toLowerCase(),
      });
    }
  }
  const skuOwner = new Map<string, string>();
  const skuList = [...wantedSkus];
  for (let i = 0; i < skuList.length; i += 25) {
    const chunk = skuList.slice(i, i + 25);
    // Case-insensitive owner lookup (PostgREST eq is case-sensitive).
    const orFilter = chunk
      .map((s) => `sku.ilike."${s.replace(/["%,()]/g, '')}"`)
      .join(',');
    if (!orFilter) continue;
    const { data } = await supabase.from('product').select('product_id,sku').or(orFilter);
    for (const row of (data ?? []) as { product_id: string; sku: string | null }[]) {
      if (row.sku) skuOwner.set(String(row.sku).trim().toLowerCase(), String(row.product_id));
    }
  }
  // SKU matching above is exact-case in the query; also resolve case-insensitively
  // for the file's SKUs by scanning owners of lower-cased variants is skipped —
  // within-file and exact checks still apply. Category names:
  const categoryByLower = new Map<string, string>();
  {
    const { data } = await supabase.from('category').select('name');
    for (const row of (data ?? []) as { name: string | null }[]) {
      if (row.name) categoryByLower.set(row.name.trim().toLowerCase(), row.name.trim());
    }
  }

  const errors: ImportRowError[] = [];
  const staged: StagedRow[] = [];
  const seenIds = new Map<string, number>();
  const seenSkus = new Map<string, number>();

  dataRows.forEach((rowArr, idx) => {
    const rowNo = idx + 2; // header is line 1
    const fail = (message: string) => { errors.push({ row: rowNo, message }); };
    if (rowArr.length !== headers.length) {
      fail(`Expected ${headers.length} fields, found ${rowArr.length}. Check for unquoted commas.`);
      return;
    }
    const rawId = cell(rowArr, 'product_id');
    const existing = rawId ? existingById.get(rawId) : undefined;

    if (rawId && !/^\d{1,20}$/.test(rawId)) { fail(`product_id "${rawId}" must be a numeric ID.`); return; }
    if (rawId) {
      const first = seenIds.get(rawId);
      if (first !== undefined) { fail(`product_id ${rawId} already used on row ${first}.`); return; }
      seenIds.set(rawId, rowNo);
    }

    let action: 'create' | 'update';
    if (mode === 'create') {
      if (rawId) { fail(existing ? `product_id ${rawId} already exists — "Create only" mode cannot update it.` : `New products must leave product_id blank — the server assigns the ID.`); return; }
      action = 'create';
    } else if (mode === 'update') {
      if (!rawId) { fail('"Update only" mode requires a product_id on every row.'); return; }
      if (!existing) { fail(`product_id ${rawId} does not exist — nothing to update.`); return; }
      action = 'update';
    } else {
      if (rawId && !existing) { fail(`product_id ${rawId} does not exist. For new products leave product_id blank — the server assigns the ID.`); return; }
      action = rawId ? 'update' : 'create';
    }

    const patch: Record<string, unknown> = {};
    const clears: string[] = [];
    // Text-ish fields with per-field caps. `key` is the Product field name.
    const textField = (col: string, key: string, cap: number) => {
      const v = cell(rowArr, col);
      if (v === '') return true;
      if (v === CLEAR) { patch[key] = ''; clears.push(key); return true; }
      if (v.length > cap) { fail(`${col} is too long (${v.length} chars, max ${cap}).`); return false; }
      patch[key] = v;
      return true;
    };

    // name
    const nameCell = cell(rowArr, 'name');
    if (nameCell === CLEAR) { fail('name cannot be cleared.'); return; }
    if (nameCell !== '') {
      if (nameCell.length > 300) { fail(`name is too long (${nameCell.length} chars, max 300).`); return; }
      patch.name = nameCell;
    } else if (action === 'create') { fail('name is required for new products.'); return; }

    // price
    const priceCell = cell(rowArr, 'price');
    let effectivePrice: number | null = existing ? existing.price : null;
    if (priceCell !== '') {
      if (!PRICE_RE.test(priceCell)) { fail(`price "${priceCell}" must be a plain number like 1499 or 1499.50 (no commas or currency symbols).`); return; }
      const p = Number(priceCell);
      if (!(p > 0) || p > 10_000_000) { fail('price must be greater than 0 and at most 10,000,000.'); return; }
      patch.price = p;
      effectivePrice = p;
    } else if (action === 'create') { fail('price is required for new products.'); return; }

    // original_price
    const origCell = cell(rowArr, 'original_price');
    if (origCell === CLEAR) { patch.originalPrice = null; clears.push('originalPrice'); }
    else if (origCell !== '') {
      if (!PRICE_RE.test(origCell)) { fail(`original_price "${origCell}" must be a plain number.`); return; }
      const o = Number(origCell);
      if (o < 0 || o > 10_000_000) { fail('original_price must be between 0 and 10,000,000.'); return; }
      if (effectivePrice !== null && o > 0 && o < effectivePrice) {
        fail(`original_price (${o}) must be greater than or equal to price (${effectivePrice}).`);
        return;
      }
      patch.originalPrice = o;
    }

    // stock
    const stockCell = cell(rowArr, 'stock');
    if (stockCell !== '') {
      if (!STOCK_RE.test(stockCell)) { fail(`stock "${stockCell}" must be a whole number.`); return; }
      const s = Number(stockCell);
      if (!Number.isSafeInteger(s) || s > 1_000_000) { fail('stock must be between 0 and 1,000,000.'); return; }
      patch.stock = s;
    }

    if (!textField('brand', 'brand', 200)) return;
    if (!textField('tag', 'tag', 200)) return;
    if (!textField('description', 'description', 20_000)) return;
    if (!textField('information', 'information', 20_000)) return;
    if (!textField('seo_description', 'seoDescription', 1_000)) return;

    // sku
    const skuCell = cell(rowArr, 'sku');
    if (skuCell === CLEAR) { patch.sku = ''; clears.push('sku'); }
    else if (skuCell !== '') {
      if (skuCell.length > 100) { fail('sku is too long (max 100 chars).'); return; }
      const key = skuCell.toLowerCase();
      const firstRow = seenSkus.get(key);
      if (firstRow !== undefined) { fail(`sku "${skuCell}" is also used on row ${firstRow}.`); return; }
      seenSkus.set(key, rowNo);
      const owner = skuOwner.get(key);
      if (owner && owner !== rawId) { fail(`sku "${skuCell}" already belongs to product ${owner}.`); return; }
      patch.sku = skuCell;
    }

    // category (must match an existing category name when the table has any)
    const catCell = cell(rowArr, 'category');
    if (catCell === CLEAR) { patch.category = ''; clears.push('category'); }
    else if (catCell !== '') {
      if (catCell.length > 200) { fail('category is too long (max 200 chars).'); return; }
      if (categoryByLower.size > 0) {
        const canonical = categoryByLower.get(catCell.toLowerCase());
        if (!canonical) { fail(`category "${catCell}" does not match an existing category.`); return; }
        patch.category = canonical;
      } else {
        patch.category = catCell;
      }
    }

    // images
    const imgCell = cell(rowArr, 'image_url');
    if (imgCell === CLEAR) { patch.image = ''; clears.push('image'); }
    else if (imgCell !== '') {
      if (imgCell.length > 2048 || !isValidUrl(imgCell)) { fail('image_url must be a valid http(s) URL without embedded credentials.'); return; }
      patch.image = imgCell;
    }
    const galCell = cell(rowArr, 'gallery_urls');
    if (galCell === CLEAR) { patch.images = []; clears.push('images'); }
    else if (galCell !== '') {
      const urls = splitList(galCell);
      if (urls.length > 20) { fail('gallery_urls has too many URLs (max 20).'); return; }
      const bad = urls.find((u) => u.length > 2048 || !isValidUrl(u));
      if (bad) { fail(`gallery_urls contains an invalid URL: ${bad.slice(0, 80)}`); return; }
      patch.images = urls;
    }

    // sizes / colors
    const sizeCell = cell(rowArr, 'sizes');
    if (sizeCell === CLEAR) { patch.sizes = []; clears.push('sizes'); }
    else if (sizeCell !== '') {
      const items = splitList(sizeCell);
      if (items.length > 50 || items.some((i) => i.length > 100)) { fail('sizes: max 50 entries, each up to 100 chars.'); return; }
      patch.sizes = items;
    }
    const colorCell = cell(rowArr, 'colors');
    if (colorCell === CLEAR) { patch.colors = []; clears.push('colors'); }
    else if (colorCell !== '') {
      const items = splitList(colorCell);
      if (items.length > 50 || items.some((i) => i.length > 100)) { fail('colors: max 50 entries, each up to 100 chars.'); return; }
      patch.colors = items.map((name) => ({ name, hex: '' }));
    }

    // specifications "Label: Value; Label: Value"
    const specCell = cell(rowArr, 'specifications');
    if (specCell === CLEAR) { patch.specifications = []; clears.push('specifications'); }
    else if (specCell !== '') {
      const parts = splitList(specCell);
      if (parts.length > 100) { fail('specifications: max 100 entries.'); return; }
      const specs: { label: string; value: string }[] = [];
      for (const part of parts) {
        const colon = part.indexOf(':');
        if (colon < 1) { fail(`specifications entry "${part.slice(0, 60)}" must look like "Label: Value".`); return; }
        const label = part.slice(0, colon).trim();
        const value = part.slice(colon + 1).trim();
        if (label.length > 100 || value.length > 500) { fail('specifications: label max 100 chars, value max 500 chars.'); return; }
        specs.push({ label, value });
      }
      patch.specifications = specs;
    }

    // enabled
    const enCell = cell(rowArr, 'enabled').toLowerCase();
    if (enCell !== '') {
      if (['true', '1', 'yes'].includes(enCell)) patch.enabled = true;
      else if (['false', '0', 'no'].includes(enCell)) patch.enabled = false;
      else { fail(`enabled "${enCell}" must be true or false.`); return; }
    }

    // Changed fields (updates): compare patch against the existing product.
    let changedFields: string[] = [];
    let priceChange: StagedRow['priceChange'] = null;
    if (action === 'update' && existing) {
      const cur = existing.product as unknown as Record<string, unknown>;
      changedFields = Object.keys(patch).filter((key) => {
        const next = patch[key];
        const prev = cur[key];
        if (typeof next === 'number' || typeof prev === 'number') return Number(next) !== Number(prev);
        return JSON.stringify(next ?? null) !== JSON.stringify(prev ?? null);
      });
      if (patch.price !== undefined && Number(patch.price) !== existing.price) {
        priceChange = { from: existing.price, to: Number(patch.price) };
      }
    } else {
      changedFields = Object.keys(patch);
    }

    staged.push({
      row: rowNo,
      action,
      productId: action === 'update' ? rawId : null,
      name: String(patch.name ?? existing?.product.name ?? ''),
      price: patch.price !== undefined ? Number(patch.price) : effectivePrice,
      patch,
      changedFields,
      clears,
      priceChange,
      baseUpdatedAt: existing?.updatedAt ?? null,
    });
  });

  const stage: ImportStage = {
    id: randomUUID(),
    adminId,
    mode,
    fileHash: createHash('sha256').update(csvText).digest('hex'),
    status: 'previewed',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + STAGE_TTL_MS).toISOString(),
    rows: staged,
    errors,
    results: [],
    processed: 0,
  };
  await saveStage(supabase, stage);
  return { stage };
}

async function generateProductId(supabase: SupabaseClient): Promise<string | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = String(100000 + Math.floor(Math.random() * 900000));
    const { data } = await supabase.from('product').select('product_id').eq('product_id', candidate).maybeSingle();
    if (!data) return candidate;
  }
  return null;
}

// The shared productToRow mapper skips empty brand/sku and empty list
// fields, so an explicit __CLEAR__ for those columns is applied directly.
const CLEAR_COLUMNS: Record<string, { column: string; value: unknown }> = {
  brand: { column: 'brand', value: null },
  sku: { column: 'sku', value: null },
  specifications: { column: 'specifications', value: '[]' },
  sizes: { column: 'size', value: null },
  colors: { column: 'color', value: null },
  originalPrice: { column: 'original_price', value: null },
};

async function applyClears(supabase: SupabaseClient, productId: string, clears: string[]): Promise<string | null> {
  const targets = clears.map((key) => CLEAR_COLUMNS[key]).filter(Boolean);
  if (targets.length === 0) return null;
  const update: Record<string, unknown> = {};
  for (const t of targets) update[t.column] = t.value;
  const { error } = await supabase.from('product').update(update).eq('product_id', productId);
  return error ? error.message : null;
}

export async function commitChunk(
  supabase: SupabaseClient,
  stage: ImportStage,
): Promise<{ stage: ImportStage; done: boolean }> {
  if (stage.status === 'committed') return { stage, done: true };
  const slice = stage.rows.slice(stage.processed, stage.processed + CHUNK_SIZE);

  for (const stagedRow of slice) {
    const fail = (message: string) => {
      stage.results.push({ row: stagedRow.row, status: 'failed', productId: stagedRow.productId ?? undefined, message });
    };
    try {
      if (stagedRow.action === 'update') {
        const { data } = await supabase.from('product').select('*').eq('product_id', stagedRow.productId).maybeSingle();
        if (!data) { fail('Product no longer exists.'); continue; }
        const row = data as ProductRow & { updated_at?: string | null };
        if (stagedRow.baseUpdatedAt && row.updated_at && row.updated_at !== stagedRow.baseUpdatedAt) {
          fail('This product changed after the preview was made. Re-upload the CSV to refresh the preview.');
          continue;
        }
        if (stagedRow.patch.price !== undefined) {
          const keptOriginal = Number(row.original_price ?? 0);
          if (keptOriginal > 0 && keptOriginal < Number(stagedRow.patch.price) && stagedRow.patch.originalPrice === undefined) {
            fail(`New price (${stagedRow.patch.price}) is higher than the existing original_price (${keptOriginal}). Include original_price in the CSV or clear it with __CLEAR__.`);
            continue;
          }
        }
        if (stagedRow.changedFields.length === 0) {
          stage.results.push({ row: stagedRow.row, status: 'updated', productId: stagedRow.productId ?? undefined, message: 'No changes.' });
          continue;
        }
        const merged: Product = { ...rowToProduct(row), ...(stagedRow.patch as Partial<Product>), id: String(row.product_id) };
        const semanticChanged = stagedRow.changedFields.some((f) => SEMANTIC_FIELDS.has(f));
        const message = await saveProductRow(supabase, merged, { skipEmbedding: !semanticChanged });
        if (message) { fail(`Save failed: ${message}`); continue; }
        const clearErr = await applyClears(supabase, String(row.product_id), stagedRow.clears);
        if (clearErr) { fail(`Saved, but clearing fields failed: ${clearErr}`); continue; }
        stage.results.push({ row: stagedRow.row, status: 'updated', productId: String(row.product_id) });
      } else {
        // create
        const newId = await generateProductId(supabase);
        if (!newId) { fail('Could not allocate a unique product ID. Try again.'); continue; }
        const product: Product = {
          id: newId,
          name: '',
          price: 0,
          category: '',
          image: '',
          description: '',
          reviews: [],
          rating: 0,
          reviewCount: 0,
          ...(stagedRow.patch as Partial<Product>),
        };
        if (!product.cloudinaryAccount) product.cloudinaryAccount = 'products_1';
        const message = await saveProductRow(supabase, product, { insertOnly: true });
        if (message) { fail(`Save failed: ${message}`); continue; }
        const clearErr = await applyClears(supabase, newId, stagedRow.clears);
        if (clearErr) { fail(`Saved, but clearing fields failed: ${clearErr}`); continue; }
        stage.results.push({ row: stagedRow.row, status: 'created', productId: newId });
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : 'Unexpected error.');
    }
  }

  stage.processed += slice.length;
  const done = stage.processed >= stage.rows.length;
  if (done) stage.status = 'committed';
  await saveStage(supabase, stage);
  return { stage, done };
}

export function stageSummary(stage: ImportStage) {
  const created = stage.results.filter((r) => r.status === 'created').length;
  const updated = stage.results.filter((r) => r.status === 'updated').length;
  const failed = stage.results.filter((r) => r.status === 'failed').length;
  return {
    totalRows: stage.rows.length + stage.errors.length,
    validRows: stage.rows.length,
    creates: stage.rows.filter((r) => r.action === 'create').length,
    updates: stage.rows.filter((r) => r.action === 'update').length,
    errorRows: stage.errors.length,
    created,
    updated,
    failed,
  };
}
