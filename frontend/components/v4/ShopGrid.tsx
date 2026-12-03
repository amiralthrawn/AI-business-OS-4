import type { Shop } from "@/lib/api-v4";

const eur = (n: number | null) => (n === null ? "Prix sur demande" : n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");
const TONE = { in_stock: "bg-success-soft text-success", supplier: "bg-accent-soft text-accent-strong", on_order: "bg-surface-sunken text-text-soft" } as const;

export default function ShopGrid({ shop }: { shop: Shop }) {
  if (shop.products.length === 0) return <p className="rounded-2xl border border-dashed border-border-strong p-8 text-center text-[13px] text-text-faint">Aucun produit publié pour l&apos;instant.</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {shop.products.map((p) => (
        <div key={p.id} className="flex flex-col rounded-2xl border border-border bg-surface p-4">
          <p className="text-[11px] font-bold uppercase tracking-wide text-text-faint">{p.brand}{p.category ? ` · ${p.category}` : ""}</p>
          <p className="mt-1 text-[14px] font-semibold leading-snug text-text">{p.name}</p>
          {p.reference && <p className="mt-0.5 font-mono text-[11.5px] text-text-faint">Réf. {p.reference}</p>}
          <div className="mt-auto pt-3">
            <span className={`inline-block rounded-full px-2.5 py-1 text-[11px] font-semibold ${TONE[p.availability.code]}`}>{p.availability.label}</span>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="font-mono text-[16px] font-semibold">{eur(p.price_ttc)}</span>
              {p.price_ht !== null && <span className="font-mono text-[11.5px] text-text-faint">{eur(p.price_ht)} HT</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
