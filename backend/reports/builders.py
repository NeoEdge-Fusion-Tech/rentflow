"""Compute the numbers behind the annual financial and inventory reports.

Every builder returns plain JSON (floats, strings, lists) so the result can be
stored on `AnnualReport.data` as a frozen snapshot. Money rules match the
Analytics page (`analytics.views`): revenue is what was invoiced (issued,
partially paid or paid) in the year, "collected" is completed payments, and
expenses are project + general expenses dated in the year.
"""

from collections import defaultdict
import calendar
from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Q
from django.utils import timezone

from analytics.views import (
    BILLED,
    ZERO,
    Period,
    _client_name,
    _num,
    billed_invoices,
    home_currency,
    is_home_currency,
    money_totals,
    org_payments,
    other_currency_totals,
)
from events.models import Event, ExpenseLineItem
from inventory.models import (
    Booking,
    BookingItem,
    BookingItemUnit,
    HandoverCheck,
    HandoverCheckLine,
    Product,
    ProductUnit,
)
from payment.models import GeneralExpense, Invoice, Quotation
from users.models import Client

MONTH_LABELS = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
]

# Internal test client kept out of client rankings (same rule as Analytics).
EXCLUDED_CLIENT_EMAIL = "sunnexajayi@gmail.com"


def _excluded_client(c):
    if c is None:
        return False
    return any(
        (e or "").lower() == EXCLUDED_CLIENT_EMAIL for e in (c.email, c.contact_email)
    )


def _pct(part, whole):
    if not whole:
        return None
    return round(float(Decimal(part) / Decimal(whole) * 100), 1)


def _change(cur, prev):
    if not prev:
        return None
    return round(float((Decimal(cur) - Decimal(prev)) / abs(Decimal(prev)) * 100), 1)


def year_period(org, year):
    return Period(date(year, 1, 1), date(year, 12, 31), org.tzinfo)


MONTH_NAMES = list(calendar.month_name)[1:]


def custom_period(org, start, end):
    return Period(start, end, org.tzinfo)


def _month_end(y, m):
    return date(y, m, calendar.monthrange(y, m)[1])


def _shape(p):
    """What the period is: a whole year, quarter, month, one day, or a
    range of dates."""
    s, e = p.start, p.end
    if s == e:
        return "day"
    if s.day == 1 and e == _month_end(e.year, e.month):
        months = (e.year - s.year) * 12 + e.month - s.month + 1
        if months == 12 and s.month == 1:
            return "year"
        if months == 3 and s.month in (1, 4, 7, 10):
            return "quarter"
        if months == 1:
            return "month"
    return "range"


def _day_label(d, year=True):
    return f"{d.day} {MONTH_LABELS[d.month - 1]}" + (f" {d.year}" if year else "")


def period_label(p):
    """How the period is named on the report: "2026", "Q1 2026",
    "January 2026", "2 Jan 2027" or "2 Jan – 15 Feb 2027"."""
    s, e, shape = p.start, p.end, _shape(p)
    if shape == "year":
        return str(s.year)
    if shape == "quarter":
        return f"Q{(s.month - 1) // 3 + 1} {s.year}"
    if shape == "month":
        return f"{MONTH_NAMES[s.month - 1]} {s.year}"
    if shape == "day":
        return _day_label(s)
    return f"{_day_label(s, s.year != e.year)} – {_day_label(e)}"


def previous_period(p):
    """The period it's compared with: the year, quarter or month before,
    otherwise the same number of days just before."""
    s, shape = p.start, _shape(p)
    months = {"year": 12, "quarter": 3, "month": 1}.get(shape)
    if not months:
        return p.previous()
    y, m = s.year, s.month - months
    while m < 1:
        m += 12
        y -= 1
    ey, em = y, m + months - 1
    while em > 12:
        em -= 12
        ey += 1
    return Period(date(y, m, 1), _month_end(ey, em), p.tz)


