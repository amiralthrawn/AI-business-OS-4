"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Analysis,
  type CreatedQuote,
  type CustomerRequest,
  type ProductBrief,
  type Proposal,
  type Recommendation,
  type Row,
  analyzeMessages,
  analyzeRequest,
  createAssistedQuote,
  dismissCustomerRequest,
  getCustomerRequests,
  getSheet,
  lineProposal,
  noteCustomerRequest,
  recommendQuote,
  searchQuoteProducts,
} from "@/lib/api-v4";
import ChannelsNotice from "@/components/v4/ChannelsNotice";

const eur = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");
const ago = (h: number) => (h < 1 ? "il y a moins d'une heure" : h < 24 ? `il y a ${Math.round(h)} h` : `il y a ${Math.floor(h / 24)} j`);
const CHANNEL_ICON: Record<string, string> = { email: "✉", phone: "☎", sms: "💬", whatsapp: "💬", website: "🌐", visit: "🏪", message: "💬" };
const NOTE_CHANNELS = [
  { key: "phone", label: "Appel" },
  { key: "sms", label: "SMS" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "visit", label: "Au comptoir" },
  { key: "email", label: "E-mail (copié)" },
];
const STEPS = [
  { key: "client", label: "1. Client et demande" },
  { key: "lignes", label: "2. Produits" },
  { key: "prix", label: "3. Prix et marge" },
  { key: "envoi", label: "4. Création" },
] as const;
const TONE = { info: "border-border bg-surface", success: "border-success/30 bg-success-soft", warning: "border-warning/40 bg-warning-soft", danger: "border-danger/40 bg-danger-soft" } as const;

type Line = Proposal & { price: number | null; description: string; productId: string | null; ask: boolean };
const toLine = (p: Proposal): Line => ({ ...p, price: p.suggested_price, description: p.product?.name ?? p.query, productId: p.product?.id ?? null, ask: p.needs_price_request });

