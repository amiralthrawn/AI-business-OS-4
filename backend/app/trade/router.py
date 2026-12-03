"""V4 trade API: quote assistant, purchasing agent, brands, product/supplier
sheets, supplier stock lists and the public online shop."""

import uuid
from datetime import datetime

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.access.deps import CurrentUser, get_current_user, require
from app.access.policy import VIEW_CATALOG, VIEW_PROCUREMENT, VIEW_SALES, WRITE_CATALOG, WRITE_PROCUREMENT, WRITE_SALES
from app.core.entities import AIRun, CommercialDocument, Communication, Company, Customer, DocumentKind, Product, SourcingLead, Supplier
from app.core.events.bus import EventBus
from app.core.tenancy import current_company
from app.database import get_db
from app.dependencies import get_event_bus
from app.trade import inbox, service

router = APIRouter(prefix="/trade", tags=["trade"])
public_router = APIRouter(prefix="/public", tags=["public"])


def _guard(fn):
    try:
        return fn()
    except service.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _doc(db: Session, company: Company, doc_id: uuid.UUID, kind: DocumentKind | None = None) -> CommercialDocument:
    doc = db.get(CommercialDocument, doc_id)
    if doc is None or doc.company_id != company.id or (kind is not None and doc.kind != kind):
        raise HTTPException(status_code=404, detail="Document introuvable")
    return doc


def _owner(user: CurrentUser) -> uuid.UUID | None:
    return user.profile.id if user.profile else None


def run_out(run: AIRun | None) -> dict | None:
    if run is None:
        return None
    return {"id": run.id, "kind": run.kind, "status": run.status, "steps": run.steps, "result": run.result, "started_at": run.started_at, "finished_at": run.finished_at}


def doc_ref(doc: CommercialDocument | None) -> dict | None:
    return {"id": doc.id, "number": doc.number, "kind": doc.kind.value, "status": doc.status} if doc else None


# --- Quote assistant ----------------------------------------------------------


class AnalyzeIn(BaseModel):
    text: str = Field(min_length=1, max_length=8000)


@router.post("/quote-assistant/analyze")
def analyze(payload: AnalyzeIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_SALES))) -> dict:
    return _guard(lambda: service.analyze_request(db, company.id, payload.text))


class QuoteItemIn(BaseModel):
    quantity: float = Field(gt=0)
    description: str = Field(min_length=1, max_length=255)
    product_id: uuid.UUID | None = None
    unit_price: float | None = Field(default=None, ge=0)
    unit_cost: float | None = Field(default=None, ge=0)
    brand: str | None = None
    needs_price_request: bool = False


class CreateQuoteIn(BaseModel):
    customer_id: uuid.UUID | None = None
    new_customer_name: str | None = None
    request_text: str | None = None
    launch_price_requests: bool = True
    validity_days: int = Field(default=30, ge=1, le=365)
    items: list[QuoteItemIn]
    source_communication_ids: list[uuid.UUID] = []
    assisted: bool = True


@router.post("/quote-assistant/create")
def create_quote(
    payload: CreateQuoteIn, db: Session = Depends(get_db), event_bus: EventBus = Depends(get_event_bus),
    company: Company = Depends(current_company), user: CurrentUser = Depends(require(WRITE_SALES)),
) -> dict:  # fmt: skip
    if payload.customer_id is not None:
        customer = db.get(Customer, payload.customer_id)
        if customer is None or customer.company_id != company.id:
            raise HTTPException(status_code=404, detail="Client introuvable")
    for item in payload.items:
        if item.product_id is not None:
            product = db.get(Product, item.product_id)
            if product is None or product.company_id != company.id:
                raise HTTPException(status_code=404, detail="Produit introuvable")
    from app.transactions.service import DocumentError

    for comm_id in payload.source_communication_ids:
        comm = db.get(Communication, comm_id)
        if comm is None or comm.company_id != company.id:
            raise HTTPException(status_code=404, detail="Message introuvable")
    try:
        result = service.create_quote(
            db, event_bus, company, items=[service.QuoteItem(**i.model_dump()) for i in payload.items], customer_id=payload.customer_id,
            new_customer_name=payload.new_customer_name, request_text=payload.request_text, launch_price_requests=payload.launch_price_requests,
            owner_user_id=_owner(user), validity_days=payload.validity_days,
            source_communication_ids=payload.source_communication_ids, assisted=payload.assisted,
        )  # fmt: skip
    except (service.TradeError, DocumentError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"request": doc_ref(result["request"]), "quote": doc_ref(result["quote"]), "purchase_request": doc_ref(result["purchase_request"]), "run": run_out(result["run"])}


