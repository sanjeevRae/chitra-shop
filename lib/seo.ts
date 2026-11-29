// SEO / AEO structured data (schema.org JSON-LD) for the whole shop.
//
// Everything here is built from real store data only: prices and stock come
// from the product rows, the return window from the published Refund Policy
// (7 days from receipt for damaged / defective / incorrect items), the
// delivery ceiling from the DL district table (max Rs.185) and the transit
// range from the published Shipping Policy (1-7 business days after dispatch,
// processing 1-3). Nothing is invented: no GTINs (the catalogue has none),
// no ratings unless a product genuinely has reviews.

export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np'
).replace(/\/$/, '');

export const STORE_NAME = 'Chitra Tech';
export const STORE_PHONE = '+977 971 203 9906';
export const STORE_PHONE_SCHEMA = '+977-971-203-9906';

export const STORE_SOCIALS = [
  'https://www.facebook.com/people/Chitra-Tech/61589090079956/',
  'https://www.instagram.com/chitra.tech',
  'https://www.tiktok.com/@chitratech',
];

// The shop's real return terms (Refund Policy, section 2 + 7): contact within
// 7 days of receiving the order; Chitra covers return shipping for damaged /
// defective / incorrect items, other approved returns may be at the
// customer's cost — hence ReturnShippingFees (fees may apply).
export const RETURN_POLICY_SCHEMA = {
  '@type': 'MerchantReturnPolicy',
  applicableCountry: 'NP',
  returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
  merchantReturnDays: 7,
  returnMethod: 'https://schema.org/ReturnByMail',
  returnFees: 'https://schema.org/ReturnShippingFees',
  merchantReturnLink: `${SITE_URL}/refund-policy`,
} as const;

// Store-level shipping: the fee is district-based (DL table, Rs.100-185), so
// no single per-product rate is published — only the verified ceiling and
// the Shipping Policy's transit range. Google supports MonetaryAmount
// maxValue for exactly this "up to" representation.
export const SHIPPING_SERVICE_SCHEMA = {
  '@type': 'ShippingService',
  name: 'Standard delivery — Nepal',
  description:
    'District-based delivery fee from Rs.100 to Rs.185, calculated at checkout. Orders are processed within 1-3 business days; delivery takes 1-3 business days inside Kathmandu Valley, 2-5 to other major cities and 3-7 to remote areas after dispatch.',
  fulfilmentType: 'https://schema.org/DeliveryModeOwnFleet',
  shippingConditions: {
    '@type': 'ShippingConditions',
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'NP' },
    shippingRate: { '@type': 'MonetaryAmount', maxValue: 185, currency: 'NPR' },
    transitTime: {
      '@type': 'ServicePeriod',
      duration: {
        '@type': 'QuantitativeValue',
        minValue: 1,
        maxValue: 7,
        unitCode: 'DAY',
      },
    },
  },
} as const;

export function buildStoreJsonLd(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': ['OnlineStore', 'ElectronicsStore'],
    '@id': `${SITE_URL}/#store`,
    name: STORE_NAME,
    url: SITE_URL,
    logo: `${SITE_URL}/images/logo/logo.png`,
    image: `${SITE_URL}/images/og-default.jpg`,
    description:
      'Electronics and gadgets store in Kapan, Kathmandu — smart devices, audio, power banks, accessories and more, delivered across Nepal with Cash on Delivery.',
    telephone: STORE_PHONE_SCHEMA,
    priceRange: 'Rs.100 - Rs.500,000',
    currenciesAccepted: 'NPR',
    paymentAccepted: 'Cash on Delivery, eSewa, Khalti, Bank Transfer',
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Kapan',
      addressLocality: 'Kathmandu',
      addressCountry: 'NP',
    },
    contactPoint: {
      '@type': 'ContactPoint',
      telephone: STORE_PHONE_SCHEMA,
      contactType: 'customer service',
      areaServed: 'NP',
      availableLanguage: ['en', 'ne'],
    },
    sameAs: STORE_SOCIALS,
    hasShippingService: SHIPPING_SERVICE_SCHEMA,
    hasMerchantReturnPolicy: RETURN_POLICY_SCHEMA,
  };
}

