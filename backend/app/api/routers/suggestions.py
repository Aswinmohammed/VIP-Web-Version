from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.dependencies import AuthenticatedActor, get_current_actor, require_master_admin
from backend.app.models import Tenant

router = APIRouter(prefix="/suggestions", tags=["suggestions"])
SuggestionKind = Literal["quick-notes", "customer-locations"]

DEFAULTS = {
    "quick-notes": [
        "Plan Pk", "Plan No Pk", "Coller Botton", "Sholder Box Flit",
        "Box Cut Side Opan", "Box Cut No Opan", "V.cut Long", "V.cut Long Opan",
        "Official", "Long Band", "Clip-2", "Botton", "Cut Model", "LR",
    ],
    "customer-locations": [
        "Kalmunai", "Sammanthurai", "Akkaraipattu", "Sainthamaruthu", "Addalaichenai",
        "Nintavur", "Karaitivu", "Pottuvil", "Central Camp", "Maliyakadu", "Panthiruppu",
        "Palamunai", "Neelavanai", "Maruthamunai", "Oluvil", "Nintavur", "Thambiluvil", "Thirukkovil",
    ],
}
FIELDS = {"quick-notes": "quick_note_suggestions", "customer-locations": "customer_locations"}


class SuggestionInput(BaseModel):
    value: str = Field(min_length=1, max_length=120)


def _values(tenant: Tenant, kind: SuggestionKind) -> list[str]:
    saved = getattr(tenant, FIELDS[kind])
    return list(dict.fromkeys(DEFAULTS[kind])) if saved is None else list(saved)


def _catalog(tenant: Tenant) -> dict[str, list[str]]:
    return {"quick_notes": _values(tenant, "quick-notes"),
            "customer_locations": _values(tenant, "customer-locations")}


def _tenant(db: Session, actor: AuthenticatedActor, lock: bool = False) -> Tenant:
    stmt = select(Tenant).where(Tenant.id == actor.tenant_id)
    tenant = db.scalar(stmt.with_for_update() if lock else stmt)
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return tenant


@router.get("")
def get_suggestions(actor: AuthenticatedActor = Depends(get_current_actor), db: Session = Depends(get_db)):
    return _catalog(_tenant(db, actor))


@router.post("/{kind}")
def add_suggestion(kind: SuggestionKind, payload: SuggestionInput,
                   actor: AuthenticatedActor = Depends(require_master_admin), db: Session = Depends(get_db)):
    value = " ".join(payload.value.split())
    if not value:
        raise HTTPException(status_code=400, detail="Enter a suggestion")
    tenant = _tenant(db, actor, lock=True)
    values = _values(tenant, kind)
    if any(item.casefold() == value.casefold() for item in values):
        raise HTTPException(status_code=409, detail="This suggestion already exists")
    setattr(tenant, FIELDS[kind], [*values, value])
    db.commit()
    return _catalog(tenant)


@router.delete("/{kind}")
def remove_suggestion(kind: SuggestionKind, value: str,
                      actor: AuthenticatedActor = Depends(require_master_admin), db: Session = Depends(get_db)):
    tenant = _tenant(db, actor, lock=True)
    values = _values(tenant, kind)
    setattr(tenant, FIELDS[kind], [item for item in values if item.casefold() != value.strip().casefold()])
    db.commit()
    return _catalog(tenant)
