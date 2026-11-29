import { SHOP_FAQS } from '@/lib/seo';

// Visible FAQ section (delivery, COD, returns, ordering). Plain semantic
// HTML so both customers and AI answer engines can read the answers —
// no FAQPage JSON-LD (Google retired that rich result in 2026).
export default function ShopFaq({ heading = 'Frequently asked questions' }: { heading?: string }) {
  return (
    <section className="py-10 lg:py-16">
      <div className="max-w-7xl mx-auto px-4 lg:px-6">
        <h2 className="mb-8 text-2xl sm:text-3xl lg:text-4xl font-medium text-gray-800 -tracking-[1px]">
          {heading}
        </h2>
        <div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
          {SHOP_FAQS.map(item => (
            <div key={item.question}>
              <h3 className="mb-2 text-base font-semibold text-gray-900">{item.question}</h3>
              <p className="text-base leading-relaxed text-gray-600">{item.answer}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
