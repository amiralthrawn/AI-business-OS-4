"""V4 "Données" workspace: the spreadsheet views (overview, sales, purchases,
customers, suppliers, product listing), the accounting that follows the
documents live, the full export and natural-language questions on the
company's history.

Accounting: entries are DERIVED from what really happened, so an invoice
enters the books the moment it is issued and can never be forgotten or
booked twice:
  customer invoice issued         VE  411 client (TTC) / 707 (HT) + 44571 (TVA)
  customer credit note validated  VE  709 (HT) + 44571 (TVA) / 411 client (TTC)
  supplier invoice received       HA  607 (HT) + 44566 (TVA) / 401 fournisseur (TTC)
  supplier credit note confirmed  HA  401 fournisseur (TTC) / 609 (HT) + 44566 (TVA)
  payment / refund                BQ  512 banque <-> 411 / 401
Document amounts are excluding VAT (HT); VAT is computed at the default
rate (20 %) -- per-line VAT rates are a later step.
"""

from __future__ import annotations

import csv
import io
import json
import re
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.agents import perplexity
from app.billing.service import doc_total, settlement
from app.core.entities import (
    CashMovement,
    CommercialDocument,
    Communication,
    Company,
    Customer,
    DocumentKind,
    PROCUREMENT_KINDS,
    Product,
    ProductSupplier,
    StockPosition,
    SALES_KINDS,
    Supplier,
    SupplierBrand,
)
from app.transactions.lifecycle import KINDS, kind_label, status_label
from app.trade.service import VAT_RATE, best_cost, norm, stock_of

K = DocumentKind
INVOICE_BOOKED = {
    K.CUSTOMER_INVOICE: {"issued", "partially_paid", "paid"},
    K.CUSTOMER_CREDIT_NOTE: {"validated", "applied", "refunded"},
    K.SUPPLIER_INVOICE: {"received", "approved", "disputed", "partially_paid", "paid"},
    K.SUPPLIER_CREDIT_NOTE: {"confirmed", "applied"},
}
ACCOUNT_LABELS = {
    "411": "Clients", "401": "Fournisseurs", "707000": "Ventes de marchandises", "709000": "Rabais, remises et ristournes accordés",
    "607000": "Achats de marchandises", "609000": "Rabais, remises et ristournes obtenus", "445710": "TVA collectée",
    "445660": "TVA déductible", "512000": "Banque",
}  # fmt: skip


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _party_name(session: Session, doc: CommercialDocument) -> str | None:
    if doc.customer_id:
        c = session.get(Customer, doc.customer_id)
        return c.name if c else None
    if doc.supplier_id:
        s = session.get(Supplier, doc.supplier_id)
        return s.name if s else None
    return None


def _planned_margin(doc: CommercialDocument) -> float | None:
    rows = [(ln.unit_price, ln.planned_unit_cost, ln.quantity) for ln in doc.lines if ln.unit_price is not None and ln.planned_unit_cost is not None]
    if not rows:
        return None
    return round(sum((p - c) * q for p, c, q in rows), 2)


def _remaining(session: Session, doc: CommercialDocument) -> float | None:
    if doc.kind not in (K.CUSTOMER_INVOICE, K.SUPPLIER_INVOICE):
        return None
    view = settlement(session, doc)
    return view.get("remaining") if view.get("available") else None


# --- Spreadsheet views -------------------------------------------------------------


def _doc_row(session: Session, doc: CommercialDocument) -> dict:
    total = doc_total(doc)
    return {
        "id": str(doc.id), "number": doc.number, "kind": doc.kind.value, "type": kind_label(doc.kind), "status": doc.status,
        "status_label": status_label(doc.kind, doc.status), "date": (doc.issued_at or doc.created_at), "party": _party_name(session, doc),
        "title": doc.title, "total_ht": total, "tva": round(total * VAT_RATE, 2) if total is not None else None,
        "total_ttc": round(total * (1 + VAT_RATE), 2) if total is not None else None, "due_at": doc.due_at,
        "remaining": _remaining(session, doc), "margin": _planned_margin(doc) if doc.kind in SALES_KINDS else None,
        "follow_ups": doc.follow_up_count or 0, "next_follow_up": doc.follow_up_at, "source": doc.source,
        "terminal": doc.status in KINDS[doc.kind].terminal, "lines": len(doc.lines),
    }  # fmt: skip


