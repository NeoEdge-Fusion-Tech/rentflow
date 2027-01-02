"""API for what the company owes.

* /creditors/          people the company can owe, with balances
* /creditors/choices/  lightweight list for pickers (any team member)
* /creditors/<id>/     one creditor's ledger: debts and repayments
* /received/           money someone lent or advanced the company
* /repayments/         record (oldest-first or a manual split), list, undo
* /repayments/preview/ how an amount would be split, before saving
* /claims/             debts awaiting approval; approve / reject
* /me/                 what the company owes the signed-in member
* /summary/            totals and aging for the payables dashboard
* /members/            team members, for "who paid?"
"""

from datetime import date
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from users.permissions import HasModulePermission

from . import services
from .models import (
    Creditor,
    FundedExpense,
    MoneyReceived,
    Repayment,
    RepaymentAllocation,
)
from .serializers import (
    CreditorSerializer,
    MoneyReceivedSerializer,
    RepaymentSerializer,
)


def _org(request):
    org = getattr(request.user, "organization", None)
    if org is None:
        from rest_framework.exceptions import PermissionDenied

        raise PermissionDenied("No organization associated with user.")
    return org


def _money(value):
    return str(Decimal(value).quantize(Decimal("0.01")))


def _pay_by(e):
    """The pay-by date: the one set on the debt, else (for a vendor's
    project cost) the event start, when the first part is due."""
    if getattr(e, "pay_by", None):
        return e.pay_by
    event = getattr(e, "event", None) if getattr(e, "event_id", None) else None
    if event is not None and getattr(e, "before_event_payment_percentage", None):
        return event.start_date
    return None


def _due(item):
    """pay_by and days_late for a debt still owed (issue 22)."""
    e = item["expense"]
    pay_by = _pay_by(e)
    late = 0
    if pay_by and item["outstanding"] > 0 and item["status"] != "closed":
        late = max(0, (timezone.localdate() - pay_by).days)
    return {"pay_by": pay_by, "days_late": late}


def _vendor_schedule(e, item):
    """A vendor's before/after-event terms as two amounts with dates, so
    Payables says what is due before the event (issue 50). Repayments are
    counted against the first part first."""
    before = getattr(e, "before_event_amount", None)
    if before is None or not getattr(e, "event_id", None):
        return None
    before = Decimal(before)
    after = Decimal(e.amount) - before
    # Paid now counts against the part due before the event first.
    repaid = Decimal(item["repaid"]) + (
        Decimal(e.paid_now) if getattr(e, "is_part_paid", False) else Decimal("0")
    )
    first_left = max(Decimal("0"), before - repaid)
    second_left = max(Decimal("0"), after - max(Decimal("0"), repaid - before))
    event = e.event
    return [
        {
            "label": "Before the event",
            "amount": _money(before),
            "outstanding": _money(first_left),
            "due": event.start_date,
        },
        {
            "label": "After the event",
            "amount": _money(after),
            "outstanding": _money(second_left),
            "due": event.end_date or event.start_date,
        },
    ]


def _debt_row(item):
    e = item["expense"]
    row = {
        "kind": item["kind"],
        "expense_id": e.pk,
        "name": e.name,
        "date": e.date or e.created_at.date(),
        "amount": _money(services.owed(e)),
        # The whole cost, when only part of it is owed (fix list 4).
        "full_amount": _money(e.amount),
        "paid_now": _money(e.paid_now) if getattr(e, "is_part_paid", False) else None,
        "repaid": _money(item["repaid"]),
        "outstanding": (
            _money(item["outstanding"])
            if e.claim_status == FundedExpense.CLAIM_APPROVED
            else None
        ),
        "funding_source": e.funding_source,
        "claim_status": e.claim_status,
        "review_note": e.review_note,
        "creditor": e.creditor_id,
        "creditor_name": e.creditor.display_name if e.creditor_id else None,
        "status": item["status"],
        "closed_on": item["closed_on"],
        **_due(item),
    }
    if item["kind"] == "event":
        row["event_id"] = e.event_id
        row["event_name"] = e.event.name if e.event_id else None
        row["schedule"] = _vendor_schedule(e, item)
    if item["kind"] == "received":
        row["reference"] = e.reference
    return row


