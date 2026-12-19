from backend.app.api.routers.employees import _normalize_manager_settlements
from backend.app.schemas import EmployeeCreate, ManagerSettlementInput
from backend.app.services.sms import WHATSAPP_GROUP_LINK, WHATSAPP_GROUP_LINE, add_whatsapp_group_link, estimate_sms_segments


def test_whatsapp_invitation_is_formatted_and_added_once():
    message = add_whatsapp_group_link("Dear Customer,\nYour order is ready.")
    assert message == f"Dear Customer,\nYour order is ready.\n{WHATSAPP_GROUP_LINE}"
    assert message.count(WHATSAPP_GROUP_LINK) == 1
    assert add_whatsapp_group_link(message) == message
    assert estimate_sms_segments(add_whatsapp_group_link("A" * 150)) > 1


def test_manager_order_rate_and_settlement_survive_validation_and_storage():
    employee = EmployeeCreate(name="Manager", type="BranchEmployee", manager_order_rate="12.50")
    assert str(employee.manager_order_rate) == "12.50"
    settlement = ManagerSettlementInput(
        period_start="2026-12-01", period_end="2026-12-07", settled_at="2026-12-07T12:00:00Z",
        order_count=4, per_order_rate="12.50", order_incentive_total="50.00", gross_total="50.00",
    )
    stored = _normalize_manager_settlements([settlement])[0]
    assert stored["order_count"] == 4
    assert stored["per_order_rate"] == 12.5
    assert stored["order_incentive_total"] == 50