def documents_sheet(session: Session, company_id, side: str, kind: str | None = None) -> list[dict]:
    kinds = SALES_KINDS if side == "sales" else PROCUREMENT_KINDS
    if kind:
        kinds = {k for k in kinds if k.value == kind}
    docs = session.query(CommercialDocument).filter(CommercialDocument.company_id == company_id, CommercialDocument.kind.in_(list(kinds))).all()
    docs.sort(key=lambda d: _aware(d.issued_at or d.created_at), reverse=True)
    return [_doc_row(session, d) for d in docs]


def customers_sheet(session: Session, company_id) -> list[dict]:
    since = _now() - timedelta(days=365)
    rows = []
    docs = session.query(CommercialDocument).filter(CommercialDocument.company_id == company_id, CommercialDocument.customer_id.isnot(None)).all()
    by_customer: dict = defaultdict(list)
    for d in docs:
        by_customer[d.customer_id].append(d)
    for c in session.query(Customer).filter_by(company_id=company_id).order_by(Customer.name).all():
        mine = by_customer.get(c.id, [])
        invoices = [d for d in mine if d.kind == K.CUSTOMER_INVOICE and d.status in INVOICE_BOOKED[K.CUSTOMER_INVOICE]]
        revenue = sum(doc_total(d) or 0 for d in invoices if _aware(d.issued_at or d.created_at) >= since)
        quotes = [d for d in mine if d.kind == K.CUSTOMER_QUOTE]
        decided = [q for q in quotes if q.status in {"accepted", "rejected", "expired"}]
        won = [q for q in decided if q.status == "accepted"]
        outstanding = sum(_remaining(session, d) or 0 for d in invoices)
        last = max((_aware(d.issued_at or d.created_at) for d in mine if d.kind in {K.CUSTOMER_ORDER, K.CUSTOMER_INVOICE}), default=None)
        rows.append({
            "id": str(c.id), "name": c.name, "segment": c.segment, "city": c.city, "status": c.status, "email": c.email, "phone": c.phone,
            "revenue_12m": round(revenue, 2), "open_quotes": sum(1 for q in quotes if q.status in {"draft", "sent"}),
            "conversion": round(len(won) / len(decided), 3) if decided else None, "outstanding": round(outstanding, 2),
            "credit_limit": c.credit_limit, "over_limit": bool(c.credit_limit and outstanding > c.credit_limit),
            "last_order": last, "payment_terms": c.payment_terms, "documents": len(mine),
        })  # fmt: skip
    return sorted(rows, key=lambda r: r["revenue_12m"], reverse=True)


def suppliers_sheet(session: Session, company_id) -> list[dict]:
    since = _now() - timedelta(days=365)
    docs = session.query(CommercialDocument).filter(CommercialDocument.company_id == company_id, CommercialDocument.supplier_id.isnot(None)).all()
    by_supplier: dict = defaultdict(list)
    for d in docs:
        by_supplier[d.supplier_id].append(d)
    rows = []
    for s in session.query(Supplier).filter_by(company_id=company_id).order_by(Supplier.name).all():
        mine = by_supplier.get(s.id, [])
        purchases = sum(doc_total(d) or 0 for d in mine if d.kind == K.SUPPLIER_INVOICE and _aware(d.issued_at or d.created_at) >= since)
        rfqs = [d for d in mine if d.kind == K.SUPPLIER_QUOTE]
        answered = [d for d in rfqs if d.status in {"received", "selected", "declined"}]
        brands = session.query(SupplierBrand).filter_by(supplier_id=s.id).order_by(SupplierBrand.brand).all()
        refs = session.query(ProductSupplier).filter_by(supplier_id=s.id).count()
        rows.append({
            "id": str(s.id), "name": s.name, "kind": s.supplier_kind, "city": s.city, "country": s.country, "email": s.email, "phone": s.phone,
            "brands": ", ".join(b.brand + ("" if b.official else " (revendeur)") for b in brands), "references": refs,
            "purchases_12m": round(purchases, 2), "pending_requests": sum(1 for d in rfqs if d.status == "requested"),
            "answer_rate": round(len(answered) / len(rfqs), 3) if rfqs else None, "response_days": s.response_days,
            "franco_amount": s.franco_amount, "payment_terms": s.payment_terms,
            "payable": round(sum(_remaining(session, d) or 0 for d in mine if d.kind == K.SUPPLIER_INVOICE), 2),
        })  # fmt: skip
    return sorted(rows, key=lambda r: r["purchases_12m"], reverse=True)


