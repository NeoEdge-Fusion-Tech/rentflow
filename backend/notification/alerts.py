"""Bell alerts for work that needs attention (issue 78).

Each alert goes out once per item and person (matched on its link), so the
bell doesn't fill up with repeats. `send_due_alerts` runs from the daily cron
and, at most once an hour per organization, when someone opens the bell.

Who gets what:
* late returns            -> people who handle bookings
* overdue client invoices -> people who may see money
* debts past their pay-by -> people who may see money
* tasks                   -> the person they're assigned to
"""

from decimal import Decimal

from django.core.cache import cache
from django.utils import timezone

from .models import Notification


def _people(org, module):
    from users.permissions import user_can

    # Platform admins get no business's alerts, even one they belong to.
    users = [
        u
        for u in org.users.filter(is_active=True, is_superuser=False)
        if user_can(u, module)
    ]
    owner = org.created_by
    if owner and owner not in users and owner.is_active and not owner.is_superuser:
        users.append(owner)
    return users


def _send(org, users, title, message, link):
    """Create the alert for whoever hasn't had this one (same link) yet."""
    if not users:
        return 0
    had = set(
        Notification.objects.filter(
            organization=org, link=link, user__in=users
        ).values_list("user_id", flat=True)
    )
    rows = [
        Notification(user=u, organization=org, title=title, message=message, link=link)
        for u in users
        if u.pk not in had
    ]
    Notification.objects.bulk_create(rows)
    return len(rows)


def _money(org, value):
    symbol = getattr(getattr(org, "currency", None), "symbol", "") or ""
    return f"{symbol}{Decimal(value):,.2f}"


def late_returns(org, now):
    from inventory.models import Booking

    staff = _people(org, "bookings")
    sent = 0
    for b in Booking.objects.filter(
        organization=org, status="picked_up", return_date__lt=now
    ).select_related("client"):
        who = (
            (
                b.client.business_name
                or f"{b.client.first_name or ''} {b.client.last_name or ''}".strip()
                if b.client
                else ""
            )
            or b.contact_name
            or "the client"
        )
        sent += _send(
            org,
            staff,
            f"Booking #{b.booking_id} is late back",
            f"{who} should have returned it on "
            f"{timezone.localtime(b.return_date):%d %b}. Call them, or check it "
            "in on the Validator when it's back.",
            f"/bookings?booking={b.booking_id}",
        )
    return sent


def overdue_invoices(org, today):
    from payment.models import Invoice

    money_people = _people(org, "reports")
    sent = 0
    for inv in Invoice.objects.filter(
        organization=org,
        status__in=["issued", "partially_paid"],
        due_date__lt=today,
    ).select_related("client"):
        balance = max(Decimal("0"), inv.total_amount - inv.amount_paid)
        if balance <= 0:
            continue
        client = inv.client
        who = (
            (
                client.business_name
                or f"{client.first_name or ''} {client.last_name or ''}".strip()
            )
            if client
            else ""
        ) or "The client"
        sent += _send(
            org,
            money_people,
            f"{inv.invoice_number} is overdue",
            f"{who} still owes {_money(org, balance)}. It was due on "
            f"{inv.due_date:%d %b %Y}.",
            f"/invoices/{inv.pk}/preview",
        )
    return sent


def late_debts(org, today):
    from payables import services
    from payables.views import _pay_by

    money_people = _people(org, "reports")
    sent = 0
    for item in services.debts(org):
        if item["outstanding"] <= 0:
            continue
        e = item["expense"]
        pay_by = _pay_by(e)
        if not pay_by or pay_by >= today:
            continue
        name = e.creditor.display_name if e.creditor_id else "someone"
        sent += _send(
            org,
            money_people,
            f"Payment to {name} is late",
            f"{_money(org, item['outstanding'])} for “{getattr(e, 'name', None) or getattr(e, 'purpose', '') or 'a cost'}” "
            f"was due on {pay_by:%d %b %Y}.",
            f"/payables?creditor={e.creditor_id}&debt={item['kind']}-{e.pk}",
        )
    return sent


def task_alerts(org, now):
    from events.models import ChecklistTask

    sent = 0
    for t in ChecklistTask.objects.filter(
        organization=org, is_done=False, assigned_to__isnull=False
    ).select_related("assigned_to", "event"):
        link = f"/events/{t.event_id}?task={t.task_id}"
        project = t.event.name if t.event_id else "a project"
        sent += _send(
            org,
            [t.assigned_to],
            "A task was given to you",
            f"“{t.name}” on {project}"
            + (f", due {timezone.localtime(t.due_date):%d %b}." if t.due_date else "."),
            link,
        )
        if t.due_date and t.due_date < now:
            sent += _send(
                org,
                [t.assigned_to],
                "A task of yours is late",
                f"“{t.name}” on {project} was due "
                f"{timezone.localtime(t.due_date):%d %b}.",
                link + "&late=1",
            )
    return sent


def send_due_alerts(org):
    now = timezone.now()
    today = timezone.localdate()
    total = 0
    for check in (
        lambda: late_returns(org, now),
        lambda: overdue_invoices(org, today),
        lambda: late_debts(org, today),
        lambda: task_alerts(org, now),
    ):
        try:
            total += check()
        except Exception:  # one broken check mustn't stop the others
            import logging

            logging.getLogger(__name__).exception("alert check failed")
    return total


def maybe_send_due_alerts(org, every_seconds=3600):
    """At most once an hour per organization (the bell calls this)."""
    if org is None:
        return
    key = f"due-alerts:{org.pk}"
    if cache.get(key):
        return
    cache.set(key, True, every_seconds)
    send_due_alerts(org)


def send_all_due_alerts():
    from users.models import Organization

    for org in Organization.objects.filter(is_active=True, is_deleted=False):
        send_due_alerts(org)
