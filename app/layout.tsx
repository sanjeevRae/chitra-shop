import type { Metadata, Viewport } from 'next';
import { DM_Sans } from 'next/font/google';
import './globals.css';
import { StoreProvider } from '../lib/store';
import { CustomerAuthProvider } from '../lib/customer-context';
import SiteChrome from '../components/SiteChrome';
import JsonLd from '../components/JsonLd';
import PwaRegister from '../components/PwaRegister';
import { buildStoreJsonLd, buildWebSiteJsonLd } from '../lib/seo';

const dmSans = DM_Sans({ subsets: ['latin'], variable: '--font-dm-sans' });

// Social sharing (Open Graph / Twitter). WhatsApp, Facebook, Messenger etc.
// read these tags to build the link preview card.
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://shop.chitratech.com.np').replace(/\/$/, '');
const SITE_NAME = 'Chitra Tech';
const OG_IMAGE = `${SITE_URL}/images/og-default.jpg`;
const SITE_DESCRIPTION =
  'Shop smart devices, audio, accessories and more at Chitra Tech. Fast delivery across Nepal with Cash on Delivery and secure online payment.';

// PWA / mobile-app metadata. themeColor lives in the viewport export in
// modern Next.js. viewportFit 'cover' lets the layout use the full screen
// on notched phones; fixed UI pads itself with env(safe-area-inset-*).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#8b5cf6',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  // Web App Manifest (public/manifest.webmanifest) — makes the shop
  // installable on Android/Chrome and packageable via PWABuilder/TWA.
  manifest: '/manifest.webmanifest',
  // iOS home-screen app behaviour (Safari → Share → Add to Home Screen).
  appleWebApp: {
    capable: true,
    title: 'Chitra Shop',
    statusBarStyle: 'default',
  },
  other: {
    // Next emits the modern 'mobile-web-app-capable'; older iOS Safari
    // versions still look for the legacy Apple-prefixed tag, so send both.
    'apple-mobile-web-app-capable': 'yes',
    // Search Console / Bing Webmaster verification codes, set as env vars
    // GOOGLE_SITE_VERIFICATION and BING_SITE_VERIFICATION when Meena
    // provides them. Bing index also feeds ChatGPT Search.
    ...(process.env.GOOGLE_SITE_VERIFICATION
      ? { 'google-site-verification': process.env.GOOGLE_SITE_VERIFICATION }
      : {}),
    ...(process.env.BING_SITE_VERIFICATION
      ? { 'msvalidate.01': process.env.BING_SITE_VERIFICATION }
      : {}),
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  title: {
    default: 'Chitra Tech — Electronics & Accessories Store',
    template: '%s | Chitra Tech',
  },
  description: SITE_DESCRIPTION,
  keywords: [
    'online shopping Nepal',
    'electronics store Nepal',
    'gadgets Kathmandu',
    'buy power bank Nepal',
    'mobile accessories Nepal',
    'Cash on Delivery Nepal',
    'Chitra Tech',
  ],
  // Relative self-canonical: resolves against metadataBase per route, so
  // pages without their own canonical point at themselves — never at the
  // homepage. Indexable routes that need a different canonical set their own.
  alternates: { canonical: './' },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    title: 'Chitra Tech — Electronics & Accessories Store',
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    images: [{ url: OG_IMAGE, width: 1200, height: 630, type: 'image/jpeg', alt: 'Chitra Tech' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Chitra Tech — Electronics & Accessories Store',
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE],
  },
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={dmSans.variable}>
      <body>
        <JsonLd data={buildStoreJsonLd()} />
        <JsonLd data={buildWebSiteJsonLd()} />
        <PwaRegister />
        <StoreProvider>
          <CustomerAuthProvider>
            <div className="antialiased">
              <SiteChrome>{children}</SiteChrome>
            </div>
          </CustomerAuthProvider>
        </StoreProvider>
      </body>
    </html>
  );
}
