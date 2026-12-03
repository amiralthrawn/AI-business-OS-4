"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import SectionLabel from "@/components/objects/SectionLabel";
import {
  type ProductSheet,
  type SupplierBrand,
  deleteSupplierBrand,
  getProductSheet,
  getSupplierBrands,
  importStockList,
  patchProductSheet,
  putSupplierBrand,
} from "@/lib/api-v4";

const eur = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");
const input = "w-full rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-[13px] outline-none focus:border-accent";

// V4 complete product sheet: universal description and manufacturer
// reference, each supplier's own reference, distributors, online status.
export function ProductSheetPanel({ productId, canEdit }: { productId: string; canEdit: boolean }) {
  const [sheet, setSheet] = useState<ProductSheet | null>(null);
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getProductSheet(productId).then(setSheet).catch((e) => setError(e.message));
  }, [productId]);

  function start() {
    if (!sheet) return;
    setForm({
      sku: sheet.sku ?? "", brand: sheet.brand ?? "", manufacturer_reference: sheet.manufacturer_reference ?? "", ean: sheet.ean ?? "",
      category: sheet.category ?? "", unit: sheet.unit ?? "", description: sheet.description ?? "", sale_price: sheet.sale_price?.toString() ?? "",
      target_margin: String(Math.round(sheet.target_margin * 100)),
      specs: Object.entries(sheet.specs).map(([k, v]) => `${k} : ${v}`).join("\n"),
    });
    setEdit(true);
  }

  async function save(extra?: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const changes: Record<string, unknown> = extra ?? {
        ...Object.fromEntries(["sku", "brand", "manufacturer_reference", "ean", "category", "unit", "description"].map((k) => [k, form[k]?.trim() || null])),
        sale_price: form.sale_price ? Number(form.sale_price.replace(",", ".")) : null,
        target_margin: form.target_margin ? Number(form.target_margin) / 100 : null,
        specs: Object.fromEntries(form.specs.split("\n").map((l) => l.split(/\s*:\s*/)).filter((p) => p.length >= 2 && p[0]).map(([k, ...v]) => [k.trim(), v.join(":").trim()])),
      };
      setSheet(await patchProductSheet(productId, changes));
      setEdit(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  if (!sheet) return error ? <p className="text-[13px] text-danger">{error}</p> : null;
  const field = (label: string, value: React.ReactNode, mono = false) => (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-text-faint">{label}</p>
      <p className={`mt-0.5 text-[13px] ${mono ? "font-mono" : ""}`}>{value || <span className="text-warning">à compléter</span>}</p>
    </div>
  );

  return (
    <section>
      <SectionLabel>Fiche produit</SectionLabel>
      <div className="rounded-2xl border border-border bg-surface p-5">
        {sheet.missing.length > 0 && !edit && (
          <p className="mb-4 rounded-lg bg-warning-soft px-3 py-2 text-[12.5px] text-warning">Fiche incomplète : {sheet.missing.join(", ")}.</p>
        )}
        {edit ? (
          <div className="grid gap-3 md:grid-cols-3">
            {[["sku", "Référence interne"], ["brand", "Marque"], ["manufacturer_reference", "Réf. fabricant (universelle)"], ["ean", "EAN"], ["category", "Famille"], ["unit", "Unité de vente"], ["sale_price", "Prix de vente HT"], ["target_margin", "Marge cible (%)"]].map(([k, label]) => (
              <label key={k} className="text-[12px] text-text-soft">
                {label}
                <input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className={input} />
              </label>
            ))}
            <label className="text-[12px] text-text-soft md:col-span-3">
              Description universelle (la même quel que soit le fournisseur)
              <textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={input} />
            </label>
            <label className="text-[12px] text-text-soft md:col-span-3">
              Caractéristiques techniques (une par ligne, « Nom : valeur »)
              <textarea rows={4} value={form.specs} onChange={(e) => setForm({ ...form, specs: e.target.value })} className={`${input} font-mono`} />
            </label>
            <div className="flex gap-2 md:col-span-3">
              <button onClick={() => save()} disabled={busy} className="rounded-xl bg-text px-4 py-2 text-[13px] font-semibold text-surface disabled:opacity-50">Enregistrer</button>
              <button onClick={() => setEdit(false)} className="rounded-xl px-4 py-2 text-[13px] font-semibold text-text-soft">Annuler</button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {field("Référence interne", sheet.sku, true)}
              {field("Marque", sheet.brand)}
              {field("Réf. fabricant", sheet.manufacturer_reference, true)}
              {field("EAN", sheet.ean, true)}
              {field("Famille", sheet.category)}
              {field("Meilleur coût d'achat", <>{eur(sheet.best_cost.unit_cost)} <span className={`text-[11.5px] ${sheet.best_cost.stale ? "text-warning" : "text-text-faint"}`}>{sheet.best_cost.label}</span></>)}
              {field("Prix de vente HT", sheet.sale_price !== null ? eur(sheet.sale_price) : null)}
              {field("Marge actuelle / cible", `${sheet.current_margin !== null ? Math.round(sheet.current_margin * 100) + " %" : "—"} / ${Math.round(sheet.target_margin * 100)} %`)}
            </div>
            {field("Description universelle", sheet.description)}
            {Object.keys(sheet.specs).length > 0 && (
              <dl className="grid gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-2">
                {Object.entries(sheet.specs).map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-border py-1"><dt className="text-text-soft">{k}</dt><dd className="font-medium">{v}</dd></div>
                ))}
              </dl>
            )}
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-text-faint">Références chez les fournisseurs</p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-[12.5px]">
                  <tbody>
                    {sheet.suppliers.map((s) => (
                      <tr key={s.supplier_id} className="border-b border-border">
                        <td className="py-1.5 pr-3">{s.supplier_name}{s.is_preferred && <span className="ml-1.5 text-[11px] text-accent">préféré</span>}</td>
                        <td className="py-1.5 pr-3 font-mono">{s.supplier_reference ?? "—"}</td>
                        <td className="py-1.5 pr-3 text-right font-mono">{eur(s.unit_price)}</td>
                        <td className="py-1.5 pr-3 text-right">{s.lead_time_max_days ? `${s.lead_time_min_days}–${s.lead_time_max_days} j` : ""}</td>
                        <td className="py-1.5 text-right text-[11.5px] text-text-faint">{s.last_confirmed_at ? `confirmé le ${new Date(s.last_confirmed_at).toLocaleDateString("fr-FR")}` : "non confirmé"}</td>
                      </tr>
                    ))}
                    {sheet.suppliers.length === 0 && <tr><td className="py-2 text-text-faint">Aucune source : l&apos;agent achats ira chercher des fournisseurs.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-[12.5px] text-text-soft">
              <b className="text-text">Distributeurs {sheet.brand ?? ""} :</b>{" "}
              {sheet.distributors.length ? sheet.distributors.map((d) => d.name + (d.official ? "" : " (revendeur)")).join(", ") : "aucun connu"}
              {" · "}<b className="text-text">Stock :</b> dépôt {sheet.stock.physical}, fournisseurs {sheet.stock.supplier}
            </p>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <button onClick={start} className="rounded-xl border-[1.5px] border-border-strong px-3.5 py-2 text-[12.5px] font-semibold">Compléter la fiche</button>
                <button onClick={() => save({ published_online: !sheet.published_online })} disabled={busy} className={`rounded-xl px-3.5 py-2 text-[12.5px] font-semibold ${sheet.published_online ? "bg-success-soft text-success" : "border-[1.5px] border-border-strong"}`}>
                  {sheet.published_online ? "✓ Publié sur la boutique" : "Publier sur la boutique"}
                </button>
              </div>
            )}
          </div>
        )}
        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
      </div>
    </section>
  );
}