export function buildWebSiteJsonLd(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE_URL}/#website`,
    name: STORE_NAME,
    url: SITE_URL,
    publisher: { '@id': `${SITE_URL}/#store` },
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${SITE_URL}/product?search={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

export type SchemaProductInput = {
  id: string;
  name: string;
  description: string;
  images: string[];
  price: number;
  stock: number;
  brand?: string;
  sku?: string;
  category?: string;
  rating: number;
  reviewCount: number;
  reviews?: { text: string; name: string; rating?: number }[];
};

// 'NO BRAND' is the catalogue's placeholder for unbranded products — it is
// not a brand and must never be emitted as one.
export function realBrand(brand: unknown): string {
  const value = String(brand ?? '').trim();
  return value && value.toUpperCase() !== 'NO BRAND' ? value : '';
}

export function buildProductJsonLd(product: SchemaProductInput): Record<string, unknown> | null {
  const price = Number(product.price);
  // A product without a valid price gets no Offer (Google rejects price 0
  // merchant listings); the page itself stays live and indexable.
  if (!product.name || !Number.isFinite(price) || price <= 0) return null;

  const url = `${SITE_URL}/product/${encodeURIComponent(product.id)}`;
  const brand = realBrand(product.brand);
  const sku = String(product.sku ?? '').trim();

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${url}#product`,
    name: product.name,
    url,
    description: product.description,
    ...(product.images.length > 0 ? { image: product.images } : {}),
    ...(brand ? { brand: { '@type': 'Brand', name: brand } } : {}),
    // Store SKU only — it is NOT an MPN/GTIN and is never emitted as one.
    ...(sku ? { sku } : {}),
    ...(product.category ? { category: product.category } : {}),
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'NPR',
      price: Math.round(price * 100) / 100,
      availability:
        Number(product.stock) > 0
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      // Cash on Delivery is the shop's primary payment method (plus eSewa /
      // Khalti / bank transfer) — declared so AI shopping answers can say so.
      acceptedPaymentMethod: 'http://purl.org/goodrelations/v1#Cash',
      hasMerchantReturnPolicy: RETURN_POLICY_SCHEMA,
      seller: { '@id': `${SITE_URL}/#store` },
    },
  };

  // Ratings only when the product genuinely has reviews, using the same
  // totals the page displays; up to five real review texts are included.
  const reviewCount = Math.floor(Number(product.reviewCount) || 0);
  const rating = Number(product.rating) || 0;
  if (reviewCount > 0 && rating > 0) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: rating,
      reviewCount,
    };
    const reviews = (product.reviews ?? [])
      .filter(item => item.text?.trim())
      .slice(0, 5)
      .map(item => ({
        '@type': 'Review',
        author: { '@type': 'Person', name: item.name?.trim() || 'Verified buyer' },
        reviewBody: item.text.trim(),
        ...(item.rating
          ? {
              reviewRating: {
                '@type': 'Rating',
                ratingValue: item.rating,
                bestRating: 5,
              },
            }
          : {}),
      }));
    if (reviews.length > 0) schema.review = reviews;
  }

  return schema;
}

export function buildBreadcrumbJsonLd(
  items: { name: string; url: string }[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

// Visible FAQ content shared by the homepage and product pages. Plain HTML
// (no FAQPage JSON-LD — Google retired that rich result); the answers are
// grounded in the published Shipping / Refund policies and the DL fee table.
export const SHOP_FAQS: { question: string; answer: string }[] = [
  {
    question: 'Do you deliver all over Nepal?',
    answer:
      'Yes. Chitra Tech delivers to all 77 districts of Nepal. Orders are processed within 1-3 business days; delivery takes about 1-3 business days inside Kathmandu Valley, 2-5 business days to other major cities and 3-7 business days to remote areas after dispatch.',
  },
  {
    question: 'How much is the delivery fee?',
    answer:
      'The delivery fee depends on your district and ranges from Rs.100 to Rs.185. The exact fee for your district is shown at checkout before you confirm your order — there are no hidden charges.',
  },
  {
    question: 'Can I pay Cash on Delivery?',
    answer:
      'Yes, Cash on Delivery is available — pay in cash when your order arrives. We also accept eSewa, Khalti and bank transfer if you prefer to pay in advance.',
  },
  {
    question: 'How do I place an order?',
    answer:
      'Add products to your cart, choose your delivery district and full address at checkout, and confirm. You can also order through WhatsApp at +977 971 203 9906 — send us the product link and we will confirm availability and price.',
  },
  {
    question: 'What is your return policy?',
    answer:
      'If you receive a damaged, defective or incorrect product, contact us within 7 days of receiving your order and we will arrange a return, replacement or refund — we cover return shipping for such items. Full details are on our Refund Policy page.',
  },
  {
    question: 'Are your products genuine and covered by warranty?',
    answer:
      'We sell genuine products sourced from authorised channels. Warranty coverage follows the brand or manufacturer terms stated for each product; contact us with your order number for any warranty claim and we will guide you through it.',
  },
];
