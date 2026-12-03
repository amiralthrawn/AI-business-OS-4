"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { setSessionToken } from "@/lib/api";
import { startGuestSession } from "@/lib/api-v4";

// V4 open access: no email, no password. Each visitor gets their own fresh
// company and goes straight to the configuration phase.
export default function StartPage() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    startGuestSession()
      .then((session) => {
        if (cancelled) return;
        setSessionToken(session.access_token, 30 * 24 * 3600);
        window.location.replace("/onboarding");
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Accès impossible."));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-bg p-6">
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-card">
        <div className="mx-auto mb-5 flex h-10 w-10 items-center justify-center rounded-xl bg-accent font-display text-[17px] font-semibold text-white">B</div>
        {error ? (
          <>
            <h1 className="font-display text-[22px] italic text-text">Accès indisponible</h1>
            <p className="mt-2 text-[13.5px] text-text-soft">{error}</p>
            <Link href="/login" className="mt-5 inline-block text-[13.5px] font-semibold text-accent hover:underline">Se connecter avec un compte</Link>
          </>
        ) : (
          <>
            <h1 className="font-display text-[22px] italic text-text">Préparation de votre espace…</h1>
            <p className="mt-2 text-[13.5px] text-text-soft">Aucun identifiant nécessaire : vous arrivez directement dans la configuration de votre entreprise.</p>
            <div className="mx-auto mt-6 h-1.5 w-40 overflow-hidden rounded-full bg-surface-sunken">
              <div className="h-full w-1/2 animate-pulse rounded-full bg-accent" />
            </div>
            <p className="mt-6 text-[12.5px] text-text-faint">
              <Link href="/login" className="hover:underline">J&apos;ai déjà un compte</Link>
              {" · "}
              <Link href="/signup" className="hover:underline">Créer un compte</Link>
            </p>
          </>
        )}
      </div>
    </main>
  );
}
