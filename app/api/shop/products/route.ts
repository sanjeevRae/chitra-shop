// GET /api/shop/products?limit=42&cursor=<product_id>&category=<slug>&search=<term>
// Thin wrapper over lib/shop-products.ts (shared with the server-rendered
// homepage and /product listing seeds). See that file for the query logic.
import { NextResponse } from 'next/server';
import { fetchShopProducts } from '@/lib/shop-products';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const { status, body } = await fetchShopProducts(searchParams);
  return NextResponse.json(body, { status });
}
