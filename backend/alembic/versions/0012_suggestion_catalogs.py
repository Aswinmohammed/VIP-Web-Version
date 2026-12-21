"""Store shared suggestion lists per tenant."""
from alembic import op
import sqlalchemy as sa

revision = "0012_suggestion_catalogs"
down_revision = "0011_hourly_attendance"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tenants", sa.Column("quick_note_suggestions", sa.JSON(), nullable=True))
    op.add_column("tenants", sa.Column("customer_locations", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("tenants", "customer_locations")
    op.drop_column("tenants", "quick_note_suggestions")
