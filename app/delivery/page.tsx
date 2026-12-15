import type { Metadata } from 'next';
import { getSupabaseAdmin } from '@/lib/supabase';
import { SITE_URL } from '@/lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = {
  title: 'Delivery Charges in Nepal — All 77 Districts',
  description:
    'Chitra Shop delivery charges for all 77 districts of Nepal, from Rs. 100 to Rs. 185. Cash on Delivery available nationwide, fee shown at checkout before you confirm.',
  alternates: { canonical: `${SITE_URL}/delivery` },
};

export default async function DeliveryPage() {
  let districts: { location: string; rate: number }[] = [];
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase.from('DL').select('location,rate').order('location');
    districts = ((data ?? []) as { location: unknown; rate: unknown }[])
      .map(row => ({ location: String(row.location ?? '').trim(), rate: Number(row.rate ?? 0) }))
      .filter(d => d.location);
  } catch {
    districts = [];
  }
  return (
    <main>
      <section className="py-10 lg:py-16">
        <div className="mx-auto max-w-4xl px-4 lg:px-6">
          <h1 className="mb-4 text-3xl font-medium -tracking-[1px] text-gray-800 lg:text-4xl">
            Delivery Charges in Nepal
          </h1>
          <p className="mb-5 text-base leading-7 text-gray-600">
            Chitra Shop delivers electronics and gadgets to all 77 districts of Nepal. The delivery
            fee depends on your district, from Rs. 100 in Kathmandu to Rs. 185 for the farthest
            districts. Your exact fee is shown at checkout before you confirm the order, with no
            hidden charges.
          </p>
          <p className="mb-10 text-base leading-7 text-gray-600">
            Cash on Delivery is available nationwide. You can also pay with eSewa, Khalti or
            Fonepay. Orders are confirmed by our team, and support is available at +977 971 203
            9906. Chitra Shop is operated by Chitra Tech, Kapan, Kathmandu.
          </p>
          {districts.length > 0 ? (
            <div className="grid gap-x-10 sm:grid-cols-2">
              {districts.map(d => (
                <div key={d.location} className="flex items-center justify-between border-b border-gray-100 py-2 text-sm">
                  <span className="text-gray-700">{d.location}</span>
                  <span className="font-medium text-gray-900">Rs. {d.rate.toLocaleString('en-IN')}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
