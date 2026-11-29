// Server-side read of the homepage hero banners — the same rows and shape
// GET /api/storefront?action=hero returns (dedicated `herobanner` table),
// so the server page can seed the homepage hero (and its <h1>) into the
// initial HTML instead of waiting for the client fetch.
import { getSupabaseAdmin } from '@/lib/supabase';

export async function fetchHeroBannerItems(): Promise<Record<string, unknown>[]> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('herobanner')
      .select('*')
      .eq('enabled', true)
      .order('position', { ascending: true })
      .order('id', { ascending: true });
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map(record => {
      const slides = Array.isArray(record.slides)
        ? (record.slides as Record<string, unknown>[])
            .map(slide => ({
              image: String(slide?.image ?? ''),
              eyebrow: String(slide?.eyebrow ?? ''),
              title: String(slide?.title ?? ''),
              subtitle: String(slide?.subtitle ?? ''),
              buttonLabel: String(slide?.buttonLabel ?? ''),
              buttonHref: String(slide?.buttonHref ?? '/product'),
            }))
            .filter(slide => slide.image || slide.title)
        : [];
      return {
        id: String(record.id ?? ''),
        eyebrow: String(record.eyebrow ?? ''),
        title: String(record.title ?? ''),
        subtitle: String(record.subtitle ?? ''),
        image: String(record.image ?? ''),
        buttonLabel: String(record.button_label ?? ''),
        buttonHref: String(record.button_href ?? '/product'),
        slides,
        tone: String(record.tone ?? ''),
        position: Number(record.position ?? 0),
        enabled: record.enabled,
      };
    });
  } catch {
    return [];
  }
}
