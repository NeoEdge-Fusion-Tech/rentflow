"""Check in everything at once, and undo a check out or check in made by
mistake (fix list 1). The per-item check in lives in ScanItemAPIView."""

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from .handover import build_checklist, normalize_submission, record_check
from .models import BookingItemUnit, HandoverCheck, sync_booking_status


class HandoverError(ValueError):
    pass


def _out(bu):
    return max(0, bu.quantity_picked_up - bu.total_returned)


def _refresh_item(item):
    agg = item.units.aggregate(
        out=Sum("quantity_picked_up"),
        good=Sum("quantity_returned_good"),
        bad=Sum("quantity_returned_damaged"),
    )
    item.total_picked_up = agg["out"] or 0
    item.total_returned = (agg["good"] or 0) + (agg["bad"] or 0)
    item.save(update_fields=["total_picked_up", "total_returned"])


def units_out(booking):
    return [
        bu
        for bu in BookingItemUnit.objects.filter(
            booking_item__booking=booking
        ).select_related("product_unit", "product_unit__product", "booking_item")
        if _out(bu) > 0
    ]


@transaction.atomic
def check_in_all(booking, user):
    """Bring back every piece that's out, in good condition and with its full
    kit. Returns how many pieces came back."""
    rows = units_out(booking)
    if not rows:
        raise HandoverError("Nothing from this booking is out.")
    total = 0
    now = timezone.now()
    for bu in rows:
        qty = _out(bu)
        unit = bu.product_unit
        lines = build_checklist(bu, HandoverCheck.STAGE_CHECK_IN, qty)
        lines = normalize_submission(
            lines,
            [
                {
                    "accessory_id": ln["accessory_id"],
                    "confirmed_quantity": ln["expected_quantity"],
                }
                for ln in lines
            ],
            HandoverCheck.STAGE_CHECK_IN,
        )
        record_check(
            bu, HandoverCheck.STAGE_CHECK_IN, qty, lines, user, "All back in good order"
        )
        bu.quantity_returned_good += qty
        bu.quantity_returned_in_good_condition = bu.quantity_returned_good
        bu.quantity_returned_in_damaged_condition = bu.quantity_returned_damaged
        bu.return_date = now
        if unit.unit_type != "bulk":
            bu.return_condition = "good"
        bu.status = (
            "returned_incomplete" if bu.has_open_critical_issues() else "returned"
        )
        bu.save()
        if unit.unit_type == "bulk":
            unit.sync_quantities()
        else:
            unit.status = "available"
        unit.save()
        _refresh_item(bu.booking_item)
        total += qty
    booking.refresh_from_db()
    sync_booking_status(booking)
    return total


def last_check(booking):
    return (
        HandoverCheck.objects.filter(booking_item_unit__booking_item__booking=booking)
        .select_related(
            "booking_item_unit",
            "booking_item_unit__product_unit",
            "booking_item_unit__product_unit__product",
            "booking_item_unit__booking_item",
        )
        .order_by("-performed_at", "-check_id")
        .first()
    )


@transaction.atomic
def undo_last(booking, user):
    """Undo the booking's latest check out or check in. Returns a sentence
    saying what was undone."""
    if booking.status == "cancelled":
        raise HandoverError(
            "This booking is cancelled, so its check in can't be undone."
        )
    check = last_check(booking)
    if check is None:
        raise HandoverError("Nothing has been checked out or in yet.")
    bu = check.booking_item_unit
    unit = bu.product_unit
    qty = check.quantity
    name = unit.product.name + (
        f" ({unit.serial_number})" if unit.serial_number else ""
    )

    if check.stage == HandoverCheck.STAGE_CHECK_OUT:
        if _out(bu) < qty:
            raise HandoverError("Part of it is already back: undo the check in first.")
        bu.quantity_picked_up -= qty
        if bu.quantity_picked_up == 0:
            bu.pickup_date = None
        bu.status = "pending"
        bu.save()
        if unit.unit_type == "bulk":
            unit.sync_quantities()
        else:
            unit.status = "available"
        unit.save()
        what = f"Check out of {qty} × {name} undone"
    else:
        lost = check.quantity_lost
        damaged = check.quantity_damaged
        if unit.unit_type == "bulk":
            # Older check ins didn't record lost pieces apart.
            if (
                bu.quantity_lost
                and not lost
                and bu.quantity_lost
                > sum(
                    c.quantity_lost
                    for c in bu.handover_checks.filter(
                        stage=HandoverCheck.STAGE_CHECK_IN
                    )
                )
            ):
                raise HandoverError(
                    "This check in was made before undo was possible, so it "
                    "can't be undone. Correct the stock in Inventory."
                )
            damaged_only = max(0, damaged)
            good = max(0, qty - damaged_only - lost)
            bu.quantity_returned_good = max(0, bu.quantity_returned_good - good)
            bu.quantity_returned_damaged = max(
                0, bu.quantity_returned_damaged - damaged_only - lost
            )
            bu.quantity_lost = max(0, bu.quantity_lost - lost)
            if lost:
                unit.quantity += lost
            if damaged_only:
                unit.quantity_damaged = max(
                    0, (unit.quantity_damaged or 0) - damaged_only
                )
        else:
            bu.quantity_returned_good = 0
            bu.quantity_returned_damaged = 0
            bu.quantity_lost = 0
            bu.return_condition = None
            unit.status = "rented"
        bu.quantity_returned_in_good_condition = bu.quantity_returned_good
        bu.quantity_returned_in_damaged_condition = bu.quantity_returned_damaged
        bu.status = "picked_up"
        bu.return_date = None if bu.total_returned == 0 else bu.return_date
        bu.save()
        if unit.unit_type == "bulk":
            unit.sync_quantities()
        unit.save()
        what = f"Check in of {qty} × {name} undone"

    check.delete()
    _refresh_item(bu.booking_item)
    booking.refresh_from_db()
    # Nothing back any more: it's out again (or not out at all).
    items = list(booking.items.all())
    out = sum(i.total_picked_up or 0 for i in items)
    back = sum(i.total_returned or 0 for i in items)
    if out == 0 and booking.status in ("picked_up", "returned", "returned_incomplete"):
        booking.status = "confirmed"
    elif out and back < out:
        booking.status = "returned_incomplete" if back else "picked_up"
    if back == 0 and booking.return_reason:
        booking.return_reason = ""
    booking.updated_by = user
    booking.comments = "\n".join(
        p
        for p in [booking.comments or "", f"{what} ({timezone.localdate():%d %b %Y})."]
        if p
    )
    booking.save(update_fields=["status", "return_reason", "updated_by", "comments"])
    sync_booking_status(booking)
    return what