def _balance_row(creditor, b):
    return {
        **CreditorSerializer(creditor).data,
        "owed": _money(b["owed"]),
        "repaid": _money(b["repaid"]),
        "outstanding": _money(b["outstanding"]),
        "pending": _money(b["pending"]),
        # Everything owed has been paid back.
        "settled": b["owed"] > 0 and b["outstanding"] <= 0 and b["pending"] <= 0,
    }


def _ledger(org, creditor):
    items = services.debts(
        org,
        creditor,
        statuses=[c for c, _ in FundedExpense.CLAIM_CHOICES],
    )
    b = services.creditor_balances(org)[creditor.pk]
    return {
        **_balance_row(creditor, b),
        "debts": [_debt_row(i) for i in items],
        "repayments": RepaymentSerializer(
            creditor.repayments.select_related(
                "bank_account", "recorded_by"
            ).prefetch_related(*ALLOCATION_PREFETCH),
            many=True,
        ).data,
    }


ALLOCATION_PREFETCH = (
    "allocations__general_expense",
    "allocations__event_expense",
    "allocations__money_received",
)


class PayablesPermission(HasModulePermission):
    """Balances and repayments are financial records: admins, or roles with
    the payments module."""


class CreditorListView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def get(self, request):
        org = _org(request)
        balances = services.creditor_balances(org)
        creditors = Creditor.objects.filter(organization=org).select_related(
            "user", "vendor"
        )
        rows = [_balance_row(c, balances[c.pk]) for c in creditors]
        # Someone the company never owed anything (e.g. their only expense
        # was deleted) isn't a payable at all.
        rows = [r for r in rows if Decimal(r["owed"]) > 0 or Decimal(r["pending"]) > 0]
        if request.query_params.get("owing") == "true":
            rows = [
                r
                for r in rows
                if Decimal(r["outstanding"]) > 0 or Decimal(r["pending"]) > 0
            ]
        rows.sort(key=lambda r: -Decimal(r["outstanding"]))
        return Response(rows)


