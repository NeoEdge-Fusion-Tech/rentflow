"""Rules for what the company owes: approval, balances and repayment splits.

Everything is summed from RepaymentAllocation rows at read time; nothing
here stores a running total.
"""

from collections import defaultdict
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.db.models import F, Max, Q, Sum

from .models import Creditor, FundedExpense, MoneyReceived, RepaymentAllocation

ZERO = Decimal("0")


# --- who may do what --------------------------------------------------------


def is_org_admin(user):
    return bool(user and (user.is_superuser or getattr(user, "role", None) == "admin"))


def org_members(org):
    """Active people in the organization (not clients)."""
    User = get_user_model()
    return (
        User.objects.filter(Q(organization=org) | Q(organizations=org))
        .exclude(role="customer")
        .filter(is_active=True, is_deleted=False)
        .distinct()
    )


def other_admins(org, user):
    return org_members(org).filter(role="admin").exclude(pk=user.pk)


def auto_approves(user, creditor):
    """Whether a debt recorded by `user` in favour of `creditor` needs no
    review. An admin recording it for someone else is vouching for it; nobody
    approves their own claim unless there is no other admin to ask."""
    if not is_org_admin(user):
        return False
    if creditor.user_id and creditor.user_id == user.pk:
        return not other_admins(creditor.organization, user).exists()
    return True


def can_review(user, expense):
    """Admins review claims, but never their own."""
    if not is_org_admin(user):
        return False
    creditor = expense.creditor
    return not (creditor and creditor.user_id == user.pk)


# --- expenses ---------------------------------------------------------------


def expense_models():
    from events.models import ExpenseLineItem
    from payment.models import GeneralExpense

    return {"general": GeneralExpense, "event": ExpenseLineItem}


DEBT_MODEL_KINDS = {
    "expenselineitem": "event",
    "generalexpense": "general",
    "moneyreceived": "received",
}
ALLOCATION_FIELDS = {
    "general": "general_expense",
    "event": "event_expense",
    "received": "money_received",
}


def debt_models():
    """Everything the company can owe on: expenses, and money received."""
    return {**expense_models(), "received": MoneyReceived}


def expense_kind(expense):
    return DEBT_MODEL_KINDS[expense._meta.model_name]


def allocation_field(expense):
    return ALLOCATION_FIELDS[expense_kind(expense)]


def repaid_for(expense):
    if not expense.pk:
        return ZERO
    return (
        RepaymentAllocation.objects.filter(
            **{allocation_field(expense): expense}
        ).aggregate(t=Sum("amount"))["t"]
        or ZERO
    )


def repaid_map(kind, ids):
    """{id: (amount repaid, date of the latest repayment)} for many debts of
    one kind at once."""
    field = f"{ALLOCATION_FIELDS[kind]}_id"
    rows = (
        RepaymentAllocation.objects.filter(**{f"{field}__in": list(ids)})
        .values(field)
        .annotate(t=Sum("amount"), last=Max("repayment__date"))
    )
    return {r[field]: (r["t"], r["last"]) for r in rows}


def owed(record):
    """What the company owes on a record: all of a debt, the unpaid part of a
    part-paid company expense (fix list 4)."""
    value = getattr(record, "owed_amount", None)
    return Decimal(record.amount if value is None else value)


def debt_status(claim_status, amount, repaid):
    """open, part_paid or closed for an approved debt; else the claim status."""
    if claim_status != FundedExpense.CLAIM_APPROVED:
        return claim_status
    if repaid <= 0:
        return "open"
    return "closed" if repaid >= Decimal(amount) else "part_paid"


def debt_item(record):
    """The debts() entry for one expense or money-received record."""
    r, last = repaid_map(expense_kind(record), [record.pk]).get(record.pk, (ZERO, None))
    status = debt_status(record.claim_status, owed(record), r)
    return {
        "kind": expense_kind(record),
        "expense": record,
        "repaid": r,
        "outstanding": max(ZERO, owed(record) - r),
        "status": status,
        "closed_on": last if status == "closed" else None,
    }


