"""How a store request becomes a booking.

    request  --owner accepts-->  accepted (items held)  --customer agrees-->
    reserved (invoice made, counts as revenue and a free booking)
    --deposit paid-->  confirmed ("Booked")

A request can also end as declined, expired or cancelled; none of those
hold items, count as revenue, or use a free booking. Owners' own bookings
made in the app skip all of this and are booked straight away.

The customer has no account: everything happens on a private page reached
by a long random link (Booking.public_token). NeoOps shows refunds; it never
moves money.

Time limits are in STORE_FLOW below; a project can override any of them with
a STORE_FLOW dict in Django settings.
"""

import secrets
from datetime import datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from loguru import logger

ZERO = Decimal("0")

STORE_FLOW = {
    # Hours the owner has to answer a request, and the customer to agree.
    "owner_hours": 24,
    "customer_hours": 24,
    # When the hire starts within this many days, both limits are shorter.
    "short_notice_days": 3,
    "short_notice_hours": 4,
    # A time limit never runs out at night: one that would end between
    # quiet_from and quiet_until (local time) moves to quiet_until.
    "quiet_from": 20,
    "quiet_until": 8,
    # Hours the customer has to pay the deposit after agreeing (or until
    # pickup, if that's sooner).
    "deposit_hours": 24,
    # Working days the owner has to settle a late cancellation before the
    # customer is shown a full refund.
    "settle_working_days": 2,
    # Remind whoever has to act at these points (fractions of the time left).
    "reminder_hours_before": 2,
}

# Reasons offered when the owner declines.
DECLINE_REASONS = [
    "Not available that day",
    "Some items are already booked",
    "We can't deliver to that address",
    "Other",
]
FAMILY_EMERGENCY = "A death or hospital stay"

PRE_BOOKING = ("request", "accepted", "declined", "expired")
ENDED = ("declined", "expired", "cancelled")


class FlowError(Exception):
    """A step that can't be taken now, with a message for the person."""


def conf(key):
    return {**STORE_FLOW, **getattr(settings, "STORE_FLOW", {})}[key]


def agreement_enabled():
    """The agreement page is built but stays off until the lawyer-checked
    wording arrives (BOOKING_AGREEMENT_ENABLED=True turns it on)."""
    return bool(getattr(settings, "BOOKING_AGREEMENT_ENABLED", False))


def online_payments_enabled(booking):
    """Paying on the store stays off until each vendor has their own payout
    account: today the money would land in NeoOps's Paystack account."""
    store = getattr(booking.organization, "booking_settings", None)
    return bool(
        getattr(settings, "STORE_ONLINE_PAYMENTS", False)
        and store is not None
        and store.online_payments_enabled
    )


# ------------------------------------------------------------------ time


def _local(org, dt):
    return timezone.localtime(dt, org.tzinfo)


def _out_of_quiet_hours(org, dt):
    """Move a moment that falls at night to the next morning."""
    local = _local(org, dt)
    start, until = conf("quiet_from"), conf("quiet_until")
    if local.hour >= start:
        day = local.date() + timedelta(days=1)
    elif local.hour < until:
        day = local.date()
    else:
        return dt
    return datetime.combine(day, time(until), tzinfo=org.tzinfo)


def is_quiet_hours(org, now=None):
    local = _local(org, now or timezone.now())
    return local.hour >= conf("quiet_from") or local.hour < conf("quiet_until")


def hire_start(booking):
    return booking.pickup_date or booking.setup_date


def is_short_notice(booking, now=None):
    start = hire_start(booking)
    now = now or timezone.now()
    return bool(start) and start - now < timedelta(days=conf("short_notice_days"))


def deadline(booking, who, now=None):
    """When the owner (who="owner") or customer must answer by."""
    now = now or timezone.now()
    hours = (
        conf("short_notice_hours")
        if is_short_notice(booking, now)
        else conf(f"{who}_hours")
    )
    return _out_of_quiet_hours(booking.organization, now + timedelta(hours=hours))