def listing_sheet(session: Session, company_id) -> list[dict]:
    # Everything read in four queries (offers, stock, suppliers, products):
    # the listing must open fast with thousands of products.
    offers: dict = defaultdict(list)
    for ps in session.query(ProductSupplier).filter_by(company_id=company_id).all():
        offers[ps.product_id].append(ps)
    stock: dict = defaultdict(lambda: {"physical": 0.0, "supplier": 0.0})
    for pos in session.query(StockPosition).filter_by(company_id=company_id).all():
        if pos.kind.value in ("physical", "supplier"):
            stock[pos.product_id][pos.kind.value] += pos.quantity
    suppliers = {s.id: s for s in session.query(Supplier).filter_by(company_id=company_id).all()}
    rows = []
    for p in session.query(Product).filter_by(company_id=company_id).order_by(Product.brand, Product.name).all():
        terms = offers.get(p.id, [])
        cost = best_cost(session, p, terms, suppliers)
        st = stock[p.id]
        refs = [f"{suppliers[t.supplier_id].name if t.supplier_id in suppliers else '?'} : {t.supplier_reference}" for t in terms if t.supplier_reference]
        filled = [p.sku, p.description, p.brand, p.manufacturer_reference, p.sale_price, cost.unit_cost, p.category]
        margin = round((p.sale_price - cost.unit_cost) / p.sale_price, 4) if p.sale_price and cost.unit_cost is not None else None
        rows.append({
            "id": str(p.id), "name": p.name, "sku": p.sku, "brand": p.brand, "manufacturer_reference": p.manufacturer_reference,
            "category": p.category, "supplier_refs": " · ".join(refs), "suppliers": len(terms), "best_cost": cost.unit_cost,
            "cost_supplier": cost.supplier_name, "cost_stale": cost.stale, "sale_price": p.sale_price, "margin": margin,
            "stock_own": st["physical"], "stock_suppliers": st["supplier"],
            "stock_value": round(st["physical"] * cost.unit_cost, 2) if cost.unit_cost is not None else None,
            "online": bool(p.published_online), "completeness": round(sum(1 for f in filled if f not in (None, "")) / len(filled), 2),
        })  # fmt: skip
    return rows


# --- Accounting --------------------------------------------------------------------


def _entry(date, journal, piece, label, lines, source_id=None, source_kind=None) -> dict:
    return {"date": date, "journal": journal, "piece": piece, "label": label, "lines": lines, "source_id": str(source_id) if source_id else None, "source_kind": source_kind}


def _l(account: str, label: str, debit: float = 0.0, credit: float = 0.0, aux: str | None = None) -> dict:
    return {"account": account, "account_label": ACCOUNT_LABELS.get(account, account), "aux": aux, "label": label, "debit": round(debit, 2), "credit": round(credit, 2)}


