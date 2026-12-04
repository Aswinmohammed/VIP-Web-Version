from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
import uuid

import pytest
from fastapi import HTTPException

from backend.app.api.routers import suppliers
from backend.app.dependencies import AuthenticatedActor
from backend.app.models import SupplierPaymentMethod, UserRole
from backend.app.schemas import (
    SupplierChequeInput,
    SupplierChequeStatusUpdate,
    SupplierPaymentInput,
    SupplierPurchaseInput,
)


def make_actor() -> AuthenticatedActor:
    return AuthenticatedActor(
        id=uuid.uuid4(),
        tenant_id=uuid.uuid4(),
        branch_id=None,
        role=UserRole.MASTER_ADMIN,
        username="admin",
    )


class DummySession:
    def __init__(self, scalar_result=None, scalars_result=None) -> None:
        self.scalar_result = scalar_result
        self.scalars_result = scalars_result or []
        self.added = []
        self.deleted = []
        self.committed = False
        self.refreshed = []

    def scalar(self, _statement):
        return self.scalar_result

    def scalars(self, _statement):
        return self.scalars_result

    def add(self, value) -> None:
        self.added.append(value)

    def delete(self, value) -> None:
        self.deleted.append(value)

    def commit(self) -> None:
        self.committed = True

    def refresh(self, value) -> None:
        self.refreshed.append(value)


def test_create_supplier_cheque(monkeypatch):
    actor = make_actor()
    branch_id = uuid.uuid4()
    db = DummySession()

    payload = SupplierChequeInput(
        branch_id=branch_id,
        payee_name="Malwana",
        cheque_number="000028",
        amount=Decimal("50000.00"),
        cheque_date=date(2026, 9, 2),
        status="pending",
        note="Material payment",
    )

    monkeypatch.setattr(suppliers, "resolve_branch_scope", lambda _actor, b_id: b_id)
    monkeypatch.setattr(suppliers, "ensure_branch_in_tenant", lambda _db, _t_id, _b_id: None)

    created = suppliers.create_supplier_cheque(payload, actor, db)

    assert len(db.added) == 1
    assert db.committed is True
    assert created.payee_name == "Malwana"
    assert created.cheque_number == "000028"
    assert created.amount == Decimal("50000.00")
    assert created.cheque_date == date(2026, 9, 2)
    assert created.status == "pending"
    assert created.cleared_at is None
    assert created.note == "Material payment"


def test_update_supplier_cheque_status_to_paid(monkeypatch):
    actor = make_actor()
    cheque_id = uuid.uuid4()
    branch_id = uuid.uuid4()
    existing_cheque = SimpleNamespace(
        id=cheque_id,
        tenant_id=actor.tenant_id,
        branch_id=branch_id,
        payee_name="Malwana",
        cheque_number="000028",
        amount=Decimal("50000.00"),
        cheque_date=date(2026, 9, 2),
        status="pending",
        cleared_at=None,
        note=None,
    )
    db = DummySession(existing_cheque)

    monkeypatch.setattr(suppliers, "_get_cheque_or_404", lambda *_args, **_kwargs: existing_cheque)

    status_update = SupplierChequeStatusUpdate(status="paid")
    updated = suppliers.update_supplier_cheque_status(cheque_id, status_update, actor, db)

    assert updated.status == "paid"
    assert updated.cleared_at is not None
    assert db.committed is True


def test_update_supplier_cheque_status_to_pending(monkeypatch):
    actor = make_actor()
    cheque_id = uuid.uuid4()
    branch_id = uuid.uuid4()
    existing_cheque = SimpleNamespace(
        id=cheque_id,
        tenant_id=actor.tenant_id,
        branch_id=branch_id,
        payee_name="Oceanic",
        cheque_number="000038",
        amount=Decimal("175000.00"),
        cheque_date=date(2026, 9, 20),
        status="paid",
        cleared_at=datetime.now(timezone.utc),
        note=None,
    )
    db = DummySession(existing_cheque)

    monkeypatch.setattr(suppliers, "_get_cheque_or_404", lambda *_args, **_kwargs: existing_cheque)

    status_update = SupplierChequeStatusUpdate(status="pending")
    updated = suppliers.update_supplier_cheque_status(cheque_id, status_update, actor, db)

    assert updated.status == "pending"
    assert updated.cleared_at is None
    assert db.committed is True


