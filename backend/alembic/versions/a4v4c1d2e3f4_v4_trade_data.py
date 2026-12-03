"""V4: trade data (supplier brands, complete product/customer/supplier sheets,
returns, follow-up counter)

Revision ID: a4v4c1d2e3f4
Revises: e7a5c9d3f1b8
"""

import sqlalchemy as sa
from alembic import op

revision = "a4v4c1d2e3f4"
down_revision = "e7a5c9d3f1b8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # New document kinds. PostgreSQL stores the enum NAMES in a native type;
    # on SQLite `kind` is a VARCHAR already wide enough.
    if op.get_bind().dialect.name == "postgresql":
        with op.get_context().autocommit_block():
            for value in ("CUSTOMER_RETURN", "SUPPLIER_RETURN"):
                op.execute(f"ALTER TYPE documentkind ADD VALUE IF NOT EXISTS '{value}'")

    with op.batch_alter_table("commercial_documents") as batch:
        batch.add_column(sa.Column("follow_up_count", sa.Integer(), nullable=False, server_default="0"))

    with op.batch_alter_table("products") as batch:
        batch.add_column(sa.Column("manufacturer_reference", sa.String(length=120), nullable=True))
        batch.add_column(sa.Column("ean", sa.String(length=32), nullable=True))
        batch.add_column(sa.Column("specs", sa.JSON(), nullable=True))
        batch.add_column(sa.Column("target_margin", sa.Float(), nullable=True))
        batch.add_column(sa.Column("published_online", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.create_index("ix_products_manufacturer_reference", ["manufacturer_reference"])
    op.execute("UPDATE products SET specs = '{}' WHERE specs IS NULL")

    with op.batch_alter_table("suppliers") as batch:
        batch.add_column(sa.Column("email", sa.String(length=255), nullable=True))
        batch.add_column(sa.Column("phone", sa.String(length=60), nullable=True))
        batch.add_column(sa.Column("city", sa.String(length=120), nullable=True))
        batch.add_column(sa.Column("website", sa.String(length=255), nullable=True))
        batch.add_column(sa.Column("franco_amount", sa.Float(), nullable=True))
        batch.add_column(sa.Column("min_order_amount", sa.Float(), nullable=True))
        batch.add_column(sa.Column("response_days", sa.Float(), nullable=True))

    with op.batch_alter_table("customers") as batch:
        batch.add_column(sa.Column("segment", sa.String(length=60), nullable=True))
        batch.add_column(sa.Column("siret", sa.String(length=20), nullable=True))
        batch.add_column(sa.Column("email", sa.String(length=255), nullable=True))
        batch.add_column(sa.Column("phone", sa.String(length=60), nullable=True))
        batch.add_column(sa.Column("city", sa.String(length=120), nullable=True))
        batch.add_column(sa.Column("payment_terms", sa.String(length=120), nullable=True))
        batch.add_column(sa.Column("credit_limit", sa.Float(), nullable=True))

    op.create_table(
        "supplier_brands",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("company_id", sa.Uuid(), sa.ForeignKey("companies.id"), nullable=False),
        sa.Column("supplier_id", sa.Uuid(), sa.ForeignKey("suppliers.id"), nullable=False),
        sa.Column("brand", sa.String(length=120), nullable=False),
        sa.Column("official", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("discount_rate", sa.Float(), nullable=True),
        sa.Column("source", sa.String(length=30), nullable=False, server_default="manual"),
    )
    op.create_index("ix_supplier_brands_company_id", "supplier_brands", ["company_id"])
    op.create_index("ix_supplier_brands_supplier_id", "supplier_brands", ["supplier_id"])
    op.create_index("ix_supplier_brands_brand", "supplier_brands", ["brand"])
    op.create_index("ix_supplier_brands_pair", "supplier_brands", ["supplier_id", "brand"], unique=True)


def downgrade() -> None:
    op.drop_table("supplier_brands")
    for table, cols in (
        ("customers", ("segment", "siret", "email", "phone", "city", "payment_terms", "credit_limit")),
        ("suppliers", ("email", "phone", "city", "website", "franco_amount", "min_order_amount", "response_days")),
        ("products", ("manufacturer_reference", "ean", "specs", "target_margin", "published_online")),
        ("commercial_documents", ("follow_up_count",)),
    ):
        with op.batch_alter_table(table) as batch:
            if table == "products":
                batch.drop_index("ix_products_manufacturer_reference")
            for col in cols:
                batch.drop_column(col)