def journal(session: Session, company_id) -> list[dict]:
    entries: list[dict] = []
    docs = session.query(CommercialDocument).filter(CommercialDocument.company_id == company_id, CommercialDocument.kind.in_(list(INVOICE_BOOKED))).all()
    for d in docs:
        if d.status not in INVOICE_BOOKED[d.kind]:
            continue
        ht = doc_total(d)
        if ht is None:
            continue
        tva, ttc = round(ht * VAT_RATE, 2), round(ht * (1 + VAT_RATE), 2)
        party = _party_name(session, d) or "?"
        date = d.issued_at or d.created_at
        if d.kind == K.CUSTOMER_INVOICE:
            lines = [_l("411", f"Facture {d.number}", debit=ttc, aux=party), _l("707000", f"Facture {d.number}", credit=ht), _l("445710", f"TVA {d.number}", credit=tva)]
            entries.append(_entry(date, "VE", d.number, f"Facture {party}", lines, d.id, d.kind.value))
        elif d.kind == K.CUSTOMER_CREDIT_NOTE:
            lines = [_l("709000", f"Avoir {d.number}", debit=ht), _l("445710", f"TVA {d.number}", debit=tva), _l("411", f"Avoir {d.number}", credit=ttc, aux=party)]
            entries.append(_entry(date, "VE", d.number, f"Avoir {party}", lines, d.id, d.kind.value))
        elif d.kind == K.SUPPLIER_INVOICE:
            lines = [_l("607000", f"Facture {d.number}", debit=ht), _l("445660", f"TVA {d.number}", debit=tva), _l("401", f"Facture {d.number}", credit=ttc, aux=party)]
            entries.append(_entry(date, "HA", d.number, f"Facture {party}", lines, d.id, d.kind.value))
        elif d.kind == K.SUPPLIER_CREDIT_NOTE:
            lines = [_l("401", f"Avoir {d.number}", debit=ttc, aux=party), _l("609000", f"Avoir {d.number}", credit=ht), _l("445660", f"TVA {d.number}", credit=tva)]
            entries.append(_entry(date, "HA", d.number, f"Avoir {party}", lines, d.id, d.kind.value))
    for m in session.query(CashMovement).filter_by(company_id=company_id, status="actual").all():
        if m.category not in {"customer_payment", "supplier_payment", "customer_refund"}:
            continue
        # Payments are recorded against HT document amounts: booked TTC when
        # they settle a document (same VAT rate), as is otherwise.
        amount = round(m.amount * (1 + VAT_RATE), 2) if m.document_id else m.amount
        party = m.counterparty or "?"
        piece = f"BQ-{m.occurred_at.strftime('%Y%m%d')}-{str(m.id)[:4]}"
        if m.category == "customer_payment":
            lines = [_l("512000", m.label or "Encaissement", debit=amount), _l("411", m.label or "Encaissement", credit=amount, aux=party)]
        elif m.category == "supplier_payment":
            lines = [_l("401", m.label or "Décaissement", debit=amount, aux=party), _l("512000", m.label or "Décaissement", credit=amount)]
        else:
            lines = [_l("411", m.label or "Remboursement", debit=amount, aux=party), _l("512000", m.label or "Remboursement", credit=amount)]
        entries.append(_entry(m.occurred_at, "BQ", piece, m.label or "Banque", lines, m.id, "cash_movement"))
    entries.sort(key=lambda e: (_aware(e["date"]), e["journal"], e["piece"]))
    for i, e in enumerate(entries, start=1):
        e["number"] = i
    return entries


def balance(entries: list[dict]) -> list[dict]:
    acc: dict = defaultdict(lambda: {"debit": 0.0, "credit": 0.0})
    for e in entries:
        for ln in e["lines"]:
            key = (ln["account"], ln["aux"] if ln["account"] in {"411", "401"} else None)
            acc[key]["debit"] += ln["debit"]
            acc[key]["credit"] += ln["credit"]
    rows = []
    for (account, aux), v in sorted(acc.items(), key=lambda x: (x[0][0], x[0][1] or "")):
        rows.append({"account": account, "aux": aux, "label": ACCOUNT_LABELS.get(account, account) + (f" — {aux}" if aux else ""), "debit": round(v["debit"], 2), "credit": round(v["credit"], 2), "solde": round(v["debit"] - v["credit"], 2)})
    return rows


def accounting(session: Session, company_id) -> dict:
    entries = journal(session, company_id)
    bal = balance(entries)
    total = lambda acct, sign=1: round(sign * sum(r["solde"] for r in bal if r["account"] == acct), 2)  # noqa: E731
    return {
        "entries": entries,
        "balance": bal,
        "summary": {
            "sales_ht": total("707000", -1) - total("709000"), "purchases_ht": total("607000") - total("609000", -1),
            "vat_due": total("445710", -1) - total("445660"), "receivables": total("411"), "payables": total("401", -1), "bank": total("512000"),
            "entries": len(entries), "balanced": all(abs(sum(ln["debit"] - ln["credit"] for ln in e["lines"])) < 0.02 for e in entries),
        },
        "note": "Montants des documents HT ; TVA calculée au taux par défaut de 20 %.",
    }


def fec_csv(session: Session, company: Company) -> str:
    """Fichier des écritures comptables (FEC, format texte séparé par |)."""

    out = io.StringIO()
    cols = ["JournalCode", "JournalLib", "EcritureNum", "EcritureDate", "CompteNum", "CompteLib", "CompAuxNum", "CompAuxLib", "PieceRef", "PieceDate", "EcritureLib", "Debit", "Credit", "EcritureLet", "DateLet", "ValidDate", "Montantdevise", "Idevise"]
    out.write("|".join(cols) + "\n")
    names = {"VE": "Ventes", "HA": "Achats", "BQ": "Banque"}
    for e in journal(session, company.id):
        d = _aware(e["date"]).strftime("%Y%m%d")
        for ln in e["lines"]:
            account = ln["account"] if len(ln["account"]) > 3 else f"{ln['account']}000"
            aux = re.sub(r"[^A-Z0-9]", "", norm(ln["aux"] or "").upper())[:12] if ln["aux"] else ""
            row = [e["journal"], names[e["journal"]], str(e["number"]), d, account, ln["account_label"], aux, ln["aux"] or "", e["piece"], d, ln["label"], f"{ln['debit']:.2f}".replace(".", ","), f"{ln['credit']:.2f}".replace(".", ","), "", "", d, "", "EUR"]
            out.write("|".join(row) + "\n")
    return out.getvalue()


