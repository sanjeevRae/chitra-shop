// Recently viewed products, stored only in the visitor's browser.
export type RecentItem = { id: string; name: string; price: number; originalPrice?: number; image: string };

const KEY = 'chitra-recently-viewed';
const MAX = 12;

export function recordRecentlyViewed(item: RecentItem): void {
  try {
    const list = readRecentlyViewed().filter(p => p.id !== item.id);
    list.unshift(item);
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* storage unavailable */
  }
}

export function readRecentlyViewed(): RecentItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string')
      : [];
  } catch {
    return [];
  }
}