# --- Customer requests received (mail, phone, messages) -------------------------------


@router.get("/inbox")
def customer_requests(
    customer_id: uuid.UUID | None = None, include_treated: bool = False, db: Session = Depends(get_db),
    company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_SALES)),
) -> list[dict]:  # fmt: skip
    return inbox.customer_requests(db, company.id, customer_id=customer_id, include_treated=include_treated)


@router.get("/inbox/channels")
def inbox_channels(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(get_current_user)) -> dict:
    return inbox.channels(db, company.id)


class NoteRequestIn(BaseModel):
    customer_id: uuid.UUID
    channel: str = Field(pattern="^(phone|sms|whatsapp|email|visit|message)$")
    body: str = Field(min_length=1, max_length=8000)
    from_name: str | None = Field(default=None, max_length=255)
    occurred_at: datetime | None = None


@router.post("/inbox")
def note_request(payload: NoteRequestIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_SALES))) -> dict:
    comm = _guard(lambda: inbox.record_request(db, company.id, customer_id=payload.customer_id, channel=payload.channel, body=payload.body, from_name=payload.from_name, occurred_at=payload.occurred_at))
    customer, contact = inbox.customer_of(db, comm)
    return inbox.request_out(db, comm, customer, contact, None)


@router.post("/inbox/{comm_id}/dismiss", status_code=204)
def dismiss_request(comm_id: uuid.UUID, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_SALES))) -> None:
    _guard(lambda: inbox.dismiss(db, company.id, comm_id))


class AnalyzeMessagesIn(BaseModel):
    communication_ids: list[uuid.UUID] = Field(min_length=1, max_length=10)


@router.post("/quote-assistant/analyze-messages")
def analyze_messages(payload: AnalyzeMessagesIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_SALES))) -> dict:
    return _guard(lambda: inbox.analyze_communications(db, company.id, payload.communication_ids))


class LineIn(BaseModel):
    product_id: uuid.UUID | None = None
    description: str | None = None
    quantity: float = Field(default=1, ge=0)
    unit_price: float | None = None


class RecommendIn(BaseModel):
    customer_id: uuid.UUID | None = None
    lines: list[LineIn] = []
    source_communication_ids: list[uuid.UUID] = []


@router.post("/quote-assistant/recommend")
def recommend(payload: RecommendIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_SALES))) -> list[dict]:
    if payload.customer_id is not None:
        customer = db.get(Customer, payload.customer_id)
        if customer is None or customer.company_id != company.id:
            raise HTTPException(status_code=404, detail="Client introuvable")
    return inbox.recommend(db, company.id, customer_id=payload.customer_id, lines=[ln.model_dump() for ln in payload.lines], source_ids=payload.source_communication_ids)


@router.get("/quote-assistant/products")
def search_products(q: str = "", db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_SALES))) -> list[dict]:
    if q.strip():
        found = [p for p, _s in service.match_products(db, company.id, q, limit=8)]
        if not found:
            like = f"%{q.strip()}%"
            found = db.query(Product).filter(Product.company_id == company.id, (Product.name.ilike(like)) | (Product.sku.ilike(like)) | (Product.manufacturer_reference.ilike(like))).limit(8).all()
    else:
        found = db.query(Product).filter_by(company_id=company.id).order_by(Product.name).limit(12).all()
    return [service._product_brief(db, p) | {"sale_price": p.sale_price} for p in found]


class ProposalIn(BaseModel):
    product_id: uuid.UUID | None = None
    description: str | None = None
    quantity: float = Field(default=1, gt=0)


@router.post("/quote-assistant/line")
def line_proposal(payload: ProposalIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_SALES))) -> dict:
    """A manual line, completed with what the base knows (cost, suggested price, stock, distributors)."""

    product = _product(db, company, payload.product_id) if payload.product_id else None
    if product is None and not (payload.description or "").strip():
        raise HTTPException(status_code=400, detail="Choisissez un produit ou écrivez sa désignation")
    query = product.name if product else payload.description.strip()
    brand = None if product else service.detect_brand(db, company.id, query)
    return service.proposal_for(db, company.id, query, payload.quantity, product=product, brand=brand)


