from __future__ import annotations

import asyncio
from datetime import date
from decimal import Decimal
import json
import uuid
from urllib.parse import urlencode

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.database import get_db
from backend.app.main import app
from backend.app.models import Base, Branch, Tenant, User, UserRole
from backend.app.security import hash_password


class ASGIClient:
    """Minimal zero-dependency ASGI test client for FastAPI integration testing."""

    def __init__(self, asgi_app) -> None:
        self.app = asgi_app

    def request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict | list | None = None,
        headers: dict[str, str] | None = None,
        query: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        async def _call():
            raw_headers: list[tuple[bytes, bytes]] = [
                (b"host", b"testserver"),
            ]
            body = b""
            if json_body is not None:
                body = json.dumps(json_body).encode("utf-8")
                raw_headers.append((b"content-type", b"application/json"))
                raw_headers.append((b"content-length", str(len(body)).encode("ascii")))

            if headers:
                for key, value in headers.items():
                    raw_headers.append((key.lower().encode("latin-1"), value.encode("latin-1")))

            query_string = urlencode(query or {}).encode("latin-1")
            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": method.upper(),
                "scheme": "http",
                "path": path,
                "raw_path": path.encode("ascii"),
                "query_string": query_string,
                "headers": raw_headers,
                "client": ("127.0.0.1", 50000),
                "server": ("testserver", 80),
            }

            sent = False
            status_code = 500
            response_headers: dict[str, str] = {}
            chunks: list[bytes] = []

            async def receive():
                nonlocal sent
                if not sent:
                    sent = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return {"type": "http.disconnect"}

            async def send(message):
                nonlocal status_code, response_headers
                if message["type"] == "http.response.start":
                    status_code = int(message["status"])
                    response_headers = {
                        k.decode("latin-1").lower(): v.decode("latin-1")
                        for k, v in message.get("headers", [])
                    }
                elif message["type"] == "http.response.body":
                    chunks.append(message.get("body", b""))

            await self.app(scope, receive, send)
            return status_code, response_headers, b"".join(chunks)

        return asyncio.run(_call())

    def get(self, path: str, **kwargs):
        return self.request("GET", path, **kwargs)

    def post(self, path: str, **kwargs):
        return self.request("POST", path, **kwargs)

    def put(self, path: str, **kwargs):
        return self.request("PUT", path, **kwargs)

    def patch(self, path: str, **kwargs):
        return self.request("PATCH", path, **kwargs)

    def delete(self, path: str, **kwargs):
        return self.request("DELETE", path, **kwargs)


@pytest.fixture()
def integration_env(monkeypatch):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )

    @event.listens_for(engine, "connect")
    def _enable_sqlite_fks(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False, class_=Session)

    # Disable PostgreSQL-only RLS config calls during SQLite integration tests
    monkeypatch.setattr("backend.app.dependencies.set_rls_context", lambda *_args, **_kwargs: None)
    # Disable real external SMS HTTP calls during background tasks
    monkeypatch.setattr("backend.app.api.routers.orders._schedule_immediate_sms_dispatch", lambda *_args, **_kwargs: None)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    with TestingSessionLocal.begin() as db:
        tenant = Tenant(code="vip", name="VIP Tailors", is_active=True)
        db.add(tenant)
        db.flush()

        hub_branch = Branch(
            tenant_id=tenant.id,
            code="KLM",
            name="KALMUNAI",
            address="Main St, Kalmunai",
            phone="0674341177",
            is_active=True,
            is_production_hub=True,
            access_areas=["dashboard", "customers", "orders", "add_order", "inventory", "material_sales", "suppliers", "employees", "expenses", "reports"],
            order_actions=["cut_sheet", "track_completion", "invoice", "edit", "delete"],
        )
        branch_akk = Branch(
            tenant_id=tenant.id,
            code="AKK",
            name="AKKARAIPATTU",
            address="Main St, Akkaraipattu",
            phone="0672277000",
            is_active=True,
            is_production_hub=False,
            access_areas=["dashboard", "customers", "orders", "add_order"],
            order_actions=["invoice"],
        )
        db.add_all([hub_branch, branch_akk])
        db.flush()

        master_user = User(
            tenant_id=tenant.id,
            branch_id=None,
            username="admin",
            password_hash=hash_password("secret123"),
            role=UserRole.MASTER_ADMIN,
            is_active=True,
        )
        akk_user = User(
            tenant_id=tenant.id,
            branch_id=branch_akk.id,
            username="akk_admin",
            password_hash=hash_password("secret123"),
            role=UserRole.BRANCH_ADMIN,
            is_active=True,
        )
        db.add_all([master_user, akk_user])
        db.flush()

        seed = {
            "tenant_id": str(tenant.id),
            "hub_branch_id": str(hub_branch.id),
            "akk_branch_id": str(branch_akk.id),
        }

    try:
        yield ASGIClient(app), seed
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def _login(client: ASGIClient, username: str, password: str = "secret123") -> tuple[dict[str, str], dict]:
    status_code, _, body = client.post(
        "/api/v1/auth/login",
        json_body={"tenant_code": "vip", "username": username, "password": password},
    )
    assert status_code == 200, body.decode()
    data = json.loads(body)
    headers = {"Authorization": f"Bearer {data['access_token']}"}
    return headers, data


