"""
Repair booking/invoice money fields left wrong by two fixed bugs:

* record_payment / the Paystack webhook added each payment's amount on top of
  the figure the Payment signal had already set, doubling amount_paid.
* the booking sync copied booking.total_amount onto the invoice, so an
  invoice's total could disagree with its own line items.

amount_paid is reset to the sum of completed Payment records, and invoice
subtotal/tax/total are recomputed from line items. Writes use queryset
update() so no signals fire (signals would create "make-up" payments).

Only bookings and booking-linked invoices are touched: that is where the
doubling happened. Standalone invoices are left alone because some carry
duplicate Payment rows, so their stored amount_paid is the better figure.

Dry run by default; pass --apply to write. --exclude-booking ID (repeatable)
leaves a booking and its invoice untouched.
"""

from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Sum

from inventory.models import Booking
from payment.models import Invoice, Payment
from payment.utils import compute_invoice_totals

ZERO = Decimal("0")
CENT = Decimal("0.01")


def _paid(**filters):
    return (
        Payment.objects.filter(status="completed", **filters).aggregate(
            t=Sum("amount")
        )["t"]
        or ZERO
    )


def _booking_payment_status(total, paid):
    # Mirrors Booking.save
    if total <= 0 or paid >= total:
        return "paid"
    return "partial" if paid > 0 else "pending"


def _invoice_status(current, total, paid):
    # Mirrors Invoice.save
    if current in ("draft", "cancelled"):
        return current
    if total > 0 and paid >= total:
        return "paid"
    if paid > 0:
        return "partially_paid"
    if current in ("paid", "partially_paid"):
        return "issued"
    return current


class Command(BaseCommand):
    help = "Recompute amount_paid and invoice totals from payments and line items."

    def add_arguments(self, parser):
        parser.add_argument(
            "--apply", action="store_true", help="Write changes (default: dry run)."
        )
        parser.add_argument(
            "--exclude-booking",
            type=int,
            action="append",
            default=[],
            help="Booking id to leave untouched (repeatable).",
        )

    def handle(self, *args, apply=False, exclude_booking=(), **options):
        changes = 0
        with transaction.atomic():
            booking_paid = {}
            for b in Booking.objects.exclude(pk__in=exclude_booking).order_by("pk"):
                paid = _paid(booking=b)
                booking_paid[b.pk] = paid
                status = _booking_payment_status(b.total_amount, paid)
                if b.amount_paid != paid or b.payment_status != status:
                    changes += 1
                    self.stdout.write(
                        f"Booking #{b.pk}: amount_paid {b.amount_paid} -> {paid}, "
                        f"payment_status {b.payment_status} -> {status} "
                        f"(total {b.total_amount})"
                    )
                    if apply:
                        Booking.objects.filter(pk=b.pk).update(
                            amount_paid=paid, payment_status=status
                        )

            for inv in (
                Invoice.objects.filter(booking__isnull=False)
                .exclude(booking_id__in=exclude_booking)
                .order_by("pk")
            ):
                items = list(inv.line_items.all())
                if items:
                    subtotal, _d, tax, total = compute_invoice_totals(
                        items,
                        discount_amount=inv.discount_amount,
                        discount_percentage=inv.discount_percentage,
                        tax_percentage=inv.tax_percentage,
                    )
                else:
                    # Nothing to recompute from; keep the stored figures.
                    subtotal, tax, total = (
                        inv.subtotal,
                        inv.tax_amount,
                        inv.total_amount,
                    )

                subtotal, tax, total = (
                    Decimal(subtotal).quantize(CENT),
                    Decimal(tax).quantize(CENT),
                    Decimal(total).quantize(CENT),
                )
                paid = booking_paid.get(inv.booking_id, ZERO)
                status = _invoice_status(inv.status, total, paid)

                new = {
                    "subtotal": subtotal,
                    "tax_amount": tax,
                    "total_amount": total,
                    "amount_paid": paid,
                    "status": status,
                }
                diff = {
                    k: (getattr(inv, k), v)
                    for k, v in new.items()
                    if getattr(inv, k) != v
                }
                if diff:
                    changes += 1
                    detail = ", ".join(f"{k} {a} -> {b}" for k, (a, b) in diff.items())
                    self.stdout.write(
                        f"Invoice {inv.invoice_number} (#{inv.pk}): {detail}"
                    )
                    if apply:
                        Invoice.objects.filter(pk=inv.pk).update(
                            **{k: v for k, (_a, v) in diff.items()}
                        )

        verb = "Applied" if apply else "Would apply (dry run)"
        self.stdout.write(self.style.SUCCESS(f"{verb}: {changes} record(s) changed."))
