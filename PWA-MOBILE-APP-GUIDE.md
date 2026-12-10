# Chitra Shop — PWA & Mobile App Guide

How the Chitra Shop website works as an installable app today, and how to
package it for Google Play (Android) and the App Store (iOS) later.
Written 2026-12-10 for the existing production site
(https://shop.chitratech.com.np). Nothing in the PWA work changed the
backend, database, authentication or checkout.

---

## 1. What the site is (audit summary)

- **Framework:** Next.js 16 (App Router) + React 19 + TypeScript,
  Tailwind CSS 4. The app is **server-rendered** — it is NOT a static
  site and must never be switched to `output: 'export'`.
- **Backend:** the same Next.js app serves same-origin API routes under
  `/api/*` (storefront, customer, admin), backed by Supabase
  (PostgreSQL). All API calls in the frontend are relative URLs, so the
  web app and any future wrapper always talk to the live backend.
- **Auth:** customer sessions via HttpOnly cookies + Bearer session
  tokens; admin via an opaque session cookie. No tokens in localStorage.
- **Commerce:** products/categories/search in Supabase, cart in
  localStorage merged with a server copy, checkout creates orders via
  the API; payment is Cash on Delivery, eSewa, Khalti and FonePay.
- **Hosting:** the site auto-deploys from the GitHub `main` branch.
  Pushing to `main` is the deploy — for the website, the PWA and any
  TWA/wrapper app at the same time (see section 7).

## 2. What was added for the PWA

| Piece | Location |
|---|---|
| Web App Manifest | `public/manifest.webmanifest` |
| Icons (192, 512, maskable 512, Apple 180) | `public/icons/` |
| Service worker | `public/sw.js` |
| Registration + update prompt | `components/PwaRegister.tsx` |
| Cache-clear helper (logout) | `lib/pwa.ts`, called from `lib/customer-context.tsx` |
| Offline fallback page | `app/offline/page.tsx` (route `/offline`) |
| Manifest/Apple/viewport metadata | `app/layout.tsx` |
| SW + manifest cache headers | `next.config.ts` |
| Safe-area utilities | `app/globals.css` (`.safe-bottom`, `.safe-x`) |

**Manifest:** name/short_name "Chitra Shop", `id`/`start_url`/`scope`
`/`, `display: standalone`, `orientation: portrait`,
`theme_color #8b5cf6` (the site's violet brand accent),
`background_color #ffffff`, icons including a maskable 512, plus
shortcuts to Products and Orders.

**Icons** are generated from the real brand asset
(`public/images/logo/favicon.png`, the black/gold ribbon mark) — not
placeholder art. The maskable icon keeps the mark inside the safe area.

**Service worker caching rules (ecommerce-safe):**

- Only GET requests are handled. POST/PUT/PATCH/DELETE never touch the
  cache.
- **Never cached:** `/api/*`, `/admin`, `/cart`, `/checkout`, `/orders`,
  `/profile`, `/thank-you`, `/feeds/`, and any request with an
  `Authorization` header. Sessions, carts, orders, checkout and payment
  traffic always come from the network.
- **Pages:** network-first. Fresh prices and stock whenever online; a
  cached page is only a fallback when the network fails, and the
  branded `/offline` page is the last resort. Checkout itself is never
  cached and re-validates everything server-side, so a stale page can
  never complete a purchase at an old price.
- **Static build assets** (`/_next/static/`): cache-first
  (content-hashed, immutable).
- **Site images/icons and Cloudinary product images:**
  stale-while-revalidate, image cache capped at 150 entries.
- **Updates:** a new worker *waits*. The site shows a small
  "A new version is available — Update now / Later" prompt; the reload
  happens only when the customer taps Update. Nothing force-reloads
  during shopping or checkout.
- **Logout** clears all service-worker caches (`lib/pwa.ts`), even
  though no personalized data is ever cached.

**iOS support:** `apple-mobile-web-app-capable` (plus the modern
`mobile-web-app-capable`), `apple-mobile-web-app-title`,
`apple-mobile-web-app-status-bar-style` and the 180px
`apple-touch-icon` are all emitted from `app/layout.tsx`.
`viewport-fit: cover` is set and fixed bottom UI uses
`env(safe-area-inset-bottom)` padding.

## 3. Install the PWA (no app store)

- **Android (Chrome):** open the site → menu → "Install app" /
  "Add to Home screen". Installs with the Chitra Shop icon, standalone
  window, splash screen from the manifest colors.
- **iPhone (Safari):** Share → "Add to Home Screen" → (iOS 17+)
  "Open as Web App". Same standalone experience.

This is a real installed app experience, but it is **not** an App Store
/ Play Store listing. Those need the packaging steps below.

## 4. Android app (APK/AAB) via PWABuilder or Bubblewrap — TWA

A Trusted Web Activity wraps the live PWA in an Android app. The app
shows the website full-screen with no browser UI, and **all content
updates are automatic** (the app loads the live site).

### Option A — PWABuilder (easiest)

1. Go to https://www.pwabuilder.com, enter `https://shop.chitratech.com.np`.
2. Confirm the report card passes (manifest, icons, service worker).
3. Choose **Android → Generate Package**. Set:
   - Package ID: e.g. `np.com.chitratech.shop` (pick once — it can
     never change after publishing).
   - App name: Chitra Shop. Signing: let PWABuilder create the key, and
     **download and back up the signing key + passwords safely** —
     losing it means you can never update the app on Play.
4. Download the generated project / AAB.

### Option B — Bubblewrap (local, more control)

```bash
npm install -g @bubblewrap/cli
bubblewrap init --manifest https://shop.chitratech.com.np/manifest.webmanifest
bubblewrap build   # produces the signed AAB/APK
```

### Digital Asset Links — REQUIRED for full-screen TWA

Without this file the app opens with a browser address bar. Create it
**after** you have the real package ID and the SHA-256 fingerprint of
the final signing certificate (Play Console → App integrity shows the
fingerprint for Play-signed apps; PWABuilder shows it in its output):

File: `public/.well-known/assetlinks.json` in this repo (served at
`https://shop.chitratech.com.np/.well-known/assetlinks.json`):

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "np.com.chitratech.shop",
      "sha256_cert_fingerprints": ["PASTE_THE_REAL_SHA256_FINGERPRINT_HERE"]
    }
  }
]
```

Do not commit a file with a placeholder fingerprint — an incorrect
file is worse than none. Add the real one, push, and verify the URL
returns it before submitting the app.

### Publish

Upload the AAB to Google Play Console (one-time $25 developer
account), complete the listing, and submit for review.

## 5. iOS app via Capacitor — the honest assessment

**Why not a static bundle:** this frontend depends on server rendering,
API routes, cookies and dynamic product routes. A Next.js static export
would break the shop, so the iOS app must be a **native shell that
loads the live web app**, the same model as the Android TWA.

Two workable routes:

1. **PWABuilder's iOS package** — generates an Xcode project that wraps
   the PWA. Fastest path; open it in Xcode on a Mac, set your bundle ID
   and signing team, archive and submit.
2. **Capacitor shell** — `npx @capacitor/cli init` in a *separate*
   shell project (not this repo) whose WebView opens
   `https://shop.chitratech.com.np`. Note honestly: Capacitor's
   `server.url` pointing at the live site is effectively what such a
   wrapper does; it is **not** the dev live-reload setup, but Apple's
   reviewers may still treat a pure website wrapper strictly (below).

