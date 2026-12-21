from __future__ import annotations

from sqlalchemy import event, text
from sqlalchemy.orm import Session


_SET_CONTEXT = text(
    "SELECT "
    "set_config('app.current_tenant_id', :tenant_id, true), "
    "set_config('app.current_role', :role, true), "
    "set_config('app.current_branch_id', :branch_id, true), "
    "set_config('app.is_production_hub', :is_production_hub, true)"
)


@event.listens_for(Session, "after_begin")
def _restore_rls_context(session, transaction, connection) -> None:
    # PostgreSQL transaction-local settings expire on commit. Some API
    # workflows commit and then read their response in a new transaction.
    context = session.info.get("rls_context")
    if context and connection.dialect.name == "postgresql" and not transaction.nested:
        connection.execute(_SET_CONTEXT, context)


def set_rls_context(db: Session, tenant_id: str, role: str, branch_id: str | None, is_production_hub: bool = False) -> None:
    context = {
        "tenant_id": tenant_id,
        "role": role,
        "branch_id": branch_id or "",
        "is_production_hub": "true" if is_production_hub else "false",
    }
    db.info["rls_context"] = context
    db.execute(_SET_CONTEXT, context)
