"""V4: trade engine, Données workspace, accounting, returns, open access."""

import zipfile
import io
from datetime import datetime, timedelta, timezone

import pytest

from app.core.entities import Communication, CommercialDocument, Company, DocumentKind, Product, SupplierBrand
from app.trade import service as trade
from app.trade.demo import load_trade_demo
from app.workspace import service as ws

K = DocumentKind


@pytest.fixture()
def company(db_session):
    c = Company(name="Négoce Test")
    db_session.add(c)
    db_session.commit()
    return c


@pytest.fixture()
def demo(db_session, event_bus, company):
    result = load_trade_demo(db_session, event_bus, company)
    assert result["skipped"] is False
    return company


def test_demo_is_idempotent(db_session, event_bus, demo):
    assert load_trade_demo(db_session, event_bus, demo)["skipped"] is True


def test_brand_distributors_and_fisher_spelling(db_session, demo):
    assert trade.detect_brand(db_session, demo.id, "10 chevilles fisher duopower") == "Fischer"
    names = [d["name"] for d in trade.distributors_for(db_session, demo.id, "Fischer")]
    assert set(names) == {"Distrifix Île-de-France", "Quincaillerie Pro Ouest"}
    assert trade.distributors_for(db_session, demo.id, "Hilti") == []


def test_quote_assistant_reads_request(db_session, demo):
    result = trade.analyze_request(db_session, demo.id, "20 boîtes chevilles Fischer DuoPower 8x40\n5 x serrure Vachette V5200\n3 Hilti HIT-HY 200", use_llm=False)
    items = result["items"]
    assert [i["quantity"] for i in items] == [20, 5, 3]
    assert items[0]["product"]["sku"] == "FIX-0001"
    assert items[1]["product"]["sku"] == "SER-0001"
    assert items[0]["suggested_price"] == 13.90  # catalog price keeps the target margin
    assert items[1]["suggested_price"] >= round(items[1]["unit_cost"] / (1 - items[1]["margin"]), 2) - 0.01
    assert items[2]["needs_price_request"] is True  # no known cost
    assert {d["name"] for d in items[1]["distributors"]} == {"Quincaillerie Pro Ouest", "Sécuri-Distribution Lyon"}


def test_price_requests_go_only_to_brand_distributors_then_follow_up_then_source(db_session, event_bus, demo):
    p = db_session.query(Product).filter_by(company_id=demo.id, sku="SER-0003").one()  # Abus padlock
    out = trade.create_quote(db_session, event_bus, demo, customer_id=None, new_customer_name="Client Test",
                             items=[trade.QuoteItem(quantity=10, description=p.name, product_id=p.id, unit_price=39.9, needs_price_request=True)])
    pr = out["purchase_request"]
    rfqs = trade._children(db_session, pr, K.SUPPLIER_QUOTE)
    abus = {r.supplier_id for r in db_session.query(SupplierBrand).filter_by(company_id=demo.id, brand="Abus").all()}
    assert {r.supplier_id for r in rfqs} == abus
    assert pr.status == "consulting"
    drafts = db_session.query(Communication).filter_by(company_id=demo.id, status="draft", purpose="rfq_price").count()
    assert drafts >= len(rfqs)
    # No answer: two follow-ups, then alternatives are sourced.
    later = datetime.now(timezone.utc) + timedelta(days=30)
    for _ in range(trade.MAX_FOLLOW_UPS):
        for r in rfqs:
            r.follow_up_at = later - timedelta(days=1)
        db_session.commit()
        trade.run_follow_ups(db_session, event_bus, demo, now=later)
    assert all(r.follow_up_count == trade.MAX_FOLLOW_UPS for r in rfqs)
    for r in rfqs:
        r.follow_up_at = later - timedelta(days=1)
    db_session.commit()
    trade.run_follow_ups(db_session, event_bus, demo, now=later)
    assert all(r.follow_up_at is None for r in rfqs)