def debts(org, creditor=None, statuses=(FundedExpense.CLAIM_APPROVED,)):
    """Everything owed (expenses paid by others or on credit, and money
    received), with repaid/outstanding attached, oldest first. Each item:
    dict(kind, expense, repaid, outstanding, status, closed_on)."""
    items = []
    for kind, model in debt_models().items():
        if kind == "received":
            # Money received is never a claim: it is always approved.
            if FundedExpense.CLAIM_APPROVED not in statuses:
                continue
            qs = model.objects.filter(organization=org)
        else:
            qs = model.objects.filter(
                Q(funding_source__in=FundedExpense.DEBT_SOURCES)
                | Q(
                    funding_source=FundedExpense.FUNDING_COMPANY,
                    paid_now__isnull=False,
                    paid_now__lt=F("amount"),
                    creditor__isnull=False,
                ),
                organization=org,
                claim_status__in=statuses,
            )
        qs = qs.select_related("creditor", "creditor__user", "creditor__vendor")
        if creditor is not None:
            qs = qs.filter(creditor=creditor)
        if kind == "event":
            qs = qs.select_related("event", "vendor")
        records = list(qs)
        repaid = repaid_map(kind, [e.pk for e in records])
        for e in records:
            r, last = repaid.get(e.pk, (ZERO, None))
            status = debt_status(e.claim_status, owed(e), r)
            items.append(
                {
                    "kind": kind,
                    "expense": e,
                    "repaid": r,
                    "outstanding": max(ZERO, owed(e) - r),
                    "status": status,
                    "closed_on": last if status == "closed" else None,
                }
            )
    items.sort(
        key=lambda i: (
            i["expense"].date or i["expense"].created_at.date(),
            i["expense"].created_at,
        )
    )
    return items


def creditor_balances(org):
    """{creditor id: {owed, repaid, outstanding, pending}}; owed counts only
    approved debts, pending is the total of claims awaiting approval."""
    out = defaultdict(
        lambda: {"owed": ZERO, "repaid": ZERO, "outstanding": ZERO, "pending": ZERO}
    )
    for item in debts(
        org,
        statuses=(FundedExpense.CLAIM_APPROVED, FundedExpense.CLAIM_PENDING),
    ):
        e = item["expense"]
        b = out[e.creditor_id]
        if e.claim_status == FundedExpense.CLAIM_PENDING:
            b["pending"] += owed(e)
            continue
        b["owed"] += owed(e)
        b["repaid"] += item["repaid"]
        b["outstanding"] += item["outstanding"]
    return out


# --- repayments -------------------------------------------------------------


class AllocationError(ValueError):
    pass


def plan_allocation(creditor, amount):
    """Split `amount` over the creditor's open debts, oldest first.
    Returns [(item, amount)] with item from debts()."""
    amount = Decimal(str(amount))
    if amount <= 0:
        raise AllocationError("Enter an amount greater than zero.")
    open_items = [
        i for i in debts(creditor.organization, creditor) if i["outstanding"] > 0
    ]
    total = sum((i["outstanding"] for i in open_items), ZERO)
    if amount > total:
        raise AllocationError(
            f"That is more than the {total:,.2f} the company owes "
            f"{creditor.display_name}."
        )
    plan, left = [], amount
    for item in open_items:
        if left <= 0:
            break
        take = min(left, item["outstanding"])
        plan.append((item, take))
        left -= take
    return plan


def check_manual_allocation(creditor, amount, allocations):
    """Validate a hand-made split. `allocations` is [(kind, expense id, amount)].
    Returns [(item, amount)] like plan_allocation."""
    amount = Decimal(str(amount))
    open_items = {
        (i["kind"], i["expense"].pk): i for i in debts(creditor.organization, creditor)
    }
    plan, seen, total = [], set(), ZERO
    for kind, pk, part in allocations:
        part = Decimal(str(part))
        key = (kind, int(pk))
        item = open_items.get(key)
        if item is None:
            raise AllocationError("One of the items isn't an open debt to this person.")
        if key in seen:
            raise AllocationError("An item is listed twice.")
        seen.add(key)
        if part <= 0:
            continue
        if part > item["outstanding"]:
            raise AllocationError(
                f"{item['expense'].name}: only {item['outstanding']:,.2f} is outstanding."
            )
        plan.append((item, part))
        total += part
    if total != amount:
        raise AllocationError(
            f"The split adds up to {total:,.2f}, not the {amount:,.2f} being repaid."
        )
    return plan


def get_or_create_creditor(org, *, user=None, vendor=None, created_by=None):
    if user is not None:
        creditor, _ = Creditor.objects.get_or_create(
            organization=org,
            user=user,
            defaults={"kind": Creditor.KIND_MEMBER, "created_by": created_by},
        )
        return creditor
    if vendor is not None:
        creditor, _ = Creditor.objects.get_or_create(
            organization=org,
            vendor=vendor,
            defaults={"kind": Creditor.KIND_VENDOR, "created_by": created_by},
        )
        return creditor
    raise ValueError("user or vendor is required")
