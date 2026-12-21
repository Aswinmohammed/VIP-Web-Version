"""Manage existing lookup indexes through migrations.

Revision ID: 0009_listing_indexes
Revises: 0008_branch_manager_salary
"""

from alembic import op

revision = "0009_listing_indexes"
down_revision = "0008_branch_manager_salary"
branch_labels = None
depends_on = None

# These indexes were previously created by application startup.
INDEXES = (
    ("idx_customers_tenant_branch_name", "customers (tenant_id, branch_id, name)"),
    ("idx_orders_tenant_branch_date", "orders (tenant_id, branch_id, order_date)"),
    ("idx_orders_tenant_status", "orders (tenant_id, status)"),
    ("idx_inventory_items_tenant_barcode", "inventory_items (tenant_id, barcode_value)"),
    ("idx_inventory_items_tenant_name", "inventory_items (tenant_id, name)"),
    ("idx_material_sales_sale_date", "material_sales (sale_date)"),
    ("idx_material_sale_items_inventory_id", "material_sale_items (inventory_item_id)"),
    ("idx_sms_logs_tenant_created_status", "sms_logs (tenant_id, created_at, status)"),
    ("idx_sms_logs_status_scheduled", "sms_logs (status, scheduled_at)"),
)


def upgrade() -> None:
    # PostgreSQL requires CONCURRENTLY outside a transaction.
    with op.get_context().autocommit_block():
        for name, definition in INDEXES:
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {definition}")


def downgrade() -> None:
    # These indexes may predate this revision and must be retained.
    pass