# --- Overview ------------------------------------------------------------------------


def overview(session: Session, company_id) -> dict:
    now = _now()
    docs = session.query(CommercialDocument).filter_by(company_id=company_id).all()
    count = lambda kind, statuses=None: sum(1 for d in docs if d.kind == kind and (statuses is None or d.status in statuses))  # noqa: E731
    total = lambda kind, statuses, since=None: round(sum(doc_total(d) or 0 for d in docs if d.kind == kind and d.status in statuses and (since is None or _aware(d.issued_at or d.created_at) >= since)), 2)  # noqa: E731
    acc = accounting(session, company_id)["summary"]
    late_follow_ups = sum(1 for d in docs if d.follow_up_at is not None and _aware(d.follow_up_at) <= now and d.status in {"requested", "sent"})
    listing = listing_sheet(session, company_id)
    from app.trade import inbox

    pending_requests = inbox.customer_requests(session, company_id)
    flow_sales = [
        {"kind": "customer_request", "label": "Demandes", "open": count(K.CUSTOMER_REQUEST, {"new", "qualifying", "quoting", "negotiating"}), "total": count(K.CUSTOMER_REQUEST)},
        {"kind": "customer_quote", "label": "Devis", "open": count(K.CUSTOMER_QUOTE, {"draft", "sent"}), "total": count(K.CUSTOMER_QUOTE), "amount": total(K.CUSTOMER_QUOTE, {"draft", "sent"})},
        {"kind": "customer_order", "label": "Commandes", "open": count(K.CUSTOMER_ORDER, {"draft", "sent", "acknowledged", "confirmed"}), "total": count(K.CUSTOMER_ORDER)},
        {"kind": "customer_delivery", "label": "Bons de livraison", "open": count(K.CUSTOMER_DELIVERY, {"planned", "shipped"}), "total": count(K.CUSTOMER_DELIVERY)},
        {"kind": "customer_invoice", "label": "Factures", "open": count(K.CUSTOMER_INVOICE, {"issued", "partially_paid"}), "total": count(K.CUSTOMER_INVOICE)},
        {"kind": "customer_return", "label": "Retours", "open": count(K.CUSTOMER_RETURN, {"requested", "authorized", "received", "inspected"}), "total": count(K.CUSTOMER_RETURN)},
        {"kind": "customer_credit_note", "label": "Avoirs", "open": count(K.CUSTOMER_CREDIT_NOTE, {"draft", "submitted", "accepted", "validated", "applied"}), "total": count(K.CUSTOMER_CREDIT_NOTE)},
    ]  # fmt: skip
    flow_purchases = [
        {"kind": "purchase_request", "label": "Demandes d'achat", "open": count(K.PURCHASE_REQUEST, {"draft", "consulting", "comparing", "decided"}), "total": count(K.PURCHASE_REQUEST)},
        {"kind": "supplier_quote", "label": "Demandes de prix", "open": count(K.SUPPLIER_QUOTE, {"requested"}), "total": count(K.SUPPLIER_QUOTE)},
        {"kind": "purchase_order", "label": "Commandes", "open": count(K.PURCHASE_ORDER, {"draft", "sent", "confirmed"}), "total": count(K.PURCHASE_ORDER)},
        {"kind": "reception", "label": "Réceptions", "open": count(K.RECEPTION, {"expected"}), "total": count(K.RECEPTION)},
        {"kind": "supplier_invoice", "label": "Factures", "open": count(K.SUPPLIER_INVOICE, {"received", "approved", "disputed", "partially_paid"}), "total": count(K.SUPPLIER_INVOICE)},
        {"kind": "supplier_return", "label": "Retours", "open": count(K.SUPPLIER_RETURN, {"draft", "requested", "accepted", "shipped"}), "total": count(K.SUPPLIER_RETURN)},
        {"kind": "supplier_credit_note", "label": "Avoirs", "open": count(K.SUPPLIER_CREDIT_NOTE, {"requested", "confirmed"}), "total": count(K.SUPPLIER_CREDIT_NOTE)},
    ]  # fmt: skip
    return {
        "kpis": {
            "sales_30d": total(K.CUSTOMER_INVOICE, INVOICE_BOOKED[K.CUSTOMER_INVOICE], now - timedelta(days=30)),
            "sales_12m": total(K.CUSTOMER_INVOICE, INVOICE_BOOKED[K.CUSTOMER_INVOICE], now - timedelta(days=365)),
            "purchases_12m": total(K.SUPPLIER_INVOICE, INVOICE_BOOKED[K.SUPPLIER_INVOICE], now - timedelta(days=365)),
            "open_quotes_amount": total(K.CUSTOMER_QUOTE, {"draft", "sent"}),
            "receivables_ttc": acc["receivables"], "payables_ttc": acc["payables"], "vat_due": acc["vat_due"],
            "stock_value": round(sum(r["stock_value"] or 0 for r in listing), 2),
            "products": len(listing), "products_online": sum(1 for r in listing if r["online"]),
            "incomplete_products": sum(1 for r in listing if r["completeness"] < 1), "late_follow_ups": late_follow_ups,
            "pending_price_requests": count(K.SUPPLIER_QUOTE, {"requested"}),
            "pending_customer_requests": len(pending_requests),
            "customers": session.query(Customer).filter_by(company_id=company_id).count(),
            "suppliers": session.query(Supplier).filter_by(company_id=company_id).count(),
        },  # fmt: skip
        "flows": {"sales": flow_sales, "purchases": flow_purchases},
        "todo": _todo(session, company_id, docs, now),
        "customer_requests": pending_requests,
        "channels": inbox.channels(session, company_id),
        "drafts_to_validate": session.query(Communication).filter_by(company_id=company_id, status="draft").count(),
    }