**App Store reality check (Apple guideline 4.2):** Apple can reject
apps that are "simply a website in a wrapper". An ecommerce app with
accounts, orders, push notifications and native sharing stands a much
better chance than a bare wrapper. Recommended order: ship the Android
TWA first, add the Capacitor plugins in section 6, then submit iOS
with those native features present.

**Requirements for iOS:** a Mac with Xcode, an Apple Developer account
($99/year), bundle ID (e.g. `np.com.chitratech.shop`), and the icon
set — reuse `public/icons/icon-512.png` (App Store icon: 1024×1024,
generate from the same brand source, no transparency, no rounded
corners — Apple applies the mask).

**Payments in the iOS app:** Chitra Shop sells physical goods, so
eSewa/Khalti/FonePay/COD are allowed (Apple's In-App Purchase rules
apply to digital goods, not physical goods). Payment redirects open in
the system browser/Safari sheet where the gateways require it — test
each gateway's return flow inside the WebView before submitting.

## 6. Future native features (Capacitor plugins, when the shell exists)

Prepared for, not faked today:

- Push notifications — `@capacitor/push-notifications` (needs FCM for
  Android and an APNs key for iOS, plus a server endpoint to send).
- Camera / photo picking — `@capacitor/camera` (note: the site's
  `Permissions-Policy` header currently disables camera for the web;
  revisit it when this lands).
