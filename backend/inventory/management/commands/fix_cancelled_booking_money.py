"""Fix list 7: cancelled bookings must not count as revenue or cash.

For each cancelled booking:
* its unpaid invoice is cancelled (it should have been when it was
  cancelled);
* a refund marked paid, with no refund credit note yet, gets one (dated when
  the booking was cancelled), so it comes off revenue and cash collected.

Dry run unless --apply.
"""

from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Sum


class Command(BaseCommand):
    help = "Take cancelled and refunded bookings out of revenue and cash."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true")
        parser.add_argument("--org", type=int)

    def handle(self, *args, **opts):
        from inventory import store_flow
        from inventory.models import Booking
        from payment import ledger

        qs = Booking.objects.filter(status="cancelled").order_by("pk")
        if opts.get("org"):
            qs = qs.filter(organization_id=opts["org"])
        changes = 0
        with transaction.atomic():
            for b in qs:
                for inv in b.invoices.exclude(status="cancelled"):
                    paid = ledger.invoice_paid(inv)
                    if paid <= 0:
                        changes += 1
                        self.stdout.write(
                            f"#{b.pk} (org {b.organization_id}): cancel unpaid "
                            f"{inv.invoice_number} ({inv.total_amount})"
                        )
                    elif Decimal(inv.net_total) > paid:
                        changes += 1
                        self.stdout.write(
                            f"#{b.pk} (org {b.organization_id}): write off the "
                            f"unpaid {Decimal(inv.net_total) - paid} on "
                            f"{inv.invoice_number}"
                        )
                if b.refund_state == "paid" and b.refund_due:
                    inv = ledger.main_invoice(b)
                    done = (
                        inv.credit_notes.filter(refunded=True).aggregate(
                            t=Sum("amount")
                        )["t"]
                        if inv
                        else None
                    ) or Decimal("0")
                    missing = Decimal(b.refund_due) - done
                    if inv is not None and missing > 0:
                        changes += 1
                        self.stdout.write(
                            f"#{b.pk} (org {b.organization_id}): refund credit "
                            f"note {missing} on {inv.invoice_number}"
                        )
                        if opts["apply"]:
                            store_flow.record_refund_credit(
                                b, missing, when=b.cancelled_at
                            )
                if opts["apply"]:
                    store_flow.close_unpaid_invoice(b)
            if not opts["apply"]:
                transaction.set_rollback(True)
        self.stdout.write(
            f"{changes} change(s) {'made' if opts['apply'] else 'to make (dry run)'}."
        )