def add_working_days(org, start, days):
    local = _local(org, start)
    d = local
    while days > 0:
        d += timedelta(days=1)
        if d.weekday() < 5:
            days -= 1
    return d


def hire_has_started(booking, now=None):
    start = hire_start(booking)
    return bool(start) and start <= (now or timezone.now())


# ------------------------------------------------------------- holding


def clashes(booking):
    """Why the items can't be held for these dates ([] when they can)."""
    start, end = booking.pickup_date, booking.return_date
    if not start or not end:
        return ["Add the pickup and return dates first."]
    problems = []
    for item in booking.items.select_related("product"):
        if item.parent_item_id:
            continue
        free = item.product.get_availability(start, end, exclude_booking_id=booking.pk)
        if item.quantity_booked > free:
            problems.append(
                f"{item.product.name}: {item.quantity_booked} asked for, "
                f"{free} free on those dates."
            )
    return problems


def other_requests_for_same_items(booking):
    """Other open requests asking for the same products on overlapping
    dates, so the owner sees both. The first one accepted holds them."""
    from .models import Booking

    start, end = booking.pickup_date, booking.return_date
    if not start or not end:
        return []
    product_ids = list(booking.items.values_list("product_id", flat=True))
    return list(
        Booking.objects.filter(
            organization=booking.organization,
            status="request",
            items__product_id__in=product_ids,
            pickup_date__lte=end,
            return_date__gte=start,
        )
        .exclude(pk=booking.pk)
        .distinct()
        .values_list("booking_id", flat=True)
    )


# ------------------------------------------------------------ the steps


def new_token():
    return secrets.token_urlsafe(32)


def start_request(booking):
    """A customer just sent a store request."""
    booking.source = "store"
    booking.public_token = booking.public_token or new_token()
    booking.status = "request"
    booking.waiting_on = "owner"
    booking.respond_by = deadline(booking, "owner")
    booking.save(
        update_fields=["source", "public_token", "status", "waiting_on", "respond_by"]
    )
    notify_owner(booking, "new_request")
    notify_customer(booking, "requested")


def _can_answer_late(booking, from_status):
    return (
        booking.status == "expired"
        and booking.expired_from == from_status
        and not hire_has_started(booking)
    )


@transaction.atomic
def accept(booking, user=None, note=""):
    if not (booking.status == "request" or _can_answer_late(booking, "request")):
        raise FlowError("Only a new request can be accepted.")
    if hire_has_started(booking):
        raise FlowError("The hire date has passed.")
    problems = clashes(booking)
    if problems:
        raise FlowError(
            "These items are already taken on those dates. Change the dates, "
            "items or quantity first. " + " ".join(problems)
        )
    now = timezone.now()
    booking.status = "accepted"
    booking.accepted_at = now
    booking.expired_from = ""
    booking.owner_note = note or booking.owner_note
    booking.waiting_on = "customer"
    booking.respond_by = deadline(booking, "customer", now)
    booking.reminders_sent = []
    booking.updated_by = user
    booking.save()
    notify_customer(booking, "accepted")


@transaction.atomic
def decline(booking, reason, user=None):
    if booking.status not in ("request", "accepted", "expired"):
        raise FlowError("This booking can't be declined now.")
    booking.status = "declined"
    booking.decline_reason = (reason or "Not available").strip()[:255]
    booking.waiting_on = ""
    booking.respond_by = None
    booking.updated_by = user
    booking.save()
    notify_customer(booking, "declined")


def terms_fingerprint(booking):
    """What the customer agreed to: if any of this changes they must agree
    again."""
    lines = sorted(
        (i.product_id, i.quantity_booked, str(i.unit_price), str(i.total_price))
        for i in booking.items.all()
    )
    return repr(
        (
            str(booking.pickup_date),
            str(booking.return_date),
            str(booking.total_amount),
            str(booking.discount_amount),
            str(booking.discount_percentage),
            lines,
        )
    )


