"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import Sheet, { type Col, type Toggle } from "@/components/v4/Sheet";
import ChannelsNotice from "@/components/v4/ChannelsNotice";
import PendingRequests from "@/components/v4/PendingRequests";
import { Failure, Loading } from "@/components/v4/LoadState";
import { type Overview, type Row, getOverview, getSheet, loadDemo, runFollowUps } from "@/lib/api-v4";
import { can } from "@/lib/objects";

// Données = the commercial side only (accounting has its own entry in the
// menu): overview, sales, purchases, customers & suppliers, products.
const TABS = [
  { key: "overview", label: "Vue d'ensemble" },
  { key: "sales", label: "Ventes", permission: "view:sales" },
  { key: "purchases", label: "Achats", permission: "view:procurement" },
  { key: "partners", label: "Clients & fournisseurs", permission: "view:sales|view:procurement" },
  { key: "products", label: "Produits", permission: "view:catalog" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
// Addresses used before the reorganisation keep working.
const ALIASES: Record<string, { tab: TabKey; who?: "customers" | "suppliers" } | { href: string }> = {
  customers: { tab: "partners", who: "customers" },
  suppliers: { tab: "partners", who: "suppliers" },
  listing: { tab: "products" },
  accounting: { href: "/comptabilite" },
  history: { href: "/ai/ask-ai#historique" },
  screens: { href: "/data/ecrans" },
};

const doc = (label = "N°"): Col => ({ key: "number", label, type: "mono", href: "/documents/{id}" });
const late = (r: Row) => (r.next_follow_up && new Date(String(r.next_follow_up)) < new Date() && !r.terminal ? "danger" : null);
const overdue = (r: Row) => (typeof r.remaining === "number" && r.remaining > 0 && r.due_at && new Date(String(r.due_at)) < new Date() ? "danger" : null);

const COLS: Record<string, Col[]> = {
  sales: [
    doc(), { key: "type", label: "Type" }, { key: "status_label", label: "Statut" }, { key: "date", label: "Date", type: "date" },
    { key: "party", label: "Client" }, { key: "title", label: "Objet", optional: true }, { key: "total_ht", label: "Total HT", type: "money", total: true },
    { key: "tva", label: "TVA", type: "money", total: true, optional: true }, { key: "total_ttc", label: "Total TTC", type: "money", total: true, optional: true },
    { key: "margin", label: "Marge prévue", type: "money", total: true, optional: true }, { key: "remaining", label: "Reste à encaisser", type: "money", total: true, tone: overdue },
    { key: "due_at", label: "Échéance / validité", type: "date", optional: true }, { key: "follow_ups", label: "Relances", type: "number", optional: true },
    { key: "next_follow_up", label: "Prochaine relance", type: "date", tone: late, optional: true }, { key: "source", label: "Origine", optional: true },
  ],
  purchases: [
    doc(), { key: "type", label: "Type" }, { key: "status_label", label: "Statut" }, { key: "date", label: "Date", type: "date" },
    { key: "party", label: "Fournisseur" }, { key: "title", label: "Objet", optional: true }, { key: "total_ht", label: "Total HT", type: "money", total: true },
    { key: "total_ttc", label: "Total TTC", type: "money", total: true, optional: true }, { key: "remaining", label: "Reste à payer", type: "money", total: true, tone: overdue },
    { key: "due_at", label: "Échéance", type: "date", optional: true }, { key: "follow_ups", label: "Relances", type: "number", optional: true },
    { key: "next_follow_up", label: "Prochaine relance", type: "date", tone: late, optional: true }, { key: "source", label: "Origine", optional: true },
  ],
  customers: [
    { key: "name", label: "Client", href: "/data/customers/{id}" }, { key: "segment", label: "Type" }, { key: "city", label: "Ville" },
    { key: "revenue_12m", label: "CA HT 12 mois", type: "money", total: true }, { key: "open_quotes", label: "Devis en cours", type: "number", total: true },
    { key: "outstanding", label: "Encours HT", type: "money", total: true, tone: (r) => (r.over_limit ? "danger" : null) },
    { key: "conversion", label: "Transformation", type: "pct", optional: true }, { key: "credit_limit", label: "Plafond", type: "money", optional: true },
    { key: "last_order", label: "Dernière commande", type: "date", optional: true }, { key: "payment_terms", label: "Conditions", optional: true },
    { key: "email", label: "E-mail", optional: true }, { key: "phone", label: "Téléphone", type: "mono", optional: true },
  ],
  suppliers: [
    { key: "name", label: "Fournisseur", href: "/data/suppliers/{id}" }, { key: "brands", label: "Marques distribuées" }, { key: "city", label: "Ville" },
    { key: "purchases_12m", label: "Achats HT 12 mois", type: "money", total: true },
    { key: "pending_requests", label: "Demandes de prix en attente", type: "number", total: true, tone: (r) => (Number(r.pending_requests) > 0 ? "warning" : null) },
    { key: "payable", label: "Reste à payer HT", type: "money", total: true },
    { key: "references", label: "Références", type: "number", optional: true }, { key: "answer_rate", label: "Taux de réponse", type: "pct", optional: true },
    { key: "response_days", label: "Relance après (j)", type: "number", optional: true }, { key: "franco_amount", label: "Franco", type: "money", optional: true },
    { key: "payment_terms", label: "Conditions", optional: true }, { key: "email", label: "E-mail", optional: true },
  ],
  products: [
    { key: "sku", label: "Réf. interne", type: "mono", href: "/data/products/{id}" }, { key: "name", label: "Désignation", href: "/data/products/{id}" },
    { key: "brand", label: "Marque" }, { key: "best_cost", label: "Meilleur coût", type: "money", tone: (r) => (r.cost_stale ? "warning" : null) },
    { key: "sale_price", label: "Prix de vente HT", type: "money" },
    { key: "margin", label: "Marge", type: "pct", tone: (r) => (typeof r.margin === "number" && r.margin < 0.2 ? "danger" : null) },
    { key: "stock_own", label: "Stock dépôt", type: "number", total: true },
    { key: "manufacturer_reference", label: "Réf. fabricant", type: "mono", optional: true }, { key: "category", label: "Famille", optional: true },
    { key: "supplier_refs", label: "Réf. fournisseurs", optional: true }, { key: "cost_supplier", label: "Chez", optional: true },
    { key: "stock_suppliers", label: "Stock fournisseurs", type: "number", total: true, optional: true },
    { key: "stock_value", label: "Valeur stock", type: "money", total: true, optional: true }, { key: "online", label: "En ligne", type: "bool", optional: true },
    { key: "completeness", label: "Fiche complète", type: "pct", tone: (r) => (Number(r.completeness) < 1 ? "warning" : "success"), optional: true },
  ],
};

const num = (v: Row[string]) => (typeof v === "number" ? v : 0);
const active = (r: Row) => num(r.revenue_12m) > 0 || num(r.outstanding) > 0 || num(r.open_quotes) > 0 || num(r.documents) > 0;
function togglesFor(sheet: string, rows: Row[]): Toggle[] {
  if (sheet === "sales") return [{ key: "unpaid", label: "Impayées", test: (r) => num(r.remaining) > 0 }, { key: "follow", label: "À relancer", test: (r) => late(r) === "danger" }, { key: "open", label: "En cours", test: (r) => !r.terminal }];
  if (sheet === "purchases") return [{ key: "unpaid", label: "Reste à payer", test: (r) => num(r.remaining) > 0 }, { key: "follow", label: "À relancer", test: (r) => late(r) === "danger" }, { key: "open", label: "En cours", test: (r) => !r.terminal }];
  if (sheet === "customers") return [
    // Hidden by default only when some customers do have activity (otherwise the table would look empty).
    { key: "active", label: "Masquer les clients sans activité", test: active, on: rows.some(active) },
    { key: "outstanding", label: "Avec encours", test: (r) => num(r.outstanding) > 0 },
    { key: "quotes", label: "Avec devis en cours", test: (r) => num(r.open_quotes) > 0 },
  ];
  if (sheet === "suppliers") return [{ key: "pending", label: "Demandes de prix en attente", test: (r) => num(r.pending_requests) > 0 }, { key: "payable", label: "Avec reste à payer", test: (r) => num(r.payable) > 0 }];
  if (sheet === "products") return [{ key: "incomplete", label: "Fiches incomplètes", test: (r) => num(r.completeness) < 1 }, { key: "nocost", label: "Sans prix d'achat", test: (r) => r.best_cost === null }, { key: "online", label: "En ligne", test: (r) => !!r.online }, { key: "stock", label: "En stock", test: (r) => num(r.stock_own) > 0 }];
  return [];
}

const money = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 0 }) + " €";
const day = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("fr-FR") : "");
const BTN = "rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold hover:border-text-faint disabled:opacity-50";
const PRIMARY = "rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface hover:bg-text/90";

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
          <Link href="/comptabilite" className="rounded-xl border border-dashed border-success/40 bg-success-soft px-3 py-2 text-[12px] font-semibold text-success hover:underline">Comptabilité</Link>
        </div>
      </div>
    </div>
  );
}

