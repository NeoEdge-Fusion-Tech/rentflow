"""
Validator app: the bookings to check out (pickup) and check in (return)
for a day, and each booking's units with their handover history.

Access is separate from the bookings module, so a Validator role only needs
the `validator_app` permission (see users.permissions.can_use_validator).
"""

import datetime
from zoneinfo import ZoneInfo

from django.db.models import Prefetch, Q
from django.shortcuts import get_object_or_404
from rest_framework import permissions
from rest_framework.response import Response
from rest_framework.views import APIView

from users.permissions import CanUseValidator

from .stock_rules import check_out_problem
from .models import Booking, BookingItemUnit, HandoverCheck, ProductUnit
from .serializers import HandoverCheckSerializer

VISIBLE_STATUSES = [
    "reserved",
    "confirmed",
    "picked_up",
    "returned",
    "returned_incomplete",
]
# Same statuses the scan endpoint accepts for a check out.
CHECK_OUT_STATUSES = ["reserved", "confirmed", "picked_up"]


def _client_name(booking):
    c = booking.client
    if not c:
        return booking.contact_name or "Walk-in client"
    return (
        c.business_name
        or " ".join(p for p in (c.first_name, c.last_name) if p)
        or booking.contact_name
        or "Client"
    )


def _org_tz(org):
    try:
        return ZoneInfo(org.timezone)
    except Exception:
        return datetime.timezone.utc


def _base_queryset(user):
    return Booking.objects.filter(
        organization_id=user.organization_id, status__in=VISIBLE_STATUSES
    ).select_related("client")


def _unit_counts(booking):
    """Pieces booked, out and back. Booked counts every line, so a line with
    no unit assigned yet (e.g. a linked lens) still shows as not out."""
    items = list(booking.items.all())
    units = [u for item in items for u in item.units.all()]
    booked = sum(item.quantity_booked or 0 for item in items)
    out = sum(u.quantity_picked_up for u in units)
    back = sum(u.quantity_returned_good + u.quantity_returned_damaged for u in units)
    return {"booked": booked, "checked_out": out, "checked_in": back}


def _not_out(booking):
    """Lines that haven't fully gone out: [{booking_item_id, product_name,
    accessory_for, missing}]."""
    rows = []
    for item in booking.items.all():
        out = sum(u.quantity_picked_up for u in item.units.all())
        missing = (item.quantity_booked or 0) - out
        if missing > 0:
            rows.append(
                {
                    "booking_item_id": item.booking_item_id,
                    "product_name": item.product.name if item.product else "",
                    "accessory_for": (
                        item.parent_item.product.name
                        if item.parent_item_id and item.parent_item.product
                        else None
                    ),
                    "missing": missing,
                }
            )
    return rows


PHASES = ("to_check_out", "out", "checked_in")


def _phase(booking, counts):
    """Coarse check out → check in stage; mirrors bookingPhase() in the app.

    to_check_out: nothing has gone out yet
    out:          some/all units went out and the booking isn't returned
    checked_in:   the booking was checked back in (complete or not)
    """
    if booking.status in ("returned", "returned_incomplete"):
        return "checked_in"
    if counts["checked_out"] == 0:
        return "to_check_out"
    return "out"


def _parse_day(value):
    try:
        return datetime.date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _days_late(booking):
    """Whole days past the return date while still out (part days count)."""
    if booking.status != "picked_up" or not booking.return_date:
        return 0
    from django.utils import timezone

    late = timezone.now() - booking.return_date
    if late.total_seconds() <= 0:
        return 0
    return late.days + (1 if late.seconds else 0)


