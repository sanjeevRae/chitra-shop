// Buying guides: real catalog products, honest advice, built for Google
// and AI answer engines. Products are pulled live (in stock only), so a
// guide never recommends something that cannot be bought.
export type Guide = {
  slug: string;
  title: string;
  description: string;
  intro: string[];
  category: string;
  maxPrice?: number;
  minPrice?: number;
  tips: string[];
  faqs: { q: string; a: string }[];
};

export const GUIDES: Guide[] = [
  {
    slug: 'best-power-bank-nepal',
    title: 'Best Power Bank in Nepal: Buying Guide',
    description:
      'How to choose a power bank in Nepal: capacity, fast charging, ports and price, with in-stock options from Chitra Shop delivered to all 77 districts with Cash on Delivery.',
    intro: [
      'A good power bank is the most useful gadget in Nepal, where load-shedding, long bus rides and travel outside the valley drain phones fast. The right choice depends on three things: capacity, charging speed, and ports.',
      'Capacity: 10,000mAh charges most phones about two times and fits in a pocket. 20,000mAh gives three to four charges and is better for travel or sharing. Real usable capacity is about 60 to 70 percent of the printed number, so buy one size bigger than you think you need.',
      'Charging speed: look for 22.5W or higher with USB-C Power Delivery if your phone supports fast charging. A slow 10W power bank takes twice as long and feels outdated within a year.',
    ],
    category: 'Power Bank',
    tips: [
      'Check the wattage, not only mAh. 22.5W or 30W USB-C is the sweet spot for most phones.',
      'Two outputs let you charge a phone and earbuds together.',
      'A built-in cable is convenient, but a separate good cable charges faster.',
      'Avoid no-name power banks with unrealistic capacity claims like 50,000mAh at a very low price.',
    ],
    faqs: [
      {
        q: 'Which power bank capacity is best for daily use in Nepal?',
        a: '10,000mAh is enough for daily use and charges most phones about twice. For travel, trekking or frequent load-shedding, choose 20,000mAh.',
      },
      {
        q: 'Can I order a power bank with Cash on Delivery in Nepal?',
        a: 'Yes. Chitra Shop delivers to all 77 districts of Nepal with Cash on Delivery. Delivery fee depends on your district, from Rs. 100 to Rs. 185, shown at checkout.',
      },
      {
        q: 'How long does a 20,000mAh power bank take to charge?',
        a: 'With an 18W or faster charger, about 3 to 4 hours. With a normal 10W charger it can take 6 hours or more, so pair it with a fast charger.',
      },
    ],
  },
  {
    slug: 'best-wireless-earbuds-nepal',
    title: 'Best Wireless Earbuds in Nepal: Buying Guide',
    description:
      'How to choose wireless earbuds in Nepal: sound, battery, calls, water resistance and price, with in-stock options delivered nationwide with Cash on Delivery.',
    intro: [
      'Wireless earbuds are the most bought audio gadget in Nepal, and the price range is wide. The good news: even budget earbuds now give clear sound, long battery and decent call quality if you pick the right features.',
      'Battery: look for at least 4 to 5 hours per charge and 20 or more hours with the case. For calls on a bike or in a noisy bus, ENC or clear call microphones matter more than bass.',
      'Fit and water resistance: IPX4 or higher protects against sweat and light rain. If you run or work out, choose earbuds with ear tips that seal well, or a sport design.',
    ],
    category: 'Earphone',
    tips: [
      'Bluetooth 5.3 or newer gives stable connection and lower delay for videos.',
      'Gaming mode with low latency helps for PUBG and Free Fire.',
      'USB-C charging on the case is faster and more future-proof than micro-USB.',
      'Brand matters for warranty and spare ear tips. HOCO, JBL and similar brands are safer buys.',
    ],
    faqs: [
      {
        q: 'What is a good budget for wireless earbuds in Nepal?',
        a: 'Good everyday earbuds start around Rs. 1,500 to Rs. 3,000. Above Rs. 4,000 you mainly pay for better call quality, ANC noise cancellation and brand warranty.',
      },
      {
        q: 'Are wireless earbuds delivered outside Kathmandu Valley?',
        a: 'Yes, Chitra Shop delivers to all 77 districts with Cash on Delivery. The delivery fee for your district is shown before you confirm the order.',
      },
    ],
  },
  {
    slug: 'best-smart-watch-nepal',
    title: 'Best Smart Watch in Nepal: Buying Guide',
    description:
      'How to choose a smart watch in Nepal: display, calling, battery, health tracking and price, with in-stock models delivered to all 77 districts with Cash on Delivery.',
    intro: [
      'A smart watch in Nepal is mostly bought for three things: seeing calls and notifications without taking out the phone, fitness tracking, and style. Decide which matters most before you compare prices.',
      'Display: AMOLED screens look brighter outdoors and save battery. Always-on display is nice but drains the battery faster. Battery life of 5 to 7 days is normal for budget watches; calling watches usually last less.',
      'Calling: Bluetooth calling needs your phone nearby. It is useful on a bike or at work, but sound quality depends on the speaker and microphone, so choose a known brand.',
    ],
    category: 'Watch',
    tips: [
      'AMOLED display is worth it for outdoor brightness in Nepal sun.',
      'Check strap size and availability. A watch you cannot get straps for becomes useless.',
      'IP67 or IP68 rating protects against rain and hand washing.',
      'Health numbers like SpO2 and heart rate are estimates, not medical readings.',
    ],
    faqs: [
      {
        q: 'Which smart watch is best for calls in Nepal?',
        a: 'Choose a Bluetooth calling watch from a known brand with a clear speaker. Keep your phone within about 10 metres for stable calls.',
      },
      {
        q: 'Can I pay cash on delivery for a smart watch?',
        a: 'Yes. Chitra Shop offers Cash on Delivery across all 77 districts of Nepal, with the delivery fee shown at checkout.',
      },
    ],
  },
  {
    slug: 'best-wifi-router-nepal',
    title: 'Best WiFi Router in Nepal: Buying Guide',
    description:
      'How to choose a WiFi router in Nepal for home and office: speed, coverage, dual band and price, with in-stock routers delivered nationwide with Cash on Delivery.',
    intro: [
      'Slow WiFi at home is often the router, not the internet package. Old single-band routers cannot handle many phones, TVs and laptops at the same time.',
      'Dual band is the minimum today: 2.4GHz for range through walls, 5GHz for speed in the same room. For a flat or small house, a good AC1200 dual-band router is enough. For bigger homes, look at stronger antennas or a mesh system.',
      'Placement matters as much as price. Keep the router in the centre of the home, raised, away from thick walls and metal.',
    ],
    category: 'Networking',
    tips: [
      'Match router speed to your internet plan. A 300Mbps router cannot give full speed on a faster plan.',
      'Gigabit LAN ports matter if you connect a PC, TV or CCTV by cable.',
      'TP-Link and similar brands get regular firmware updates, which keeps the network safer.',
      'For two or more floors, one strong router in the middle beats a cheap router in a corner.',
    ],
    faqs: [
      {
        q: 'Which router is enough for a normal home in Nepal?',
        a: 'A dual-band AC1200 router handles a typical flat with phones, a TV and laptops. Bigger homes should choose stronger coverage or mesh.',
      },
      {
        q: 'Does Chitra Shop deliver routers outside Kathmandu?',
        a: 'Yes, delivery covers all 77 districts with Cash on Delivery. Your district delivery fee is shown before you confirm.',
      },
    ],
  },
  {
    slug: 'best-earbuds-under-3000-nepal',
    title: 'Best Wireless Earbuds Under Rs. 3,000 in Nepal',
    description:
      'Best budget wireless earbuds under Rs. 3,000 in Nepal with real prices, in-stock models, Cash on Delivery and delivery to all 77 districts.',
    intro: [
      'Under Rs. 3,000 is where most Nepali buyers shop for earbuds, and the good news is this budget now buys clear sound, 20+ hours total battery and decent call quality.',
      'At this price, prioritise battery and call quality over fancy features. Bluetooth 5.3, USB-C case charging and IPX4 water resistance are the features that matter daily. ANC is rare and weak at this budget, so do not pay extra for it here.',
    ],
    category: 'Earphone',
    maxPrice: 3000,
    tips: [
      'Check total battery with case, not only earbud battery.',
      'ENC call microphones help a lot in bus and bike noise.',
      'Known brands give warranty and spare ear tips in Nepal.',
    ],
    faqs: [
      {
        q: 'Are earbuds under Rs. 3,000 good enough in Nepal?',
        a: 'Yes for music, videos and calls. You mainly miss strong ANC and premium sound tuning, which start above Rs. 4,000.',
      },
      {
        q: 'Can I pay cash on delivery for earbuds?',
        a: 'Yes, Chitra Shop offers Cash on Delivery in all 77 districts, with the delivery fee shown at checkout.',
      },
    ],
  },
  {
    slug: 'best-power-bank-under-5000-nepal',
    title: 'Best Power Bank Under Rs. 5,000 in Nepal',
    description:
      'Best power banks under Rs. 5,000 in Nepal with real prices and in-stock models, fast charging options, Cash on Delivery nationwide.',
    intro: [
      'Rs. 5,000 buys a genuinely good power bank in Nepal: 20,000mAh capacity, 22.5W fast charging and USB-C are all available in this budget from known brands.',
      'Ignore unrealistic capacity claims. A real 20,000mAh power bank weighs about 400 grams. If it is much lighter and much cheaper, the capacity is not real.',
    ],
    category: 'Power Bank',
    maxPrice: 5000,
    tips: [
      '22.5W or higher with USB-C Power Delivery is the sweet spot.',
      '20,000mAh gives three to four phone charges, ideal for travel and load-shedding.',
      'Two outputs charge phone and earbuds together.',
    ],
    faqs: [
      {
        q: 'Which power bank under Rs. 5,000 is best in Nepal?',
        a: 'Choose a known-brand 20,000mAh model with 22.5W USB-C fast charging. It covers travel, load-shedding and sharing with family.',
      },
      {
        q: 'Is Cash on Delivery available for power banks?',
        a: 'Yes, across all 77 districts. Delivery fee is Rs. 100 to Rs. 185 depending on your district, shown before you confirm.',
      },
    ],
  },
];

export function guideBySlug(slug: string): Guide | undefined {
  return GUIDES.find(g => g.slug === slug);
}