def _buckets(p):
    """The rows a period is broken into: days for up to two months,
    otherwise months. Returns (unit, rows, key_of)."""
    if (p.end - p.start).days < 62:
        rows, d = [], p.start
        while d <= p.end:
            rows.append(
                {"key": d.isoformat(), "label": _day_label(d, False), "start": d}
            )
            d += timedelta(days=1)
        return "day", rows, lambda d: d.isoformat()
    spans_years = p.start.year != p.end.year
    rows, y, m = [], p.start.year, p.start.month
    while (y, m) <= (p.end.year, p.end.month):
        label = MONTH_LABELS[m - 1] + (f" {y}" if spans_years else "")
        rows.append({"key": f"{y:04d}-{m:02d}", "label": label, "start": date(y, m, 1)})
        m += 1
        if m > 12:
            m, y = 1, y + 1
    return "month", rows, lambda d: f"{d.year:04d}-{d.month:02d}"


def _quarters(p, unit, rows, keys):
    """Quarterly totals of the month rows; none when the rows are days."""
    if unit != "month":
        return []
    spans_years = p.start.year != p.end.year
    out = {}
    for r in rows:
        d = r["start"]
        q = f"Q{(d.month - 1) // 3 + 1}" + (f" {d.year}" if spans_years else "")
        tot = out.setdefault(q, {"quarter": q, **{k: 0.0 for k in keys}})
        for k in keys:
            tot[k] = round(tot[k] + r[k], 2)
    return list(out.values())


def _period_info(p, prev):
    return {
        "period_label": period_label(p),
        "period_kind": _shape(p),
        "previous_label": period_label(prev),
    }


def _currency(org):
    c = getattr(org, "currency", None)
    return {
        "code": getattr(c, "code", "") or "",
        "symbol": getattr(c, "symbol", "") or "",
    }


# ---------------------------------------------------------------------------
# Financial report
# ---------------------------------------------------------------------------


def _payables_section(org, p):
    """What the business owes others (issue 34): new debts in the year,
    what was repaid in it, and what is still owed when the report is made,
    with the biggest balances."""
    from payables import services
    from payables.models import Repayment

    new_debts = ZERO
    owed_now = ZERO
    by_creditor = defaultdict(lambda: ZERO)
    names = {}
    for item in services.debts(org):
        e = item["expense"]
        d = e.date or p.local(e.created_at)
        if p.has(d):
            new_debts += Decimal(e.amount)
        if item["outstanding"] > 0:
            owed_now += item["outstanding"]
            by_creditor[e.creditor_id] += item["outstanding"]
            names[e.creditor_id] = (
                e.creditor.display_name if e.creditor_id else "Someone"
            )
    repaid = sum(
        (r.amount for r in Repayment.objects.filter(organization=org) if p.has(r.date)),
        ZERO,
    )
    top = sorted(by_creditor.items(), key=lambda kv: kv[1], reverse=True)[:10]
    return {
        "new_debts": _num(new_debts),
        "repaid": _num(repaid),
        "owed_now": _num(owed_now),
        "top_creditors": [
            {"name": names.get(cid, "Someone"), "outstanding": _num(v)}
            for cid, v in top
        ],
    }


