"""
How long a hire is, in the product's pricing periods, and what a line costs.

A product unit is priced per hour, day, week or year ("pcs" is a flat price
per hire). A booking line costs:

    rate x quantity x periods

where periods is the time from pickup to return, rounded up to whole
periods, at least 1: 24 hours is 1 day, 24 hours 30 minutes is 2 days.

Each booking line keeps the pricing unit it was booked with (price_unit),
so changing a product's pricing later doesn't re-price old bookings. Lines
saved before this existed have no price_unit and stay a flat price.

The booking form mirrors this in frontend/src/utils.ts (hirePeriods).
"""

import math
from decimal import Decimal

PERIOD_HOURS = {
    "per_hour": 1,
    "per_day": 24,
    "per_week": 24 * 7,
    "per_year": 24 * 365,
}
PERIOD_NAMES = {
    "per_hour": ("hour", "hours"),
    "per_day": ("day", "days"),
    "per_week": ("week", "weeks"),
    "per_year": ("year", "years"),
}
# Clock drift (a return saved at 10:00:30 for a 10:00 pickup) isn't an
# extra period.
GRACE_SECONDS = 60


def hire_periods(price_unit, start, end):
    """Whole pricing periods from start to end (at least 1)."""
    hours_per_period = PERIOD_HOURS.get(price_unit or "")
    if not hours_per_period or not start or not end or end <= start:
        return 1
    seconds = max(0, (end - start).total_seconds() - GRACE_SECONDS)
    return max(1, math.ceil(seconds / (hours_per_period * 3600)))


def describe_periods(price_unit, periods):
    """'7 days', '1 week'; '' for a flat price."""
    names = PERIOD_NAMES.get(price_unit or "")
    if not names:
        return ""
    return f"{periods} {names[0] if periods == 1 else names[1]}"


def line_total(unit_price, quantity, periods=1):
    return (
        Decimal(str(unit_price or 0)) * int(quantity or 0) * int(periods or 1)
    ).quantize(Decimal("0.01"))


def price_unit_for(product, product_unit=None):
    """The pricing unit a new line uses: the chosen unit's, else the
    product's first unit's (as for its price)."""
    unit = product_unit
    if unit is None and product is not None:
        unit = product.units.order_by("product_unit_id").first()
    return (unit.unit if unit else "") or ""


def hire_window(booking):
    """(start, end) of a hire: pickup to return, or for a storefront request
    that has none yet, setup to set down."""
    start = booking.pickup_date or getattr(booking, "setup_date", None)
    end = booking.return_date or getattr(booking, "set_down_date", None)
    return start, end


def price_item(item, booking=None):
    """Set item.periods and item.total_price from the booking's dates
    (no save). Returns True if either changed."""
    booking = booking or item.booking
    periods = (
        hire_periods(item.price_unit, *hire_window(booking)) if item.price_unit else 1
    )
    total = line_total(item.unit_price, item.quantity_booked, periods)
    changed = item.periods != periods or item.total_price != total
    item.periods, item.total_price = periods, total
    return changed


def reprice_booking(booking):
    """Re-price every line for the booking's dates (after the dates or items
    change). Saves changed lines; returns True if any changed."""
    from .models import BookingItem

    changed = False
    for item in BookingItem.objects.filter(booking=booking):
        if price_item(item, booking):
            item.save(update_fields=["periods", "total_price"])
            changed = True
    return changed
