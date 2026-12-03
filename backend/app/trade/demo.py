"""V4 example data: a hardware / building-supplies trading company (négoce
quincaillerie - BTP). Loaded on demand ("Charger l'exemple") into the
caller's own company, so anyone can explore the V4 Données tab with
realistic flows. Every value is SIMULATED demo data; brands are real
product brands, distributors and customers are fictional.

Idempotent: a second call does nothing.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.billing.service import record_payment
from app.core.entities import (
    Communication,
    Company,
    Contact,
    Customer,
    DocumentKind,
    Product,
    ProductSupplier,
    RelatedEntityType,
    StockKind,
    StockPosition,
    Supplier,
    SupplierBrand,
    ValueBasis,
)
from app.core.entities.communication import CommunicationDirection
from app.core.events.bus import EventBus
from app.transactions.lifecycle import allowed_transitions
from app.transactions.service import DocumentInput, LineInput, change_status, create_document, derive_document

K = DocumentKind
MARKER = "Exemple V4"
PARIS = ZoneInfo("Europe/Paris")

SUPPLIERS = [
    # name, city, email, phone, response_days, franco, terms, brands [(brand, official, discount)]
    ("Distrifix Île-de-France", "Gennevilliers", "commandes@distrifix-idf.example", "01 47 00 12 34", 2, 450, "30 jours fin de mois", [("Fischer", True, 0.38), ("Bosch Professional", False, 0.22)]),
    ("Quincaillerie Pro Ouest", "Nantes", "devis@qpo.example", "02 40 00 56 78", 3, 600, "45 jours", [("Fischer", True, 0.35), ("Vachette", True, 0.30), ("Abus", True, 0.33)]),
    ("Sécuri-Distribution Lyon", "Vénissieux", "achats@securi-distribution.example", "04 72 00 90 12", 2, 500, "30 jours", [("Vachette", True, 0.32), ("Abus", True, 0.35)]),
    ("ElecNégoce Sud", "Marseille", "pro@elecnegoce.example", "04 91 00 34 56", 1, 300, "30 jours", [("Legrand", True, 0.40)]),
    ("Outillage Martin & Fils", "Lille", "contact@outillage-martin.example", "03 20 00 78 90", 2, 800, "60 jours", [("Bosch Professional", True, 0.30)]),
]
PRODUCTS = [
    # sku, name, brand, mfr ref, category, unit, sale, specs, [(supplier idx, supplier ref, price, lead days, months since confirmed)], physical stock
    ("FIX-0001", "Cheville Fischer DuoPower 8x40 (boîte de 100)", "Fischer", "555008", "Fixation", "boîte", 13.90, {"Diamètre": "8 mm", "Longueur": "40 mm", "Matériau": "nylon bi-composant"}, [(0, "DFX-555008", 8.20, 2, 0), (1, "QPO-F555008", 8.45, 3, 1)], 46),
    ("FIX-0002", "Cheville Fischer SX Plus 10x50 (boîte de 50)", "Fischer", "568010", "Fixation", "boîte", 12.50, {"Diamètre": "10 mm", "Longueur": "50 mm"}, [(0, "DFX-568010", 7.10, 2, 0)], 30),
    ("FIX-0003", "Goujon d'ancrage Fischer FAZ II 10/20 (boîte de 50)", "Fischer", "095859", "Fixation", "boîte", 96.00, {"Filetage": "M10", "Épaisseur fixable": "20 mm", "Agrément": "ETA option 1"}, [(0, "DFX-095859", 58.00, 3, 3), (1, "QPO-F095859", 61.20, 4, 2)], 6),
    ("FIX-0004", "Résine de scellement Fischer FIS V 360 S", "Fischer", "519400", "Fixation", "cartouche", 24.90, {"Volume": "360 ml", "Usage": "béton, maçonnerie"}, [(1, "QPO-F519400", 14.80, 3, 1)], 0),
    ("SER-0001", "Serrure 3 points Vachette A2P* V5200", "Vachette", "V5200", "Serrurerie", "u", 289.00, {"Certification": "A2P 1 étoile", "Points": "3", "Axe": "50 mm"}, [(1, "QPO-V5200", 172.00, 5, 1), (2, "SDL-VAC-V5200", 168.50, 4, 0)], 8),
    ("SER-0002", "Cylindre Vachette Radial NT+ 30x30", "Vachette", "RADNT3030", "Serrurerie", "u", 129.00, {"Dimensions": "30 x 30 mm", "Clés": "5 fournies"}, [(2, "SDL-VAC-RNT3030", 74.00, 3, 0)], 12),
    ("SER-0003", "Cadenas Abus 83/50 laiton", "Abus", "83/50", "Serrurerie", "u", 39.90, {"Largeur": "50 mm", "Anse": "acier cémenté"}, [(1, "QPO-A8350", 21.50, 3, 2), (2, "SDL-ABU-8350", 22.10, 2, 0)], 0),
    ("SER-0004", "Cylindre Abus Bravus 3500 MX 35x35", "Abus", "BR3500MX", "Serrurerie", "u", 145.00, {"Dimensions": "35 x 35 mm", "Certification": "A2P 2 étoiles"}, [(2, "SDL-ABU-BR3500", 86.00, 4, 1)], 4),
    ("OUT-0001", "Perforateur Bosch Professional GBH 2-28 F", "Bosch Professional", "0611267600", "Outillage", "u", 389.00, {"Puissance": "880 W", "Énergie de frappe": "3,2 J", "Mandrin": "SDS-plus + changement rapide"}, [(4, "OMF-0611267600", 255.00, 2, 0), (0, "DFX-B0611267600", 268.00, 4, 5)], 3),
    ("OUT-0002", "Disque diamant Bosch Expert 230 mm", "Bosch Professional", "2608603626", "Outillage", "u", 64.00, {"Diamètre": "230 mm", "Usage": "béton armé"}, [(4, "OMF-2608603626", 36.50, 2, 0)], 15),
    ("ELE-0001", "Interrupteur va-et-vient Legrand Céliane", "Legrand", "067001", "Électricité", "u", 12.40, {"Calibre": "10 AX", "Finition": "blanc"}, [(3, "ENS-LEG-067001", 6.90, 1, 0)], 120),
    ("ELE-0002", "Tableau électrique Legrand 13 modules", "Legrand", "401211", "Électricité", "u", 38.50, {"Rangées": "1", "Modules": "13", "Indice": "IP40"}, [(3, "ENS-LEG-401211", 22.40, 2, 1)], 9),
    ("FIX-0005", "Cheville chimique Hilti HIT-HY 200-R", "Hilti", "2022793", "Fixation", "cartouche", None, {"Volume": "500 ml"}, [], 0),
]
CUSTOMERS = [
    # name, segment, city, email, phone, terms, credit limit, contact
    ("Serrurerie Dupont & Fils", "Artisan", "Boulogne-Billancourt", "atelier@serrurerie-dupont.example", "01 46 00 11 22", "30 jours", 8000, "Marc Dupont"),
    ("BTP Rénov 92", "Entreprise", "Nanterre", "achats@btprenov92.example", "01 41 00 33 44", "45 jours fin de mois", 25000, "Sophie Benali"),
    ("Menuiserie Leroy", "Artisan", "Versailles", "contact@menuiserie-leroy.example", "01 39 00 55 66", "30 jours", 6000, "Paul Leroy"),
    ("Mairie de Saint-Cloud — services techniques", "Collectivité", "Saint-Cloud", "services.techniques@mairie-stcloud.example", "01 47 00 77 88", "60 jours (mandat administratif)", None, "Nadia Faure"),
    ("Électricité Morel", "Artisan", "Rueil-Malmaison", "morel.elec@example.com", "06 12 00 99 00", "30 jours", 5000, "Julien Morel"),
]


def _go(session: Session, bus: EventBus, doc, *statuses: str, at: datetime | None = None) -> None:
    for status in statuses:
        if status in allowed_transitions(doc.kind, doc.status):
            change_status(session, bus, doc, status, occurred_at=at)


def _date(doc, when: datetime, session: Session) -> None:
    doc.issued_at = when
    session.commit()


def _at(now: datetime, days: int, hour: int, minute: int) -> datetime:
    local = (now - timedelta(days=days)).astimezone(PARIS).replace(hour=hour, minute=minute, second=0, microsecond=0)
    return min(local.astimezone(timezone.utc), now - timedelta(minutes=20))


# Price requests received from customers, as they arrive in a connected mailbox
# or as the team notes a call / SMS. Four are waiting for a quote; Dupont's was
# already turned into a quote (sales G); the last e-mail is not a request.
INBOUND = [
    # key, customer idx, channel, (days ago, hour, minute), subject, body, manual
    ("mairie", 3, "email", (2, 17, 4), "Demande de devis cadenas vestiaires gymnase",
     "Bonjour,\n\nPour l'équipement des vestiaires du gymnase Coubertin, pourriez-vous nous établir un devis pour :\n- 25 cadenas Abus 83/50 laiton\n- 6 cylindres Abus Bravus 3500 35x35\n\nLivraison aux services techniques, 14 rue Dailly.\n\nCordialement,\nNadia Faure\nServices techniques", False),
    ("renov", 1, "phone", (1, 9, 12), "Appel : chevilles et résine pour lundi",
     "Sophie a appelé : besoin de 50 boîtes de chevilles Fischer SX Plus 10x50 et 8 cartouches de résine Fischer FIS V 360 S pour lundi, chantier de Nanterre. Rappeler avec un prix avant ce soir.", True),
    ("leroy", 2, "sms", (0, 7, 45), "SMS de Paul Leroy",
     "Salut, tu peux me faire un prix pour 3 serrures Vachette V5200 et 3 cylindres Radial NT+ 30x30 ? Merci. Paul", True),
    ("morel", 4, "email", (5, 11, 30), "Tableaux Legrand dispo ?",
     "Bonjour,\nIl me faudrait 2 tableaux électriques Legrand 13 modules et 40 interrupteurs va-et-vient Céliane. C'est dispo et à quel prix ?\nJulien Morel", False),
    ("dupont", 0, "email", (4, 8, 20), "Chiffrage chevilles et goujons",
     "Bonjour, pouvez-vous me chiffrer 20 boîtes de chevilles Fisher DuoPower 8x40, 10 goujons FAZ II 10/20 et 6 cartouches Hilti HIT-HY 200 ? Merci, Marc", False),
    ("thanks", 0, "email", (3, 16, 5), "Livraison bien reçue", "Bonjour, la livraison de mardi est bien arrivée, merci à votre chauffeur. Bonne journée, Marc", False),
]  # fmt: skip


def _inbound_requests(session: Session, company: Company, customers: list, now: datetime) -> dict:
    out = {}
    for key, idx, channel, (days, hour, minute), subject, body, manual in INBOUND:
        customer = customers[idx]
        contact = session.query(Contact).filter_by(company_id=company.id, related_entity_type=RelatedEntityType.CUSTOMER, related_entity_id=customer.id).first()
        address = f"{contact.name} <{customer.email}>" if channel == "email" else (contact.name if manual else customer.phone)
        comm = Communication(
            company_id=company.id, channel=channel, direction=CommunicationDirection.INBOUND, status="received", subject=subject, body=body,
            occurred_at=_at(now, days, hour, minute), from_address=address, contact_id=contact.id if contact else None,
            related_entity_type=RelatedEntityType.CUSTOMER, related_entity_id=customer.id,
            source="manual" if manual else "demo_email", external_id=None if manual else f"demo-v4-{key}-{company.id}",
        )  # fmt: skip
        session.add(comm)
        out[key] = comm
    session.commit()
    return out


def load_trade_demo(session: Session, bus: EventBus, company: Company) -> dict:
    if session.query(Supplier.id).filter_by(company_id=company.id, name=SUPPLIERS[0][0]).first() is not None:
        return {"skipped": True}
    now = datetime.now(timezone.utc)
    ago = lambda days: now - timedelta(days=days)  # noqa: E731

    suppliers = []
    for name, city, email, phone, resp, franco, terms, brands in SUPPLIERS:
        s = Supplier(company_id=company.id, name=name, country="France", city=city, email=email, phone=phone, response_days=resp, franco_amount=franco, payment_terms=terms, supplier_kind="goods", certifications=[])
        session.add(s)
        session.flush()
        for brand, official, discount in brands:
            session.add(SupplierBrand(company_id=company.id, supplier_id=s.id, brand=brand, official=official, discount_rate=discount, source="manual"))
        session.add(Contact(company_id=company.id, name=f"Service commercial {name.split()[0]}", email=email, phone=phone, role="Commercial", related_entity_type=RelatedEntityType.SUPPLIER, related_entity_id=s.id))
        suppliers.append(s)

    products = []
    for sku, name, brand, mref, cat, unit, sale, specs, offers, stock in PRODUCTS:
        cost = min((o[2] for o in offers), default=None)
        p = Product(
            company_id=company.id, name=name, sku=sku, brand=brand, manufacturer=brand.split()[0], manufacturer_reference=mref, category=cat, unit=unit,
            sale_price=sale, sale_price_basis=ValueBasis.SIMULATED, unit_cost=cost, specs=specs, target_margin=0.35 if cat == "Serrurerie" else 0.38,
            description=f"{name}. Référence fabricant {mref}." + (" " + ", ".join(f"{k} : {v}" for k, v in specs.items()) + "." if specs else ""),
            published_online=bool(sale) and cat != "Outillage", supplier_id=suppliers[offers[0][0]].id if offers else None,
        )  # fmt: skip
        session.add(p)
        session.flush()
        for i, (idx, ref, price, lead, months) in enumerate(offers):
            session.add(ProductSupplier(
                company_id=company.id, product_id=p.id, supplier_id=suppliers[idx].id, supplier_reference=ref, unit_price=price, price_basis=ValueBasis.SIMULATED,
                lead_time_min_days=lead, lead_time_max_days=lead + 2, lead_time_basis=ValueBasis.DECLARED, is_preferred=i == 0,
                last_confirmed_at=ago(30 * months + 3), source="demo",
            ))  # fmt: skip
            session.add(StockPosition(company_id=company.id, product_id=p.id, kind=StockKind.SUPPLIER, supplier_id=suppliers[idx].id, location="", quantity=[250, 80, 40, 18, 500][idx % 5], quantity_basis=ValueBasis.SIMULATED, as_of=ago(2), source="demo"))
        if stock:
            session.add(StockPosition(company_id=company.id, product_id=p.id, kind=StockKind.PHYSICAL, location="Dépôt Nanterre", quantity=stock, quantity_basis=ValueBasis.SIMULATED, as_of=ago(1), source="demo"))
        products.append(p)
    P = {p.sku: p for p in products}

    customers = []
    for name, segment, city, email, phone, terms, limit, contact in CUSTOMERS:
        c = Customer(company_id=company.id, name=name, segment=segment, city=city, email=email, phone=phone, payment_terms=terms, credit_limit=limit, country="France", status="active", notes=f"{MARKER} : client fictif.")
        session.add(c)
        session.flush()
        session.add(Contact(company_id=company.id, name=contact, email=email, phone=phone, role="Achats", related_entity_type=RelatedEntityType.CUSTOMER, related_entity_id=c.id))
        customers.append(c)
    session.commit()
    dupont, renov, leroy, mairie, morel = customers
    received = _inbound_requests(session, company, customers, now)

    def line(sku: str, qty: float, price: float | None = None) -> LineInput:
        p = P[sku]
        return LineInput(product_id=p.id, quantity=qty, unit_price=price if price is not None else p.sale_price, price_basis=ValueBasis.SIMULATED)

    def affair(customer, lines, *, days: int, title: str) -> tuple:
        req = create_document(session, bus, company.id, DocumentInput(kind=K.CUSTOMER_REQUEST, customer_id=customer.id, title=title, issued_at=ago(days), lines=[LineInput(product_id=ln.product_id, quantity=ln.quantity) for ln in lines], notes=f"{MARKER}"))
        quote = derive_document(session, bus, req, K.CUSTOMER_QUOTE)
        for ql, ln in zip(quote.lines, lines):
            ql.unit_price, ql.price_basis = ln.unit_price, ValueBasis.SIMULATED
        quote.due_at = ago(days - 30)
        _date(quote, ago(days - 1), session)
        _go(session, bus, quote, "sent", at=ago(days - 1))
        quote.issued_at = ago(days - 1)
        session.commit()
        return req, quote

    def sell_through(quote, *, days: int, paid: float | None, pay_days: int | None = None):
        order = derive_document(session, bus, quote, K.CUSTOMER_ORDER)
        _date(order, ago(days), session)
        _go(session, bus, order, "confirmed", at=ago(days))
        delivery = derive_document(session, bus, order, K.CUSTOMER_DELIVERY)
        delivery.carrier, delivery.tracking_number = "Transports Geodis (exemple)", f"GD{abs(hash(order.number)) % 10**8:08d}"
        _date(delivery, ago(days - 2), session)
        _go(session, bus, delivery, "shipped", at=ago(days - 2))
        _go(session, bus, delivery, "delivered", at=ago(days - 3))
        _go(session, bus, order, "delivered", at=ago(days - 3))
        invoice = derive_document(session, bus, order, K.CUSTOMER_INVOICE)
        invoice.due_at = ago(days - 33)
        _date(invoice, ago(days - 3), session)
        _go(session, bus, invoice, "issued", at=ago(days - 3))
        _go(session, bus, order, "invoiced", at=ago(days - 3))
        if paid:
            total = sum(ln.quantity * (ln.unit_price or 0) for ln in invoice.lines)
            record_payment(session, bus, company.id, amount=round(total * paid, 2), invoice=invoice, occurred_at=ago(pay_days if pay_days is not None else days - 25), source="demo")
        return order, delivery, invoice

    # Sales A: Dupont, locks, paid.
    _, qa = affair(dupont, [line("SER-0001", 4), line("SER-0002", 6)], days=120, title="Serrures 3 points chantier rue de Sèvres")
    _go(session, bus, qa, "accepted", at=ago(115))
    sell_through(qa, days=114, paid=1.0, pay_days=80)
    # Sales B: BTP Rénov, Fischer fixings, partially paid and late.
    _, qb = affair(renov, [line("FIX-0001", 40), line("FIX-0003", 12, 92.00), line("FIX-0004", 30)], days=75, title="Fixations résidence Les Terrasses")
    _go(session, bus, qb, "accepted", at=ago(72))
    _, _, inv_b = sell_through(qb, days=70, paid=0.4, pay_days=20)
    # Sales C: Mairie, padlocks, quote sent, follow-up due.
    _, qc = affair(mairie, [line("SER-0003", 40, 36.90)], days=12, title="Cadenas équipements sportifs")
    qc.follow_up_at = ago(2)
    # Sales D: Leroy, paid then one faulty lock returned -> credit note.
    _, qd = affair(leroy, [line("SER-0001", 2), line("SER-0004", 2)], days=60, title="Portes palières copropriété")
    _go(session, bus, qd, "accepted", at=ago(58))
    _, delivery_d, _ = sell_through(qd, days=57, paid=1.0, pay_days=30)
    ret = derive_document(session, bus, delivery_d, K.CUSTOMER_RETURN)
    for ln in list(ret.lines):
        if ln.product_id != P["SER-0001"].id:
            ret.lines.remove(ln)
        else:
            ln.quantity = 1
            ln.nonconformity_note = "Pêne bloqué à la livraison"
    ret.notes = "Le client signale une serrure dont le pêne reste bloqué."
    _date(ret, ago(20), session)
    _go(session, bus, ret, "authorized", at=ago(19))
    _go(session, bus, ret, "received", at=ago(15))
    _go(session, bus, ret, "inspected", at=ago(14))
    credit = derive_document(session, bus, ret, K.CUSTOMER_CREDIT_NOTE)
    _date(credit, ago(13), session)
    _go(session, bus, credit, "submitted", at=ago(13))
    # Sales E: Morel, Legrand, invoiced, not paid yet.
    _, qe = affair(morel, [line("ELE-0001", 60), line("ELE-0002", 4)], days=25, title="Rénovation électrique pavillon")
    _go(session, bus, qe, "accepted", at=ago(23))
    sell_through(qe, days=22, paid=None)
    # Sales F: BTP Rénov, Bosch tools, quote refused.
    _, qf = affair(renov, [line("OUT-0001", 3), line("OUT-0002", 10)], days=40, title="Outillage équipe gros œuvre")
    _go(session, bus, qf, "rejected", at=ago(30))
    # Sales G: a new request read by the quote assistant, waiting for supplier prices.
    from app.trade.service import QuoteItem, create_quote

    created = create_quote(
        session, bus, company, customer_id=dupont.id, source_communication_ids=[received["dupont"].id], request_text="Bonjour, pouvez-vous me chiffrer 20 boîtes de chevilles Fisher DuoPower 8x40, 10 goujons FAZ II 10/20 et 6 cartouches Hilti HIT-HY 200 ? Merci, Marc",
        items=[
            QuoteItem(quantity=20, description=P["FIX-0001"].name, product_id=P["FIX-0001"].id, unit_price=13.90, unit_cost=8.20),
            QuoteItem(quantity=10, description=P["FIX-0003"].name, product_id=P["FIX-0003"].id, unit_price=95.00, unit_cost=58.00, needs_price_request=True),
            QuoteItem(quantity=6, description=P["FIX-0005"].name, product_id=P["FIX-0005"].id, brand="Hilti", needs_price_request=True),
        ],
    )  # fmt: skip
    # One price request is already overdue: the agent will prepare a follow-up.
    from app.trade.service import _children

    if created["purchase_request"] is not None:
        rfqs = _children(session, created["purchase_request"], K.SUPPLIER_QUOTE)
        for i, rfq in enumerate(rfqs):
            rfq.issued_at = ago(4)
            rfq.follow_up_at = ago(1) if i == 0 else now + timedelta(days=1)
        session.commit()

    # Purchases P1: Fischer restock from Distrifix, paid.
    pr1 = create_document(session, bus, company.id, DocumentInput(kind=K.PURCHASE_REQUEST, title="Réassort Fischer dépôt", issued_at=ago(100), lines=[LineInput(product_id=P["FIX-0001"].id, quantity=100), LineInput(product_id=P["FIX-0003"].id, quantity=20)]))
    sq_a = derive_document(session, bus, pr1, K.SUPPLIER_QUOTE, supplier_id=suppliers[0].id)
    sq_b = derive_document(session, bus, pr1, K.SUPPLIER_QUOTE, supplier_id=suppliers[1].id)
    for sq, prices in ((sq_a, (8.20, 58.00)), (sq_b, (8.45, 61.20))):
        for ln, price in zip(sq.lines, prices):
            ln.unit_price, ln.price_basis = price, ValueBasis.SIMULATED
        _date(sq, ago(99), session)
        _go(session, bus, sq, "received", at=ago(97))
    _go(session, bus, pr1, "comparing", at=ago(97))
    _go(session, bus, sq_b, "declined", at=ago(96))
    po1 = derive_document(session, bus, sq_a, K.PURCHASE_ORDER)
    _date(po1, ago(96), session)
    _go(session, bus, po1, "sent", "confirmed", at=ago(96))
    rec1 = derive_document(session, bus, po1, K.RECEPTION)
    _date(rec1, ago(92), session)
    _go(session, bus, rec1, "received", at=ago(92))
    _go(session, bus, po1, "received", at=ago(92))
    si1 = derive_document(session, bus, po1, K.SUPPLIER_INVOICE)
    si1.external_reference, si1.due_at = "DFX-F-2026-08812", ago(62)
    _date(si1, ago(91), session)
    _go(session, bus, si1, "approved", at=ago(90))
    record_payment(session, bus, company.id, amount=sum(ln.quantity * ln.unit_price for ln in si1.lines), invoice=si1, occurred_at=ago(60), source="demo")
    # Purchases P2: Vachette locks, one arrived damaged -> supplier return + credit note claim.
    po2 = create_document(session, bus, company.id, DocumentInput(kind=K.PURCHASE_ORDER, supplier_id=suppliers[2].id, title="Serrures Vachette", issued_at=ago(65), lines=[LineInput(product_id=P["SER-0001"].id, quantity=6, unit_price=168.50, price_basis=ValueBasis.SIMULATED), LineInput(product_id=P["SER-0002"].id, quantity=10, unit_price=74.00, price_basis=ValueBasis.SIMULATED)]))
    _go(session, bus, po2, "sent", "confirmed", at=ago(65))
    rec2 = derive_document(session, bus, po2, K.RECEPTION)
    _date(rec2, ago(61), session)
    rec2.lines[0].quantity_nonconforming, rec2.lines[0].nonconformity_note = 1, "Coffre de serrure enfoncé (transport)"
    _go(session, bus, rec2, "received", at=ago(61))
    _go(session, bus, po2, "received", at=ago(61))
    si2 = derive_document(session, bus, po2, K.SUPPLIER_INVOICE)
    si2.external_reference = "SDL-2026-1187"
    _date(si2, ago(60), session)
    _go(session, bus, si2, "approved", at=ago(58))
    sret = derive_document(session, bus, rec2, K.SUPPLIER_RETURN)
    for ln in list(sret.lines):
        if ln.product_id != P["SER-0001"].id:
            sret.lines.remove(ln)
        else:
            ln.quantity = 1
    _date(sret, ago(59), session)
    _go(session, bus, sret, "requested", "accepted", at=ago(57))
    _go(session, bus, sret, "shipped", at=ago(55))
    scn = derive_document(session, bus, sret, K.SUPPLIER_CREDIT_NOTE)
    _date(scn, ago(54), session)
    _go(session, bus, scn, "confirmed", at=ago(50))
    # Purchases P3: Legrand from ElecNégoce, invoice received, not paid yet.
    po3 = create_document(session, bus, company.id, DocumentInput(kind=K.PURCHASE_ORDER, supplier_id=suppliers[3].id, title="Appareillage Legrand", issued_at=ago(28), lines=[LineInput(product_id=P["ELE-0001"].id, quantity=200, unit_price=6.90, price_basis=ValueBasis.SIMULATED), LineInput(product_id=P["ELE-0002"].id, quantity=12, unit_price=22.40, price_basis=ValueBasis.SIMULATED)]))
    _go(session, bus, po3, "sent", "confirmed", at=ago(28))
    rec3 = derive_document(session, bus, po3, K.RECEPTION)
    _date(rec3, ago(26), session)
    _go(session, bus, rec3, "received", at=ago(26))
    _go(session, bus, po3, "received", at=ago(26))
    si3 = derive_document(session, bus, po3, K.SUPPLIER_INVOICE)
    si3.external_reference, si3.due_at = "ENS-48211", now + timedelta(days=4)
    _date(si3, ago(25), session)
    # Purchases P4: Bosch order on its way.
    po4 = create_document(session, bus, company.id, DocumentInput(kind=K.PURCHASE_ORDER, supplier_id=suppliers[4].id, title="Réassort outillage Bosch", issued_at=ago(3), due_at=now + timedelta(days=2), lines=[LineInput(product_id=P["OUT-0001"].id, quantity=4, unit_price=255.00, price_basis=ValueBasis.SIMULATED), LineInput(product_id=P["OUT-0002"].id, quantity=20, unit_price=36.50, price_basis=ValueBasis.SIMULATED)]))
    _go(session, bus, po4, "sent", "confirmed", at=ago(3))
    derive_document(session, bus, po4, K.RECEPTION)
    session.commit()
    return {"skipped": False, "suppliers": len(suppliers), "products": len(products), "customers": len(customers)}
