"""add member-level delivery and payment settlement tracking

Revision ID: 0006_member_delivery_settlement
Revises: 0005_remove_order_collection_tracking
Create Date: 2026-12-05 00:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "0006_member_delivery_settlement"
down_revision = "0005_remove_order_collection_tracking"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "order_deliveries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("initiating_payment_id", sa.Uuid(), nullable=False),
        sa.Column("sub_name", sa.String(length=255), nullable=False),
        sa.Column("received_by", sa.String(length=255), nullable=False),
        sa.Column("delivered_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("balance_responsible_sub_name", sa.String(length=255), nullable=True),
        sa.Column("guarantor_name", sa.String(length=255), nullable=True),
        sa.Column("guarantor_phone", sa.String(length=64), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["order_id"], ["orders.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["initiating_payment_id"], ["payments.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["recorded_by_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_order_deliveries_tenant_id", "order_deliveries", ["tenant_id"])
    op.create_index("ix_order_deliveries_branch_id", "order_deliveries", ["branch_id"])
    op.create_index("ix_order_deliveries_order_id", "order_deliveries", ["order_id"])
    op.create_index("ix_order_deliveries_initiating_payment_id", "order_deliveries", ["initiating_payment_id"])
    op.create_index("ix_order_deliveries_recorded_by_user_id", "order_deliveries", ["recorded_by_user_id"])
    op.create_index("idx_order_deliveries_tenant_order_time", "order_deliveries", ["tenant_id", "order_id", "delivered_at"])

    op.create_table(
        "order_delivery_items",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("delivery_id", sa.Uuid(), nullable=False),
        sa.Column("order_item_id", sa.Uuid(), nullable=False),
        sa.Column("dress_type", sa.String(length=120), nullable=False),
        sa.Column("sub_name", sa.String(length=255), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("subtotal_amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("quantity > 0", name="ck_order_delivery_items_quantity_positive"),
        sa.CheckConstraint("subtotal_amount >= 0", name="ck_order_delivery_items_subtotal_nonnegative"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["delivery_id"], ["order_deliveries.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["order_item_id"], ["order_items.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("delivery_id", "order_item_id", name="uq_order_delivery_item_once"),
    )
    op.create_index("ix_order_delivery_items_tenant_id", "order_delivery_items", ["tenant_id"])
    op.create_index("ix_order_delivery_items_branch_id", "order_delivery_items", ["branch_id"])
    op.create_index("ix_order_delivery_items_delivery_id", "order_delivery_items", ["delivery_id"])
    op.create_index("ix_order_delivery_items_order_item_id", "order_delivery_items", ["order_item_id"])

    op.create_table(
        "order_delivery_payment_allocations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("delivery_id", sa.Uuid(), nullable=False),
        sa.Column("payment_id", sa.Uuid(), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("amount > 0", name="ck_order_delivery_payment_allocations_amount_positive"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["delivery_id"], ["order_deliveries.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["payment_id"], ["payments.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("delivery_id", "payment_id", name="uq_order_delivery_payment_once"),
    )
    op.create_index("ix_order_delivery_payment_allocations_tenant_id", "order_delivery_payment_allocations", ["tenant_id"])
    op.create_index("ix_order_delivery_payment_allocations_branch_id", "order_delivery_payment_allocations", ["branch_id"])
    op.create_index("ix_order_delivery_payment_allocations_delivery_id", "order_delivery_payment_allocations", ["delivery_id"])
    op.create_index("ix_order_delivery_payment_allocations_payment_id", "order_delivery_payment_allocations", ["payment_id"])

    for table_name in ("order_deliveries", "order_delivery_items", "order_delivery_payment_allocations"):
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


def downgrade() -> None:
    op.drop_table("order_delivery_payment_allocations")
    op.drop_table("order_delivery_items")
    op.drop_table("order_deliveries")
