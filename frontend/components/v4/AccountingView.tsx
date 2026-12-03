"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { type Accounting, downloadFile, getAccounting } from "@/lib/api-v4";

const eur = (n: number) => (n ? n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
const JOURNALS = { VE: "Ventes", HA: "Achats", BQ: "Banque" } as const;

// Accounting fed live by the documents: an issued invoice, a validated
// credit note or a recorded payment is already an entry here.
export default function AccountingView() {
  const [data, setData] = useState<Accounting | null>(null);
  const [view, setView] = useState<"journal" | "balance">("journal");
  const [journal, setJournal] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getAccounting().then(setData).catch((e) => setError(e.message));
  }, []);

  const entries = useMemo(() => (data?.entries ?? []).filter((e) => !journal || e.journal === journal).slice().reverse(), [data, journal]);
  if (error) return <p className="text-[13px] text-danger">{error}</p>;
  if (!data) return <p className="text-[13px] text-text-faint">Chargement…</p>;
  const s = data.summary;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[
          ["Ventes HT", s.sales_ht], ["Achats HT", s.purchases_ht], ["TVA à reverser", s.vat_due],
          ["Clients (411)", s.receivables], ["Fournisseurs (401)", s.payables], ["Banque (512)", s.bank],
        ].map(([label, value]) => (
          <div key={label as string} className="rounded-2xl border border-border bg-surface p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-text-faint">{label}</p>
            <p className="mt-1 font-mono text-[17px] font-semibold">{eur(value as number) || "0,00"} €</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className={`rounded-full px-2.5 py-1 font-semibold ${s.balanced ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}>
          {s.balanced ? `${s.entries} écritures, toutes équilibrées` : "Écriture déséquilibrée détectée"}
        </span>
        <span className="text-text-faint">{data.note}</span>
        <div className="ml-auto flex gap-2">
          <button onClick={() => setView("journal")} className={`rounded-xl px-3 py-1.5 font-semibold ${view === "journal" ? "bg-text text-surface" : "border border-border-strong"}`}>Journal</button>
          <button onClick={() => setView("balance")} className={`rounded-xl px-3 py-1.5 font-semibold ${view === "balance" ? "bg-text text-surface" : "border border-border-strong"}`}>Balance</button>
          <button onClick={() => downloadFile("/workspace/accounting/fec", "FEC.txt")} className="rounded-xl border border-border-strong px-3 py-1.5 font-semibold">Télécharger le FEC</button>
        </div>
      </div>

      {view === "journal" ? (
        <>
          <div className="flex gap-1.5">
            {["", "VE", "HA", "BQ"].map((j) => (
              <button key={j} onClick={() => setJournal(j)} className={`rounded-full px-3 py-1 text-[12px] font-semibold ${journal === j ? "bg-accent text-white" : "bg-surface-sunken text-text-soft"}`}>
                {j ? `${j} · ${JOURNALS[j as keyof typeof JOURNALS]}` : "Tous les journaux"}
              </button>
            ))}
          </div>
          <div className="max-h-[64vh] overflow-auto rounded-xl border border-border bg-surface">
            <table className="w-full border-collapse text-[12.5px]">
              <thead className="sticky top-0 bg-surface-sunken text-left text-text-soft">
                <tr>
                  {["N°", "Date", "Jnl", "Pièce", "Compte", "Libellé", "Débit", "Crédit"].map((h) => (
                    <th key={h} className={`border-b border-r border-border px-3 py-2 font-semibold ${h === "Débit" || h === "Crédit" ? "text-right" : ""}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entries.map((e) =>
                  e.lines.map((l, i) => (
                    <tr key={`${e.number}-${i}`} className={i === e.lines.length - 1 ? "border-b-2 border-border-strong" : ""}>
                      <td className="border-r border-border px-3 py-1 font-mono text-text-faint">{i === 0 ? e.number : ""}</td>
                      <td className="border-r border-border px-3 py-1 font-mono">{i === 0 ? new Date(e.date).toLocaleDateString("fr-FR") : ""}</td>
                      <td className="border-r border-border px-3 py-1 font-mono">{i === 0 ? e.journal : ""}</td>
                      <td className="border-r border-border px-3 py-1 font-mono">
                        {i === 0 && (e.source_kind && e.source_kind !== "cash_movement" && e.source_id ? <Link href={`/documents/${e.source_id}`} className="text-accent-strong hover:underline">{e.piece}</Link> : e.piece)}
                      </td>
                      <td className="border-r border-border px-3 py-1">
                        <span className="font-mono">{l.account}</span> <span className="text-text-soft">{l.aux ?? l.account_label}</span>
                      </td>
                      <td className="border-r border-border px-3 py-1 text-text-soft">{l.label}</td>
                      <td className="border-r border-border px-3 py-1 text-right font-mono">{eur(l.debit)}</td>
                      <td className="px-3 py-1 text-right font-mono">{eur(l.credit)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="max-h-[64vh] overflow-auto rounded-xl border border-border bg-surface">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="sticky top-0 bg-surface-sunken text-left text-text-soft">
              <tr>
                {["Compte", "Intitulé", "Débit", "Crédit", "Solde"].map((h) => (
                  <th key={h} className={`border-b border-r border-border px-3 py-2 font-semibold ${["Débit", "Crédit", "Solde"].includes(h) ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.balance.map((b) => (
                <tr key={`${b.account}-${b.aux}`} className="border-b border-border">
                  <td className="border-r border-border px-3 py-1.5 font-mono">{b.account}</td>
                  <td className="border-r border-border px-3 py-1.5">{b.label}</td>
                  <td className="border-r border-border px-3 py-1.5 text-right font-mono">{eur(b.debit)}</td>
                  <td className="border-r border-border px-3 py-1.5 text-right font-mono">{eur(b.credit)}</td>
                  <td className={`px-3 py-1.5 text-right font-mono font-semibold ${b.solde < 0 ? "text-accent-strong" : ""}`}>{eur(b.solde) || "0,00"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
