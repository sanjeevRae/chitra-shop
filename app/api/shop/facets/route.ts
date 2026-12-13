// GET /api/shop/facets?category=<slug or name>
// Filter sidebar data: categories + counts, brands + counts (scoped to
// the selected category), price bounds. Cached server-side 60s.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { facetRows, buildFacets } from '@/lib/catalog-facets';
import { apiLimiter } from '@/lib/rate-limit';

export async function GET(request: Request) {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  const gate = apiLimiter.check(`facets:${ip}`);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please wait a moment.' },
      { status: 429, headers: { 'retry-after': String(gate.retryAfterSeconds) } },
    );
  }
  const { searchParams } = new URL(request.url);
  const category = String(searchParams.get('category') ?? '').trim();
  try {
    let categoryName = category;
    if (category) {
      const supabase = getSupabaseAdmin();
      const { data } = await supabase
        .from('category')
        .select('name')
        .eq('id', category)
        .maybeSingle();
      const name = String((data as { name?: unknown } | null)?.name ?? '').trim();
      if (name) categoryName = name;
    }
    const facets = buildFacets(await facetRows(), categoryName);
    // Category ids for links: resolve display name -> slug when known.
    const supabase = getSupabaseAdmin();
    const { data: cats } = await supabase.from('category').select('id,name').limit(200);
    const idByName = new Map(
      ((cats ?? []) as { id: unknown; name: unknown }[]).map(row => [
        String(row.name ?? '').trim().toLowerCase(),
        String(row.id ?? '').trim(),
      ]),
    );
    return NextResponse.json(
      {
        ...facets,
        categories: facets.categories.map(c => ({
          ...c,
          id: idByName.get(c.name.toLowerCase()) ?? c.name,
        })),
      },
      { headers: { 'cache-control': 'public, max-age=60' } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Facets request failed.' },
      { status: 500 },
    );
  }
}
