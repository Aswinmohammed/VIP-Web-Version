"""add dress catalog items for price control section

Revision ID: 0007_dress_price_control
Revises: 0006_member_delivery_settlement
Create Date: 2026-12-06 00:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "0007_dress_price_control"
down_revision = "0006_member_delivery_settlement"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("dress_catalog_items"):
        op.create_table(
            "dress_catalog_items",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=False),
            sa.Column("name", sa.String(length=120), nullable=False),
            sa.Column("unit_price", sa.Numeric(precision=12, scale=2), server_default="0.00", nullable=False),
            sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False),
            sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
            sa.CheckConstraint("unit_price >= 0", name="ck_dress_catalog_unit_price_non_negative"),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("tenant_id", "name", name="uq_dress_catalog_tenant_name"),
        )
        op.create_index("ix_dress_catalog_items_tenant_id", "dress_catalog_items", ["tenant_id"])
        op.create_index(
            "idx_dress_catalog_tenant_sort",
            "dress_catalog_items",
            ["tenant_id", "sort_order", "name"],
        )

    if bind.dialect.name == "postgresql":
        op.execute("ALTER TABLE dress_catalog_items ENABLE ROW LEVEL SECURITY")
        op.execute("DROP POLICY IF EXISTS tenant_isolation_dress_catalog_items ON dress_catalog_items")
        op.execute(
            "CREATE POLICY tenant_isolation_dress_catalog_items ON dress_catalog_items "
            "USING (tenant_id::text = NULLIF(current_setting('app.current_tenant_id', true), '')) "
            "WITH CHECK ("
            "tenant_id::text = NULLIF(current_setting('app.current_tenant_id', true), '') "
            "AND NULLIF(current_setting('app.current_role', true), '') = 'master_admin'"
            ")"
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if bind.dialect.name == "postgresql" and inspector.has_table("dress_catalog_items"):
        op.execute("DROP POLICY IF EXISTS tenant_isolation_dress_catalog_items ON dress_catalog_items")
    if inspector.has_table("dress_catalog_items"):
        existing_indexes = {idx["name"] for idx in inspector.get_indexes("dress_catalog_items")}
        if "idx_dress_catalog_tenant_sort" in existing_indexes:
            op.drop_index("idx_dress_catalog_tenant_sort", table_name="dress_catalog_items")
        if "ix_dress_catalog_items_tenant_id" in existing_indexes:
            op.drop_index("ix_dress_catalog_items_tenant_id", table_name="dress_catalog_items")
        op.drop_table("dress_catalog_items")
