"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { Row } from "@/lib/api-v4";

export type ColType = "text" | "money" | "number" | "date" | "pct" | "bool" | "status" | "mono";
export type Col = {
  key: string;
  label: string;
  type?: ColType;
  total?: boolean;
  // Link target built from a row field: "/documents/{id}" -> row.id.
  href?: string;
  tone?: (row: Row) => "danger" | "warning" | "success" | null;
  hide?: boolean;
  // Not shown until the person adds it from "Colonnes".
  optional?: boolean;
};
export type Filter = { key: string; label: string; field: string; values: string[] };

const money = (n: number) => n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function cellText(value: Row[string], type: ColType = "text"): string {
  if (value === null || value === undefined || value === "") return "";
  if (type === "money" && typeof value === "number") return money(value);
  if (type === "number" && typeof value === "number") return value.toLocaleString("fr-FR");
  if (type === "pct" && typeof value === "number") return `${(value * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
  if (type === "date" && typeof value === "string") return new Date(value).toLocaleDateString("fr-FR");
  if (type === "bool") return value ? "Oui" : "Non";
  return String(value);
}

// Empty when a field the template needs is missing (the cell is then plain text).
function link(template: string, row: Row) {
  let missing = false;
  const out = template.replace(/\{(\w+)\}/g, (_, k) => {
    const v = row[k];
    if (v === null || v === undefined || v === "") missing = true;
    return String(v ?? "");
  });
  return missing ? "" : out;
}

const TONES = { danger: "text-danger", warning: "text-warning", success: "text-success" } as const;

// A spreadsheet view: search, quick filters and toggles, sortable columns,
// chosen columns (a few by default), 50 rows per page, the first column
// frozen, totals, CSV export (Excel FR: ";" + BOM). Data is computed by the API.
export type Toggle = { key: string; label: string; test: (row: Row) => boolean; on?: boolean };

const PAGE = 50;

export default function Sheet({
  rows,
  cols,
  filters = [],
  toggles = [],
  filename,
  empty = "Aucune ligne.",
  searchPlaceholder = "Rechercher dans le tableau…",
  pageSize = PAGE,
}: {
  rows: Row[];
  cols: Col[];
  filters?: Filter[];
  toggles?: Toggle[];
  filename: string;
  empty?: React.ReactNode;
  searchPlaceholder?: string;
  pageSize?: number;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [active, setActive] = useState<Record<string, string | null>>({});
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(toggles.map((t) => [t.key, !!t.on])));
  const [page, setPage] = useState(0);
  const [picking, setPicking] = useState(false);
  const storeKey = `sheet-cols-${filename}`;
  const [chosen, setChosen] = useState<string[]>(() => {
    try {
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(storeKey) : null;
      if (saved) return JSON.parse(saved);
    } catch {
      /* default columns */
    }
    return cols.filter((c) => !c.hide && !c.optional).map((c) => c.key);
  });
  const visible = cols.filter((c) => chosen.includes(c.key));

  function choose(key: string, show: boolean) {
    const next = show ? cols.map((c) => c.key).filter((k) => k === key || chosen.includes(k)) : chosen.filter((k) => k !== key);
    setChosen(next);
    try {
      window.localStorage.setItem(storeKey, JSON.stringify(next));
    } catch {
      /* kept for this visit only */
    }
  }

  const shown = useMemo(() => {
    const needle = norm(q.trim());
    let out = rows.filter((r) => Object.entries(active).every(([field, v]) => !v || String(r[field]) === v));
    for (const t of toggles) if (on[t.key]) out = out.filter(t.test);
    if (needle) out = out.filter((r) => norm(cols.map((c) => cellText(r[c.key], c.type)).join(" ")).includes(needle));
    if (sort) {
      out = [...out].sort((a, b) => {
        const x = a[sort.key];
        const y = b[sort.key];
        if (x === y) return 0;
        if (x === null || x === undefined || x === "") return 1;
        if (y === null || y === undefined || y === "") return -1;
        return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "fr")) * sort.dir;
      });
    }
    return out;
  }, [rows, q, sort, active, on, toggles, cols]);

  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const current = Math.min(page, pages - 1);
  const slice = shown.slice(current * pageSize, current * pageSize + pageSize);

  function exportCsv() {
    const esc = (s: string) => (/[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = [visible.map((c) => esc(c.label)).join(";"), ...shown.map((r) => visible.map((c) => esc(c.type === "money" || c.type === "number" ? (typeof r[c.key] === "number" ? String(r[c.key]).replace(".", ",") : "") : cellText(r[c.key], c.type))).join(";"))];
    const url = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${filename}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const reset = () => setPage(0);
  const hidden = rows.length - shown.length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => { setQ(e.target.value); reset(); }}
          placeholder={searchPlaceholder}
          className="min-w-[220px] flex-1 rounded-xl border-[1.5px] border-border-strong bg-surface px-3.5 py-2 text-[13px] outline-none focus:border-accent"
        />
        {filters.map((f) => (
          <select
            key={f.key}
            value={active[f.field] ?? ""}
            onChange={(e) => { setActive((a) => ({ ...a, [f.field]: e.target.value || null })); reset(); }}
            className="rounded-xl border-[1.5px] border-border-strong bg-surface px-3 py-2 text-[13px]"
          >
            <option value="">{f.label} : tous</option>
            {f.values.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        ))}
        <div className="relative">
          <button onClick={() => setPicking((p) => !p)} className="rounded-xl border-[1.5px] border-border-strong px-3 py-2 text-[12.5px] font-semibold hover:border-text-faint">
            Colonnes ({visible.length}/{cols.length})
          </button>
          {picking && (
            <div className="absolute right-0 z-20 mt-1 max-h-80 w-64 overflow-y-auto rounded-xl border border-border bg-surface p-2 shadow-card">
              {cols.map((c) => (
                <label key={c.key} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[12.5px] hover:bg-surface-sunken">
                  <input type="checkbox" checked={chosen.includes(c.key)} disabled={chosen.length === 1 && chosen.includes(c.key)} onChange={(e) => choose(c.key, e.target.checked)} />
                  {c.label}
                </label>
              ))}
            </div>
          )}
        </div>
        <button onClick={exportCsv} className="rounded-xl border-[1.5px] border-border-strong px-3 py-2 text-[12.5px] font-semibold hover:border-text-faint">
          Exporter (Excel)
        </button>
      </div>
      {toggles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {toggles.map((t) => (
            <button
              key={t.key}
              onClick={() => { setOn((o) => ({ ...o, [t.key]: !o[t.key] })); reset(); }}
              className={`rounded-full px-3 py-1 text-[12px] font-semibold ${on[t.key] ? "bg-accent text-white" : "bg-surface-sunken text-text-soft hover:text-text"}`}
            >
              {on[t.key] ? "✓ " : ""}{t.label}
            </button>
          ))}
          <span className="ml-1 text-[12px] text-text-faint">
            <span className="num">{shown.length}</span> ligne(s){hidden > 0 ? ` sur ${rows.length}` : ""}
          </span>
        </div>
      )}
      <div className="max-h-[68vh] overflow-auto rounded-xl border border-border bg-surface">
        <table className="w-full border-collapse text-[12.5px]">
          <thead className="sticky top-0 z-10 bg-surface-sunken">
            <tr>
              <th className="sticky left-0 z-20 w-10 border-b border-r border-border bg-surface-sunken px-2 py-2 text-right font-mono text-[11px] font-normal text-text-faint">#</th>
              {visible.map((c, ci) => (
                <th
                  key={c.key}
                  onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: c.type === "money" || c.type === "number" ? -1 : 1 }))}
                  className={`cursor-pointer whitespace-nowrap border-b border-r border-border px-3 py-2 font-semibold text-text-soft select-none hover:text-text ${c.type === "money" || c.type === "number" || c.type === "pct" ? "text-right" : "text-left"} ${ci === 0 ? "sticky left-10 z-20 bg-surface-sunken" : ""}`}
                >
                  {c.label}
                  <span className={`ml-1 ${sort?.key === c.key ? "text-accent" : "text-text-faint/50"}`}>{sort?.key === c.key ? (sort.dir === 1 ? "▲" : "▼") : "↕"}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={visible.length + 1} className="px-4 py-10 text-center text-text-faint">
                  {rows.length > 0 ? "Aucune ligne ne correspond à la recherche ou aux filtres." : empty}
                </td>
              </tr>
            )}
            {slice.map((r, i) => (
              <tr key={String(r.id ?? i)} className="group hover:bg-accent-soft/40">
                <td className="sticky left-0 z-[1] border-b border-r border-border bg-surface px-2 py-1.5 text-right font-mono text-[11px] text-text-faint group-hover:bg-accent-soft">{current * pageSize + i + 1}</td>
                {visible.map((c, ci) => {
                  const text = cellText(r[c.key], c.type);
                  const right = c.type === "money" || c.type === "number" || c.type === "pct";
                  const tone = c.tone?.(r);
                  return (
                    <td
                      key={c.key}
                      className={`max-w-[340px] truncate border-b border-r border-border px-3 py-1.5 ${right || c.type === "mono" || c.type === "date" ? "font-mono" : ""} ${right ? "text-right" : ""} ${tone ? TONES[tone] : ""} ${ci === 0 ? "sticky left-10 z-[1] bg-surface group-hover:bg-accent-soft" : ""}`}
                      title={text}
                    >
                      {c.href && text && link(c.href, r) ? (
                        <Link href={link(c.href, r)} className="font-medium text-accent-strong hover:underline">
                          {text}
                        </Link>
                      ) : (
                        text || <span className="text-text-faint">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {visible.some((c) => c.total) && shown.length > 0 && (
            <tfoot className="sticky bottom-0 bg-surface-sunken font-semibold">
              <tr>
                <td className="sticky left-0 border-t border-r border-border bg-surface-sunken px-2 py-2 text-right text-[11px] text-text-faint">Σ</td>
                {visible.map((c, ci) => (
                  <td key={c.key} className={`border-t border-r border-border px-3 py-2 ${c.total ? "text-right font-mono" : ""} ${ci === 0 ? "sticky left-10 bg-surface-sunken" : ""}`}>
                    {c.total ? cellText(shown.reduce((s, r) => s + (typeof r[c.key] === "number" ? (r[c.key] as number) : 0), 0), c.type) : ci === 0 ? `Total (${shown.length})` : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-[12.5px]">
          <span className="text-text-faint">
            Lignes {current * pageSize + 1} à {Math.min(shown.length, (current + 1) * pageSize)} sur {shown.length}
          </span>
          <button onClick={() => setPage(0)} disabled={current === 0} className="rounded-lg border border-border px-2 py-1 disabled:opacity-40">«</button>
          <button onClick={() => setPage(current - 1)} disabled={current === 0} className="rounded-lg border border-border px-2.5 py-1 disabled:opacity-40">Précédent</button>
          <span className="font-mono">{current + 1} / {pages}</span>
          <button onClick={() => setPage(current + 1)} disabled={current >= pages - 1} className="rounded-lg border border-border px-2.5 py-1 disabled:opacity-40">Suivant</button>
          <button onClick={() => setPage(pages - 1)} disabled={current >= pages - 1} className="rounded-lg border border-border px-2 py-1 disabled:opacity-40">»</button>
        </div>
      )}
    </div>
  );
}