def _name_search(user, text, only_booking=None, limit=30):
    """Lines due out or back whose item name or serial matches the text.

    Bulk pieces say how many are left to move, so the app can ask "how
    many" instead of a serial."""
    lines = BookingItemUnit.objects.filter(
        booking_item__booking__organization_id=user.organization_id,
        booking_item__booking__status__in=VISIBLE_STATUSES,
    ).filter(
        Q(product_unit__product__name__icontains=text)
        | Q(product_unit__name__icontains=text)
        | Q(product_unit__serial_number__icontains=text)
    )
    if only_booking and str(only_booking).isdigit():
        lines = lines.filter(booking_item__booking_id=int(only_booking))
    lines = lines.select_related(
        "product_unit__product", "booking_item__booking__client"
    ).order_by("booking_item__booking__pickup_date")
    out = []
    for bu in lines[:200]:
        booking = bu.booking_item.booking
        returned = bu.quantity_returned_good + bu.quantity_returned_damaged
        to_out = (
            bu.quantity - bu.quantity_picked_up
            if booking.status in CHECK_OUT_STATUSES
            else 0
        )
        to_in = bu.quantity_picked_up - returned
        if to_out <= 0 and to_in <= 0:
            continue
        unit = bu.product_unit
        out.append(
            {
                "booking_id": booking.booking_id,
                "booking_item_unit_id": bu.booking_item_unit_id,
                "client_name": _client_name(booking),
                "product_name": unit.product.name,
                "unit_name": unit.name,
                "serial_number": unit.serial_number,
                "unit_type": unit.unit_type,
                "to_check_out": max(0, to_out),
                "to_check_in": max(0, to_in),
                "days_late": _days_late(booking),
            }
        )
        if len(out) >= limit:
            break
    out.sort(key=lambda m: -m["days_late"])
    return out


class ValidationBookingListView(APIView):
    """
    GET ?date=YYYY-MM-DD (default today) | date=all
        | from=YYYY-MM-DD&to=YYYY-MM-DD (custom range, inclusive)
        &search=<text>
        &phase=to_check_out|out|checked_in

    Bookings picked up or returned in that day/range (in the organization's
    timezone), searchable by client, title, contact, product or booking #,
    optionally narrowed to one check out / check in phase.
    """

    permission_classes = [permissions.IsAuthenticated, CanUseValidator]

    def get(self, request):
        user = request.user
        if not user.organization_id:
            return Response([])
        qs = _base_queryset(user).prefetch_related(
            "items__product",
            "items__units__product_unit",
        )

        tz = _org_tz(user.organization)
        date_param = request.query_params.get("date") or ""
        range_from = _parse_day(request.query_params.get("from"))
        range_to = _parse_day(request.query_params.get("to"))
        if range_from or range_to:
            first = range_from or range_to
            last = range_to or range_from
            if last < first:
                first, last = last, first
            start = datetime.datetime.combine(first, datetime.time.min, tzinfo=tz)
            end = datetime.datetime.combine(
                last + datetime.timedelta(days=1), datetime.time.min, tzinfo=tz
            )
            qs = qs.filter(
                Q(pickup_date__gte=start, pickup_date__lt=end)
                | Q(return_date__gte=start, return_date__lt=end)
            )
        elif date_param != "all":
            today = datetime.datetime.now(tz).date()
            day = _parse_day(date_param) or today
            start = datetime.datetime.combine(day, datetime.time.min, tzinfo=tz)
            end = start + datetime.timedelta(days=1)
            on_day = Q(pickup_date__gte=start, pickup_date__lt=end) | Q(
                return_date__gte=start, return_date__lt=end
            )
            if day == today:
                # Today also shows what should already be back (issue 77).
                on_day |= Q(status="picked_up", return_date__lt=start)
            qs = qs.filter(on_day)

        search = (request.query_params.get("search") or "").strip()
        if search:
            q = (
                Q(booking_title__icontains=search)
                | Q(client__business_name__icontains=search)
                | Q(client__first_name__icontains=search)
                | Q(client__last_name__icontains=search)
                | Q(contact_name__icontains=search)
                | Q(items__product__name__icontains=search)
                | Q(items__units__product_unit__name__icontains=search)
                | Q(items__units__product_unit__serial_number__icontains=search)
            )
            digits = search.lstrip("#")
            if digits.isdigit():
                q |= Q(booking_id=int(digits))
            qs = qs.filter(q).distinct()

        open_flags = set(
            HandoverCheck.objects.filter(
                organization_id=user.organization_id,
                is_incomplete=True,
                resolved_at__isnull=True,
            ).values_list("booking_item_unit__booking_item__booking_id", flat=True)
        )

        phase = request.query_params.get("phase")
        if phase not in PHASES:
            phase = None
        # Phase depends on unit counts, so narrow cheaply by status first.
        if phase == "checked_in":
            qs = qs.filter(status__in=["returned", "returned_incomplete"])
        elif phase:
            qs = qs.exclude(status__in=["returned", "returned_incomplete"])

        results = []
        for b in qs.order_by("pickup_date", "booking_id"):
            counts = _unit_counts(b)
            if phase and _phase(b, counts) != phase:
                continue
            if len(results) >= 200:
                break
            results.append(
                {
                    "booking_id": b.booking_id,
                    "booking_title": b.booking_title,
                    "client_name": _client_name(b),
                    "contact_name": b.contact_name,
                    "contact_phone": b.contact_phone,
                    "pickup_date": b.pickup_date,
                    "return_date": b.return_date,
                    "status": b.status,
                    "delivery_mode": b.delivery_mode,
                    "items": [
                        {
                            "product_name": i.product.name if i.product else "",
                            "unit_names": [
                                bu.product_unit.name or bu.product_unit.serial_number
                                for bu in i.units.all()
                                if bu.product_unit
                                and (
                                    bu.product_unit.name
                                    or bu.product_unit.serial_number
                                )
                            ],
                            "quantity": i.quantity_booked,
                        }
                        for i in b.items.all()
                    ],
                    "counts": counts,
                    "has_open_issues": b.booking_id in open_flags,
                    "days_late": _days_late(b),
                }
            )
        # Late returns first, most late at the top (issue 77).
        results.sort(key=lambda r: -r["days_late"])
        return Response(results)


