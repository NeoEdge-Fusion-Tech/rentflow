"""Booking total = items minus discount.

Uses the same rule as invoices (payment.utils.compute_invoice_totals): a
percentage discount wins over a flat amount when both are set, so a booking
and its invoice always arrive at the same figure.
"""

from decimal import Decimal


def discounted_booking_total(subtotal, discount_amount=0, discount_percentage=0):
    subtotal = Decimal(str(subtotal or 0))
    pct = Decimal(str(discount_percentage or 0))
    if pct > 0:
        discount = subtotal * pct / Decimal("100")
    else:
        discount = Decimal(str(discount_amount or 0))
    return max(Decimal("0"), subtotal - discount).quantize(Decimal("0.01"))


def recalculate_booking_total(booking):
    """Set booking.total_amount from its saved items and discount (no save)."""
    from .models import BookingItem

    # Query fresh rather than booking.items.all(): a prefetched cache would
    # miss items added or removed earlier in the same request.
    subtotal = sum(
        (
            Decimal(str(p or 0))
            for p in BookingItem.objects.filter(booking=booking).values_list(
                "total_price", flat=True
            )
        ),
        Decimal("0"),
    )
    booking.total_amount = discounted_booking_total(
        subtotal, booking.discount_amount, booking.discount_percentage
    )
    return booking.total_amount