def test_supplier_answer_updates_terms_and_quote(db_session, event_bus, demo):
    p = db_session.query(Product).filter_by(company_id=demo.id, sku="ELE-0002").one()
    out = trade.create_quote(db_session, event_bus, demo, new_customer_name="Client B",
                             items=[trade.QuoteItem(quantity=5, description=p.name, product_id=p.id, needs_price_request=True)])
    rfq = trade._children(db_session, out["purchase_request"], K.SUPPLIER_QUOTE)[0]
    trade.record_supplier_answer(db_session, event_bus, rfq, [trade.AnswerLine(line_id=rfq.lines[0].id, unit_price=19.0, supplier_reference="NEW-REF", lead_time_days=2, available_quantity=33)])
    assert rfq.status == "received"
    assert trade.best_cost(db_session, p).unit_cost == 19.0
    changes = trade.apply_best_offers(db_session, out["quote"])
    assert changes[0]["new_price"] == round(19.0 / (1 - p.target_margin), 2)
    comp = trade.comparison(db_session, out["purchase_request"])
    assert comp[0]["best"]["unit_price"] == 19.0


def test_accounting_is_balanced_and_follows_invoices(db_session, demo):
    acc = ws.accounting(db_session, demo.id)
    assert acc["summary"]["balanced"] is True
    assert acc["summary"]["sales_ht"] > 0 and acc["summary"]["purchases_ht"] > 0
    journals = {e["journal"] for e in acc["entries"]}
    assert journals == {"VE", "HA", "BQ"}
    fec = ws.fec_csv(db_session, demo)
    assert fec.splitlines()[0].startswith("JournalCode|")


def test_returns_flow_closes_with_credit_note(db_session, demo):
    ret = db_session.query(CommercialDocument).filter_by(company_id=demo.id, kind=K.CUSTOMER_RETURN).one()
    assert ret.status == "closed"
    sret = db_session.query(CommercialDocument).filter_by(company_id=demo.id, kind=K.SUPPLIER_RETURN).one()
    assert sret.status == "closed"


def test_sheets_overview_export_history(db_session, demo):
    for side in ("sales", "purchases"):
        assert ws.documents_sheet(db_session, demo.id, side)
    customers = ws.customers_sheet(db_session, demo.id)
    assert customers[0]["revenue_12m"] > 0
    assert any(s["brands"] for s in ws.suppliers_sheet(db_session, demo.id))
    listing = ws.listing_sheet(db_session, demo.id)
    assert any(r["supplier_refs"] for r in listing)
    ov = ws.overview(db_session, demo.id)
    assert ov["kpis"]["pending_price_requests"] >= 1
    todo = ov["todo"]
    assert set(todo) >= {"quotes", "unpaid", "follow_ups", "recent"}
    assert len(todo["recent"]) <= 5 and todo["quotes_count"] >= len(todo["quotes"])
    assert all(q["number"] and q["age_days"] >= 0 for q in todo["quotes"])
    assert [u["late_days"] for u in todo["unpaid"]] == sorted((u["late_days"] for u in todo["unpaid"]), reverse=True)
    data = ws.export_zip(db_session, demo)
    names = zipfile.ZipFile(io.BytesIO(data)).namelist()
    assert "FEC.txt" in names and "clients.csv" in names
    answer = ws.ask_history(db_session, demo.id, "Combien a-t-on facturé à BTP Rénov ?")
    assert answer["mode"] == "recherche" and "BTP Rénov" in answer["answer"]


def test_supplier_stock_list_and_shop(db_session, demo):
    from app.core.entities import Supplier

    s = db_session.query(Supplier).filter_by(company_id=demo.id, name="Distrifix Île-de-France").one()
    csv_text = "reference;designation;marque;quantite;prix\nDFX-555008;Cheville DuoPower;Fischer;400;8,10\nDFX-NEW-1;Vis à béton Fischer Ultracut 7,5x100;Fischer;150;0,62\n"
    stats = trade.import_supplier_stock_list(db_session, s, csv_text, publish=True)
    assert stats["matched"] == 1 and stats["created"] == 1
    p = db_session.query(Product).filter_by(company_id=demo.id, sku="FIX-0001").one()
    assert trade.best_cost(db_session, p).unit_cost == 8.10
    shop = trade.shop_catalog(db_session, demo)
    assert any(i["name"].startswith("Vis à béton") for i in shop["products"])
    assert all(i["availability"]["label"] for i in shop["products"])


