// Client-side PWA helpers.
//
// The service worker never caches personalized data (see public/sw.js),
// so logout does not strictly need this. It exists as belt-and-braces:
// on logout we still drop every service-worker cache, so nothing from
// the previous session's browsing lingers on a shared device.

export async function clearPwaCaches(): Promise<void> {
  try {
    if (typeof window === 'undefined') return;
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    }
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration('/');
      registration?.active?.postMessage({ type: 'CLEAR_CACHES' });
    }
  } catch {
    // Cache cleanup must never block logout.
  }
}