def _todo(session: Session, company_id, docs: list[CommercialDocument], now: datetime) -> dict:
    """What the overview shows first: quotes waiting for an answer, unpaid
    invoices, follow-ups due and the latest movements (documents and
    imported transactions)."""

    from app.core.entities import Transaction, TransactionType

    def short(d: CommercialDocument, **extra) -> dict:
        return {"id": str(d.id), "number": d.number, "type": kind_label(d.kind), "status_label": status_label(d.kind, d.status), "party": _party_name(session, d), "title": d.title, "total_ht": doc_total(d), "date": d.issued_at or d.created_at, **extra}

    quotes = sorted((d for d in docs if d.kind == K.CUSTOMER_QUOTE and d.status in {"draft", "sent"}), key=lambda d: doc_total(d) or 0, reverse=True)
    invoices = []
    for d in docs:
        if d.kind == K.CUSTOMER_INVOICE and d.status in {"issued", "partially_paid", "overdue"}:
            remaining = _remaining(session, d)
            if remaining:
                late = d.due_at is not None and _aware(d.due_at) < now
                invoices.append(short(d, remaining=remaining, due_at=d.due_at, late_days=(now - _aware(d.due_at)).days if late else 0))
    invoices.sort(key=lambda r: (-r["late_days"], -(r["remaining"] or 0)))
    follow = sorted((d for d in docs if d.follow_up_at is not None and _aware(d.follow_up_at) <= now and d.status in {"requested", "sent"}), key=lambda d: _aware(d.follow_up_at))
    recent = [
        {"kind": "document", "id": str(d.id), "label": f"{kind_label(d.kind)} {d.number}", "party": _party_name(session, d), "amount": doc_total(d), "date": d.updated_at or d.created_at, "href": f"/documents/{d.id}"}
        for d in sorted(docs, key=lambda d: _aware(d.updated_at or d.created_at), reverse=True)[:5]
    ]
    labels = {TransactionType.SALES_ORDER: "Vente", TransactionType.PURCHASE_ORDER: "Achat", TransactionType.INVOICE: "Facture"}
    for t in session.query(Transaction).filter_by(company_id=company_id).order_by(Transaction.occurred_at.desc()).limit(5).all():
        party = (t.customer.name if t.customer else None) or (t.supplier.name if t.supplier else None)
        recent.append({"kind": "transaction", "id": str(t.id), "label": labels.get(t.type, "Transaction") + " importée", "party": party, "amount": t.amount, "date": t.occurred_at, "href": "/comptabilite?tab=transactions"})
    recent.sort(key=lambda r: _aware(r["date"]), reverse=True)
    return {
        "quotes": [short(d, age_days=(now - _aware(d.issued_at or d.created_at)).days) for d in quotes[:5]], "quotes_count": len(quotes),
        "unpaid": invoices[:5], "unpaid_count": len(invoices), "unpaid_amount": round(sum(r["remaining"] or 0 for r in invoices), 2),
        "follow_ups": [short(d, follow_up_at=d.follow_up_at) for d in follow[:5]], "follow_ups_count": len(follow),
        "recent": recent[:5],
    }  # fmt: skip


