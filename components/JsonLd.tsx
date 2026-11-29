// Renders one JSON-LD block. Server component — the markup lands in the
// initial HTML, which is what crawlers and AI answer engines read.
export default function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}
