from __future__ import annotations

import uuid
from collections import OrderedDict
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session, selectinload

from backend.app.database import get_db
from backend.app.dependencies import AuthenticatedActor, apply_branch_scope, ensure_branch_in_tenant, get_current_actor, resolve_branch_scope
from backend.app.models import Supplier, SupplierCheque, SupplierPayment, SupplierPurchase
from backend.app.schemas import (
    SupplierChequeInput,
    SupplierChequeRead,
    SupplierChequeStatusUpdate,
    SupplierCreate,
    SupplierPaymentInput,
    SupplierPaymentRead,
    SupplierPurchaseInput,
    SupplierPurchaseRead,
    SupplierRead,
)


router = APIRouter(prefix="/suppliers", tags=["suppliers"])


def _parse_uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError, AttributeError):
        return None


def _dedupe_items_by_legacy_id[T](items: list[T], id_getter) -> list[T]:
    deduped: "OrderedDict[str, T]" = OrderedDict()
    without_legacy_id: list[T] = []

    for item in items:
        legacy_id = id_getter(item)
        if legacy_id:
            deduped[str(legacy_id)] = item
        else:
            without_legacy_id.append(item)

    return [*deduped.values(), *without_legacy_id]


def _get_supplier_or_404(db: Session, actor: AuthenticatedActor, supplier_id: uuid.UUID) -> Supplier:
    stmt = apply_branch_scope(
        select(Supplier)
        .options(selectinload(Supplier.purchases), selectinload(Supplier.payments))
        .where(Supplier.id == supplier_id),
        Supplier,
        actor,
    )
    supplier = db.scalar(stmt)
    if not supplier:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplier not found")
    return supplier


def _get_supplier_purchase_or_404(
    db: Session,
    actor: AuthenticatedActor,
    supplier: Supplier,
    purchase_id: str,
) -> SupplierPurchase:
    parsed_id = _parse_uuid(purchase_id)
    stmt = select(SupplierPurchase).where(
        SupplierPurchase.supplier_id == supplier.id,
        SupplierPurchase.tenant_id == actor.tenant_id,
    )
    if parsed_id:
        stmt = stmt.where(or_(SupplierPurchase.id == parsed_id, SupplierPurchase.legacy_id == purchase_id))
    else:
        stmt = stmt.where(SupplierPurchase.legacy_id == purchase_id)

    purchase = db.scalar(stmt)
    if not purchase:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplier purchase not found")
    return purchase


def _get_supplier_payment_or_404(
    db: Session,
    actor: AuthenticatedActor,
    supplier: Supplier,
    payment_id: str,
) -> SupplierPayment:
    parsed_id = _parse_uuid(payment_id)
    stmt = select(SupplierPayment).where(
        SupplierPayment.supplier_id == supplier.id,
        SupplierPayment.tenant_id == actor.tenant_id,
    )
    if parsed_id:
        stmt = stmt.where(or_(SupplierPayment.id == parsed_id, SupplierPayment.legacy_id == payment_id))
    else:
        stmt = stmt.where(SupplierPayment.legacy_id == payment_id)

    payment = db.scalar(stmt)
    if not payment:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplier payment not found")
    return payment


def _apply_purchase_payload(
    purchase: SupplierPurchase,
    supplier: Supplier,
    actor: AuthenticatedActor,
    payload: SupplierPurchaseInput,
) -> None:
    purchase.tenant_id = actor.tenant_id
    purchase.branch_id = supplier.branch_id
    purchase.supplier_id = supplier.id
    purchase.legacy_id = payload.id
    purchase.description = payload.description
    purchase.quantity = payload.quantity
    purchase.unit_price = payload.unit_price
    purchase.amount = payload.amount
    purchase.purchase_date = payload.purchase_date
    purchase.recorded_at = payload.recorded_at


def _apply_payment_payload(
    payment: SupplierPayment,
    supplier: Supplier,
    actor: AuthenticatedActor,
    payload: SupplierPaymentInput,
) -> None:
    payment.tenant_id = actor.tenant_id
    payment.branch_id = supplier.branch_id
    payment.supplier_id = supplier.id
    payment.legacy_id = payload.id
    payment.amount = payload.amount
    payment.payment_date = payload.payment_date
    payment.method = payload.method
    payment.recorded_at = payload.recorded_at
    payment.note = payload.note


def _replace_supplier_children(db: Session, actor: AuthenticatedActor, supplier: Supplier, payload: SupplierCreate) -> None:
    db.execute(
        delete(SupplierPurchase).where(
            SupplierPurchase.supplier_id == supplier.id,
            SupplierPurchase.tenant_id == actor.tenant_id,
        )
    )
    db.execute(
        delete(SupplierPayment).where(
            SupplierPayment.supplier_id == supplier.id,
            SupplierPayment.tenant_id == actor.tenant_id,
        )
    )
    db.flush()

    purchases_to_insert = _dedupe_items_by_legacy_id(payload.purchases, lambda purchase: purchase.id)
    payments_to_insert = _dedupe_items_by_legacy_id(payload.payments, lambda payment: payment.id)

    for purchase_payload in purchases_to_insert:
        purchase = SupplierPurchase()
        _apply_purchase_payload(purchase, supplier, actor, purchase_payload)
        db.add(purchase)

    for payment_payload in payments_to_insert:
        payment = SupplierPayment()
        _apply_payment_payload(payment, supplier, actor, payment_payload)
        db.add(payment)