def agreement_text(booking):
    """The exact wording shown to the customer (saved when they agree)."""
    from .agreement import agreement_document

    return agreement_document(booking)


@transaction.atomic
def customer_agree(booking, name, ticks, meta=None):
    """The customer said yes. From here the booking counts."""
    if booking.status != "accepted" and not _can_answer_late(booking, "accepted"):
        raise FlowError("This booking isn't waiting for you to agree.")
    if hire_has_started(booking):
        raise FlowError("The hire date has passed.")
    if booking.status == "expired":
        problems = clashes(booking)
        if problems:
            raise FlowError(
                "Sorry, some of these items have been booked by someone else "
                "since. Please pick other dates. " + " ".join(problems)
            )
    name = (name or "").strip()
    if len(name) < 2:
        raise FlowError("Please type your full name.")
    needed = ["rules", "agree"] if agreement_enabled() else ["agree"]
    missing = [t for t in needed if not ticks.get(t)]
    if missing:
        raise FlowError("Please tick the boxes to agree.")

    now = timezone.now()
    booking.agreement = {
        "name": name,
        "ticks": {t: True for t in needed},
        "agreed_at": now.isoformat(),
        "ip": (meta or {}).get("ip", ""),
        "device": (meta or {}).get("device", "")[:300],
        "email": booking.client.email if booking.client else "",
        "phone": booking.contact_phone or "",
        "wording": agreement_text(booking) if agreement_enabled() else "",
        "terms": terms_fingerprint(booking),
    }
    booking.agreed_at = now
    booking.counted_at = booking.counted_at or now
    booking.expired_from = ""
    store = getattr(booking.organization, "booking_settings", None)
    percent = store.deposit_percent if store is not None else 100
    booking.deposit_due = deposit_for(booking.total_amount, percent)
    start = hire_start(booking)
    pay_by = now + timedelta(hours=conf("deposit_hours"))
    booking.deposit_due_by = min(pay_by, start) if start and start > now else pay_by
    booking.status = "reserved"
    booking.waiting_on = "customer"
    booking.respond_by = None
    booking.save()
    make_invoice(booking)
    if agreement_enabled():
        send_agreement_pdf(booking)
    # No deposit asked for: booked straight away.
    from payment import ledger

    if booking.deposit_due <= 0 or ledger.booking_paid(booking) >= booking.deposit_due:
        _booked(booking)
    else:
        notify_customer(booking, "reserved")
    notify_owner(booking, "agreed")


def send_agreement_pdf(booking):
    """Both sides get the signed agreement as a PDF."""
    from notification.services import EmailService

    from .agreement import agreement_pdf

    try:
        pdf = agreement_pdf(booking).getvalue()
    except Exception as e:
        logger.error(f"Agreement PDF for booking {booking.booking_id}: {e}")
        return
    name = f"agreement_{booking.booking_id}.pdf"
    org = booking.organization
    to = [
        booking.client.email if booking.client_id and booking.client else "",
        org.email or (org.created_by.email if org.created_by_id else ""),
    ]
    for address in filter(None, dict.fromkeys(to)):
        try:
            EmailService.send(
                address,
                f"Signed booking agreement #{booking.booking_id}",
                "The signed booking agreement is attached.",
                "<p>The signed booking agreement is attached.</p>",
                attachments=[{"filename": name, "content": pdf}],
            )
        except Exception as e:
            logger.error(f"Agreement email for booking {booking.booking_id}: {e}")


def deposit_for(total, percent):
    percent = max(0, min(100, int(percent if percent is not None else 100)))
    amount = Decimal(total or 0) * Decimal(percent) / Decimal(100)
    return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _booked(booking):
    booking.status = "confirmed"
    booking.waiting_on = ""
    booking.save(update_fields=["status", "waiting_on"])
    notify_customer(booking, "booked")


