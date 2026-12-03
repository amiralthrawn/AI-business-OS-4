"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import SectionLabel from "@/components/objects/SectionLabel";
import { type Comparison, applyBestOffers, getComparison, launchPriceRequests, recordAnswer } from "@/lib/api-v4";
import type { DocumentLine } from "@/lib/types";

const eur = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");
const STATUS = { requested: "En attente", received: "Reçu", selected: "Retenu", declined: "Écarté" } as Record<string, string>;

// Purchase request: who was asked (only the brand's distributors), who
// answered, the follow-ups, the best offer, and the alternatives sourced.
export function PurchaseAgentPanel({ prId, canAct }: { prId: string; canAct: boolean }) {
  const [data, setData] = useState<Comparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () => getComparison(prId).then(setData).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prId]);

  async function launch() {
    setBusy(true);
    setError(null);
    try {
      await launchPriceRequests(prId);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <p className="text-[13px] text-danger">{error}</p> : null;
  const asked = data.lines.some((l) => l.offers.length > 0);
  return (
    <section>
      <SectionLabel>Agent achats : demandes de prix aux fournisseurs</SectionLabel>
      <div className="space-y-3">
        {data.lines.map((l) => (
          <div key={l.line_id} className="overflow-x-auto rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border bg-surface-sunken px-4 py-2 text-[12.5px]">
              <span className="font-semibold">{l.product_name} <span className="font-mono text-text-faint">× {l.quantity}</span></span>
              {l.best && <span className="text-success">Meilleure offre : {l.best.supplier_name}, {eur(l.best.unit_price)}</span>}
            </div>
            {l.offers.length === 0 ? (
              <p className="px-4 py-3 text-[12.5px] text-text-faint">Aucun fournisseur interrogé pour ce produit.</p>
            ) : (
              <table className="w-full text-[12.5px]">
                <tbody>
                  {l.offers.map((o) => (
                    <tr key={o.rfq_id} className="border-b border-border last:border-0">
                      <td className="px-4 py-2"><Link href={`/documents/${o.rfq_id}`} className="font-mono text-accent-strong hover:underline">{o.rfq_number}</Link></td>
                      <td className="px-4 py-2">{o.supplier_name}</td>
                      <td className="px-4 py-2">{STATUS[o.status] ?? o.status}{o.follow_ups ? ` · ${o.follow_ups} relance(s)` : ""}</td>
                      <td className="px-4 py-2 font-mono">{o.supplier_reference ?? ""}</td>
                      <td className={`px-4 py-2 text-right font-mono ${l.best?.rfq_id === o.rfq_id ? "font-semibold text-success" : ""}`}>{eur(o.unit_price)}</td>
                      <td className="px-4 py-2 text-right">{o.lead_time_days ? `${o.lead_time_days} j` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
        {data.leads.length > 0 && (
          <div className="rounded-xl border border-border bg-surface p-4">
            <p className="text-[12.5px] font-semibold">Alternatives sourcées par l&apos;IA</p>
            <ul className="mt-2 space-y-1.5 text-[12.5px]">
              {data.leads.map((lead) => (
                <li key={lead.id}>
                  <span className="font-medium">{lead.name}</span>
                  <span className="ml-1.5 rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] text-text-soft">{lead.source_kind === "web" ? "web" : "déjà en compte"}</span>
                  {lead.website && <a href={lead.website} target="_blank" rel="noreferrer" className="ml-1.5 text-accent hover:underline">site ↗</a>}
                  {lead.snippet && <span className="block text-text-soft">{lead.snippet}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {data.runs[0] && (
          <details className="rounded-xl border border-border bg-surface-alt px-4 py-3 text-[12.5px]">
            <summary className="cursor-pointer font-semibold">Journal de l&apos;agent</summary>
            <ol className="mt-2 space-y-1">
              {data.runs[0].steps.map((s, i) => (
                <li key={i}>
                  {s.status === "failed" ? "✕" : "✓"} {s.label}
                  {s.detail && <span className="block pl-4 text-text-soft">{s.detail}</span>}
                </li>
              ))}
            </ol>
          </details>
        )}
        {canAct && (
          <button onClick={launch} disabled={busy} className="rounded-xl bg-text px-4 py-2.5 text-[13px] font-semibold text-surface disabled:opacity-50">
            {busy ? "L'agent interroge les fournisseurs…" : asked ? "Interroger d'autres distributeurs" : "Demander les prix aux distributeurs de la marque"}
          </button>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
    </section>
  );
}

// Supplier price request: record the supplier's answer (prices, its own
// references, lead time, stock) -- it updates the base everywhere.
export function SupplierAnswerForm({ rfqId, lines, prId }: { rfqId: string; lines: DocumentLine[]; prId?: string | null }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, { price: string; ref: string; days: string; qty: string }>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, { price: l.unit_price?.toString() ?? "", ref: "", days: l.lead_time_max_days?.toString() ?? "", qty: "" }])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await recordAnswer(rfqId, lines.map((l) => ({ line_id: l.id, unit_price: num(values[l.id].price), supplier_reference: values[l.id].ref || null, lead_time_days: num(values[l.id].days), available_quantity: num(values[l.id].qty) })));
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  const set = (id: string, key: "price" | "ref" | "days" | "qty", v: string) => setValues((s) => ({ ...s, [id]: { ...s[id], [key]: v } }));
  return (
    <section>
      <SectionLabel>Réponse du fournisseur</SectionLabel>
      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full min-w-[720px] text-[12.5px]">
          <thead className="bg-surface-sunken text-left text-text-soft">
            <tr>{["Produit", "Qté", "Prix unitaire HT", "Sa référence", "Délai (jours)", "Stock dispo"].map((h) => <th key={h} className="border-b border-border px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="border-b border-border last:border-0">
                <td className="px-3 py-2">{l.product_name ?? l.description}</td>
                <td className="px-3 py-2 font-mono">{l.quantity}</td>
                {(["price", "ref", "days", "qty"] as const).map((k) => (
                  <td key={k} className="px-3 py-2">
                    <input value={values[l.id][k]} onChange={(e) => set(l.id, k, e.target.value)} className={`w-28 rounded-lg border border-border px-2 py-1 ${k === "ref" ? "" : "text-right font-mono"}`} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button onClick={save} disabled={busy} className="rounded-xl bg-text px-4 py-2.5 text-[13px] font-semibold text-surface disabled:opacity-50">{busy ? "Enregistrement…" : "Enregistrer la réponse"}</button>
        {prId && <Link href={`/documents/${prId}`} className="text-[12.5px] text-accent hover:underline">Voir la comparaison des offres</Link>}
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </section>
  );
}

// Draft customer quote: re-price from the best supplier offers.
export function ApplyBestOffers({ quoteId }: { quoteId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    try {
      const r = await applyBestOffers(quoteId);
      setResult(r.changes.length ? r.changes.map((c) => `${c.product_name} : coût ${eur(c.unit_cost)} → prix ${eur(c.new_price)}`).join(" · ") : "Aucun prix d'achat connu à appliquer.");
      router.refresh();
    } catch (e) {
      setResult(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft px-4 py-3">
      <span className="text-[13px] text-text">Les fournisseurs ont répondu ? Recalculez ce devis avec les meilleurs prix d&apos;achat, à votre marge cible.</span>
      <button onClick={run} disabled={busy} className="rounded-xl bg-text px-3.5 py-2 text-[12.5px] font-semibold text-surface disabled:opacity-50">{busy ? "Calcul…" : "Appliquer les meilleures offres"}</button>
      {result && <span className="block w-full text-[12px] text-text-soft">{result}</span>}
    </div>
  );
}
