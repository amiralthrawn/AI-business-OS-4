"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import Sheet, { type Col } from "@/components/v4/Sheet";
import { Failure, Loading } from "@/components/v4/LoadState";
import { type Accounting, type JournalEntry, type Row, downloadFile, getAccounting, getSheet } from "@/lib/api-v4";

export type AccountingView = "synthese" | "journaux" | "balance" | "tva" | "tiers" | "banque" | "exports";

const eur = (n: number) => n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const cell = (n: number) => (n ? n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
const day = (d: string) => new Date(d).toLocaleDateString("fr-FR");
const JOURNALS: Record<string, string> = { VE: "Ventes", HA: "Achats", BQ: "Banque" };
const BTN = "rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold hover:border-text-faint";
const TH = "border-b border-r border-border px-3 py-2 font-semibold";
const TD = "border-r border-border px-3 py-1.5";

// "411 · BTP Rénov" style key: tiers accounts are split by customer/supplier.
type AccountKey = { account: string; aux: string | null };
const sameAccount = (k: AccountKey, account: string, aux: string | null) => k.account === account && (k.aux === null || k.aux === aux);

function ledger(entries: JournalEntry[], key: AccountKey) {
  let running = 0;
  const out: { number: number; date: string; journal: string; piece: string; label: string; debit: number; credit: number; solde: number; source_id: string | null; source_kind: string | null }[] = [];
  for (const e of entries) {
    for (const l of e.lines) {
      if (!sameAccount(key, l.account, l.aux)) continue;
      running += l.debit - l.credit;
      out.push({ number: e.number, date: e.date, journal: e.journal, piece: e.piece, label: l.label, debit: l.debit, credit: l.credit, solde: Math.round(running * 100) / 100, source_id: e.source_id, source_kind: e.source_kind });
    }
  }
  return out;
}

function csv(rows: Record<string, unknown>[]) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "number" ? String(v).replace(".", ",") : String(v);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [keys.join(";"), ...rows.map((r) => keys.map((k) => esc(r[k])).join(";"))].join("\n");
}

function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Tile({ label, value, hint, href, tone }: { label: string; value: number; hint?: string; href?: string; tone?: "danger" | "success" }) {
  const body = (
    <>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-text-faint">{label}</p>
      <p className={`mt-1 font-mono text-[17px] font-semibold ${tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : ""}`}>{eur(value)}</p>
      {hint && <p className="mt-0.5 text-[11.5px] text-text-soft">{hint}</p>}
    </>
  );
  return href ? (
    <Link href={href} className="rounded-2xl border border-border bg-surface p-4 transition-colors hover:border-accent">{body}</Link>
  ) : (
    <div className="rounded-2xl border border-border bg-surface p-4">{body}</div>
  );
}