def on_payment(booking):
    """Called after the booking's payments change (payment/ledger.py)."""
    if booking.status != "reserved" or booking.deposit_due is None:
        return
    from payment import ledger

    if ledger.booking_paid(booking) >= booking.deposit_due:
        _booked(booking)
        notify_owner(booking, "deposit_paid")


def check_terms_changed(booking):
    """The owner changed price, items or dates after the customer agreed:
    the customer must agree again (their booking stays held meanwhile)."""
    if booking.source != "store" or booking.status != "reserved":
        return False
    agreed = (booking.agreement or {}).get("terms")
    if not agreed or agreed == terms_fingerprint(booking):
        return False
    booking.status = "accepted"
    booking.waiting_on = "customer"
    booking.respond_by = deadline(booking, "customer")
    booking.reminders_sent = []
    booking.save(update_fields=["status", "waiting_on", "respond_by", "reminders_sent"])
    notify_customer(booking, "changed")
    return True


@transaction.atomic
def customer_says_no(booking, reason="I no longer need this"):
    """ "No, thanks" on an offer, or "I no longer need this" on a request."""
    if booking.status not in ("request", "accepted", "expired"):
        raise FlowError("This booking can't be closed here. Use Cancel instead.")
    booking.status = "cancelled"
    booking.cancelled_by = "customer"
    booking.cancel_reason = reason[:255]
    booking.cancelled_at = timezone.now()
    booking.waiting_on = ""
    booking.respond_by = None
    booking.save()
    notify_owner(booking, "customer_no")


def refund_rule(booking, by, reason, now=None):
    """(refund state, refund due or None) when a booking is cancelled."""
    from payment import ledger

    now = now or timezone.now()
    paid = ledger.booking_paid(booking)
    if paid <= 0:
        return "", None
    if by == "owner" or reason == FAMILY_EMERGENCY:
        return "due", paid
    store = getattr(booking.organization, "booking_settings", None)
    free_days = store.free_cancel_days if store is not None else 7
    start = hire_start(booking)
    if start and now <= start - timedelta(days=free_days):
        return "due", paid
    # Late cancellation: the owner may keep what it really cost them, up to
    # the deposit, and must say how; until then nothing is decided.
    return "settling", None


PICKED_UP_CANT_CANCEL = (
    "Items on this booking have been picked up, so it can't be cancelled. "
    'Check them in and choose "Booking cancelled" as the reason: the '
    "booking is then marked cancelled and its invoice can be refunded."
)


def was_picked_up(booking):
    """True once anything on the booking has gone out, even if it is back."""
    from .models import BookingItemUnit

    return booking.status in ("picked_up", "returned", "returned_incomplete") or (
        BookingItemUnit.objects.filter(
            booking_item__booking=booking, quantity_picked_up__gt=0
        ).exists()
    )


@transaction.atomic
def cancel(booking, by, reason, user=None):
    """Cancel a reserved or booked booking (owner or customer)."""
    if booking.status in ("request", "accepted", "expired") and by == "customer":
        return customer_says_no(booking, reason or "I no longer need this")
    if was_picked_up(booking):
        raise FlowError(PICKED_UP_CANT_CANCEL)
    if booking.status in ENDED:
        raise FlowError("This booking has already ended.")
    now = timezone.now()
    state, due = refund_rule(booking, by, reason, now)
    booking.status = "cancelled"
    booking.cancelled_by = by
    booking.cancel_reason = (reason or "").strip()[:255]
    booking.cancelled_at = now
    booking.refund_state = state
    booking.refund_due = due
    booking.waiting_on = "owner" if state == "settling" else ""
    booking.settle_by = (
        add_working_days(booking.organization, now, conf("settle_working_days"))
        if state == "settling"
        else None
    )
    booking.respond_by = None
    if user is not None:
        booking.updated_by = user
    booking.save()
    close_unpaid_invoice(booking)
    notify_customer(booking, "cancelled")
    if by == "customer":
        notify_owner(booking, "customer_cancelled")


