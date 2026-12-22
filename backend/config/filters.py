"""Shared date-range filter + ordering for list endpoints.

A view opts in by setting `date_filter_fields`, a map of public name ->
{"field": model datetime field, "payments": related payments path (for
"paid")}. Query params:

  date_field = created | updated | paid      (default: created)
  date_from  = YYYY-MM-DD   (inclusive, in the organization's time zone)
  date_to    = YYYY-MM-DD   (inclusive)
  ordering   = -created | created | -updated | updated | -paid | paid
               | -amount | amount (when the view sets amount_filter_field)
               (default: view.default_ordering, else "-created")
  min_amount / max_amount = bounds on view.amount_filter_field (inclusive)
"""

import datetime
from decimal import Decimal, InvalidOperation

from django.db.models import F, Max, Q
from rest_framework.filters import BaseFilterBackend


def _org_tz(request):
    org = getattr(getattr(request, "user", None), "organization", None)
    tz = getattr(org, "tzinfo", None)
    if tz is not None:
        return tz
    from zoneinfo import ZoneInfo

    return ZoneInfo("UTC")


def _parse_amount(value):
    try:
        return Decimal(str(value)) if value not in (None, "") else None
    except (InvalidOperation, ValueError):
        return None


def _parse_date(value):
    try:
        return datetime.date.fromisoformat(value) if value else None
    except ValueError:
        return None


class DateRangeOrderingFilter(BaseFilterBackend):
    def filter_queryset(self, request, queryset, view):
        fields = getattr(view, "date_filter_fields", None)
        if not fields:
            return queryset
        params = request.query_params

        # ---- date range
        which = params.get("date_field") or "created"
        spec = fields.get(which)
        start, end = _parse_date(params.get("date_from")), _parse_date(
            params.get("date_to")
        )
        if spec and (start or end) and "range" in spec:
            # Date-only span (e.g. a project's start/end): overlap the range.
            lo_f, hi_f = spec["range"]
            if start:
                queryset = queryset.filter(
                    Q(**{f"{hi_f}__gte": start})
                    | Q(**{f"{hi_f}__isnull": True, f"{lo_f}__gte": start})
                )
            if end:
                queryset = queryset.filter(**{f"{lo_f}__lte": end})
        elif spec and (start or end):
            tz = _org_tz(request)
            lo = (
                datetime.datetime.combine(start, datetime.time.min, tzinfo=tz)
                if start
                else None
            )
            hi = (
                datetime.datetime.combine(
                    end + datetime.timedelta(days=1), datetime.time.min, tzinfo=tz
                )
                if end
                else None
            )
            if "payments" in spec:
                path = spec["payments"]
                cond = Q(**{f"{path}__status": "completed"})
                if lo:
                    cond &= Q(**{f"{path}__payment_date__gte": lo})
                if hi:
                    cond &= Q(**{f"{path}__payment_date__lt": hi})
                queryset = queryset.filter(cond).distinct()
            else:
                f = spec["field"]
                if lo:
                    queryset = queryset.filter(**{f"{f}__gte": lo})
                if hi:
                    queryset = queryset.filter(**{f"{f}__lt": hi})

        # ---- amount range
        amount_field = getattr(view, "amount_filter_field", None)
        if amount_field:
            lo_amt = _parse_amount(params.get("min_amount"))
            hi_amt = _parse_amount(params.get("max_amount"))
            if lo_amt is not None:
                queryset = queryset.filter(**{f"{amount_field}__gte": lo_amt})
            if hi_amt is not None:
                queryset = queryset.filter(**{f"{amount_field}__lte": hi_amt})

        # ---- ordering
        ordering = params.get("ordering") or getattr(
            view, "default_ordering", "-created"
        )
        desc = ordering.startswith("-")
        key = ordering.lstrip("-")
        pk = queryset.model._meta.pk.name
        if key == "amount" and amount_field:
            expr = F(amount_field)
            expr = expr.desc(nulls_last=True) if desc else expr.asc(nulls_last=True)
            return queryset.order_by(expr, f"-{pk}" if desc else pk)
        spec = fields.get(key) or fields.get("created")
        if "payments" in spec:
            path = spec["payments"]
            queryset = queryset.annotate(
                _last_paid=Max(
                    f"{path}__payment_date",
                    filter=Q(**{f"{path}__status": "completed"}),
                )
            )
            expr = F("_last_paid")
        elif "range" in spec:
            expr = F(spec["range"][0])
        else:
            expr = F(spec["field"])
        expr = expr.desc(nulls_last=True) if desc else expr.asc(nulls_last=True)
        return queryset.order_by(expr, f"-{pk}" if desc else pk)
