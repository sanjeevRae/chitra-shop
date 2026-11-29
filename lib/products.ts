// ⚠️ PLACEHOLDER / MOCK DATA ONLY — NOT FOR PRODUCTION USE ⚠️
//
// This file contains a hardcoded static product catalog with fake prices.
// It is kept ONLY as placeholder data for UI development.
//
// REAL product data, prices, and stock come from the public.product table in
// Supabase via /api/shop/products and are resolved server-side in checkout.
// NEVER use getProduct() or getProductWithPlaceholder() for pricing, ordering,
// or inventory decisions — those values are not authoritative.
//
// To remove: delete this file and update lib/store.tsx to fetch product data
// from /api/shop/products instead of calling getProduct().

export type ProductId = string | number;

export interface Product {
  id: ProductId;
  name: string;
  price: number;
  priceStr: string;
  image: string;
  images?: string[];
  badge?: string;
  badgeColor?: string;
  description: string;
  rating: number;
  reviewCount: number;
  originalPrice?: number;
  originalPriceStr?: string;
  colors?: string[];
  sizes?: string[];
  stock?: number;
  specifications?: { label: string; value: string }[];
  /** Store SKU (never an MPN/GTIN), raw brand and category from the DB row. */
  sku?: string;
  brand?: string;
  category?: string;
  /** The DB's dedicated SEO description column, when populated. */
  seoDescription?: string;
  information?: string;
  reviews?: { text: string; name: string; avatar?: string; rating?: number }[];
  /** Cloudinary account that holds this product's images. */
  cloudinary_account?: 'products_1' | 'products_2' | 'general';
}

