// V4 API client: Données workspace (spreadsheet views, accounting, export,
// history), trade engine (quote assistant, purchasing agent, brands,
// product sheets, supplier stock lists, online shop) and open access.
import { API_URL, apiFetch, errorText } from "@/lib/api";

export async function v4<T = unknown>(path: string, method = "GET", body?: unknown, raw = false): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`, {
    method,
    headers: raw ? { "Content-Type": "text/csv" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : raw ? String(body) : JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(errorText(err?.detail, `Échec (${res.status})`));
  }
  return res.json();
}

/** Downloads a file served by the API (the session token is sent). */
export async function downloadFile(path: string, filename: string) {
  const res = await apiFetch(`${API_URL}${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Téléchargement impossible (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export type FlowStep = { kind: string; label: string; open: number; total: number; amount?: number };
export type Overview = {
  kpis: {
    sales_month: number; sales_12m: number; purchases_12m: number; open_quotes_amount: number; receivables_ttc: number; payables_ttc: number;
    vat_due: number; stock_value: number; products: number; products_online: number; incomplete_products: number; late_follow_ups: number;
    pending_price_requests: number; customers: number; suppliers: number;
  };
  flows: { sales: FlowStep[]; purchases: FlowStep[] };
  drafts_to_validate: number;
};
export type Row = Record<string, string | number | boolean | null>;

export type JournalLine = { account: string; account_label: string; aux: string | null; label: string; debit: number; credit: number };
export type JournalEntry = { number: number; date: string; journal: "VE" | "HA" | "BQ"; piece: string; label: string; lines: JournalLine[]; source_id: string | null; source_kind: string | null };
export type Accounting = {
  entries: JournalEntry[];
  balance: { account: string; aux: string | null; label: string; debit: number; credit: number; solde: number }[];
  summary: { sales_ht: number; purchases_ht: number; vat_due: number; receivables: number; payables: number; bank: number; entries: number; balanced: boolean };
  note: string;
};

export type Distributor = { id: string; name: string; city: string | null; email: string | null; official: boolean | null; discount_rate: number | null; response_days: number };
export type ProductBrief = { id: string; name: string; sku: string | null; brand: string | null; manufacturer_reference: string | null; unit: string | null };
export type Proposal = {
  query: string; quantity: number; brand: string | null; product: ProductBrief | null; confidence: number; alternatives: ProductBrief[];
  unit_cost: number | null; cost_basis: string; cost_label: string; cost_supplier: string | null; margin: number; suggested_price: number | null;
  stock: { physical: number; supplier: number; potential: number; suppliers: { supplier_id: string; name: string; quantity: number }[] };
  distributors: Distributor[]; needs_price_request: boolean; reasons: string[];
};
export type Analysis = { reader: string; items: Proposal[]; total_ht: number; cost_total: number; brands: string[]; summary: string };
export type DocRef = { id: string; number: string; kind: string; status: string };
export type AgentRun = { id: string; kind: string; status: string; steps: { label: string; status: string; detail: string | null; at: string }[]; result: Record<string, unknown> };
export type CreatedQuote = { request: DocRef; quote: DocRef; purchase_request: DocRef | null; run: AgentRun | null };

export type Offer = { rfq_id: string; rfq_number: string; status: string; supplier_id: string; supplier_name: string; unit_price: number | null; lead_time_days: number | null; follow_ups: number; supplier_reference: string | null };
export type Comparison = {
  purchase_request: DocRef;
  lines: { line_id: string; product_id: string | null; product_name: string; quantity: number; offers: Offer[]; best: Offer | null }[];
  runs: AgentRun[];
  leads: { id: string; name: string; website: string | null; source_kind: string; snippet: string | null; status: string }[];
};

export type ProductSheet = {
  id: string; name: string; sku: string | null; brand: string | null; manufacturer: string | null; manufacturer_reference: string | null; ean: string | null;
  category: string | null; description: string | null; unit: string | null; specs: Record<string, string>; sale_price: number | null; target_margin: number;
  published_online: boolean; best_cost: { unit_cost: number | null; basis: string; supplier_name: string | null; label: string; stale: boolean };
  current_margin: number | null;
  suppliers: { supplier_id: string; supplier_name: string; supplier_reference: string | null; unit_price: number | null; price_basis: string; lead_time_min_days: number | null; lead_time_max_days: number | null; moq: number | null; last_confirmed_at: string | null; is_preferred: boolean }[];
  stock: { physical: number; supplier: number; potential: number; suppliers: { supplier_id: string; name: string; quantity: number }[] };
  distributors: Distributor[]; missing: string[];
};
export type SupplierBrand = { id: string; brand: string; official: boolean; discount_rate: number | null; source: string };
export type ShopProduct = {
  id: string; name: string; brand: string | null; reference: string | null; category: string | null; description: string | null; unit: string | null;
  price_ht: number | null; price_ttc: number | null; availability: { code: "in_stock" | "supplier" | "on_order"; label: string; quantity: number };
};
export type Shop = { company: { id: string; name: string }; count: number; products: ShopProduct[]; categories: string[] };
export type HistoryAnswer = { mode: "ia" | "recherche"; answer: string; matches: Row[] };

export const getOverview = () => v4<Overview>("/workspace/overview");
export const getSheet = (sheet: string, kind?: string) => v4<Row[]>(`/workspace/sheets/${sheet}${kind ? `?kind=${kind}` : ""}`);
export const getAccounting = () => v4<Accounting>("/workspace/accounting");
export const askHistory = (question: string) => v4<HistoryAnswer>("/workspace/history/ask", "POST", { question });
export const loadDemo = () => v4<{ skipped: boolean }>("/trade/demo/load", "POST");
export const analyzeRequest = (text: string) => v4<Analysis>("/trade/quote-assistant/analyze", "POST", { text });
export const createAssistedQuote = (payload: unknown) => v4<CreatedQuote>("/trade/quote-assistant/create", "POST", payload);
export const runFollowUps = () => v4<{ supplier_follow_ups: number; customer_follow_ups: number; sourced: number }>("/trade/follow-ups/run", "POST");
export const getComparison = (prId: string) => v4<Comparison>(`/trade/purchase-requests/${prId}/comparison`);
export const launchPriceRequests = (prId: string) => v4<AgentRun>(`/trade/purchase-requests/${prId}/price-requests`, "POST");
export const recordAnswer = (rfqId: string, lines: unknown[]) => v4<DocRef>(`/trade/supplier-quotes/${rfqId}/answer`, "POST", lines);
export const applyBestOffers = (quoteId: string) => v4<{ changes: { product_name: string; unit_cost: number; old_price: number | null; new_price: number | null; source: string }[] }>(`/trade/quotes/${quoteId}/apply-best-offers`, "POST");
export const getProductSheet = (id: string) => v4<ProductSheet>(`/trade/products/${id}/sheet`);
export const patchProductSheet = (id: string, changes: Record<string, unknown>) => v4<ProductSheet>(`/trade/products/${id}/sheet`, "PATCH", changes);
export const getSupplierBrands = (id: string) => v4<SupplierBrand[]>(`/trade/suppliers/${id}/brands`);
export const putSupplierBrand = (id: string, brand: string, official: boolean, discount_rate: number | null) => v4<SupplierBrand[]>(`/trade/suppliers/${id}/brands`, "PUT", { brand, official, discount_rate });
export const deleteSupplierBrand = (id: string, brandId: string) => v4<SupplierBrand[]>(`/trade/suppliers/${id}/brands/${brandId}`, "DELETE");
export const importStockList = (supplierId: string, csv: string, publish: boolean) =>
  v4<{ rows: number; matched: number; created: number; updated_prices: number; errors: string[] }>(`/trade/suppliers/${supplierId}/stock-list?publish=${publish}`, "POST", csv, true);
export const publishProducts = (ids: string[], published: boolean) => v4<{ updated: number }>("/trade/shop/publish", "POST", { product_ids: ids, published });
export const getShopPreview = () => v4<Shop>("/trade/shop/preview");
export const getBrandDistributors = (brand: string) => v4<{ brand: string; distributors: Distributor[] }>(`/trade/brands/distributors?brand=${encodeURIComponent(brand)}`);

export async function getPublicShop(companyId: string, q?: string): Promise<Shop> {
  const res = await fetch(`${API_URL}/public/shop/${companyId}${q ? `?q=${encodeURIComponent(q)}` : ""}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Boutique introuvable");
  return res.json();
}

export async function startGuestSession(): Promise<{ access_token: string }> {
  const res = await fetch(`${API_URL}/auth/guest`, { method: "POST", cache: "no-store" });
  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(errorText(err?.detail, "L'accès libre est fermé."));
  }
  return res.json();
}