function Panel({ title, count, empty, action, children }: { title: string; count?: number; empty: string; action?: React.ReactNode; children: React.ReactNode[] }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[14px] font-semibold">{title}{count ? <span className="ml-1.5 font-mono text-[12.5px] text-text-faint">{count}</span> : null}</p>
        {action}
      </div>
      {children.length === 0 ? <p className="mt-2 text-[12.5px] text-text-faint">{empty}</p> : <ul className="mt-2 divide-y divide-border">{children}</ul>}
    </section>
  );
}

function Item({ href, title, sub, right, tone }: { href: string; title: string; sub?: string; right?: string; tone?: "danger" | "warning" }) {
  return (
    <li>
      <Link href={href} className="flex items-center justify-between gap-3 py-2 hover:text-accent-strong">
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{title}</span>
          {sub && <span className={`block truncate text-[12px] ${tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-text-soft"}`}>{sub}</span>}
        </span>
        {right && <span className="shrink-0 font-mono text-[12.5px]">{right}</span>}
      </Link>
    </li>
  );
}

function EmptyAction({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <span className="flex flex-col items-center gap-3">
      <span>{text}</span>
      <span className="flex flex-wrap justify-center gap-2">{children}</span>
    </span>
  );
}

export default function DataWorkspace({ permissions, initialTab, initialWho }: { permissions: string[] | undefined; initialTab?: string; initialWho?: string }) {
  const tabs = TABS.filter((t) => !("permission" in t) || t.permission.split("|").some((p) => can(permissions, p)));
  const alias = initialTab ? ALIASES[initialTab] : undefined;
  const aliasTab = alias && "tab" in alias ? alias.tab : undefined;
  const wanted = aliasTab ?? initialTab;
  const unknown = !!initialTab && !alias && !tabs.some((t) => t.key === initialTab);
  const [tab, setTab] = useState<TabKey>((tabs.find((t) => t.key === wanted)?.key ?? "overview") as TabKey);
  const [who, setWho] = useState<"customers" | "suppliers">(
    (alias && "who" in alias && alias.who) || (initialWho === "suppliers" ? "suppliers" : can(permissions, "view:sales") ? "customers" : "suppliers"),
  );
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, Row[]>>({});
  const [sheetError, setSheetError] = useState<Record<string, string>>({});
  const [kindFilter, setKindFilter] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(unknown ? `L'onglet « ${initialTab} » n'existe pas : voici la vue d'ensemble.` : null);
  const [error, setError] = useState<string | null>(null);
  const sheet = tab === "partners" ? who : tab;

  // Old addresses that now live elsewhere (Comptabilité, Demander à l'IA).
  useEffect(() => {
    if (alias && "href" in alias) window.location.replace(alias.href);
  }, [alias]);

  const loadOverview = useCallback(() => {
    setOverviewError(null);
    getOverview().then(setOverview).catch((e) => setOverviewError(e.message));
  }, []);
  useEffect(() => {
    getOverview().then(setOverview).catch((e) => setOverviewError(e.message));
  }, []);

  // A sheet is fetched once; a failed one is fetched again when its error is cleared (Réessayer).
  const inFlight = useRef(new Set<string>());
  const loadSheet = useCallback((name: string) => {
    setSheetError((s) => {
      const next = { ...s };
      delete next[name];
      return next;
    });
  }, []);

  useEffect(() => {
    if (sheet in COLS && !rows[sheet] && !sheetError[sheet] && !inFlight.current.has(sheet)) {
      const name = sheet;
      inFlight.current.add(name);
      getSheet(name === "products" ? "listing" : name)
        .then((data) => setRows((r) => ({ ...r, [name]: data })))
        .catch((e) => setSheetError((s) => ({ ...s, [name]: e.message || "Erreur" })))
        .finally(() => inFlight.current.delete(name));
    }
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    if (tab === "partners") url.searchParams.set("who", who);
    else url.searchParams.delete("who");
    window.history.replaceState(null, "", url);
  }, [tab, who, sheet, rows, sheetError]);

  function pick(side: "sales" | "purchases", kind: string) {
    setKindFilter(kind);
    setTab(side);
  }

  async function act(name: string, fn: () => Promise<string>) {
    setBusy(name);
    setError(null);
    try {
      setNotice(await fn());
      loadOverview();
      setRows({});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  }

  const followUps = (
    <button
      disabled={busy !== null}
      onClick={() => act("follow", async () => { const r = await runFollowUps(); return `Agent achats : ${r.supplier_follow_ups} relance(s) fournisseur, ${r.customer_follow_ups} relance(s) client préparée(s), ${r.sourced} piste(s) d'alternatives. Les e-mails attendent votre validation dans Communications.`; })}
      className={BTN}
    >
      {busy === "follow" ? "Relances en cours…" : "Lancer les relances"}
    </button>
  );
  const demoButton = (
    <button disabled={busy !== null} onClick={() => act("demo", async () => { await loadDemo(); return "Exemple chargé : 5 fournisseurs, 13 produits, 5 clients et toutes leurs affaires."; })} className={PRIMARY}>
      {busy === "demo" ? "Chargement…" : "Charger l'exemple négoce"}
    </button>
  );
  // Actions that make sense on the tab being viewed.
  const actions: Record<TabKey, React.ReactNode> = {
    overview: (
      <>
        <Link href="/data/devis-assiste" className={PRIMARY}>+ Nouveau devis</Link>
        {followUps}
      </>
    ),
    sales: (
      <>
        <Link href="/data/devis-assiste" className={PRIMARY}>+ Nouveau devis</Link>
        {followUps}
        <Link href="/data/boutique" className={BTN}>Boutique en ligne</Link>
      </>
    ),
    purchases: (
      <>
        <Link href="/documents/new?kind=purchase_order" className={PRIMARY}>+ Nouvelle commande fournisseur</Link>
        <Link href="/documents/new?kind=purchase_request" className={BTN}>Demande d&apos;achat</Link>
        {followUps}
      </>
    ),
    partners: who === "customers" ? <Link href="/onboarding" className={BTN}>Importer des clients</Link> : <Link href="/onboarding" className={BTN}>Importer des fournisseurs</Link>,
    products: (
      <>
        <Link href="/data/suppliers" className={BTN}>Importer une liste de stock fournisseur</Link>
        <Link href="/data/boutique" className={BTN}>Boutique en ligne</Link>
      </>
    ),
  };
  const empties: Record<string, React.ReactNode> = {
    sales: <EmptyAction text="Aucun document de vente pour l'instant."><Link href="/data/devis-assiste" className={PRIMARY}>Créer le premier devis</Link>{demoButton}</EmptyAction>,
    purchases: <EmptyAction text="Aucun document d'achat pour l'instant."><Link href="/documents/new?kind=purchase_request" className={PRIMARY}>Créer une demande d&apos;achat</Link></EmptyAction>,
    customers: <EmptyAction text="Aucun client pour l'instant."><Link href="/onboarding" className={PRIMARY}>Importer vos clients</Link></EmptyAction>,
    suppliers: <EmptyAction text="Aucun fournisseur pour l'instant."><Link href="/onboarding" className={PRIMARY}>Importer vos fournisseurs</Link></EmptyAction>,
    products: <EmptyAction text="Aucun produit pour l'instant."><Link href="/onboarding" className={PRIMARY}>Importer votre catalogue</Link><Link href="/data/suppliers" className={BTN}>Liste de stock d&apos;un fournisseur</Link></EmptyAction>,
  };

  const empty = overview && overview.kpis.customers === 0 && overview.kpis.products === 0;
  const k = overview?.kpis;
  const todo = overview?.todo;
  const all = rows[sheet] ?? [];
  const sheetRows = all.filter((r) => !kindFilter || !(sheet === "sales" || sheet === "purchases") || r.kind === kindFilter);
  const typeValues = Array.from(new Set(all.map((r) => String(r.type ?? "")).filter(Boolean)));
  const statusValues = Array.from(new Set(all.map((r) => String(r.status_label ?? "")).filter(Boolean)));
  const canCustomers = can(permissions, "view:sales");
  const canSuppliers = can(permissions, "view:procurement");

  return (
    <div className="space-y-6">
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

      <div className="flex flex-wrap items-center gap-2">
        {actions[tab]}
        {overview && overview.drafts_to_validate > 0 && (tab === "overview" || tab === "sales" || tab === "purchases") && (
          <Link href="/communications" className="rounded-xl bg-warning-soft px-3 py-2 text-[12.5px] font-semibold text-warning">
            {overview.drafts_to_validate} e-mail(s) préparé(s) à valider
          </Link>
        )}
      </div>
      {notice && <p className="rounded-xl bg-success-soft px-4 py-2.5 text-[13px] text-success">{notice}</p>}
      {error && <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      {tab === "overview" && (
        <div className="space-y-5">
          {overviewError && <Failure message={overviewError} onRetry={loadOverview} />}
          {!overview && !overviewError && <Loading onRetry={loadOverview} />}
          {empty && (
            <div className="rounded-2xl border border-dashed border-accent/40 bg-accent-soft p-6">
              <p className="text-[15px] font-semibold text-text">Votre base est encore vide.</p>
              <p className="mt-1 text-[13px] text-text-soft">Importez vos fichiers depuis la configuration, ou explorez la V4 avec une entreprise de négoce d&apos;exemple (quincaillerie et BTP : Fischer, Vachette, Abus, Legrand, Bosch).</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {demoButton}
                <Link href="/onboarding" className={BTN}>Importer mes données</Link>
              </div>
            </div>
          )}
          {overview && <PendingRequests items={overview.customer_requests} />}
          {todo && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="Devis en attente de réponse" count={todo.quotes_count} empty="Aucun devis en attente." action={<button onClick={() => pick("sales", "customer_quote")} className="text-[12px] font-semibold text-accent hover:underline">Tout voir</button>}>
                {todo.quotes.map((d) => <Item key={d.id} href={`/documents/${d.id}`} title={`${d.number} · ${d.party ?? ""}`} sub={`${d.status_label}, il y a ${d.age_days} j`} tone={d.age_days > 15 ? "warning" : undefined} right={d.total_ht !== null ? money(d.total_ht) : "à chiffrer"} />)}
              </Panel>
              <Panel title="Factures impayées" count={todo.unpaid_count} empty="Aucune facture en attente de paiement." action={todo.unpaid_count ? <span className="font-mono text-[12.5px] text-danger">{money(todo.unpaid_amount)} HT</span> : undefined}>
                {todo.unpaid.map((d) => <Item key={d.id} href={`/documents/${d.id}`} title={`${d.number} · ${d.party ?? ""}`} sub={d.late_days > 0 ? `En retard de ${d.late_days} j` : `Échéance ${day(d.due_at)}`} tone={d.late_days > 0 ? "danger" : undefined} right={money(d.remaining)} />)}
              </Panel>
              <Panel title="Relances à faire" count={todo.follow_ups_count} empty="Aucune relance en retard." action={todo.follow_ups_count ? followUps : undefined}>
                {todo.follow_ups.map((d) => <Item key={d.id} href={`/documents/${d.id}`} title={`${d.type} ${d.number}`} sub={`${d.party ?? ""} · prévue le ${day(d.follow_up_at)}`} tone="warning" />)}
              </Panel>
              <Panel title="Derniers mouvements" empty="Aucun mouvement pour l'instant.">
                {todo.recent.map((m) => <Item key={`${m.kind}-${m.id}`} href={m.href} title={m.label} sub={`${m.party ?? ""} · ${day(m.date)}`} right={m.amount !== null ? money(m.amount) : undefined} />)}
              </Panel>
            </div>
          )}
          {overview && !empty && <ChannelsNotice />}
          {k && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Kpi label="Ventes 30 derniers jours (HT)" value={money(k.sales_30d)} hint={`${money(k.sales_12m)} sur 12 mois`} />
              <Kpi label="Devis en cours" value={money(k.open_quotes_amount)} hint="Montant HT à transformer" />
              <Kpi label="À encaisser (TTC)" value={money(k.receivables_ttc)} hint="Compte 411, voir Comptabilité" />
              <Kpi label="À payer (TTC)" value={money(k.payables_ttc)} hint="Compte 401, voir Comptabilité" />
              <Kpi label="Valeur du stock" value={money(k.stock_value)} hint={`${k.products} produits, ${k.products_online} en ligne`} />
              <Kpi label="Demandes clients sans devis" value={String(k.pending_customer_requests)} hint="Lues dans les e-mails, appels et messages" tone={k.pending_customer_requests > 0 ? "warning" : undefined} />
              <Kpi label="Demandes de prix fournisseurs" value={String(k.pending_price_requests)} hint={`${k.late_follow_ups} relance(s) en retard`} tone={k.late_follow_ups > 0 ? "warning" : undefined} />
              <Kpi label="Clients · fournisseurs" value={`${k.customers.toLocaleString("fr-FR")} · ${k.suppliers.toLocaleString("fr-FR")}`} />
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
              <button onClick={() => setTab("products")} className="font-semibold text-accent hover:underline">voir les produits</button>.
            </p>
          )}
          <p className="text-[12px] text-text-faint">
            Autres écrans (contacts, équipe, risques, journal d&apos;activité) :{" "}
            <Link href="/data/ecrans" className="font-semibold text-accent hover:underline">tous les écrans</Link>, ou la recherche en haut de page.
          </p>
        </div>
      )}

      {tab !== "overview" && (
        <>
          {tab === "partners" && canCustomers && canSuppliers && (
            <div className="inline-flex rounded-xl border border-border p-1">
              {(["customers", "suppliers"] as const).map((w) => (
                <button key={w} onClick={() => setWho(w)} className={`rounded-lg px-3.5 py-1.5 text-[13px] font-semibold ${who === w ? "bg-text text-surface" : "text-text-soft"}`}>
                  {w === "customers" ? "Clients" : "Fournisseurs"}
                </button>
              ))}
            </div>
          )}
          {kindFilter && (sheet === "sales" || sheet === "purchases") && (
            <p className="text-[12.5px] text-text-soft">
              Filtré sur un type de document.{" "}
              <button onClick={() => setKindFilter(null)} className="font-semibold text-accent hover:underline">Tout afficher</button>
            </p>
          )}
          {sheetError[sheet] ? (
            <Failure message={sheetError[sheet]} onRetry={() => loadSheet(sheet)} />
          ) : !rows[sheet] ? (
            <Loading onRetry={() => window.location.reload()} />
          ) : (
            <Sheet
              key={sheet}
              rows={sheetRows}
              cols={COLS[sheet]}
              filename={`donnees-${sheet}`}
              toggles={togglesFor(sheet, all)}
              filters={sheet === "sales" || sheet === "purchases" ? [{ key: "type", label: "Type", field: "type", values: typeValues }, { key: "status", label: "Statut", field: "status_label", values: statusValues }] : []}
              empty={empties[sheet]}
            />
          )}
        </>
      )}
    </div>
  );
}