def test_delete_supplier_cheque(monkeypatch):
    actor = make_actor()
    cheque_id = uuid.uuid4()
    existing_cheque = SimpleNamespace(
        id=cheque_id,
        tenant_id=actor.tenant_id,
        branch_id=uuid.uuid4(),
    )
    db = DummySession(existing_cheque)

    monkeypatch.setattr(suppliers, "_get_cheque_or_404", lambda *_args, **_kwargs: existing_cheque)

    suppliers.delete_supplier_cheque(cheque_id, actor, db)

    assert len(db.deleted) == 1
    assert db.committed is True


def test_create_supplier_purchase_creates_new_and_accepts_flexible_timestamp(monkeypatch):
    actor = make_actor()
    supplier = SimpleNamespace(id=uuid.uuid4(), branch_id=uuid.uuid4())
    db = DummySession(None)

    payload = SupplierPurchaseInput(
        id="PUR-123",
        description="50m Cotton Fabric",
        quantity=Decimal("50"),
        unit_price=Decimal("400"),
        amount=Decimal("20000"),
        purchase_date=date(2026, 12, 5),
        recorded_at="05/12/2026, 00:37:00",
    )

    monkeypatch.setattr(suppliers, "_get_supplier_or_404", lambda *_args, **_kwargs: supplier)

    created = suppliers.create_supplier_purchase(supplier.id, payload, actor, db)

    assert len(db.added) == 1
    assert db.committed is True
    assert db.refreshed == [created]
    assert created.supplier_id == supplier.id
    assert created.branch_id == supplier.branch_id
    assert created.legacy_id == "PUR-123"
    assert created.description == "50m Cotton Fabric"
    assert created.amount == Decimal("20000")
    assert created.recorded_at == datetime(2026, 12, 5, 0, 37, 0)


def test_create_supplier_purchase_reuses_existing_legacy_id(monkeypatch):
    actor = make_actor()
    supplier = SimpleNamespace(id=uuid.uuid4(), branch_id=uuid.uuid4())
    existing_purchase = SimpleNamespace(
        tenant_id=actor.tenant_id,
        branch_id=supplier.branch_id,
        supplier_id=supplier.id,
        legacy_id="PUR-123",
        description="Old",
        quantity=Decimal("10"),
        unit_price=Decimal("100"),
        amount=Decimal("1000"),
        purchase_date=date(2026, 12, 4),
        recorded_at=None,
    )
    db = DummySession(existing_purchase)

    payload = SupplierPurchaseInput(
        id="PUR-123",
        description="Updated Cotton",
        quantity=Decimal("20"),
        unit_price=Decimal("150"),
        amount=Decimal("3000"),
        purchase_date=date(2026, 12, 5),
        recorded_at="2026-12-05T01:00:00Z",
    )

    monkeypatch.setattr(suppliers, "_get_supplier_or_404", lambda *_args, **_kwargs: supplier)

    saved = suppliers.create_supplier_purchase(supplier.id, payload, actor, db)

    assert saved is existing_purchase
    assert db.added == []
    assert db.committed is True
    assert existing_purchase.description == "Updated Cotton"
    assert existing_purchase.amount == Decimal("3000")