def settle(booking, lines, user=None):
    """The owner lists what a late cancellation really cost them. They keep
    that, never more than the deposit paid; the rest is refunded."""
    from payment import ledger

    if booking.refund_state != "settling":
        raise FlowError("There's nothing to settle on this booking.")
    clean = []
    for line in lines or []:
        label = str(line.get("label", "")).strip()[:120]
        try:
            amount = Decimal(str(line.get("amount", "0")))
        except Exception:
            raise FlowError("Each cost needs an amount.")
        if not label or amount <= 0:
            raise FlowError("Each cost needs a short description and an amount.")
        clean.append({"label": label, "amount": str(amount)})
    paid = ledger.booking_paid(booking)
    cap = min(paid, booking.deposit_due or ZERO)
    kept = min(sum((Decimal(c["amount"]) for c in clean), ZERO), cap)
    booking.cancellation_costs = clean
    booking.refund_due = paid - kept
    booking.refund_state = "due" if booking.refund_due > 0 else ""
    booking.waiting_on = ""
    booking.settle_by = None
    if user is not None:
        booking.updated_by = user
    booking.save()
    notify_customer(booking, "settled")


def record_refund_credit(booking, amount, user=None, when=None):
    """The money given back on a cancelled booking, as a credit note already
    marked refunded, so it comes off revenue and cash collected (fix list 7).
    Only up to what is still held on the invoice. Returns the note or None."""
    from decimal import Decimal

    from payment import ledger
    from payment.models import CreditNote

    invoice = ledger.main_invoice(booking)
    if invoice is None or not amount:
        return None
    amount = min(Decimal(amount), Decimal(invoice.refundable))
    if amount <= 0:
        return None
    return CreditNote.objects.create(
        invoice=invoice,
        organization=invoice.organization,
        amount=amount,
        reason=f"Refund: {booking.cancel_reason or 'booking cancelled'}"[:255],
        refunded=True,
        issue_date=when or timezone.now(),
        created_by=user,
    )


def mark_refund_paid(booking, user=None):
    if booking.refund_state != "due":
        raise FlowError("No refund is due on this booking.")
    booking.refund_state = "paid"
    if user is not None:
        booking.updated_by = user
    booking.save(update_fields=["refund_state", "updated_by"])
    record_refund_credit(booking, booking.refund_due, user)
    notify_customer(booking, "refund_paid")


def deposit_overdue(booking, now=None):
    return (
        booking.status == "reserved"
        and booking.deposit_due_by is not None
        and booking.deposit_due_by < (now or timezone.now())
    )


def give_more_time(booking, hours=24, user=None):
    if booking.status != "reserved":
        raise FlowError("Only a booking waiting for its deposit can get more time.")
    booking.deposit_due_by = _out_of_quiet_hours(
        booking.organization, timezone.now() + timedelta(hours=hours)
    )
    if user is not None:
        booking.updated_by = user
    booking.save(update_fields=["deposit_due_by", "updated_by"])
    notify_customer(booking, "more_time")


def release(booking, user=None):
    """Deposit never came: free the items. (Never done automatically.)"""
    if booking.status != "reserved":
        raise FlowError("Only a booking waiting for its deposit can be released.")
    cancel(booking, "owner", "The deposit wasn't paid in time", user=user)


# ------------------------------------------------------------- invoices


def make_invoice(booking):
    """The store booking's invoice, made when the customer agrees."""
    from payment.models import Invoice
    from payment.signals import booking_invoice_defaults, sync_booking_items_to_invoice

    invoice = booking.invoices.exclude(status="cancelled").first()
    if invoice is None:
        invoice = Invoice.objects.create(
            booking=booking,
            organization=booking.organization,
            **booking_invoice_defaults(booking),
        )
    sync_booking_items_to_invoice(booking)
    return invoice


