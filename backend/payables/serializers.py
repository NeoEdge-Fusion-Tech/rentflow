from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from .models import (
    Creditor,
    FundedExpense,
    MoneyReceived,
    Repayment,
    RepaymentAllocation,
)
from . import services

# Add to an expense serializer's Meta.fields (with FundingFieldsMixin).
FUNDING_FIELDS = [
    "funding_source",
    "creditor",
    "creditor_name",
    "creditor_kind",
    "claim_status",
    "review_note",
    "reviewed_by_name",
    "reviewed_at",
    "amount_repaid",
    "amount_outstanding",
    "can_review",
    "pay_by",
    "paid_now",
    "proof_url",
]


class FundingFieldsMixin(serializers.Serializer):
    """Who funded an expense, whether the claim is approved, and how much of
    it the company has repaid. Call `validate_funding(data)` from validate()."""

    creditor = serializers.PrimaryKeyRelatedField(
        queryset=Creditor.objects.all(), allow_null=True, required=False
    )
    creditor_name = serializers.SerializerMethodField()
    creditor_kind = serializers.SerializerMethodField()
    claim_status = serializers.CharField(read_only=True)
    review_note = serializers.CharField(read_only=True)
    reviewed_by_name = serializers.SerializerMethodField()
    reviewed_at = serializers.DateTimeField(read_only=True)
    amount_repaid = serializers.SerializerMethodField()
    amount_outstanding = serializers.SerializerMethodField()
    can_review = serializers.SerializerMethodField()
    proof_url = serializers.SerializerMethodField()

    def get_proof_url(self, obj):
        """The first proof (link or file), for "View proof" (fix list 3)."""
        from django.contrib.contenttypes.models import ContentType

        from attachments.models import Attachment

        if not obj.pk:
            return None
        a = (
            Attachment.objects.filter(
                content_type=ContentType.objects.get_for_model(obj),
                object_id=obj.pk,
            )
            .order_by("-pk")
            .first()
        )
        if a is None:
            return None
        if a.link:
            return a.link
        try:
            url = a.file.url
        except Exception:
            return None
        request = self.context.get("request")
        return (
            request.build_absolute_uri(url) if request and url.startswith("/") else url
        )

    def get_creditor_name(self, obj):
        return obj.creditor.display_name if obj.creditor_id else None

    def get_creditor_kind(self, obj):
        return obj.creditor.kind if obj.creditor_id else None

    def get_reviewed_by_name(self, obj):
        u = obj.reviewed_by
        return (f"{u.first_name} {u.last_name}".strip() or u.email) if u else None

    def get_amount_repaid(self, obj):
        return str(services.repaid_for(obj)) if obj.is_debt else None

    def get_amount_outstanding(self, obj):
        if not obj.is_debt or obj.claim_status != FundedExpense.CLAIM_APPROVED:
            return None
        return str(max(Decimal("0"), services.owed(obj) - services.repaid_for(obj)))

    def get_can_review(self, obj):
        request = self.context.get("request")
        return bool(
            request
            and obj.is_debt
            and obj.claim_status == FundedExpense.CLAIM_PENDING
            and services.can_review(request.user, obj)
        )

    def validate_basics(self, data):
        """What it's for, who was paid and when (fix list 2 and 5)."""
        inst = self.instance

        def current(field):
            if field in data:
                return data[field]
            return getattr(inst, field) if inst is not None else None

        vendor = current("vendor")
        name = (current("name") or "").strip()
        if not vendor and not name:
            raise serializers.ValidationError(
                {"name": "Say what it's for, or who it was paid to."}
            )
        if vendor is not None:
            org = self._org()
            if org is not None and vendor.organization_id != org.pk:
                raise serializers.ValidationError({"vendor": "Not found."})
        # The type follows "Paid to": a vendor's own cost, or an item.
        data["expense_type"] = "vendor" if vendor else "item"
        if inst is None and not data.get("date"):
            raise serializers.ValidationError({"date": "Choose the date."})
        if inst is not None and "date" in data and not data["date"]:
            raise serializers.ValidationError({"date": "Choose the date."})
        return data

    def _org(self):
        if self.instance is not None:
            return self.instance.organization
        request = self.context.get("request")
        return getattr(getattr(request, "user", None), "organization", None)

    def validate_funding(self, data):
        inst = self.instance
        request = self.context.get("request")
        user = getattr(request, "user", None)
        org = self._org()

        def current(field, default=None):
            if field in data:
                return data[field]
            return getattr(inst, field) if inst is not None else default

        funding = current("funding_source", FundedExpense.FUNDING_COMPANY)
        creditor = current("creditor")
        amount = Decimal(str(current("amount", 0) or 0))

        vendor = current("vendor")
        if funding == FundedExpense.FUNDING_COMPANY:
            # Part paid now: the rest is owed to the vendor (fix list 4).
            paid_now = current("paid_now")
            if paid_now is not None:
                paid_now = Decimal(str(paid_now))
                if paid_now < 0:
                    raise serializers.ValidationError(
                        {"paid_now": "Paid now can't be below zero."}
                    )
                if paid_now > amount:
                    raise serializers.ValidationError(
                        {"paid_now": "Paid now can't be more than the amount."}
                    )
                if paid_now == amount:
                    paid_now = None
            if paid_now is not None and vendor is None:
                raise serializers.ValidationError(
                    {
                        "paid_now": "Choose who it was paid to, so the rest "
                        "is owed to them."
                    }
                )
            repaid = (
                services.repaid_for(inst)
                if inst is not None and inst.is_debt
                else Decimal("0")
            )
            if paid_now is None:
                if repaid > 0:
                    raise serializers.ValidationError(
                        {
                            "funding_source": "Part of this has already been repaid, so it can't be switched to company funds."
                        }
                    )
                data["funding_source"] = funding
                data["creditor"] = None
                data["paid_now"] = None
                data["claim_status"] = FundedExpense.CLAIM_APPROVED
                data["pay_by"] = None  # nothing owed, nothing to pay by
                return data
            if repaid > amount - paid_now:
                raise serializers.ValidationError(
                    {
                        "paid_now": f"{repaid:,.2f} of the rest has already been "
                        "paid, so paid now can't be more than "
                        f"{amount - repaid:,.2f}."
                    }
                )
            creditor = services.get_or_create_creditor(
                org, vendor=vendor, created_by=user
            )
            if repaid > 0 and inst.creditor_id != creditor.pk:
                raise serializers.ValidationError(
                    {"vendor": "Part of this has been paid to someone else."}
                )
            data["funding_source"] = funding
            data["creditor"] = creditor
            data["paid_now"] = paid_now
            # The company paid the vendor itself: nothing to approve.
            data["claim_status"] = FundedExpense.CLAIM_APPROVED
            return data
        data["paid_now"] = None

        # A vendor's own cost bought on credit is owed to that vendor (issue
        # 49), unless an outside person is named. Otherwise debts are owed to
        # an outside person: someone who paid, or who supplied it on credit.
        # "Not yet paid": the person in Paid to is owed (fix list 2).
        on_vendor_credit = funding == FundedExpense.FUNDING_CREDIT and vendor
        if (
            on_vendor_credit
            and org is not None
            and (
                creditor is None
                or (
                    creditor.kind == Creditor.KIND_VENDOR
                    and creditor.vendor_id != vendor.pk
                )
            )
        ):
            creditor = services.get_or_create_creditor(
                org, vendor=vendor, created_by=user
            )
        if creditor is None:
            raise serializers.ValidationError(
                {
                    "creditor": (
                        "Choose who is owed for this."
                        if funding == FundedExpense.FUNDING_CREDIT
                        else "Choose who paid for this."
                    )
                }
            )
        if org is None or creditor.organization_id != org.pk:
            raise serializers.ValidationError({"creditor": "Creditor not found."})
        if creditor.kind == Creditor.KIND_VENDOR and not (
            on_vendor_credit and creditor.vendor_id == vendor.pk
        ):
            raise serializers.ValidationError(
                {"creditor": "Choose an outside person, not a vendor."}
            )

        repaid = (
            services.repaid_for(inst)
            if inst is not None and inst.is_debt
            else Decimal("0")
        )
        if repaid > 0:
            if creditor.pk != inst.creditor_id:
                raise serializers.ValidationError(
                    {
                        "creditor": "Part of this has already been repaid to "
                        f"{inst.creditor.display_name}, so who is owed can't change."
                    }
                )
            if amount < repaid:
                raise serializers.ValidationError(
                    {
                        "amount": f"{repaid:,.2f} has already been repaid, so the amount can't be lower than that."
                    }
                )

        data["funding_source"] = funding
        data["creditor"] = creditor

        approve = services.auto_approves(user, creditor)
        new_debt = (
            inst is None
            or not inst.is_debt
            or inst.creditor_id != creditor.pk
            or inst.claim_status == FundedExpense.CLAIM_REJECTED
        )
        if new_debt:
            status = (
                FundedExpense.CLAIM_APPROVED if approve else FundedExpense.CLAIM_PENDING
            )
        elif amount > Decimal(inst.amount) and not approve:
            # Raising an approved amount needs approving again; lowering doesn't.
            status = FundedExpense.CLAIM_PENDING
        else:
            status = inst.claim_status
        if inst is None or status != inst.claim_status or new_debt:
            data["claim_status"] = status
            data["reviewed_by"] = (
                user if status == FundedExpense.CLAIM_APPROVED else None
            )
            data["reviewed_at"] = (
                timezone.now() if status == FundedExpense.CLAIM_APPROVED else None
            )
            data["review_note"] = None
        return data


