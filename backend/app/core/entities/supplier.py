import uuid

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Index, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.entities.base import Base, IdMixin, TimestampMixin


class Supplier(Base, IdMixin, TimestampMixin):
    __tablename__ = "suppliers"

    company_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("companies.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    country: Mapped[str | None] = mapped_column(String(120))
    # V2: supplier-level DECLARED terms (a product-level ProductSupplier row
    # overrides them). Performance is never stored here: it is OBSERVED,
    # computed from real purchase orders by app.core.analytics.
    payment_terms: Mapped[str | None] = mapped_column(String(120))
    certifications: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # V2.1: an outside expert is a supplier of services, not a new entity.
    # "goods" (default) | "law_firm" | "accounting_firm" | "insurance_advisor" | "expert".
    supplier_kind: Mapped[str] = mapped_column(String(30), nullable=False, default="goods", server_default="goods")
    # DECLARED hourly fee range of an expert, used to estimate a request's fees.
    fee_rate_min: Mapped[float | None] = mapped_column(Float)
    fee_rate_max: Mapped[float | None] = mapped_column(Float)

    # V4 supplier sheet: how to reach them and their commercial conditions.
    email: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(60))
    city: Mapped[str | None] = mapped_column(String(120))
    website: Mapped[str | None] = mapped_column(String(255))
    # Free shipping threshold and minimum order (DECLARED by the supplier).
    franco_amount: Mapped[float | None] = mapped_column(Float)
    min_order_amount: Mapped[float | None] = mapped_column(Float)
    # How many days we wait for an answer to a price request before the
    # purchasing agent sends a follow-up (app.trade.agent).
    response_days: Mapped[float | None] = mapped_column(Float)

    company: Mapped["Company"] = relationship(back_populates="suppliers")
    products: Mapped[list["Product"]] = relationship(back_populates="supplier")
    transactions: Mapped[list["Transaction"]] = relationship(back_populates="supplier")


class SupplierBrand(Base, IdMixin, TimestampMixin):
    """V4: a brand a supplier distributes ("Fischer chez Distrifix"). This is
    what lets a price request for a Fischer product go ONLY to the suppliers
    that distribute Fischer, and the AI answer "these suppliers distribute
    this brand" when a request comes in."""

    __tablename__ = "supplier_brands"
    __table_args__ = (Index("ix_supplier_brands_pair", "supplier_id", "brand", unique=True),)

    company_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("companies.id"), nullable=False, index=True)
    supplier_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("suppliers.id"), nullable=False, index=True)
    brand: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    # Official (contracted) distributor vs a reseller that can get it.
    official: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Discount we get on the brand's public price list, when known (0.35 = 35 %).
    discount_rate: Mapped[float | None] = mapped_column(Float)
    # "manual" | "import" | "ai" -- an AI-found distributor is a lead to confirm.
    source: Mapped[str] = mapped_column(String(30), nullable=False, default="manual")

    supplier: Mapped["Supplier"] = relationship()
