from rest_framework import serializers
from django.db.models import Sum
from users.mixins import TenantSerializerMixin
from payables.serializers import FUNDING_FIELDS, FundingFieldsMixin
from users.serializers import VendorSerializer, ClientSerializer
from feedback.models import FeedbackForm, ProjectFeedback
from .models import Event, ExpenseLineItem, ChecklistTask, VendorReview


class ExpenseLineItemSerializer(
    TenantSerializerMixin, FundingFieldsMixin, serializers.ModelSerializer
):
    vendor_details = VendorSerializer(source="vendor", read_only=True)
    before_event_amount = serializers.DecimalField(
        max_digits=20, decimal_places=2, read_only=True
    )
    after_event_amount = serializers.DecimalField(
        max_digits=20, decimal_places=2, read_only=True
    )
    before_event_payment_percentage = serializers.FloatField(read_only=True)
    after_event_payment_percentage = serializers.FloatField(read_only=True)

    class Meta:
        model = ExpenseLineItem
        fields = [
            "expense_id",
            "event",
            "expense_type",
            "vendor",
            "vendor_details",
            "name",
            "amount",
            "planned_amount",
            "before_event_amount",
            "after_event_amount",
            "before_event_payment_percentage",
            "after_event_payment_percentage",
            "description",
            "date",
            "created_at",
            "updated_at",
            *FUNDING_FIELDS,
        ]
        read_only_fields = [
            "planned_amount",
            "created_at",
            "updated_at",
            "before_event_amount",
            "after_event_amount",
            "before_event_payment_percentage",
            "after_event_payment_percentage",
        ]
        extra_kwargs = {"name": {"required": False, "allow_blank": True}}

    def validate(self, data):
        expense_type = data.get("expense_type") or (
            self.instance.expense_type if self.instance else None
        )
        vendor = data.get("vendor") or (self.instance.vendor if self.instance else None)
        name = data.get("name") or (self.instance.name if self.instance else None)
        if expense_type == "vendor" and not vendor:
            raise serializers.ValidationError(
                {"vendor": "A vendor is required for vendor-type expenses."}
            )
        if expense_type == "item" and not name:
            raise serializers.ValidationError(
                {"name": "An item name is required for item-type expenses."}
            )
        return self.validate_funding(data)


class EventSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    client_details = serializers.SerializerMethodField()
    revenue = serializers.SerializerMethodField()
    total_expenses = serializers.SerializerMethodField()
    profit = serializers.SerializerMethodField()
    # Profit counts what was invoiced; these say how much of it is in hand.
    amount_received = serializers.SerializerMethodField()
    amount_unpaid = serializers.SerializerMethodField()
    feedback_template_id = serializers.IntegerField(
        write_only=True, required=False, allow_null=True
    )
    invoices_data = serializers.SerializerMethodField()

    class Meta:
        model = Event
        fields = [
            "event_id",
            "organization",
            "name",
            "description",
            "status",
            "start_date",
            "end_date",
            "invoices",
            "invoices_data",
            "client_details",
            "revenue",
            "total_expenses",
            "profit",
            "amount_received",
            "amount_unpaid",
            "created_at",
            "updated_at",
            "feedback_template_id",
        ]
        read_only_fields = ["created_at", "updated_at", "organization"]
        extra_kwargs = {
            "invoices": {"required": False},
        }

    def get_client_details(self, obj):
        first_invoice = obj.invoices.first()
        if first_invoice and first_invoice.client:
            return ClientSerializer(first_invoice.client).data
        return None

    def get_invoices_data(self, obj):
        return [
            {
                "invoice_id": inv.invoice_id,
                "invoice_number": inv.invoice_number,
                "total_amount": str(inv.total_amount),
            }
            for inv in obj.invoices.all()
        ]

    def get_revenue(self, obj):
        return sum(inv.total_amount for inv in obj.invoices.all())

    def get_total_expenses(self, obj):
        # A rejected claim isn't a company cost.
        return (
            obj.expenses.exclude(claim_status="rejected").aggregate(
                total=Sum("amount")
            )["total"]
            or 0
        )

    def get_profit(self, obj):
        revenue = self.get_revenue(obj)
        expenses = self.get_total_expenses(obj)
        return revenue - expenses

    def get_amount_received(self, obj):
        return sum(inv.amount_paid or 0 for inv in obj.invoices.all())

    def get_amount_unpaid(self, obj):
        return max(0, self.get_revenue(obj) - self.get_amount_received(obj))

    def create(self, validated_data):
        feedback_template_id = validated_data.pop("feedback_template_id", None)
        invoices = validated_data.pop("invoices", [])
        event = super().create(validated_data)
        if invoices:
            event.invoices.set(invoices)
        if feedback_template_id:
            try:
                form = FeedbackForm.objects.get(
                    id=feedback_template_id, organization=event.organization
                )
                ProjectFeedback.objects.create(event=event, form=form)
            except FeedbackForm.DoesNotExist:
                pass
        return event

    def update(self, instance, validated_data):
        feedback_template_id = validated_data.pop("feedback_template_id", None)
        invoices = validated_data.pop("invoices", None)
        instance = super().update(instance, validated_data)
        if invoices is not None:
            instance.invoices.set(invoices)
        if feedback_template_id:
            try:
                form = FeedbackForm.objects.get(
                    id=feedback_template_id, organization=instance.organization
                )
                # Ensure it doesn't already exist
                if not ProjectFeedback.objects.filter(
                    event=instance, form=form
                ).exists():
                    ProjectFeedback.objects.create(event=instance, form=form)
            except FeedbackForm.DoesNotExist:
                pass
        return instance


class ChecklistTaskSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    subtasks = serializers.SerializerMethodField()
    # Who does it, and whether it's past its date (issue 79).
    assigned_to_name = serializers.SerializerMethodField()
    is_late = serializers.SerializerMethodField()

    def get_assigned_to_name(self, obj):
        u = obj.assigned_to
        if not u:
            return None
        return f"{u.first_name} {u.last_name}".strip() or u.email

    def get_is_late(self, obj):
        from django.utils import timezone

        return bool(obj.due_date and not obj.is_done and obj.due_date < timezone.now())

    def validate_assigned_to(self, user):
        if user is None:
            return user
        request = self.context.get("request")
        org_id = getattr(getattr(request, "user", None), "organization_id", None)
        from users.models import OrganizationMembership

        in_team = (
            user.organization_id == org_id
            or OrganizationMembership.objects.filter(
                user=user, organization_id=org_id, is_active=True
            ).exists()
        )
        if not in_team:
            raise serializers.ValidationError("Choose someone on your team.")
        return user

    class Meta:
        model = ChecklistTask
        fields = [
            "task_id",
            "event",
            "checklist_type",
            "parent_task",
            "name",
            "description",
            "due_date",
            "assigned_to",
            "assigned_to_name",
            "is_late",
            "is_done",
            "position",
            "subtasks",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def get_subtasks(self, obj):
        return ChecklistTaskSerializer(
            obj.subtasks.all(), many=True, context=self.context
        ).data


class VendorReviewSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    vendor_name = serializers.CharField(source="vendor.business_name", read_only=True)
    vendor_service = serializers.CharField(source="vendor.service", read_only=True)
    event_name = serializers.CharField(source="event.name", read_only=True)
    event_end_date = serializers.DateField(source="event.end_date", read_only=True)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = VendorReview
        fields = [
            "review_id",
            "event",
            "event_name",
            "event_end_date",
            "vendor",
            "vendor_name",
            "vendor_service",
            "punctuality",
            "rating",
            "comment",
            "created_by_name",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def get_created_by_name(self, obj):
        u = obj.created_by
        if not u:
            return None
        return f"{u.first_name} {u.last_name}".strip() or u.email

    def validate_rating(self, value):
        if not 1 <= value <= 5:
            raise serializers.ValidationError("Rating must be between 1 and 5 stars.")
        return value

    def validate(self, attrs):
        event = attrs.get("event") or getattr(self.instance, "event", None)
        vendor = attrs.get("vendor") or getattr(self.instance, "vendor", None)
        if event and vendor:
            used = ExpenseLineItem.objects.filter(event=event, vendor=vendor).exists()
            if not used:
                raise serializers.ValidationError(
                    {"vendor": "This vendor has no expense on this project."}
                )
            dup = VendorReview.objects.filter(event=event, vendor=vendor)
            if self.instance:
                dup = dup.exclude(pk=self.instance.pk)
            if dup.exists():
                raise serializers.ValidationError(
                    {
                        "vendor": "This vendor has already been reviewed for this project."
                    }
                )
        return attrs