class CreditorSerializer(serializers.ModelSerializer):
    display_name = serializers.ReadOnlyField()

    class Meta:
        model = Creditor
        fields = [
            "creditor_id",
            "kind",
            "user",
            "vendor",
            "name",
            "phone",
            "email",
            "display_name",
        ]
        read_only_fields = ["kind"]


class RepaymentAllocationSerializer(serializers.ModelSerializer):
    kind = serializers.SerializerMethodField()
    expense_id = serializers.SerializerMethodField()
    expense_name = serializers.SerializerMethodField()

    class Meta:
        model = RepaymentAllocation
        fields = ["allocation_id", "kind", "expense_id", "expense_name", "amount"]

    def get_kind(self, obj):
        return obj.kind

    def get_expense_id(self, obj):
        return obj.event_expense_id or obj.general_expense_id or obj.money_received_id

    def get_expense_name(self, obj):
        return obj.expense.name


class RepaymentSerializer(serializers.ModelSerializer):
    allocations = RepaymentAllocationSerializer(many=True, read_only=True)
    creditor_name = serializers.ReadOnlyField(source="creditor.display_name")
    bank_account_name = serializers.SerializerMethodField()
    recorded_by_name = serializers.SerializerMethodField()

    class Meta:
        model = Repayment
        fields = [
            "repayment_id",
            "creditor",
            "creditor_name",
            "amount",
            "date",
            "bank_account",
            "bank_account_name",
            "reference",
            "note",
            "recorded_by_name",
            "created_at",
            "allocations",
        ]

    def get_bank_account_name(self, obj):
        b = obj.bank_account
        return f"{b.bank_name} · {b.account_number}" if b else None

    def get_recorded_by_name(self, obj):
        u = obj.recorded_by
        return (f"{u.first_name} {u.last_name}".strip() or u.email) if u else None


