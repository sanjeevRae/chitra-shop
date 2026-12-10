import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'You are offline',
  robots: { index: false, follow: false },
};

// Branded offline fallback. The service worker precaches this page and
// serves it when a navigation fails and no cached copy exists. It must
// stay free of any personalized or dynamic data.
export default function OfflinePage() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col items-center px-4 py-16 text-center sm:py-24">
      <Image
        src="/icons/icon-192.png"
        alt="Chitra Shop"
        width={96}
        height={96}
        className="rounded-2xl"
        priority
      />
      <h1 className="mt-6 text-2xl font-bold text-gray-900">You are offline</h1>
      <p className="mt-3 text-base text-gray-600">
        Chitra Shop needs an internet connection to show live prices, stock and your
        account. Please check your connection and try again.
      </p>
      <p className="mt-2 text-base text-gray-600">
        Pages you opened before may still be available from your recent browsing.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <a
          href="/"
          className="inline-flex items-center justify-center rounded-lg bg-violet-500 px-5 py-3 text-base font-medium text-white transition hover:bg-violet-600"
        >
          Try again
        </a>
        <Link
          href="/product"
          className="inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-5 py-3 text-base font-medium text-gray-800 transition hover:bg-gray-50"
        >
          Browse products
        </Link>
      </div>
      <p className="mt-10 text-sm text-gray-500">
        Need help? Call us on +977 971 203 9906.
      </p>
    </main>
  );
}
