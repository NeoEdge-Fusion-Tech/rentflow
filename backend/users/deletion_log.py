"""Deletion log (issue 63): a row for every main record that is deleted.

The middleware keeps the current request so the signal can name who did it;
DRF puts the signed-in user on the Django request when it authenticates."""

import threading

from django.db.models.signals import post_delete, pre_delete

_local = threading.local()


class CurrentRequestMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        _local.request = request
        try:
            return self.get_response(request)
        finally:
            _local.request = None


def current_user():
    request = getattr(_local, "request", None)
    user = getattr(request, "user", None)
    return user if getattr(user, "is_authenticated", False) else None


def _money(value):
    return str(value) if value is not None else None


# kind -> (app label, model, how to describe it)
TRACKED = {
    "booking": (
        "inventory",
        "Booking",
        lambda o: (
            f"#{o.booking_id} {o.booking_title or ''}".strip(),
            {"status": o.status, "total": _money(o.total_amount)},
        ),
    ),
    "product": ("inventory", "Product", lambda o: (o.name, {})),
    "item": (
        "inventory",
        "ProductUnit",
        lambda o: (
            o.name or o.serial_number or "",
            {"serial_number": o.serial_number, "quantity": o.quantity},
        ),
    ),
    "invoice": (
        "payment",
        "Invoice",
        lambda o: (
            o.invoice_number or "",
            {"status": o.status, "total": _money(getattr(o, "total_amount", None))},
        ),
    ),
    "quotation": (
        "payment",
        "Quotation",
        lambda o: (getattr(o, "quotation_number", "") or "", {"status": o.status}),
    ),
    "payment": (
        "payment",
        "Payment",
        lambda o: (
            f"{_money(o.amount)} {o.status}",
            {"amount": _money(o.amount), "status": o.status},
        ),
    ),
    "expense": (
        "payment",
        "GeneralExpense",
        lambda o: (
            getattr(o, "title", "") or getattr(o, "description", "") or "",
            {"amount": _money(getattr(o, "amount", None))},
        ),
    ),
    "client": (
        "users",
        "Client",
        lambda o: (
            o.business_name or f"{o.first_name or ''} {o.last_name or ''}".strip(),
            {"phone": o.phone_number, "email": o.email},
        ),
    ),
    "vendor": ("users", "Vendor", lambda o: (str(o), {})),
    "project": ("events", "Event", lambda o: (str(o), {})),
}


def _closing_orgs():
    if not hasattr(_local, "closing_orgs"):
        _local.closing_orgs = set()
    return _local.closing_orgs


def _org_closing(sender, instance, **kwargs):
    # A whole organization is going: its records leave with it, and a log
    # row pointing at it would break the delete.
    _closing_orgs().add(instance.pk)


def _org_closed(sender, instance, **kwargs):
    _closing_orgs().discard(instance.pk)


def _make_handler(kind, describe):
    def handler(sender, instance, **kwargs):
        from .models import DeletionLog

        if getattr(instance, "organization_id", None) in _closing_orgs():
            return

        try:
            label, details = describe(instance)
        except Exception:
            label, details = str(instance), {}
        from django.db import transaction

        try:
            with transaction.atomic():  # a failed insert can't spoil the delete
                DeletionLog.objects.create(
                    organization_id=getattr(instance, "organization_id", None),
                    deleted_by=current_user(),
                    kind=kind,
                    record_id=str(instance.pk),
                    label=(label or "")[:255],
                    details=details,
                )
        except Exception:  # never block a delete because of the log
            pass

    return handler


def connect():
    from django.apps import apps

    org = apps.get_model("users", "Organization")
    pre_delete.connect(_org_closing, sender=org, dispatch_uid="deletion-log-org-pre")
    post_delete.connect(_org_closed, sender=org, dispatch_uid="deletion-log-org-post")

    for kind, (app, model, describe) in TRACKED.items():
        try:
            cls = apps.get_model(app, model)
        except LookupError:
            continue
        post_delete.connect(
            _make_handler(kind, describe),
            sender=cls,
            weak=False,
            dispatch_uid=f"deletion-log-{kind}",
        )