// Quote builder. The customer is chosen first: the price requests they sent
// (connected mailbox, calls and messages noted by the team) appear with their
// source, the AI reads them -- or the person builds the quote by hand -- and
// the AI recommends at every step.
export default function QuoteAssistant({ initialCustomer, initialRequest }: { initialCustomer?: string; initialRequest?: string }) {
  const [customers, setCustomers] = useState<Row[]>([]);
  const [customerId, setCustomerId] = useState(initialCustomer ?? "");
  const [newCustomer, setNewCustomer] = useState("");
  const [allPending, setAllPending] = useState<CustomerRequest[]>([]);
  const [requests, setRequests] = useState<CustomerRequest[]>([]);
  const [picked, setPicked] = useState<string[]>(initialRequest ? [initialRequest] : []);
  const [mode, setMode] = useState<"ai" | "manual">("ai");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [text, setText] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState({ channel: "phone", from_name: "", body: "" });
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<(ProductBrief & { sale_price: number | null })[]>([]);
  const [recs, setRecs] = useState<Recommendation[]>([]);
  const [launch, setLaunch] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedQuote | null>(null);
  const autoRead = useRef(Boolean(initialRequest));
  const cid = customerId && customerId !== "__new" ? customerId : null;

  useEffect(() => {
    getSheet("customers").then(setCustomers).catch(() => setCustomers([]));
    getCustomerRequests().then(setAllPending).catch(() => setAllPending([]));
  }, []);

  // The customer's requests (pending first, then the ones already quoted).
  useEffect(() => {
    if (!cid) return;
    let live = true;
    getCustomerRequests(cid, true)
      .then((rs) => {
        if (!live) return;
        setRequests(rs);
        setPicked((p) => (p.length ? p.filter((id) => rs.some((r) => r.id === id)) : rs.filter((r) => !r.treated).slice(0, 1).map((r) => r.id)));
      })
      .catch(() => live && setRequests([]));
    return () => {
      live = false;
    };
  }, [cid]);

  // AI recommendations, refreshed as the quote takes shape.
  useEffect(() => {
    const t = setTimeout(() => {
      recommendQuote({
        customer_id: cid,
        lines: lines.map((l) => ({ product_id: l.productId, description: l.description, quantity: l.quantity, unit_price: l.price })),
        source_communication_ids: picked,
      })
        .then(setRecs)
        .catch(() => setRecs([]));
    }, 450);
    return () => clearTimeout(t);
  }, [cid, lines, picked]);

  // Manual mode: product search.
  useEffect(() => {
    if (mode !== "manual") return;
    const t = setTimeout(() => {
      searchQuoteProducts(search).then(setResults).catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [search, mode]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  }

  const readRequests = (ids: string[]) =>
    run("analyze", async () => {
      const a = await analyzeMessages(ids);
      setAnalysis(a);
      setLines(a.items.map(toLine));
      setMode("ai");
    });

  const readText = () =>
    run("analyze", async () => {
      const a = await analyzeRequest(text);
      setAnalysis(a);
      setLines(a.items.map(toLine));
      const hit = customers.find((c) => text.toLowerCase().includes(String(c.name).toLowerCase().split(" ")[0]));
      if (hit && !customerId) setCustomerId(String(hit.id));
    });

  // Opened from "Préparer le devis" on a request: read it straight away.
  useEffect(() => {
    if (autoRead.current && picked.length && requests.some((r) => picked.includes(r.id))) {
      autoRead.current = false;
      void readRequests(picked);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests]);

  const addProduct = (productId: string | null, description?: string) =>
    run("line", async () => {
      const p = await lineProposal({ product_id: productId, description: description ?? null, quantity: 1 });
      setLines((ls) => [...ls, { ...toLine(p), price: p.suggested_price }]);
      setSearch("");
    });

  const saveNote = () =>
    run("note", async () => {
      if (!cid) return;
      const r = await noteCustomerRequest({ customer_id: cid, channel: note.channel, body: note.body, from_name: note.from_name || null });
      setRequests((rs) => [r, ...rs]);
      setPicked((p) => [...p, r.id]);
      setNote({ channel: note.channel, from_name: "", body: "" });
      setNoteOpen(false);
    });

  function update(i: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  const totals = useMemo(() => {
    const ht = lines.reduce((s, l) => s + (l.price ?? 0) * l.quantity, 0);
    const cost = lines.reduce((s, l) => s + (l.unit_cost ?? 0) * l.quantity, 0);
    return { ht, cost, margin: ht - cost, rate: ht ? (ht - cost) / ht : 0, missing: lines.filter((l) => l.price === null).length };
  }, [lines]);

  const create = () =>
    run("create", async () => {
      const sources = requests.filter((r) => picked.includes(r.id));
      const requestText = sources.length ? sources.map((r) => `${r.source_label} :\n${r.body ?? r.excerpt}`).join("\n\n") : text || null;
      setCreated(
        await createAssistedQuote({
          customer_id: cid,
          new_customer_name: cid ? null : newCustomer || null,
          request_text: requestText,
          launch_price_requests: launch,
          source_communication_ids: picked,
          assisted: mode === "ai",
          items: lines.map((l) => ({ quantity: l.quantity, description: l.description.slice(0, 255), product_id: l.productId, unit_price: l.price, unit_cost: l.unit_cost, brand: l.brand, needs_price_request: l.ask })),
        }),
      );
      getCustomerRequests().then(setAllPending).catch(() => undefined);
    });

  function reset() {
    setCreated(null);
    setAnalysis(null);
    setText("");
    setLines([]);
    setPicked([]);
    if (cid) getCustomerRequests(cid, true).then(setRequests).catch(() => undefined);
  }

  if (created) {
    return (
      <div className="space-y-5">
        <div className="rounded-2xl border border-success/30 bg-success-soft p-6">
          <p className="text-[16px] font-semibold text-success">Devis {created.quote.number} créé en brouillon</p>
          <p className="mt-1 text-[13px] text-text-soft">
            La demande client {created.request.number} est rattachée{picked.length ? ", avec le ou les messages d'origine" : ""}.{" "}
            {created.purchase_request ? `Demande d'achat ${created.purchase_request.number} ouverte pour les prix manquants.` : "Aucun prix à demander aux fournisseurs."}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href={`/documents/${created.quote.id}`} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface">Ouvrir le devis</Link>
            {created.purchase_request && <Link href={`/documents/${created.purchase_request.id}`} className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold">Suivre les demandes de prix</Link>}
            <Link href="/communications" className="rounded-xl border-[1.5px] border-border-strong px-4 py-2.5 text-[13.5px] font-semibold">E-mails préparés</Link>
            <button onClick={reset} className="rounded-xl px-4 py-2.5 text-[13.5px] font-semibold text-accent">Nouveau devis</button>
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

  const customer = customers.find((x) => String(x.id) === customerId);
  const otherPending = allPending.filter((r) => r.customer?.id !== customerId);

  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
      <div className="min-w-0 space-y-6">
        <ChannelsNotice compact />

        {/* 1. Client */}
        <section className="rounded-2xl border border-border bg-surface p-5">
          <p className="text-[12px] font-bold uppercase tracking-wide text-text-faint">1. Client</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select value={customerId} onChange={(e) => { setCustomerId(e.target.value); setPicked([]); setRequests([]); setAnalysis(null); }} className="min-w-[260px] flex-1 rounded-xl border-[1.5px] border-border-strong px-3 py-2.5 text-[13.5px]">
              <option value="">Choisir le client…</option>
              {customers.map((c) => {
                const n = allPending.filter((r) => r.customer?.id === String(c.id)).length;
                return <option key={String(c.id)} value={String(c.id)}>{String(c.name)}{n ? ` · ${n} demande(s) en attente` : ""}</option>;
              })}
              <option value="__new">Nouveau client…</option>
            </select>
            {customer && (
              <span className="text-[12px] text-text-soft">
                {String(customer.payment_terms ?? "Conditions non renseignées")} · encours {eur(customer.outstanding as number)}
                {customer.over_limit ? <span className="ml-1 font-semibold text-danger">plafond dépassé</span> : null}
              </span>
            )}
          </div>
          {customerId === "__new" && <input value={newCustomer} onChange={(e) => setNewCustomer(e.target.value)} placeholder="Nom du nouveau client" className="mt-2 w-full rounded-xl border-[1.5px] border-border-strong px-3 py-2.5 text-[13px]" />}

          {!customerId && otherPending.length > 0 && (
            <div className="mt-4">
              <p className="text-[13px] font-semibold">Demandes reçues en attente de devis</p>
              <ul className="mt-2 space-y-2">
                {otherPending.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <button onClick={() => { autoRead.current = true; setPicked([r.id]); setCustomerId(r.customer!.id); }} className="w-full rounded-xl border border-border px-3.5 py-2.5 text-left hover:border-accent">
                      <span className="text-[13px] font-semibold">{CHANNEL_ICON[r.channel] ?? "•"} {r.customer?.name}</span>
                      <span className={`ml-2 text-[11.5px] ${r.age_hours >= 24 ? "font-semibold text-warning" : "text-text-faint"}`}>{ago(r.age_hours)}</span>
                      <span className="block text-[12px] text-text-soft">{r.source_label}</span>
                      <span className="block truncate text-[12px] text-text-faint">{r.excerpt}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {customerId && customerId !== "__new" && (
            <div className="mt-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-semibold">Ses demandes reçues</p>
                <button onClick={() => setNoteOpen((o) => !o)} className="text-[12.5px] font-semibold text-accent hover:underline">+ Noter une demande reçue par téléphone ou message</button>
              </div>
              {noteOpen && (
                <div id="noter" className="space-y-2 rounded-xl border border-accent/40 bg-accent-soft p-3.5">
                  <div className="flex flex-wrap gap-2">
                    <select value={note.channel} onChange={(e) => setNote({ ...note, channel: e.target.value })} className="rounded-lg border border-border bg-surface px-2 py-1.5 text-[12.5px]">
                      {NOTE_CHANNELS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                    <input value={note.from_name} onChange={(e) => setNote({ ...note, from_name: e.target.value })} placeholder="De la part de (facultatif)" className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-[12.5px]" />
                  </div>
                  <textarea value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} rows={3} placeholder="Ex. : Sophie veut 50 boîtes de chevilles Fischer SX 10x50 pour lundi, rappeler avec un prix." className="w-full rounded-lg border border-border bg-surface p-2 text-[13px]" />
                  <button onClick={saveNote} disabled={!note.body.trim() || busy !== null} className="rounded-lg bg-text px-3 py-1.5 text-[12.5px] font-semibold text-surface disabled:opacity-50">{busy === "note" ? "Enregistrement…" : "Enregistrer la demande"}</button>
                  <p className="text-[11.5px] text-text-soft">Elle est datée de maintenant et rattachée au client : elle apparaîtra comme source dans le devis.</p>
                </div>
              )}
              {requests.length === 0 ? (
                <p className="text-[12.5px] text-text-faint">Aucune demande de prix trouvée dans ses e-mails et messages des 60 derniers jours.</p>
              ) : (
                <ul className="space-y-2">
                  {requests.map((r) => (
                    <li key={r.id} className={`rounded-xl border px-3.5 py-2.5 ${picked.includes(r.id) ? "border-accent bg-accent-soft/50" : "border-border"} ${r.treated ? "opacity-60" : ""}`}>
                      <label className="flex cursor-pointer gap-2.5">
                        <input type="checkbox" disabled={!!r.treated} checked={picked.includes(r.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))} className="mt-1" />
                        <span className="min-w-0 flex-1">
                          <span className="text-[13px] font-semibold">{CHANNEL_ICON[r.channel] ?? "•"} {r.source_label}</span>
                          {!r.treated && <span className={`ml-2 text-[11.5px] ${r.age_hours >= 24 ? "font-semibold text-warning" : "text-text-faint"}`}>{ago(r.age_hours)}</span>}
                          {r.subject && <span className="block text-[12px] text-text-soft">Objet : {r.subject}</span>}
                          <span className="mt-1 block whitespace-pre-line text-[12.5px] text-text">{r.body ?? r.excerpt}</span>
                          {r.treated && (
                            <span className="mt-1 block text-[12px]">
                              Déjà traitée : <Link href={`/documents/${r.treated.id}`} className="font-semibold text-accent hover:underline">{r.treated.number}</Link>
                            </span>
                          )}
                        </span>
                      </label>
                      {!r.treated && (
                        <button onClick={() => run("dismiss", async () => { await dismissCustomerRequest(r.id); setRequests((rs) => rs.filter((x) => x.id !== r.id)); setPicked((p) => p.filter((x) => x !== r.id)); })} className="mt-1 text-[11.5px] text-text-faint hover:underline">
                          Ce n&apos;est pas une demande de prix
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        {/* 2. Mode */}
        <section className="rounded-2xl border border-border bg-surface p-5">
          <p className="text-[12px] font-bold uppercase tracking-wide text-text-faint">2. Produits</p>
          <div className="mt-2 inline-flex rounded-xl border border-border p-1">
            {(["ai", "manual"] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)} className={`rounded-lg px-3.5 py-1.5 text-[13px] font-semibold ${mode === m ? "bg-text text-surface" : "text-text-soft"}`}>
                {m === "ai" ? "L'IA lit la demande" : "Je saisis moi-même"}
              </button>
            ))}
          </div>
          {mode === "ai" ? (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={() => readRequests(picked)} disabled={!picked.length || busy !== null} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface disabled:opacity-50">
                  {busy === "analyze" ? "Lecture en cours…" : picked.length > 1 ? `Lire les ${picked.length} demandes` : "Lire la demande sélectionnée"}
                </button>
                <button onClick={() => setPasteOpen((o) => !o)} className="text-[12.5px] font-semibold text-accent hover:underline">ou coller un texte</button>
              </div>
              {pasteOpen && (
                <div>
                  <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder="Collez ici une demande qui n'est pas dans vos messages…" className="w-full rounded-xl border-[1.5px] border-border-strong p-3 text-[13.5px] outline-none focus:border-accent" />
                  <button onClick={readText} disabled={!text.trim() || busy !== null} className="mt-2 rounded-xl border-[1.5px] border-border-strong px-4 py-2 text-[13px] font-semibold disabled:opacity-50">Analyser le texte</button>
                </div>
              )}
              {analysis && (
                <p className="rounded-xl bg-accent-soft px-4 py-3 text-[13px] text-text">
                  <span className="font-semibold text-accent-strong">{analysis.reader === "ia" ? "Lu par l'IA" : "Lu automatiquement"} : </span>
                  {analysis.summary}
                </p>
              )}
            </div>
          ) : (
            <div className="mt-3">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Référence, marque ou nom du produit…" className="w-full rounded-xl border-[1.5px] border-border-strong px-3 py-2.5 text-[13.5px]" />
              <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">
                {results.map((p) => (
                  <li key={p.id}>
                    <button onClick={() => addProduct(p.id)} disabled={busy !== null} className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left text-[13px] hover:bg-surface-sunken">
                      <span>{p.name} <span className="font-mono text-[11.5px] text-text-faint">{p.sku}</span></span>
                      <span className="font-mono text-[12px] text-text-soft">{eur(p.sale_price)}</span>
                    </button>
                  </li>
                ))}
                {search.trim() && (
                  <li>
                    <button onClick={() => addProduct(null, search.trim())} disabled={busy !== null} className="w-full rounded-lg px-3 py-1.5 text-left text-[13px] text-accent hover:bg-surface-sunken">
                      + Ajouter « {search.trim()} » (produit hors base)
                    </button>
                  </li>
                )}
              </ul>
            </div>
          )}
        </section>

        {error && <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      </div>

      {/* Recommendations, at each step */}
      <aside className="xl:sticky xl:top-4 xl:self-start">
        <div className="rounded-2xl border border-border bg-surface-alt p-4">
          <p className="text-[12px] font-bold uppercase tracking-wide text-text-faint">Recommandations de l&apos;IA</p>
          <div className="mt-3 space-y-4">
            {STEPS.map((s) => {
              const mine = recs.filter((r) => r.step === s.key);
              if (!mine.length) return null;
              return (
                <div key={s.key}>
                  <p className="text-[12px] font-semibold text-text-soft">{s.label}</p>
                  <ul className="mt-1.5 space-y-1.5">
                    {mine.map((r, i) => (
                      <li key={i} className={`rounded-lg border px-3 py-2 text-[12.5px] ${TONE[r.level]}`}>{r.text}</li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {recs.length === 0 && <p className="text-[12.5px] text-text-faint">Choisissez un client pour commencer.</p>}
          </div>
        </div>
      </aside>
      </div>
        {/* 3. Lines */}
        {lines.length > 0 && (
          <div className="space-y-4">
            <div className="overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full min-w-[1200px] border-collapse text-[12.5px]">
                <thead className="bg-surface-sunken text-left text-text-soft">
                  <tr>
                    {["Demandé (source)", "Produit retenu", "Qté", "Coût d'achat", "Marge", "Prix HT", "Total HT", "Stock", "Distributeurs de la marque", "Prix fournisseur", ""].map((h, i) => (
                      <th key={i} className="border-b border-r border-border px-3 py-2 font-semibold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i} className="align-top">
                      <td className="w-[260px] min-w-[220px] border-b border-r border-border px-3 py-2 text-text-soft">
                        {l.source ? (
                          <>
                            <span title={l.source.label} className="block text-[11.5px] font-semibold text-accent-strong">{l.source.label}</span>
                            {l.source.quote && <span className="mt-0.5 block italic">« {l.source.quote} »</span>}
                          </>
                        ) : analysis && mode === "ai" && l.query !== l.product?.name ? (
                          <span>{l.query}<span className="block text-[11px] text-text-faint">Texte collé</span></span>
                        ) : (
                          <span className="text-[11.5px] text-text-faint">Saisie manuelle</span>
                        )}
                      </td>
                      <td className="border-b border-r border-border px-3 py-2">
                        {l.product ? (
                          <select value={l.productId ?? ""} onChange={(e) => { const alt = [l.product!, ...l.alternatives].find((p) => p.id === e.target.value); update(i, { productId: e.target.value || null, description: alt?.name ?? l.query }); }} className="w-full min-w-[240px] max-w-[300px] rounded-lg border border-border px-2 py-1">
                            {[l.product, ...l.alternatives].map((p) => (
                              <option key={p.id} value={p.id}>{p.name}{p.sku ? ` (${p.sku})` : ""}</option>
                            ))}
                            <option value="">Autre produit (nouveau)</option>
                          </select>
                        ) : (
                          <input value={l.description} onChange={(e) => update(i, { description: e.target.value })} className="w-full rounded-lg border border-warning/50 px-2 py-1" />
                        )}
                        {!l.product && <span className="mt-1 block text-[11.5px] text-warning">Absent de la base : sera créé{l.brand ? ` (marque ${l.brand})` : ""}</span>}
                        {recs.filter((r) => r.line === i && r.level !== "success").map((r, k) => (
                          <span key={k} className={`mt-1 block text-[11.5px] ${r.level === "danger" ? "text-danger" : r.level === "warning" ? "text-warning" : "text-text-soft"}`}>IA : {r.text.replace(/^[^:]+ : /, "")}</span>
                        ))}
                      </td>
                      <td className="border-b border-r border-border px-3 py-2">
                        <input type="number" min={0} value={l.quantity} onChange={(e) => update(i, { quantity: Number(e.target.value) })} className="w-20 rounded-lg border border-border px-2 py-1 text-right font-mono" />
                      </td>
                      <td className="border-b border-r border-border px-3 py-2 font-mono">
                        {eur(l.unit_cost)}
                        <span className="block font-sans text-[11px] text-text-faint">{l.cost_label}</span>
                      </td>
                      <td className="border-b border-r border-border px-3 py-2 font-mono">{l.price !== null && l.unit_cost ? `${Math.round(((l.price - l.unit_cost) / l.price) * 100)} %` : "—"}</td>
                      <td className="border-b border-r border-border px-3 py-2">
                        <input type="number" min={0} step="0.01" value={l.price ?? ""} placeholder="à chiffrer" onChange={(e) => update(i, { price: e.target.value === "" ? null : Number(e.target.value) })} className="w-24 rounded-lg border border-border px-2 py-1 text-right font-mono" />
                        {l.suggested_price !== null && l.price !== l.suggested_price && (
                          <button onClick={() => update(i, { price: l.suggested_price })} className="mt-1 block text-[11px] text-accent hover:underline">Conseillé : {eur(l.suggested_price)}</button>
                        )}
                      </td>
                      <td className="border-b border-r border-border px-3 py-2 text-right font-mono">{l.price !== null ? eur(l.price * l.quantity) : "—"}</td>
                      <td className="border-b border-r border-border px-3 py-2 text-[12px]">
                        <span className={l.stock.physical >= l.quantity ? "text-success" : "text-text-soft"}>Dépôt : {l.stock.physical}</span>
                        <span className="block text-text-faint">Fournisseurs : {l.stock.supplier}</span>
                      </td>
                      <td className="border-b border-r border-border px-3 py-2 text-[12px]">
                        {l.distributors.length ? l.distributors.map((d) => <span key={d.id} className="block">{d.name}{d.official ? "" : " (revendeur)"}</span>) : <span className="text-warning">{l.brand ? `Aucun distributeur ${l.brand} : l'IA sourcera` : "Marque inconnue"}</span>}
                      </td>
                      <td className="border-b border-r border-border px-3 py-2">
                        <label className="flex items-center gap-1.5 text-[12px]">
                          <input type="checkbox" checked={l.ask} onChange={(e) => update(i, { ask: e.target.checked })} /> Demander
                        </label>
                      </td>
                      <td className="border-b border-border px-2 py-2">
                        <button onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} title="Retirer la ligne" className="text-text-faint hover:text-danger">✕</button>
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
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[12.5px]">
                  <input type="checkbox" checked={launch} onChange={(e) => setLaunch(e.target.checked)} /> Envoyer les demandes de prix aux distributeurs (brouillons à valider)
                </label>
                <button onClick={create} disabled={busy !== null || lines.length === 0 || !customerId || (customerId === "__new" && !newCustomer.trim())} className="rounded-xl bg-text px-4 py-2.5 text-[13.5px] font-semibold text-surface disabled:opacity-50">
                  {busy === "create" ? "Création…" : "Créer le devis"}
                </button>
              </div>
            </div>
          </div>
        )}
    </div>
  );
}
