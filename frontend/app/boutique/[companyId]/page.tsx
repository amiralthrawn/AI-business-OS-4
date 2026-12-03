import ShopGrid from "@/components/v4/ShopGrid";
import { getPublicShop } from "@/lib/api-v4";

export const dynamic = "force-dynamic";

// The public online shop of a company: what its own customers see (no sign-in).
export default async function PublicShopPage({ params, searchParams }: { params: Promise<{ companyId: string }>; searchParams: Promise<{ q?: string }> }) {
  const [{ companyId }, { q }] = await Promise.all([params, searchParams]);
  const shop = await getPublicShop(companyId, q).catch(() => null);
  if (!shop) return <main className="p-10 text-center text-text-soft">Boutique introuvable.</main>;
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
        <div>
          <p className="text-[12px] font-bold uppercase tracking-wide text-text-faint">Catalogue professionnel</p>
          <h1 className="font-display text-[30px] italic text-text">{shop.company.name}</h1>
          <p className="text-[13px] text-text-soft">{shop.count} produit(s) · prix TTC, disponibilité mise à jour avec nos fournisseurs</p>
        </div>
        <form className="flex gap-2">
          <input name="q" defaultValue={q ?? ""} placeholder="Rechercher une référence, une marque…" className="w-64 rounded-xl border-[1.5px] border-border-strong bg-surface px-3.5 py-2 text-[13px]" />
          <button className="rounded-xl bg-text px-4 py-2 text-[13px] font-semibold text-surface">Rechercher</button>
        </form>
      </header>
      <ShopGrid shop={shop} />
    </main>
  );
}