@router.get("", response_model=list[SupplierRead])
def list_suppliers(
    branch_id: uuid.UUID | None = Query(default=None),
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> list[Supplier]:
    stmt = apply_branch_scope(
        select(Supplier)
        .options(selectinload(Supplier.purchases), selectinload(Supplier.payments))
        .order_by(Supplier.name.asc()),
        Supplier,
        actor,
        branch_id,
    )
    return list(db.scalars(stmt))


@router.post("", response_model=SupplierRead, status_code=status.HTTP_201_CREATED)
def create_supplier(
    payload: SupplierCreate,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> Supplier:
    scoped_branch_id = resolve_branch_scope(actor, payload.branch_id)
    if scoped_branch_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="branch_id is required")
    ensure_branch_in_tenant(db, actor.tenant_id, scoped_branch_id)

    supplier = Supplier(
        tenant_id=actor.tenant_id,
        branch_id=scoped_branch_id,
        name=payload.name,
        phone=payload.phone,
        joined_date=payload.joined_date,
    )
    db.add(supplier)
    db.flush()
    _replace_supplier_children(db, actor, supplier, payload)
    db.commit()
    return _get_supplier_or_404(db, actor, supplier.id)


@router.put("/{supplier_id}", response_model=SupplierRead)
def update_supplier(
    supplier_id: uuid.UUID,
    payload: SupplierCreate,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> Supplier:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    scoped_branch_id = resolve_branch_scope(actor, payload.branch_id or supplier.branch_id)
    if scoped_branch_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="branch_id is required")
    ensure_branch_in_tenant(db, actor.tenant_id, scoped_branch_id)

    supplier.branch_id = scoped_branch_id
    supplier.name = payload.name
    supplier.phone = payload.phone
    supplier.joined_date = payload.joined_date
    _replace_supplier_children(db, actor, supplier, payload)
    db.commit()
    return _get_supplier_or_404(db, actor, supplier.id)


@router.post("/{supplier_id}/purchases", response_model=SupplierPurchaseRead, status_code=status.HTTP_201_CREATED)
def create_supplier_purchase(
    supplier_id: uuid.UUID,
    payload: SupplierPurchaseInput,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierPurchase:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    purchase = None
    if payload.id:
        purchase = db.scalar(
            select(SupplierPurchase).where(
                SupplierPurchase.supplier_id == supplier.id,
                SupplierPurchase.tenant_id == actor.tenant_id,
                SupplierPurchase.legacy_id == payload.id,
            )
        )

    if not purchase:
        purchase = SupplierPurchase()
        db.add(purchase)

    _apply_purchase_payload(purchase, supplier, actor, payload)
    db.commit()
    db.refresh(purchase)
    return purchase


@router.put("/{supplier_id}/purchases/{purchase_id}", response_model=SupplierPurchaseRead)
def update_supplier_purchase(
    supplier_id: uuid.UUID,
    purchase_id: str,
    payload: SupplierPurchaseInput,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierPurchase:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    purchase = _get_supplier_purchase_or_404(db, actor, supplier, purchase_id)
    _apply_purchase_payload(purchase, supplier, actor, payload)
    db.commit()
    db.refresh(purchase)
    return purchase


@router.delete("/{supplier_id}/purchases/{purchase_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier_purchase(
    supplier_id: uuid.UUID,
    purchase_id: str,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> None:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    purchase = _get_supplier_purchase_or_404(db, actor, supplier, purchase_id)
    db.delete(purchase)
    db.commit()


@router.post("/{supplier_id}/payments", response_model=SupplierPaymentRead, status_code=status.HTTP_201_CREATED)
def create_supplier_payment(
    supplier_id: uuid.UUID,
    payload: SupplierPaymentInput,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierPayment:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    payment = None
    if payload.id:
        payment = db.scalar(
            select(SupplierPayment).where(
                SupplierPayment.supplier_id == supplier.id,
                SupplierPayment.tenant_id == actor.tenant_id,
                SupplierPayment.legacy_id == payload.id,
            )
        )

    if not payment:
        payment = SupplierPayment()
        db.add(payment)

    _apply_payment_payload(payment, supplier, actor, payload)
    db.commit()
    db.refresh(payment)
    return payment


@router.put("/{supplier_id}/payments/{payment_id}", response_model=SupplierPaymentRead)
def update_supplier_payment(
    supplier_id: uuid.UUID,
    payment_id: str,
    payload: SupplierPaymentInput,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierPayment:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    payment = _get_supplier_payment_or_404(db, actor, supplier, payment_id)
    _apply_payment_payload(payment, supplier, actor, payload)
    db.commit()
    db.refresh(payment)
    return payment


@router.delete("/{supplier_id}/payments/{payment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier_payment(
    supplier_id: uuid.UUID,
    payment_id: str,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> None:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    payment = _get_supplier_payment_or_404(db, actor, supplier, payment_id)
    db.delete(payment)
    db.commit()


@router.delete("/{supplier_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier(
    supplier_id: uuid.UUID,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> None:
    supplier = _get_supplier_or_404(db, actor, supplier_id)
    db.delete(supplier)
    db.commit()


# Cheque Management Endpoints

def _get_cheque_or_404(db: Session, actor: AuthenticatedActor, cheque_id: uuid.UUID) -> SupplierCheque:
    stmt = apply_branch_scope(
        select(SupplierCheque).where(SupplierCheque.id == cheque_id),
        SupplierCheque,
        actor,
    )
    cheque = db.scalar(stmt)
    if not cheque:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cheque not found")
    return cheque


@router.get("/cheques", response_model=list[SupplierChequeRead])
def list_supplier_cheques(
    branch_id: uuid.UUID | None = Query(default=None),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    search: str | None = Query(default=None),
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> list[SupplierCheque]:
    stmt = apply_branch_scope(
        select(SupplierCheque),
        SupplierCheque,
        actor,
        branch_id,
    )
    if from_date:
        stmt = stmt.where(SupplierCheque.cheque_date >= from_date)
    if to_date:
        stmt = stmt.where(SupplierCheque.cheque_date <= to_date)
    if status_filter:
        stmt = stmt.where(SupplierCheque.status == status_filter.lower())
    if search:
        search_pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                SupplierCheque.payee_name.ilike(search_pattern),
                SupplierCheque.cheque_number.ilike(search_pattern),
                SupplierCheque.note.ilike(search_pattern),
            )
        )
    stmt = stmt.order_by(SupplierCheque.cheque_date.desc(), SupplierCheque.created_at.desc())
    return list(db.scalars(stmt))


@router.post("/cheques", response_model=SupplierChequeRead, status_code=status.HTTP_201_CREATED)
def create_supplier_cheque(
    payload: SupplierChequeInput,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierCheque:
    scoped_branch_id = resolve_branch_scope(actor, payload.branch_id)
    if scoped_branch_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="branch_id is required")
    ensure_branch_in_tenant(db, actor.tenant_id, scoped_branch_id)

    status_val = payload.status.lower() if payload.status else "pending"
    cleared_at = payload.cleared_at
    if status_val == "paid" and not cleared_at:
        cleared_at = datetime.now(timezone.utc)

    cheque = SupplierCheque(
        tenant_id=actor.tenant_id,
        branch_id=scoped_branch_id,
        supplier_id=payload.supplier_id,
        payee_name=payload.payee_name.strip(),
        cheque_number=payload.cheque_number.strip(),
        amount=payload.amount,
        cheque_date=payload.cheque_date,
        status=status_val,
        cleared_at=cleared_at,
        note=payload.note.strip() if payload.note else None,
        created_by=actor.id,
    )
    db.add(cheque)
    db.commit()
    db.refresh(cheque)
    return cheque


@router.put("/cheques/{cheque_id}", response_model=SupplierChequeRead)
def update_supplier_cheque(
    cheque_id: uuid.UUID,
    payload: SupplierChequeInput,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierCheque:
    cheque = _get_cheque_or_404(db, actor, cheque_id)
    scoped_branch_id = resolve_branch_scope(actor, payload.branch_id or cheque.branch_id)
    if scoped_branch_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="branch_id is required")
    ensure_branch_in_tenant(db, actor.tenant_id, scoped_branch_id)

    status_val = payload.status.lower() if payload.status else cheque.status
    cleared_at = payload.cleared_at
    if status_val == "paid" and not cleared_at:
        cleared_at = cheque.cleared_at or datetime.now(timezone.utc)
    elif status_val == "pending":
        cleared_at = None

    cheque.branch_id = scoped_branch_id
    cheque.supplier_id = payload.supplier_id
    cheque.payee_name = payload.payee_name.strip()
    cheque.cheque_number = payload.cheque_number.strip()
    cheque.amount = payload.amount
    cheque.cheque_date = payload.cheque_date
    cheque.status = status_val
    cheque.cleared_at = cleared_at
    cheque.note = payload.note.strip() if payload.note else None

    db.commit()
    db.refresh(cheque)
    return cheque


@router.patch("/cheques/{cheque_id}/status", response_model=SupplierChequeRead)
def update_supplier_cheque_status(
    cheque_id: uuid.UUID,
    payload: SupplierChequeStatusUpdate,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> SupplierCheque:
    cheque = _get_cheque_or_404(db, actor, cheque_id)
    status_val = payload.status.lower().strip()
    if status_val not in ("pending", "paid"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid status. Must be 'pending' or 'paid'.")

    cheque.status = status_val
    if status_val == "paid":
        cheque.cleared_at = payload.cleared_at or datetime.now(timezone.utc)
    else:
        cheque.cleared_at = None

    db.commit()
    db.refresh(cheque)
    return cheque


@router.delete("/cheques/{cheque_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier_cheque(
    cheque_id: uuid.UUID,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> None:
    cheque = _get_cheque_or_404(db, actor, cheque_id)
    db.delete(cheque)
    db.commit()
