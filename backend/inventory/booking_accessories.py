"""Booking lines for products that go out with other products.

When a booking has a line for a product with linked accessories
(ProductAccessory), each accessory gets its own booking line, marked with
`parent_item`. Being an ordinary line it is held for the booking's dates by
the normal availability checks, gets a unit assigned and is scanned out and
back in like anything else.

Only top-level lines are expanded: an accessory's own accessories are not
added, so links can never loop.
"""

from collections import defaultdict
from decimal import Decimal

from .pricing import hire_periods, hire_window, line_total, price_unit_for

from .models import BookingItem, ProductAccessory


def accessory_price(link):
    """Price per piece of an accessory line: free unless the link charges."""
    if not link.is_charged:
        return Decimal("0")
    unit = link.accessory.units.order_by("product_unit_id").first()
    return Decimal(str(unit.rental_price)) if unit else Decimal("0")


def required_accessory_quantities(lines):
    """{accessory product id: quantity} needed for `lines`.

    `lines` is an iterable of (product, quantity) for top-level lines. Used to
    check availability before anything is saved.
    """
    needed = defaultdict(int)
    product_ids = [p.pk for p, _qty in lines if p is not None]
    links = defaultdict(list)
    for link in ProductAccessory.objects.filter(product_id__in=product_ids):
        links[link.product_id].append(link)
    for product, qty in lines:
        if product is None:
            continue
        for link in links[product.pk]:
            needed[link.accessory_id] += (qty or 0) * link.quantity
    return dict(needed)


def sync_accessory_items(booking):
    """Make the booking's accessory lines match its top-level lines.

    Existing accessory lines are updated in place (keeping any unit already
    assigned or checked out); missing ones are created; ones no longer
    needed are removed. Returns True if anything changed.
    """
    changed = False
    parents = list(
        BookingItem.objects.filter(booking=booking, parent_item__isnull=True)
        .select_related("product")
        .prefetch_related("product__linked_accessories__accessory__units")
    )
    existing = {
        (child.parent_item_id, child.product_id): child
        for child in BookingItem.objects.filter(
            booking=booking, parent_item__isnull=False
        )
    }

    for parent in parents:
        for link in parent.product.linked_accessories.all():
            qty = parent.quantity_booked * link.quantity
            price = accessory_price(link)
            child = existing.pop((parent.pk, link.accessory_id), None)
            # Hired for as long as the item it goes with, at its own
            # pricing unit (see inventory/pricing.py).
            price_unit = (
                child.price_unit
                if child is not None
                else price_unit_for(link.accessory)
            )
            periods = (
                hire_periods(price_unit, *hire_window(booking)) if price_unit else 1
            )
            total = line_total(price, qty, periods)
            if child is None:
                BookingItem.objects.create(
                    booking=booking,
                    parent_item=parent,
                    product=link.accessory,
                    organization=booking.organization,
                    quantity_booked=qty,
                    unit_price=price,
                    price_unit=price_unit,
                    periods=periods,
                    total_price=total,
                )
                changed = True
            elif (
                child.quantity_booked != qty
                or child.unit_price != price
                or child.periods != periods
                or child.total_price != total
            ):
                child.quantity_booked = qty
                child.unit_price = price
                child.periods = periods
                child.total_price = total
                child.save(
                    update_fields=[
                        "quantity_booked",
                        "unit_price",
                        "periods",
                        "total_price",
                    ]
                )
                changed = True

    for stale in existing.values():
        stale.delete()
        changed = True
    return changed