def close_unpaid_invoice(booking):
    """A cancelled booking's invoice is cancelled too, unless money came in
    (then it stays, so the refund can be seen against it)."""
    from payment import ledger

    from decimal import Decimal

    from payment.models import CreditNote

    for invoice in booking.invoices.exclude(status="cancelled"):
        paid = ledger.invoice_paid(invoice)
        if paid <= 0:
            invoice.status = "cancelled"
            invoice.save(update_fields=["status"])
            continue
        # Part paid: the balance will never be charged, so it isn't revenue
        # (fix list 7). Only the money in hand (less any refund) counts.
        held = Decimal(paid) - Decimal(invoice.refunded or 0)
        rest = Decimal(invoice.net_total) - max(Decimal("0"), held)
        if rest > 0:
            CreditNote.objects.create(
                invoice=invoice,
                organization=invoice.organization,
                amount=rest,
                reason="Booking cancelled: balance not charged",
                issue_date=booking.cancelled_at or timezone.now(),
            )


# ------------------------------------------------- expiry and reminders


def sweep(organization=None, now=None):
    """Run the clock: expire unanswered requests and offers, remind people,
    and decide unsettled cancellations. Safe to call often; it runs when
    bookings are listed, when a customer opens their page, and from cron."""
    from .models import Booking

    now = now or timezone.now()
    qs = Booking.objects.filter(source="store").select_related("organization", "client")
    if organization is not None:
        qs = qs.filter(organization=organization)

    for b in qs.filter(status__in=("request", "accepted"), respond_by__lt=now):
        with transaction.atomic():
            b.expired_from = b.status
            b.status = "expired"
            b.waiting_on = ""
            b.save(update_fields=["expired_from", "status", "waiting_on"])
        notify_customer(
            b, "expired_owner" if b.expired_from == "request" else "expired_customer"
        )
        notify_owner(b, "expired")

    for b in qs.filter(status__in=("request", "accepted"), respond_by__gte=now):
        _maybe_remind(b, now)

    for b in qs.filter(refund_state="settling", settle_by__lt=now):
        from payment import ledger

        b.refund_due = ledger.booking_paid(b)
        b.refund_state = "due"
        b.waiting_on = ""
        b.save(update_fields=["refund_due", "refund_state", "waiting_on"])
        notify_customer(b, "settled")


def _maybe_remind(booking, now):
    if is_quiet_hours(booking.organization, now):
        return  # night reminders wait for the morning
    left = booking.respond_by - now
    sent = list(booking.reminders_sent or [])
    window = timedelta(
        hours=(
            conf("short_notice_hours")
            if is_short_notice(booking, booking.accepted_at or booking.created_at)
            else conf(f"{booking.waiting_on or 'owner'}_hours")
        )
    )
    due = None
    if left <= timedelta(hours=conf("reminder_hours_before")) and "last" not in sent:
        due = "last"
    elif left <= window / 2 and "half" not in sent and "last" not in sent:
        due = "half"
    if not due:
        return
    sent.append(due)
    booking.reminders_sent = sent
    booking.save(update_fields=["reminders_sent"])
    if booking.waiting_on == "owner":
        notify_owner(booking, "reminder")
    else:
        notify_customer(booking, "reminder")


# ------------------------------------------------------------- messages


def customer_link(booking):
    return f"{settings.FRONTEND_URL}/b/{booking.public_token}"


def money(booking, value):
    cur = booking.organization.currency
    symbol = cur.symbol if cur else ""
    return f"{symbol}{Decimal(value or 0):,.2f}"


def when(booking, dt):
    if not dt:
        return ""
    return (
        _local(booking.organization, dt)
        .strftime("%a %d %b, %I:%M %p")
        .replace(" 0", " ")
    )