class ValidationBookingDetailView(APIView):
    """What was booked, unit by unit: its kit, what can be done now, and
    every check out / check in so far."""

    permission_classes = [permissions.IsAuthenticated, CanUseValidator]

    def get(self, request, pk):
        user = request.user
        checks = HandoverCheck.objects.select_related(
            "performed_by",
            "resolved_by",
            "booking_item_unit__booking_item",
            "booking_item_unit__product_unit__product",
        ).prefetch_related("lines")
        booking = get_object_or_404(
            _base_queryset(user).prefetch_related(
                "items__product",
                "items__parent_item__product",
                Prefetch(
                    "items__units",
                    queryset=BookingItemUnit.objects.select_related(
                        "product_unit"
                    ).prefetch_related(
                        "product_unit__accessories",
                        Prefetch("handover_checks", queryset=checks),
                    ),
                ),
            ),
            pk=pk,
        )
        can_go_out = booking.status in CHECK_OUT_STATUSES

        items = []
        # Each accessory right after the item it goes out with.
        ordered_items = sorted(
            booking.items.all(),
            key=lambda i: (
                i.parent_item_id or i.booking_item_id,
                i.parent_item_id is not None,
                i.booking_item_id,
            ),
        )
        for item in ordered_items:
            units = []
            for bu in item.units.all():
                pu = bu.product_unit
                returned = bu.quantity_returned_good + bu.quantity_returned_damaged
                still_to_go = bu.quantity - bu.quantity_picked_up
                blocked = (
                    check_out_problem(pu, bu, still_to_go)
                    if can_go_out and still_to_go > 0
                    else None
                )
                units.append(
                    {
                        "booking_item_unit_id": bu.booking_item_unit_id,
                        "serial_number": pu.serial_number,
                        "unit_name": pu.name,
                        "unit_type": pu.unit_type,
                        "stock_location": pu.stock_location,
                        "quantity": bu.quantity,
                        "quantity_checked_out": bu.quantity_picked_up,
                        "quantity_checked_in": returned,
                        "status": bu.status,
                        "accessories": [
                            {
                                "kind": a.kind,
                                "name": a.name,
                                "quantity": a.quantity,
                                "description": a.description,
                                "is_critical": a.is_critical,
                            }
                            for a in pu.accessories.all()
                            if a.is_active
                        ],
                        "can_check_out": can_go_out
                        and bu.quantity_picked_up < bu.quantity
                        and not blocked,
                        # Why it can't go out (still out elsewhere, damaged).
                        "check_out_blocked": blocked,
                        "can_check_in": bu.quantity_picked_up > returned,
                        # Oldest first.
                        "checks": HandoverCheckSerializer(
                            sorted(
                                bu.handover_checks.all(),
                                key=lambda c: c.performed_at,
                            ),
                            many=True,
                        ).data,
                    }
                )
            assigned_qty = sum(u["quantity"] for u in units)
            available_units = []
            if assigned_qty < item.quantity_booked and item.product:
                assigned_unit_ids = {bu.product_unit_id for bu in item.units.all()}
                if booking.pickup_date and booking.return_date:
                    avail_qs = item.product.get_available_units(
                        booking.pickup_date,
                        booking.return_date,
                        exclude_booking_id=booking.booking_id,
                    )
                else:
                    avail_qs = item.product.units.exclude(status="damaged")
                for pu in avail_qs:
                    if pu.product_unit_id in assigned_unit_ids:
                        continue
                    avail_qty = getattr(
                        pu,
                        "temp_available_qty",
                        pu.quantity_available if pu.unit_type == "bulk" else 1,
                    )
                    if avail_qty <= 0:
                        continue
                    available_units.append(
                        {
                            "product_unit_id": pu.product_unit_id,
                            "unit_name": pu.name,
                            "serial_number": pu.serial_number,
                            "unit_type": pu.unit_type,
                            "stock_location": pu.stock_location,
                            "available_quantity": avail_qty,
                        }
                    )

            items.append(
                {
                    "booking_item_id": item.booking_item_id,
                    "product_id": item.product_id,
                    "product_name": item.product.name if item.product else "",
                    # Set when this item goes out with another booked item.
                    "accessory_for": (
                        item.parent_item.product.name if item.parent_item_id else None
                    ),
                    "quantity": item.quantity_booked,
                    "units": units,
                    "available_units": available_units,
                }
            )

        return Response(
            {
                "booking_id": booking.booking_id,
                "booking_title": booking.booking_title,
                "status": booking.status,
                # Asked at the first check in (after use / cancelled).
                "return_reason": booking.return_reason,
                "cancel_reason": booking.cancel_reason,
                "client_name": _client_name(booking),
                "contact_name": booking.contact_name,
                "contact_phone": booking.contact_phone,
                "pickup_date": booking.pickup_date,
                "return_date": booking.return_date,
                "delivery_mode": booking.delivery_mode,
                "event_location": booking.event_location,
                "address": booking.address,
                "city": booking.city,
                "note_for_org": booking.note_for_org,
                "counts": _unit_counts(booking),
                # What still has to go out (shown once anything is out).
                "not_checked_out": _not_out(booking),
                "items": items,
            }
        )


