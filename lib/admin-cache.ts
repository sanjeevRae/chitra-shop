// Tiny module-level stale-while-revalidate cache for admin tabs.
// Tab components unmount on switch; without this every return refetches
// from zero and shows a loading state. Entries render instantly, then
// revalidate in the background. Mutations invalidate their key.
// Logout does a full page replace to /admin/login, wiping this memory.
const store = new Map<string, { data: unknown; ts: number }>();

export function adminCacheGet<T>(key: string): { data: T; fresh: boolean } | null {
  const entry = store.get(key);
  if (!entry) return null;
  return { data: entry.data as T, fresh: Date.now() - entry.ts < 60_000 };
}

export function adminCacheSet(key: string, data: unknown) {
  store.set(key, { data, ts: Date.now() });
}

export function adminCacheInvalidate(key: string) {
  store.delete(key);
}