def test_e2e_auth_rbac_and_branch_isolation(integration_env):
    client, seed = integration_env

    # Health check
    status_code, _, body = client.get("/health")
    assert status_code == 200
    assert json.loads(body)["status"] == "ok"

    # Bad login fails
    bad_status, _, _ = client.post("/api/v1/auth/login", json_body={"tenant_code": "vip", "username": "admin", "password": "wrong"})
    assert bad_status == 401

    master_headers, master_login = _login(client, "admin")
    akk_headers, _ = _login(client, "akk_admin")

    # Refresh token flow
    refresh_status, _, refresh_body = client.post(
        "/api/v1/auth/refresh",
        json_body={"refresh_token": master_login["refresh_token"]},
    )
    assert refresh_status == 200
    assert "access_token" in json.loads(refresh_body)

    # Branch admin cannot access master-only routes
    for path in ("/api/v1/users", "/api/v1/sms/settings", "/api/v1/reports/global-sales"):
        s, _, _ = client.get(path, headers=akk_headers)
        assert s == 403, f"Expected 403 on {path}, got {s}"

    # Master creates customer in Hub branch; AKK branch admin cannot see or fetch it
    s, _, body = client.post(
        "/api/v1/customers",
        headers=master_headers,
        json_body={"branch_id": seed["hub_branch_id"], "name": "Hub Customer", "phone": "0771112222"},
    )
    assert s == 201, body.decode()
    hub_cust = json.loads(body)

    s, _, body = client.get("/api/v1/customers", headers=akk_headers)
    assert s == 200
    assert json.loads(body) == []

    s, _, _ = client.get(f"/api/v1/customers/{hub_cust['id']}", headers=akk_headers)
    assert s == 404

    # Cross-branch request denied for branch admin
    s, _, _ = client.get("/api/v1/customers", headers=akk_headers, query={"branch_id": seed["hub_branch_id"]})
    assert s == 403


