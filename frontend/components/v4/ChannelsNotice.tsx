"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { type Channels, getChannels } from "@/lib/api-v4";

const KEY = "channels-notice-hidden-until";

// Shown until the mailbox, phone and messages are connected: once they are,
// customers' requests arrive in the quote on their own, with their source.
export default function ChannelsNotice({ compact = false }: { compact?: boolean }) {
  const [data, setData] = useState<Channels | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let until = 0;
    try {
      until = Number(window.localStorage.getItem(KEY) ?? 0);
    } catch {
      until = 0;
    }
    if (until > Date.now()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHidden(true);
      return;
    }
    getChannels().then(setData).catch(() => setData(null));
  }, []);

  if (hidden || !data || data.all_connected) return null;
  const missing = data.channels.filter((c) => !c.connected);
  const mail = missing.find((c) => c.key === "email");

  function hide() {
    try {
      window.localStorage.setItem(KEY, String(Date.now() + 7 * 86400000));
    } catch {
      /* the notice simply comes back next time */
    }
    setHidden(true);
  }

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-warning/40 bg-warning-soft px-4 py-2.5 text-[12.5px]">
        <span className="font-semibold text-text">{mail ? "Boîte mail non branchée" : `${missing.map((c) => c.label).join(", ")} non branché(s)`}</span>
        <span className="text-text-soft">
          {mail ? "Branchez-la pour que les demandes de vos clients arrivent ici toutes seules, avec l'e-mail d'origine cité." : "En attendant, notez les appels et messages reçus ci-dessous."}
        </span>
        {mail && <Link href={mail.href} className="font-semibold text-accent-strong hover:underline">Brancher ma boîte mail</Link>}
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-warning/40 bg-warning-soft p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[14.5px] font-semibold text-text">Branchez vos e-mails, téléphone et messages</p>
          <p className="mt-0.5 text-[12.5px] text-text-soft">
            Les demandes de vos clients arriveront d&apos;elles-mêmes dans vos devis, avec leur source (« E-mail du 11/11 à 17h de … »), et l&apos;IA vous préviendra de celles qui attendent une réponse.
          </p>
        </div>
        <button onClick={hide} className="shrink-0 text-[12px] text-text-faint hover:underline">Plus tard</button>
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {data.channels.map((c) => (
          <li key={c.key} className="rounded-xl border border-border bg-surface p-3">
            <p className="text-[13px] font-semibold">
              {c.label} <span className={`ml-1 text-[11.5px] ${c.connected ? "text-success" : "text-warning"}`}>{c.connected ? `branché${c.account ? ` (${c.account})` : ""}` : "non branché"}</span>
            </p>
            {!c.connected && (
              <>
                <p className="mt-1 text-[12px] text-text-soft">{c.why}</p>
                <p className="mt-1 text-[12px] text-text">{c.how}</p>
                <Link href={c.href} className="mt-1.5 inline-block text-[12.5px] font-semibold text-accent-strong hover:underline">
                  {c.key === "email" ? "Brancher ma boîte mail" : c.key === "phone" ? "Noter un appel" : "Déclarer l'outil"}
                </Link>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