@router.post("/quotes/{quote_id}/apply-best-offers")
def apply_best_offers(quote_id: uuid.UUID, reprice: bool = True, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_SALES))) -> dict:
    quote = _doc(db, company, quote_id, DocumentKind.CUSTOMER_QUOTE)
    return {"changes": _guard(lambda: service.apply_best_offers(db, quote, reprice=reprice))}


# --- Purchasing agent -----------------------------------------------------------


@router.post("/purchase-requests/{pr_id}/price-requests")
def launch_price_requests(
    pr_id: uuid.UUID, db: Session = Depends(get_db), event_bus: EventBus = Depends(get_event_bus),
    company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_PROCUREMENT)),
) -> dict:  # fmt: skip
    pr = _doc(db, company, pr_id, DocumentKind.PURCHASE_REQUEST)
    return run_out(_guard(lambda: service.launch_price_requests_for(db, event_bus, company, pr)))


@router.get("/purchase-requests/{pr_id}/comparison")
def comparison(pr_id: uuid.UUID, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_PROCUREMENT))) -> dict:
    pr = _doc(db, company, pr_id, DocumentKind.PURCHASE_REQUEST)
    runs = db.query(AIRun).filter_by(company_id=company.id, subject_id=pr.id).order_by(AIRun.started_at.desc()).all()
    leads = db.query(SourcingLead).filter_by(purchase_request_id=pr.id).order_by(SourcingLead.retrieved_at.desc()).all()
    return {
        "purchase_request": doc_ref(pr),
        "lines": service.comparison(db, pr),
        "runs": [run_out(r) for r in runs[:5]],
        "leads": [{"id": lead.id, "name": lead.name, "website": lead.website, "source_kind": lead.source_kind, "snippet": lead.snippet, "status": lead.status} for lead in leads],
    }


class AnswerLineIn(BaseModel):
    line_id: uuid.UUID
    unit_price: float | None = Field(default=None, ge=0)
    lead_time_days: float | None = Field(default=None, ge=0)
    supplier_reference: str | None = None
    available_quantity: float | None = Field(default=None, ge=0)


@router.post("/supplier-quotes/{rfq_id}/answer")
def record_answer(
    rfq_id: uuid.UUID, lines: list[AnswerLineIn] = Body(...), db: Session = Depends(get_db), event_bus: EventBus = Depends(get_event_bus),
    company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_PROCUREMENT)),
) -> dict:  # fmt: skip
    rfq = _doc(db, company, rfq_id, DocumentKind.SUPPLIER_QUOTE)
    rfq = _guard(lambda: service.record_supplier_answer(db, event_bus, rfq, [service.AnswerLine(**ln.model_dump()) for ln in lines]))
    return doc_ref(rfq)


@router.post("/follow-ups/run")
def run_follow_ups(db: Session = Depends(get_db), event_bus: EventBus = Depends(get_event_bus), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_PROCUREMENT))) -> dict:
    return service.run_follow_ups(db, event_bus, company)


# --- Brands, sheets ---------------------------------------------------------------


@router.get("/brands")
def brands(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(get_current_user)) -> list[dict]:
    return service.brands_overview(db, company.id)


@router.get("/brands/distributors")
def brand_distributors(brand: str = Query(min_length=1), db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(get_current_user)) -> dict:
    found = service.detect_brand(db, company.id, brand) or brand
    return {"brand": found, "distributors": service.distributors_for(db, company.id, found)}


def _supplier(db: Session, company: Company, supplier_id: uuid.UUID) -> Supplier:
    supplier = db.get(Supplier, supplier_id)
    if supplier is None or supplier.company_id != company.id:
        raise HTTPException(status_code=404, detail="Fournisseur introuvable")
    return supplier


@router.get("/suppliers/{supplier_id}/brands")
def list_supplier_brands(supplier_id: uuid.UUID, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_PROCUREMENT))) -> list[dict]:
    return service.supplier_brands(db, _supplier(db, company, supplier_id))


class BrandIn(BaseModel):
    brand: str = Field(min_length=1, max_length=120)
    official: bool = True
    discount_rate: float | None = Field(default=None, ge=0, le=0.95)


@router.put("/suppliers/{supplier_id}/brands")
def put_supplier_brand(supplier_id: uuid.UUID, payload: BrandIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_PROCUREMENT))) -> list[dict]:
    supplier = _supplier(db, company, supplier_id)
    _guard(lambda: service.set_supplier_brand(db, supplier, payload.brand, official=payload.official, discount_rate=payload.discount_rate))
    return service.supplier_brands(db, supplier)


