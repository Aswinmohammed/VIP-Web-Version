from __future__ import annotations

import uuid
import re
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import Numeric, cast, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload

from backend.app.database import SessionLocal, get_db
from backend.app.dependencies import (
    AuthenticatedActor,
    apply_branch_scope,
    ensure_branch_in_tenant,
    get_current_actor,
    has_production_access,
    resolve_branch_scope,
)
from backend.app.models import Branch, Customer, InventoryItem, MeasurementSet, MeasurementValue, Order, OrderDelivery, OrderDeliveryItem, OrderDeliveryPaymentAllocation, OrderItem, OrderStatus, Payment
from backend.app.schemas import OrderCreate, OrderDeliveryCreate, OrderDeliveryPaymentAllocationCreate, OrderDeliveryRead, OrderRead, OrderStatusUpdate, PaymentInput, PaymentRead, ProductionNotificationRead
from backend.app.services.pdf import render_invoice_pdf
from backend.app.services.performance import time_serialization
from backend.app.services.sms import (
    dispatch_sms_logs_now,
    is_order_ready_status,
    queue_due_reminder_sms,
    queue_order_delivered_sms,
    queue_order_confirmation_sms,
    queue_payment_confirmation_sms,
    queue_order_ready_sms,
    queue_thank_you_sms,
)


router = APIRouter(prefix="/orders", tags=["orders"])
PRODUCTION_STATUSES = {OrderStatus.IN_PROGRESS, OrderStatus.COMPLETED, OrderStatus.PACKED}
ORDER_STATUS_BY_NORMALIZED_VALUE = {
    status.value.strip().lower().replace("_", " "): status
    for status in OrderStatus
}
ORDER_STATUS_BY_NORMALIZED_VALUE.update({
    status.name.strip().lower().replace("_", " "): status
    for status in OrderStatus
})


def _dispatch_immediate_sms_logs(db: Session, logs: list[object | None]) -> None:
    log_ids = [getattr(log, "id", None) for log in logs if getattr(log, "id", None) is not None]
    if not log_ids:
        return
    dispatch_sms_logs_now(db, log_ids)
    db.commit()


def _dispatch_immediate_sms_logs_in_background(log_ids: list[uuid.UUID]) -> None:
    if not log_ids:
        return

    db = SessionLocal()
    try:
        dispatch_sms_logs_now(db, log_ids)
        db.commit()
    finally:
        db.close()


def _schedule_immediate_sms_dispatch(background_tasks: BackgroundTasks | None, logs: list[object | None]) -> None:
    log_ids = [getattr(log, "id", None) for log in logs if getattr(log, "id", None) is not None]
    if not log_ids:
        return

    if background_tasks is None:
        return

    background_tasks.add_task(_dispatch_immediate_sms_logs_in_background, log_ids)


def _build_measurement_legacy_id(source_id: str | None) -> str:
    base = (source_id or "MEAS").strip()[:80] or "MEAS"
    return f"{base}-{uuid.uuid4().hex}"


def _normalize_order_status_filter(value: str | OrderStatus | None) -> OrderStatus | None:
    if value is None or value == "":
        return None
    if isinstance(value, OrderStatus):
        return value
    normalized = value.strip().lower().replace("_", " ")
    status_value = ORDER_STATUS_BY_NORMALIZED_VALUE.get(normalized)
    if not status_value:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unsupported order status filter: {value}")
    return status_value


def _lock_order_allocation(db: Session, tenant_id: uuid.UUID) -> None:
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": tenant_id.int & ((1 << 63) - 1)})


def _allocate_order_number(db: Session, tenant_id: uuid.UUID, prefix: str) -> str:
    # Serialize allocation within a tenant until the order transaction commits.
    _lock_order_allocation(db, tenant_id)
    if db.get_bind().dialect.name == "postgresql":
        # Aggregate in PostgreSQL rather than transferring the entire order history.
        pattern = f"^{prefix}([0-9]+)$"
        highest = db.scalar(select(func.max(cast(func.substring(Order.order_number, pattern), Numeric))).where(
            Order.tenant_id == tenant_id, Order.order_number.startswith(prefix, autoescape=True),
        )) or 0
        return f"{prefix}{int(highest) + 1:04d}"
    numbers = db.scalars(select(Order.order_number).where(
        Order.tenant_id == tenant_id, Order.order_number.startswith(prefix, autoescape=True),
    ))
    pattern = re.compile(re.escape(prefix) + r"(\d+)$")
    highest = max((int(match.group(1)) for number in numbers if (match := pattern.fullmatch(number))), default=0)
    return f"{prefix}{highest + 1:04d}"


def _digits_only(value: str | None) -> str:
    return "".join(character for character in (value or "") if character.isdigit())


def _normalized_phone_expression(column):
    expression = func.coalesce(column, "")
    for character in (" ", "-", "(", ")", "+", "."):
        expression = func.replace(expression, character, "")
    return expression


def _apply_order_scope(stmt, db: Session, actor: AuthenticatedActor, branch_id: uuid.UUID | None = None):
    stmt = stmt.where(Order.tenant_id == actor.tenant_id)
    if has_production_access(db, actor):
        if branch_id is not None:
            stmt = stmt.where(Order.branch_id == branch_id)
        return stmt
    return apply_branch_scope(stmt, Order, actor, branch_id)


def _resolve_order_branch_id(db: Session, actor: AuthenticatedActor, requested_branch_id: uuid.UUID | None) -> uuid.UUID | None:
    if has_production_access(db, actor):
        return requested_branch_id or actor.branch_id
    return resolve_branch_scope(actor, requested_branch_id)


def _order_load_options(include_measurements: bool = True):
    options = [
        selectinload(Order.items),
        selectinload(Order.payments),
        selectinload(Order.customer),
        selectinload(Order.branch_rel),
    ]
    if include_measurements:
        options.append(selectinload(Order.measurement_sets).selectinload(MeasurementSet.values))
    return options


def _get_order_or_404(db: Session, actor: AuthenticatedActor, order_id: uuid.UUID) -> Order:
    stmt = _apply_order_scope(
        select(Order)
        .execution_options(populate_existing=True)
        .options(*_order_load_options(include_measurements=True))
        .where(Order.id == order_id),
        db,
        actor,
    )
    order = db.scalar(stmt)
    if not order:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")
    return order


