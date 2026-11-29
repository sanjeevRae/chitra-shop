// WhatsApp click-to-chat for product enquiries.
//
// The shop's WhatsApp number is a public business number (printed in the
// site footer), not a secret — it is safe to use on the client. No other
// configuration lives here, and the URL is built with encodeURIComponent
// from the product's own fields on every render, so every product links
// to its own page.

export const WHATSAPP_NUMBER = '9779712039906';

export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np'
).replace(/\/$/, '');

export function productUrl(id: string | number): string {
  return `${SITE_URL}/product/${encodeURIComponent(String(id))}`;
}

function formatPrice(price: number | string | null | undefined): string {
  const numeric = Number(price ?? 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  return `Rs.${numeric.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export type WhatsAppBuyInput = {
  id: string | number;
  name: string;
  price?: number | string | null;
  /** Selected size label, when the product has sizes and one is chosen. */
  size?: string;
  /** Selected colour name, when readable (hex swatch values are skipped). */
  color?: string;
};

export function buildWhatsAppBuyUrl({ id, name, price, size, color }: WhatsAppBuyInput): string {
  const cleanName = String(name ?? '').replace(/\s+/g, ' ').trim() || 'this product';
  const lines = ["Hi Chitra Tech! I'd like to order:", '', `Product: ${cleanName}`];
  const priceText = formatPrice(price);
  if (priceText) lines.push(`Price shown: ${priceText}`);
  const cleanColor = String(color ?? '').trim();
  if (cleanColor && !cleanColor.startsWith('#')) lines.push(`Colour: ${cleanColor}`);
  const cleanSize = String(size ?? '').trim();
  if (cleanSize) lines.push(`Size: ${cleanSize}`);
  lines.push('', productUrl(id), '', 'Please confirm availability.');
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(lines.join('\n'))}`;
}
