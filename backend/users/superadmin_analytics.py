"""Platform-level analytics for super admins: how much of everything exists
across all organizations, and how much was created in a chosen date range.

GET /api/users/superadmin/analytics/?start=YYYY-MM-DD&end=YYYY-MM-DD
Both dates are inclusive. Without them the last 30 days are used; all=true
starts from the first organization's signup. organization=<id> limits
everything to that organization (all=true then starts at its signup).
"""

from collections import defaultdict
from datetime import date, timedelta

from django.db.models import Count, DecimalField, ExpressionWrapper, F, Q, Sum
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


def _for_org(qs, model, org_id):
    """Limit to one organization (members for users); None = whole platform."""
    if org_id is None:
        return qs
    name = model._meta.model_name
    if name == "organization":
        return qs.filter(pk=org_id)
    if name == "user":
        return qs.filter(
            Q(organization_id=org_id) | Q(organizations__pk=org_id)
        ).distinct()
    return qs.filter(organization_id=org_id)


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


def _per_currency(pairs):
    """[(symbol, amount)] -> [{symbol, total}] summed per currency."""
    out = defaultdict(float)
    for sym, amount in pairs:
        out[sym or "$"] += float(amount or 0)
    return [{"symbol": s, "total": round(t, 2)} for s, t in sorted(out.items())]


def _sub(a, b):
    """Per-currency a - b."""
    totals = defaultdict(float)
    for row in a:
        totals[row["symbol"]] += row["total"]
    for row in b:
        totals[row["symbol"]] -= row["total"]
    return [{"symbol": s, "total": round(t, 2)} for s, t in sorted(totals.items())]


def _expense_in_range(qs, start, end):
    """Expenses count on the day they were incurred (their date), falling
    back to when they were recorded. Rejected claims are not costs."""
    return qs.exclude(claim_status="rejected").filter(
        Q(date__gte=start, date__lte=end)
        | Q(date__isnull=True, created_at__date__gte=start, created_at__date__lte=end)
    )


def _finance(live, start, end, payments_in_range):
    from events.models import ExpenseLineItem
    from payment.models import GeneralExpense, Invoice, Quotation

    sym = "organization__currency__symbol"
    general = _expense_in_range(live(GeneralExpense), start, end)
    project = _expense_in_range(live(ExpenseLineItem), start, end)
    expenses = _per_currency(
        [(r[sym], r["t"]) for r in general.values(sym).annotate(t=Sum("amount"))]
        + [(r[sym], r["t"]) for r in project.values(sym).annotate(t=Sum("amount"))]
    )
    received = _money(payments_in_range, "amount")

    # Money clients still owe, as of now.
    open_invoices = live(Invoice).filter(status__in=["issued", "partially_paid"])
    balance = ExpressionWrapper(
        F("total_amount") - F("amount_paid"),
        output_field=DecimalField(max_digits=20, decimal_places=2),
    )
    receivable = _money(open_invoices.annotate(bal=balance), "bal")
    overdue_qs = open_invoices.filter(due_date__lt=timezone.now())
    overdue = _money(overdue_qs.annotate(bal=balance), "bal")

    # How many quotations sent in the range were won.
    sent = (
        live(Quotation)
        .filter(created_at__date__gte=start, created_at__date__lte=end)
        .exclude(status__in=["draft", "cancelled"])
    )
    n_sent = sent.count()
    n_won = sent.filter(status__in=["accepted", "converted"]).count()

    return {
        "payments_received": received,
        "expenses": expenses,
        "general_expenses": _money(general, "amount"),
        "project_expenses": _money(project, "amount"),
        "net_cash": _sub(received, expenses),
        "receivable": receivable,
        "overdue": overdue,
        "overdue_invoices": overdue_qs.count(),
        "open_invoices": open_invoices.count(),
        "quotations_sent": n_sent,
        "quotations_won": n_won,
        "quotation_win_rate": round(n_won / n_sent * 100) if n_sent else None,
    }


