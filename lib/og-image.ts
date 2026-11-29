// Open Graph image handling for link previews (WhatsApp / Facebook / etc.).
//
// Product images are stored as raw Cloudinary .webp files. WhatsApp and
// Facebook scrapers handle WebP previews unreliably and, with no declared
// dimensions, often drop the preview entirely. For sharing we therefore
// derive a 1200x630 JPEG from the same Cloudinary asset (c_pad keeps the
// whole product in frame on a white background — no cropping). The image
// shown on the product page itself is never touched.

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

const OG_TRANSFORM = 'f_jpg,q_auto:good,w_1200,h_630,c_pad,g_center,b_white';

export type OgImage = {
  url: string;
  width?: number;
  height?: number;
  type?: string;
};

/**
 * Return the share-ready version of an image URL.
 * - Cloudinary URLs (any account): insert the OG transform right after
 *   `/image/upload/`, preserving cloud name, version and public id.
 * - Other absolute URLs: returned unchanged (dimensions unknown).
 * - Empty / relative / malformed: returns the fallback.
 */
export function toOgImage(rawUrl: string, fallback: string): OgImage {
  const value = String(rawUrl ?? '').trim();
  if (!value) return { url: fallback, width: OG_WIDTH, height: OG_HEIGHT, type: 'image/jpeg' };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { url: fallback, width: OG_WIDTH, height: OG_HEIGHT, type: 'image/jpeg' };
  }

  if (parsed.hostname === 'res.cloudinary.com') {
    const marker = '/image/upload/';
    const idx = parsed.pathname.indexOf(marker);
    if (idx >= 0) {
      const rest = parsed.pathname.slice(idx + marker.length);
      // If the asset already carries transforms (a segment with commas /
      // underscores before the version or file), leave it alone rather
      // than stacking a second transform on top.
      const firstSegment = rest.split('/')[0] ?? '';
      const looksLikeTransform = firstSegment.includes(',');
      if (!looksLikeTransform && rest) {
        // Also swap a .webp extension for .jpg so the URL itself, not just
        // the Content-Type, tells scrapers this is a JPEG.
        const jpgRest = rest.replace(/\.webp$/i, '.jpg');
        parsed.pathname = `${parsed.pathname.slice(0, idx + marker.length)}${OG_TRANSFORM}/${jpgRest}`;
        return { url: parsed.toString(), width: OG_WIDTH, height: OG_HEIGHT, type: 'image/jpeg' };
      }
    }
    return { url: value };
  }

  if (/^https?:\/\//i.test(value)) return { url: value };
  return { url: fallback, width: OG_WIDTH, height: OG_HEIGHT, type: 'image/jpeg' };
}
