"""V4 trade engine: what a trading company (négoce) does all day.

    price request from a customer ("10 serrures Fischer ...")
      -> the quote assistant reads it, finds the products in the base, the
         best known purchase cost, the stock (ours and our suppliers'), and
         proposes a sale price at the target margin
      -> one click creates the customer request + the customer quote, and a
         purchase request for every line whose cost is missing or stale
      -> the purchasing agent sends price requests ONLY to the suppliers that
         distribute the product's brand (SupplierBrand), prepares the
         follow-ups when they do not answer, and sources alternatives when
         nobody distributes the brand or nobody answered after 2 follow-ups
      -> a supplier's answer updates its terms (price, its own reference,
         lead time, stock) and the best offer can be pushed back into the
         customer quote.

    supplier stock lists -> pushed into the base (supplier stock) -> the
    products we choose are published on the company's online shop.

Emails are always prepared as DRAFTS (never sent on their own: the company
validates them, see app.communications). Every price keeps its basis
(declared by a supplier, estimated by us...).
"""

from __future__ import annotations

import csv
import io
import json
import re
import unicodedata
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.agents import perplexity
from app.core.entities import (
    AIRun,
    Company,
    CommercialDocument,
    CommercialDocumentLine,
    Customer,
    DocumentKind,
    Product,
    ProductSupplier,
    SourcingLead,
    StockKind,
    StockPosition,
    Supplier,
    SupplierBrand,
    ValueBasis,
)
from app.core.events.bus import EventBus
from app.objects.links import create_link

K = DocumentKind
DEFAULT_MARGIN = 0.30  # gross margin on the sale price ("taux de marque")
DEFAULT_RESPONSE_DAYS = 2.0
MAX_FOLLOW_UPS = 2
STALE_PRICE_DAYS = 45  # a supplier price older than this is re-asked
MAX_SUPPLIERS_PER_REQUEST = 4
VAT_RATE = 0.20

STOPWORDS = {
    "de", "des", "du", "la", "le", "les", "un", "une", "et", "pour", "avec", "sans", "en", "au", "aux", "a", "à", "x",
    "pcs", "piece", "pieces", "pièces", "unite", "unites", "unités", "u", "boite", "boites", "boîte", "boîtes", "lot",
    "lots", "svp", "merci", "besoin", "il", "nous", "faut", "me", "moi", "devis", "prix", "demande", "client", "sur", "par",
}  # fmt: skip


class TradeError(ValueError):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def norm(text: str | None) -> str:
    text = unicodedata.normalize("NFD", text or "")
    return "".join(c for c in text if unicodedata.category(c) != "Mn").lower().strip()


def _tokens(text: str) -> list[str]:
    return [t for t in re.split(r"[^a-z0-9.\-/]+", norm(text)) if len(t) >= 2 and t not in STOPWORDS]


# --- Brands & distributors ------------------------------------------------------


def known_brands(session: Session, company_id: uuid.UUID) -> list[str]:
    brands = {b for (b,) in session.query(SupplierBrand.brand).filter_by(company_id=company_id).distinct()}
    brands |= {b for (b,) in session.query(Product.brand).filter(Product.company_id == company_id, Product.brand.isnot(None)).distinct()}
    return sorted({b.strip() for b in brands if b and b.strip()}, key=str.lower)


def detect_brand(session: Session, company_id: uuid.UUID, text: str) -> str | None:
    """The first known brand named in a free text (accents and case ignored;
    "Fisher" is accepted for "Fischer", the most common misspelling)."""

    haystack = f" {norm(text)} "
    for brand in sorted(known_brands(session, company_id), key=len, reverse=True):
        variants = {norm(brand)}
        if norm(brand) == "fischer":
            variants.add("fisher")
        if any(re.search(rf"(?<![a-z0-9]){re.escape(v)}(?![a-z0-9])", haystack) for v in variants):
            return brand
    return None


def supplier_out(session: Session, supplier: Supplier, brand_row: SupplierBrand | None = None) -> dict:
    return {
        "id": supplier.id, "name": supplier.name, "city": supplier.city, "email": supplier.email, "phone": supplier.phone,
        "official": brand_row.official if brand_row else None, "discount_rate": brand_row.discount_rate if brand_row else None,
        "response_days": supplier.response_days or DEFAULT_RESPONSE_DAYS, "franco_amount": supplier.franco_amount,
    }  # fmt: skip


def distributors_for(session: Session, company_id: uuid.UUID, brand: str | None) -> list[dict]:
    if not brand:
        return []
    rows = session.query(SupplierBrand).filter(SupplierBrand.company_id == company_id).all()
    out = []
    for row in rows:
        if norm(row.brand) == norm(brand):
            supplier = session.get(Supplier, row.supplier_id)
            if supplier is not None:
                out.append(supplier_out(session, supplier, row))
    return sorted(out, key=lambda s: (not s["official"], -(s["discount_rate"] or 0), s["name"]))


def brands_overview(session: Session, company_id: uuid.UUID) -> list[dict]:
    result = []
    for brand in known_brands(session, company_id):
        products = session.query(Product.id).filter(Product.company_id == company_id, Product.brand.isnot(None)).all()
        count = sum(1 for p in session.query(Product).filter_by(company_id=company_id).all() if norm(p.brand) == norm(brand)) if products else 0
        result.append({"brand": brand, "products": count, "distributors": distributors_for(session, company_id, brand)})
    return result


def supplier_brands(session: Session, supplier: Supplier) -> list[dict]:
    rows = session.query(SupplierBrand).filter_by(supplier_id=supplier.id).order_by(SupplierBrand.brand).all()
    return [{"id": r.id, "brand": r.brand, "official": r.official, "discount_rate": r.discount_rate, "source": r.source} for r in rows]


def set_supplier_brand(session: Session, supplier: Supplier, brand: str, *, official: bool = True, discount_rate: float | None = None, source: str = "manual") -> SupplierBrand:
    brand = (brand or "").strip()
    if not brand:
        raise TradeError("Indiquez la marque")
    row = next((r for r in session.query(SupplierBrand).filter_by(supplier_id=supplier.id).all() if norm(r.brand) == norm(brand)), None)
    if row is None:
        row = SupplierBrand(company_id=supplier.company_id, supplier_id=supplier.id, brand=brand, source=source)
        session.add(row)
    row.official = official
    row.discount_rate = discount_rate
    session.commit()
    return row


