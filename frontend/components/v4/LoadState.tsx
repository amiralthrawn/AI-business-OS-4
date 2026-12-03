"use client";

import { useEffect, useState } from "react";

// Loading with a time limit: past 20 s the person is told and can retry.
export function Loading({ onRetry }: { onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 20000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-surface py-12 text-[13px] text-text-soft">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-border-strong border-t-accent" />
      {slow ? (
        <>
          <span>Le chargement prend plus de temps que prévu.</span>
          <button onClick={onRetry} className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold hover:border-text-faint">Réessayer</button>
        </>
      ) : (
        <span>Chargement…</span>
      )}
    </div>
  );
}

export function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
  const busy = /429|503|502|504|trop de requêtes|indisponible/i.test(message);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
      <span className="flex-1">{busy ? "Le serveur est momentanément occupé ou en train de démarrer. Réessayez dans quelques secondes." : message}</span>
      <button onClick={onRetry} className="rounded-xl border-[1.5px] border-danger/40 bg-surface px-3 py-1.5 font-semibold text-danger">Réessayer</button>
    </div>
  );
}