class CreditorChoicesView(APIView):
    """Anyone recording an expense picks who paid, so this is open to every
    member. Creating returns the existing record for a member or vendor."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        org = _org(request)
        qs = Creditor.objects.filter(organization=org).select_related("user", "vendor")
        kind = request.query_params.get("kind")
        if kind:
            qs = qs.filter(kind=kind)
        return Response(CreditorSerializer(qs, many=True).data)

    def post(self, request):
        org = _org(request)
        user_id = request.data.get("user")
        vendor_id = request.data.get("vendor")
        if user_id:
            user = get_object_or_404(services.org_members(org), pk=user_id)
            creditor = services.get_or_create_creditor(
                org, user=user, created_by=request.user
            )
        elif vendor_id:
            from users.models import Vendor

            vendor = get_object_or_404(Vendor, pk=vendor_id, organization=org)
            creditor = services.get_or_create_creditor(
                org, vendor=vendor, created_by=request.user
            )
        else:
            name = (request.data.get("name") or "").strip()
            if not name:
                return Response(
                    {"name": "Enter the person's or business's name."}, status=400
                )
            creditor = Creditor.objects.create(
                organization=org,
                kind=Creditor.KIND_OTHER,
                name=name[:255],
                phone=(request.data.get("phone") or "").strip()[:30] or None,
                email=(request.data.get("email") or "").strip() or None,
                created_by=request.user,
            )
        return Response(CreditorSerializer(creditor).data, status=201)


class CreditorDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def get(self, request, pk):
        org = _org(request)
        creditor = get_object_or_404(Creditor, pk=pk, organization=org)
        return Response(_ledger(org, creditor))

    def patch(self, request, pk):
        org = _org(request)
        creditor = get_object_or_404(Creditor, pk=pk, organization=org)
        for field in ("name", "phone", "email"):
            if field in request.data:
                setattr(
                    creditor, field, (request.data.get(field) or "").strip() or None
                )
        if creditor.kind == Creditor.KIND_OTHER and not creditor.name:
            return Response({"name": "A name is required."}, status=400)
        creditor.name = creditor.name or ""
        creditor.save()
        return Response(CreditorSerializer(creditor).data)


def _parse_amount(raw):
    try:
        return Decimal(str(raw)).quantize(Decimal("0.01"))
    except (InvalidOperation, TypeError, ValueError):
        return None


def _plan_rows(plan):
    return [{**_debt_row(item), "allocate": _money(part)} for item, part in plan]


class RepaymentPreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def get(self, request):
        org = _org(request)
        creditor = get_object_or_404(
            Creditor, pk=request.query_params.get("creditor"), organization=org
        )
        amount = _parse_amount(request.query_params.get("amount"))
        if amount is None:
            return Response({"error": "Enter a valid amount."}, status=400)
        try:
            plan = services.plan_allocation(creditor, amount)
        except services.AllocationError as e:
            return Response({"error": str(e)}, status=400)
        return Response({"amount": _money(amount), "allocations": _plan_rows(plan)})


class RepaymentListView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def get(self, request):
        org = _org(request)
        qs = (
            Repayment.objects.filter(organization=org)
            .select_related(
                "creditor__user", "creditor__vendor", "bank_account", "recorded_by"
            )
            .prefetch_related(*ALLOCATION_PREFETCH)
        )
        creditor = request.query_params.get("creditor")
        if creditor:
            qs = qs.filter(creditor_id=creditor)
        return Response(RepaymentSerializer(qs[:500], many=True).data)

    @transaction.atomic
    def post(self, request):
        """Body: creditor, amount, date, bank_account?, reference?, note?,
        allocations? [{kind: general|event|received, expense_id, amount}]. Without
        allocations the amount settles the oldest debts first."""
        org = _org(request)
        creditor = get_object_or_404(
            Creditor.objects.select_for_update(),
            pk=request.data.get("creditor"),
            organization=org,
        )
        amount = _parse_amount(request.data.get("amount"))
        if amount is None or amount <= 0:
            return Response({"error": "Enter an amount greater than zero."}, status=400)
        try:
            paid_on = date.fromisoformat(
                str(request.data.get("date") or timezone.localdate())
            )
        except ValueError:
            return Response({"error": "Enter a valid date."}, status=400)
        # Money paid in the future hasn't been paid (issue 21).
        if paid_on > timezone.localdate():
            return Response(
                {"error": "The repayment date can't be in the future."}, status=400
            )

        bank_account = None
        if request.data.get("bank_account"):
            from users.models import BankAccount

            bank_account = get_object_or_404(
                BankAccount, pk=request.data["bank_account"], organization=org
            )

        manual = request.data.get("allocations")
        try:
            if manual:
                plan = services.check_manual_allocation(
                    creditor,
                    amount,
                    [
                        (a.get("kind"), a.get("expense_id"), a.get("amount"))
                        for a in manual
                    ],
                )
            else:
                plan = services.plan_allocation(creditor, amount)
        except (services.AllocationError, TypeError, ValueError, InvalidOperation) as e:
            return Response({"error": str(e) or "Invalid split."}, status=400)

        repayment = Repayment.objects.create(
            organization=org,
            creditor=creditor,
            amount=amount,
            date=paid_on,
            bank_account=bank_account,
            reference=(request.data.get("reference") or "").strip()[:255] or None,
            note=(request.data.get("note") or "").strip() or None,
            recorded_by=request.user,
        )
        RepaymentAllocation.objects.bulk_create(
            [
                RepaymentAllocation(
                    repayment=repayment,
                    **{services.allocation_field(item["expense"]): item["expense"]},
                    amount=part,
                )
                for item, part in plan
            ]
        )
        return Response(RepaymentSerializer(repayment).data, status=201)


class RepaymentDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def get(self, request, pk):
        repayment = get_object_or_404(Repayment, pk=pk, organization=_org(request))
        return Response(RepaymentSerializer(repayment).data)

    def delete(self, request, pk):
        """Undo a repayment recorded by mistake: the debts it settled are
        owed again."""
        if not services.is_org_admin(request.user):
            return Response(
                {"error": "Only admins can remove a repayment."}, status=403
            )
        repayment = get_object_or_404(Repayment, pk=pk, organization=_org(request))
        repayment.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class MoneyReceivedListView(APIView):
    """Record cash someone lent or advanced the company. It is owed back
    until repayments close it."""

    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def get(self, request):
        org = _org(request)
        qs = MoneyReceived.objects.filter(organization=org).select_related(
            "creditor__user", "creditor__vendor", "bank_account", "recorded_by"
        )
        creditor = request.query_params.get("creditor")
        if creditor:
            qs = qs.filter(creditor_id=creditor)
        rows = MoneyReceivedSerializer(qs[:500], many=True).data
        wanted = request.query_params.get("status")
        if wanted:
            rows = [r for r in rows if r["status"] == wanted]
        return Response(rows)

    def post(self, request):
        org = _org(request)
        ser = MoneyReceivedSerializer(
            data=request.data, context={"organization": org, "request": request}
        )
        ser.is_valid(raise_exception=True)
        record = ser.save(organization=org, recorded_by=request.user)
        return Response(MoneyReceivedSerializer(record).data, status=201)


class MoneyReceivedDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    def _get(self, request, pk):
        return get_object_or_404(MoneyReceived, pk=pk, organization=_org(request))

    def get(self, request, pk):
        return Response(MoneyReceivedSerializer(self._get(request, pk)).data)

    def patch(self, request, pk):
        record = self._get(request, pk)
        ser = MoneyReceivedSerializer(
            record,
            data=request.data,
            partial=True,
            context={"organization": record.organization, "request": request},
        )
        ser.is_valid(raise_exception=True)
        ser.save()
        return Response(MoneyReceivedSerializer(record).data)

    def delete(self, request, pk):
        record = self._get(request, pk)
        if services.repaid_for(record) > 0:
            return Response(
                {"error": "Part of this has been repaid. Undo those repayments first."},
                status=400,
            )
        record.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ClaimListView(APIView):
    """Debts awaiting approval. Admins see all; others see their own."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        org = _org(request)
        wanted = request.query_params.get("status", FundedExpense.CLAIM_PENDING)
        items = services.debts(org, statuses=[wanted])
        if not services.is_org_admin(request.user):
            items = [
                i
                for i in items
                if i["expense"].creditor.user_id == request.user.pk
                or i["expense"].created_by_id == request.user.pk
            ]
        rows = []
        for i in items:
            row = _debt_row(i)
            row["can_review"] = services.can_review(request.user, i["expense"])
            rows.append(row)
        return Response(rows)


