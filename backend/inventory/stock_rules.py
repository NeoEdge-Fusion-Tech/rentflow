"""
What may physically leave the store. Used by every check-out path (the
scanner and the validator) and by the booking form's unit picker, so they
all give the same answer and the same reason.

A unit is out when a booking line has picked up more of it than came back.
"""

from django.db.models import F

UNAVAILABLE_STATUSES = {
    "damaged": "is marked damaged",
    "maintenance": "is in maintenance",
}


def lines_out(unit, exclude=None):
    """Booking lines that still have some of this unit out."""
    from .models import BookingItemUnit

    qs = (
        BookingItemUnit.objects.filter(product_unit=unit)
        .annotate(back=F("quantity_returned_good") + F("quantity_returned_damaged"))
        .filter(quantity_picked_up__gt=F("back"))
        .select_related("booking_item__booking")
    )
    if exclude is not None:
        qs = qs.exclude(pk=exclude.pk)
    return qs


def _label(unit):
    return unit.serial_number or unit.name or unit.product.name


def check_out_problem(unit, booking_unit=None, qty=1):
    """Why `qty` of `unit` can't go out on `booking_unit`, or None if it can."""
    label = _label(unit)
    if unit.unit_type != "bulk":
        if unit.status in UNAVAILABLE_STATUSES:
            return f"{label} {UNAVAILABLE_STATUSES[unit.status]}, so it can't go out."
        other = lines_out(unit, exclude=booking_unit).first()
        if other is not None:
            booking = other.booking_item.booking
            return (
                f"{label} is still out on booking #{booking.booking_id}. "
                "Check it in there first."
            )
        return None

    out_elsewhere = sum(
        bu.quantity_picked_up - bu.back for bu in lines_out(unit, exclude=booking_unit)
    )
    good = max(0, unit.quantity - (unit.quantity_damaged or 0))
    in_store = max(0, good - out_elsewhere)
    if qty > in_store:
        damaged = unit.quantity_damaged or 0
        why = []
        if out_elsewhere:
            why.append(f"{out_elsewhere} out on other bookings")
        if damaged:
            why.append(f"{damaged} damaged")
        reason = f" ({', '.join(why)})" if why else ""
        return f"Only {in_store} of {label} are in the store{reason}."
    return None