def test_update_and_delete_supplier_purchase(monkeypatch):
    actor = make_actor()
    supplier = SimpleNamespace(id=uuid.uuid4(), branch_id=uuid.uuid4())
    existing_purchase = SimpleNamespace(
        id=uuid.uuid4(),
        tenant_id=actor.tenant_id,
        branch_id=supplier.branch_id,
        supplier_id=supplier.id,
        legacy_id="PUR-456",
        description="Old",
        quantity=None,
        unit_price=None,
        amount=Decimal("500"),
        purchase_date=date(2026, 12, 4),
        recorded_at=None,
    )
    db = DummySession(existing_purchase)

    monkeypatch.setattr(suppliers, "_get_supplier_or_404", lambda *_args, **_kwargs: supplier)
    monkeypatch.setattr(suppliers, "_get_supplier_purchase_or_404", lambda *_args, **_kwargs: existing_purchase)

    payload = SupplierPurchaseInput(
        id="PUR-456",
        description="Silk Roll",
        quantity=Decimal("5"),
        unit_price=Decimal("200"),
        amount=Decimal("1000"),
        purchase_date=date(2026, 12, 5),
    )

    updated = suppliers.update_supplier_purchase(supplier.id, "PUR-456", payload, actor, db)
    assert updated.description == "Silk Roll"
    assert updated.amount == Decimal("1000")
    assert db.committed is True

    suppliers.delete_supplier_purchase(supplier.id, "PUR-456", actor, db)
    assert existing_purchase in db.deleted


def test_create_supplier_payment_reuses_existing_legacy_id(monkeypatch):
    actor = make_actor()
    supplier = SimpleNamespace(id=uuid.uuid4(), branch_id=uuid.uuid4())
    existing_payment = SimpleNamespace(
        tenant_id=actor.tenant_id,
        branch_id=supplier.branch_id,
        supplier_id=supplier.id,
        legacy_id="SPAY-1",
        amount=Decimal("1000"),
        payment_date=date(2026, 12, 4),
        method=SupplierPaymentMethod.MONEY,
        recorded_at=None,
        note=None,
    )
    db = DummySession(existing_payment)

    payload = SupplierPaymentInput(
        id="SPAY-1",
        amount=Decimal("2500"),
        payment_date=date(2026, 12, 5),
        method=SupplierPaymentMethod.BANK_TRANSFER,
        recorded_at="05/12/2026, 00:40:00",
        note="Ref #889",
    )

    monkeypatch.setattr(suppliers, "_get_supplier_or_404", lambda *_args, **_kwargs: supplier)

    saved = suppliers.create_supplier_payment(supplier.id, payload, actor, db)

    assert saved is existing_payment
    assert db.added == []
    assert db.committed is True
    assert existing_payment.amount == Decimal("2500")
    assert existing_payment.method == SupplierPaymentMethod.BANK_TRANSFER
    assert existing_payment.note == "Ref #889"


def test_update_and_delete_supplier_payment(monkeypatch):
    actor = make_actor()
    supplier = SimpleNamespace(id=uuid.uuid4(), branch_id=uuid.uuid4())
    existing_payment = SimpleNamespace(
        id=uuid.uuid4(),
        tenant_id=actor.tenant_id,
        branch_id=supplier.branch_id,
        supplier_id=supplier.id,
        legacy_id="SPAY-2",
        amount=Decimal("1000"),
        payment_date=date(2026, 12, 4),
        method=SupplierPaymentMethod.MONEY,
        recorded_at=None,
        note=None,
    )
    db = DummySession(existing_payment)

    monkeypatch.setattr(suppliers, "_get_supplier_or_404", lambda *_args, **_kwargs: supplier)
    monkeypatch.setattr(suppliers, "_get_supplier_payment_or_404", lambda *_args, **_kwargs: existing_payment)

    payload = SupplierPaymentInput(
        id="SPAY-2",
        amount=Decimal("1500"),
        payment_date=date(2026, 12, 5),
        method=SupplierPaymentMethod.CHEQUE,
        note="Cheque 009",
    )

    updated = suppliers.update_supplier_payment(supplier.id, "SPAY-2", payload, actor, db)
    assert updated.amount == Decimal("1500")
    assert updated.method == SupplierPaymentMethod.CHEQUE
    assert db.committed is True

    suppliers.delete_supplier_payment(supplier.id, "SPAY-2", actor, db)
    assert existing_payment in db.deleted