# --- Products: matching, cost, stock ------------------------------------------------


def _product_haystack(session: Session, product: Product, supplier_refs: list[str] | None = None) -> tuple[str, set[str]]:
    refs = {norm(r) for r in (product.sku, product.manufacturer_reference, product.ean) if r}
    if supplier_refs is None:
        supplier_refs = [ref for (ref,) in session.query(ProductSupplier.supplier_reference).filter(ProductSupplier.product_id == product.id).all()]
    refs.update(norm(ref) for ref in supplier_refs if ref)
    text = " ".join([product.name or "", product.brand or "", product.category or "", product.description or "", *refs])
    return norm(text), refs


_CATALOG_KEY = "trade_catalog"


@event.listens_for(Session, "after_flush")
def _forget_catalog(session, _ctx) -> None:
    session.info.pop(_CATALOG_KEY, None)


def _catalog(session: Session, company_id: uuid.UUID) -> list[tuple[Product, str, set[str], set[str]]]:
    """Every product with its searchable text, read in two queries and kept
    for the session (a request) until something is written: matching a
    request or a message against 2 000 products must not cost 2 000 queries."""

    cache = session.info.setdefault(_CATALOG_KEY, {})
    if company_id not in cache:
        refs: dict = defaultdict(list)
        for pid, ref in session.query(ProductSupplier.product_id, ProductSupplier.supplier_reference).filter(ProductSupplier.company_id == company_id).all():
            refs[pid].append(ref)
        rows = []
        for product in session.query(Product).filter_by(company_id=company_id).all():
            text, product_refs = _product_haystack(session, product, refs.get(product.id, []))
            rows.append((product, text, product_refs, set(re.split(r"[^a-z0-9.\-/]+", text))))
        cache[company_id] = rows
    return cache[company_id]


def match_products(session: Session, company_id: uuid.UUID, query: str, limit: int = 4) -> list[tuple[Product, float]]:
    tokens = _tokens(query)
    if not tokens:
        return []
    brand = detect_brand(session, company_id, query)
    scored: list[tuple[Product, float]] = []
    for product, text, refs, words in _catalog(session, company_id):
        score = 0.0
        for t in tokens:
            if t in refs:
                score += 6  # an exact reference is almost a certainty
            elif t in words:
                score += 1.5 if not t.isdigit() else 1.0
            elif len(t) >= 4 and t in text:
                score += 0.6
        if brand and norm(product.brand) == norm(brand):
            score += 1.5
        elif brand and product.brand:
            score -= 1.0  # another brand than the one asked
        if score > 0:
            scored.append((product, round(score / max(len(tokens), 1), 3)))
    scored.sort(key=lambda x: x[1], reverse=True)
    return [s for s in scored if s[1] >= 0.45][:limit]


@dataclass
class Cost:
    unit_cost: float | None
    basis: str
    supplier_id: uuid.UUID | None
    supplier_name: str | None
    confirmed_at: datetime | None
    stale: bool
    label: str


def best_cost(session: Session, product: Product, offers: list[ProductSupplier] | None = None, suppliers: dict | None = None) -> Cost:
    """The lowest purchase price we know for this product, with where it comes
    from. `offers`/`suppliers` can be passed preloaded (spreadsheet views)."""

    if offers is None:
        offers = session.query(ProductSupplier).filter_by(product_id=product.id).all()
    offers = [ps for ps in offers if ps.unit_price is not None]
    if offers:
        best = min(offers, key=lambda ps: ps.unit_price)
        supplier = suppliers.get(best.supplier_id) if suppliers is not None else session.get(Supplier, best.supplier_id)
        confirmed = _aware(best.last_confirmed_at)
        stale = confirmed is None or (_now() - confirmed).days > STALE_PRICE_DAYS
        when = f", confirmé le {confirmed.strftime('%d/%m/%Y')}" if confirmed else ", date non confirmée"
        return Cost(best.unit_price, best.price_basis.value, best.supplier_id, supplier.name if supplier else None, confirmed, stale, f"Prix {supplier.name if supplier else 'fournisseur'}{when}")
    if product.unit_cost is not None:
        return Cost(product.unit_cost, ValueBasis.ESTIMATED.value, None, None, None, True, "Coût de référence (estimé)")
    return Cost(None, ValueBasis.UNKNOWN.value, None, None, None, True, "Aucun prix d'achat connu")


def stock_of(session: Session, product_id: uuid.UUID) -> dict:
    out = {"physical": 0.0, "supplier": 0.0, "potential": 0.0, "suppliers": []}
    for pos in session.query(StockPosition).filter_by(product_id=product_id).all():
        out[pos.kind.value] += pos.quantity
        if pos.kind == StockKind.SUPPLIER and pos.supplier_id and pos.quantity > 0:
            supplier = session.get(Supplier, pos.supplier_id)
            out["suppliers"].append({"supplier_id": pos.supplier_id, "name": supplier.name if supplier else "?", "quantity": pos.quantity})
    return out


def margin_for(product: Product | None) -> float:
    return product.target_margin if product is not None and product.target_margin else DEFAULT_MARGIN


def price_at_margin(cost: float | None, margin: float) -> float | None:
    if cost is None:
        return None
    return round(cost / (1 - margin), 2)


def product_sheet(session: Session, product: Product) -> dict:
    cost = best_cost(session, product)
    suppliers = []
    for ps in session.query(ProductSupplier).filter_by(product_id=product.id).all():
        supplier = session.get(Supplier, ps.supplier_id)
        suppliers.append({
            "supplier_id": ps.supplier_id, "supplier_name": supplier.name if supplier else "?", "supplier_reference": ps.supplier_reference,
            "unit_price": ps.unit_price, "price_basis": ps.price_basis.value, "lead_time_min_days": ps.lead_time_min_days,
            "lead_time_max_days": ps.lead_time_max_days, "moq": ps.moq, "last_confirmed_at": ps.last_confirmed_at, "is_preferred": ps.is_preferred,
        })  # fmt: skip
    margin = None
    if product.sale_price and cost.unit_cost:
        margin = round((product.sale_price - cost.unit_cost) / product.sale_price, 4)
    return {
        "id": product.id, "name": product.name, "sku": product.sku, "brand": product.brand, "manufacturer": product.manufacturer,
        "manufacturer_reference": product.manufacturer_reference, "ean": product.ean, "category": product.category,
        "description": product.description, "unit": product.unit, "specs": product.specs or {}, "sale_price": product.sale_price,
        "target_margin": margin_for(product), "published_online": bool(product.published_online),
        "best_cost": {"unit_cost": cost.unit_cost, "basis": cost.basis, "supplier_name": cost.supplier_name, "label": cost.label, "stale": cost.stale},
        "current_margin": margin, "suppliers": suppliers, "stock": stock_of(session, product.id),
        "distributors": distributors_for(session, product.company_id, product.brand),
        "missing": [label for label, value in (
            ("référence interne", product.sku), ("description", product.description), ("marque", product.brand),
            ("référence fabricant", product.manufacturer_reference), ("prix de vente", product.sale_price), ("prix d'achat", cost.unit_cost),
        ) if not value],
    }  # fmt: skip


