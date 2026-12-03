"use client";

import { useState } from "react";
import Sheet from "@/components/v4/Sheet";
import { type HistoryAnswer, askHistory } from "@/lib/api-v4";

const SUGGESTIONS = [
  "Combien a-t-on facturé à BTP Rénov cette année ?",
  "Quels sont nos 3 plus gros clients ?",
  "Combien de chevilles Fischer avons-nous vendues ?",
  "Combien avons-nous acheté à Distrifix ?",
];

// "Demande d'historique": the company questions its own history in plain
// French. Shown on Demander à l'IA; the full export lives in Comptabilité → Exports.
export default function HistoryView() {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<HistoryAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(q: string) {
    if (!q.trim()) return;
    setQuestion(q);
    setBusy(true);
    setError(null);
    try {
      setAnswer(await askHistory(q));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="historique" className="scroll-mt-24">
      <div className="space-y-4">
        <div className="rounded-2xl border border-border bg-surface p-5">
          <p className="text-[14.5px] font-semibold">Interroger l&apos;historique</p>
          <p className="mt-1 text-[12.5px] text-text-soft">Posez une question en français sur vos ventes, achats, clients, fournisseurs ou produits. La réponse s&apos;appuie uniquement sur vos données.</p>
          <form onSubmit={(e) => { e.preventDefault(); ask(question); }} className="mt-3 flex gap-2">
            <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ex. : combien a-t-on vendu à la Mairie de Saint-Cloud ?" className="flex-1 rounded-xl border-[1.5px] border-border-strong px-3.5 py-2.5 text-[13.5px] outline-none focus:border-accent" />
            <button disabled={busy} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface disabled:opacity-50">{busy ? "…" : "Demander"}</button>
          </form>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {SUGGESTIONS.map((s) => (
              <button key={s} onClick={() => ask(s)} className="rounded-full bg-surface-sunken px-3 py-1 text-[12px] text-text-soft hover:text-text">{s}</button>
            ))}
          </div>
        </div>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        {answer && (
          <div className="space-y-3">
            <div className="rounded-2xl border border-accent/30 bg-accent-soft p-5">
              <p className="text-[11px] font-bold uppercase tracking-wide text-accent-strong">{answer.mode === "ia" ? "Réponse de l'IA (sur vos données)" : "Réponse calculée sur vos données"}</p>
              <p className="mt-1.5 whitespace-pre-line text-[14px] text-text">{answer.answer}</p>
            </div>
            {answer.matches.length > 0 && (
              <Sheet
                rows={answer.matches}
                filename="historique-recherche"
                cols={[
                  { key: "number", label: "N°", type: "mono", href: "/documents/{id}" }, { key: "type", label: "Type" }, { key: "status_label", label: "Statut" },
                  { key: "date", label: "Date", type: "date" }, { key: "party", label: "Tiers" }, { key: "total_ht", label: "Total HT", type: "money", total: true },
                ]}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