class ValidationLookupView(APIView):
    """
    GET ?code=<serial or bulk code>

    Which open bookings a scanned unit belongs to, so the validator can jump
    straight to the right booking and unit. Lists only lines that can be
    checked out or checked in right now: units already out first (they're
    coming back), then by pickup date.
    """

    permission_classes = [permissions.IsAuthenticated, CanUseValidator]

    def get(self, request):
        user = request.user
        code = (request.query_params.get("code") or "").strip()
        if not code:
            return Response({"error": "Scan or enter a code."}, status=400)
        if not user.organization_id:
            return Response({"error": "No organization."}, status=400)

        # Scanning inside one booking only looks at that booking.
        only_booking = request.query_params.get("booking")
        units = list(
            ProductUnit.objects.filter(
                product__organization_id=user.organization_id,
                serial_number__iexact=code,
            ).select_related("product")
        )
        if not units:
            # No such code: treat it as a name and list what's due out or
            # back that matches, so staff can pick the right piece.
            choices = _name_search(user, code, only_booking)
            if choices:
                return Response({"search": code, "choices": choices})
            return Response(
                {"error": f'Nothing called or coded "{code}" is due out or back.'},
                status=404,
            )
        unit = units[0]

        lines = BookingItemUnit.objects.filter(
            product_unit=unit,
            booking_item__booking__organization_id=user.organization_id,
            booking_item__booking__status__in=VISIBLE_STATUSES,
        )
        if only_booking and only_booking.isdigit():
            lines = lines.filter(booking_item__booking_id=int(only_booking))
        lines = lines.select_related("booking_item__booking__client").order_by(
            "booking_item__booking__pickup_date"
        )
        matches = []
        for bu in lines:
            booking = bu.booking_item.booking
            returned = bu.quantity_returned_good + bu.quantity_returned_damaged
            can_out = (
                booking.status in CHECK_OUT_STATUSES
                and bu.quantity_picked_up < bu.quantity
            )
            can_in = bu.quantity_picked_up > returned
            if not (can_out or can_in):
                continue
            matches.append(
                {
                    "booking_id": booking.booking_id,
                    "booking_item_unit_id": bu.booking_item_unit_id,
                    "booking_title": booking.booking_title,
                    "client_name": _client_name(booking),
                    "pickup_date": booking.pickup_date,
                    "return_date": booking.return_date,
                    "can_check_out": can_out,
                    "can_check_in": can_in,
                    # Only one thing to do: the app opens it directly.
                    "mode": (
                        "check_in"
                        if can_in and not can_out
                        else "check_out" if can_out and not can_in else None
                    ),
                }
            )
        matches.sort(key=lambda m: not m["can_check_in"])  # stable: keeps date order

        return Response(
            {
                "serial_number": unit.serial_number,
                "product_name": unit.product.name,
                "unit_name": unit.name,
                "unit_type": unit.unit_type,
                "matches": matches,
            }
        )


