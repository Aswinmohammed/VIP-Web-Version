from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.dialects import postgresql

from backend.app.api.routers import customers, orders
from backend.app.schemas import OrderCreate
from backend.app.services.performance import install_query_timing, request_metrics, time_serialization


class CaptureSession:
    def scalars(self, statement):
        self.statement = statement
        return []


def sql(statement):
    return str(statement.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))


def test_orders_filters_and_pagination_are_applied_in_sql(monkeypatch):
    monkeypatch.setattr(orders, "_apply_order_scope", lambda stmt, *_: stmt)
    db = CaptureSession()
    assert orders.list_orders(
        branch_id=None, status_filter="In Progress", customer_id=None, order_number="ORD-0001",
        search="Jane", from_date=date(2026, 1, 1), to_date=None, emergency_only=True,
        due_on=date(2026, 2, 1), sort="oldest", limit=51, offset=50,
        include_measurements=False, actor=object(), db=db,
    ) == []
    query = sql(db.statement)
    for fragment in ("JOIN customers", "orders.order_number =", "orders.emergency IS true",
                     "orders.due_date =", "ORDER BY orders.order_date ASC", "LIMIT 51", "OFFSET 50"):
        assert fragment in query


def test_customer_search_and_recent_order_are_paginated(monkeypatch):
    monkeypatch.setattr(customers, "has_production_access", lambda *_: True)
    db = CaptureSession()
    assert customers.list_customers(branch_id=None, limit=51, offset=50, search="Jane",
                                    recent=True, actor=SimpleNamespace(tenant_id=uuid4()), db=db) == []
    query = sql(db.statement)
    for fragment in ("customers.tenant_id =", "ILIKE", "customers.created_at DESC", "LIMIT 51", "OFFSET 50"):
        assert fragment in query


def test_number_allocation_ignores_other_formats_and_handles_gaps():
    class NumberSession:
        def get_bind(self):
            return SimpleNamespace(dialect=SimpleNamespace(name="sqlite"))

        def scalars(self, statement):
            return ["KAL-ORD-0001", "KAL-ORD-0009", "KAL-ORD-0002-old", "OTHER-ORD-9999"]

    assert orders._allocate_order_number(NumberSession(), uuid4(), "KAL-ORD-") == "KAL-ORD-0010"


def test_postgres_number_allocation_uses_transaction_lock_and_aggregate():
    class PostgresSession:
        def get_bind(self):
            return SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

        def execute(self, statement, params):
            self.lock = (str(statement), params)

        def scalar(self, statement):
            self.query = sql(statement)
            return 12

    db = PostgresSession()
    assert orders._allocate_order_number(db, uuid4(), "KAL-ORD-") == "KAL-ORD-0013"
    assert "pg_advisory_xact_lock" in db.lock[0]
    assert "max(" in db.query.lower() and "substring(" in db.query.lower()


def test_creation_key_and_prefix_validation():
    base = dict(customer_id=uuid4(), order_date=date(2026, 1, 1), items=[])
    valid = OrderCreate(**base, order_number_prefix="KAL-ORD-", creation_key=str(uuid4()))
    assert valid.order_number_prefix == "KAL-ORD-"
    with pytest.raises(ValidationError):
        OrderCreate(**base, order_number_prefix="../")
    with pytest.raises(ValidationError):
        OrderCreate(**base, creation_key="short")


def test_timing_counts_queries_and_serialization():
    engine = create_engine("sqlite://")
    install_query_timing(engine)
    metrics = {"queries": 0, "db_ms": 0.0, "serialize_ms": 0.0}
    token = request_metrics.set(metrics)
    try:
        with engine.connect() as connection:
            assert connection.execute(text("SELECT 1")).scalar_one() == 1
        with time_serialization():
            pass
        assert metrics["queries"] == 1
        assert metrics["db_ms"] >= 0
        assert metrics["serialize_ms"] >= 0
    finally:
        request_metrics.reset(token)
        engine.dispose()
