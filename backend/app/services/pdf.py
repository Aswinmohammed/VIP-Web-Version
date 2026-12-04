from __future__ import annotations

from datetime import timedelta, timezone
from decimal import Decimal
from io import BytesIO

from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen import canvas

from backend.app.core.config import get_settings
from backend.app.models import Customer, Order, OrderDelivery
from backend.app.services.sms import calculate_order_balance, calculate_order_total, calculate_paid_total


settings = get_settings()


def render_invoice_pdf(order: Order, customer: Customer, deliveries: list[OrderDelivery] | None = None) -> bytes:
    buffer = BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4
    margin = 40
    y = height - margin

    def draw_wrapped_text(text: str, x: float, y_position: float, max_width: float, font: str = "Helvetica", font_size: int = 9) -> float:
        line_height = font_size + 3
        for line in simpleSplit(text, font, font_size, max_width):
            if y_position < margin + line_height:
                pdf.showPage()
                y_position = height - margin
            pdf.setFont(font, font_size)
            pdf.drawString(x, y_position, line)
            y_position -= line_height
        return y_position

    branch_name = order.branch_rel.name if getattr(order, "branch_rel", None) else None
    branch_address = order.branch_rel.address if getattr(order, "branch_rel", None) else None
    branch_phone = order.branch_rel.phone if getattr(order, "branch_rel", None) else None

    pdf.setFont("Helvetica-Bold", 18)
    pdf.drawString(margin, y, settings.invoice_company_name)
    y -= 26

    pdf.setFont("Helvetica", 10)
    if branch_address:
        pdf.drawString(margin, y, branch_address)
        y -= 14
    if branch_phone:
        pdf.drawString(margin, y, f"Phone: {branch_phone}")
        y -= 14
    if branch_name and not branch_address and not branch_phone:
        pdf.drawString(margin, y, branch_name)
        y -= 14
    pdf.drawString(margin, y, f"Invoice: {order.order_number}")
    y -= 14
    pdf.drawString(margin, y, f"Customer: {customer.name}")
    y -= 14
    pdf.drawString(margin, y, f"Phone: {customer.phone or '-'}")
    y -= 14
    pdf.drawString(margin, y, f"Order Date: {order.order_date.isoformat()}")
    y -= 14
    pdf.drawString(margin, y, f"Due Date: {order.due_date.isoformat() if order.due_date else '-'}")
    y -= 14
    pdf.drawString(margin, y, f"Status: {order.status.value}")
    y -= 24

    pdf.setFont("Helvetica-Bold", 11)
    pdf.drawString(margin, y, "Item")
    pdf.drawString(margin + 190, y, "Qty")
    pdf.drawString(margin + 240, y, "Unit")
    pdf.drawString(margin + 310, y, "Amount")
    y -= 10
    pdf.line(margin, y, width - margin, y)
    y -= 16

    pdf.setFont("Helvetica", 10)
    gross = Decimal("0.00")
    for idx, item in enumerate(order.items):
        cloth_size = Decimal(getattr(item, 'cloth_size', 0) or 0)
        price_per_unit = Decimal(getattr(item, 'price_per_unit', 0) or 0)
        quantity = Decimal(getattr(item, 'quantity', 1) or 1)
        stitch_fee = Decimal(getattr(item, 'stitch_fee', 0) or 0)

        material_cost = cloth_size * price_per_unit * quantity
        stitch_cost = stitch_fee * quantity
        line_total = material_cost + stitch_cost
        unit_price = line_total / quantity if quantity > 0 else Decimal("0.00")

        gross += line_total
        y = draw_wrapped_text(item.dress_type, margin, y, width - (margin * 2) - 170, "Helvetica", 10)
        if item.sub_name and item.sub_name.strip():
            y = draw_wrapped_text(f"Sub-name: {item.sub_name.strip()}", margin + 8, y, width - (margin * 2) - 178, "Helvetica", 9)
        y += 3
        pdf.drawRightString(margin + 225, y, str(item.quantity))
        pdf.drawRightString(margin + 300, y, f"{unit_price:.2f}")
        pdf.drawRightString(width - margin, y, f"{line_total:.2f}")
        y -= 16
        if y < 120:
            pdf.showPage()
            y = height - margin

    paid = calculate_paid_total(order)
    net = calculate_order_total(order)
    balance = calculate_order_balance(order)

    y -= 10
    pdf.line(margin, y, width - margin, y)
    y -= 18
    pdf.drawRightString(width - margin - 100, y, "Gross")
    pdf.drawRightString(width - margin, y, f"{gross:.2f}")
    y -= 16
    pdf.drawRightString(width - margin - 100, y, "Discount")
    pdf.drawRightString(width - margin, y, f"{Decimal(order.discount):.2f}")
    y -= 16
    pdf.drawRightString(width - margin - 100, y, "Net")
    pdf.drawRightString(width - margin, y, f"{net:.2f}")
    y -= 16
    pdf.drawRightString(width - margin - 100, y, "Paid")
    pdf.drawRightString(width - margin, y, f"{paid:.2f}")
    y -= 16

    if order.payments:
        pdf.setFont("Helvetica-Bold", 10)
        pdf.drawString(margin, y, "Payment Details")
        y -= 14
        pdf.setFont("Helvetica", 9)
        for payment in order.payments:
            payment_method = getattr(payment, "method", None)
            method = getattr(payment_method, "value", payment_method)
            sub_name = (getattr(payment, "sub_name", None) or "").strip()
            payment_date = payment.payment_date.isoformat() if payment.payment_date else "-"
            details = f"{payment_date}"
            if method:
                details += f" | {method}"
            if sub_name:
                details += f" | Paid by: {sub_name}"
            y = draw_wrapped_text(details, margin, y, width - (margin * 2) - 90, "Helvetica", 9)
            pdf.drawRightString(width - margin, y + 12, f"{Decimal(payment.amount):.2f}")
            y -= 2

    if deliveries:
        y -= 14
        pdf.setFont("Helvetica-Bold", 10)
        pdf.drawString(margin, y, "Member Delivery Details")
        y -= 14
        for delivery in deliveries:
            delivery_time = delivery.delivered_at
            if delivery_time.tzinfo:
                delivery_time = delivery_time.astimezone(timezone(timedelta(hours=5, minutes=30)))
            y = draw_wrapped_text(
                f"Delivered: {delivery.sub_name} | Received by: {delivery.received_by} | {delivery_time.strftime('%Y-%m-%d %H:%M')}",
                margin,
                y,
                width - margin * 2,
                "Helvetica-Bold",
                9,
            )
            for item in delivery.items:
                y = draw_wrapped_text(f"{item.quantity} x {item.dress_type} ({item.sub_name})", margin + 8, y, width - margin * 2 - 85, "Helvetica", 9)
                pdf.drawRightString(width - margin, y + 12, f"{Decimal(item.subtotal_amount):.2f}")
            y = draw_wrapped_text(f"Delivered subtotal: {Decimal(sum((item.subtotal_amount for item in delivery.items), Decimal('0.00'))):.2f}", margin + 8, y, width - margin * 2, "Helvetica-Bold", 9)
            for allocation in delivery.payment_allocations:
                method_value = getattr(allocation.payment.method, "value", allocation.payment.method) if allocation.payment else None
                payer_name = (allocation.payment.sub_name or "").strip() if allocation.payment else ""
                payment_date = allocation.payment.payment_date.isoformat() if allocation.payment else "-"
                payment_note = f"Paid {payment_date}"
                if method_value:
                    payment_note += f" | {method_value}"
                if payer_name:
                    payment_note += f" by {payer_name}"
                y = draw_wrapped_text(payment_note, margin + 8, y, width - margin * 2 - 85, "Helvetica", 9)
                pdf.drawRightString(width - margin, y + 12, f"{Decimal(allocation.amount):.2f}")
            paid_for_delivery = sum((Decimal(allocation.amount) for allocation in delivery.payment_allocations), Decimal("0.00"))
            delivery_total = sum((Decimal(item.subtotal_amount) for item in delivery.items), Decimal("0.00"))
            balance_due = max(Decimal("0.00"), delivery_total - paid_for_delivery)
            if balance_due > 0:
                responsible = delivery.balance_responsible_sub_name or delivery.sub_name
                guarantor_phone = f" ({delivery.guarantor_phone})" if delivery.guarantor_phone else ""
                guarantor = f" | Guarantor: {delivery.guarantor_name}{guarantor_phone}" if delivery.guarantor_name else ""
                y = draw_wrapped_text(f"Balance due: {balance_due:.2f} | Responsible: {responsible}{guarantor}", margin + 8, y, width - margin * 2, "Helvetica-Bold", 9)
            else:
                y = draw_wrapped_text("Paid in full", margin + 8, y, width - margin * 2, "Helvetica-Bold", 9)
            y -= 8

    if y < margin + 36:
        pdf.showPage()
        y = height - margin
    pdf.setFont("Helvetica-Bold", 10)
    pdf.drawRightString(width - margin - 100, y, "Balance")
    pdf.drawRightString(width - margin, y, f"{balance:.2f}")

    pdf.showPage()
    pdf.save()
    buffer.seek(0)
    return buffer.read()