export const products: Product[] = [
  {
    id: 1,
    name: "Meta Quest 2 VR Headset",
    price: 399,
    priceStr: "$399.00",
    image: "/images/products/image-1.png",
    badge: "New",
    badgeColor: "green",
    description: "Experience total immersion with 3D positional audio, hand tracking and haptic feedback, working together to make virtual worlds feel real.",
    rating: 4.8,
    reviewCount: 124,
  },
  {
    id: 2,
    name: "DJI Mini 3 Pro Drone",
    price: 399,
    priceStr: "$399.00",
    image: "/images/products/image-2.png",
    badge: "New",
    badgeColor: "green",
    description: "The mini-sized, mega-capable DJI Mini 3 Pro is as powerful as it is portable. Weighing less than 249 g and with upgraded safety features.",
    rating: 4.9,
    reviewCount: 85,
  },
  {
    id: 3,
    name: "Razer DeathAdder Mouse",
    price: 399,
    priceStr: "$399.00",
    image: "/images/products/image-3.png",
    description: "The most celebrated and awarded gaming mouse in the world has earned its popularity through its exceptional ergonomic design.",
    rating: 4.7,
    reviewCount: 230,
  },
  {
    id: 4,
    name: "ASUS ROG Zephyrus 14",
    price: 349,
    priceStr: "$349.00",
    image: "/images/products/image-4.png",
    badge: "20% OFF",
    badgeColor: "violet",
    description: "Dynamic and ready to travel, the pioneering ROG Zephyrus G14 is the world’s most powerful 14-inch Windows 10 Pro gaming laptop.",
    rating: 4.6,
    reviewCount: 56,
    originalPrice: 499,
    originalPriceStr: "$499.00",
  },
  {
    id: 5,
    name: "iPhone 16",
    price: 799,
    priceStr: "$799.00",
    image: "/images/products/image-5.png",
    badge: "15% OFF",
    badgeColor: "violet",
    description: "iPhone 16. With the A16 Bionic chip. Superfast 5G. A ceramic shield front cover. And a brighter Super Retina XDR display.",
    rating: 4.9,
    reviewCount: 342,
    originalPrice: 999,
    originalPriceStr: "$999.00",
  },
  {
    id: 6,
    name: "Apple Watch Series 9",
    price: 399,
    priceStr: "$399.00",
    image: "/images/products/image-6.png",
    badge: "New",
    badgeColor: "green",
    description: "Your essential companion for a healthy life is now even more powerful. S9 SiP enables a super-bright display and a magical new way to interact.",
    rating: 4.8,
    reviewCount: 198,
  },
  {
    id: 7,
    name: "Logitech G213 Keyboard",
    price: 399,
    priceStr: "$399.00",
    image: "/images/products/image-7.png",
    description: "G213 Prodigy features Logitech G Mech-Dome keys that are specially tuned to deliver a superior tactile response and performance profile.",
    rating: 4.5,
    reviewCount: 112,
  },
  {
    id: 8,
    name: "JBL 305P MkII Studio",
    price: 169,
    priceStr: "$169.00",
    image: "/images/products/image-8.png",
    badge: "Best Choice",
    badgeColor: "blue",
    description: "The JBL 305P MkII Powered 5 Two-Way Studio Monitor is a bi-amplified reference monitor with next-generation drivers.",
    rating: 4.7,
    reviewCount: 67,
  },
  {
    id: 9,
    name: "Sony WH-1000XM5",
    price: 349,
    priceStr: "$349.00",
    image: "/images/products/image-1.png",
    badge: "New",
    badgeColor: "green",
    description: "The WH-1000XM5 headphones rewrite the rules for distraction-free listening. Two processors control 8 microphones for unprecedented noise cancellation.",
    rating: 4.8,
    reviewCount: 421,
  },
  {
    id: 10,
    name: "Samsung Galaxy Tab S9",
    price: 649,
    priceStr: "$649.00",
    image: "/images/products/image-2.png",
    badge: "New",
    badgeColor: "green",
    description: "The ultimate tablet experience with Dynamic AMOLED 2X display and S Pen included. Perfect for creativity and productivity.",
    rating: 4.7,
    reviewCount: 156,
  },
  {
    id: 11,
    name: "Canon EOS R6",
    price: 2499,
    priceStr: "$2,499.00",
    image: "/images/products/image-3.png",
    badge: "Best Choice",
    badgeColor: "blue",
    description: "Full-frame mirrorless camera with 20.1MP sensor, 4K 60p video, and advanced autofocus for professional photography.",
    rating: 4.9,
    reviewCount: 89,
  },
  {
    id: 12,
    name: "Bose QuietComfort 45",
    price: 329,
    priceStr: "$329.00",
    image: "/images/products/image-4.png",
    badge: "18% OFF",
    badgeColor: "violet",
    description: "World-class noise cancellation, premium sound quality, and comfortable all-day wear in a wireless headphone.",
    rating: 4.8,
    reviewCount: 267,
    originalPrice: 399,
    originalPriceStr: "$399.00",
  },
  {
    id: 13,
    name: "GoPro HERO 12",
    price: 399,
    priceStr: "$399.00",
    image: "/images/products/image-5.png",
    badge: "New",
    badgeColor: "green",
    description: "Revolutionary performance with 5.3K video, HyperSmooth stabilization, and waterproof design for any adventure.",
    rating: 4.7,
    reviewCount: 178,
  },
  {
    id: 14,
    name: "Xbox Series X",
    price: 499,
    priceStr: "$499.00",
    image: "/images/products/image-6.png",
    description: "The fastest, most powerful Xbox ever with 12 teraflops of processing power and 4K gaming at 120fps.",
    rating: 4.9,
    reviewCount: 523,
  },
  {
    id: 15,
    name: "Dell UltraSharp 27",
    price: 459,
    priceStr: "$459.00",
    image: "/images/products/image-7.png",
    badge: "Popular",
    badgeColor: "blue",
    description: "4K UHD monitor with stunning color accuracy and ComfortView Plus for all-day viewing comfort.",
    rating: 4.6,
    reviewCount: 145,
  },
  {
    id: 16,
    name: "Kindle Paperwhite",
    price: 139,
    priceStr: "$139.00",
    image: "/images/products/image-8.png",
    badge: "22% OFF",
    badgeColor: "violet",
    description: "The thinnest, lightest Kindle Paperwhite yet with a flush-front design and 300 ppi glare-free display.",
    rating: 4.8,
    reviewCount: 892,
    originalPrice: 179,
    originalPriceStr: "$179.00",
  },
  {
    id: 17,
    name: "Nest Learning Thermostat",
    price: 249,
    priceStr: "$249.00",
    image: "/images/products/image-1.png",
    description: "Smart thermostat that learns your schedule and programs itself to help save energy.",
    rating: 4.5,
    reviewCount: 234,
  },
  {
    id: 18,
    name: "Fitbit Sense 2",
    price: 299,
    priceStr: "$299.00",
    image: "/images/products/image-2.png",
    badge: "New",
    badgeColor: "green",
    description: "Advanced health smartwatch with stress management, heart health tools, and built-in GPS.",
    rating: 4.6,
    reviewCount: 187,
  },
  {
    id: 19,
    name: "Philips Hue Starter Kit",
    price: 199,
    priceStr: "$199.00",
    image: "/images/products/image-3.png",
    badge: "Best Value",
    badgeColor: "blue",
    description: "Smart lighting system with 16 million colors, voice control, and easy smartphone control.",
    rating: 4.7,
    reviewCount: 456,
  },
  {
    id: 20,
    name: "Nintendo Switch OLED",
    price: 349,
    priceStr: "$349.00",
    image: "/images/products/image-4.png",
    description: "Enhanced gaming experience with vibrant 7-inch OLED screen and improved audio.",
    rating: 4.9,
    reviewCount: 678,
  },
  {
    id: 21,
    name: "Anker PowerCore 20K",
    price: 49,
    priceStr: "$49.00",
    image: "/images/products/image-5.png",
    badge: "Best Seller",
    badgeColor: "blue",
    description: "Ultra-high capacity portable charger with fast charging technology for all your devices.",
    rating: 4.7,
    reviewCount: 1234,
  },
  {
    id: 22,
    name: "Sonos One Gen 2",
    price: 219,
    priceStr: "$219.00",
    image: "/images/products/image-6.png",
    description: "Smart speaker with incredible sound, voice control, and seamless integration with your music services.",
    rating: 4.8,
    reviewCount: 345,
  },
  {
    id: 23,
    name: "Wacom Intuos Pro",
    price: 379,
    priceStr: "$379.00",
    image: "/images/products/image-7.png",
    badge: "16% OFF",
    badgeColor: "violet",
    description: "Professional pen tablet with 8,192 levels of pressure sensitivity for digital artists.",
    rating: 4.8,
    reviewCount: 123,
    originalPrice: 449,
    originalPriceStr: "$449.00",
  },
  {
    id: 24,
    name: "Oculus Quest 3",
    price: 499,
    priceStr: "$499.00",
    image: "/images/products/image-8.png",
    badge: "New",
    badgeColor: "green",
    description: "Next-gen VR headset with mixed reality capabilities and enhanced graphics performance.",
    rating: 4.9,
    reviewCount: 234,
  },
  {
    id: 25,
    name: "Samsung Galaxy Buds Pro",
    price: 199,
    priceStr: "$199.00",
    image: "/images/products/image-1.png",
    description: "Intelligent active noise cancellation and premium sound quality in a compact design.",
    rating: 4.6,
    reviewCount: 456,
  },
  {
    id: 26,
    name: "Ring Video Doorbell",
    price: 99,
    priceStr: "$99.00",
    image: "/images/products/image-2.png",
    badge: "Popular",
    badgeColor: "blue",
    description: "1080p HD video doorbell with advanced motion detection and two-way talk.",
    rating: 4.5,
    reviewCount: 789,
  },
  {
    id: 27,
    name: "Corsair K95 RGB",
    price: 199,
    priceStr: "$199.00",
    image: "/images/products/image-3.png",
    badge: "20% OFF",
    badgeColor: "violet",
    description: "Mechanical gaming keyboard with Cherry MX switches and stunning RGB lighting.",
    rating: 4.8,
    reviewCount: 234,
    originalPrice: 249,
    originalPriceStr: "$249.00",
  },
  {
    id: 28,
    name: "LG C3 OLED 55",
    price: 1799,
    priceStr: "$1,799.00",
    image: "/images/products/image-4.png",
    badge: "Premium",
    badgeColor: "blue",
    description: "Stunning 4K OLED TV with perfect blacks, vibrant colors, and advanced gaming features.",
    rating: 4.9,
    reviewCount: 167,
  },
  {
    id: 29,
    name: "Elgato Stream Deck",
    price: 149,
    priceStr: "$149.00",
    image: "/images/products/image-5.png",
    description: "Studio controller with 15 customizable LCD keys for total control of your content creation.",
    rating: 4.7,
    reviewCount: 345,
  },
  {
    id: 30,
    name: "Apple AirPods Max",
    price: 549,
    priceStr: "$549.00",
    image: "/images/products/image-6.png",
    badge: "Premium",
    badgeColor: "blue",
    description: "Over-ear headphones with active noise cancellation, spatial audio, and premium materials.",
    rating: 4.8,
    reviewCount: 456,
  },
];

export function getProduct(id: ProductId): Product | undefined {
  const key = String(id);
  return products.find((p) => String(p.id) === key);
}

/** Product 1 layout doubles as the dynamic template for unknown/Supabase-only IDs. */
export function getProductWithPlaceholder(id: ProductId): Product {
  return getProduct(id) ?? { ...products[0], id: String(id) };
}