def build_financial_report(org, year=None, period=None):
    p = period or year_period(org, year)
    year = p.start.year
    prev_p = previous_period(p)
    cur = money_totals(org, p)
    prev = money_totals(org, prev_p)

    # ---- Monthly (or daily) / quarterly ---------------------------------
    unit, rows, key_of = _buckets(p)
    months = defaultdict(lambda: defaultdict(lambda: ZERO))
    # The business's own currency only; others are listed apart.
    invoices = list(billed_invoices(org, p).select_related("client"))
    for inv in invoices:
        months[key_of(p.local(inv.issue_date))]["revenue"] += inv.total_amount or ZERO
    # Credit notes take revenue back in the month they're issued.
    from analytics.views import credit_notes

    for amount, dt in credit_notes(org, p).values_list("amount", "issue_date"):
        months[key_of(p.local(dt))]["revenue"] -= amount or ZERO
    for amount, dt in (
        org_payments(org)
        .filter(payment_date__gte=p.start_dt, payment_date__lt=p.end_dt)
        .values_list("amount", "payment_date")
    ):
        months[key_of(p.local(dt))]["collected"] += amount or ZERO
    from analytics.views import refunds

    for amount, dt in refunds(org, p).values_list("amount", "issue_date"):
        months[key_of(p.local(dt))]["collected"] -= amount or ZERO

    project_expenses = [
        e
        for e in ExpenseLineItem.objects.filter(organization=org)
        .exclude(claim_status="rejected")
        .select_related("event", "vendor")
        if p.has(e.date or p.local(e.created_at))
    ]
    general_expenses = [
        e
        for e in GeneralExpense.objects.filter(organization=org)
        .exclude(claim_status="rejected")
        .select_related("vendor")
        if p.has(e.date or p.local(e.created_at))
    ]
    for e in project_expenses + general_expenses:
        months[key_of(e.date or p.local(e.created_at))]["expenses"] += e.amount or ZERO

    monthly = []
    for row in rows:
        m = months[row["key"]]
        monthly.append(
            {
                "month": row["key"],
                "label": row["label"],
                "revenue": _num(m["revenue"]),
                "collected": _num(m["collected"]),
                "expenses": _num(m["expenses"]),
                "profit": _num(m["revenue"] - m["expenses"]),
            }
        )
    quarterly = _quarters(
        p,
        unit,
        [{**m, "start": r["start"]} for m, r in zip(monthly, rows)],
        ("revenue", "collected", "expenses", "profit"),
    )
    active = [m for m in monthly if m["revenue"] or m["expenses"]]
    highlights = {
        "best_revenue_month": max(active, key=lambda m: m["revenue"], default=None),
        "best_profit_month": max(active, key=lambda m: m["profit"], default=None),
        "worst_month": min(active, key=lambda m: m["profit"], default=None),
        "loss_months": [m["label"] for m in active if m["profit"] < 0],
    }

    # ---- Expenses ---------------------------------------------------------
    by_category = defaultdict(lambda: ZERO)
    for e in project_expenses:
        label = "Project vendors" if e.expense_type == "vendor" else "Project items"
        by_category[label] += e.amount or ZERO
    for e in general_expenses:
        # The owner's own category where one is set (issue 74).
        if getattr(e, "category", "other") != "other":
            label = e.get_category_display()
        else:
            label = "General vendors" if e.expense_type == "vendor" else "General items"
        by_category[label] += e.amount or ZERO
    expense_categories = sorted(
        (
            {
                "label": k,
                "amount": _num(v),
                "share": _pct(v, cur["expenses"]),
            }
            for k, v in by_category.items()
        ),
        key=lambda x: x["amount"],
        reverse=True,
    )
    top_expenses = sorted(
        (
            {
                "name": e.name,
                "amount": _num(e.amount),
                "source": getattr(e, "event", None) and e.event.name or "General",
                "vendor": e.vendor.business_name if e.vendor else None,
                "date": (e.date or p.local(e.created_at)).isoformat(),
            }
            for e in project_expenses + general_expenses
        ),
        key=lambda x: x["amount"],
        reverse=True,
    )[:10]

    vendors = {}
    for e in project_expenses + general_expenses:
        if not e.vendor:
            continue
        v = vendors.setdefault(
            e.vendor.vendor_id,
            {
                "name": e.vendor.business_name,
                "service": e.vendor.service,
                "spend": ZERO,
                "projects": set(),
            },
        )
        v["spend"] += e.amount or ZERO
        if getattr(e, "event_id", None):
            v["projects"].add(e.event_id)
    top_vendors = sorted(
        (
            {**v, "spend": _num(v["spend"]), "projects": len(v["projects"])}
            for v in vendors.values()
        ),
        key=lambda v: v["spend"],
        reverse=True,
    )[:10]

    # ---- Clients ----------------------------------------------------------
    clients = {}
    for inv in invoices:
        if not inv.client_id or _excluded_client(inv.client):
            continue
        c = clients.setdefault(
            inv.client_id,
            {
                "name": _client_name(inv.client),
                "billed": ZERO,
                "paid": ZERO,
                "invoices": 0,
            },
        )
        c["billed"] += inv.total_amount or ZERO
        c["paid"] += inv.amount_paid or ZERO
        c["invoices"] += 1
    top_clients = sorted(
        (
            {
                **c,
                "billed": _num(c["billed"]),
                "paid": _num(c["paid"]),
                "outstanding": _num(c["billed"] - c["paid"]),
                "share": _pct(c["billed"], cur["revenue"]),
            }
            for c in clients.values()
        ),
        key=lambda c: c["billed"],
        reverse=True,
    )[:10]
    new_clients = sum(
        1
        for c in Client.objects.filter(organization=org)
        .exclude(
            Q(email__iexact=EXCLUDED_CLIENT_EMAIL)
            | Q(contact_email__iexact=EXCLUDED_CLIENT_EMAIL)
        )
        .values_list("created_at", flat=True)
        if p.has(p.local(c))
    )

    # ---- Receivables from this year's invoices ---------------------------
    outstanding = ZERO
    outstanding_count = 0
    for inv in invoices:
        due = (inv.total_amount or ZERO) - (inv.amount_paid or ZERO)
        if inv.status != "paid" and due > 0:
            outstanding += due
            outstanding_count += 1

    invoice_status = defaultdict(lambda: {"count": 0, "amount": ZERO})
    for st, amt in (
        Invoice.objects.filter(
            home_currency(org),
            organization=org,
            issue_date__gte=p.start_dt,
            issue_date__lt=p.end_dt,
        )
        .exclude(status="draft")
        .values_list("status", "total_amount")
    ):
        invoice_status[st]["count"] += 1
        invoice_status[st]["amount"] += amt or ZERO

    # ---- Projects ---------------------------------------------------------
    projects = []
    for ev in (
        Event.objects.filter(organization=org)
        .exclude(status="cancelled")
        .prefetch_related("invoices", "expenses")
    ):
        d = ev.start_date or ev.end_date or p.local(ev.created_at)
        if not p.has(d):
            continue
        rev = sum(
            (
                i.total_amount
                for i in ev.invoices.all()
                if i.status in BILLED and is_home_currency(org, i)
            ),
            ZERO,
        )
        exp = sum(
            (e.amount for e in ev.expenses.all() if e.claim_status != "rejected"),
            ZERO,
        )
        projects.append(
            {
                "name": ev.name,
                "status": ev.status,
                "date": d.isoformat(),
                "revenue": _num(rev),
                "expenses": _num(exp),
                "profit": _num(rev - exp),
                "margin": _pct(rev - exp, rev),
            }
        )
    projects.sort(key=lambda x: x["profit"], reverse=True)

    # ---- Quotations -------------------------------------------------------
    quotes = list(
        Quotation.objects.filter(
            home_currency(org),
            organization=org,
            issue_date__gte=p.start_dt,
            issue_date__lt=p.end_dt,
        )
        .exclude(status__in=("draft", "cancelled"))
        .values_list("status", "total_amount")
    )
    won = [(s, a) for s, a in quotes if s in ("accepted", "converted")]
    quotations = {
        "sent": len(quotes),
        "won": len(won),
        "win_rate": round(100 * len(won) / len(quotes)) if quotes else None,
        "value_sent": _num(sum((a or ZERO for _, a in quotes), ZERO)),
        "value_won": _num(sum((a or ZERO for _, a in won), ZERO)),
    }

    payables = _payables_section(org, p)

    revenue = cur["revenue"]
    summary = {
        "revenue": _num(revenue),
        "collected": _num(cur["collected"]),
        "project_expenses": _num(cur["project_expenses"]),
        "general_expenses": _num(cur["general_expenses"]),
        "expenses": _num(cur["expenses"]),
        "profit": _num(cur["profit"]),
        "margin": _pct(cur["profit"], revenue),
        "collection_rate": _pct(cur["collected"], revenue),
        "invoice_count": cur["invoice_count"],
        "average_invoice": (
            _num(revenue / cur["invoice_count"]) if cur["invoice_count"] else 0
        ),
        "bookings": cur["bookings"],
        "projects": len(projects),
        "new_clients": new_clients,
        "outstanding": _num(outstanding),
        "outstanding_count": outstanding_count,
    }
    previous = {
        k: _num(prev[k]) if isinstance(prev[k], Decimal) else prev[k]
        for k in ("revenue", "collected", "expenses", "profit", "bookings")
    }
    changes = {
        k: _change(cur[k], prev[k])
        for k in ("revenue", "collected", "expenses", "profit", "bookings")
    }

    return {
        "year": year,
        **_period_info(p, prev_p),
        "breakdown": unit,
        "organization": org.name,
        "currency": _currency(org),
        "period": {"start": p.start.isoformat(), "end": p.end.isoformat()},
        "summary": summary,
        # Invoiced in other currencies, in their own currency (not converted).
        "other_currencies": other_currency_totals(org, p),
        "payables": payables,
        "previous": previous,
        "changes": changes,
        "monthly": monthly,
        "quarterly": quarterly,
        "highlights": highlights,
        "expense_categories": expense_categories,
        "top_expenses": top_expenses,
        "top_vendors": top_vendors,
        "top_clients": top_clients,
        "invoice_status": sorted(
            (
                {"status": k, "count": v["count"], "amount": _num(v["amount"])}
                for k, v in invoice_status.items()
            ),
            key=lambda x: x["amount"],
            reverse=True,
        ),
        "projects": projects[:25],
        "project_count": len(projects),
        "quotations": quotations,
    }