def test_e2e_order_inventory_collection_invoice_and_reports(integration_env):
    client, seed = integration_env
    master_headers, _ = _login(client, "admin")
    akk_headers, _ = _login(client, "akk_admin")

    # 1. Create inventory item in AKK branch
    s, _, body = client.post(
        "/api/v1/inventory",
        headers=master_headers,
        json_body={
            "branch_id": seed["akk_branch_id"],
            "name": "White Cotton",
            "category": "Shirt",
            "quantity": 20,
            "unit_price": 1200,
            "mrp": 1500,
            "wholesale_price": 900,
        },
    )
    assert s == 201, body.decode()
    inv_item = json.loads(body)
    assert inv_item["item_code"] == "FAB0001"

    # 2. Create customer in AKK branch
    s, _, body = client.post(
        "/api/v1/customers",
        headers=akk_headers,
        json_body={"branch_id": seed["akk_branch_id"], "name": "Samly", "phone": "0771234567"},
    )
    assert s == 201, body.decode()
    customer = json.loads(body)

    # 3. Attempting order exceeding stock fails cleanly without creating order
    s, _, body = client.post(
        "/api/v1/orders",
        headers=akk_headers,
        json_body={
            "branch_id": seed["akk_branch_id"],
            "customer_id": customer["id"],
            "order_number": "AKK-ORD-9999",
            "order_date": "2026-12-05",
            "status": "Pending",
            "items": [
                {
                    "dress_type": "Shirt",
                    "inventory_item_id": inv_item["id"],
                    "cloth_size": 5,
                    "stitch_fee": 1000,
                    "quantity": 10,
                    "price_per_unit": 1200,
                    "measurements": [],
                }
            ],
        },
    )
    assert s == 400
    assert "Insufficient stock" in json.loads(body)["detail"]

    # 4. Create valid emergency order (deducts 2.5 * 2 = 5.0 stock -> 15.0 left)
    s, _, body = client.post(
        "/api/v1/orders",
        headers=akk_headers,
        json_body={
            "branch_id": seed["akk_branch_id"],
            "customer_id": customer["id"],
            "order_number": "AKK-ORD-0001",
            "order_date": "2026-12-05",
            "due_date": "2026-12-10",
            "status": "Pending",
            "discount": 500,
            "advance": 2000,
            "emergency": True,
            "items": [
                {
                    "dress_type": "Shirt (Full Sleeve)",
                    "sub_name": "Ahmed",
                    "inventory_item_id": inv_item["id"],
                    "cloth_code": inv_item["item_code"],
                    "cloth_name": inv_item["name"],
                    "cloth_size": 2.5,
                    "stitch_fee": 1000,
                    "quantity": 2,
                    "price_per_unit": 1200,
                    "completed_quantity": 2,
                    "completion_status": "completed",
                    "measurements": [{"id": "m1", "name": "Neck", "value": "15.5", "sort_order": 0}],
                }
            ],
            "payments": [
                {"amount": 2000, "payment_date": "2026-12-05", "method": "Cash", "sub_name": "Samly", "note": "Advance"}
            ],
        },
    )
    assert s == 201, body.decode()
    order = json.loads(body)
    assert order["emergency"] is True
    assert order["items"][0]["sub_name"] == "Ahmed"
    assert order["items"][0]["measurements"][0]["value"] == "15.5"

    # Verify inventory stock deducted from 20 -> 15
    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["akk_branch_id"]})
    assert s == 200
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("15")

    # 5. Collection tracking + over-collection guard
    order_item_id = order["items"][0]["id"]
    s, _, body = client.post(
        f"/api/v1/orders/{order['id']}/collections",
        headers=akk_headers,
        json_body={
            "received_by": "Samly",
            "items": [{"order_item_id": order_item_id, "quantity": 1}],
            "payments": [{"amount": 1000, "payment_date": "2026-12-05", "method": "Cash", "payer_name": "Samly"}],
        },
    )
    assert s == 201, body.decode()

    # Requesting 2 more when only 1 uncollected remains -> 409 Conflict
    s, _, _ = client.post(
        f"/api/v1/orders/{order['id']}/collections",
        headers=akk_headers,
        json_body={"received_by": "Samly", "items": [{"order_item_id": order_item_id, "quantity": 2}]},
    )
    assert s == 409

    # 6. Invoice PDF endpoint returns valid PDF bytes
    s, headers, pdf_bytes = client.get(f"/api/v1/orders/{order['id']}/invoice.pdf", headers=akk_headers)
    assert s == 200
    assert headers["content-type"] == "application/pdf"
    assert pdf_bytes.startswith(b"%PDF-")

    # 7. Reports global sales endpoint
    s, _, body = client.get("/api/v1/reports/global-sales", headers=master_headers)
    assert s == 200
    report = json.loads(body)
    assert report["totals"]["order_count"] == 1
    assert Decimal(str(report["totals"]["paid_amount"])) == Decimal("3000")

    # 8. Customer delete blocked while order exists -> 409; order with collection history cannot be deleted -> 409
    s, _, _ = client.delete(f"/api/v1/customers/{customer['id']}", headers=akk_headers)
    assert s == 409

    s, _, body = client.delete(f"/api/v1/orders/{order['id']}", headers=master_headers)
    assert s == 409
    assert "collection history" in json.loads(body)["detail"]

    # 9. Create a second uncollected order (deducts 2.5 * 1 = 2.5 -> 12.5 left), then delete it to verify stock restoration -> 15.0
    s, _, body = client.post(
        "/api/v1/orders",
        headers=akk_headers,
        json_body={
            "branch_id": seed["akk_branch_id"],
            "customer_id": customer["id"],
            "order_number": "AKK-ORD-0002",
            "order_date": "2026-12-05",
            "status": "Pending",
            "items": [
                {
                    "dress_type": "Shirt",
                    "inventory_item_id": inv_item["id"],
                    "cloth_size": 2.5,
                    "stitch_fee": 1000,
                    "quantity": 1,
                    "price_per_unit": 1200,
                    "measurements": [],
                }
            ],
        },
    )
    assert s == 201, body.decode()
    order2 = json.loads(body)

    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["akk_branch_id"]})
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("12.5")

    s, _, _ = client.delete(f"/api/v1/orders/{order2['id']}", headers=master_headers)
    assert s == 204

    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["akk_branch_id"]})
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("15")