def test_open_access_gives_each_visitor_their_own_company(session_factory, monkeypatch):
    from app.config import get_settings
    from tests.v2_support import api_client

    monkeypatch.setattr(get_settings(), "auth_mode", "required")
    monkeypatch.setattr(get_settings(), "allowed_login_emails", "enzo.lusapro@gmail.com")
    with api_client(session_factory) as client:
        a = client.post("/auth/guest").json()
        b = client.post("/auth/guest").json()
        assert a["company_id"] != b["company_id"]
        h = {"Authorization": f"Bearer {a['access_token']}"}
        assert client.get("/users/me", headers=h).status_code == 200
        assert client.post("/trade/demo/load", headers=h).json()["skipped"] is False
        sheet = client.get("/workspace/sheets/customers", headers=h).json()
        assert len(sheet) == 5
        other = client.get("/workspace/sheets/customers", headers={"Authorization": f"Bearer {b['access_token']}"}).json()
        assert other == []
        shop = client.get(f"/public/shop/{a['company_id']}").json()
        assert shop["count"] > 0
        assert client.get("/workspace/export", headers=h).status_code == 200
        monkeypatch.setattr(get_settings(), "open_access", False)
        assert client.post("/auth/guest").status_code == 403
        assert client.get("/users/me", headers=h).status_code == 401


def test_quote_assistant_ignores_greetings_and_keeps_catalog_price(db_session, demo):
    text = "Bonjour, pouvez-vous me chiffrer :\n- 30 boîtes de chevilles Fisher DuoPower 8x40\nLivraison sur chantier à Nanterre. Merci !"
    items = trade.analyze_request(db_session, demo.id, text, use_llm=False)["items"]
    assert len(items) == 1
    assert items[0]["suggested_price"] == 13.90


def test_guest_space_becomes_a_real_account_and_keeps_its_data(session_factory, monkeypatch):
    from app.config import get_settings
    from tests.v2_support import api_client

    monkeypatch.setattr(get_settings(), "auth_mode", "required")
    monkeypatch.setattr(get_settings(), "signup_enabled", True)
    monkeypatch.setattr(get_settings(), "allowed_login_emails", "*")
    with api_client(session_factory) as client:
        other = client.post("/auth/guest").json()
        taken = client.post("/auth/claim", headers={"Authorization": f"Bearer {other['access_token']}"}, json={"name": "A", "email": "pris@example.com", "password": "motdepasse-solide"})
        assert taken.status_code == 200
        guest = client.post("/auth/guest").json()
        h = {"Authorization": f"Bearer {guest['access_token']}"}
        client.post("/trade/demo/load", headers=h)
        assert client.post("/auth/claim", headers=h, json={"name": "B", "email": "pris@example.com", "password": "motdepasse-solide"}).status_code == 409
        claimed = client.post("/auth/claim", headers=h, json={"company_name": "Négoce Lusa", "name": "Enzo", "email": "enzo@example.com", "password": "motdepasse-solide"})
        assert claimed.status_code == 200, claimed.text
        assert claimed.json()["company_id"] == guest["company_id"]
        login = client.post("/auth/login", json={"email": "enzo@example.com", "password": "motdepasse-solide"}).json()
        h2 = {"Authorization": f"Bearer {login['access_token']}"}
        assert len(client.get("/workspace/sheets/customers", headers=h2).json()) == 5
        assert client.post("/auth/claim", headers=h2, json={"name": "X", "email": "x@example.com", "password": "motdepasse-solide"}).status_code == 400
        # A brand-new account from the sign-up page works too.
        assert client.post("/auth/signup", json={"company_name": "Autre", "name": "Léa", "email": "lea@example.com", "password": "motdepasse-solide"}).status_code == 201
