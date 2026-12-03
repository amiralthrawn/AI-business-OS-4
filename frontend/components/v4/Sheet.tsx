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

function link(template: string, row: Row) {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(row[k] ?? ""));
}

const TONES = { danger: "text-danger", warning: "text-warning", success: "text-success" } as const;

// A spreadsheet view: search, sortable columns, quick filters, totals,
// CSV export (Excel FR: ";" + BOM). Data is computed by the API.
export default function Sheet({
  rows,
  cols,
  filters = [],
  filename,
  empty = "Aucune ligne.",
  searchPlaceholder = "Rechercher dans le tableau…",
}: {
  rows: Row[];
  cols: Col[];
  filters?: Filter[];
  filename: string;
  empty?: string;
  searchPlaceholder?: string;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [active, setActive] = useState<Record<string, string | null>>({});
  const visible = cols.filter((c) => !c.hide);

  const shown = useMemo(() => {
    const needle = norm(q.trim());
    let out = rows.filter((r) => Object.entries(active).every(([field, v]) => !v || String(r[field]) === v));
    if (needle) out = out.filter((r) => norm(visible.map((c) => cellText(r[c.key], c.type)).join(" ")).includes(needle));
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
  }, [rows, q, sort, active, visible]);

  function exportCsv() {
    const esc = (s: string) => (/[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = [visible.map((c) => esc(c.label)).join(";"), ...shown.map((r) => visible.map((c) => esc(c.type === "money" || c.type === "number" ? (typeof r[c.key] === "number" ? String(r[c.key]).replace(".", ",") : "") : cellText(r[c.key], c.type))).join(";"))];
    const url = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${filename}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={searchPlaceholder}
          className="min-w-[220px] flex-1 rounded-xl border-[1.5px] border-border-strong bg-surface px-3.5 py-2 text-[13px] outline-none focus:border-accent"
        />
        {filters.map((f) => (
          <select
            key={f.key}
            value={active[f.field] ?? ""}
            onChange={(e) => setActive((a) => ({ ...a, [f.field]: e.target.value || null }))}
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
        <span className="text-[12px] text-text-faint">
          <span className="num">{shown.length}</span> ligne(s)
        </span>
        <button onClick={exportCsv} className="rounded-xl border-[1.5px] border-border-strong px-3 py-2 text-[12.5px] font-semibold hover:border-text-faint">
          Exporter (Excel)
        </button>
      </div>
      <div className="max-h-[68vh] overflow-auto rounded-xl border border-border bg-surface">
        <table className="w-full border-collapse text-[12.5px]">
          <thead className="sticky top-0 z-10 bg-surface-sunken">
            <tr>
              <th className="w-10 border-b border-r border-border px-2 py-2 text-right font-mono text-[11px] font-normal text-text-faint">#</th>
              {visible.map((c) => (
                <th
                  key={c.key}
                  onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: c.type === "money" || c.type === "number" ? -1 : 1 }))}
                  className={`cursor-pointer whitespace-nowrap border-b border-r border-border px-3 py-2 font-semibold text-text-soft select-none hover:text-text ${c.type === "money" || c.type === "number" || c.type === "pct" ? "text-right" : "text-left"}`}
                >
                  {c.label}
                  {sort?.key === c.key && <span className="ml-1 text-accent">{sort.dir === 1 ? "▲" : "▼"}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={visible.length + 1} className="px-4 py-10 text-center text-text-faint">
                  {empty}
                </td>
              </tr>
            )}
            {shown.map((r, i) => (
              <tr key={String(r.id ?? i)} className="hover:bg-accent-soft/40">
                <td className="border-b border-r border-border px-2 py-1.5 text-right font-mono text-[11px] text-text-faint">{i + 1}</td>
                {visible.map((c) => {
                  const text = cellText(r[c.key], c.type);
                  const right = c.type === "money" || c.type === "number" || c.type === "pct";
                  const tone = c.tone?.(r);
                  return (
                    <td
                      key={c.key}
                      className={`max-w-[340px] truncate border-b border-r border-border px-3 py-1.5 ${right || c.type === "mono" || c.type === "date" ? "font-mono" : ""} ${right ? "text-right" : ""} ${tone ? TONES[tone] : ""}`}
                      title={text}
                    >
                      {c.href && text ? (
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
                <td className="border-t border-r border-border px-2 py-2 text-right text-[11px] text-text-faint">Σ</td>
                {visible.map((c) => (
                  <td key={c.key} className={`border-t border-r border-border px-3 py-2 ${c.total ? "text-right font-mono" : ""}`}>
                    {c.total ? cellText(shown.reduce((s, r) => s + (typeof r[c.key] === "number" ? (r[c.key] as number) : 0), 0), c.type) : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
