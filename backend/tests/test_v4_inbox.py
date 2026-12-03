"""V4: customer requests received by mail / phone / SMS feed the quote, with their source."""

import pytest

from app.core.entities import Company, Customer, Product
from app.trade import inbox
from app.trade import service as trade
from app.trade.demo import load_trade_demo


@pytest.fixture()
def demo(db_session, event_bus):
    c = Company(name="Négoce Inbox")
    db_session.add(c)
    db_session.commit()
    load_trade_demo(db_session, event_bus, c)
    return c


def _customer(db, company, name):
    return db.query(Customer).filter(Customer.company_id == company.id, Customer.name.like(f"{name}%")).one()


def test_pending_requests_by_customer_with_source(db_session, demo):
    pending = inbox.customer_requests(db_session, demo.id)
    names = {r["customer"]["name"].split(" ")[0] for r in pending}
    assert names == {"Mairie", "BTP", "Menuiserie", "Électricité"}  # Dupont's was quoted; "merci" isn't a request
    mairie = next(r for r in pending if r["customer"]["name"].startswith("Mairie"))
    assert mairie["source_label"].startswith("E-mail du ") and "à 17h04 de Nadia Faure" in mairie["source_label"]
    phone = next(r for r in pending if r["channel"] == "phone")
    assert phone["source_label"].startswith("Appel du ")
    treated = inbox.customer_requests(db_session, demo.id, customer_id=_customer(db_session, demo, "Serrurerie").id, include_treated=True)
    assert len(treated) == 1 and treated[0]["treated"]["kind"] == "customer_quote"


def test_analyze_messages_cites_source_and_creating_quote_clears_it(db_session, event_bus, demo):
    mairie = _customer(db_session, demo, "Mairie")
    req = inbox.customer_requests(db_session, demo.id, customer_id=mairie.id)[0]
    result = inbox.analyze_communications(db_session, demo.id, [req["id"]], use_llm=False)
    skus = [i["product"]["sku"] for i in result["items"]]
    assert skus == ["SER-0003", "SER-0004"]
    assert all(i["source"]["label"] == req["source_label"] for i in result["items"])
    assert "25 cadenas" in result["items"][0]["source"]["quote"]
    trade.create_quote(db_session, event_bus, demo, customer_id=mairie.id, source_communication_ids=[req["id"]],
                       items=[trade.QuoteItem(quantity=i["quantity"], description=i["product"]["name"], product_id=i["product"]["id"], unit_price=i["suggested_price"]) for i in result["items"]])
    assert inbox.customer_requests(db_session, demo.id, customer_id=mairie.id) == []


def test_note_phone_request_and_dismiss(db_session, demo):
    morel = _customer(db_session, demo, "Électricité")
    comm = inbox.record_request(db_session, demo.id, customer_id=morel.id, channel="phone", body="Julien veut 10 interrupteurs Céliane")
    ids = [r["id"] for r in inbox.customer_requests(db_session, demo.id, customer_id=morel.id)]
    assert comm.id in ids
    inbox.dismiss(db_session, demo.id, comm.id)
    assert comm.id not in [r["id"] for r in inbox.customer_requests(db_session, demo.id, customer_id=morel.id)]


def test_recommendations_for_manual_quote(db_session, demo):
    leroy = _customer(db_session, demo, "Menuiserie")
    lock = db_session.query(Product).filter_by(company_id=demo.id, sku="SER-0001").one()
    hilti = db_session.query(Product).filter_by(company_id=demo.id, sku="FIX-0005").one()
    recs = inbox.recommend(db_session, demo.id, customer_id=leroy.id, lines=[
        {"product_id": lock.id, "quantity": 2, "unit_price": 170.0},
        {"product_id": hilti.id, "quantity": 3, "unit_price": None},
    ])  # fmt: skip
    texts = " | ".join(r["text"] for r in recs)
    assert "autre(s) demande(s) de ce client en attente" in texts  # the SMS
    assert "sous la cible" in texts  # 170 € on a 168.50 € cost
    assert "aucun prix d'achat connu" in texts
    assert "dernier prix fait à ce client" in texts
    assert {r["step"] for r in recs} >= {"client", "prix", "lignes", "envoi"}


def test_channels_recommend_connecting_mailbox(db_session, demo):
    out = inbox.channels(db_session, demo.id)
    email = next(c for c in out["channels"] if c["key"] == "email")
    assert email["connected"] is False and out["missing"] >= 1