def _serialize_order(order: Order, include_measurements: bool = True) -> dict:
    item_measurements: dict[uuid.UUID, list[dict]] = {}
    if include_measurements:
        for measurement_set in order.measurement_sets:
            if measurement_set.order_item_id is None:
                continue
            item_measurements[measurement_set.order_item_id] = [
                {
                    "id": value.id,
                    "legacy_id": value.legacy_id,
                    "name": value.name,
                    "value": value.value,
                    "sort_order": value.sort_order,
                }
                for value in sorted(measurement_set.values, key=lambda current: current.sort_order)
            ]

    return {
        "id": order.id,
        "tenant_id": order.tenant_id,
        "branch_id": order.branch_id,
        "branch_name": order.branch_rel.name if order.branch_rel else None,
        "branch_code": order.branch_rel.code if order.branch_rel else None,
        "branch_address": order.branch_rel.address if order.branch_rel else None,
        "branch_phone": order.branch_rel.phone if order.branch_rel else None,
        "legacy_id": order.legacy_id,
        "customer_id": order.customer_id,
        "customer_name": order.customer.name if order.customer else None,
        "customer_phone": order.customer.phone if order.customer else None,
        "order_number": order.order_number,
        "order_date": order.order_date,
        "due_date": order.due_date,
        "status": order.status,
        "discount": order.discount,
        "advance": order.advance,
        "emergency": order.emergency,
        "is_called": order.is_called,
        "called_timestamp": order.called_timestamp,
        "call_history": order.call_history,
        "bag_count": order.bag_count,
        "created_at": order.created_at,
        "updated_at": order.updated_at,
        "measurements_included": include_measurements,
        "items": [
            {
                "id": item.id,
                "legacy_id": item.legacy_id,
                "dress_type": item.dress_type,
                "sub_name": item.sub_name,
                "inventory_item_id": item.inventory_item_id,
                "cloth_code": item.cloth_code,
                "cloth_name": item.cloth_name,
                "cloth_size": item.cloth_size,
                "stitch_fee": item.stitch_fee,
                "quantity": item.quantity,
                "price_per_unit": item.price_per_unit,
                "item_index": item.item_index,
                "note": item.note,
                "cut_sheet_note": item.cut_sheet_note,
                "is_cut": item.is_cut,
                "quality": item.quality,
                "completed_quantity": item.completed_quantity,
                "completion_data": item.completion_data,
                "completion_status": item.completion_status,
                "measurements": item_measurements.get(item.id, []),
            }
            for item in order.items
        ],
        "payments": [
            {
                "id": payment.id,
                "legacy_id": payment.legacy_id,
                "amount": payment.amount,
                "payment_date": payment.payment_date,
                "method": payment.method,
                "sub_name": payment.sub_name,
                "note": payment.note,
                "collector_user_id": payment.collector_user_id,
                "branch_id": payment.branch_id,
            }
            for payment in order.payments
        ],
    }


_MONEY_QUANTUM = Decimal("0.01")


def _money(value: Decimal | int | float | None) -> Decimal:
    return Decimal(str(value or 0)).quantize(_MONEY_QUANTUM, rounding=ROUND_HALF_UP)


def _item_gross_total(item: OrderItem) -> Decimal:
    quantity = Decimal(item.quantity or 0)
    cloth_size = Decimal(item.cloth_size or 0)
    price_per_unit = Decimal(item.price_per_unit or 0)
    stitch_fee = Decimal(item.stitch_fee or 0)
    return _money((cloth_size * price_per_unit + stitch_fee) * quantity)


def _order_item_net_subtotals(order: Order) -> dict[uuid.UUID, Decimal]:
    gross_by_item = {item.id: _item_gross_total(item) for item in order.items}
    gross_total = sum(gross_by_item.values(), Decimal("0.00"))
    discount = min(_money(order.discount), gross_total)
    net_total = max(Decimal("0.00"), gross_total - discount)
    if gross_total <= 0:
        return {item.id: Decimal("0.00") for item in order.items}

    result: dict[uuid.UUID, Decimal] = {}
    ordered_items = sorted(order.items, key=lambda item: (item.item_index, str(item.id)))
    for item in ordered_items:
        share = (discount * gross_by_item[item.id] / gross_total).quantize(_MONEY_QUANTUM, rounding=ROUND_HALF_UP)
        result[item.id] = max(Decimal("0.00"), gross_by_item[item.id] - share)

    rounding_adjustment = _money(net_total - sum(result.values(), Decimal("0.00")))
    if ordered_items:
        last_item_id = ordered_items[-1].id
        result[last_item_id] = max(Decimal("0.00"), result[last_item_id] + rounding_adjustment)
    return result


def _ready_quantity_for_delivery(order: Order, item: OrderItem) -> int:
    if order.status in {OrderStatus.COMPLETED, OrderStatus.PACKED, OrderStatus.DELIVERED}:
        return item.quantity
    if item.completion_status.value == "completed":
        return item.quantity
    if item.completion_data:
        completed_count = sum(bool(value) for value in item.completion_data)
        return min(item.quantity, max(item.completed_quantity or 0, completed_count))
    return min(item.quantity, max(0, item.completed_quantity or 0))


def _delivery_load_options():
    return (
        selectinload(OrderDelivery.items),
        selectinload(OrderDelivery.payment_allocations).selectinload(OrderDeliveryPaymentAllocation.payment),
        selectinload(OrderDelivery.recorded_by_user),
    )


def _serialize_delivery(delivery: OrderDelivery) -> dict:
    subtotal = sum((Decimal(item.subtotal_amount) for item in delivery.items), Decimal("0.00"))
    paid = sum((Decimal(allocation.amount) for allocation in delivery.payment_allocations), Decimal("0.00"))
    return {
        "id": delivery.id,
        "order_id": delivery.order_id,
        "initiating_payment_id": delivery.initiating_payment_id,
        "sub_name": delivery.sub_name,
        "received_by": delivery.received_by,
        "delivered_at": delivery.delivered_at,
        "balance_responsible_sub_name": delivery.balance_responsible_sub_name,
        "guarantor_name": delivery.guarantor_name,
        "guarantor_phone": delivery.guarantor_phone,
        "note": delivery.note,
        "recorded_by_user_id": delivery.recorded_by_user_id,
        "recorded_by_username": delivery.recorded_by_user.username if delivery.recorded_by_user else None,
        "items": [
            {
                "order_item_id": item.order_item_id,
                "dress_type": item.dress_type,
                "sub_name": item.sub_name,
                "quantity": item.quantity,
                "subtotal_amount": item.subtotal_amount,
            }
            for item in delivery.items
        ],
        "payment_allocations": [
            {
                "payment_id": allocation.payment_id,
                "amount": allocation.amount,
                "payment_date": allocation.payment.payment_date,
                "method": allocation.payment.method,
                "payer_name": allocation.payment.sub_name,
            }
            for allocation in delivery.payment_allocations
        ],
        "subtotal_amount": subtotal,
        "paid_amount": paid,
        "balance_due": max(Decimal("0.00"), subtotal - paid),
    }


