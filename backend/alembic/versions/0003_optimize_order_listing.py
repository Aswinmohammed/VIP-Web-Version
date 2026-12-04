"""add indexes for tenant and branch order listing

Revision ID: 0003_optimize_order_listing
Revises: 0002_add_order_sub_names
Create Date: 2026-12-04 00:00:00.000000
"""

from alembic import op


revision = "0003_optimize_order_listing"
down_revision = "0002_add_order_sub_names"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Match the common list_orders filters and sort order for branch users,
    # production users, and tenant wide admin views.
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_orders_tenant_branch_listing "
        "ON orders (tenant_id, branch_id, order_date DESC, created_at DESC)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_orders_tenant_listing "
        "ON orders (tenant_id, order_date DESC, created_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_orders_tenant_listing")
    op.execute("DROP INDEX IF EXISTS idx_orders_tenant_branch_listing")