def test_e2e_material_sales_expenses_production_notifications_and_sms(integration_env):
    client, seed = integration_env
    master_headers, _ = _login(client, "admin")
    akk_headers, _ = _login(client, "akk_admin")

    # Material inventory + sale + delete stock restoration
    s, _, body = client.post(
        "/api/v1/inventory",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "name": "Linen Fabric",
            "category": "Shirt",
            "quantity": 30,
            "unit_price": 800,
            "mrp": 1100,
            "wholesale_price": 650,
        },
    )
    assert s == 201, body.decode()
    fabric = json.loads(body)

    s, _, body = client.post(
        "/api/v1/material-sales",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "sale_date": "2026-12-05",
            "total_amount": 5500,
            "discount": 0,
            "paid_amount": 5500,
            "payment_method": "Cash",
            "customer_name": "Walk-in",
            "status": "Paid",
            "items": [
                {
                    "inventory_item_id": fabric["id"],
                    "category": "Shirt",
                    "quantity": 5,
                    "unit_price": 1100,
                    "cost_price": 650,
                    "amount": 5500,
                }
            ],
        },
    )
    assert s == 201, body.decode()
    sale = json.loads(body)

    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["hub_branch_id"]})
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("25")

    # Editing material sale reconciles stock cleanly (5 -> 8 leaves 22; insufficient edit -> 400 rollback)
    s, _, body = client.put(
        f"/api/v1/material-sales/{sale['id']}",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "sale_date": "2026-12-05",
            "total_amount": 8000,
            "discount": 0,
            "paid_amount": 8000,
            "payment_method": "Cash",
            "customer_name": "Walk-in",
            "status": "Paid",
            "items": [
                {
                    "inventory_item_id": fabric["id"],
                    "category": "Material",
                    "quantity": 8,
                    "unit_price": 1000,
                    "cost_price": 700,
                    "amount": 8000,
                }
            ],
        },
    )
    assert s == 200, body.decode()

    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["hub_branch_id"]})
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("22")

    s, _, _ = client.put(
        f"/api/v1/material-sales/{sale['id']}",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "sale_date": "2026-12-05",
            "total_amount": 40000,
            "discount": 0,
            "paid_amount": 40000,
            "payment_method": "Cash",
            "customer_name": "Walk-in",
            "status": "Paid",
            "items": [
                {
                    "inventory_item_id": fabric["id"],
                    "category": "Material",
                    "quantity": 40,
                    "unit_price": 1000,
                    "cost_price": 700,
                    "amount": 40000,
                }
            ],
        },
    )
    assert s == 400

    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["hub_branch_id"]})
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("22")

    s, _, _ = client.delete(f"/api/v1/material-sales/{sale['id']}", headers=master_headers)
    assert s == 204

    s, _, body = client.get("/api/v1/inventory", headers=master_headers, query={"branch_id": seed["hub_branch_id"]})
    assert Decimal(str(json.loads(body)[0]["quantity"])) == Decimal("30")

    # Verify FAB code generation continues cleanly past FAB9999 -> FAB10000
    s, _, body = client.post(
        "/api/v1/inventory",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "item_code": "FAB9999",
            "name": "Boundary Fabric",
            "category": "Material",
            "quantity": 5,
            "unit_price": 500,
        },
    )
    assert s == 201, body.decode()
    s, _, body = client.post(
        "/api/v1/inventory",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "name": "Next Fabric",
            "category": "Material",
            "quantity": 5,
            "unit_price": 500,
        },
    )
    assert s == 201, body.decode()
    assert json.loads(body)["item_code"] == "FAB10000"

    # Expenses CRUD
    s, _, body = client.post(
        "/api/v1/expenses",
        headers=master_headers,
        json_body={"branch_id": seed["hub_branch_id"], "description": "Electricity Bill", "amount": 4500, "expense_date": "2026-12-05"},
    )
    assert s == 201
    expense = json.loads(body)
    s, _, _ = client.delete(f"/api/v1/expenses/{expense['id']}", headers=master_headers)
    assert s == 204

    # Production notifications (AKK pending order should notify hub/master; AKK itself is denied 403)
    s, _, body = client.post(
        "/api/v1/customers",
        headers=akk_headers,
        json_body={"branch_id": seed["akk_branch_id"], "name": "Nimal", "phone": "0774445555"},
    )
    assert s == 201
    cust = json.loads(body)

    s, _, _ = client.post(
        "/api/v1/orders",
        headers=akk_headers,
        json_body={
            "branch_id": seed["akk_branch_id"],
            "customer_id": cust["id"],
            "order_number": "AKK-ORD-0005",
            "order_date": "2026-12-05",
            "status": "Pending",
            "items": [{"dress_type": "Trouser", "cloth_size": 0, "stitch_fee": 1500, "quantity": 1, "price_per_unit": 0, "measurements": []}],
        },
    )
    assert s == 201

    s, _, _ = client.get("/api/v1/orders/production-notifications", headers=akk_headers)
    assert s == 403

    s, _, body = client.get("/api/v1/orders/production-notifications", headers=master_headers)
    assert s == 200
    notifications = json.loads(body)
    assert any(n["branch_code"] if "branch_code" in n else n["branch_name"] == "AKKARAIPATTU" for n in notifications)

    # SMS settings, templates, analytics, campaign preview
    s, _, body = client.get("/api/v1/sms/settings", headers=master_headers)
    assert s == 200
    assert json.loads(body)["sender_id"] == "VIP TAILORS"

    s, _, body = client.get("/api/v1/sms/templates", headers=master_headers)
    assert s == 200
    assert len(json.loads(body)) >= 10

    s, _, body = client.get("/api/v1/sms/analytics", headers=master_headers)
    assert s == 200
    analytics = json.loads(body)
    assert analytics["queued_count"] >= 0
    assert Decimal(str(analytics["estimated_cost_this_month"])) >= Decimal("0.00")

    s, _, body = client.post(
        "/api/v1/sms/campaigns/preview",
        headers=master_headers,
        json_body={"template_code": "marketing_promo", "filter": {"include_inactive": True}},
    )
    assert s == 200
    assert json.loads(body)["recipient_count"] >= 1


