from rest_framework import serializers
from django.db.models import Sum
from users.mixins import TenantSerializerMixin
from payables.serializers import FUNDING_FIELDS, FundingFieldsMixin
from users.serializers import VendorSerializer, ClientSerializer
from feedback.models import FeedbackForm, ProjectFeedback
from .models import Event, ExpenseLineItem, ChecklistTask, VendorReview


def sees_project_money(user):
    """Revenue, profit and totals: roles that may see Reports."""
    from users.permissions import user_can

    return user_can(user, "reports")


def sees_project_expenses(user):
    """A project's cost list: roles with Expenses or Reports. Others see only
    the costs they logged themselves (their claims)."""
    from users.permissions import user_can

    return user_can(user, "expenses") or user_can(user, "reports")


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
            "before_event_percentage_set",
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
        extra_kwargs = {
            "name": {"required": False, "allow_blank": True},
            "expense_type": {"required": False},
        }

    def validate_before_event_percentage_set(self, value):
        if value is not None and not (0 <= value <= 100):
            raise serializers.ValidationError("Between 0% and 100%.")
        return value

    def validate(self, data):
        data = self.validate_basics(data)
        return self.validate_funding(data)


def client_display_name(c):
    """Individual: first and last name; business: its name; else email or
    phone (fix list 6)."""
    if c is None:
        return None
    if getattr(c, "client_type", "") == "business" and c.business_name:
        return c.business_name
    name = f"{c.first_name or ''} {c.last_name or ''}".strip()
    return (
        name
        or c.business_name
        or getattr(c, "contact_name", "")
        or c.email
        or c.phone_number
        or f"Client {c.pk}"
    )


class EventSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    client_details = serializers.SerializerMethodField()
    client_name = serializers.SerializerMethodField()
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
    # Task progress on the project (project and tasks redesign).
    tasks = serializers.SerializerMethodField()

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
            "client",
            "client_name",
            "client_details",
            "revenue",
            "total_expenses",
            "profit",
            "amount_received",
            "amount_unpaid",
            "created_at",
            "updated_at",
            "feedback_template_id",
            "tasks",
        ]
        read_only_fields = ["created_at", "updated_at", "organization"]
        extra_kwargs = {
            "invoices": {"required": False},
        }

    MONEY_FIELDS = (
        "revenue",
        "total_expenses",
        "profit",
        "amount_received",
        "amount_unpaid",
    )

    def to_representation(self, instance):
        """Money totals only for roles that may see Reports (Operations
        doesn't): they get the project and its tasks without amounts."""
        data = super().to_representation(instance)
        request = self.context.get("request")
        if request is not None and not sees_project_money(request.user):
            for key in self.MONEY_FIELDS:
                data.pop(key, None)
            for inv in data.get("invoices_data") or []:
                inv.pop("total_amount", None)
            data["money_hidden"] = True
        return data

    def get_tasks(self, obj):
        """Top-level tasks: how many, done, late, and the next one due.
        Uses the list's annotations when present (no query per row)."""
        from django.utils import timezone

        if hasattr(obj, "tasks_total"):
            total, done, late = obj.tasks_total, obj.tasks_done, obj.tasks_late
            next_task = None
        else:
            now = timezone.now()
            top = obj.tasks.filter(parent_task__isnull=True)
            total = top.count()
            done = top.filter(is_done=True).count()
            late = top.filter(is_done=False, due_date__lt=now).count()
            nxt = (
                top.filter(is_done=False, due_date__isnull=False)
                .order_by("due_date")
                .first()
            )
            next_task = (
                {"task_id": nxt.task_id, "name": nxt.name, "due_date": nxt.due_date}
                if nxt
                else None
            )
        return {
            "total": total,
            "done": done,
            "open": total - done,
            "late": late,
            "next": next_task,
        }

    def _client(self, obj):
        if obj.client_id:
            return obj.client
        first_invoice = obj.invoices.filter(client__isnull=False).first()
        return first_invoice.client if first_invoice else None

    def get_client_details(self, obj):
        c = self._client(obj)
        return ClientSerializer(c).data if c else None

    def get_client_name(self, obj):
        return client_display_name(self._client(obj))

    def validate_client(self, value):
        user = getattr(self.context.get("request"), "user", None)
        org = getattr(user, "organization", None)
        if value is not None and org is not None and value.organization_id != org.pk:
            raise serializers.ValidationError("Client not found.")
        return value

    def validate(self, data):
        start = data.get("start_date", getattr(self.instance, "start_date", None))
        end = data.get("end_date", getattr(self.instance, "end_date", None))
        # Fix list 24.
        if start and end and end < start:
            raise serializers.ValidationError(
                {"end_date": "The end date can't be before the start date."}
            )
        return data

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
        # Cancelled invoices and credit notes (refunds) don't count (fix 7).
        return sum(
            inv.net_total for inv in obj.invoices.all() if inv.status != "cancelled"
        )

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
        return sum(
            max(0, (inv.amount_paid or 0) - inv.refunded)
            for inv in obj.invoices.all()
            if inv.status != "cancelled"
        )

    def get_amount_unpaid(self, obj):
        return max(0, self.get_revenue(obj) - self.get_amount_received(obj))

    def create(self, validated_data):
        feedback_template_id = validated_data.pop("feedback_template_id", None)
        invoices = validated_data.pop("invoices", [])
        event = super().create(validated_data)
        if invoices:
            event.invoices.set(invoices)
        # No client chosen: take it from a linked invoice (fix list 6).
        if not event.client_id:
            inv = event.invoices.filter(client__isnull=False).first()
            if inv:
                event.client_id = inv.client_id
                event.save(update_fields=["client"])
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
    # For the all-projects task list.
    event_name = serializers.CharField(source="event.name", read_only=True)
    event_status = serializers.CharField(source="event.status", read_only=True)
    event_start_date = serializers.DateField(source="event.start_date", read_only=True)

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
            "event_name",
            "event_status",
            "event_start_date",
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