class ValidationAssignUnitView(APIView):
    """Assign a physical ProductUnit to a BookingItem right from the validator."""

    permission_classes = [permissions.IsAuthenticated, CanUseValidator]

    def post(self, request, pk):
        user = request.user
        booking = get_object_or_404(_base_queryset(user), pk=pk)
        booking_item_id = request.data.get("booking_item_id")
        product_unit_id = request.data.get("product_unit_id")
        if not booking_item_id or not product_unit_id:
            return Response(
                {"error": "booking_item_id and product_unit_id are required."},
                status=400,
            )

        from .models import BookingItem

        item = get_object_or_404(BookingItem, pk=booking_item_id, booking=booking)
        unit = get_object_or_404(
            ProductUnit,
            pk=product_unit_id,
            product=item.product,
            product__organization_id=user.organization_id,
        )

        if item.units.filter(product_unit=unit).exists():
            return Response(
                {"error": "This unit is already assigned to this booking item."},
                status=400,
            )

        assigned_qty = sum(u.quantity for u in item.units.all())
        remaining = max(0, item.quantity_booked - assigned_qty)
        if remaining <= 0:
            return Response(
                {"error": "All requested units for this item are already assigned."},
                status=400,
            )

        if unit.unit_type == "bulk":
            try:
                requested = int(request.data.get("quantity") or remaining)
            except (TypeError, ValueError):
                requested = remaining
            qty = max(1, min(requested, remaining))
        else:
            qty = 1

        bu = BookingItemUnit.objects.create(
            booking_item=item,
            product_unit=unit,
            organization=booking.organization,
            quantity=qty,
            pickup_date=booking.pickup_date,
            return_date=booking.return_date,
        )
        # Fix list 21: say so when this unit can't cover it for these dates.
        short = 0
        if booking.pickup_date and booking.return_date:
            available, _ = unit.product.unit_availability(
                booking.pickup_date,
                booking.return_date,
                exclude_booking_id=booking.pk,
            )
            free = next(
                (
                    getattr(u, "temp_available_qty", 0)
                    for u in available
                    if u.pk == unit.pk
                ),
                0,
            )
            short = max(0, qty - free)
        still_needed = max(0, item.quantity_booked - assigned_qty - qty)
        return Response(
            {
                "booking_item_unit_id": bu.booking_item_unit_id,
                "quantity": bu.quantity,
                "short": short,
                "still_needed": still_needed,
                "message": (
                    f"Assigned, but only {qty - short} of {qty} are free for "
                    "these dates."
                    if short
                    else (
                        f"Unit assigned. {still_needed} more still to assign."
                        if still_needed
                        else "Unit assigned to booking."
                    )
                ),
            },
            status=201,
        )
