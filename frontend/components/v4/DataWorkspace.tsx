"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import DataHub from "@/components/data/DataHub";
import Sheet, { type Col } from "@/components/v4/Sheet";
import AccountingView from "@/components/v4/AccountingView";
import HistoryView from "@/components/v4/HistoryView";
import ChannelsNotice from "@/components/v4/ChannelsNotice";
import PendingRequests from "@/components/v4/PendingRequests";
import { type Overview, type Row, getOverview, getSheet, loadDemo, runFollowUps } from "@/lib/api-v4";
import { can } from "@/lib/objects";

const TABS = [
  { key: "overview", label: "Vue d'ensemble" },
  { key: "sales", label: "Ventes", permission: "view:sales" },
  { key: "purchases", label: "Achats", permission: "view:procurement" },
  { key: "customers", label: "Clients", permission: "view:sales" },
  { key: "suppliers", label: "Fournisseurs", permission: "view:procurement" },
  { key: "listing", label: "Listing produits", permission: "view:catalog" },
  { key: "accounting", label: "Comptabilité", permission: "view:finance" },
  { key: "history", label: "Historique & export" },
  { key: "screens", label: "Tous les écrans" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const doc = (label = "N°"): Col => ({ key: "number", label, type: "mono", href: "/documents/{id}" });
const late = (r: Row) => (r.next_follow_up && new Date(String(r.next_follow_up)) < new Date() && !r.terminal ? "danger" : null);

const COLS: Record<string, Col[]> = {
  sales: [
    doc(), { key: "type", label: "Type" }, { key: "status_label", label: "Statut" }, { key: "date", label: "Date", type: "date" },
    { key: "party", label: "Client" }, { key: "title", label: "Objet" }, { key: "total_ht", label: "Total HT", type: "money", total: true },
    { key: "tva", label: "TVA", type: "money", total: true }, { key: "total_ttc", label: "Total TTC", type: "money", total: true },
    { key: "margin", label: "Marge prévue", type: "money", total: true }, { key: "remaining", label: "Reste à encaisser", type: "money", total: true, tone: (r) => (typeof r.remaining === "number" && r.remaining > 0 && r.due_at && new Date(String(r.due_at)) < new Date() ? "danger" : null) },
    { key: "due_at", label: "Échéance / validité", type: "date" }, { key: "follow_ups", label: "Relances", type: "number" },
    { key: "next_follow_up", label: "Prochaine relance", type: "date", tone: late }, { key: "source", label: "Origine" },
  ],
  purchases: [
    doc(), { key: "type", label: "Type" }, { key: "status_label", label: "Statut" }, { key: "date", label: "Date", type: "date" },
    { key: "party", label: "Fournisseur" }, { key: "title", label: "Objet" }, { key: "total_ht", label: "Total HT", type: "money", total: true },
    { key: "total_ttc", label: "Total TTC", type: "money", total: true }, { key: "remaining", label: "Reste à payer", type: "money", total: true },
    { key: "due_at", label: "Échéance", type: "date" }, { key: "follow_ups", label: "Relances", type: "number" },
    { key: "next_follow_up", label: "Prochaine relance", type: "date", tone: late }, { key: "source", label: "Origine" },
  ],
  customers: [
    { key: "name", label: "Client", href: "/data/customers/{id}" }, { key: "segment", label: "Type" }, { key: "city", label: "Ville" },
    { key: "revenue_12m", label: "CA HT 12 mois", type: "money", total: true }, { key: "open_quotes", label: "Devis en cours", type: "number", total: true },
    { key: "conversion", label: "Transformation", type: "pct" }, { key: "outstanding", label: "Encours HT", type: "money", total: true, tone: (r) => (r.over_limit ? "danger" : null) },
    { key: "credit_limit", label: "Plafond", type: "money" }, { key: "last_order", label: "Dernière commande", type: "date" },
    { key: "payment_terms", label: "Conditions" }, { key: "email", label: "E-mail" }, { key: "phone", label: "Téléphone", type: "mono" },
  ],
  suppliers: [
    { key: "name", label: "Fournisseur", href: "/data/suppliers/{id}" }, { key: "brands", label: "Marques distribuées" }, { key: "city", label: "Ville" },
    { key: "references", label: "Références", type: "number" }, { key: "purchases_12m", label: "Achats HT 12 mois", type: "money", total: true },
    { key: "pending_requests", label: "Demandes de prix en attente", type: "number", total: true, tone: (r) => (Number(r.pending_requests) > 0 ? "warning" : null) },
    { key: "answer_rate", label: "Taux de réponse", type: "pct" }, { key: "response_days", label: "Relance après (j)", type: "number" },
    { key: "franco_amount", label: "Franco", type: "money" }, { key: "payable", label: "Reste à payer HT", type: "money", total: true },
    { key: "payment_terms", label: "Conditions" }, { key: "email", label: "E-mail" },
  ],
  listing: [
    { key: "sku", label: "Réf. interne", type: "mono", href: "/data/products/{id}" }, { key: "name", label: "Désignation", href: "/data/products/{id}" },
    { key: "brand", label: "Marque" }, { key: "manufacturer_reference", label: "Réf. fabricant", type: "mono" }, { key: "category", label: "Famille" },
    { key: "supplier_refs", label: "Réf. fournisseurs" }, { key: "best_cost", label: "Meilleur coût", type: "money", tone: (r) => (r.cost_stale ? "warning" : null) },
    { key: "cost_supplier", label: "Chez" }, { key: "sale_price", label: "Prix de vente HT", type: "money" },
    { key: "margin", label: "Marge", type: "pct", tone: (r) => (typeof r.margin === "number" && r.margin < 0.2 ? "danger" : null) },
    { key: "stock_own", label: "Stock dépôt", type: "number", total: true }, { key: "stock_suppliers", label: "Stock fournisseurs", type: "number", total: true },
    { key: "stock_value", label: "Valeur stock", type: "money", total: true }, { key: "online", label: "En ligne", type: "bool" },
    { key: "completeness", label: "Fiche complète", type: "pct", tone: (r) => (Number(r.completeness) < 1 ? "warning" : "success") },
  ],
};

const money = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 0 }) + " €";

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "danger" | "warning" }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <p className="text-[11.5px] font-semibold uppercase tracking-wide text-text-faint">{label}</p>
      <p className={`mt-1 font-mono text-[20px] font-semibold ${tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-text"}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11.5px] text-text-soft">{hint}</p>}
    </div>
  );
}

function Flow({ title, steps, side, onPick }: { title: string; steps: Overview["flows"]["sales"]; side: "sales" | "purchases"; onPick: (side: "sales" | "purchases", kind: string) => void }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-5">
      <p className="mb-3 text-[12px] font-bold uppercase tracking-wide text-text-faint">{title}</p>
      <div className="flex flex-wrap items-stretch gap-1.5">
        {steps.map((s, i) => (
          <div key={s.kind} className="flex items-center gap-1.5">
            {i > 0 && <span className="text-text-faint">→</span>}
            <button onClick={() => onPick(side, s.kind)} className="min-w-[96px] rounded-xl border border-border bg-surface-alt px-3 py-2 text-left hover:border-accent">
              <span className="block text-[11.5px] text-text-soft">{s.label}</span>
              <span className="font-mono text-[16px] font-semibold">{s.open}</span>
              <span className="text-[11px] text-text-faint"> en cours / {s.total}</span>
            </button>
          </div>
        ))}
        <div className="flex items-center gap-1.5">
          <span className="text-text-faint">→</span>
          <span className="rounded-xl border border-dashed border-success/40 bg-success-soft px-3 py-2 text-[12px] font-semibold text-success">Comptabilité</span>
        </div>
      </div>
    </div>
  );
}

export default function DataWorkspace({ permissions, initialTab }: { permissions: string[] | undefined; initialTab?: string }) {
  const tabs = TABS.filter((t) => !("permission" in t) || can(permissions, t.permission));
  const [tab, setTab] = useState<TabKey>((tabs.find((t) => t.key === initialTab)?.key ?? "overview") as TabKey);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [rows, setRows] = useState<Record<string, Row[]>>({});
  const [kindFilter, setKindFilter] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    getOverview().then(setOverview).catch((e) => setError(e.message));
    setRows({});
  }, []);
  useEffect(() => {
    getOverview().then(setOverview).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (tab in COLS && !rows[tab]) {
      getSheet(tab)
        .then((data) => setRows((r) => ({ ...r, [tab]: data })))
        .catch((e) => setError(e.message));
    }
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    window.history.replaceState(null, "", url);
  }, [tab, rows]);

  function pick(side: "sales" | "purchases", kind: string) {
    setKindFilter(kind);
    setTab(side);
  }

  async function act(name: string, fn: () => Promise<string>) {
    setBusy(name);
    setError(null);
    try {
      setNotice(await fn());
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  }

  const empty = overview && overview.kpis.customers === 0 && overview.kpis.products === 0;
  const k = overview?.kpis;
  const sheetRows = (rows[tab] ?? []).filter((r) => !kindFilter || !(tab === "sales" || tab === "purchases") || r.kind === kindFilter);
  const typeValues = Array.from(new Set((rows[tab] ?? []).map((r) => String(r.type ?? "")).filter(Boolean)));
  const statusValues = Array.from(new Set((rows[tab] ?? []).map((r) => String(r.status_label ?? "")).filter(Boolean)));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/data/devis-assiste" className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface hover:bg-text/90">
          + Nouveau devis
        </Link>
        <button
          disabled={busy !== null}
          onClick={() => act("follow", async () => { const r = await runFollowUps(); return `Agent achats : ${r.supplier_follow_ups} relance(s) fournisseur, ${r.customer_follow_ups} relance(s) client préparée(s), ${r.sourced} piste(s) d'alternatives. Les e-mails attendent votre validation dans Communications.`; })}
          className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold hover:border-text-faint disabled:opacity-50"
        >
          {busy === "follow" ? "Relances en cours…" : "Lancer les relances"}
        </button>
        <Link href="/data/boutique" className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold hover:border-text-faint">
          Boutique en ligne
        </Link>
        {overview && overview.drafts_to_validate > 0 && (
          <Link href="/communications" className="rounded-xl bg-warning-soft px-3 py-2 text-[12.5px] font-semibold text-warning">
            {overview.drafts_to_validate} e-mail(s) préparé(s) à valider
          </Link>
        )}
      </div>
      {notice && <p className="rounded-xl bg-success-soft px-4 py-2.5 text-[13px] text-success">{notice}</p>}
      {error && <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      <nav className="flex gap-1 overflow-x-auto border-b border-border">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => { setKindFilter(null); setTab(t.key); }}
            className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13px] font-semibold transition-colors ${tab === t.key ? "border-accent text-text" : "border-transparent text-text-soft hover:text-text"}`}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {tab === "overview" && (
        <div className="space-y-5">
          {overview && <PendingRequests items={overview.customer_requests} />}
          {overview && !empty && <ChannelsNotice />}
          {empty && (
            <div className="rounded-2xl border border-dashed border-accent/40 bg-accent-soft p-6">
              <p className="text-[15px] font-semibold text-text">Votre base est encore vide.</p>
              <p className="mt-1 text-[13px] text-text-soft">Importez vos fichiers depuis la configuration, ou explorez la V4 avec une entreprise de négoce d&apos;exemple (quincaillerie et BTP : Fischer, Vachette, Abus, Legrand, Bosch).</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button disabled={busy !== null} onClick={() => act("demo", async () => { await loadDemo(); return "Exemple chargé : 5 fournisseurs, 13 produits, 5 clients et toutes leurs affaires."; })} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface disabled:opacity-50">
                  {busy === "demo" ? "Chargement…" : "Charger l'exemple négoce"}
                </button>
                <Link href="/onboarding" className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold">Importer mes données</Link>
              </div>
            </div>
          )}
          {k && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Kpi label="Ventes 30 derniers jours (HT)" value={money(k.sales_30d)} hint={`${money(k.sales_12m)} sur 12 mois`} />
              <Kpi label="Devis en cours" value={money(k.open_quotes_amount)} hint="Montant HT à transformer" />
              <Kpi label="À encaisser (TTC)" value={money(k.receivables_ttc)} hint="Compte 411, depuis la compta" />
              <Kpi label="À payer (TTC)" value={money(k.payables_ttc)} hint="Compte 401, depuis la compta" />
              <Kpi label="Achats 12 mois (HT)" value={money(k.purchases_12m)} />
              <Kpi label="TVA à reverser" value={money(k.vat_due)} hint="Collectée − déductible" />
              <Kpi label="Valeur du stock" value={money(k.stock_value)} hint={`${k.products} produits, ${k.products_online} en ligne`} />
              <Kpi label="Demandes clients sans devis" value={String(k.pending_customer_requests)} hint="Lues dans les e-mails, appels et messages" tone={k.pending_customer_requests > 0 ? "warning" : undefined} />
              <Kpi label="Demandes de prix fournisseurs en attente" value={String(k.pending_price_requests)} hint={`${k.late_follow_ups} relance(s) en retard`} tone={k.late_follow_ups > 0 ? "warning" : undefined} />
            </div>
          )}
          {overview && (
            <div className="grid gap-4 xl:grid-cols-2">
              <Flow title="Flux de vente" steps={overview.flows.sales} side="sales" onPick={pick} />
              <Flow title="Flux d'achat" steps={overview.flows.purchases} side="purchases" onPick={pick} />
            </div>
          )}
          {k && k.incomplete_products > 0 && (
            <p className="text-[12.5px] text-text-soft">
              {k.incomplete_products} fiche(s) produit incomplète(s) (référence, description, marque, réf. fabricant, prix ou coût manquant) :{" "}
              <button onClick={() => setTab("listing")} className="font-semibold text-accent hover:underline">voir le listing</button>.
            </p>
          )}
        </div>
      )}

      {tab in COLS && (
        <>
          {kindFilter && (
            <p className="text-[12.5px] text-text-soft">
              Filtré sur un type de document.{" "}
              <button onClick={() => setKindFilter(null)} className="font-semibold text-accent hover:underline">Tout afficher</button>
            </p>
          )}
          {!rows[tab] ? (
            <p className="text-[13px] text-text-faint">Chargement…</p>
          ) : (
            <Sheet
              rows={sheetRows}
              cols={COLS[tab]}
              filename={`donnees-${tab}`}
              filters={tab === "sales" || tab === "purchases" ? [{ key: "type", label: "Type", field: "type", values: typeValues }, { key: "status", label: "Statut", field: "status_label", values: statusValues }] : []}
              empty={tab === "listing" ? "Aucun produit. Importez une liste de stock fournisseur depuis une fiche fournisseur." : "Aucune ligne."}
            />
          )}
        </>
      )}

      {tab === "accounting" && <AccountingView />}
      {tab === "history" && <HistoryView />}
      {tab === "screens" && <DataHub permissions={permissions} />}
    </div>
  );
}
