"""What may be deleted, and why not.

Deleting cascades: a client takes its bookings, a booking its invoice and
payments, a product its lines on every booking. So a delete could wipe paid
invoices, upcoming hires or money still owed. Each check returns None when
the delete is safe, or the reason to show; views refuse with that reason.

The way out is always one that keeps the history: cancel a booking or an
invoice, mark a client or product inactive.
"""


def _pieces(booking):
    """(picked up, still out) across the booking's units."""
    from django.db.models import Sum

    from inventory.models import BookingItemUnit

    agg = BookingItemUnit.objects.filter(booking_item__booking=booking).aggregate(
        out=Sum("quantity_picked_up"),
        good=Sum("quantity_returned_good"),
        damaged=Sum("quantity_returned_damaged"),
    )
    picked = agg["out"] or 0
    back = (agg["good"] or 0) + (agg["damaged"] or 0)
    return picked, max(0, picked - back)


def _payments_on_booking(booking):
    from payment.models import Payment

    return Payment.objects.filter(booking=booking).exists() or (
        Payment.objects.filter(invoice_record__booking=booking).exists()
    )


def booking_delete_problem(booking):
    """A booking can be deleted only if nothing went out and nothing was
    paid. Anything else is real history (and stock or money to account for)."""
    picked, still_out = _pieces(booking)
    if still_out:
        return (
            f"Booking #{booking.pk} can't be deleted: {still_out} item"
            f"{'s are' if still_out != 1 else ' is'} still out with the client. "
            'Check them in first (choose "Booking cancelled" if the hire was '
            "called off)."
        )
    if picked or booking.status in ("picked_up", "returned", "returned_incomplete"):
        return (
            f"Booking #{booking.pk} can't be deleted: its items went out and "
            "came back, so it's kept as a record of the hire."
        )
    if _payments_on_booking(booking):
        return (
            f"Booking #{booking.pk} has payments recorded, so it can't be "
            "deleted. Cancel it instead, so the payments stay on record."
        )
    return None


def booking_delete_warnings(booking):
    """What deleting a booking that may be deleted also removes, for the
    confirm message."""
    warnings = []
    if booking.status in ("reserved", "confirmed", "accepted"):
        when = f" for {booking.pickup_date:%d %b %Y}" if booking.pickup_date else ""
        warnings.append(
            f"It's {booking.get_status_display().lower()}{when}. If the hire "
            "is off, Cancel keeps a record of it; deleting leaves nothing."
        )
    if booking.source == "store" and booking.status not in ("request",):
        warnings.append("The customer isn't told when a booking is deleted.")
    invoices = [
        i.invoice_number or f"#{i.pk}" for i in booking.invoices.all().order_by("pk")
    ]
    if invoices:
        warnings.append(
            f"Its invoice{'s' if len(invoices) != 1 else ''} "
            f"{', '.join(invoices)} will be deleted too."
        )
    return warnings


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