class MoneyReceivedSerializer(serializers.ModelSerializer):
    """Cash someone gave the company that it must pay back."""

    creditor_name = serializers.ReadOnlyField(source="creditor.display_name")
    creditor_kind = serializers.ReadOnlyField(source="creditor.kind")
    bank_account_name = serializers.SerializerMethodField()
    recorded_by_name = serializers.SerializerMethodField()
    amount_repaid = serializers.SerializerMethodField()
    amount_outstanding = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()

    class Meta:
        model = MoneyReceived
        fields = [
            "money_received_id",
            "creditor",
            "creditor_name",
            "creditor_kind",
            "amount",
            "date",
            "purpose",
            "pay_by",
            "bank_account",
            "bank_account_name",
            "reference",
            "note",
            "recorded_by_name",
            "created_at",
            "amount_repaid",
            "amount_outstanding",
            "status",
        ]

    def _repaid(self, obj):
        if not hasattr(obj, "_repaid_cache"):
            obj._repaid_cache = services.repaid_for(obj)
        return obj._repaid_cache

    def get_bank_account_name(self, obj):
        b = obj.bank_account
        return f"{b.bank_name} · {b.account_number}" if b else None

    def get_recorded_by_name(self, obj):
        u = obj.recorded_by
        return (f"{u.first_name} {u.last_name}".strip() or u.email) if u else None

    def get_amount_repaid(self, obj):
        return str(self._repaid(obj))

    def get_amount_outstanding(self, obj):
        return str(max(Decimal("0"), Decimal(obj.amount) - self._repaid(obj)))

    def get_status(self, obj):
        return services.debt_status(obj.claim_status, obj.amount, self._repaid(obj))

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("Enter an amount greater than zero.")
        return value

    def validate(self, data):
        org = self.context["organization"]
        inst = self.instance
        creditor = data.get("creditor", inst.creditor if inst else None)
        if creditor is None:
            raise serializers.ValidationError(
                {"creditor": "Choose who the money came from."}
            )
        if creditor.organization_id != org.pk:
            raise serializers.ValidationError({"creditor": "Not found."})
        bank = data.get("bank_account")
        if bank is not None and bank.organization_id != org.pk:
            raise serializers.ValidationError({"bank_account": "Not found."})
        if inst is not None:
            repaid = services.repaid_for(inst)
            if repaid > 0:
                if creditor.pk != inst.creditor_id:
                    raise serializers.ValidationError(
                        {
                            "creditor": "Part of this has been repaid, so who it came from can't change."
                        }
                    )
                if Decimal(data.get("amount", inst.amount)) < repaid:
                    raise serializers.ValidationError(
                        {
                            "amount": f"{repaid:,.2f} has already been repaid; the amount can't be lower."
                        }
                    )
        return data