def customer_message(booking, event):
    """(subject, one-paragraph message) for the customer."""
    from public_api.serializers import store_name

    shop = store_name(booking.organization)
    ref = f"#{booking.booking_id}"
    by = when(booking, booking.respond_by)
    messages = {
        "requested": (
            f"Request {ref} sent to {shop}",
            f"{shop} will reply by {by}. You won't pay anything until they accept.",
        ),
        "accepted": (
            f"{shop} accepted your request {ref}",
            f"Good news: {shop} can do it. Please open your booking and agree by "
            f"{by} to keep the items.",
        ),
        "changed": (
            f"{shop} changed your booking {ref}",
            f"{shop} changed the price, items or dates. Please check and agree "
            f"again by {by}.",
        ),
        "declined": (
            f"{shop} can't take request {ref}",
            f"Sorry, {shop} can't do this booking: {booking.decline_reason}. "
            "You can pick another date on their store.",
        ),
        "reserved": (
            f"Booking {ref} reserved with {shop}",
            f"Thank you. Your booking is reserved. It is confirmed once the deposit "
            f"of {money(booking, booking.deposit_due)} is received, by "
            f"{when(booking, booking.deposit_due_by)}. Payment details are on your "
            "booking page.",
        ),
        "booked": (
            f"Booking {ref} confirmed with {shop}",
            f"Your booking with {shop} is confirmed. Your invoice is on your "
            "booking page.",
        ),
        "more_time": (
            f"More time to pay for booking {ref}",
            f"{shop} gave you until {when(booking, booking.deposit_due_by)} to pay "
            "the deposit.",
        ),
        "expired_owner": (
            f"{shop} hasn't replied to request {ref} yet",
            f"{shop} hasn't replied yet. You can call or WhatsApp them, pick "
            "another date, or tell them you no longer need it.",
        ),
        "expired_customer": (
            f"Your offer from {shop} has run out ({ref})",
            "The time to agree ran out and the items were released. You can "
            "still agree on your booking page if they're free.",
        ),
        "cancelled": (
            f"Booking {ref} cancelled",
            _cancel_sentence(booking),
        ),
        "settled": (
            f"Refund for booking {ref}",
            f"Refund due to you: {money(booking, booking.refund_due)}. Details "
            "are on your booking page.",
        ),
        "refund_paid": (
            f"Refund paid for booking {ref}",
            f"{shop} marked your refund of {money(booking, booking.refund_due)} "
            "as paid.",
        ),
        "reminder": (
            f"Reminder: booking {ref} is waiting for you",
            f"Please agree to your booking with {shop} by {by}, or the items will "
            "be released.",
        ),
    }
    return messages[event]


def _cancel_sentence(booking):
    who = "You" if booking.cancelled_by == "customer" else "The business"
    text = f"{who} cancelled this booking"
    if booking.cancel_reason:
        text += f": {booking.cancel_reason}"
    text += "."
    if booking.refund_state == "due":
        text += f" Refund due to you: {money(booking, booking.refund_due)}."
    elif booking.refund_state == "settling":
        text += (
            " The business has 2 working days to show any costs it keeps, "
            "never more than your deposit. After that you get everything back."
        )
    return text


def whatsapp_text(booking, event=None):
    """The message the owner can send on WhatsApp, with the link."""
    event = event or {
        "request": "requested",
        "accepted": "accepted",
        "reserved": "reserved",
        "confirmed": "booked",
        "declined": "declined",
        "expired": "expired_owner",
        "cancelled": "cancelled",
    }.get(booking.status, "requested")
    _subject, body = customer_message(booking, event)
    name = (booking.contact_name or "").split(" ")[0]
    hello = f"Hello {name}, " if name else "Hello, "
    return f"{hello}{body}\n\nYour booking: {customer_link(booking)}"


