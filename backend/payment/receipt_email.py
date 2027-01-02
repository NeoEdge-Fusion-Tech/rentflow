"""Email a client the receipt for a payment they made (part or full)."""

import html

from django.core.validators import validate_email
from django.core.exceptions import ValidationError
from django.utils import timezone

from .models import Receipt


def _client_email(payment):
    invoice = payment.invoice_record
    booking = payment.booking
    client = (invoice.client if invoice and invoice.client_id else None) or (
        booking.client if booking and booking.client_id else None
    )
    if client is not None:
        for e in (client.email, getattr(client, "contact_email", None)):
            if e:
                return e
    return ""


def _money(symbol, value):
    return f"{symbol}{value:,.2f}"


def send_receipt(payment, user, email=""):
    """Make the payment's receipt if needed and email it as a PDF. Returns
    the receipt. Raises ValueError with a message for the person sending."""
    from notification.services import EmailService

    from .utils import _currency_label, generate_receipt_pdf, receipt_breakdown

    to = email or _client_email(payment)
    if not to:
        raise ValueError(
            "This client has no email address. Add one to the client, or "
            "type the address to send it to."
        )
    try:
        validate_email(to)
    except ValidationError:
        raise ValueError("That email address isn't valid.")

    receipt = Receipt.objects.filter(payment=payment).first()
    if receipt is None:
        receipt = Receipt.objects.create(
            payment=payment,
            organization=payment.organization,
            amount=payment.amount,
            status="issued",
            created_by=user,
        )

    org = payment.organization
    b = receipt_breakdown(receipt)
    invoice = payment.invoice_record
    symbol = _currency_label(
        (invoice.currency if invoice is not None else None) or org.currency
    )
    what = f"invoice {b['invoice_number']}" if b["invoice_number"] else "your booking"
    status = (
        "This clears the balance. Thank you!"
        if b["balance"] <= 0
        else f"Balance still to pay: {_money(symbol, b['balance'])}."
    )
    name = b["client_name"] if b["client_name"] != "—" else ""
    lines = [
        f"Hello {name}," if name else "Hello,",
        "",
        f"Thank you for your payment of {_money(symbol, b['this_payment'])} "
        f"towards {what}.",
        f"Paid so far: {_money(symbol, b['paid_to_date'])} of "
        f"{_money(symbol, b['total'])}. {status}",
        "",
        f"Your receipt {receipt.receipt_number} is attached.",
        "",
        org.name,
    ]
    body_text = "\n".join(lines)
    body_html = "".join(f"<p>{html.escape(line)}</p>" if line else "" for line in lines)
    sent = EmailService.send(
        to,
        f"Receipt {receipt.receipt_number} from {org.name}",
        body_text,
        body_html,
        [
            {
                "filename": f"receipt_{receipt.receipt_number}.pdf",
                "content": generate_receipt_pdf(receipt).getvalue(),
            }
        ],
    )
    if not sent:
        raise ValueError("The email didn't go out. Please try again.")
    receipt.sent_at = timezone.now()
    receipt.sent_to = to
    receipt.save(update_fields=["sent_at", "sent_to"])
    return receipt
