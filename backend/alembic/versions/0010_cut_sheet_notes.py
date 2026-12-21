"""Add a separate cut sheet note to each order item."""

from alembic import op
import sqlalchemy as sa

revision = "0010_cut_sheet_notes"
down_revision = "0009_listing_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("order_items", sa.Column("cut_sheet_note", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("order_items", "cut_sheet_note")
