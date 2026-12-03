"""V4 customer requests inbox: the price requests that arrived by e-mail,
phone, SMS or WhatsApp, found in the messages already in the base.

    connected mailbox (Gmail / Outlook, read-only)  ┐
    phone calls / SMS / WhatsApp noted by the team   ├─> Communication (inbound)
    website contact / quote form                    ┘
      -> tied to a customer (the message's customer, its contact, or the
         sender's address)
      -> recognised as a price request (wording + products/brands of the base)
      -> "pending" until a customer request / quote is created from it
         (ObjectLink communication -concerns-> customer request).

Every line the assistant reads keeps WHERE it read it ("E-mail du 11/11/2026
à 17h04 de Nadia Faure"), and recommendations are given at each step for an
assisted quote as well as for a quote built by hand.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.core.entities import (
    CommercialDocument,
    CommercialDocumentLine,
    Communication,
    Contact,
    Customer,
    DocumentKind,
    ObjectLink,
    Product,
    RelatedEntityType,
)
from app.core.entities.communication import CommunicationDirection
from app.trade import service as trade

K = DocumentKind
PARIS = ZoneInfo("Europe/Paris")
CHANNELS = {
    "email": ("E-mail", "l'e-mail"), "phone": ("Appel", "l'appel"), "sms": ("SMS", "le SMS"), "whatsapp": ("WhatsApp", "le message WhatsApp"),
    "website": ("Formulaire du site", "le formulaire"), "message": ("Message", "le message"), "visit": ("Visite au comptoir", "la visite"),
}  # fmt: skip
MANUAL_CHANNELS = ("phone", "sms", "whatsapp", "email", "visit", "message")
REQUEST_WORDS = re.compile(
    r"\b(devis|chiffr\w*|cotation|prix|tarifs?|combien|besoin|command\w*|disponib\w*|dispo|stock|livr\w*|r[ée]f[ée]rences?|quantit\w*)\b", re.IGNORECASE
)
NOT_A_REQUEST = "not_a_request"  # stored in Communication.purpose when the person dismisses it
LOOKBACK_DAYS = 60


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _email(value: str | None) -> str | None:
    if not value:
        return None
    m = re.search(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", value)
    return m.group(0).lower() if m else None


def _index(session: Session, company_id: uuid.UUID) -> dict:
    """Contacts and customers by e-mail, read once for a whole list of messages."""

    contacts = session.query(Contact).filter_by(company_id=company_id).all()  # also fills the identity map
    customers = session.query(Customer).filter_by(company_id=company_id).all()
    return {
        "contact_by_email": {c.email.lower(): c for c in contacts if c.email},
        "customer_by_email": {c.email.lower(): c for c in customers if c.email},
    }


def customer_of(session: Session, comm: Communication, index: dict | None = None) -> tuple[Customer | None, Contact | None]:
    contact = session.get(Contact, comm.contact_id) if comm.contact_id else None
    customer_id = None
    if comm.related_entity_type == RelatedEntityType.CUSTOMER:
        customer_id = comm.related_entity_id
    elif contact is not None and contact.related_entity_type == RelatedEntityType.CUSTOMER:
        customer_id = contact.related_entity_id
    else:
        address = _email(comm.from_address)
        if address:
            if index is not None:
                contact = contact or index["contact_by_email"].get(address)
            else:
                contact = contact or session.query(Contact).filter_by(company_id=comm.company_id, email=address).first()
            if contact is not None and contact.related_entity_type == RelatedEntityType.CUSTOMER:
                customer_id = contact.related_entity_id
            else:
                if index is not None:
                    found = index["customer_by_email"].get(address)
                else:
                    found = session.query(Customer).filter(Customer.company_id == comm.company_id, Customer.email.ilike(address)).first()
                customer_id = found.id if found else None
    customer = session.get(Customer, customer_id) if customer_id else None
    if customer is not None and customer.company_id != comm.company_id:
        customer = None
    return customer, contact


def sender_name(comm: Communication, contact: Contact | None) -> str:
    if contact is not None and contact.name:
        return contact.name
    raw = comm.from_address or ""
    name = raw.split("<")[0].strip().strip('"')
    return name or raw or "expéditeur inconnu"


def when_label(at: datetime) -> str:
    local = _aware(at).astimezone(PARIS)
    return f"{local.strftime('%d/%m/%Y')} à {local.hour}h{local.minute:02d}"


def source_label(comm: Communication, contact: Contact | None, customer: Customer | None) -> str:
    """'E-mail du 11/11/2026 à 17h04 de Nadia Faure (Mairie de Saint-Cloud)'."""

    channel = CHANNELS.get(comm.channel, (comm.channel.capitalize(), comm.channel))[0]
    who = sender_name(comm, contact)
    if customer is not None and customer.name.split(" ")[0].lower() not in who.lower():
        who += f" ({customer.name})"
    return f"{channel} du {when_label(comm.occurred_at)} de {who}"


def _text(comm: Communication) -> str:
    return "\n".join(x for x in (comm.subject, comm.body) if x)


def looks_like_request(session: Session, company_id: uuid.UUID, comm: Communication) -> bool:
    text = _text(comm)
    if not text.strip():
        return False
    if comm.channel in {"phone", "sms", "whatsapp", "visit", "message"} and comm.source == "manual":
        return True  # noted by the team as a customer request
    if not REQUEST_WORDS.search(text):
        return False
    for item in trade._heuristic_items(text):
        if trade.match_products(session, company_id, item["query"], limit=1) or trade.detect_brand(session, company_id, item["query"]):
            return True
    return False


def _treated_by(session: Session, comm: Communication) -> CommercialDocument | None:
    link = (
        session.query(ObjectLink)
        .filter_by(source_type="communication", source_id=comm.id, target_type="commercial_document", relation="concerns")
        .order_by(ObjectLink.created_at.desc())
        .first()
    )
    if link is None:
        return None
    doc = session.get(CommercialDocument, link.target_id)
    if doc is None:
        return None
    if doc.kind == K.CUSTOMER_REQUEST:
        quote = (
            session.query(CommercialDocument)
            .join(ObjectLink, (ObjectLink.source_id == CommercialDocument.id) & (ObjectLink.source_type == "commercial_document"))
            .filter(ObjectLink.target_id == doc.id, ObjectLink.relation == "derived_from", CommercialDocument.kind == K.CUSTOMER_QUOTE)
            .first()
        )
        return quote or doc
    return doc


def _excerpt(text: str, limit: int = 220) -> str:
    flat = re.sub(r"\s+", " ", text or "").strip()
    return flat if len(flat) <= limit else flat[: limit - 1].rstrip() + "…"


def request_out(session: Session, comm: Communication, customer: Customer | None, contact: Contact | None, treated: CommercialDocument | None) -> dict:
    age_hours = max(0.0, (_now() - _aware(comm.occurred_at)).total_seconds() / 3600)
    return {
        "id": comm.id, "channel": comm.channel, "channel_label": CHANNELS.get(comm.channel, (comm.channel, comm.channel))[0],
        "occurred_at": comm.occurred_at, "from_name": sender_name(comm, contact), "from_address": comm.from_address,
        "subject": comm.subject, "excerpt": _excerpt(comm.body or comm.subject or ""), "body": comm.body,
        "customer": {"id": customer.id, "name": customer.name} if customer else None,
        "source_label": source_label(comm, contact, customer), "age_hours": round(age_hours, 1),
        "treated": {"id": treated.id, "number": treated.number, "kind": treated.kind.value, "status": treated.status} if treated else None,
        "noted_by_hand": comm.source == "manual",
    }  # fmt: skip


def customer_requests(session: Session, company_id: uuid.UUID, *, customer_id: uuid.UUID | None = None, include_treated: bool = False, limit: int = 50) -> list[dict]:
    """The price requests customers sent, newest first; pending ones only by default."""

    since = _now() - timedelta(days=LOOKBACK_DAYS)
    q = session.query(Communication).filter(
        Communication.company_id == company_id, Communication.direction == CommunicationDirection.INBOUND, Communication.status == "received",
        Communication.occurred_at >= since,
    )  # fmt: skip
    if customer_id is not None:
        q = q.filter((Communication.related_entity_id == customer_id) | (Communication.related_entity_id.is_(None)))
    index = _index(session, company_id)
    linked = {
        sid for (sid,) in session.query(ObjectLink.source_id).filter(
            ObjectLink.company_id == company_id, ObjectLink.source_type == "communication", ObjectLink.target_type == "commercial_document", ObjectLink.relation == "concerns",
        )
    }  # fmt: skip
    out = []
    for comm in q.order_by(Communication.occurred_at.desc()).limit(400).all():
        if comm.purpose == NOT_A_REQUEST:
            continue
        if comm.source != "manual" and not REQUEST_WORDS.search(_text(comm)):
            continue  # cheap test first: most messages are not price requests
        customer, contact = customer_of(session, comm, index)
        if customer is None or (customer_id is not None and customer.id != customer_id):
            continue
        if not looks_like_request(session, company_id, comm):
            continue
        treated = _treated_by(session, comm) if comm.id in linked else None
        if treated is not None and not include_treated:
            continue
        out.append(request_out(session, comm, customer, contact, treated))
        if len(out) >= limit:
            break
    return out


def _comm(session: Session, company_id: uuid.UUID, comm_id: uuid.UUID) -> Communication:
    comm = session.get(Communication, comm_id)
    if comm is None or comm.company_id != company_id:
        raise trade.TradeError("Message introuvable")
    return comm


def _quoted_line(text: str, query: str) -> str | None:
    """The sentence of the message the item was read from (shown as a quote)."""

    tokens = set(trade._tokens(query))
    best, score = None, 0
    for line in re.split(r"[\n;]+|(?<=[.!?])\s+|,\s+(?=\d)|\s+et\s+(?=\d)", text):
        hit = len(tokens & set(trade._tokens(line)))
        if hit > score:
            best, score = line.strip(" -•*\t"), hit
    return _excerpt(best, 160) if best else None


def analyze_communications(session: Session, company_id: uuid.UUID, comm_ids: list[uuid.UUID], *, use_llm: bool = True) -> dict:
    """Reads one or several customer messages; every line says which message it comes from."""

    if not comm_ids:
        raise trade.TradeError("Choisissez au moins une demande")
    proposals, readers, sources = [], set(), []
    for comm_id in dict.fromkeys(comm_ids):
        comm = _comm(session, company_id, comm_id)
        customer, contact = customer_of(session, comm)
        label = source_label(comm, contact, customer)
        sources.append({"communication_id": comm.id, "label": label, "channel": comm.channel, "occurred_at": comm.occurred_at, "subject": comm.subject, "body": comm.body, "customer_id": customer.id if customer else None})
        result = trade.analyze_request(session, company_id, comm.body or comm.subject or "", use_llm=use_llm)
        readers.add(result["reader"])
        for p in result["items"]:
            p["source"] = {"communication_id": comm.id, "label": label, "quote": _quoted_line(_text(comm), p["query"])}
            proposals.append(p)
    prefix = f"{len(sources)} message(s) lu(s) : " if len(sources) > 1 else ""
    out = trade.summarize(session, company_id, proposals, "ia" if "ia" in readers else "règles", prefix)
    out["sources"] = sources
    return out


def record_request(
    session: Session, company_id: uuid.UUID, *, customer_id: uuid.UUID, channel: str, body: str, occurred_at: datetime | None = None,
    from_name: str | None = None, subject: str | None = None,
) -> Communication:  # fmt: skip
    """A request received by phone, SMS, WhatsApp or at the counter, noted in
    a few words by the team (until the telephony / messaging is connected)."""

    if channel not in MANUAL_CHANNELS:
        raise trade.TradeError("Canal inconnu")
    if not (body or "").strip():
        raise trade.TradeError("Notez ce que le client demande")
    customer = session.get(Customer, customer_id)
    if customer is None or customer.company_id != company_id:
        raise trade.TradeError("Client introuvable")
    contact = None
    if from_name:
        contact = session.query(Contact).filter_by(company_id=company_id, name=from_name.strip(), related_entity_type=RelatedEntityType.CUSTOMER, related_entity_id=customer.id).first()
    contact = contact or session.query(Contact).filter_by(company_id=company_id, related_entity_type=RelatedEntityType.CUSTOMER, related_entity_id=customer.id).first()
    label = CHANNELS[channel][0]
    comm = Communication(
        company_id=company_id, channel=channel, direction=CommunicationDirection.INBOUND, status="received", source="manual",
        subject=(subject or f"{label} : demande de prix")[:255], body=body.strip()[:8000], occurred_at=occurred_at or _now(),
        from_address=(from_name or (contact.name if contact else None) or customer.name)[:255], contact_id=contact.id if contact else None,
        related_entity_type=RelatedEntityType.CUSTOMER, related_entity_id=customer.id,
    )  # fmt: skip
    session.add(comm)
    session.commit()
    return comm


def dismiss(session: Session, company_id: uuid.UUID, comm_id: uuid.UUID) -> None:
    comm = _comm(session, company_id, comm_id)
    comm.purpose = NOT_A_REQUEST
    session.commit()


# --- Channels: what is connected, what to connect ---------------------------------------


def channels(session: Session, company_id: uuid.UUID) -> dict:
    from app.configuration import service as config_service
    from app.connectors import oauth

    config = config_service.get_configuration(session, company_id)
    tools = config.get("tools") or {}
    mail_oauth = [p for p in oauth.status(session, company_id) if p["connected"]]
    synced = session.query(Communication.id).filter(Communication.company_id == company_id, Communication.source.like("oauth_%")).first() is not None
    mail = bool(mail_oauth) or synced or config_service.service_state(config, "mail") == "connected"
    whatsapp = (tools.get("whatsapp_business") or {}).get("connection") == "connected"
    noted = session.query(Communication.id).filter(Communication.company_id == company_id, Communication.source == "manual", Communication.direction == CommunicationDirection.INBOUND).first() is not None
    items = [
        {
            "key": "email", "label": "Boîte mail", "connected": mail,
            "account": mail_oauth[0]["account"] if mail_oauth else None,
            "why": "Les demandes de prix de vos clients arrivent d'elles-mêmes dans le devis, avec l'e-mail d'origine cité.",
            "how": "Autorisez Gmail ou Outlook en lecture seule (2 minutes). Rien n'est jamais envoyé sans vous.", "href": "/?service=mail#setup",
        },
        {
            "key": "phone", "label": "Téléphone", "connected": False,
            "why": "Les appels clients deviennent des demandes traçables : qui a appelé, quand, pour quoi.",
            "how": "En attendant la téléphonie connectée, notez l'appel en quelques mots dans le devis assisté.", "href": "/data/devis-assiste#noter",
        },
        {
            "key": "messages", "label": "SMS et WhatsApp", "connected": whatsapp,
            "why": "Les commandes envoyées par message ne se perdent plus dans un téléphone.",
            "how": "Déclarez WhatsApp Business dans Configuration → Outils, ou notez le message reçu dans le devis assisté.", "href": "/settings",
        },
    ]  # fmt: skip
    missing = [c for c in items if not c["connected"]]
    return {"channels": items, "missing": len(missing), "all_connected": not missing, "noted_by_hand": noted}


# --- Recommendations at each step ------------------------------------------------------


def _rec(step: str, level: str, text: str, line: int | None = None) -> dict:
    return {"step": step, "level": level, "text": text, "line": line}


def _last_price_to(session: Session, customer_id: uuid.UUID, product_id: uuid.UUID) -> tuple[float, str, datetime] | None:
    row = (
        session.query(CommercialDocumentLine, CommercialDocument)
        .join(CommercialDocument, CommercialDocumentLine.document_id == CommercialDocument.id)
        .filter(CommercialDocument.customer_id == customer_id, CommercialDocumentLine.product_id == product_id,
                CommercialDocument.kind.in_([K.CUSTOMER_QUOTE, K.CUSTOMER_INVOICE]), CommercialDocumentLine.unit_price.isnot(None))
        .order_by(CommercialDocument.created_at.desc())
        .first()
    )  # fmt: skip
    if row is None:
        return None
    line, doc = row
    return line.unit_price, doc.number, doc.issued_at or doc.created_at


def recommend(session: Session, company_id: uuid.UUID, *, customer_id: uuid.UUID | None, lines: list[dict], source_ids: list[uuid.UUID] | None = None) -> list[dict]:
    """What the AI advises for the quote being built, by step: customer,
    lines, prices, sending. Same advice whether the lines were read by the AI
    or typed by hand. `lines`: [{product_id?, description, quantity, unit_price?}]."""

    from app.workspace.service import customers_sheet

    recs: list[dict] = []
    # 1. Customer
    if customer_id is None:
        recs.append(_rec("client", "info", "Choisissez le client : ses demandes reçues, ses conditions de paiement et son encours s'afficheront."))
    else:
        customer = session.get(Customer, customer_id)
        row = next((r for r in customers_sheet(session, company_id) if r["id"] == str(customer_id)), None)
        if customer is not None and row is not None:
            if row["over_limit"]:
                recs.append(_rec("client", "danger", f"Encours de {row['outstanding']:,.2f} € au-dessus du plafond de {row['credit_limit']:,.0f} € : demandez un acompte ou le règlement des factures en retard avant d'envoyer.".replace(",", " ")))
            elif row["outstanding"]:
                recs.append(_rec("client", "warning", f"{row['outstanding']:,.2f} € restent à encaisser chez ce client.".replace(",", " ")))
            if customer.segment == "Collectivité":
                recs.append(_rec("client", "info", "Collectivité : indiquez la validité du devis et le délai de paiement par mandat administratif (souvent 30 à 60 jours)."))
            if row["conversion"] is not None:
                recs.append(_rec("client", "info", f"Ce client accepte {round(row['conversion'] * 100)} % de vos devis ({customer.payment_terms or 'conditions non renseignées'})."))
            pending = customer_requests(session, company_id, customer_id=customer_id)
            others = [r for r in pending if r["id"] not in set(source_ids or [])]
            if others:
                recs.append(_rec("client", "warning", f"{len(others)} autre(s) demande(s) de ce client en attente : {others[0]['source_label']}. Vous pouvez les regrouper dans ce devis."))
    # Age of the request(s)
    for sid in source_ids or []:
        comm = session.get(Communication, sid)
        if comm is None or comm.company_id != company_id:
            continue
        hours = (_now() - _aware(comm.occurred_at)).total_seconds() / 3600
        if hours >= 24:
            recs.append(_rec("client", "warning", f"Demande reçue il y a {int(hours // 24)} jour(s) : répondez aujourd'hui, au moins avec un premier chiffrage."))
    # 2-3. Lines and prices
    if not lines:
        recs.append(_rec("lignes", "info", "Ajoutez les produits demandés : tapez une référence, une marque ou un nom, l'IA propose le produit de la base."))
    ht = cost_total = 0.0
    for i, ln in enumerate(lines):
        qty = float(ln.get("quantity") or 0)
        price = ln.get("unit_price")
        product = session.get(Product, uuid.UUID(str(ln["product_id"]))) if ln.get("product_id") else None
        if product is not None and product.company_id != company_id:
            product = None
        name = product.name if product else (ln.get("description") or f"Ligne {i + 1}")
        if product is None:
            brand = trade.detect_brand(session, company_id, name)
            dist = trade.distributors_for(session, company_id, brand)
            recs.append(_rec("lignes", "warning", f"« {name} » n'est pas dans la base : il sera créé. " + (f"Demandez le prix à {', '.join(d['name'] for d in dist[:3])} (distributeurs {brand})." if dist else "L'IA cherchera des fournisseurs."), i))
            if price is not None:
                ht += price * qty
            continue
        cost = trade.best_cost(session, product)
        margin = trade.margin_for(product)
        stock = trade.stock_of(session, product.id)
        if cost.unit_cost is None:
            dist = trade.distributors_for(session, company_id, product.brand)
            recs.append(_rec("prix", "warning", f"{name} : aucun prix d'achat connu. " + (f"Cochez « Demander » : {', '.join(d['name'] for d in dist[:3])} distribuent {product.brand}." if dist else "Aucun distributeur connu : l'IA sourcera des alternatives."), i))
        elif cost.stale:
            recs.append(_rec("prix", "warning", f"{name} : {cost.label.lower()}. Faites confirmer le prix avant d'envoyer, ou précisez « prix sous réserve ».", i))
        suggested = trade.price_at_margin(cost.unit_cost, margin)
        if price is None:
            if suggested is not None:
                recs.append(_rec("prix", "info", f"{name} : prix conseillé {suggested:.2f} € HT (marge cible {round(margin * 100)} %).", i))
        elif cost.unit_cost is not None and price > 0:
            rate = (price - cost.unit_cost) / price
            if rate < 0:
                recs.append(_rec("prix", "danger", f"{name} : vendu sous le prix d'achat ({cost.unit_cost:.2f} €). Prix conseillé {suggested:.2f} € HT.", i))
            elif rate < margin - 0.02:
                recs.append(_rec("prix", "warning", f"{name} : marge de {round(rate * 100)} %, sous la cible de {round(margin * 100)} %. Prix conseillé {suggested:.2f} € HT.", i))
        if customer_id is not None:
            last = _last_price_to(session, customer_id, product.id)
            if last is not None and price is not None and abs(last[0] - price) / max(last[0], 0.01) > 0.05:
                recs.append(_rec("prix", "info", f"{name} : dernier prix fait à ce client {last[0]:.2f} € ({last[1]}, {_aware(last[2]).astimezone(PARIS).strftime('%d/%m/%Y')}).", i))
        if qty > 0:
            if stock["physical"] >= qty:
                recs.append(_rec("lignes", "success", f"{name} : {int(stock['physical'])} en dépôt, livrable tout de suite.", i))
            elif stock["supplier"] >= qty:
                best = max(stock["suppliers"], key=lambda s: s["quantity"]) if stock["suppliers"] else None
                recs.append(_rec("lignes", "info", f"{name} : {int(stock['physical'])} en dépôt, le reste chez {best['name'] if best else 'nos fournisseurs'}. Indiquez le délai sur le devis.", i))
            else:
                recs.append(_rec("lignes", "warning", f"{name} : stock insuffisant chez nous et chez nos fournisseurs. Proposez un délai ou une alternative.", i))
        ht += (price or 0) * qty
        cost_total += (cost.unit_cost or 0) * qty
    # 4. Sending
    if lines:
        missing = sum(1 for ln in lines if ln.get("unit_price") is None)
        if missing:
            recs.append(_rec("envoi", "info", f"{missing} ligne(s) sans prix : le devis partira en brouillon, les prix s'ajouteront dès que les fournisseurs répondent."))
        elif ht > 0:
            rate = (ht - cost_total) / ht if cost_total else None
            recs.append(_rec("envoi", "success", f"Devis complet : {ht:,.2f} € HT".replace(",", " ") + (f", marge {round(rate * 100)} %." if rate is not None else ".") + " Créez-le : il reste en brouillon jusqu'à votre validation."))
    return recs