def test_e2e_supplier_purchases_payments_and_cheques(integration_env):
    client, seed = integration_env
    master_headers, _ = _login(client, "admin")

    # Create supplier
    s, _, body = client.post(
        "/api/v1/suppliers",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "name": "Malwana Textiles",
            "phone": "0779998888",
            "joined_date": "2026-12-05",
            "purchases": [],
            "payments": [],
        },
    )
    assert s == 201, body.decode()
    supplier = json.loads(body)

    # Add two purchases via granular endpoint (oldest first, verify newest-first ordering on fetch)
    s, _, body = client.post(
        f"/api/v1/suppliers/{supplier['id']}/purchases",
        headers=master_headers,
        json_body={
            "id": "PUR-OLD",
            "description": "Older Purchase",
            "quantity": 10,
            "unit_price": 500,
            "amount": 5000,
            "purchase_date": "2026-12-01",
            "recorded_at": "01/12/2026, 10:00:00",
        },
    )
    assert s == 201, body.decode()

    s, _, body = client.post(
        f"/api/v1/suppliers/{supplier['id']}/purchases",
        headers=master_headers,
        json_body={
            "id": "PUR-NEW",
            "description": "Newer Purchase",
            "quantity": 20,
            "unit_price": 500,
            "amount": 10000,
            "purchase_date": "2026-12-05",
            "recorded_at": "2026-12-05T01:00:00Z",
        },
    )
    assert s == 201, body.decode()

    # Add payment via granular endpoint
    s, _, body = client.post(
        f"/api/v1/suppliers/{supplier['id']}/payments",
        headers=master_headers,
        json_body={
            "id": "SPAY-1",
            "amount": 4000,
            "payment_date": "2026-12-05",
            "method": "Money",
            "recorded_at": "2026-12-05T01:05:00Z",
            "note": "Cash advance",
        },
    )
    assert s == 201, body.decode()

    # Add cheque & clear it
    s, _, body = client.post(
        "/api/v1/suppliers/cheques",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "supplier_id": supplier["id"],
            "payee_name": "Malwana Textiles",
            "cheque_number": "000101",
            "amount": 3000,
            "cheque_date": "2026-12-05",
            "status": "pending",
        },
    )
    assert s == 201, body.decode()
    cheque = json.loads(body)

    s, _, body = client.patch(
        f"/api/v1/suppliers/cheques/{cheque['id']}/status",
        headers=master_headers,
        json_body={"status": "paid"},
    )
    assert s == 200
    assert json.loads(body)["status"] == "paid"

    # Fetch suppliers list and confirm immediate consistency + newest-first ordering
    s, _, body = client.get("/api/v1/suppliers", headers=master_headers)
    assert s == 200
    suppliers_list = json.loads(body)
    assert len(suppliers_list) == 1
    fetched = suppliers_list[0]
    assert [p["description"] for p in fetched["purchases"]] == ["Newer Purchase", "Older Purchase"]
    assert len(fetched["payments"]) == 1
    assert Decimal(str(fetched["payments"][0]["amount"])) == Decimal("4000")

    # Edit & delete purchase/payment via granular endpoints
    s, _, body = client.put(
        f"/api/v1/suppliers/{supplier['id']}/purchases/PUR-NEW",
        headers=master_headers,
        json_body={
            "id": "PUR-NEW",
            "description": "Newer Purchase Edited",
            "quantity": 25,
            "unit_price": 500,
            "amount": 12500,
            "purchase_date": "2026-12-05",
        },
    )
    assert s == 200
    assert json.loads(body)["description"] == "Newer Purchase Edited"

    s, _, _ = client.delete(f"/api/v1/suppliers/{supplier['id']}/purchases/PUR-OLD", headers=master_headers)
    assert s == 204
    s, _, _ = client.delete(f"/api/v1/suppliers/{supplier['id']}/payments/SPAY-1", headers=master_headers)
    assert s == 204