# --- Quote assistant ----------------------------------------------------------------

_QTY_RE = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*(?:x|×|pcs?|pi[eè]ces?|u\.?|unit[ée]s?|bo[iî]tes?|lots?|m|ml|kg)?\b\s*(?:de\s+|d')?(.*)$", re.IGNORECASE)
_QTY_SUFFIX_RE = re.compile(r"^(.*?)\s+(?:x|×|qt[ée]\s*:?)\s*(\d+(?:[.,]\d+)?)\s*$", re.IGNORECASE)
# A quantity inside a sentence: "pouvez-vous me chiffrer 20 boîtes de chevilles ..."
_QTY_INSIDE_RE = re.compile(r"(?:^|[\s:(])(\d+(?:[.,]\d+)?)\s+(?:x\s+|×\s*)?(?:(?:pcs?|pi[eè]ces?|unit[ée]s?|bo[iî]tes?|lots?)\s+)?(?:de\s+|d')?(.+)$", re.IGNORECASE)
# Numbers that are not quantities: addresses, dates, durations, amounts.
_NOT_QTY_RE = re.compile(r"^(?:rue|avenue|av\.?|bd|boulevard|all[ée]e|place|chemin|route|impasse|quai|jours?|j\b|h\b|heures?|min|semaines?|mois|ans?|%|€|euros?|ht\b|ttc\b|janv|f[ée]v|mars|avr|mai|juin|juil|ao[uû]t|sept|oct|nov|d[ée]c)", re.IGNORECASE)
# What follows the product in a sentence: "... pour lundi", "... livrés sur chantier".
_TAIL_RE = re.compile(r"\s+(?:pour\s+(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|demain|le\s|la\s|fin|d[ée]but|notre|nos|un\s+chantier|chantier)|livr\w*|avant\s|d'ici|sur\s+chantier|merci|svp|s'il)\b.*$|\s*[?!.]+\s*$", re.IGNORECASE)


def _clean_query(query: str) -> str:
    return _TAIL_RE.sub("", query).strip(" ,;:-")


def _heuristic_items(text: str) -> list[dict]:
    chunks = [c.strip(" -•*\t") for c in re.split(r"[\n;]+|(?<=[.!?])\s+|\s+\+\s+|,\s+(?=\d)|\bet\s+(?=\d)", text) if c and c.strip(" -•*\t")]
    items = []
    for chunk in chunks:
        m = _QTY_RE.match(chunk)
        if m and m.group(2).strip() and not _NOT_QTY_RE.match(m.group(2).strip()):
            items.append({"quantity": float(m.group(1).replace(",", ".")), "query": _clean_query(m.group(2).strip()) or m.group(2).strip(), "explicit": True})
            continue
        m = _QTY_SUFFIX_RE.match(chunk)
        if m:
            items.append({"quantity": float(m.group(2).replace(",", ".")), "query": _clean_query(m.group(1).strip()) or m.group(1).strip(), "explicit": True})
            continue
        m = _QTY_INSIDE_RE.search(chunk)
        if m and m.group(2).strip() and not _NOT_QTY_RE.match(m.group(2).strip()) and _tokens(m.group(2)):
            # Inside a sentence: kept only if it names a product or a brand (see analyze_request).
            items.append({"quantity": float(m.group(1).replace(",", ".")), "query": _clean_query(m.group(2).strip()) or m.group(2).strip(), "explicit": False})
            continue
        if _tokens(chunk) and not chunk.rstrip().endswith(":"):
            # No quantity: kept only if it names a product or a brand (greetings,
            # delivery notes and signatures are dropped in analyze_request).
            items.append({"quantity": 1.0, "query": chunk, "explicit": False})
    return items


def _llm_items(text: str) -> list[dict] | None:
    """The language model only SPLITS the request into items; matching,
    prices and stock always come from the company's own data."""

    try:
        answer = perplexity.chat(
            "Tu lis une demande de prix d'un client d'un négociant. Réponds UNIQUEMENT par un tableau JSON "
            '[{"quantity": nombre, "query": "désignation telle qu\'écrite, avec marque et référence"}]. '
            "N'invente aucune référence ni aucun produit.",
            text,
            timeout=40.0,
        )
    except Exception:
        return None
    match = re.search(r"\[.*\]", answer, re.S)
    if not match:
        return None
    try:
        data = json.loads(match.group(0))
        items = [{"quantity": float(i.get("quantity") or 1), "query": str(i.get("query") or "").strip()} for i in data if isinstance(i, dict)]
        return [i for i in items if i["query"]] or None
    except (ValueError, TypeError):
        return None


def parse_request(text: str, *, use_llm: bool = True) -> tuple[list[dict], str]:
    text = (text or "").strip()
    if not text:
        raise TradeError("Collez ou écrivez la demande du client")
    if use_llm and perplexity._openrouter_on():
        items = _llm_items(text)
        if items:
            return items, "ia"
    return _heuristic_items(text), "règles"


def _product_brief(session: Session, product: Product) -> dict:
    return {"id": product.id, "name": product.name, "sku": product.sku, "brand": product.brand, "manufacturer_reference": product.manufacturer_reference, "unit": product.unit}


def proposal_for(
    session: Session, company_id: uuid.UUID, query: str, quantity: float, *, product: Product | None = None,
    matches: list[tuple[Product, float]] | None = None, brand: str | None = None,
) -> dict:  # fmt: skip
    """One quote line as the assistant sees it: product, best known cost and
    where it comes from, suggested price at the target margin, stock and the
    brand's distributors. Used by the AI reading AND by the manual mode."""

    matches = matches if matches is not None else ([(product, 1.0)] if product is not None else [])
    product = product if product is not None else (matches[0][0] if matches else None)
    if product is not None and not brand:
        brand = product.brand
    cost = best_cost(session, product) if product else Cost(None, "unknown", None, None, None, True, "Produit absent de la base")
    margin = margin_for(product)
    suggested = price_at_margin(cost.unit_cost, margin)
    if product is not None and product.sale_price and (suggested is None or (cost.unit_cost is not None and (product.sale_price - cost.unit_cost) / product.sale_price >= margin)):
        suggested = product.sale_price  # the catalog price, when it keeps at least the target margin
    stock = stock_of(session, product.id) if product else {"physical": 0.0, "supplier": 0.0, "potential": 0.0, "suppliers": []}
    distributors = distributors_for(session, company_id, brand)
    reasons = []
    if product is None:
        reasons.append("produit absent de la base : il sera créé et sourcé")
    if cost.unit_cost is None:
        reasons.append("aucun prix d'achat connu")
    elif cost.stale:
        reasons.append("prix d'achat ancien ou non confirmé")
    if product is not None and stock["physical"] < quantity and stock["supplier"] < quantity:
        reasons.append("stock insuffisant chez nous et chez nos fournisseurs")
    return {
        "query": query, "quantity": quantity, "brand": brand,
        "product": _product_brief(session, product) if product else None,
        "confidence": matches[0][1] if matches else 0.0,
        "alternatives": [_product_brief(session, p) for p, _ in matches[1:]],
        "unit_cost": cost.unit_cost, "cost_basis": cost.basis, "cost_label": cost.label, "cost_supplier": cost.supplier_name,
        "margin": margin, "suggested_price": suggested, "stock": stock, "distributors": distributors,
        "needs_price_request": bool(reasons) and (product is None or cost.unit_cost is None or cost.stale or "stock insuffisant" in " ".join(reasons)),
        "reasons": reasons, "source": None,
    }  # fmt: skip


def summarize(session: Session, company_id: uuid.UUID, proposals: list[dict], reader: str, prefix: str | None = None) -> dict:
    total = sum((p["suggested_price"] or 0) * p["quantity"] for p in proposals)
    cost_total = sum((p["unit_cost"] or 0) * p["quantity"] for p in proposals)
    to_request = [p for p in proposals if p["needs_price_request"]]
    brands = sorted({p["brand"] for p in proposals if p["brand"]})
    summary = (prefix or "") + f"{len(proposals)} article(s) lu(s), {sum(1 for p in proposals if p['product'])} trouvé(s) dans la base"
    if to_request:
        summary += f", {len(to_request)} à faire chiffrer par les fournisseurs"
    for b in brands:
        names = [d["name"] for d in distributors_for(session, company_id, b)]
        summary += f". {b} : " + (f"distribué par {', '.join(names)}" if names else "aucun distributeur connu, l'IA va en chercher")
    return {"reader": reader, "items": proposals, "total_ht": round(total, 2), "cost_total": round(cost_total, 2), "brands": brands, "summary": summary + "."}


def analyze_request(session: Session, company_id: uuid.UUID, text: str, *, use_llm: bool = True) -> dict:
    items, reader = parse_request(text, use_llm=use_llm)
    proposals = []
    for item in items:
        matches = match_products(session, company_id, item["query"])
        brand = detect_brand(session, company_id, item["query"])
        if item.get("explicit") is False and not matches and not brand:
            continue
        proposals.append(proposal_for(session, company_id, item["query"], item["quantity"], matches=matches, brand=brand))
    return summarize(session, company_id, proposals, reader)


@dataclass
class QuoteItem:
    quantity: float
    description: str
    product_id: uuid.UUID | None = None
    unit_price: float | None = None
    unit_cost: float | None = None
    brand: str | None = None
    needs_price_request: bool = False


def create_quote(
    session: Session, event_bus: EventBus, company: Company, *, items: list[QuoteItem], customer_id: uuid.UUID | None = None,
    new_customer_name: str | None = None, request_text: str | None = None, launch_price_requests: bool = True,
    owner_user_id: uuid.UUID | None = None, validity_days: int = 30, source_communication_ids: list[uuid.UUID] | None = None,
    assisted: bool = True,
) -> dict:  # fmt: skip
    from app.transactions.service import DocumentInput, LineInput, NewCustomer, NewProduct, change_status, create_document

    if not items:
        raise TradeError("Le devis n'a aucune ligne")
    if customer_id is None and not (new_customer_name or "").strip():
        raise TradeError("Choisissez le client")
    lines: list[LineInput] = []
    for it in items:
        if it.product_id is not None:
            lines.append(LineInput(product_id=it.product_id, description=it.description or None, quantity=it.quantity, unit_price=it.unit_price, price_basis=ValueBasis.DECLARED if it.unit_price is not None else None, planned_unit_cost=it.unit_cost, planned_cost_basis=ValueBasis.ESTIMATED if it.unit_cost is not None else None, planned_cost_source="Assistant de devis" if it.unit_cost is not None else None))
        else:
            lines.append(LineInput(new_product=NewProduct(name=it.description, brand=it.brand), description=it.description, quantity=it.quantity, unit_price=it.unit_price, price_basis=ValueBasis.DECLARED if it.unit_price is not None else None))
    new_customer = NewCustomer(name=new_customer_name.strip()) if customer_id is None and new_customer_name else None
    now = _now()
    request = create_document(session, event_bus, company.id, DocumentInput(
        kind=K.CUSTOMER_REQUEST, customer_id=customer_id, new_customer=new_customer, title=_title(items), notes=request_text,
        source="ai" if assisted else "manual", lines=[LineInput(product_id=ln.product_id, new_product=ln.new_product, description=ln.description, quantity=ln.quantity) for ln in lines],
    ), owner_user_id)  # fmt: skip
    # Products created for unknown lines are reused for the quote lines.
    for ln, req_line in zip(lines, request.lines):
        if ln.product_id is None and req_line.product_id is not None:
            ln.product_id, ln.new_product = req_line.product_id, None
    quote = create_document(session, event_bus, company.id, DocumentInput(
        kind=K.CUSTOMER_QUOTE, customer_id=request.customer_id, title=request.title, due_at=now + timedelta(days=validity_days),
        payment_terms=_customer_terms(session, request.customer_id), source="ai" if assisted else "manual", lines=lines,
    ), owner_user_id)  # fmt: skip
    for comm_id in dict.fromkeys(source_communication_ids or []):
        # The message(s) the request was read from: the request stays traceable
        # to "E-mail du 11/11/2026 à 17h04 de ..." and leaves the pending list.
        create_link(session, company_id=company.id, source_type="communication", source_id=comm_id, target_type="commercial_document", target_id=request.id, relation="concerns", origin="system")
    create_link(session, company_id=company.id, source_type="commercial_document", source_id=quote.id, target_type="commercial_document", target_id=request.id, relation="derived_from", origin="system")
    change_status(session, event_bus, request, "quoting")

    purchase_request = None
    run = None
    pending = [(it, req_line) for it, req_line in zip(items, request.lines) if it.needs_price_request and req_line.product_id]
    if pending:
        purchase_request = create_document(session, event_bus, company.id, DocumentInput(
            kind=K.PURCHASE_REQUEST, title=f"Prix pour {quote.number}", source="ai",
            lines=[LineInput(product_id=req_line.product_id, description=req_line.description, quantity=req_line.quantity) for _, req_line in pending],
        ), owner_user_id)  # fmt: skip
        create_link(session, company_id=company.id, source_type="commercial_document", source_id=purchase_request.id, target_type="commercial_document", target_id=request.id, relation="derived_from", origin="system")
        if launch_price_requests:
            run = launch_price_requests_for(session, event_bus, company, purchase_request)
    return {"request": request, "quote": quote, "purchase_request": purchase_request, "run": run}


def _title(items: list[QuoteItem]) -> str:
    first = items[0].description or "Demande de prix"
    return first if len(items) == 1 else f"{first} + {len(items) - 1} article(s)"


def _customer_terms(session: Session, customer_id: uuid.UUID | None) -> str | None:
    customer = session.get(Customer, customer_id) if customer_id else None
    return customer.payment_terms if customer is not None else None


# --- Purchasing agent: price requests, follow-ups, alternatives -----------------


def _step(run: AIRun, label: str, status: str = "done", detail: str | None = None) -> None:
    run.steps = [*run.steps, {"label": label, "status": status, "detail": detail, "at": _now().isoformat()}]


def _draft(session: Session, event_bus: EventBus, company: Company, doc: CommercialDocument, purpose: str):
    from app.communications.service import compose_draft

    draft = compose_draft(session, event_bus, None, company, purpose=purpose, object_type="commercial_document", object_id=doc.id)
    supplier = session.get(Supplier, doc.supplier_id) if doc.supplier_id else None
    if not draft.to_address and supplier is not None and supplier.email:
        draft.to_address = supplier.email
        session.commit()
    return draft


def _candidate_suppliers(session: Session, company_id: uuid.UUID, product: Product) -> list[tuple[Supplier, str]]:
    """Who to ask for this product: the brand's distributors first, then the
    suppliers that already sold or quoted it. Never a supplier that does not
    distribute the brand when distributors are known."""

    found: dict[uuid.UUID, tuple[Supplier, str]] = {}
    for d in distributors_for(session, company_id, product.brand):
        supplier = session.get(Supplier, d["id"])
        found[supplier.id] = (supplier, f"distributeur {'officiel ' if d['official'] else ''}{product.brand}")
    if not found:
        for ps in session.query(ProductSupplier).filter_by(product_id=product.id).all():
            supplier = session.get(Supplier, ps.supplier_id)
            if supplier is not None and supplier.supplier_kind == "goods":
                found.setdefault(supplier.id, (supplier, "a déjà fourni ce produit"))
    return list(found.values())[:MAX_SUPPLIERS_PER_REQUEST]


def launch_price_requests_for(session: Session, event_bus: EventBus, company: Company, purchase_request: CommercialDocument) -> AIRun:
    from app.transactions.service import DocumentInput, LineInput, change_status, create_document

    if purchase_request.kind != K.PURCHASE_REQUEST:
        raise TradeError("Les demandes de prix partent d'une demande d'achat")
    run = AIRun(
        company_id=company.id, kind="price_requests", subject_type="commercial_document", subject_id=purchase_request.id,
        mode="real", status="running", target=purchase_request.title or purchase_request.number, started_at=_now(), steps=[], result={},
    )  # fmt: skip
    session.add(run)
    session.flush()
    _step(run, f"{len(purchase_request.lines)} article(s) à chiffrer")

    by_supplier: dict[uuid.UUID, dict] = {}
    orphans: list[CommercialDocumentLine] = []
    already = {d.supplier_id for d in _children(session, purchase_request, K.SUPPLIER_QUOTE)}
    for line in purchase_request.lines:
        product = session.get(Product, line.product_id) if line.product_id else None
        if product is None:
            continue
        candidates = _candidate_suppliers(session, company.id, product)
        if not candidates:
            orphans.append(line)
            _step(run, f"{product.name} : aucun distributeur {product.brand or ''} connu", detail="L'IA source des fournisseurs et des alternatives.")
            continue
        _step(run, f"{product.name} : {len(candidates)} fournisseur(s) interrogé(s)", detail=", ".join(f"{s.name} ({why})" for s, why in candidates))
        for supplier, why in candidates:
            if supplier.id in already:
                continue
            entry = by_supplier.setdefault(supplier.id, {"supplier": supplier, "lines": [], "why": why})
            entry["lines"].append(line)

    created = []
    for entry in by_supplier.values():
        supplier: Supplier = entry["supplier"]
        days = supplier.response_days or DEFAULT_RESPONSE_DAYS
        rfq = create_document(session, event_bus, company.id, DocumentInput(
            kind=K.SUPPLIER_QUOTE, supplier_id=supplier.id, title=purchase_request.title, follow_up_at=_now() + timedelta(days=days), source="ai",
            lines=[LineInput(product_id=ln.product_id, description=ln.description, quantity=ln.quantity) for ln in entry["lines"]],
        ))  # fmt: skip
        create_link(session, company_id=company.id, source_type="commercial_document", source_id=rfq.id, target_type="commercial_document", target_id=purchase_request.id, relation="derived_from", origin="system")
        _draft(session, event_bus, company, rfq, "rfq_price")
        created.append({"id": str(rfq.id), "number": rfq.number, "supplier": supplier.name})
    if created:
        _step(run, f"{len(created)} demande(s) de prix préparée(s) en brouillon", detail="À valider dans Communications avant envoi. Relance automatique prévue si pas de réponse.")
        if purchase_request.status == "draft":
            change_status(session, event_bus, purchase_request, "consulting")
    leads = 0
    for line in orphans:
        leads += source_alternatives(session, company, purchase_request, line, run)
    run.status = "done"
    run.finished_at = _now()
    run.result = {"rfqs": created, "leads": leads}
    session.commit()
    return run


def _children(session: Session, doc: CommercialDocument, kind: DocumentKind) -> list[CommercialDocument]:
    from app.core.entities import ObjectLink

    ids = [link.source_id for link in session.query(ObjectLink).filter_by(target_type="commercial_document", target_id=doc.id, relation="derived_from").all()]
    if not ids:
        return []
    return session.query(CommercialDocument).filter(CommercialDocument.id.in_(ids), CommercialDocument.kind == kind).all()


def _parent(session: Session, doc: CommercialDocument, kind: DocumentKind) -> CommercialDocument | None:
    from app.objects.graph import document_parents

    for pid in document_parents(session, doc.id):
        parent = session.get(CommercialDocument, pid)
        if parent is not None and parent.kind == kind:
            return parent
    return None


def source_alternatives(session: Session, company: Company, purchase_request: CommercialDocument, line: CommercialDocumentLine, run: AIRun | None = None) -> int:
    """New suppliers or equivalent products for one line: the company's
    other goods suppliers in the same category, then (when a search model is
    configured) a real web search. Leads are proposals: a person converts them."""

    product = session.get(Product, line.product_id) if line.product_id else None
    if product is None:
        return 0
    existing = {norm(lead.name) for lead in session.query(SourcingLead).filter_by(purchase_request_id=purchase_request.id).all()}
    asked = {d.supplier_id for d in _children(session, purchase_request, K.SUPPLIER_QUOTE)}
    created = 0
    same_category = {p.id for p in session.query(Product).filter_by(company_id=company.id, category=product.category).all()} if product.category else set()
    internal = set()
    if same_category:
        internal = {ps.supplier_id for ps in session.query(ProductSupplier).filter(ProductSupplier.product_id.in_(same_category)).all()}
    for supplier_id in internal - asked:
        supplier = session.get(Supplier, supplier_id)
        if supplier is None or norm(supplier.name) in existing:
            continue
        session.add(SourcingLead(
            company_id=company.id, purchase_request_id=purchase_request.id, product_id=product.id, name=supplier.name, country=supplier.country,
            source_kind="internal", snippet=f"Fournisseur déjà en compte qui vend des produits « {product.category} » : peut proposer {product.name} ou un équivalent.",
            facts={"reason": "same_category"}, supplier_id=supplier.id, retrieved_at=_now(),
        ))  # fmt: skip
        existing.add(norm(supplier.name))
        created += 1
    web = 0
    if perplexity.configured():
        try:
            text, urls = perplexity.ask(
                "Tu es acheteur pour un négociant français. Donne au plus 5 distributeurs ou grossistes en France qui vendent ce produit, "
                "ou un produit équivalent d'une autre marque. Une ligne par résultat : Nom — site web — pourquoi. Pas d'invention.",
                f"Produit : {product.name}. Marque : {product.brand or 'inconnue'}. Référence fabricant : {product.manufacturer_reference or 'inconnue'}. Quantité : {line.quantity:g}.",
                timeout=60.0,
            )
            for raw in text.splitlines():
                parts = [p.strip(" -*•") for p in re.split(r"\s+[—–-]\s+", raw.strip()) if p.strip(" -*•")]
                if len(parts) < 2 or len(parts[0]) > 120 or norm(parts[0]) in existing:
                    continue
                url = next((u for u in urls if norm(parts[0]).split(" ")[0] in u.lower()), None) or (parts[1] if parts[1].startswith("http") else None)
                session.add(SourcingLead(
                    company_id=company.id, purchase_request_id=purchase_request.id, product_id=product.id, name=parts[0][:255],
                    website=url, source_kind="web", source_url=url, snippet=" — ".join(parts[1:])[:1000], facts={"search": "ai"}, retrieved_at=_now(),
                ))  # fmt: skip
                existing.add(norm(parts[0]))
                web += 1
        except Exception as exc:  # the search is a bonus: never fail the agent for it
            if run is not None:
                _step(run, "Recherche web indisponible", status="failed", detail=str(exc)[:200])
    session.commit()
    if run is not None:
        detail = f"{created} fournisseur(s) déjà en compte" + (f", {web} trouvé(s) sur le web" if web else ("" if perplexity.configured() else " (recherche web non configurée)"))
        _step(run, f"Sourcing d'alternatives pour {product.name}", detail=detail)
    return created + web


def run_follow_ups(session: Session, event_bus: EventBus, company: Company, now: datetime | None = None) -> dict:
    """What the purchasing agent does on each pass: supplier price requests
    without an answer get a follow-up (up to MAX_FOLLOW_UPS), then their lines
    are sourced elsewhere; customer quotes past their follow-up date get a
    follow-up draft too. Everything is prepared as drafts."""

    now = now or _now()
    result = {"supplier_follow_ups": 0, "customer_follow_ups": 0, "sourced": 0}
    due = session.query(CommercialDocument).filter(
        CommercialDocument.company_id == company.id, CommercialDocument.follow_up_at.isnot(None),
        CommercialDocument.kind.in_([K.SUPPLIER_QUOTE, K.CUSTOMER_QUOTE]),
    ).all()  # fmt: skip
    for doc in due:
        if _aware(doc.follow_up_at) > now:
            continue
        if doc.kind == K.SUPPLIER_QUOTE and doc.status == "requested":
            supplier = session.get(Supplier, doc.supplier_id)
            if (doc.follow_up_count or 0) < MAX_FOLLOW_UPS:
                _draft(session, event_bus, company, doc, "follow_up")
                doc.follow_up_count = (doc.follow_up_count or 0) + 1
                doc.follow_up_at = now + timedelta(days=(supplier.response_days if supplier and supplier.response_days else DEFAULT_RESPONSE_DAYS))
                result["supplier_follow_ups"] += 1
            else:
                pr = _parent(session, doc, K.PURCHASE_REQUEST)
                if pr is not None:
                    for line in doc.lines:
                        pr_line = next((ln for ln in pr.lines if ln.product_id == line.product_id), None)
                        if pr_line is not None:
                            result["sourced"] += source_alternatives(session, company, pr, pr_line)
                doc.follow_up_at = None
                doc.notes = ((doc.notes or "") + f"\nSans réponse après {MAX_FOLLOW_UPS} relances : alternatives recherchées le {now.strftime('%d/%m/%Y')}.").strip()
        elif doc.kind == K.CUSTOMER_QUOTE and doc.status == "sent" and (doc.follow_up_count or 0) < MAX_FOLLOW_UPS:
            _draft(session, event_bus, company, doc, "follow_up")
            doc.follow_up_count = (doc.follow_up_count or 0) + 1
            doc.follow_up_at = now + timedelta(days=5)
            result["customer_follow_ups"] += 1
        session.commit()
    return result


@dataclass
class AnswerLine:
    line_id: uuid.UUID
    unit_price: float | None = None
    lead_time_days: float | None = None
    supplier_reference: str | None = None
    available_quantity: float | None = None


def record_supplier_answer(session: Session, event_bus: EventBus, rfq: CommercialDocument, answers: list[AnswerLine]) -> CommercialDocument:
    """A supplier answered a price request: its prices, its own references,
    lead times and stock go into the base (DECLARED by that supplier)."""

    from app.transactions.service import change_status

    if rfq.kind != K.SUPPLIER_QUOTE:
        raise TradeError("Seule une demande de prix fournisseur reçoit une réponse")
    if rfq.status not in {"requested", "received"}:
        raise TradeError("Cette demande de prix est déjà close")
    now = _now()
    by_id = {ln.id: ln for ln in rfq.lines}
    for answer in answers:
        line = by_id.get(answer.line_id)
        if line is None:
            raise TradeError("Ligne inconnue")
        if answer.unit_price is not None:
            line.unit_price, line.price_basis = answer.unit_price, ValueBasis.DECLARED
        if answer.lead_time_days is not None:
            line.lead_time_min_days = line.lead_time_max_days = answer.lead_time_days
            line.lead_time_basis = ValueBasis.DECLARED
        if line.product_id is None:
            continue
        terms = session.query(ProductSupplier).filter_by(product_id=line.product_id, supplier_id=rfq.supplier_id).first()
        if terms is None:
            terms = ProductSupplier(company_id=rfq.company_id, product_id=line.product_id, supplier_id=rfq.supplier_id, source=f"document:{rfq.number}")
            session.add(terms)
        if answer.unit_price is not None:
            terms.unit_price, terms.price_basis, terms.last_confirmed_at = answer.unit_price, ValueBasis.DECLARED, now
        if answer.supplier_reference:
            terms.supplier_reference = answer.supplier_reference.strip()
        if answer.lead_time_days is not None:
            terms.lead_time_min_days = terms.lead_time_max_days = answer.lead_time_days
            terms.lead_time_basis = ValueBasis.DECLARED
        if answer.available_quantity is not None:
            _upsert_supplier_stock(session, rfq.company_id, line.product_id, rfq.supplier_id, answer.available_quantity, f"devis:{rfq.number}")
    rfq.follow_up_at = None
    session.commit()
    if rfq.status == "requested":
        change_status(session, event_bus, rfq, "received")
    pr = _parent(session, rfq, K.PURCHASE_REQUEST)
    if pr is not None and pr.status == "consulting":
        change_status(session, event_bus, pr, "comparing")
    return rfq


def _upsert_supplier_stock(session: Session, company_id: uuid.UUID, product_id: uuid.UUID, supplier_id: uuid.UUID, quantity: float, source: str) -> None:
    pos = session.query(StockPosition).filter_by(product_id=product_id, kind=StockKind.SUPPLIER, supplier_id=supplier_id, location="").first()
    if pos is None:
        pos = StockPosition(company_id=company_id, product_id=product_id, kind=StockKind.SUPPLIER, supplier_id=supplier_id, location="", quantity=quantity, quantity_basis=ValueBasis.DECLARED, as_of=_now(), source=source)
        session.add(pos)
    else:
        pos.quantity, pos.quantity_basis, pos.as_of, pos.source = quantity, ValueBasis.DECLARED, _now(), source


def comparison(session: Session, purchase_request: CommercialDocument) -> list[dict]:
    rfqs = _children(session, purchase_request, K.SUPPLIER_QUOTE)
    out = []
    for line in purchase_request.lines:
        product = session.get(Product, line.product_id) if line.product_id else None
        offers = []
        for rfq in rfqs:
            rl = next((ln for ln in rfq.lines if ln.product_id == line.product_id), None)
            if rl is None:
                continue
            supplier = session.get(Supplier, rfq.supplier_id)
            terms = session.query(ProductSupplier).filter_by(product_id=line.product_id, supplier_id=rfq.supplier_id).first()
            offers.append({
                "rfq_id": rfq.id, "rfq_number": rfq.number, "status": rfq.status, "supplier_id": rfq.supplier_id, "supplier_name": supplier.name if supplier else "?",
                "unit_price": rl.unit_price if rfq.status != "requested" else None, "lead_time_days": rl.lead_time_max_days, "follow_ups": rfq.follow_up_count or 0,
                "supplier_reference": terms.supplier_reference if terms else None,
            })  # fmt: skip
        priced = [o for o in offers if o["unit_price"] is not None]
        best = min(priced, key=lambda o: o["unit_price"]) if priced else None
        out.append({"line_id": line.id, "product_id": line.product_id, "product_name": product.name if product else line.description, "quantity": line.quantity, "offers": offers, "best": best})
    return out


def apply_best_offers(session: Session, quote: CommercialDocument, *, reprice: bool = True) -> list[dict]:
    """Pushes the best known purchase price of every line into a draft quote:
    planned cost updated, and (if `reprice`) the sale price recomputed at the
    product's target margin."""

    if quote.kind != K.CUSTOMER_QUOTE or quote.status != "draft":
        raise TradeError("Seul un devis client en brouillon peut être recalculé")
    changes = []
    for line in quote.lines:
        product = session.get(Product, line.product_id) if line.product_id else None
        if product is None:
            continue
        cost = best_cost(session, product)
        if cost.unit_cost is None:
            continue
        old_price = line.unit_price
        line.planned_unit_cost, line.planned_cost_basis, line.planned_cost_source = cost.unit_cost, ValueBasis(cost.basis), cost.label
        if reprice:
            line.unit_price, line.price_basis = price_at_margin(cost.unit_cost, margin_for(product)), ValueBasis.ESTIMATED
        changes.append({"line_id": line.id, "product_name": product.name, "unit_cost": cost.unit_cost, "old_price": old_price, "new_price": line.unit_price, "source": cost.label})
    session.commit()
    return changes


# --- Supplier stock lists & online shop -------------------------------------------


def import_supplier_stock_list(session: Session, supplier: Supplier, content: str, *, create_missing: bool = True, publish: bool = False) -> dict:
    """A supplier's stock list (CSV, `;` or `,`): columns `reference`
    (the supplier's, or the manufacturer's / EAN / ours), `designation`,
    `marque`, `quantite`, `prix`. Products are matched on the supplier's
    reference, then the manufacturer reference, EAN and our reference; an
    unknown product is created (universal description = the designation)."""

    if not content.strip():
        raise TradeError("Le fichier est vide")
    dialect = csv.Sniffer().sniff(content.splitlines()[0], delimiters=";,\t")
    reader = csv.DictReader(io.StringIO(content), dialect=dialect)

    def pick(row: dict, *names: str) -> str:
        for n in names:
            if row.get(n):
                return row[n]
        return ""

    def num(value: str) -> float | None:
        try:
            return float(value.replace(" ", "").replace("€", "").replace(",", ".")) if value else None
        except ValueError:
            return None

    stats = {"rows": 0, "matched": 0, "created": 0, "updated_prices": 0, "errors": []}
    now = _now()
    for i, raw in enumerate(reader, start=2):
        stats["rows"] += 1
        row = {norm(k or "").replace(" ", "_"): (v or "").strip() for k, v in raw.items()}
        ref = pick(row, "reference", "ref", "ref_fournisseur", "reference_fournisseur", "code", "sku")
        name = pick(row, "designation", "libelle", "description", "produit", "nom")
        brand = pick(row, "marque", "brand") or None
        qty = num(pick(row, "quantite", "qte", "stock", "quantity"))
        price = num(pick(row, "prix", "prix_achat", "prix_net", "price", "tarif"))
        if not ref and not name:
            stats["errors"].append(f"Ligne {i} : ni référence ni désignation")
            continue
        product = None
        if ref:
            terms = session.query(ProductSupplier).filter_by(supplier_id=supplier.id, supplier_reference=ref).first()
            product = session.get(Product, terms.product_id) if terms else None
            if product is None:
                product = session.query(Product).filter(Product.company_id == supplier.company_id, (Product.manufacturer_reference == ref) | (Product.ean == ref) | (Product.sku == ref)).first()
        if product is None and name:
            product = session.query(Product).filter(Product.company_id == supplier.company_id, Product.name.ilike(name)).first()
        if product is None:
            if not create_missing or not name:
                stats["errors"].append(f"Ligne {i} : produit « {ref or name} » inconnu")
                continue
            product = Product(company_id=supplier.company_id, name=name[:255], brand=brand, description=name, unit="u", specs={}, published_online=publish)
            session.add(product)
            session.flush()
            stats["created"] += 1
        else:
            stats["matched"] += 1
            if publish:
                product.published_online = True
        if brand and not product.brand:
            product.brand = brand
        terms = session.query(ProductSupplier).filter_by(product_id=product.id, supplier_id=supplier.id).first()
        if terms is None:
            terms = ProductSupplier(company_id=supplier.company_id, product_id=product.id, supplier_id=supplier.id, source="stock_list")
            session.add(terms)
        if ref:
            terms.supplier_reference = ref
        if price is not None:
            terms.unit_price, terms.price_basis, terms.last_confirmed_at = price, ValueBasis.DECLARED, now
            stats["updated_prices"] += 1
            if product.sale_price is None:
                product.sale_price = price_at_margin(price, margin_for(product))
        if qty is not None:
            _upsert_supplier_stock(session, supplier.company_id, product.id, supplier.id, qty, f"liste:{supplier.name}"[:80])
        if brand:
            if not any(norm(b.brand) == norm(brand) for b in session.query(SupplierBrand).filter_by(supplier_id=supplier.id).all()):
                session.add(SupplierBrand(company_id=supplier.company_id, supplier_id=supplier.id, brand=brand, official=False, source="import"))
                session.flush()
    session.commit()
    return stats


def availability(session: Session, product: Product) -> dict:
    stock = stock_of(session, product.id)
    if stock["physical"] > 0:
        return {"code": "in_stock", "label": f"En stock ({stock['physical']:g})", "quantity": stock["physical"]}
    if stock["supplier"] > 0:
        leads = [ps.lead_time_max_days for ps in session.query(ProductSupplier).filter_by(product_id=product.id).all() if ps.lead_time_max_days]
        days = f"{int(min(leads))} à {int(min(leads)) + 2} jours" if leads else "quelques jours"
        return {"code": "supplier", "label": f"Disponible sous {days}", "quantity": stock["supplier"]}
    return {"code": "on_order", "label": "Sur commande", "quantity": 0}


def shop_catalog(session: Session, company: Company, q: str | None = None) -> dict:
    products = session.query(Product).filter_by(company_id=company.id, published_online=True).order_by(Product.brand, Product.name).all()
    needle = norm(q or "")
    items = []
    for p in products:
        if needle and needle not in norm(f"{p.name} {p.brand} {p.manufacturer_reference} {p.sku} {p.category}"):
            continue
        items.append({
            "id": p.id, "name": p.name, "brand": p.brand, "reference": p.manufacturer_reference or p.sku, "category": p.category,
            "description": p.description, "unit": p.unit, "price_ht": p.sale_price, "price_ttc": round(p.sale_price * (1 + VAT_RATE), 2) if p.sale_price else None,
            "availability": availability(session, p),
        })  # fmt: skip
    return {"company": {"id": company.id, "name": company.name}, "count": len(items), "products": items, "categories": sorted({i["category"] for i in items if i["category"]})}
