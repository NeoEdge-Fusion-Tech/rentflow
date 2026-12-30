"""
The one place money received is worked out.

Completed Payment records are the only source of truth. Booking.amount_paid
and Invoice.amount_paid are stored copies kept for listing and filtering;
nothing else may write them. Every change to a payment ends in refresh_*(),
which recomputes the copies from the payments:

* a booking has received the sum of its completed payments;
* a booking's invoice has received the payments made against it, plus the
  booking's payments that name no invoice when it is the booking's main
  (first open) invoice;
* a standalone invoice has received the payments made against it.

To take money, call record_payment(): it creates the Payment (and so its
receipt) and refreshes both copies.
"""

from datetime import timedelta
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

ZERO = Decimal("0")


class PaymentError(ValueError):
    """A payment that can't be taken, with a message for the user."""


def _completed_sum(qs):
    return qs.filter(status="completed").aggregate(t=Sum("amount"))["t"] or ZERO


def main_invoice(booking):
    return booking.invoices.exclude(status="cancelled").order_by("invoice_id").first()


def booking_paid(booking):
    from .models import Payment

    return _completed_sum(Payment.objects.filter(booking=booking))


def invoice_paid(invoice):
    from .models import Payment

    payments = Q(invoice_record=invoice)
    if invoice.booking_id and invoice.status != "cancelled":
        main = main_invoice(invoice.booking)
        if main and main.pk == invoice.pk:
            payments |= Q(booking_id=invoice.booking_id, invoice_record__isnull=True)
    return _completed_sum(Payment.objects.filter(payments))


def refresh_invoice(invoice):
    paid = invoice_paid(invoice)
    if invoice.amount_paid != paid:
        invoice.amount_paid = paid
        # Invoice.save derives the status from amount_paid.
        invoice.save(update_fields=["amount_paid", "status"])


def refresh_booking(booking):
    paid = booking_paid(booking)
    if booking.amount_paid != paid:
        booking.amount_paid = paid
        # Booking.save derives payment_status from amount_paid.
        booking.save(update_fields=["amount_paid", "payment_status"])
    for invoice in booking.invoices.all():
        refresh_invoice(invoice)
    # A reserved store booking is booked once its deposit is in.
    from inventory.store_flow import on_payment

    on_payment(booking)


def refresh_for_payment(payment):
    from inventory.models import Booking

    from .models import Invoice

    if payment.booking_id:
        booking = Booking.objects.filter(pk=payment.booking_id).first()
        if booking:
            refresh_booking(booking)
    if payment.invoice_record_id:
        invoice = Invoice.objects.filter(pk=payment.invoice_record_id).first()
        if invoice:
            refresh_invoice(invoice)


def parse_amount(value):
    try:
        amount = Decimal(str(value))
    except (TypeError, ValueError, InvalidOperation):
        raise PaymentError("Enter a valid amount.")
    if not amount.is_finite() or amount <= 0:
        raise PaymentError("Amount must be greater than zero.")
    return amount


# The same amount on the same invoice by the same person this soon is a
# double submit, not a second payment.
DUPLICATE_WINDOW_SECONDS = 30


def record_payment(
    *,
    invoice,
    amount,
    user=None,
    method="",
    paid_on=None,
    note="",
    receipt_file=None,
    receipt_mime=None,
):
    """Take a payment against an invoice (and its booking). Returns the Payment."""
    from .models import Payment

    from .models import Invoice

    amount = parse_amount(amount)
    if method and method not in dict(Payment.METHOD_CHOICES):
        raise PaymentError("Choose a payment method from the list.")
    now = timezone.now()
    paid_on = paid_on or now
    if paid_on > now + timedelta(minutes=5):
        raise PaymentError("The payment date can't be in the future.")

    with transaction.atomic():
        # Lock the invoice so two requests sent together (a double click, a
        # retry, two tabs) are checked one after the other, each against the
        # balance the other left.
        invoice = Invoice.objects.select_for_update().get(pk=invoice.pk)
        if invoice.status == "cancelled":
            raise PaymentError("This invoice is cancelled.")
        left = invoice.amount_left
        if left <= 0:
            raise PaymentError("This invoice is already fully paid.")
        if amount > left:
            raise PaymentError(
                f"That is more than the {left:,.2f} still owed on this invoice."
            )
        if Payment.objects.filter(
            invoice_record=invoice,
            amount=amount,
            created_by=user,
            created_at__gte=now - timedelta(seconds=DUPLICATE_WINDOW_SECONDS),
        ).exists():
            raise PaymentError(
                "This payment was just recorded. If it really is a second "
                "payment of the same amount, wait a moment and try again."
            )

        # Taking money on a draft issues it (Invoice.save never leaves draft).
        if invoice.status == "draft":
            invoice.status = "issued"
            invoice.save(update_fields=["status"])

        payment = Payment.objects.create(
            invoice_record=invoice,
            booking=invoice.booking,
            organization=invoice.organization,
            amount=amount,
            status="completed",
            payment_date=paid_on,
            method=method or "",
            note=note or "",
            created_by=user,
        )
        if receipt_file is not None:
            from django.contrib.contenttypes.models import ContentType

            from attachments.models import Attachment

            Attachment.objects.create(
                organization=invoice.organization,
                content_type=ContentType.objects.get_for_model(Payment),
                object_id=payment.pk,
                kind=Attachment.KIND_PAYMENT_RECEIPT,
                file=receipt_file,
                original_name=receipt_file.name[:255],
                mime_type=receipt_mime,
                size=receipt_file.size,
                uploaded_by=user,
            )
    # The Payment post_save signal has refreshed booking and invoice.
    return payment
