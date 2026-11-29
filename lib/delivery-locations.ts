// Delivery districts + rates, owned by the Supabase table public."DL"
// (id, location, rate). The browser never queries that table directly —
// it is served by GET /api/storefront?action=delivery-locations, which
// reads it server-side. The checkout server re-reads the rate from DL at
// order time, so values here are display-only.

export type DeliveryLocation = {
  id: number;
  location: string;
  rate: number;
};

export async function fetchDeliveryLocations(): Promise<DeliveryLocation[]> {
  const response = await fetch('/api/storefront?action=delivery-locations', {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('delivery-locations fetch failed');
  const data = (await response.json().catch(() => ({}))) as { items?: unknown };
  const items = Array.isArray(data.items) ? data.items : [];
  return items
    .map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      return {
        id: Number(record.id),
        location: String(record.location ?? '').trim(),
        rate: Number(record.rate),
      };
    })
    .filter(
      (item) =>
        Number.isInteger(item.id) && item.id > 0 && item.location !== '' && Number.isFinite(item.rate) && item.rate >= 0,
    );
}

// "KATHMANDU" -> "Kathmandu", "BHAKTAPUR" -> "Bhaktapur" for display only;
// the canonical DB value is what gets stored on orders.
export function districtDisplayName(location: string): string {
  return location
    .toLowerCase()
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');
}

// Dropdown options show the district name only — the rate appears in the
// delivery card and order summary once a district is selected.
export function districtOptionLabel(location: DeliveryLocation): string {
  return districtDisplayName(location.location);
}
