import type { NextConfig } from "next";
import { buildSecurityHeaders } from "@/lib/security-headers";

const nextConfig: NextConfig = {
  /* config options here */
};

export default Object.assign(nextConfig, {
  async headers() {
    return [
      ...buildSecurityHeaders(true), // report-only initially
      {
        // The service worker script itself must never be cached by the
        // browser/CDN, so updates are picked up promptly. Scope is the
        // whole origin (the file already lives at the root).
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        source: '/manifest.webmanifest',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
        ],
      },
    ];
  },
});