def _delivery_order_item_totals(db: Session, order_id: uuid.UUID) -> tuple[dict[uuid.UUID, int], dict[uuid.UUID, Decimal]]:
    rows = db.execute(
        select(
            OrderDeliveryItem.order_item_id,
            func.sum(OrderDeliveryItem.quantity),
            func.sum(OrderDeliveryItem.subtotal_amount),
        )
        .join(OrderDelivery, OrderDelivery.id == OrderDeliveryItem.delivery_id)
        .where(OrderDelivery.order_id == order_id)
        .group_by(OrderDeliveryItem.order_item_id)
    ).all()
    return (
        {item_id: int(quantity or 0) for item_id, quantity, _ in rows},
        {item_id: _money(amount) for item_id, _, amount in rows},
    )


def _allocated_payment_totals(db: Session, order_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
    rows = db.execute(
        select(OrderDeliveryPaymentAllocation.payment_id, func.sum(OrderDeliveryPaymentAllocation.amount))
        .join(OrderDelivery, OrderDelivery.id == OrderDeliveryPaymentAllocation.delivery_id)
        .where(OrderDelivery.order_id == order_id)
        .group_by(OrderDeliveryPaymentAllocation.payment_id)
    ).all()
    return {payment_id: _money(amount) for payment_id, amount in rows}


def _delivery_payment_ids(db: Session, order_id: uuid.UUID) -> set[uuid.UUID]:
    initiating = set(db.scalars(select(OrderDelivery.initiating_payment_id).where(OrderDelivery.order_id == order_id)).all())
    allocated = set(
        db.scalars(
            select(OrderDeliveryPaymentAllocation.payment_id)
            .join(OrderDelivery, OrderDelivery.id == OrderDeliveryPaymentAllocation.delivery_id)
            .where(OrderDelivery.order_id == order_id)
        ).all()
    )
    return initiating | allocated


def _next_measurement_version(db: Session, customer_id: uuid.UUID, dress_type: str) -> int:
    max_version = db.scalar(
        select(func.max(MeasurementSet.version_no)).where(
            MeasurementSet.customer_id == customer_id,
            MeasurementSet.dress_type == dress_type,
        )
    )
    return int(max_version or 0) + 1


def _enforce_branch_status_policy(actor: AuthenticatedActor, branch: Branch, next_status: OrderStatus) -> None:
    if actor.is_master_admin:
        return
    if "orders" in (branch.access_areas or []):
        return
    if next_status in PRODUCTION_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This branch can create orders, but production statuses are maintained by the main branch",
        )


def _create_measurement_snapshot(
    db: Session,
    actor: AuthenticatedActor,
    customer_id: uuid.UUID,
    branch_id: uuid.UUID,
    order: Order,
    order_item: OrderItem,
    measurements,
) -> None:
    if not measurements:
        return

    measurement_set = MeasurementSet(
        tenant_id=actor.tenant_id,
        branch_id=branch_id,
        customer_id=customer_id,
        order_id=order.id,
        order_item_id=order_item.id,
        dress_type=order_item.dress_type,
        version_no=_next_measurement_version(db, customer_id, order_item.dress_type),
        note=order_item.note,
        captured_at=datetime.now(timezone.utc),
    )
    db.add(measurement_set)
    db.flush()

    for index, measurement in enumerate(measurements):
        db.add(
            MeasurementValue(
                tenant_id=actor.tenant_id,
                branch_id=branch_id,
                measurement_set_id=measurement_set.id,
                legacy_id=_build_measurement_legacy_id(measurement.id),
                name=measurement.name,
                value=measurement.value,
                sort_order=measurement.sort_order if measurement.sort_order else index,
            )
        )


def _adjust_inventory_for_order_items(db: Session, actor: AuthenticatedActor, items: list[OrderItem], is_restore: bool = False) -> None:
    from decimal import Decimal
    for item in items:
        if item.inventory_item_id:
            inventory_item = db.scalar(
                select(InventoryItem).where(
                    InventoryItem.id == item.inventory_item_id,
                    InventoryItem.tenant_id == actor.tenant_id
                ).with_for_update()
            )
            if inventory_item:
                amount_to_adjust = Decimal(str(item.cloth_size or 1)) * Decimal(str(item.quantity))
                if is_restore:
                    inventory_item.quantity += amount_to_adjust
                else:
                    new_qty = inventory_item.quantity - amount_to_adjust
                    if new_qty < 0:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=f"Insufficient stock for '{inventory_item.name}'. Available: {inventory_item.quantity}, requested: {amount_to_adjust}",
                        )
                    inventory_item.quantity = new_qty