# --- Export & history -------------------------------------------------------------


def _csv(rows: list[dict]) -> str:
    out = io.StringIO()
    if not rows:
        return ""
    writer = csv.DictWriter(out, fieldnames=list(rows[0].keys()), delimiter=";", extrasaction="ignore")
    writer.writeheader()
    for r in rows:
        writer.writerow({k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in r.items()})
    return out.getvalue()


def export_zip(session: Session, company: Company) -> bytes:
    """Everything the company owns in the base, as spreadsheets (CSV ;) +
    the FEC: its own data, nothing aggregated from other companies."""

    buf = io.BytesIO()
    acc = accounting(session, company.id)
    lines = []
    for d in session.query(CommercialDocument).filter_by(company_id=company.id).all():
        for ln in d.lines:
            p = session.get(Product, ln.product_id) if ln.product_id else None
            lines.append({"document": d.number, "type": kind_label(d.kind), "produit": p.name if p else ln.description, "reference": p.sku if p else None, "quantite": ln.quantity, "prix_unitaire_ht": ln.unit_price, "cout_prevu": ln.planned_unit_cost})
    ecritures = [{"num": e["number"], "date": e["date"], "journal": e["journal"], "piece": e["piece"], **ln} for e in acc["entries"] for ln in e["lines"]]
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("clients.csv", "﻿" + _csv(customers_sheet(session, company.id)))
        z.writestr("fournisseurs.csv", "﻿" + _csv(suppliers_sheet(session, company.id)))
        z.writestr("produits.csv", "﻿" + _csv(listing_sheet(session, company.id)))
        z.writestr("ventes.csv", "﻿" + _csv(documents_sheet(session, company.id, "sales")))
        z.writestr("achats.csv", "﻿" + _csv(documents_sheet(session, company.id, "purchases")))
        z.writestr("lignes_documents.csv", "﻿" + _csv(lines))
        z.writestr("ecritures.csv", "﻿" + _csv(ecritures))
        z.writestr("balance.csv", "﻿" + _csv(acc["balance"]))
        z.writestr("FEC.txt", fec_csv(session, company))
        z.writestr("LISEZ-MOI.txt", f"Export complet des données de {company.name}, le {_now().strftime('%d/%m/%Y %H:%M')} (UTC).\nFichiers CSV séparés par des points-virgules, ouvrables dans Excel.\n{acc['note']}\n")
    return buf.getvalue()


def _history_facts(session: Session, company_id) -> dict:
    """A compact, factual digest of the history the question is answered from."""

    docs = session.query(CommercialDocument).filter_by(company_id=company_id).all()
    by_month: dict = defaultdict(lambda: {"ventes_ht": 0.0, "achats_ht": 0.0})
    by_customer: dict = defaultdict(float)
    by_supplier: dict = defaultdict(float)
    by_product: dict = defaultdict(lambda: {"qte_vendue": 0.0, "ca_ht": 0.0})
    for d in docs:
        total = doc_total(d) or 0
        month = _aware(d.issued_at or d.created_at).strftime("%Y-%m")
        if d.kind == K.CUSTOMER_INVOICE and d.status in INVOICE_BOOKED[d.kind]:
            by_month[month]["ventes_ht"] += total
            by_customer[_party_name(session, d) or "?"] += total
            for ln in d.lines:
                p = session.get(Product, ln.product_id) if ln.product_id else None
                key = p.name if p else (ln.description or "?")
                by_product[key]["qte_vendue"] += ln.quantity
                by_product[key]["ca_ht"] += ln.quantity * (ln.unit_price or 0)
        elif d.kind == K.SUPPLIER_INVOICE and d.status in INVOICE_BOOKED[d.kind]:
            by_month[month]["achats_ht"] += total
            by_supplier[_party_name(session, d) or "?"] += total
    recent = sorted(docs, key=lambda d: _aware(d.issued_at or d.created_at), reverse=True)[:60]
    return {
        "mois": {m: {k: round(v, 2) for k, v in vals.items()} for m, vals in sorted(by_month.items())},
        "clients_ca_ht": {k: round(v, 2) for k, v in sorted(by_customer.items(), key=lambda x: -x[1])},
        "fournisseurs_achats_ht": {k: round(v, 2) for k, v in sorted(by_supplier.items(), key=lambda x: -x[1])},
        "produits": {k: {kk: round(vv, 2) for kk, vv in v.items()} for k, v in sorted(by_product.items(), key=lambda x: -x[1]["ca_ht"])[:40]},
        "documents_recents": [{"numero": d.number, "type": kind_label(d.kind), "statut": status_label(d.kind, d.status), "date": _aware(d.issued_at or d.created_at).strftime("%Y-%m-%d"), "tiers": _party_name(session, d), "total_ht": doc_total(d)} for d in recent],
    }