function Ledger({ entries, account, title }: { entries: JournalEntry[]; account: AccountKey; title: string }) {
  const lines = useMemo(() => ledger(entries, account), [entries, account]);
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  return (
    <section className="rounded-2xl border border-border bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
        <p className="text-[14px] font-semibold">{title}</p>
        <p className="text-[12.5px] text-text-soft">{lines.length} ligne{lines.length > 1 ? "s" : ""} · solde <span className="font-mono font-semibold text-text">{eur(debit - credit)}</span></p>
      </div>
      {lines.length === 0 ? (
        <p className="px-4 py-6 text-[13px] text-text-faint">Aucune écriture sur ce compte.</p>
      ) : (
        <div className="max-h-[56vh] overflow-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="sticky top-0 bg-surface-sunken text-left text-text-soft">
              <tr>
                {["Date", "Journal", "Pièce", "Libellé", "Débit", "Crédit", "Solde progressif"].map((h, i) => (
                  <th key={h} className={`${TH} ${i >= 4 ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={`${l.number}-${i}`} className="border-b border-border">
                  <td className={`${TD} font-mono`}>{day(l.date)}</td>
                  <td className={`${TD} font-mono`} title={JOURNALS[l.journal]}>{l.journal}</td>
                  <td className={`${TD} font-mono`}>
                    {l.source_id && l.source_kind !== "cash_movement" ? <Link href={`/documents/${l.source_id}`} className="text-accent-strong hover:underline">{l.piece}</Link> : l.piece}
                  </td>
                  <td className={`${TD} text-text-soft`}>{l.label}</td>
                  <td className={`${TD} text-right font-mono`}>{cell(l.debit)}</td>
                  <td className={`${TD} text-right font-mono`}>{cell(l.credit)}</td>
                  <td className={`px-3 py-1.5 text-right font-mono font-semibold ${l.solde < 0 ? "text-accent-strong" : ""}`}>{cell(l.solde) || "0,00"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 bg-surface-sunken font-semibold">
              <tr>
                <td colSpan={4} className={TD}>Total</td>
                <td className={`${TD} text-right font-mono`}>{cell(debit)}</td>
                <td className={`${TD} text-right font-mono`}>{cell(credit)}</td>
                <td className="px-3 py-1.5 text-right font-mono">{cell(debit - credit) || "0,00"}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

const OPEN_COLS = (side: "customer" | "supplier"): Col[] => [
  { key: "number", label: "Facture", type: "mono", href: "/documents/{id}" },
  { key: "party", label: side === "customer" ? "Client" : "Fournisseur" },
  { key: "date", label: "Date", type: "date" },
  { key: "due_at", label: "Échéance", type: "date" },
  { key: "late_days", label: "Retard (jours)", type: "number", tone: (r) => ((r.late_days as number) > 30 ? "danger" : (r.late_days as number) > 0 ? "warning" : null) },
  { key: "total_ttc", label: "Total TTC", type: "money", total: true, optional: true },
  { key: "remaining", label: "Reste dû HT", type: "money", total: true },
  { key: "status_label", label: "Statut", optional: true },
];

function openInvoices(rows: Row[]): Row[] {
  const now = Date.now();
  return rows
    .filter((r) => typeof r.remaining === "number" && r.remaining > 0.005 && !r.terminal)
    .map((r) => ({ ...r, late_days: r.due_at && new Date(r.due_at as string).getTime() < now ? Math.floor((now - new Date(r.due_at as string).getTime()) / 86400000) : 0 }))
    .sort((a, b) => (b.late_days as number) - (a.late_days as number));
}

export default function AccountingWorkspace({ view, journal }: { view: AccountingView; journal?: string }) {
  const [data, setData] = useState<Accounting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<AccountKey | null>(null);
  const [invoices, setInvoices] = useState<{ customer: Row[]; supplier: Row[] } | null>(null);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getAccounting()
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e.message || "Erreur"));
    return () => {
      live = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (view !== "tiers") return;
    let live = true;
    Promise.all([getSheet("sales", "customer_invoice"), getSheet("purchases", "supplier_invoice")])
      .then(([c, s]) => live && setInvoices({ customer: openInvoices(c), supplier: openInvoices(s) }))
      .catch((e) => live && setInvoiceError(e.message || "Erreur"));
    return () => {
      live = false;
    };
  }, [view, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setInvoiceError(null);
    setData(null);
    setAttempt((n) => n + 1);
  }, []);

  const journalRows = useMemo<Row[]>(
    () =>
      (data?.entries ?? []).flatMap((e) =>
        e.lines.map((l) => ({
          number: e.number, date: e.date, journal: e.journal, piece: e.piece,
          doc: e.source_kind && e.source_kind !== "cash_movement" ? e.source_id : null,
          account: l.account, account_label: l.aux ?? l.account_label, label: l.label, debit: l.debit || null, credit: l.credit || null,
        })),
      ).reverse(),
    [data],
  );

  const vat = useMemo(() => {
    const months = new Map<string, { collected: number; deductible: number }>();
    for (const e of data?.entries ?? []) {
      const m = e.date.slice(0, 7);
      const row = months.get(m) ?? { collected: 0, deductible: 0 };
      for (const l of e.lines) {
        if (l.account === "445710") row.collected += l.credit - l.debit;
        if (l.account === "445660") row.deductible += l.debit - l.credit;
      }
      months.set(m, row);
    }
    return [...months.entries()].filter(([, v]) => v.collected || v.deductible).sort(([a], [b]) => b.localeCompare(a));
  }, [data]);

  if (error) return <Failure message={error} onRetry={retry} />;
  if (!data) return <Loading onRetry={retry} />;
  const s = data.summary;
  const empty = data.entries.length === 0;
  const result = s.sales_ht - s.purchases_ht;

  const emptyState = (
    <div className="rounded-2xl border border-dashed border-border-strong bg-surface p-6 text-center text-[13px] text-text-soft">
      <p className="font-semibold text-text">Aucune écriture pour l&apos;instant.</p>
      <p className="mt-1">Les écritures se créent seules : une facture émise, un avoir validé ou un paiement enregistré devient une écriture.</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <Link href="/documents/new?kind=customer_invoice" className={BTN}>Créer une facture</Link>
        <Link href="/data?tab=sales" className={BTN}>Voir les ventes</Link>
      </div>
    </div>
  );

  if (view === "synthese") {
    return (
      <div className="space-y-4">
        {!s.balanced && (
          <div className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] font-semibold text-danger">
            Une écriture est déséquilibrée (débit différent du crédit). Ouvrez les <Link href="/comptabilite?tab=journaux" className="underline">journaux</Link> pour la retrouver.
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Ventes HT" value={s.sales_ht} href="/comptabilite?tab=journaux&journal=VE" />
          <Tile label="Achats HT" value={s.purchases_ht} href="/comptabilite?tab=journaux&journal=HA" />
          <Tile label="Résultat (ventes − achats)" value={result} tone={result < 0 ? "danger" : "success"} hint={s.sales_ht ? `Marge ${((result / s.sales_ht) * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} % des ventes` : undefined} />
          <Tile label="TVA à reverser" value={s.vat_due} href="/comptabilite?tab=tva" hint="Collectée − déductible" />
          <Tile label="Clients à encaisser (411)" value={s.receivables} href="/comptabilite?tab=tiers" />
          <Tile label="Fournisseurs à payer (401)" value={s.payables} href="/comptabilite?tab=tiers" />
          <Tile label="Banque (512)" value={s.bank} href="/comptabilite?tab=banque" />
          <div className="rounded-2xl border border-border bg-surface p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-text-faint">Écritures</p>
            <p className="mt-1 font-mono text-[17px] font-semibold">{s.entries}</p>
            <p className={`mt-0.5 text-[11.5px] font-semibold ${s.balanced ? "text-success" : "text-danger"}`}>{s.balanced ? "Toutes équilibrées" : "Déséquilibre détecté"}</p>
          </div>
        </div>
        <p className="text-[12px] text-text-faint">Tenue à partir de vos documents : {data.note}</p>
        {empty && emptyState}
      </div>
    );
  }

  if (view === "journaux") {
    if (empty) return emptyState;
    const initial = journal && journal in JOURNALS ? journal : null;
    return (
      <Sheet
        key={initial ?? "all"}
        rows={initial ? journalRows.filter((r) => r.journal === initial) : journalRows}
        filename="journaux"
        searchPlaceholder="Rechercher une pièce, un compte, un libellé…"
        filters={[{ key: "journal", label: "Journal", field: "journal", values: ["VE", "HA", "BQ"] }]}
        cols={[
          { key: "number", label: "N° écriture", type: "mono" },
          { key: "date", label: "Date", type: "date" },
          { key: "journal", label: "Journal (VE ventes, HA achats, BQ banque)", type: "mono" },
          { key: "piece", label: "Pièce", type: "mono", href: "/documents/{doc}" },
          { key: "account", label: "Compte", type: "mono" },
          { key: "account_label", label: "Intitulé du compte" },
          { key: "label", label: "Libellé" },
          { key: "debit", label: "Débit", type: "money", total: true },
          { key: "credit", label: "Crédit", type: "money", total: true },
        ]}
      />
    );
  }

  if (view === "balance") {
    if (empty) return emptyState;
    const debit = data.balance.reduce((t, b) => t + b.debit, 0);
    const credit = data.balance.reduce((t, b) => t + b.credit, 0);
    return (
      <div className="space-y-4">
        <p className="text-[12.5px] text-text-soft">Cliquez sur un compte pour ouvrir son grand livre, avec le solde ligne par ligne.</p>
        <div className="max-h-[56vh] overflow-auto rounded-2xl border border-border bg-surface">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="sticky top-0 bg-surface-sunken text-left text-text-soft">
              <tr>
                {["Compte", "Intitulé", "Total débit", "Total crédit", "Solde (débit − crédit)"].map((h, i) => (
                  <th key={h} className={`${TH} ${i >= 2 ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.balance.map((b) => {
                const on = picked?.account === b.account && picked?.aux === b.aux;
                return (
                  <tr key={`${b.account}-${b.aux}`} onClick={() => setPicked(on ? null : { account: b.account, aux: b.aux })} className={`cursor-pointer border-b border-border ${on ? "bg-accent-soft" : "hover:bg-surface-alt"}`}>
                    <td className={`${TD} font-mono`}>{b.account}</td>
                    <td className={`${TD} ${on ? "font-semibold" : ""}`}>{b.label}</td>
                    <td className={`${TD} text-right font-mono`}>{cell(b.debit)}</td>
                    <td className={`${TD} text-right font-mono`}>{cell(b.credit)}</td>
                    <td className={`px-3 py-1.5 text-right font-mono font-semibold ${b.solde < 0 ? "text-accent-strong" : ""}`}>{cell(b.solde) || "0,00"}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="sticky bottom-0 bg-surface-sunken font-semibold">
              <tr>
                <td colSpan={2} className={TD}>Total</td>
                <td className={`${TD} text-right font-mono`}>{cell(debit)}</td>
                <td className={`${TD} text-right font-mono`}>{cell(credit)}</td>
                <td className="px-3 py-1.5 text-right font-mono">{cell(debit - credit) || "0,00"}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {picked && <Ledger entries={data.entries} account={picked} title={`Grand livre · ${data.balance.find((b) => b.account === picked.account && b.aux === picked.aux)?.label ?? picked.account}`} />}
      </div>
    );
  }

  if (view === "tva") {
    if (empty) return emptyState;
    const tot = vat.reduce((t, [, v]) => ({ collected: t.collected + v.collected, deductible: t.deductible + v.deductible }), { collected: 0, deductible: 0 });
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Tile label="TVA collectée (445710)" value={tot.collected} hint="Sur vos ventes" />
          <Tile label="TVA déductible (445660)" value={tot.deductible} hint="Sur vos achats" />
          <Tile label="TVA à reverser" value={tot.collected - tot.deductible} tone={tot.collected - tot.deductible < 0 ? "success" : undefined} hint={tot.collected - tot.deductible < 0 ? "Crédit de TVA" : undefined} />
        </div>
        <div className="overflow-auto rounded-2xl border border-border bg-surface">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="bg-surface-sunken text-left text-text-soft">
              <tr>
                {["Mois", "TVA collectée", "TVA déductible", "À reverser"].map((h, i) => (
                  <th key={h} className={`${TH} ${i ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vat.map(([m, v]) => (
                <tr key={m} className="border-b border-border">
                  <td className={`${TD} capitalize`}>{new Date(`${m}-01T12:00:00`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</td>
                  <td className={`${TD} text-right font-mono`}>{cell(v.collected)}</td>
                  <td className={`${TD} text-right font-mono`}>{cell(v.deductible)}</td>
                  <td className={`px-3 py-1.5 text-right font-mono font-semibold ${v.collected - v.deductible < 0 ? "text-success" : ""}`}>{cell(v.collected - v.deductible) || "0,00"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] text-text-faint">{data.note} Vérifiez avec votre expert-comptable avant la déclaration.</p>
      </div>
    );
  }

  if (view === "tiers") {
    const tiers = (account: "411" | "401") => data.balance.filter((b) => b.account === account && Math.abs(b.solde) > 0.005);
    return (
      <div className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-2">
          <Tile label="Clients à encaisser (411)" value={s.receivables} hint={`${tiers("411").length} client(s) avec un solde`} />
          <Tile label="Fournisseurs à payer (401)" value={s.payables} hint={`${tiers("401").length} fournisseur(s) avec un solde`} />
        </div>
        {invoiceError && <Failure message={invoiceError} onRetry={retry} />}
        {!invoices && !invoiceError && <Loading onRetry={retry} />}
        {invoices && (
          <>
            <section className="space-y-2">
              <p className="text-[14px] font-semibold">Factures clients non réglées</p>
              <Sheet rows={invoices.customer} filename="factures-clients-ouvertes" cols={OPEN_COLS("customer")} empty="Toutes les factures clients sont réglées." />
            </section>
            <section className="space-y-2">
              <p className="text-[14px] font-semibold">Factures fournisseurs non réglées</p>
              <Sheet rows={invoices.supplier} filename="factures-fournisseurs-ouvertes" cols={OPEN_COLS("supplier")} empty="Toutes les factures fournisseurs sont réglées." />
            </section>
          </>
        )}
        <section className="space-y-2">
          <p className="text-[14px] font-semibold">Soldes par tiers</p>
          <p className="text-[12.5px] text-text-soft">Cliquez sur un tiers pour voir son compte ligne par ligne.</p>
          <div className="grid gap-4 lg:grid-cols-2">
            {(["411", "401"] as const).map((acct) => (
              <ul key={acct} className="divide-y divide-border rounded-2xl border border-border bg-surface">
                {tiers(acct).length === 0 && <li className="px-4 py-3 text-[12.5px] text-text-faint">Aucun solde {acct === "411" ? "client" : "fournisseur"}.</li>}
                {tiers(acct).map((b) => (
                  <li key={`${b.account}-${b.aux}`}>
                    <button onClick={() => setPicked({ account: b.account, aux: b.aux })} className={`flex w-full justify-between gap-3 px-4 py-2 text-left text-[13px] hover:bg-surface-alt ${picked?.aux === b.aux && picked?.account === acct ? "bg-accent-soft" : ""}`}>
                      <span className="truncate"><span className="font-mono text-text-faint">{acct}</span> {b.aux}</span>
                      <span className="font-mono">{eur(Math.abs(b.solde))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ))}
          </div>
          {picked && (picked.account === "411" || picked.account === "401") && <Ledger entries={data.entries} account={picked} title={`Compte ${picked.account} · ${picked.aux ?? ""}`} />}
        </section>
      </div>
    );
  }

  if (view === "banque") {
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Tile label="Banque (512) selon vos documents" value={s.bank} hint="Encaissements − décaissements enregistrés" />
        </div>
        <Ledger entries={data.entries} account={{ account: "512000", aux: null }} title="Grand livre banque (512)" />
      </div>
    );
  }

  // Exports
  const fail = (e: unknown) => setExportError(e instanceof Error ? e.message : "Erreur");
  const exports: { title: string; text: string; action: () => void }[] = [
    { title: "FEC (fichier des écritures comptables)", text: "Le format officiel demandé par l'administration fiscale et votre expert-comptable.", action: () => downloadFile("/workspace/accounting/fec", "FEC.txt").catch(fail) },
    { title: "Journal (Excel)", text: "Toutes les lignes d'écritures, journal par journal, en CSV ouvrable dans Excel.", action: () => save("journal.csv", csv(journalRows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "doc"))))) },
    { title: "Balance (Excel)", text: "Les totaux et soldes de chaque compte, clients et fournisseurs détaillés.", action: () => save("balance.csv", csv(data.balance)) },
    { title: "Export complet (ZIP)", text: "Clients, fournisseurs, produits, ventes, achats, lignes de documents, écritures, balance et FEC.", action: () => downloadFile("/workspace/export", "export-donnees.zip").catch(fail) },
  ];
  return (
    <div className="space-y-4">
      {exportError && <p className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger">{exportError}</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {exports.map((x) => (
          <div key={x.title} className="flex flex-col rounded-2xl border border-border bg-surface p-5">
            <p className="text-[14.5px] font-semibold">{x.title}</p>
            <p className="mt-1 flex-1 text-[12.5px] text-text-soft">{x.text}</p>
            <button onClick={x.action} className="mt-3 self-start rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface">Télécharger</button>
          </div>
        ))}
      </div>
      <p className="text-[12px] text-text-faint">Les exports ne contiennent que les données de votre entreprise.</p>
    </div>
  );
}