def _replace_order_payload(db: Session, actor: AuthenticatedActor, order: Order, payload: OrderCreate) -> None:
    delivered_quantities, _ = _delivery_order_item_totals(db, order.id)
    protected_payment_ids = _delivery_payment_ids(db, order.id)
    if delivered_quantities and _money(payload.discount) != _money(order.discount):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The order discount is locked after a member delivery so recorded balances stay auditable.",
        )

    scoped_branch_id = _resolve_order_branch_id(db, actor, payload.branch_id or order.branch_id)
    if scoped_branch_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="branch_id is required")
    if delivered_quantities and (
        scoped_branch_id != order.branch_id
        or payload.customer_id != order.customer_id
        or payload.status == OrderStatus.CANCELLED and order.status != OrderStatus.CANCELLED
    ):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Branch, customer, and cancellation state are locked after a member delivery to preserve its history.")
    branch = ensure_branch_in_tenant(db, actor.tenant_id, scoped_branch_id)
    _enforce_branch_status_policy(actor, branch, payload.status)

    customer_stmt = select(Customer).where(
        Customer.id == payload.customer_id,
        Customer.tenant_id == actor.tenant_id,
        Customer.branch_id == scoped_branch_id,
    )
    if not has_production_access(db, actor):
        customer_stmt = apply_branch_scope(customer_stmt, Customer, actor, scoped_branch_id)
    customer = db.scalar(customer_stmt)
    if not customer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found in accessible branch")

    order.branch_id = scoped_branch_id
    order.customer_id = payload.customer_id
    order.order_number = payload.order_number or order.order_number
    order.order_date = payload.order_date
    order.due_date = payload.due_date
    order.status = payload.status
    order.discount = payload.discount
    order.advance = payload.advance
    order.emergency = payload.emergency
    order.is_called = payload.is_called
    order.called_timestamp = payload.called_timestamp
    order.call_history = payload.call_history
    order.bag_count = payload.bag_count

    existing_items_by_id = {str(item.id): item for item in order.items}
    existing_items_by_id.update({item.legacy_id: item for item in order.items if item.legacy_id})
    payload_item_ids = [entry.id for entry in payload.items if entry.id]
    if len(payload_item_ids) != len(set(payload_item_ids)):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Order contains duplicate item identifiers")
    matched_item_ids: set[uuid.UUID] = set()

    payload_by_server_id = {entry.id: entry for entry in payload.items if entry.id}
    for delivered_item_id, delivered_quantity in delivered_quantities.items():
        current_item = next((item for item in order.items if item.id == delivered_item_id), None)
        submitted_item = payload_by_server_id.get(str(delivered_item_id))
        if current_item is None or submitted_item is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A dress with delivery history cannot be removed from the order.")
        immutable_values_match = (
            submitted_item.dress_type == current_item.dress_type
            and (submitted_item.sub_name or "").strip().casefold() == (current_item.sub_name or "").strip().casefold()
            and submitted_item.quantity == current_item.quantity
            and _money(submitted_item.cloth_size) == _money(current_item.cloth_size)
            and _money(submitted_item.stitch_fee) == _money(current_item.stitch_fee)
            and _money(submitted_item.price_per_unit) == _money(current_item.price_per_unit)
        )
        if not immutable_values_match or submitted_item.quantity < delivered_quantity:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Dress details with delivery history are locked to protect the recorded member balance.",
            )

    for measurement_set in list(order.measurement_sets):
        db.delete(measurement_set)

    for item_payload in payload.items:
        order_item = existing_items_by_id.get(item_payload.id or "")
        if order_item is not None:
            matched_item_ids.add(order_item.id)
            order_item.branch_id = scoped_branch_id
            order_item.legacy_id = order_item.legacy_id or (item_payload.id if item_payload.id != str(order_item.id) else None)
            order_item.dress_type = item_payload.dress_type
            order_item.sub_name = item_payload.sub_name
            order_item.inventory_item_id = item_payload.inventory_item_id
            order_item.cloth_code = item_payload.cloth_code
            order_item.cloth_name = item_payload.cloth_name
            order_item.cloth_size = item_payload.cloth_size
            order_item.stitch_fee = item_payload.stitch_fee
            order_item.quantity = item_payload.quantity
            order_item.price_per_unit = item_payload.price_per_unit
            order_item.item_index = item_payload.item_index
            order_item.note = item_payload.note
            if "cut_sheet_note" in item_payload.model_fields_set:
                order_item.cut_sheet_note = item_payload.cut_sheet_note
            order_item.is_cut = item_payload.is_cut
            order_item.quality = item_payload.quality
            order_item.completed_quantity = item_payload.completed_quantity
            order_item.completion_data = item_payload.completion_data
            order_item.completion_status = item_payload.completion_status
        else:
            order_item = OrderItem(
                tenant_id=actor.tenant_id,
                branch_id=scoped_branch_id,
                order_id=order.id,
                legacy_id=item_payload.id,
                dress_type=item_payload.dress_type,
                sub_name=item_payload.sub_name,
                inventory_item_id=item_payload.inventory_item_id,
                cloth_code=item_payload.cloth_code,
                cloth_name=item_payload.cloth_name,
                cloth_size=item_payload.cloth_size,
                stitch_fee=item_payload.stitch_fee,
                quantity=item_payload.quantity,
                price_per_unit=item_payload.price_per_unit,
                item_index=item_payload.item_index,
                note=item_payload.note,
                cut_sheet_note=item_payload.cut_sheet_note,
                is_cut=item_payload.is_cut,
                quality=item_payload.quality,
                completed_quantity=item_payload.completed_quantity,
                completion_data=item_payload.completion_data,
                completion_status=item_payload.completion_status,
            )
            db.add(order_item)
            db.flush()
        _create_measurement_snapshot(db, actor, payload.customer_id, scoped_branch_id, order, order_item, item_payload.measurements)

    for existing_item in list(order.items):
        if existing_item.id in matched_item_ids:
            continue
        db.delete(existing_item)

    existing_payments_by_id = {str(payment.id): payment for payment in order.payments}
    existing_payments_by_id.update({payment.legacy_id: payment for payment in order.payments if payment.legacy_id})
    submitted_payment_ids = {payment_payload.id for payment_payload in payload.payments if payment_payload.id}
    if any(str(payment_id) not in submitted_payment_ids and next((payment.legacy_id for payment in order.payments if payment.id == payment_id), None) not in submitted_payment_ids for payment_id in protected_payment_ids):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A payment linked to a member delivery cannot be removed.")
    for existing_payment in list(order.payments):
        if str(existing_payment.id) not in submitted_payment_ids and existing_payment.legacy_id not in submitted_payment_ids:
            db.delete(existing_payment)

    for payment_payload in payload.payments:
        payment = existing_payments_by_id.get(payment_payload.id or "")
        if payment is not None and payment.id in protected_payment_ids:
            submitted_values_match = (
                _money(payment_payload.amount) == _money(payment.amount)
                and payment_payload.payment_date == payment.payment_date
                and payment_payload.method == payment.method
                and (payment_payload.sub_name or "").strip() == (payment.sub_name or "").strip()
                and (payment_payload.note or "").strip() == (payment.note or "").strip()
            )
            if not submitted_values_match:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A payment linked to a member delivery cannot be changed.")
        if payment is None:
            payment = Payment(
                tenant_id=actor.tenant_id,
                branch_id=scoped_branch_id,
                order_id=order.id,
                collector_user_id=actor.id,
            )
            db.add(payment)
        payment.amount = payment_payload.amount
        payment.payment_date = payment_payload.payment_date
        payment.method = payment_payload.method
        payment.sub_name = payment_payload.sub_name
        payment.note = payment_payload.note


