"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import ShopGrid from "@/components/v4/ShopGrid";
import { type Row, type Shop, getSheet, getShopPreview, publishProducts } from "@/lib/api-v4";

// Which products are shown on the company's online shop, and what customers see.
export default function ShopManager({ companyId }: { companyId: string | null }) {
  const [shop, setShop] = useState<Shop | null>(null);
  const [listing, setListing] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => {
    getShopPreview().then(setShop).catch(() => null);
    getSheet("listing").then(setListing).catch(() => null);
  };
  useEffect(load, []);

  async function toggle(id: string, published: boolean) {
    setBusy(id);
    await publishProducts([id], published).catch(() => null);
    setBusy(null);
    load();
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
      <div className="space-y-3">
        <div className="rounded-2xl border border-border bg-surface p-5">
          <p className="text-[14.5px] font-semibold">Produits publiés</p>
          <p className="mt-1 text-[12.5px] text-text-soft">La disponibilité affichée vient de votre stock dépôt, puis du stock déclaré par vos fournisseurs (listes de stock importées).</p>
          {companyId && (
            <Link href={`/boutique/${companyId}`} target="_blank" className="mt-3 inline-block rounded-xl bg-text px-4 py-2 text-[13px] font-semibold text-surface">Ouvrir la boutique publique ↗</Link>
          )}
        </div>
        <div className="max-h-[60vh] overflow-auto rounded-2xl border border-border bg-surface">
          {listing.map((p) => (
            <label key={String(p.id)} className="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-2.5 text-[12.5px] last:border-0">
              <input type="checkbox" checked={Boolean(p.online)} disabled={busy === p.id} onChange={(e) => toggle(String(p.id), e.target.checked)} />
              <span className="flex-1">
                {String(p.name)}
                <span className="block text-[11.5px] text-text-faint">{String(p.brand ?? "")} · dépôt {String(p.stock_own)} · fournisseurs {String(p.stock_suppliers)}</span>
              </span>
            </label>
          ))}
          {listing.length === 0 && <p className="p-5 text-[12.5px] text-text-faint">Aucun produit dans la base.</p>}
        </div>
      </div>
      <div>{shop && <ShopGrid shop={shop} />}</div>
    </div>
  );
}