def whatsapp_url(booking, event=None):
    from urllib.parse import quote

    digits = "".join(ch for ch in (booking.contact_phone or "") if ch.isdigit())
    if digits.startswith("0") and len(digits) == 11:
        digits = "234" + digits[1:]  # Nigerian local number
    return f"https://wa.me/{digits}?text={quote(whatsapp_text(booking, event))}"


def notify_customer(booking, event):
    """Email the customer at every change, with their link. Never fails the
    step it follows."""
    email = booking.client.email if booking.client_id and booking.client else ""
    if not email or not booking.public_token:
        return False
    from notification.services import EmailService
    from public_api.serializers import store_name

    try:
        subject, body = customer_message(booking, event)
        link = customer_link(booking)
        shop = store_name(booking.organization)
        html = (
            '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;'
            'color:#0f172a">'
            f"<h2>{shop}</h2><p>{body}</p>"
            f'<p><a href="{link}" style="display:inline-block;background:#0f172a;'
            'color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">'
            "Open your booking</a></p>"
            '<p style="color:#64748b;font-size:13px">Keep this email: the button '
            "is your private link. Don't share it.</p>"
            f'<p style="color:#94a3b8;font-size:12px">Sent by NeoOps for {shop}.</p>'
            "</div>"
        )
        return EmailService.send(email, subject, f"{body}\n\n{link}", html)
    except Exception as e:
        logger.error(f"Customer email for booking {booking.booking_id}: {e}")
        return False


OWNER_MESSAGES = {
    "new_request": ("New store request", "{name} asked for a booking. Reply by {by}."),
    "agreed": ("Customer agreed", "{name} agreed to booking #{id}. It's reserved."),
    "deposit_paid": ("Deposit paid", "Booking #{id} is booked: the deposit is in."),
    "customer_no": ("Customer said no", "{name} closed booking #{id}: {reason}."),
    "customer_cancelled": (
        "Booking cancelled",
        "{name} cancelled booking #{id}: {reason}.",
    ),
    "expired": ("Request missed", "Booking #{id} ran out of time. See Missed."),
    "reminder": ("Request waiting", "{name}'s request is waiting. Reply by {by}."),
}


def owner_recipients(org):
    from users.permissions import user_can

    # Platform admins get no business's notices, even one they belong to.
    users = [
        u
        for u in org.users.filter(is_active=True, is_superuser=False)
        if user_can(u, "bookings")
    ]
    owner = org.created_by
    if owner and owner not in users and not owner.is_superuser:
        users.append(owner)
    return users


def notify_owner(booking, event):
    """Bell notice for everyone who handles bookings, and an email to the
    business for new requests and customer decisions."""
    from notification.models import Notification
    from notification.services import EmailService

    org = booking.organization
    title, template = OWNER_MESSAGES[event]
    message = template.format(
        name=booking.contact_name or "A customer",
        id=booking.booking_id,
        by=when(booking, booking.respond_by),
        reason=booking.cancel_reason or "no reason given",
    )
    if not (booking.client and booking.client.email) and event == "new_request":
        message += " They gave no email: send them the WhatsApp message."
    link = f"/bookings?booking={booking.booking_id}"
    try:
        Notification.objects.bulk_create(
            [
                Notification(
                    user=u,
                    organization=org,
                    title=title,
                    message=message,
                    link=link,
                )
                for u in owner_recipients(org)
            ]
        )
    except Exception as e:
        logger.error(f"Owner notice for booking {booking.booking_id}: {e}")
    if event in ("new_request", "agreed", "customer_no", "customer_cancelled"):
        to = org.email or (org.created_by.email if org.created_by_id else "")
        if to:
            try:
                url = f"{settings.FRONTEND_URL}{link}"
                EmailService.send(
                    to,
                    f"{title}: booking #{booking.booking_id}",
                    f"{message}\n\n{url}",
                    f'<p>{message}</p><p><a href="{url}">Open the booking</a></p>',
                )
            except Exception as e:
                logger.error(f"Owner email for booking {booking.booking_id}: {e}")