def _payables(orgs, start, end):
    """What the organizations owe (expenses paid by others, bought on credit,
    money lent to them), repaid and still open."""
    from payables import services
    from payables.models import Creditor, FundedExpense, MoneyReceived, Repayment

    outstanding, to_people, to_vendors, lent = [], [], [], []
    pending_amount, creditors_owed, pending_claims = [], 0, 0
    # Only organizations that have ever owed anyone need the full check.
    owing = orgs.filter(pk__in=Creditor.objects.values("organization_id"))
    for org in owing.select_related("currency"):
        sym = org.currency.symbol if org.currency_id else "$"
        owed_by_creditor = defaultdict(float)
        for item in services.debts(
            org, statuses=(FundedExpense.CLAIM_APPROVED, FundedExpense.CLAIM_PENDING)
        ):
            e = item["expense"]
            if e.claim_status == FundedExpense.CLAIM_PENDING:
                pending_claims += 1
                pending_amount.append((sym, e.amount))
                continue
            left = item["outstanding"]
            if left <= 0:
                continue
            outstanding.append((sym, left))
            owed_by_creditor[e.creditor_id] += float(left)
            if item["kind"] == "received":
                lent.append((sym, left))
            elif e.funding_source == FundedExpense.FUNDING_CREDIT:
                to_vendors.append((sym, left))
            else:
                to_people.append((sym, left))
        creditors_owed += len(owed_by_creditor)

    org_ids = orgs.values("pk")
    repaid = Repayment.objects.filter(
        organization__in=org_ids, date__gte=start, date__lte=end
    )
    received = MoneyReceived.objects.filter(
        organization__in=org_ids, date__gte=start, date__lte=end
    )
    sym = "organization__currency__symbol"
    return {
        "outstanding": _per_currency(outstanding),
        "owed_to_people": _per_currency(to_people),
        "owed_to_vendors": _per_currency(to_vendors),
        "money_received_owed": _per_currency(lent),
        "creditors_owed": creditors_owed,
        "pending_claims": pending_claims,
        "pending_amount": _per_currency(pending_amount),
        "repaid_in_range": _per_currency(
            (r[sym], r["t"]) for r in repaid.values(sym).annotate(t=Sum("amount"))
        ),
        "repayments_in_range": repaid.count(),
        "money_received_in_range": _per_currency(
            (r[sym], r["t"]) for r in received.values(sym).annotate(t=Sum("amount"))
        ),
    }


class SuperAdminAnalyticsAPIView(APIView):
    permission_classes = [IsAuthenticated, IsSuperuser]

    SERIES_KEYS = ("clients", "projects", "quotations", "invoices", "bookings")

    def get(self, request):
        from events.models import Event
        from inventory.models import Booking
        from payment.models import Invoice, Payment, Quotation
        from users.models import Organization

        today = timezone.localdate()
        org_id = request.query_params.get("organization")
        org = None
        if org_id:
            org = Organization.objects.filter(pk=org_id).first()
            if org is None:
                return Response({"error": "Organization not found."}, status=404)
            org_id = org.pk
        else:
            org_id = None

        def live(model):
            return _for_org(_live(model), model, org_id)

        end = _parse(request.query_params.get("end")) or today
        start = _parse(request.query_params.get("start")) or end - timedelta(days=29)
        if request.query_params.get("all") == "true":
            first = org or _live(Organization).order_by("created_at").first()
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
            if org_id is not None and key == "organizations":
                continue
            field = _date_field(model)

            def span(a, b):
                return Q(**{f"{field}__date__gte": a, f"{field}__date__lte": b})

            # One query: the total, this period and the period before.
            counts = live(model).aggregate(
                total=Count("pk", distinct=True),
                in_range=Count("pk", filter=span(start, end), distinct=True),
                previous=Count("pk", filter=span(prev_start, prev_end), distinct=True),
            )
            metrics.append({"key": key, "label": label, **counts})

        # New records over time: daily for up to two months, else monthly.
        monthly = days > 62
        trunc = TruncMonth if monthly else TruncDate
        buckets = defaultdict(lambda: {k: 0 for k in self.SERIES_KEYS})
        for key in self.SERIES_KEYS:
            model = models[key][1]
            field = _date_field(model)
            rows = (
                _in_range(live(model), field, start, end)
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

        invoices = _in_range(live(Invoice), "created_at", start, end)
        quotations = _in_range(live(Quotation), "created_at", start, end)
        projects = _in_range(live(Event), "created_at", start, end)
        bookings = _in_range(live(Booking), "created_at", start, end)
        payments = _in_range(
            _for_org(Payment.objects.filter(status="completed"), Payment, org_id),
            "payment_date",
            start,
            end,
        )

        # Organizations with the most activity in the range.
        def created(rel):
            return Q(
                **{
                    f"{rel}__created_at__date__gte": start,
                    f"{rel}__created_at__date__lte": end,
                }
            )

        # Only for the whole platform; one organization has nothing to rank.
        orgs = _live(Organization).none() if org_id else _live(Organization)
        top = orgs.annotate(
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
                "organization": {"id": org.pk, "name": org.name} if org else None,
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
                "finance": _finance(live, start, end, payments),
                "payables": _payables(live(Organization), start, end),
                "top_organizations": top_orgs,
            }
        )
