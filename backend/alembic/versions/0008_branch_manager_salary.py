"""add branch manager daily rate history and weekly settlements

Revision ID: 0008_branch_manager_salary
Revises: 0007_dress_price_control
Create Date: 2026-12-06 00:30:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "0008_branch_manager_salary"
down_revision = "0007_dress_price_control"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("employees"):
        return
    existing_cols = {col["name"] for col in inspector.get_columns("employees")}
    if "manager_daily_rate_history" not in existing_cols:
        op.add_column("employees", sa.Column("manager_daily_rate_history", sa.JSON(), nullable=True))
    if "manager_settlements" not in existing_cols:
        op.add_column("employees", sa.Column("manager_settlements", sa.JSON(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("employees"):
        return
    existing_cols = {col["name"] for col in inspector.get_columns("employees")}
    if "manager_settlements" in existing_cols:
        op.drop_column("employees", "manager_settlements")
    if "manager_daily_rate_history" in existing_cols:
        op.drop_column("employees", "manager_daily_rate_history")