// V4 supplier sheet: brands distributed (drives who gets price requests)
// and the supplier's stock list pushed into the base.
export function SupplierTradePanel({ supplierId, canEdit }: { supplierId: string; canEdit: boolean }) {
  const router = useRouter();
  const [brands, setBrands] = useState<SupplierBrand[]>([]);
  const [brand, setBrand] = useState("");
  const [official, setOfficial] = useState(true);
  const [discount, setDiscount] = useState("");
  const [csv, setCsv] = useState("");
  const [publish, setPublish] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    getSupplierBrands(supplierId).then(setBrands).catch(() => null);
  }, [supplierId]);

  async function add() {
    try {
      setBrands(await putSupplierBrand(supplierId, brand, official, discount ? Number(discount) / 100 : null));
      setBrand("");
      setDiscount("");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Erreur");
    }
  }

  async function importList(content: string) {
    try {
      const r = await importStockList(supplierId, content, publish);
      setMsg(`${r.rows} ligne(s) : ${r.matched} produit(s) reconnu(s), ${r.created} créé(s), ${r.updated_prices} prix mis à jour.${r.errors.length ? " " + r.errors.slice(0, 3).join(" ; ") : ""}`);
      setCsv("");
      router.refresh();
      getSupplierBrands(supplierId).then(setBrands).catch(() => null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Erreur");
    }
  }

  return (
    <section>
      <SectionLabel>Marques distribuées et liste de stock</SectionLabel>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-border bg-surface p-5">
          <p className="text-[12.5px] text-text-soft">Une demande de prix sur une marque n&apos;est envoyée qu&apos;aux fournisseurs qui la distribuent.</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {brands.map((b) => (
              <span key={b.id} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold ${b.official ? "bg-accent-soft text-accent-strong" : "bg-surface-sunken text-text-soft"}`}>
                {b.brand}
                {!b.official && <span className="font-normal">(revendeur)</span>}
                {b.discount_rate ? <span className="font-mono font-normal">−{Math.round(b.discount_rate * 100)} %</span> : null}
                {canEdit && <button onClick={() => deleteSupplierBrand(supplierId, b.id).then(setBrands)} className="text-text-faint hover:text-danger" aria-label={`Retirer ${b.brand}`}>×</button>}
              </span>
            ))}
            {brands.length === 0 && <span className="text-[12.5px] text-text-faint">Aucune marque renseignée.</span>}
          </div>
          {canEdit && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Marque (ex. Fischer)" className="w-40 rounded-lg border border-border-strong px-2.5 py-1.5 text-[13px]" />
              <input value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="Remise %" className="w-24 rounded-lg border border-border-strong px-2.5 py-1.5 text-[13px]" />
              <label className="flex items-center gap-1 text-[12.5px]"><input type="checkbox" checked={official} onChange={(e) => setOfficial(e.target.checked)} /> distributeur officiel</label>
              <button onClick={add} disabled={!brand.trim()} className="rounded-lg bg-text px-3 py-1.5 text-[12.5px] font-semibold text-surface disabled:opacity-50">Ajouter</button>
            </div>
          )}
        </div>
        {canEdit && (
          <div className="rounded-2xl border border-border bg-surface p-5">
            <p className="text-[12.5px] text-text-soft">Importez la liste de stock / tarif envoyée par ce fournisseur (CSV ou copier-coller depuis Excel) : colonnes <span className="font-mono">reference ; designation ; marque ; quantite ; prix</span>.</p>
            <input type="file" accept=".csv,.txt" onChange={(e) => e.target.files?.[0]?.text().then(importList)} className="mt-3 block text-[12.5px]" />
            <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={3} placeholder={"reference;designation;marque;quantite;prix\nDFX-555008;Cheville DuoPower 8x40;Fischer;400;8,10"} className="mt-2 w-full rounded-lg border border-border-strong p-2 font-mono text-[12px]" />
            <div className="mt-2 flex items-center gap-3">
              <button onClick={() => importList(csv)} disabled={!csv.trim()} className="rounded-lg bg-text px-3 py-1.5 text-[12.5px] font-semibold text-surface disabled:opacity-50">Envoyer dans la base</button>
              <label className="flex items-center gap-1 text-[12.5px]"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} /> publier sur la boutique</label>
            </div>
          </div>
        )}
      </div>
      {msg && <p className="mt-3 text-[12.5px] text-text-soft">{msg}</p>}
    </section>
  );
}
