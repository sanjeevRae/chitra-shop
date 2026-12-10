'use client';

import { useEffect, useState } from 'react';

// Registers the service worker (production only) and shows a gentle
// update prompt when a new version is waiting. The update is applied
// only when the customer taps "Update" — the app never force-reloads
// while someone is shopping or checking out.
export default function PwaRegister() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;

    let cancelled = false;

    const trackInstalling = (worker: ServiceWorker | null, registration: ServiceWorkerRegistration) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        // A new worker finished installing while an older one controls
        // the page: an update is ready to offer.
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          if (!cancelled) setWaitingWorker(registration.waiting ?? worker);
        }
      });
    };

    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((registration) => {
        if (registration.waiting && navigator.serviceWorker.controller) {
          setWaitingWorker(registration.waiting);
        }
        registration.addEventListener('updatefound', () => {
          trackInstalling(registration.installing, registration);
        });
      })
      .catch(() => {
        // Registration failure (unsupported browser, blocked worker)
        // must never break the shop.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!waitingWorker) return;
    let reloading = false;
    const onControllerChange = () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, [waitingWorker]);

  if (!waitingWorker || dismissed) return null;

  return (
    <div
      role="status"
      className="safe-bottom fixed inset-x-4 bottom-4 z-[70] mx-auto max-w-md rounded-xl bg-gray-900 px-4 py-3 text-white shadow-lg sm:inset-x-auto sm:right-6 sm:mx-0"
    >
      <p className="text-sm font-medium">A new version of Chitra Shop is available.</p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          className="cursor-pointer rounded-lg bg-violet-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-violet-600"
          onClick={() => waitingWorker.postMessage({ type: 'SKIP_WAITING' })}
        >
          Update now
        </button>
        <button
          type="button"
          className="cursor-pointer rounded-lg bg-white/10 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/20"
          onClick={() => setDismissed(true)}
        >
          Later
        </button>
      </div>
    </div>
  );
}