# ---------------------------------------------------------------------------
# Inventory report
# ---------------------------------------------------------------------------


def build_inventory_report(org, year=None, period=None):
    p = period or year_period(org, year)
    year = p.start.year
    unit, rows, key_of = _buckets(p)

    products = list(Product.objects.filter(organization=org).select_related("category"))
    units = list(
        ProductUnit.objects.filter(product__organization=org).values(
            "product_id",
            "status",
            "quantity",
            "quantity_good",
            "quantity_damaged",
            "quantity_available",
            "cost_price",
            "created_at",
        )
    )
    product_by_id = {pr.product_id: pr for pr in products}

    def cat_name(pr):
        return pr.category.name if pr and pr.category else "Uncategorised"

    # ---- Stock position (as at generation) -------------------------------
    per_product = defaultdict(
        lambda: {"quantity": 0, "good": 0, "damaged": 0, "available": 0, "value": ZERO}
    )
    unit_status = defaultdict(lambda: {"units": 0, "quantity": 0})
    added_qty, added_value = 0, ZERO
    added_by_product = defaultdict(lambda: {"quantity": 0, "value": ZERO})
    for u in units:
        s = per_product[u["product_id"]]
        s["quantity"] += u["quantity"] or 0
        s["good"] += u["quantity_good"] or 0
        s["damaged"] += u["quantity_damaged"] or 0
        s["available"] += u["quantity_available"] or 0
        s["value"] += u["cost_price"] or ZERO
        unit_status[u["status"]]["units"] += 1
        unit_status[u["status"]]["quantity"] += u["quantity"] or 0
        if p.has(p.local(u["created_at"])):
            added_qty += u["quantity"] or 0
            added_value += u["cost_price"] or ZERO
            a = added_by_product[u["product_id"]]
            a["quantity"] += u["quantity"] or 0
            a["value"] += u["cost_price"] or ZERO

    categories = defaultdict(
        lambda: {"products": 0, "quantity": 0, "good": 0, "damaged": 0, "value": ZERO}
    )
    for pr in products:
        c = categories[cat_name(pr)]
        s = per_product[pr.product_id]
        c["products"] += 1
        for k in ("quantity", "good", "damaged", "value"):
            c[k] += s[k]

    totals = {
        k: sum((s[k] for s in per_product.values()), ZERO if k == "value" else 0)
        for k in ("quantity", "good", "damaged", "available", "value")
    }

    # ---- Rental activity in the year -------------------------------------
    bookings = [
        b
        for b in Booking.objects.filter(organization=org).exclude(status="cancelled")
        if p.has(p.local(b.pickup_date or b.booking_date))
    ]
    booking_ids = {b.booking_id for b in bookings}
    booking_month = {
        b.booking_id: key_of(p.local(b.pickup_date or b.booking_date)) for b in bookings
    }
    booking_status = defaultdict(int)
    for b in bookings:
        booking_status[b.status] += 1

    monthly = [
        {
            "month": r["key"],
            "label": r["label"],
            "bookings": 0,
            "items": 0,
            "revenue": 0.0,
        }
        for r in rows
    ]
    month_row = {m["month"]: m for m in monthly}
    for b in bookings:
        month_row[booking_month[b.booking_id]]["bookings"] += 1

    rented = defaultdict(lambda: {"bookings": set(), "quantity": 0, "revenue": ZERO})
    items_total, rental_revenue = 0, ZERO
    for item in BookingItem.objects.filter(booking_id__in=booking_ids).values(
        "booking_id", "product_id", "quantity_booked", "total_price"
    ):
        r = rented[item["product_id"]]
        r["bookings"].add(item["booking_id"])
        r["quantity"] += item["quantity_booked"] or 0
        r["revenue"] += item["total_price"] or ZERO
        items_total += item["quantity_booked"] or 0
        rental_revenue += item["total_price"] or ZERO
        m = month_row[booking_month[item["booking_id"]]]
        m["items"] += item["quantity_booked"] or 0
        m["revenue"] += _num(item["total_price"])
    for m in monthly:
        m["revenue"] = round(m["revenue"], 2)

    def product_row(pid, r):
        pr = product_by_id.get(pid)
        value = per_product[pid]["value"]
        return {
            "name": pr.name if pr else f"Product #{pid}",
            "category": cat_name(pr),
            "bookings": len(r["bookings"]),
            "quantity": r["quantity"],
            "revenue": _num(r["revenue"]),
            "stock": per_product[pid]["quantity"],
            "value": _num(value),
            "return_on_cost": _pct(r["revenue"], value),
        }

    product_rows = [product_row(pid, r) for pid, r in rented.items()]
    top_by_revenue = sorted(product_rows, key=lambda x: x["revenue"], reverse=True)[:10]
    top_by_bookings = sorted(
        product_rows, key=lambda x: (x["bookings"], x["quantity"]), reverse=True
    )[:10]

    idle = sorted(
        (
            {
                "name": pr.name,
                "category": cat_name(pr),
                "stock": per_product[pr.product_id]["quantity"],
                "value": _num(per_product[pr.product_id]["value"]),
            }
            for pr in products
            if pr.is_active
            and pr.product_id not in rented
            and per_product[pr.product_id]["quantity"] > 0
        ),
        key=lambda x: x["value"],
        reverse=True,
    )
    idle_value = sum(x["value"] for x in idle)

    # ---- Condition, damage and losses ------------------------------------
    damaged_returns = defaultdict(int)
    for pid, qty, ret in BookingItemUnit.objects.filter(
        booking_item__booking__organization=org, quantity_returned_damaged__gt=0
    ).values_list(
        "product_unit__product_id", "quantity_returned_damaged", "return_date"
    ):
        if p.has(p.local(ret)):
            damaged_returns[pid] += qty or 0
    checks = [
        c
        for c in HandoverCheck.objects.filter(
            booking_item_unit__booking_item__booking__organization=org
        ).values(
            "check_id",
            "stage",
            "has_issues",
            "is_incomplete",
            "resolved_at",
            "performed_at",
        )
        if p.has(p.local(c["performed_at"]))
    ]
    check_ids = [c["check_id"] for c in checks]
    shortfalls = defaultdict(lambda: {"missing": 0, "damaged": 0})
    for line in HandoverCheckLine.objects.filter(
        handover_check_id__in=check_ids, issue__in=HandoverCheckLine.LOSS_ISSUES
    ):
        shortfalls[line.name][line.issue] += line.shortfall

    unit_count = len(units)
    summary = {
        "products": len(products),
        "active_products": sum(1 for pr in products if pr.is_active),
        "rental_products": sum(1 for pr in products if pr.available_for_rental),
        "categories": len(categories),
        "unit_records": unit_count,
        "total_quantity": totals["quantity"],
        "quantity_good": totals["good"],
        "quantity_damaged": totals["damaged"],
        "quantity_available": totals["available"],
        "damage_rate": _pct(totals["damaged"], totals["quantity"]),
        "inventory_value": _num(totals["value"]),
        "added_quantity": added_qty,
        "added_value": _num(added_value),
        "bookings": len(bookings),
        "items_rented": items_total,
        "rental_revenue": _num(rental_revenue),
        "return_on_cost": _pct(rental_revenue, totals["value"]),
        "products_rented": len(rented),
        "idle_products": len(idle),
        "idle_value": round(idle_value, 2),
        "damaged_returns": sum(damaged_returns.values()),
    }

    return {
        "year": year,
        **_period_info(p, previous_period(p)),
        "breakdown": unit,
        "organization": org.name,
        "currency": _currency(org),
        "period": {"start": p.start.isoformat(), "end": p.end.isoformat()},
        "snapshot_at": timezone.now().isoformat(),
        "summary": summary,
        "categories": sorted(
            (
                {**v, "name": k, "value": _num(v["value"])}
                for k, v in categories.items()
            ),
            key=lambda x: x["value"],
            reverse=True,
        ),
        "unit_status": sorted(
            ({"status": k, **v} for k, v in unit_status.items()),
            key=lambda x: x["quantity"],
            reverse=True,
        ),
        "monthly": monthly,
        "booking_status": sorted(
            ({"status": k, "count": v} for k, v in booking_status.items()),
            key=lambda x: x["count"],
            reverse=True,
        ),
        "top_by_revenue": top_by_revenue,
        "top_by_bookings": top_by_bookings,
        "idle_products": idle[:15],
        "additions": sorted(
            (
                {
                    "name": (
                        product_by_id[pid].name
                        if pid in product_by_id
                        else f"Product #{pid}"
                    ),
                    "quantity": a["quantity"],
                    "value": _num(a["value"]),
                }
                for pid, a in added_by_product.items()
            ),
            key=lambda x: x["value"],
            reverse=True,
        )[:10],
        "condition": {
            "damaged_returns": sorted(
                (
                    {
                        "name": (
                            product_by_id[pid].name
                            if pid in product_by_id
                            else f"Product #{pid}"
                        ),
                        "quantity": q,
                    }
                    for pid, q in damaged_returns.items()
                ),
                key=lambda x: x["quantity"],
                reverse=True,
            )[:10],
            "checks": len(checks),
            "check_outs": sum(
                1 for c in checks if c["stage"] == HandoverCheck.STAGE_CHECK_OUT
            ),
            "check_ins": sum(
                1 for c in checks if c["stage"] == HandoverCheck.STAGE_CHECK_IN
            ),
            "with_issues": sum(1 for c in checks if c["has_issues"]),
            "incomplete": sum(1 for c in checks if c["is_incomplete"]),
            "unresolved": sum(
                1 for c in checks if c["is_incomplete"] and not c["resolved_at"]
            ),
            "accessory_losses": sorted(
                ({"name": k, **v} for k, v in shortfalls.items()),
                key=lambda x: x["missing"] + x["damaged"],
                reverse=True,
            )[:10],
        },
    }


BUILDERS = {
    "financial": build_financial_report,
    "inventory": build_inventory_report,
}


def headline(report_type, data):
    """Three or four key figures for list views, notifications and emails."""
    s = data.get("summary", {})
    if report_type == "financial":
        return {
            "revenue": s.get("revenue"),
            "expenses": s.get("expenses"),
            "profit": s.get("profit"),
            "margin": s.get("margin"),
        }
    return {
        "inventory_value": s.get("inventory_value"),
        "total_quantity": s.get("total_quantity"),
        "bookings": s.get("bookings"),
        "rental_revenue": s.get("rental_revenue"),
    }
