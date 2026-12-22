"""Platform-level analytics for super admins: how much of everything exists
across all organizations, and how much was created in a chosen date range.

GET /api/users/superadmin/analytics/?start=YYYY-MM-DD&end=YYYY-MM-DD
Both dates are inclusive. Without them the last 30 days are used; all=true
starts from the first organization's signup.
"""

from collections import defaultdict
from datetime import date, timedelta

from django.db.models import Count, Q, Sum
from django.db.models.functions import TruncDate, TruncMonth
from django.utils import timezone
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView


class IsSuperuser(BasePermission):
    def has_permission(self, request, view):
        return bool(request.user and request.user.is_superuser)


def _models():
    from events.models import Event
    from inventory.models import Booking, Product, ProductUnit
    from payment.models import Invoice, Quotation
    from users.models import Client, Organization, User, Vendor

    # key -> (label, model)
    return {
        "organizations": ("Organizations", Organization),
        "users": ("Users", User),
        "clients": ("Clients", Client),
        "inventory": ("Inventory items", Product),
        "units": ("Inventory units", ProductUnit),
        "vendors": ("Vendors", Vendor),
        "projects": ("Projects", Event),
        "quotations": ("Quotations", Quotation),
        "invoices": ("Invoices", Invoice),
        "bookings": ("Bookings", Booking),
    }


def _date_field(model):
    names = {f.name for f in model._meta.get_fields()}
    return "created_at" if "created_at" in names else "date_joined"


def _live(model):
    """Everything not soft-deleted."""
    qs = model._default_manager.all()
    names = {f.name for f in model._meta.get_fields()}
    if "is_deleted" in names:
        qs = qs.filter(is_deleted=False)
    if model._meta.model_name == "user":
        qs = qs.exclude(is_superuser=True)
    return qs


def _in_range(qs, field, start, end):
    return qs.filter(**{f"{field}__date__gte": start, f"{field}__date__lte": end})


def _parse(value):
    try:
        return date.fromisoformat(value) if value else None
    except ValueError:
        return None


def _money(qs, amount_field):
    out = defaultdict(float)
    for row in qs.values("organization__currency__symbol").annotate(
        t=Sum(amount_field)
    ):
        out[row["organization__currency__symbol"] or "$"] += float(row["t"] or 0)
    return [{"symbol": s, "total": round(t, 2)} for s, t in sorted(out.items())]


def _status_counts(qs, model):
    labels = dict(model._meta.get_field("status").choices or [])
    rows = qs.values("status").annotate(n=Count("pk")).order_by("-n")
    return [
        {
            "status": r["status"],
            "label": labels.get(r["status"], r["status"]),
            "count": r["n"],
        }
        for r in rows
    ]


class SuperAdminAnalyticsAPIView(APIView):
    permission_classes = [IsAuthenticated, IsSuperuser]

    SERIES_KEYS = ("clients", "projects", "quotations", "invoices", "bookings")

    def get(self, request):
        from events.models import Event
        from inventory.models import Booking
        from payment.models import Invoice, Payment, Quotation
        from users.models import Organization

        today = timezone.localdate()
        end = _parse(request.query_params.get("end")) or today
        start = _parse(request.query_params.get("start")) or end - timedelta(days=29)
        if request.query_params.get("all") == "true":
            first = _live(Organization).order_by("created_at").first()
            start = timezone.localdate(first.created_at) if first else end
        if start > end:
            start, end = end, start
        days = (end - start).days + 1
        # The same length of time just before, to show the change.
        prev_end = start - timedelta(days=1)
        prev_start = prev_end - timedelta(days=days - 1)

        models = _models()
        metrics = []
        for key, (label, model) in models.items():
            field = _date_field(model)
            qs = _live(model)
            metrics.append(
                {
                    "key": key,
                    "label": label,
                    "total": qs.count(),
                    "in_range": _in_range(qs, field, start, end).count(),
                    "previous": _in_range(qs, field, prev_start, prev_end).count(),
                }
            )

        # New records over time: daily for up to two months, else monthly.
        monthly = days > 62
        trunc = TruncMonth if monthly else TruncDate
        buckets = defaultdict(lambda: {k: 0 for k in self.SERIES_KEYS})
        for key in self.SERIES_KEYS:
            model = models[key][1]
            field = _date_field(model)
            rows = (
                _in_range(_live(model), field, start, end)
                .annotate(b=trunc(field))
                .values("b")
                .annotate(n=Count("pk"))
            )
            for r in rows:
                b = r["b"]
                b = b.date() if hasattr(b, "date") and callable(b.date) else b
                buckets[b][key] = r["n"]
        series = []
        cursor = start.replace(day=1) if monthly else start
        while cursor <= end:
            series.append(
                {
                    "date": cursor.isoformat(),
                    "label": cursor.strftime("%b %Y" if monthly else "%d %b"),
                    **buckets.get(cursor, {k: 0 for k in self.SERIES_KEYS}),
                }
            )
            if monthly:
                cursor = (cursor.replace(day=28) + timedelta(days=4)).replace(day=1)
            else:
                cursor += timedelta(days=1)

        invoices = _in_range(_live(Invoice), "created_at", start, end)
        quotations = _in_range(_live(Quotation), "created_at", start, end)
        projects = _in_range(_live(Event), "created_at", start, end)
        bookings = _in_range(_live(Booking), "created_at", start, end)
        payments = _in_range(
            Payment.objects.filter(status="completed"), "payment_date", start, end
        )

        # Organizations with the most activity in the range.
        def created(rel):
            return Q(
                **{
                    f"{rel}__created_at__date__gte": start,
                    f"{rel}__created_at__date__lte": end,
                }
            )

        top = _live(Organization).annotate(
            n_invoices=Count("invoices", filter=created("invoices"), distinct=True),
            n_quotations=Count(
                "quotations", filter=created("quotations"), distinct=True
            ),
            n_bookings=Count("bookings", filter=created("bookings"), distinct=True),
            n_projects=Count("events", filter=created("events"), distinct=True),
        )
        top_orgs = sorted(
            (
                {
                    "id": o.pk,
                    "name": o.name,
                    "invoices": o.n_invoices,
                    "quotations": o.n_quotations,
                    "bookings": o.n_bookings,
                    "projects": o.n_projects,
                    "activity": o.n_invoices
                    + o.n_quotations
                    + o.n_bookings
                    + o.n_projects,
                }
                for o in top
            ),
            key=lambda r: -r["activity"],
        )
        top_orgs = [o for o in top_orgs if o["activity"] > 0][:10]

        return Response(
            {
                "range": {
                    "start": start.isoformat(),
                    "end": end.isoformat(),
                    "days": days,
                    "previous_start": prev_start.isoformat(),
                    "previous_end": prev_end.isoformat(),
                    "granularity": "month" if monthly else "day",
                },
                "metrics": metrics,
                "series": series,
                "status": {
                    "invoices": _status_counts(invoices, Invoice),
                    "quotations": _status_counts(quotations, Quotation),
                    "projects": _status_counts(projects, Event),
                    "bookings": _status_counts(bookings, Booking),
                },
                "money": {
                    "invoiced": _money(invoices, "total_amount"),
                    "quoted": _money(quotations, "total_amount"),
                    "payments_received": _money(payments, "amount"),
                },
                "top_organizations": top_orgs,
            }
        )
