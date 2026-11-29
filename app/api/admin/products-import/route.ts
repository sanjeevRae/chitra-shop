import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/supabase';
import { validateOrigin } from '@/lib/csrf';
import {
  commitChunk,
  loadStage,
  parseAndStage,
  stageSummary,
  IMPORT_MODES,
  type ImportMode,
} from '@/lib/product-import';

// Bulk CSV product import.
// POST ?phase=validate — multipart file upload; parses + validates + stages
//   the normalized rows server-side and returns a preview. Nothing is written
//   to the product table.
// POST ?phase=commit — JSON { importId }; writes the staged rows in chunks
//   of 100 (call repeatedly until done:true). Idempotent: committing a
//   finished import returns its stored result without writing again.
// Both phases sit behind the same admin session + Origin CSRF gate as
// /api/admin. The uploaded file is never stored on disk and its name is
// only used for the .csv extension check.

export const runtime = 'nodejs';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMITS = { validate: 10, commit: 80 } as const;
const attempts = new Map<string, number[]>();

function rateLimited(adminId: string, kind: keyof typeof RATE_LIMITS): boolean {
  const key = `${adminId}:${kind}`;
  const now = Date.now();
  const recent = (attempts.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  attempts.set(key, recent);
  return recent.length > RATE_LIMITS[kind];
}

function getToken(request: Request): string | null {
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

export async function POST(request: Request) {
  const originCheck = validateOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.error }, { status: 403 });
  }
  const supabase = getSupabaseAdmin();
  const auth = await requireAdminSession(supabase, getToken(request));
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: 401 });

  const phase = new URL(request.url).searchParams.get('phase');

  if (phase === 'validate') {
    if (rateLimited(auth.adminId, 'validate')) {
      return NextResponse.json({ error: 'Too many import attempts. Wait a few minutes and try again.' }, { status: 429 });
    }
    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    const modeRaw = String(form?.get('mode') ?? 'upsert');
    const mode = (IMPORT_MODES as string[]).includes(modeRaw) ? (modeRaw as ImportMode) : 'upsert';
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'No CSV file received.' }, { status: 400 });
    }
    if (!/\.csv$/i.test(file.name)) {
      return NextResponse.json({ error: 'Only .csv files are accepted.' }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: 'File is too large (max 5 MB).' }, { status: 400 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      return NextResponse.json({ error: 'Compressed files are not accepted — upload the plain .csv.' }, { status: 400 });
    }
    let csvText: string;
    try {
      csvText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return NextResponse.json({ error: 'File must be UTF-8 encoded text.' }, { status: 400 });
    }
    if (csvText.charCodeAt(0) === 0xfeff) csvText = csvText.slice(1);

    const result = await parseAndStage(supabase, auth.adminId, csvText, mode);
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    const { stage } = result;
    console.log(
      `[product-import] staged id=${stage.id} admin=${auth.adminId} mode=${stage.mode} hash=${stage.fileHash.slice(0, 12)} rows=${stage.rows.length} errors=${stage.errors.length}`,
    );
    return NextResponse.json({
      importId: stage.id,
      mode: stage.mode,
      expiresAt: stage.expiresAt,
      summary: stageSummary(stage),
      rows: stage.rows.slice(0, 100).map((r) => ({
        row: r.row,
        action: r.action,
        productId: r.productId,
        name: r.name,
        price: r.price,
        changedFields: r.changedFields,
        priceChange: r.priceChange,
      })),
      errors: stage.errors,
    });
  }

  if (phase === 'commit') {
    if (rateLimited(auth.adminId, 'commit')) {
      return NextResponse.json({ error: 'Too many import attempts. Wait a few minutes and try again.' }, { status: 429 });
    }
    const body = (await request.json().catch(() => null)) as { importId?: string } | null;
    const importId = String(body?.importId ?? '');
    const stage = await loadStage(supabase, importId);
    if (!stage) return NextResponse.json({ error: 'Import preview not found. Upload the CSV again.' }, { status: 404 });
    if (stage.adminId !== auth.adminId) {
      return NextResponse.json({ error: 'This import belongs to a different admin session.' }, { status: 403 });
    }
    if (stage.status !== 'committed' && new Date(stage.expiresAt).getTime() < Date.now()) {
      return NextResponse.json({ error: 'This import preview has expired (30 minutes). Upload the CSV again.' }, { status: 410 });
    }
    const { stage: after, done } = await commitChunk(supabase, stage);
    if (done) {
      const summary = stageSummary(after);
      console.log(
        `[product-import] committed id=${after.id} admin=${auth.adminId} created=${summary.created} updated=${summary.updated} failed=${summary.failed}`,
      );
      if (summary.created + summary.updated > 0) {
        revalidatePath('/');
        revalidatePath('/product');
        revalidatePath('/product/[id]', 'page');
        revalidatePath('/sitemap.xml');
      }
      return NextResponse.json({ done: true, summary, results: after.results });
    }
    return NextResponse.json({
      done: false,
      processed: after.processed,
      total: after.rows.length,
      summary: stageSummary(after),
      results: after.results,
    });
  }

  return NextResponse.json({ error: 'Unknown phase.' }, { status: 400 });
}