@router.delete("/suppliers/{supplier_id}/brands/{brand_id}")
def delete_supplier_brand(supplier_id: uuid.UUID, brand_id: uuid.UUID, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_PROCUREMENT))) -> list[dict]:
    from app.core.entities import SupplierBrand

    supplier = _supplier(db, company, supplier_id)
    row = db.get(SupplierBrand, brand_id)
    if row is None or row.supplier_id != supplier.id:
        raise HTTPException(status_code=404, detail="Marque introuvable")
    db.delete(row)
    db.commit()
    return service.supplier_brands(db, supplier)


class SupplierSheetIn(BaseModel):
    email: str | None = None
    phone: str | None = None
    city: str | None = None
    website: str | None = None
    payment_terms: str | None = None
    franco_amount: float | None = None
    min_order_amount: float | None = None
    response_days: float | None = Field(default=None, ge=0.5, le=60)


@router.patch("/suppliers/{supplier_id}")
def patch_supplier(supplier_id: uuid.UUID, payload: SupplierSheetIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_PROCUREMENT))) -> dict:
    supplier = _supplier(db, company, supplier_id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(supplier, key, value)
    db.commit()
    return {"id": supplier.id}


@router.post("/suppliers/{supplier_id}/stock-list")
def stock_list(
    supplier_id: uuid.UUID, content: str = Body(..., media_type="text/csv"), create_missing: bool = True, publish: bool = False,
    db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_CATALOG)),
) -> dict:  # fmt: skip
    supplier = _supplier(db, company, supplier_id)
    return _guard(lambda: service.import_supplier_stock_list(db, supplier, content, create_missing=create_missing, publish=publish))


def _product(db: Session, company: Company, product_id: uuid.UUID) -> Product:
    product = db.get(Product, product_id)
    if product is None or product.company_id != company.id:
        raise HTTPException(status_code=404, detail="Produit introuvable")
    return product


@router.get("/products/{product_id}/sheet")
def product_sheet(product_id: uuid.UUID, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(VIEW_CATALOG))) -> dict:
    return service.product_sheet(db, _product(db, company, product_id))


class ProductSheetIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    sku: str | None = None
    brand: str | None = None
    manufacturer: str | None = None
    manufacturer_reference: str | None = None
    ean: str | None = None
    category: str | None = None
    description: str | None = None
    unit: str | None = None
    sale_price: float | None = Field(default=None, ge=0)
    target_margin: float | None = Field(default=None, ge=0, le=0.95)
    published_online: bool | None = None
    specs: dict | None = None


@router.patch("/products/{product_id}/sheet")
def patch_product_sheet(product_id: uuid.UUID, payload: ProductSheetIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_CATALOG))) -> dict:
    product = _product(db, company, product_id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(product, key, value)
    db.commit()
    return service.product_sheet(db, product)


class PublishIn(BaseModel):
    product_ids: list[uuid.UUID]
    published: bool = True


@router.post("/shop/publish")
def publish(payload: PublishIn, db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_CATALOG))) -> dict:
    count = 0
    for pid in payload.product_ids:
        product = db.get(Product, pid)
        if product is not None and product.company_id == company.id:
            product.published_online = payload.published
            count += 1
    db.commit()
    return {"updated": count}


@router.get("/shop/preview")
def shop_preview(db: Session = Depends(get_db), company: Company = Depends(current_company), _: CurrentUser = Depends(get_current_user)) -> dict:
    return service.shop_catalog(db, company)


# --- Public shop (no sign-in): what the company's customers see -------------------


@public_router.get("/shop/{company_id}")
def public_shop(company_id: uuid.UUID, q: str | None = None, db: Session = Depends(get_db)) -> dict:
    from app.core.tenant_scope import scope_session

    scope_session(db, company_id)  # this company's published products only
    company = db.get(Company, company_id)
    if company is None:
        raise HTTPException(status_code=404, detail="Boutique introuvable")
    return service.shop_catalog(db, company, q)


@router.post("/demo/load")
def load_demo(
    db: Session = Depends(get_db), event_bus: EventBus = Depends(get_event_bus),
    company: Company = Depends(current_company), _: CurrentUser = Depends(require(WRITE_SALES)),
) -> dict:  # fmt: skip
    from app.trade.demo import load_trade_demo

    return load_trade_demo(db, event_bus, company)
