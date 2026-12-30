"""What may be deleted, and why not.

Deleting cascades: a client takes its bookings, a booking its invoice and
payments, a product its lines on every booking. So a delete could wipe paid
invoices, upcoming hires or money still owed. Each check returns None when
the delete is safe, or the reason to show; views refuse with that reason.

The way out is always one that keeps the history: cancel a booking or an
invoice, mark a client or product inactive.
"""

# A booking in these states is upcoming, out, or finished: real history.
BOOKING_DELETABLE_STATUSES = ("request", "cancelled")


def _payments_on_booking(booking):
    from payment.models import Payment

    return Payment.objects.filter(booking=booking).exists() or (
        Payment.objects.filter(invoice_record__booking=booking).exists()
    )


def booking_delete_problem(booking):
    if booking.status not in BOOKING_DELETABLE_STATUSES:
        return (
            f"Booking #{booking.pk} is {booking.get_status_display().lower()}, "
            "so it can't be deleted. Cancel it instead; its history is kept."
        )
    if _payments_on_booking(booking):
        return (
            f"Booking #{booking.pk} has payments recorded, so it can't be "
            "deleted. Cancel it instead, so the payments stay on record."
        )
    return None


def client_delete_problem(client):
    from inventory.models import Booking
    from payment.models import Invoice, Quotation

    name = str(client) if str(client) else "This client"
    parts = []
    bookings = Booking.objects.filter(client=client).count()
    if bookings:
        parts.append(f"{bookings} booking{'s' if bookings != 1 else ''}")
    invoices = Invoice.objects.filter(client=client).count()
    if invoices:
        parts.append(f"{invoices} invoice{'s' if invoices != 1 else ''}")
    quotes = Quotation.objects.filter(client=client).count()
    if quotes:
        parts.append(f"{quotes} quotation{'s' if quotes != 1 else ''}")
    if parts:
        return (
            f"{name} has {', '.join(parts)}, so they can't be deleted. "
            "Mark them inactive instead: their history is kept and they "
            "stop appearing on new bookings."
        )
    return None


def product_delete_problem(product):
    from inventory.models import BookingItem

    bookings = (
        BookingItem.objects.filter(product=product)
        .values("booking_id")
        .distinct()
        .count()
    )
    if bookings:
        return (
            f"{product.name} is on {bookings} booking"
            f"{'s' if bookings != 1 else ''}, so it can't be deleted. "
            "Mark it inactive instead: it stays on those bookings and their "
            "invoices, and can't be booked again."
        )
    return None


def invoice_delete_problem(invoice):
    from payment.models import Payment

    if Payment.objects.filter(invoice_record=invoice).exists():
        return (
            f"Invoice {invoice.invoice_number} has payments recorded, so it "
            "can't be deleted. Its payments would be left with no invoice."
        )
    return None


def event_delete_problem(event):
    from payables.models import FundedExpense

    owed = (
        event.expenses.filter(funding_source__in=FundedExpense.DEBT_SOURCES)
        .exclude(claim_status=FundedExpense.CLAIM_REJECTED)
        .count()
    )
    if owed:
        return (
            f"{event.name} has {owed} expense{'s' if owed != 1 else ''} "
            "paid by someone else or still owed to a vendor, so it can't be "
            "deleted: the money owed would disappear from Payables."
        )
    return None