class ClaimReviewView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, kind, pk, decision):
        org = _org(request)
        model = services.expense_models().get(kind)
        if model is None or decision not in ("approve", "reject"):
            return Response(status=404)
        expense = get_object_or_404(model, pk=pk, organization=org)
        if not expense.is_debt:
            return Response({"error": "This expense isn't owed to anyone."}, status=400)
        if not services.can_review(request.user, expense):
            return Response(
                {"error": "Only an admin other than the person owed can review this."},
                status=403,
            )
        note = (request.data.get("note") or "").strip()
        if decision == "reject":
            if not note:
                return Response({"note": "Say why it's rejected."}, status=400)
            if services.repaid_for(expense) > 0:
                return Response(
                    {
                        "error": "Part of this has already been repaid; it can't be rejected."
                    },
                    status=400,
                )
            expense.claim_status = FundedExpense.CLAIM_REJECTED
        else:
            expense.claim_status = FundedExpense.CLAIM_APPROVED
        expense.review_note = note or None
        expense.reviewed_by = request.user
        expense.reviewed_at = timezone.now()
        expense.save(
            update_fields=["claim_status", "review_note", "reviewed_by", "reviewed_at"]
        )
        return Response(_debt_row(services.debt_item(expense)))


class OwedToMeView(APIView):
    """What the company owes the signed-in member: open to every member,
    showing only their own record."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        org = _org(request)
        creditor = Creditor.objects.filter(organization=org, user=request.user).first()
        if creditor is None:
            return Response(
                {
                    "owed": "0.00",
                    "repaid": "0.00",
                    "outstanding": "0.00",
                    "pending": "0.00",
                    "debts": [],
                    "repayments": [],
                }
            )
        return Response(_ledger(org, creditor))


class SummaryView(APIView):
    permission_classes = [permissions.IsAuthenticated, PayablesPermission]
    required_module = "payments"

    BUCKETS = [(30, "0-30"), (60, "31-60"), (90, "61-90"), (None, "90+")]

    def get(self, request):
        org = _org(request)
        today = timezone.localdate()
        aging = {label: Decimal("0") for _, label in self.BUCKETS}
        outstanding = Decimal("0")
        by_source = {
            s: Decimal("0")
            for s in (*FundedExpense.DEBT_SOURCES, MoneyReceived.funding_source)
        }
        # Every approved debt ever recorded: total owed = repaid + still owed.
        total_owed = Decimal("0")
        total_repaid = Decimal("0")
        # Past their pay-by date, and due in the next 7 days (issue 22).
        late_amount = due_soon_amount = Decimal("0")
        late_count = due_soon_count = 0
        for item in services.debts(org):
            total_owed += services.owed(item["expense"])
            total_repaid += item["repaid"]
            if item["outstanding"] <= 0:
                continue
            e = item["expense"]
            outstanding += item["outstanding"]
            # A part-paid company expense is owed to a vendor, like credit.
            source = (
                FundedExpense.FUNDING_CREDIT
                if e.funding_source == FundedExpense.FUNDING_COMPANY
                else e.funding_source
            )
            by_source[source] += item["outstanding"]
            pay_by = _pay_by(e)
            if pay_by and pay_by < today:
                late_amount += item["outstanding"]
                late_count += 1
            elif pay_by and (pay_by - today).days <= 7:
                due_soon_amount += item["outstanding"]
                due_soon_count += 1
            age = (today - (e.date or e.created_at.date())).days
            for limit, label in self.BUCKETS:
                if limit is None or age <= limit:
                    aging[label] += item["outstanding"]
                    break
        pending = services.debts(org, statuses=[FundedExpense.CLAIM_PENDING])
        month_start = today.replace(day=1)
        repaid_this_month = sum(
            (
                r.amount
                for r in Repayment.objects.filter(
                    organization=org, date__gte=month_start
                )
            ),
            Decimal("0"),
        )
        return Response(
            {
                "total_owed": _money(total_owed),
                "total_repaid": _money(total_repaid),
                "outstanding": _money(outstanding),
                "owed_to_people": _money(by_source[FundedExpense.FUNDING_OTHER]),
                "owed_to_vendors": _money(by_source[FundedExpense.FUNDING_CREDIT]),
                "owed_for_money_received": _money(
                    by_source[MoneyReceived.funding_source]
                ),
                "pending_claims": len(pending),
                "pending_amount": _money(
                    sum((services.owed(i["expense"]) for i in pending), Decimal("0"))
                ),
                "repaid_this_month": _money(repaid_this_month),
                "late_count": late_count,
                "late_amount": _money(late_amount),
                "due_soon_count": due_soon_count,
                "due_soon_amount": _money(due_soon_amount),
                "aging": [{"bucket": k, "amount": _money(v)} for k, v in aging.items()],
            }
        )


class MemberListView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        org = _org(request)
        return Response(
            [
                {
                    "id": u.pk,
                    "name": f"{u.first_name} {u.last_name}".strip() or u.email,
                    "email": u.email,
                }
                for u in services.org_members(org).order_by("first_name", "email")
            ]
        )
