"""Store hourly rates and attendance rate snapshots."""
from alembic import op
import sqlalchemy as sa

revision = "0011_hourly_attendance"
down_revision = "0010_cut_sheet_notes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("employees", sa.Column("hourly_rate", sa.Numeric(12, 2), nullable=True))
    op.add_column("employee_attendance", sa.Column("hourly_rate", sa.Numeric(12, 2), nullable=True))


def downgrade() -> None:
    op.drop_column("employee_attendance", "hourly_rate")
    op.drop_column("employees", "hourly_rate")