- Sharing products — `@capacitor/share` (the site already has full
  Open Graph tags, so shared links preview correctly today).
- Deep links / app links — Android App Links reuse the same
  `assetlinks.json`; iOS needs an `apple-app-site-association` file —
  create it only with the real Team ID + bundle ID, like assetlinks.
- Status bar / splash — `@capacitor/status-bar`, `@capacitor/splash-screen`,
  configured to the manifest colors (violet `#8b5cf6` on white).
- Android back button — handled by Capacitor's `App` plugin in the
  shell; the web app itself needs no changes.
- App version checks — compare the shell's version against an API
  value and prompt a store update when a native change ships.

## 7. Updates: what changes where

**One codebase.** Products, prices, images, categories, CMS content,
offers and inventory live in the backend and appear in the website,
the PWA and both wrapped apps instantly through the live APIs. No app
update, ever, for content.

| Change | Website/PWA | Android TWA | iOS Capacitor shell |
|---|---|---|---|
| Products, prices, content | Live on deploy | Automatic (loads live site) | Automatic (loads live site) |
| Web frontend code (this repo) | Live on deploy | Automatic | Automatic |
| Manifest name/icons/colors | Live; installed PWAs pick it up on next manifest refresh | Rebuild recommended if icon/name changes | New build if native icon/splash changes |
| Native shell, plugins, permissions | — | New AAB + Play release | New build + App Store review |
| Signing keys / package IDs | — | Never change after publish | Never change after publish |

**Over-the-air web bundles (e.g. Capawesome Live Updates):** these
apply to Capacitor apps that *bundle* their web assets. This app's
frontend is server-rendered and loaded live, so there is no bundled
web asset to hot-swap — OTA bundle tools do not apply, and nothing is
lost: the live-loading model already gives instant updates for every
web change. Do not add remote code-download mechanisms; both stores
prohibit downloading executable code that changes app behaviour
outside their review rules, and this architecture doesn't need it.

## 8. Testing checklist (what was actually verified)

- Manifest parses as valid JSON; served as
  `application/manifest+json`; all four icons return 200 at the exact
  sizes declared (192/512/maskable-512/180), generated from the real
  brand mark; maskable icon visually checked (mark inside safe area).
- `sw.js` passes a syntax check, is served with
  `Cache-Control: must-revalidate` and `Service-Worker-Allowed: /`.
- `/offline` returns 200 and is precached by the worker.
- Homepage HTML contains the manifest link, theme-color,
  apple-mobile-web-app-capable/title/status-bar tags and the
  apple-touch-icon link.
- Production build passes; home, a product page, the products API and
  the cart page all return 200 unchanged.
- PWABuilder report on the live URL — run after each deploy that
  touches the manifest, icons or service worker
  (https://www.pwabuilder.com).

Not testable from the server (needs a physical phone): the Android
install prompt, iOS Add to Home Screen, and in-WebView payment
redirects. Verify these on a real device before any store submission.

## 9. Deploying PWA changes

Same as any other change to this repo: commit to `main` and push —
the site auto-deploys. After a deploy that changes `sw.js`, existing
visitors keep the old version until they tap **Update now** on the
update prompt (by design, so nobody is interrupted mid-checkout).
Bump the `VERSION` constant in `public/sw.js` whenever the caching
rules or precache list change, so old caches are cleaned up on
activation.
