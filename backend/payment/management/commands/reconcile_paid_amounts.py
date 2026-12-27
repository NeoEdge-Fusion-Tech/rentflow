"""
Bring stored paid amounts in line with Payment records (payment/ledger.py).

Before payments became the only source of truth, the paid amount could be
typed onto a booking (or set on an invoice) with no Payment behind it, so
it had no receipt and was missing from cash collected.

* Stored more than its payments: the money was taken but never recorded as
  a Payment. --apply records the difference as a Payment (with a receipt and
  a note saying so), dated when the record was last changed.
* Payments add up to more than stored: usually a duplicate Payment made by
  the old "make up a payment when marked paid" signal. Reported only: a
  person must decide which payment is real.

Dry run unless --apply. --organization ID limits it to one workspace.
"""

from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction

from inventory.models import Booking
from payment import ledger
from payment.models import Invoice, Payment

NOTE = (
    "Added when payments were reconciled: this amount was recorded on the "
    "{what} without a payment record."
)


class Command(BaseCommand):
    help = (
        "Record missing payments and report duplicates, so paid amounts match payments."
    )

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Save the changes.")
        parser.add_argument("--organization", type=int, help="Only this workspace.")

    def handle(self, *args, apply=False, organization=None, **options):
        bookings = Booking.objects.select_related("organization").order_by("pk")
        invoices = Invoice.objects.filter(booking__isnull=True).order_by("pk")
        if organization:
            bookings = bookings.filter(organization_id=organization)
            invoices = invoices.filter(organization_id=organization)

        added = review = 0
        with transaction.atomic():
            for b in bookings:
                gap = Decimal(b.amount_paid) - ledger.booking_paid(b)
                if gap == 0:
                    continue
                org = b.organization.name if b.organization else "-"
                if gap < 0:
                    review += 1
                    self.stdout.write(
                        f"REVIEW booking #{b.pk} ({org}): payments are {-gap} more "
                        f"than the {b.amount_paid} recorded"
                    )
                    continue
                added += 1
                self.stdout.write(
                    f"ADD    booking #{b.pk} ({org}): payment of {gap} missing"
                )
                if apply:
                    Payment.objects.create(
                        booking=b,
                        invoice_record=ledger.main_invoice(b),
                        organization=b.organization,
                        amount=gap,
                        status="completed",
                        method="other",
                        payment_date=b.updated_at,
                        note=NOTE.format(what="booking"),
                    )
            for inv in invoices:
                gap = Decimal(inv.amount_paid) - ledger.invoice_paid(inv)
                if gap == 0:
                    continue
                org = inv.organization.name if inv.organization else "-"
                label = f"invoice {inv.invoice_number} ({org})"
                if gap < 0:
                    review += 1
                    self.stdout.write(
                        f"REVIEW {label}: payments are {-gap} more than the "
                        f"{inv.amount_paid} recorded"
                    )
                    continue
                added += 1
                self.stdout.write(f"ADD    {label}: payment of {gap} missing")
                if apply:
                    Payment.objects.create(
                        invoice_record=inv,
                        organization=inv.organization,
                        amount=gap,
                        status="completed",
                        method="other",
                        payment_date=inv.updated_at,
                        note=NOTE.format(what="invoice"),
                    )
        verb = "Added" if apply else "Would add"
        self.stdout.write(
            f"{verb} {added} missing payment(s). {review} to review by hand."
        )