@router.get("", response_model=list[OrderRead])
def list_orders(
    branch_id: uuid.UUID | None = Query(default=None),
    status_filter: str | None = Query(default=None),
    customer_id: uuid.UUID | None = Query(default=None),
    order_number: str | None = Query(default=None, max_length=120),
    search: str | None = Query(default=None, min_length=1, max_length=120),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    emergency_only: bool = Query(default=False),
    due_on: date | None = Query(default=None),
    sort: Literal["newest", "oldest"] = Query(default="newest"),
    limit: int | None = Query(default=None, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    include_measurements: bool = Query(default=False),
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> list[dict]:
    # Join the two scalar relationships in the listing query to avoid extra
    # database round trips on every status change. Collections stay batched.
    options = [
        selectinload(Order.items),
        selectinload(Order.payments),
        joinedload(Order.customer),
        joinedload(Order.branch_rel),
    ]
    if include_measurements:
        options.append(selectinload(Order.measurement_sets).selectinload(MeasurementSet.values))
    stmt = select(Order).options(*options).order_by(*(
        (Order.order_date.asc(), Order.created_at.asc(), Order.id.asc())
        if sort == "oldest" else
        (Order.order_date.desc(), Order.created_at.desc(), Order.id.desc())
    ))
    stmt = _apply_order_scope(stmt, db, actor, branch_id)
    normalized_status_filter = _normalize_order_status_filter(status_filter)
    if normalized_status_filter is not None:
        stmt = stmt.where(Order.status == normalized_status_filter)
    if customer_id is not None:
        stmt = stmt.where(Order.customer_id == customer_id)
    if order_number is not None:
        stmt = stmt.where(Order.order_number == order_number)
    if from_date is not None:
        stmt = stmt.where(Order.order_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(Order.order_date <= to_date)
    if emergency_only:
        stmt = stmt.where(
            Order.emergency.is_(True),
            Order.status.notin_([OrderStatus.DELIVERED, OrderStatus.PACKED, OrderStatus.DUE]),
        )
    if due_on is not None:
        stmt = stmt.where(Order.due_date == due_on)
    if search:
        search_text = search.strip()
        search_digits = _digits_only(search_text)
        customer_name_match = Customer.name.ilike(f"%{search_text}%")
        order_number_match = Order.order_number.ilike(f"%{search_text}%")
        search_conditions = [customer_name_match, order_number_match]
        if search_digits:
            normalized_phone = _normalized_phone_expression(Customer.phone)
            search_conditions.append(normalized_phone.ilike(f"%{search_digits}%"))
        stmt = stmt.join(Order.customer).where(or_(*search_conditions))
    if offset:
        stmt = stmt.offset(offset)
    if limit is not None:
        stmt = stmt.limit(limit)
    records = list(db.scalars(stmt))
    with time_serialization():
        return [_serialize_order(order, include_measurements=include_measurements) for order in records]


@router.get("/production-notifications", response_model=list[ProductionNotificationRead])
def list_production_notifications(
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> list[dict]:
    if actor.is_master_admin:
        current_branch = None
    else:
        if actor.branch_id is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Branch admin is missing a branch assignment")
        current_branch = ensure_branch_in_tenant(db, actor.tenant_id, actor.branch_id)
        if not current_branch.is_production_hub:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Production notifications are available only for production branches")

    latest_order_number = (
        select(Order.order_number)
        .where(
            Order.tenant_id == actor.tenant_id,
            Order.branch_id == Branch.id,
            Order.status == OrderStatus.PENDING,
        )
        .order_by(Order.created_at.desc())
        .limit(1)
        .correlate(Branch)
        .scalar_subquery()
    )

    stmt = (
        select(
            Branch.id.label("branch_id"),
            Branch.name.label("branch_name"),
            latest_order_number.label("latest_order_number"),
            func.count(Order.id).label("pending_count"),
        )
        .join(
            Order,
            Order.branch_id == Branch.id,
        )
        .where(
            Branch.tenant_id == actor.tenant_id,
            Branch.is_production_hub.is_(False),
            Order.tenant_id == actor.tenant_id,
            Order.status == OrderStatus.PENDING,
        )
        .group_by(Branch.id, Branch.name)
        .order_by(Branch.name.asc())
    )

    return [
        {
            "branch_id": row.branch_id,
            "branch_name": row.branch_name,
            "latest_order_number": row.latest_order_number,
            "count": row.pending_count,
        }
        for row in db.execute(stmt)
    ]


@router.post("", response_model=OrderRead, status_code=status.HTTP_201_CREATED)
def create_order(
    payload: OrderCreate,
    background_tasks: BackgroundTasks,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> dict:
    scoped_branch_id = _resolve_order_branch_id(db, actor, payload.branch_id)
    if scoped_branch_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="branch_id is required")
    branch = ensure_branch_in_tenant(db, actor.tenant_id, scoped_branch_id)
    _enforce_branch_status_policy(actor, branch, payload.status)

    customer_stmt = select(Customer).where(
        Customer.id == payload.customer_id,
        Customer.tenant_id == actor.tenant_id,
        Customer.branch_id == scoped_branch_id,
    )
    if not has_production_access(db, actor):
        customer_stmt = apply_branch_scope(customer_stmt, Customer, actor, scoped_branch_id)
    customer = db.scalar(customer_stmt)
    if not customer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found in accessible branch")

    # Idempotency guard: if an order with this legacy_id already exists for this tenant, return it
    if payload.order_number:
        existing_order = db.scalar(
            _apply_order_scope(
                select(Order)
                .options(
                    selectinload(Order.items),
                    selectinload(Order.payments),
                    selectinload(Order.customer),
                    selectinload(Order.branch_rel),
                    selectinload(Order.measurement_sets).selectinload(MeasurementSet.values),
                )
                .where(Order.order_number == payload.order_number),
                db,
                actor,
            )
        )
        if existing_order is not None:
            return _serialize_order(existing_order)

    creation_legacy_id = f"web-create:{payload.creation_key}" if payload.creation_key else None
    if creation_legacy_id:
        _lock_order_allocation(db, actor.tenant_id)
        existing_id = db.scalar(_apply_order_scope(
            select(Order.id).where(Order.legacy_id == creation_legacy_id, Order.branch_id == scoped_branch_id),
            db, actor,
        ))
        if existing_id:
            return _serialize_order(_get_order_or_404(db, actor, existing_id))

    order_number = payload.order_number or (
        _allocate_order_number(db, actor.tenant_id, payload.order_number_prefix)
        if payload.order_number_prefix else f"ORD-{int(datetime.now(timezone.utc).timestamp())}"
    )
    order = Order(
        tenant_id=actor.tenant_id,
        branch_id=scoped_branch_id,
        legacy_id=creation_legacy_id,
        customer_id=payload.customer_id,
        order_number=order_number,
        order_date=payload.order_date,
        due_date=payload.due_date,
        status=payload.status,
        discount=payload.discount,
        advance=payload.advance,
        emergency=payload.emergency,
        is_called=payload.is_called,
        called_timestamp=payload.called_timestamp,
        call_history=payload.call_history,
        bag_count=payload.bag_count,
    )
    
    try:
        db.add(order)
        db.flush()
    except IntegrityError:
        db.rollback()
        # If we hit an integrity error on order_number + tenant_id, just return the existing one.
        if payload.order_number:
            existing_order = db.scalar(
                _apply_order_scope(
                    select(Order)
                    .options(
                        selectinload(Order.items),
                        selectinload(Order.payments),
                        selectinload(Order.customer),
                        selectinload(Order.branch_rel),
                        selectinload(Order.measurement_sets).selectinload(MeasurementSet.values),
                    )
                    .where(Order.order_number == payload.order_number),
                    db,
                    actor,
                )
            )
            if existing_order is not None:
                return _serialize_order(existing_order)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Order already exists")

    created_order_id = order.id

    for item_payload in payload.items:
        order_item = OrderItem(
            tenant_id=actor.tenant_id,
            branch_id=scoped_branch_id,
            order_id=order.id,
            dress_type=item_payload.dress_type,
            sub_name=item_payload.sub_name,
            inventory_item_id=item_payload.inventory_item_id,
            cloth_code=item_payload.cloth_code,
            cloth_name=item_payload.cloth_name,
            cloth_size=item_payload.cloth_size,
            stitch_fee=item_payload.stitch_fee,
            quantity=item_payload.quantity,
            price_per_unit=item_payload.price_per_unit,
            item_index=item_payload.item_index,
            note=item_payload.note,
            cut_sheet_note=item_payload.cut_sheet_note,
            is_cut=item_payload.is_cut,
            quality=item_payload.quality,
            completed_quantity=item_payload.completed_quantity,
            completion_data=item_payload.completion_data,
            completion_status=item_payload.completion_status,
        )
        db.add(order_item)
        db.flush()
        _create_measurement_snapshot(db, actor, payload.customer_id, scoped_branch_id, order, order_item, item_payload.measurements)

    # Deduct inventory stock if order is not immediately Cancelled
    if payload.status != OrderStatus.CANCELLED:
        _adjust_inventory_for_order_items(db, actor, list(order.items), is_restore=False)

    for payment_payload in payload.payments:
        payment = Payment(
            tenant_id=actor.tenant_id,
            branch_id=scoped_branch_id,
            order_id=order.id,
            collector_user_id=actor.id,
            amount=payment_payload.amount,
            payment_date=payment_payload.payment_date,
            method=payment_payload.method,
            sub_name=payment_payload.sub_name,
            note=payment_payload.note,
        )
        db.add(payment)
        db.flush()
    db.commit()
    loaded_order = _get_order_or_404(db, actor, created_order_id)
    loaded_customer = loaded_order.customer
    if loaded_customer is None:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Customer relationship missing after order creation")
    queued_logs: list[object | None] = []
    if loaded_order.status != OrderStatus.HOLD:
        queued_logs.append(queue_order_confirmation_sms(db, loaded_order, loaded_customer))
        if is_order_ready_status(loaded_order.status):
            queued_logs.append(queue_order_ready_sms(db, loaded_order, loaded_customer))
        if loaded_order.status == OrderStatus.DUE:
            queued_logs.append(queue_due_reminder_sms(db, loaded_order, loaded_customer, reference_date=loaded_order.due_date or loaded_order.order_date))
        if loaded_order.status == OrderStatus.DELIVERED:
            queued_logs.append(queue_order_delivered_sms(db, loaded_order, loaded_customer))
        queued_logs.append(queue_thank_you_sms(db, loaded_order, loaded_customer))

    db.commit()
    _schedule_immediate_sms_dispatch(background_tasks, queued_logs)
    return _serialize_order(_get_order_or_404(db, actor, created_order_id))


@router.put("/{order_id}", response_model=OrderRead)
def update_order(
    order_id: uuid.UUID,
    payload: OrderCreate,
    background_tasks: BackgroundTasks,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> dict:
    order = _get_order_or_404(db, actor, order_id)
    previous_status = order.status
    old_items = list(order.items)
    
    # Restore stock for old items if order wasn't previously cancelled
    if previous_status != OrderStatus.CANCELLED:
        _adjust_inventory_for_order_items(db, actor, old_items, is_restore=True)

    _replace_order_payload(db, actor, order, payload)
    
    # Deduct stock for new items if order is not cancelled
    if payload.status != OrderStatus.CANCELLED:
        # Fetch newly created items since order.items relation isn't automatically updated after flush
        new_items = db.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all()
        _adjust_inventory_for_order_items(db, actor, list(new_items), is_restore=False)
        
    db.commit()
    loaded_order = _get_order_or_404(db, actor, order_id)
    queued_logs: list[object | None] = []
    if not is_order_ready_status(previous_status) and is_order_ready_status(loaded_order.status) and loaded_order.customer is not None:
        queued_logs.append(queue_order_ready_sms(db, loaded_order, loaded_order.customer))
    if previous_status != OrderStatus.DUE and loaded_order.status == OrderStatus.DUE and loaded_order.customer is not None:
        queued_logs.append(queue_due_reminder_sms(db, loaded_order, loaded_order.customer, reference_date=loaded_order.due_date or loaded_order.order_date))
    if previous_status != OrderStatus.DELIVERED and loaded_order.status == OrderStatus.DELIVERED and loaded_order.customer is not None:
        queued_logs.append(queue_order_delivered_sms(db, loaded_order, loaded_order.customer))
    db.commit()
    _schedule_immediate_sms_dispatch(background_tasks, queued_logs)
    return _serialize_order(_get_order_or_404(db, actor, order.id))


@router.get("/{order_id}", response_model=OrderRead)
def get_order(order_id: uuid.UUID, actor: AuthenticatedActor = Depends(get_current_actor), db: Session = Depends(get_db)) -> dict:
    return _serialize_order(_get_order_or_404(db, actor, order_id))


@router.patch("/{order_id}/status", response_model=OrderRead)
def update_order_status(
    order_id: uuid.UUID,
    payload: OrderStatusUpdate,
    background_tasks: BackgroundTasks,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> dict:
    order = _get_order_or_404(db, actor, order_id)
    if payload.status == OrderStatus.CANCELLED and db.scalar(select(OrderDelivery.id).where(OrderDelivery.order_id == order.id).limit(1)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An order with member delivery history cannot be cancelled; update its remaining workflow without erasing the handover record.")
    branch = ensure_branch_in_tenant(db, actor.tenant_id, order.branch_id)
    _enforce_branch_status_policy(actor, branch, payload.status)
    previous_status = order.status
    order.status = payload.status
    db.commit()
    current_order = _get_order_or_404(db, actor, order_id)
    queued_logs: list[object | None] = []
    if not is_order_ready_status(previous_status) and is_order_ready_status(current_order.status) and current_order.customer is not None:
        queued_logs.append(queue_order_ready_sms(db, current_order, current_order.customer))
    if previous_status != OrderStatus.DUE and current_order.status == OrderStatus.DUE and current_order.customer is not None:
        queued_logs.append(queue_due_reminder_sms(db, current_order, current_order.customer, reference_date=current_order.due_date or current_order.order_date))
    if previous_status != OrderStatus.DELIVERED and current_order.status == OrderStatus.DELIVERED and current_order.customer is not None:
        queued_logs.append(queue_order_delivered_sms(db, current_order, current_order.customer))
    db.commit()
    _schedule_immediate_sms_dispatch(background_tasks, queued_logs)
    return _serialize_order(_get_order_or_404(db, actor, order_id))


@router.get("/{order_id}/deliveries", response_model=list[OrderDeliveryRead])
def list_order_deliveries(
    order_id: uuid.UUID,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> list[dict]:
    order = _get_order_or_404(db, actor, order_id)
    stmt = (
        select(OrderDelivery)
        .options(*_delivery_load_options())
        .where(OrderDelivery.order_id == order.id, OrderDelivery.tenant_id == actor.tenant_id)
        .order_by(OrderDelivery.delivered_at.desc(), OrderDelivery.created_at.desc())
    )
    return [_serialize_delivery(delivery) for delivery in db.scalars(stmt).all()]


@router.post("/{order_id}/deliveries", response_model=OrderDeliveryRead, status_code=status.HTTP_201_CREATED)
def create_order_delivery(
    order_id: uuid.UUID,
    payload: OrderDeliveryCreate,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> dict:
    order = db.scalar(
        _apply_order_scope(
            select(Order).where(Order.id == order_id).with_for_update(), db, actor
        )
    )
    if not order:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")
    items = db.scalars(
        select(OrderItem)
        .where(OrderItem.order_id == order.id, OrderItem.tenant_id == actor.tenant_id, OrderItem.branch_id == order.branch_id)
        .order_by(OrderItem.item_index, OrderItem.id)
        .with_for_update()
    ).all()
    normalized_member = payload.sub_name.strip().casefold()
    matching_items = [item for item in items if (item.sub_name or "").strip().casefold() == normalized_member]
    if not matching_items:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Choose a member name already used on this order.")

    if not payload.items or len({line.order_item_id for line in payload.items}) != len(payload.items):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Each dress line can only appear once in a handover.")

    delivered_quantities, delivered_subtotals = _delivery_order_item_totals(db, order.id)
    net_subtotals = _order_item_net_subtotals(order)
    item_by_id = {item.id: item for item in matching_items}
    handover_items: list[tuple[OrderItem, int, Decimal]] = []
    for line in payload.items:
        item = item_by_id.get(line.order_item_id)
        if item is None:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Selected dresses must belong to the chosen member.")
        already_delivered = delivered_quantities.get(item.id, 0)
        remaining_quantity = max(0, item.quantity - already_delivered)
        ready_quantity = max(0, _ready_quantity_for_delivery(order, item) - already_delivered)
        if line.quantity > remaining_quantity or line.quantity > ready_quantity:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Only {ready_quantity} ready, undelivered {item.dress_type} item(s) remain for {payload.sub_name.strip()}.",
            )
        remaining_net = max(Decimal("0.00"), net_subtotals.get(item.id, Decimal("0.00")) - delivered_subtotals.get(item.id, Decimal("0.00")))
        if line.quantity == remaining_quantity:
            line_subtotal = remaining_net
        else:
            line_subtotal = _money(net_subtotals.get(item.id, Decimal("0.00")) * Decimal(line.quantity) / Decimal(item.quantity))
            line_subtotal = min(line_subtotal, remaining_net)
        handover_items.append((item, line.quantity, line_subtotal))

    subtotal = _money(sum((line_total for _, _, line_total in handover_items), Decimal("0.00")))
    if not payload.payment_allocations:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Allocate at least part of a recorded payment to this handover.")
    if len({allocation.payment_id for allocation in payload.payment_allocations}) != len(payload.payment_allocations):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Each payment can only be allocated once per handover.")
    allocation_ids = {allocation.payment_id for allocation in payload.payment_allocations}
    if payload.initiating_payment_id not in allocation_ids:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="The payment row used to start this handover must have an allocation.")

    payment_rows = db.scalars(
        select(Payment)
        .where(
            Payment.id.in_(allocation_ids),
            Payment.order_id == order.id,
            Payment.tenant_id == actor.tenant_id,
            Payment.branch_id == order.branch_id,
        )
        .with_for_update()
    ).all()
    payments_by_id = {payment.id: payment for payment in payment_rows}
    if len(payments_by_id) != len(allocation_ids):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Payments must belong to this order and branch.")
    allocated_amounts = _allocated_payment_totals(db, order.id)
    allocation_total = Decimal("0.00")
    for allocation in payload.payment_allocations:
        amount = _money(allocation.amount)
        if amount <= 0:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Payment allocations must be greater than zero.")
        available = _money(payments_by_id[allocation.payment_id].amount) - allocated_amounts.get(allocation.payment_id, Decimal("0.00"))
        if amount > available:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A payment cannot be allocated beyond its unallocated amount.")
        allocation_total += amount
    if allocation_total > subtotal:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Allocated payments cannot exceed the delivered dresses' subtotal.")

    balance_due = _money(subtotal - allocation_total)
    names = {(item.sub_name or "").strip().casefold() for item in items if (item.sub_name or "").strip()}
    responsible_name = (payload.balance_responsible_sub_name or "").strip()
    if balance_due > 0 and (not responsible_name or responsible_name.casefold() not in names):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Choose the order member responsible for the remaining balance.")
    if responsible_name and responsible_name.casefold() not in names:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="The balance-responsible person must be a named order member.")

    delivery = OrderDelivery(
        tenant_id=actor.tenant_id,
        branch_id=order.branch_id,
        order_id=order.id,
        initiating_payment_id=payload.initiating_payment_id,
        sub_name=payload.sub_name.strip(),
        received_by=payload.received_by.strip(),
        balance_responsible_sub_name=responsible_name or None,
        guarantor_name=(payload.guarantor_name or "").strip() or None,
        guarantor_phone=(payload.guarantor_phone or "").strip() or None,
        note=(payload.note or "").strip() or None,
        recorded_by_user_id=actor.id,
    )
    db.add(delivery)
    db.flush()
    for item, quantity, line_subtotal in handover_items:
        db.add(OrderDeliveryItem(
            tenant_id=actor.tenant_id,
            branch_id=order.branch_id,
            delivery_id=delivery.id,
            order_item_id=item.id,
            dress_type=item.dress_type,
            sub_name=(item.sub_name or payload.sub_name).strip(),
            quantity=quantity,
            subtotal_amount=line_subtotal,
        ))
    for allocation in payload.payment_allocations:
        db.add(OrderDeliveryPaymentAllocation(
            tenant_id=actor.tenant_id,
            branch_id=order.branch_id,
            delivery_id=delivery.id,
            payment_id=allocation.payment_id,
            amount=_money(allocation.amount),
        ))
    db.commit()
    saved_delivery = db.scalar(
        select(OrderDelivery).options(*_delivery_load_options()).where(
            OrderDelivery.id == delivery.id, OrderDelivery.order_id == order.id, OrderDelivery.tenant_id == actor.tenant_id
        )
    )
    if not saved_delivery:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Handover was saved but could not be reloaded.")
    return _serialize_delivery(saved_delivery)


@router.post("/{order_id}/deliveries/{delivery_id}/payments", response_model=OrderDeliveryRead)
def apply_delivery_payment(
    order_id: uuid.UUID,
    delivery_id: uuid.UUID,
    payload: OrderDeliveryPaymentAllocationCreate,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> dict:
    order = db.scalar(
        _apply_order_scope(select(Order).where(Order.id == order_id).with_for_update(), db, actor)
    )
    if not order:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")
    delivery = db.scalar(
        select(OrderDelivery)
        .options(*_delivery_load_options())
        .where(OrderDelivery.id == delivery_id, OrderDelivery.order_id == order.id, OrderDelivery.tenant_id == actor.tenant_id)
        .with_for_update()
    )
    if not delivery:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member handover not found")
    subtotal = _money(sum((Decimal(item.subtotal_amount) for item in delivery.items), Decimal("0.00")))
    paid = _money(sum((Decimal(allocation.amount) for allocation in delivery.payment_allocations), Decimal("0.00")))
    balance_due = _money(subtotal - paid)
    amount = _money(payload.amount)
    if amount <= 0 or amount > balance_due:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Payment must be between Rs. 0.01 and the remaining delivery balance of Rs. {balance_due:.2f}.")
    payment = db.scalar(
        select(Payment)
        .where(
            Payment.id == payload.payment_id,
            Payment.order_id == order.id,
            Payment.tenant_id == actor.tenant_id,
            Payment.branch_id == order.branch_id,
        )
        .with_for_update()
    )
    if not payment:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Payment must belong to this order and branch.")
    allocated_amounts = _allocated_payment_totals(db, order.id)
    available = _money(payment.amount) - allocated_amounts.get(payment.id, Decimal("0.00"))
    if amount > available:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Only Rs. {available:.2f} of this payment remains unallocated.")
    existing_allocation = next((entry for entry in delivery.payment_allocations if entry.payment_id == payment.id), None)
    if existing_allocation:
        existing_allocation.amount = _money(existing_allocation.amount) + amount
    else:
        db.add(OrderDeliveryPaymentAllocation(
            tenant_id=actor.tenant_id,
            branch_id=order.branch_id,
            delivery_id=delivery.id,
            payment_id=payment.id,
            amount=amount,
        ))
    db.commit()
    saved_delivery = db.scalar(
        select(OrderDelivery).options(*_delivery_load_options()).where(
            OrderDelivery.id == delivery.id, OrderDelivery.order_id == order.id, OrderDelivery.tenant_id == actor.tenant_id
        )
    )
    return _serialize_delivery(saved_delivery)



@router.post("/{order_id}/payments", response_model=PaymentRead, status_code=status.HTTP_201_CREATED)
def add_payment(
    order_id: uuid.UUID,
    payload: PaymentInput,
    background_tasks: BackgroundTasks,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> Payment:
    order = _get_order_or_404(db, actor, order_id)
    payment = Payment(
        tenant_id=actor.tenant_id,
        branch_id=order.branch_id,
        order_id=order.id,
        collector_user_id=actor.id,
        amount=payload.amount,
        payment_date=payload.payment_date,
        method=payload.method,
        sub_name=payload.sub_name,
        note=payload.note,
    )
    db.add(payment)
    db.flush()
    db.commit()
    loaded_order = _get_order_or_404(db, actor, order_id)
    queued_logs: list[object | None] = []
    if loaded_order.customer is not None:
        persisted_payment = next((current_payment for current_payment in loaded_order.payments if current_payment.id == payment.id), payment)
        queued_logs.append(queue_payment_confirmation_sms(db, loaded_order, persisted_payment, loaded_order.customer))
        queued_logs.append(queue_thank_you_sms(db, loaded_order, loaded_order.customer))
    db.commit()
    _schedule_immediate_sms_dispatch(background_tasks, queued_logs)
    db.refresh(payment)
    return payment


@router.delete("/{order_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_order(
    order_id: uuid.UUID,
    actor: AuthenticatedActor = Depends(get_current_actor),
    db: Session = Depends(get_db),
) -> None:
    order = _get_order_or_404(db, actor, order_id)
    if db.scalar(select(OrderDelivery.id).where(OrderDelivery.order_id == order.id).limit(1)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An order with member delivery history cannot be deleted. The delivery and balance record must remain auditable.")
    if order.status != OrderStatus.CANCELLED:
        _adjust_inventory_for_order_items(db, actor, list(order.items), is_restore=True)
    db.delete(order)
    db.commit()


@router.get("/{order_id}/invoice.pdf")
def download_invoice(order_id: uuid.UUID, actor: AuthenticatedActor = Depends(get_current_actor), db: Session = Depends(get_db)) -> Response:
    order = _get_order_or_404(db, actor, order_id)
    deliveries = db.scalars(
        select(OrderDelivery)
        .options(*_delivery_load_options())
        .where(OrderDelivery.order_id == order.id, OrderDelivery.tenant_id == actor.tenant_id)
        .order_by(OrderDelivery.delivered_at.desc())
    ).all()
    pdf_bytes = render_invoice_pdf(order, order.customer, list(deliveries))
    headers = {"Content-Disposition": f'inline; filename="{order.order_number}.pdf"'}
    return Response(content=pdf_bytes, media_type="application/pdf", headers=headers)