def test_e2e_employee_attendance_and_payroll(integration_env):
    client, seed = integration_env
    master_headers, _ = _login(client, "admin")

    s, _, body = client.post(
        "/api/v1/employees",
        headers=master_headers,
        json_body={
            "branch_id": seed["hub_branch_id"],
            "name": "Aashik",
            "phone": "0770001111",
            "type": "CutBase",
            "piece_rates": {"Shirt": 350},
            "joined_date": "2026-12-01",
            "work_logs": [],
            "salary_payments": [],
        },
    )
    assert s == 201, body.decode()
    emp = json.loads(body)

    s, _, body = client.post(f"/api/v1/employees/{emp['id']}/attendance/check-in", headers=master_headers, json_body={})
    assert s == 200
    assert json.loads(body)["worked_days"] == 1

    s, _, body = client.get("/api/v1/employees/attendance/today-checked-in", headers=master_headers)
    assert s == 200
    assert len(json.loads(body)) == 1

    s, _, body = client.post(f"/api/v1/employees/{emp['id']}/attendance/check-out", headers=master_headers, json_body={})
    assert s == 200
    assert json.loads(body)["check_out_at"] is not None

    s, _, body = client.post(
        f"/api/v1/employees/{emp['id']}/work-logs",
        headers=master_headers,
        json_body={
            "id": "WL-1",
            "dress_type": "Shirt",
            "quantity": 3,
            "unit_price": 350,
            "total_amount": 1050,
            "work_date": "2026-12-05",
        },
    )
    assert s == 201
    s, _, body = client.post(
        f"/api/v1/employees/{emp['id']}/salary-payments",
        headers=master_headers,
        json_body={"id": "SAL-1", "amount": 500, "payment_date": "2026-12-05", "note": "Advance"},
    )
    assert s == 201

    s, _, _ = client.delete(f"/api/v1/employees/{emp['id']}/clear-details", headers=master_headers)
    assert s == 204
    s, _, body = client.get("/api/v1/employees", headers=master_headers)
    assert s == 200
    emp_after = json.loads(body)[0]
    assert emp_after["work_logs"] == []
    assert emp_after["salary_payments"] == []
