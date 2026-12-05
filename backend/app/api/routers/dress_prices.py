from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.dependencies import AuthenticatedActor, get_current_actor, require_master_admin
from backend.app.models import DressCatalogItem, Tenant, UserRole
from backend.app.schemas import DressCatalogCreate, DressCatalogRead, DressCatalogUpdate


router = APIRouter(prefix="/dress-prices", tags=["dress_prices"])

DEFAULT_DRESS_CATALOG: tuple[tuple[str, Decimal], ...] = (
    ("Shirt", Decimal("320.00")),
    ("Shirt (Full Sleeve)", Decimal("360.00")),
    ("Shirt (Half Sleeve)", Decimal("360.00")),
    ("Trouser", Decimal("400.00")),
    ("Trouser (Official)", Decimal("510.00")),
    ("Trouser (Denim)", Decimal("510.00")),
    ("Trouser (Cut Model)", Decimal("510.00")),
    ("School Shirt", Decimal("230.00")),
    ("School Trouser", Decimal("400.00")),
    ("Thobe", Decimal("500.00")),
    ("Kurta", Decimal("360.00")),
    ("Thobe with pajama", Decimal("600.00")),
    ("Jubba with pajama", Decimal("600.00")),
    ("Jubba", Decimal("500.00")),
    ("Coat", Decimal("500.00")),
    ("Waist Coat", Decimal("230.00")),
    ("Elastic Trouser", Decimal("400.00")),
    ("Elastic Shorts", Decimal("230.00")),
    ("Band Shorts", Decimal("450.00")),
    ("Bow", Decimal("50.00")),
)


def _build_default_catalog_items(tenant_id: uuid.UUID) -> list[DressCatalogItem]:
    now_utc = datetime.now(timezone.utc)
    return [
        DressCatalogItem(
            id=uuid.uuid5(tenant_id, f"dress-catalog:{name.lower()}"),
            tenant_id=tenant_id,
            name=name,
            unit_price=unit_price,
            sort_order=index,
            is_active=True,
            created_at=now_utc,
            updated_at=now_utc,
        )
        for index, (name, unit_price) in enumerate(DEFAULT_DRESS_CATALOG)
    ]


def ensure_default_dress_catalog(
    db: Session,
    tenant_id: uuid.UUID,
    *,
    persist_defaults: bool = True,
) -> list[DressCatalogItem]:
    """Seed initial dress catalog prices once per tenant if none exist."""
    existing = list(
        db.scalars(
            select(DressCatalogItem)
            .where(DressCatalogItem.tenant_id == tenant_id)
            .order_by(DressCatalogItem.sort_order.asc(), DressCatalogItem.name.asc())
        )
    )
    if existing:
        return existing

    # Non-master sessions must not write to dress_catalog_items under PostgreSQL RLS.
    if not persist_defaults:
        return _build_default_catalog_items(tenant_id)

    seeded = _build_default_catalog_items(tenant_id)
    for item in seeded:
        db.add(item)

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return list(
            db.scalars(
                select(DressCatalogItem)
                .where(DressCatalogItem.tenant_id == tenant_id)
                .order_by(DressCatalogItem.sort_order.asc(), DressCatalogItem.name.asc())
            )
        )
    for item in seeded:
        db.refresh(item)
    return seeded


def seed_missing_dress_catalog_for_all_tenants(db: Session) -> None:
    """Populate default dress catalog prices for existing tenants on startup."""
    tenant_ids = list(db.scalars(select(Tenant.id)))
    for tenant_id in tenant_ids:
        ensure_default_dress_catalog(db, tenant_id, persist_defaults=True)


@router.get("", response_model=list[DressCatalogRead])
def list_dress_prices(
    include_inactive: bool = Query(default=False),
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> list[DressCatalogItem]:
    items = ensure_default_dress_catalog(
        db,
        actor.tenant_id,
        persist_defaults=actor.role == UserRole.MASTER_ADMIN,
    )
    if include_inactive:
        return items
    return [item for item in items if item.is_active]


@router.post("", response_model=DressCatalogRead, status_code=status.HTTP_201_CREATED)
def create_dress_price(
    payload: DressCatalogCreate,
    actor: AuthenticatedActor = Depends(require_master_admin),
    db: Session = Depends(get_db),
) -> DressCatalogItem:
    ensure_default_dress_catalog(db, actor.tenant_id)

    duplicate = db.scalar(
        select(DressCatalogItem).where(
            DressCatalogItem.tenant_id == actor.tenant_id,
            func.lower(DressCatalogItem.name) == payload.name.lower(),
        )
    )
    if duplicate:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Dress '{payload.name}' already exists in Price Control",
        )

    sort_order = payload.sort_order
    if sort_order is None:
        max_sort = db.scalar(
            select(func.max(DressCatalogItem.sort_order)).where(DressCatalogItem.tenant_id == actor.tenant_id)
        )
        sort_order = int(max_sort) + 1 if max_sort is not None else 0

    item = DressCatalogItem(
        tenant_id=actor.tenant_id,
        name=payload.name,
        unit_price=payload.unit_price,
        sort_order=sort_order,
        is_active=payload.is_active,
    )
    db.add(item)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Dress '{payload.name}' already exists in Price Control",
        ) from exc
    db.refresh(item)
    return item


@router.put("/{item_id}", response_model=DressCatalogRead)
def update_dress_price(
    item_id: uuid.UUID,
    payload: DressCatalogUpdate,
    actor: AuthenticatedActor = Depends(require_master_admin),
    db: Session = Depends(get_db),
) -> DressCatalogItem:
    item = db.scalar(
        select(DressCatalogItem).where(
            DressCatalogItem.id == item_id,
            DressCatalogItem.tenant_id == actor.tenant_id,
        )
    )
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dress catalog item not found")

    if payload.name is not None:
        duplicate = db.scalar(
            select(DressCatalogItem).where(
                DressCatalogItem.tenant_id == actor.tenant_id,
                func.lower(DressCatalogItem.name) == payload.name.lower(),
                DressCatalogItem.id != item.id,
            )
        )
        if duplicate:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Dress '{payload.name}' already exists in Price Control",
            )
        item.name = payload.name

    if payload.unit_price is not None:
        item.unit_price = payload.unit_price
    if payload.sort_order is not None:
        item.sort_order = payload.sort_order
    if payload.is_active is not None:
        item.is_active = payload.is_active

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Dress name already exists in Price Control",
        ) from exc
    db.refresh(item)
    return item


@router.delete("/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_dress_price(
    item_id: uuid.UUID,
    actor: AuthenticatedActor = Depends(require_master_admin),
    db: Session = Depends(get_db),
) -> None:
    item = db.scalar(
        select(DressCatalogItem).where(
            DressCatalogItem.id == item_id,
            DressCatalogItem.tenant_id == actor.tenant_id,
        )
    )
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dress catalog item not found")

    db.delete(item)
    db.commit()
