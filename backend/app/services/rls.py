from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.orm import Session


def set_rls_context(db: Session, tenant_id: str, role: str, branch_id: str | None, is_production_hub: bool = False) -> None:
    db.execute(
        text(
            "SELECT "
            "set_config('app.current_tenant_id', :tenant_id, true), "
            "set_config('app.current_role', :role, true), "
            "set_config('app.current_branch_id', :branch_id, true), "
            "set_config('app.is_production_hub', :is_production_hub, true)"
        ),
        {
            "tenant_id": tenant_id,
            "role": role,
            "branch_id": branch_id or "",
            "is_production_hub": "true" if is_production_hub else "false",
        },
    )
