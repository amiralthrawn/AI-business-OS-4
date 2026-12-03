"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { type Analysis, type CreatedQuote, type Proposal, type Row, analyzeRequest, createAssistedQuote, getSheet } from "@/lib/api-v4";

const eur = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");
const EXAMPLE = "Bonjour, pouvez-vous me chiffrer :\n- 30 boîtes de chevilles Fisher DuoPower 8x40\n- 4 serrures 3 points Vachette V5200\n- 2 cylindres Abus Bravus 35x35\n- 5 cartouches Hilti HIT-HY 200\nLivraison sur chantier à Nanterre. Merci !";

type Line = Proposal & { price: number | null; description: string; productId: string | null; ask: boolean };

// The quote assistant: paste the customer's request, the AI finds the
// products, costs, stock and brand distributors, proposes the prices, then
// creates the request + quote and asks the distributors for prices.
export default function QuoteAssistant() {
  const [text, setText] = useState("");
  const [customers, setCustomers] = useState<Row[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [newCustomer, setNewCustomer] = useState("");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [launch, setLaunch] = useState(true);
  const [busy, setBusy] = useState<"analyze" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedQuote | null>(null);

  useEffect(() => {
    getSheet("customers").then(setCustomers).catch(() => setCustomers([]));
  }, []);

  async function analyze() {
    setBusy("analyze");
    setError(null);
    setCreated(null);
    try {
      const a = await analyzeRequest(text);
      setAnalysis(a);
      setLines(a.items.map((p) => ({ ...p, price: p.suggested_price, description: p.product?.name ?? p.query, productId: p.product?.id ?? null, ask: p.needs_price_request })));
      const hit = customers.find((c) => text.toLowerCase().includes(String(c.name).toLowerCase().split(" ")[0]));
      if (hit && !customerId) setCustomerId(String(hit.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  }

  function update(i: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  const totals = useMemo(() => {
    const ht = lines.reduce((s, l) => s + (l.price ?? 0) * l.quantity, 0);
    const cost = lines.reduce((s, l) => s + (l.unit_cost ?? 0) * l.quantity, 0);
    return { ht, cost, margin: ht - cost, rate: ht ? (ht - cost) / ht : 0, missing: lines.filter((l) => l.price === null).length };
  }, [lines]);

  async function create() {
    setBusy("create");
    setError(null);
    try {
      const result = await createAssistedQuote({
        customer_id: customerId || null,
        new_customer_name: customerId ? null : newCustomer || null,
        request_text: text,
        launch_price_requests: launch,
        items: lines.map((l) => ({ quantity: l.quantity, description: l.description.slice(0, 255), product_id: l.productId, unit_price: l.price, unit_cost: l.unit_cost, brand: l.brand, needs_price_request: l.ask })),
      });
      setCreated(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  }

  if (created) {
    return (
      <div className="space-y-5">
        <div className="rounded-2xl border border-success/30 bg-success-soft p-6">
          <p className="text-[16px] font-semibold text-success">Devis {created.quote.number} créé en brouillon</p>
          <p className="mt-1 text-[13px] text-text-soft">
            La demande client {created.request.number} est rattachée.{" "}
            {created.purchase_request ? `Demande d'achat ${created.purchase_request.number} ouverte pour les prix manquants.` : "Aucun prix à demander aux fournisseurs."}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href={`/documents/${created.quote.id}`} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface">Ouvrir le devis</Link>
            {created.purchase_request && <Link href={`/documents/${created.purchase_request.id}`} className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold">Suivre les demandes de prix</Link>}
            <Link href="/communications" className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold">E-mails préparés</Link>
            <button onClick={() => { setCreated(null); setAnalysis(null); setText(""); setLines([]); }} className="rounded-xl px-4 py-2.5 text-[13.5px] font-semibold text-accent">Nouveau devis</button>
          </div>
        </div>
        {created.run && (
          <div className="rounded-2xl border border-border bg-surface p-5">
            <p className="text-[12px] font-bold uppercase tracking-wide text-text-faint">Ce que l&apos;agent achats a fait</p>
            <ol className="mt-3 space-y-2">
              {created.run.steps.map((s, i) => (
                <li key={i} className="flex gap-2.5 text-[13px]">
                  <span className={s.status === "failed" ? "text-danger" : "text-success"}>{s.status === "failed" ? "✕" : "✓"}</span>
                  <span>
                    {s.label}
                    {s.detail && <span className="block text-[12px] text-text-soft">{s.detail}</span>}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="rounded-2xl border border-border bg-surface p-5">
          <label className="text-[13px] font-semibold">Demande du client (e-mail, message, notes d&apos;appel…)</label>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} placeholder="Collez ici la demande de prix du client…" className="mt-2 w-full rounded-xl border-[1.5px] border-border-strong p-3 text-[13.5px] outline-none focus:border-accent" />
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={analyze} disabled={!text.trim() || busy !== null} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface disabled:opacity-50">
              {busy === "analyze" ? "Analyse en cours…" : "Analyser la demande"}
            </button>
            {!text && <button onClick={() => setText(EXAMPLE)} className="rounded-xl px-3 py-2.5 text-[13px] font-semibold text-accent">Essayer avec un exemple</button>}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface p-5">
          <label className="text-[13px] font-semibold">Client</label>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="mt-2 w-full rounded-xl border-[1.5px] border-border-strong px-3 py-2.5 text-[13px]">
            <option value="">Nouveau client…</option>
            {customers.map((c) => (
              <option key={String(c.id)} value={String(c.id)}>{String(c.name)}</option>
            ))}
          </select>
          {!customerId && <input value={newCustomer} onChange={(e) => setNewCustomer(e.target.value)} placeholder="Nom du nouveau client" className="mt-2 w-full rounded-xl border-[1.5px] border-border-strong px-3 py-2.5 text-[13px]" />}
          {customerId && (() => {
            const c = customers.find((x) => String(x.id) === customerId);
            return c ? (
              <p className="mt-2 text-[12px] text-text-soft">
                {String(c.payment_terms ?? "Conditions non renseignées")} · encours {eur(c.outstanding as number)}
                {c.over_limit ? <span className="block font-semibold text-danger">Plafond d&apos;encours dépassé</span> : null}
              </p>
            ) : null;
          })()}
        </div>
      </div>

      {error && <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      {analysis && (
        <div className="space-y-4">
          <p className="rounded-xl bg-accent-soft px-4 py-3 text-[13px] text-text">
            <span className="font-semibold text-accent-strong">{analysis.reader === "ia" ? "Lu par l'IA" : "Lu automatiquement"} : </span>
            {analysis.summary}
          </p>
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full min-w-[1000px] border-collapse text-[12.5px]">
              <thead className="bg-surface-sunken text-left text-text-soft">
                <tr>
                  {["Demandé", "Produit retenu", "Qté", "Coût d'achat", "Marge", "Prix HT", "Total HT", "Stock", "Distributeurs de la marque", "Prix fournisseur"].map((h) => (
                    <th key={h} className="border-b border-r border-border px-3 py-2 font-semibold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i} className="align-top">
                    <td className="max-w-[200px] border-b border-r border-border px-3 py-2 text-text-soft">{l.query}</td>
                    <td className="border-b border-r border-border px-3 py-2">
                      {l.product ? (
                        <select value={l.productId ?? ""} onChange={(e) => { const alt = [l.product!, ...l.alternatives].find((p) => p.id === e.target.value); update(i, { productId: e.target.value || null, description: alt?.name ?? l.query }); }} className="w-full max-w-[260px] rounded-lg border border-border px-2 py-1">
                          {[l.product, ...l.alternatives].map((p) => (
                            <option key={p.id} value={p.id}>{p.name}{p.sku ? ` (${p.sku})` : ""}</option>
                          ))}
                          <option value="">Autre produit (nouveau)</option>
                        </select>
                      ) : (
                        <input value={l.description} onChange={(e) => update(i, { description: e.target.value })} className="w-full rounded-lg border border-warning/50 px-2 py-1" />
                      )}
                      {!l.product && <span className="mt-1 block text-[11.5px] text-warning">Absent de la base : sera créé{l.brand ? ` (marque ${l.brand})` : ""}</span>}
                      {l.reasons.length > 0 && <span className="mt-1 block text-[11.5px] text-text-faint">{l.reasons.join(" · ")}</span>}
                    </td>
                    <td className="border-b border-r border-border px-3 py-2">
                      <input type="number" min={0} value={l.quantity} onChange={(e) => update(i, { quantity: Number(e.target.value) })} className="w-20 rounded-lg border border-border px-2 py-1 text-right font-mono" />
                    </td>
                    <td className="border-b border-r border-border px-3 py-2 font-mono">
                      {eur(l.unit_cost)}
                      <span className="block font-sans text-[11px] text-text-faint">{l.cost_label}</span>
                    </td>
                    <td className="border-b border-r border-border px-3 py-2 font-mono">
                      {l.price !== null && l.unit_cost ? `${Math.round(((l.price - l.unit_cost) / l.price) * 100)} %` : "—"}
                    </td>
                    <td className="border-b border-r border-border px-3 py-2">
                      <input type="number" min={0} step="0.01" value={l.price ?? ""} placeholder="à chiffrer" onChange={(e) => update(i, { price: e.target.value === "" ? null : Number(e.target.value) })} className="w-24 rounded-lg border border-border px-2 py-1 text-right font-mono" />
                    </td>
                    <td className="border-b border-r border-border px-3 py-2 text-right font-mono">{l.price !== null ? eur(l.price * l.quantity) : "—"}</td>
                    <td className="border-b border-r border-border px-3 py-2 text-[12px]">
                      <span className={l.stock.physical >= l.quantity ? "text-success" : "text-text-soft"}>Dépôt : {l.stock.physical}</span>
                      <span className="block text-text-faint">Fournisseurs : {l.stock.supplier}</span>
                    </td>
                    <td className="border-b border-r border-border px-3 py-2 text-[12px]">
                      {l.distributors.length ? l.distributors.map((d) => <span key={d.id} className="block">{d.name}{d.official ? "" : " (revendeur)"}</span>) : <span className="text-warning">{l.brand ? `Aucun distributeur ${l.brand} : l'IA sourcera` : "Marque inconnue"}</span>}
                    </td>
                    <td className="border-b border-border px-3 py-2">
                      <label className="flex items-center gap-1.5 text-[12px]">
                        <input type="checkbox" checked={l.ask} onChange={(e) => update(i, { ask: e.target.checked })} /> Demander
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-surface p-5">
            <div className="flex flex-wrap gap-6 text-[13px]">
              <span>Total HT <b className="font-mono">{eur(totals.ht)}</b></span>
              <span>TTC <b className="font-mono">{eur(totals.ht * 1.2)}</b></span>
              <span>Marge <b className="font-mono">{eur(totals.margin)}</b> ({Math.round(totals.rate * 100)} %)</span>
              {totals.missing > 0 && <span className="text-warning">{totals.missing} ligne(s) à chiffrer</span>}
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-[12.5px]">
                <input type="checkbox" checked={launch} onChange={(e) => setLaunch(e.target.checked)} /> Envoyer les demandes de prix aux distributeurs (brouillons à valider)
              </label>
              <button onClick={create} disabled={busy !== null || lines.length === 0 || (!customerId && !newCustomer.trim())} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface disabled:opacity-50">
                {busy === "create" ? "Création…" : "Créer le devis"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