def ask_history(session: Session, company_id, question: str) -> dict:
    question = (question or "").strip()
    if not question:
        raise ValueError("Posez une question")
    facts = _history_facts(session, company_id)
    if perplexity._openrouter_on():
        try:
            answer = perplexity.chat(
                "Tu es l'assistant de données d'une entreprise de négoce. Réponds en français, en 2 à 6 phrases, UNIQUEMENT à partir des "
                "données JSON fournies (historique de l'entreprise). Cite les chiffres et numéros de documents utiles. Si les données ne "
                "permettent pas de répondre, dis-le clairement et indique quelle donnée manque.",
                f"Question : {question}\n\nDonnées :\n{json.dumps(facts, ensure_ascii=False)[:24000]}",
                timeout=60.0,
            )
            return {"mode": "ia", "answer": answer, "matches": _search_docs(session, company_id, question)}
        except Exception:
            pass
    return {"mode": "recherche", "answer": _rule_answer(facts, question), "matches": _search_docs(session, company_id, question)}


def _search_docs(session: Session, company_id, question: str) -> list[dict]:
    words = [w for w in re.split(r"[^a-z0-9\-]+", norm(question)) if len(w) >= 3]
    if not words:
        return []
    out = []
    for d in session.query(CommercialDocument).filter_by(company_id=company_id).all():
        party = _party_name(session, d) or ""
        products = " ".join((session.get(Product, ln.product_id).name if ln.product_id else (ln.description or "")) for ln in d.lines)
        hay = norm(f"{d.number} {kind_label(d.kind)} {party} {d.title or ''} {products}")
        score = sum(1 for w in words if w in hay)
        if score:
            out.append((score, _doc_row(session, d)))
    out.sort(key=lambda x: (-x[0], -(_aware(x[1]["date"]).timestamp())))
    return [r for _, r in out[:15]]


def _rule_answer(facts: dict, question: str) -> str:
    q = norm(question)
    for name, amount in facts["clients_ca_ht"].items():
        if norm(name) and norm(name).split(" ")[0] in q:
            return f"{name} a été facturé {amount:,.2f} € HT au total sur l'historique.".replace(",", " ")
    for name, amount in facts["fournisseurs_achats_ht"].items():
        if norm(name) and norm(name).split(" ")[0] in q:
            return f"Vous avez acheté {amount:,.2f} € HT à {name} sur l'historique.".replace(",", " ")
    for name, vals in facts["produits"].items():
        if any(w in q for w in norm(name).split(" ") if len(w) >= 5):
            return f"{name} : {vals['qte_vendue']:g} unité(s) vendue(s) pour {vals['ca_ht']:,.2f} € HT.".replace(",", " ")
    if "meilleur client" in q or "plus gros client" in q or ("client" in q and "top" in q):
        top = list(facts["clients_ca_ht"].items())[:3]
        if top:
            return "Vos plus gros clients : " + ", ".join(f"{n} ({a:,.0f} € HT)".replace(",", " ") for n, a in top) + "."
    if facts["mois"]:
        last = list(facts["mois"].items())[-3:]
        return "Derniers mois : " + " ; ".join(f"{m} : ventes {v['ventes_ht']:,.0f} € HT, achats {v['achats_ht']:,.0f} € HT".replace(",", " ") for m, v in last) + ". Voici les documents liés à votre question."
    return "Aucune donnée d'historique ne correspond encore à cette question."
