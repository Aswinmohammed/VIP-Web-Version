"""add order collection event tracking

Revision ID: 0004_order_collection_tracking
Revises: 0003_optimize_order_listing
Create Date: 2026-12-05 00:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "0004_order_collection_tracking"
down_revision = "0003_optimize_order_listing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "order_collections",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("received_by", sa.String(length=255), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("collected_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["order_id"], ["orders.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["recorded_by_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_order_collections_tenant_id", "order_collections", ["tenant_id"])
    op.create_index("ix_order_collections_branch_id", "order_collections", ["branch_id"])
    op.create_index("ix_order_collections_order_id", "order_collections", ["order_id"])
    op.create_index("ix_order_collections_recorded_by_user_id", "order_collections", ["recorded_by_user_id"])
    op.create_index(
        "idx_order_collections_tenant_order_time",
        "order_collections",
        ["tenant_id", "order_id", "collected_at"],
    )

    op.create_table(
        "order_collection_items",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("collection_id", sa.Uuid(), nullable=False),
        sa.Column("order_item_id", sa.Uuid(), nullable=False),
        sa.Column("dress_type", sa.String(length=120), nullable=False),
        sa.Column("sub_name", sa.String(length=255), nullable=True),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.CheckConstraint("quantity > 0", name="ck_order_collection_items_quantity_positive"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["collection_id"], ["order_collections.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["order_item_id"], ["order_items.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("collection_id", "order_item_id", name="uq_order_collection_item_once"),
    )
    op.create_index("ix_order_collection_items_tenant_id", "order_collection_items", ["tenant_id"])
    op.create_index("ix_order_collection_items_branch_id", "order_collection_items", ["branch_id"])
    op.create_index("ix_order_collection_items_collection_id", "order_collection_items", ["collection_id"])
    op.create_index("ix_order_collection_items_order_item_id", "order_collection_items", ["order_item_id"])

    for table_name in ("order_collections", "order_collection_items"):
        op.execute(f"ALTER TABLE {table_name} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_branch_isolation_{table_name} ON {table_name} "
            "USING (tenant_id::text = NULLIF(current_setting('app.current_tenant_id', true), '') "
            "AND (NULLIF(current_setting('app.current_role', true), '') = 'master_admin' "
            "OR NULLIF(current_setting('app.is_production_hub', true), '') = 'true' "
            "OR branch_id::text = NULLIF(current_setting('app.current_branch_id', true), ''))) "
            "WITH CHECK (tenant_id::text = NULLIF(current_setting('app.current_tenant_id', true), '') "
            "AND (NULLIF(current_setting('app.current_role', true), '') = 'master_admin' "
            "OR NULLIF(current_setting('app.is_production_hub', true), '') = 'true' "
            "OR branch_id::text = NULLIF(current_setting('app.current_branch_id', true), '')))"
        )

    op.add_column("payments", sa.Column("collection_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_payments_collection_id_order_collections",
        "payments",
        "order_collections",
        ["collection_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_payments_collection_id", "payments", ["collection_id"])


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS tenant_branch_isolation_order_collection_items ON order_collection_items")
    op.execute("DROP POLICY IF EXISTS tenant_branch_isolation_order_collections ON order_collections")
    op.drop_index("ix_payments_collection_id", table_name="payments")
    op.drop_constraint("fk_payments_collection_id_order_collections", "payments", type_="foreignkey")
    op.drop_column("payments", "collection_id")

    for name in (
        "ix_order_collection_items_order_item_id",
        "ix_order_collection_items_collection_id",
        "ix_order_collection_items_branch_id",
        "ix_order_collection_items_tenant_id",
    ):
        op.drop_index(name, table_name="order_collection_items")
    op.drop_table("order_collection_items")

    for name in (
        "idx_order_collections_tenant_order_time",
        "ix_order_collections_recorded_by_user_id",
        "ix_order_collections_order_id",
        "ix_order_collections_branch_id",
        "ix_order_collections_tenant_id",
    ):
        op.drop_index(name, table_name="order_collections")
    op.drop_table("order_collections")
