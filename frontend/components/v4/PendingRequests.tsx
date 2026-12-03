"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { type CustomerRequest, getCustomerRequests } from "@/lib/api-v4";

const ICON: Record<string, string> = { email: "✉", phone: "☎", sms: "💬", whatsapp: "💬", website: "🌐", visit: "🏪", message: "💬" };
const ago = (h: number) => (h < 1 ? "moins d'1 h" : h < 24 ? `${Math.round(h)} h` : `${Math.floor(h / 24)} j`);

// The AI's warning: price requests customers sent that nobody has answered yet.
export default function PendingRequests({ items, limit = 5 }: { items?: CustomerRequest[]; limit?: number }) {
  const [loaded, setLoaded] = useState<CustomerRequest[] | null>(items ?? null);

  useEffect(() => {
    if (items) return;
    getCustomerRequests().then(setLoaded).catch(() => setLoaded([]));
  }, [items]);

  const list = items ?? loaded;
  if (!list || list.length === 0) return null;
  const late = list.filter((r) => r.age_hours >= 24).length;
  return (
    <section className="rounded-2xl border border-accent/40 bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[14.5px] font-semibold text-text">
          {list.length} demande(s) client en attente de devis
          {late > 0 && <span className="ml-2 rounded-full bg-warning-soft px-2 py-0.5 text-[11.5px] font-semibold text-warning">{late} depuis plus de 24 h</span>}
        </p>
        <Link href="/data/devis-assiste" className="text-[12.5px] font-semibold text-accent-strong hover:underline">Tout voir dans le devis</Link>
      </div>
      <p className="mt-0.5 text-[12px] text-text-soft">Repérées par l&apos;IA dans vos e-mails, appels et messages. Aucun devis n&apos;a encore été fait.</p>
      <ul className="mt-3 divide-y divide-border">
        {list.slice(0, limit).map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-[13px]">
                <span className="mr-1">{ICON[r.channel] ?? "•"}</span>
                <span className="font-semibold">{r.customer?.name}</span>
                <span className={`ml-2 text-[11.5px] ${r.age_hours >= 24 ? "font-semibold text-warning" : "text-text-faint"}`}>il y a {ago(r.age_hours)}</span>
              </p>
              <p className="text-[12px] text-text-soft">{r.source_label}</p>
              <p className="truncate text-[12px] text-text-faint">{r.excerpt}</p>
            </div>
            <Link href={`/data/devis-assiste?customer=${r.customer?.id}&request=${r.id}`} className="shrink-0 rounded-xl bg-text px-3.5 py-2 text-[12.5px] font-semibold text-surface">
              Préparer le devis
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
