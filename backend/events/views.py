import datetime
from inventory.permissions import PlanIncludes
from django.db import models as django_models
from django.db.models import Count
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.permissions import IsAuthenticated
from users.permissions import HasModulePermission
from django.http import FileResponse
from django.utils import timezone
from dateutil.relativedelta import relativedelta
import django_filters.rest_framework as django_filters

from users.mixins import TenantIsolationMixin
from .models import Event, ExpenseLineItem, ChecklistTask, VendorReview
from .serializers import (
    EventSerializer,
    ExpenseLineItemSerializer,
    ChecklistTaskSerializer,
    VendorReviewSerializer,
)
from .utils import generate_checklist_pdf, compute_period_totals
from config.pagination import StandardResultsSetPagination
from config.filters import DateRangeOrderingFilter
from rest_framework import filters as drf_filters


def _resolve_organization(request):
    """
    Returns the Organization to scope P&L dashboard stats to, or an error
    Response if none can be determined (mirrors TenantStatsAPIView's pattern
    in inventory/views.py).
    """
    user = request.user
    if user.is_superuser:
        org_id = request.query_params.get("organization")
        if not org_id:
            return Response(
                {"error": "Superuser must specify an organization ID"}, status=400
            )
        from users.models import Organization

        try:
            return Organization.objects.get(id=org_id)
        except Organization.DoesNotExist:
            return Response({"error": "Organization not found"}, status=404)
    if hasattr(user, "organization") and user.organization:
        return user.organization
    return Response({"error": "No organization associated with user"}, status=400)


class EventDashboardStatsAPIView(APIView):
    """
    Org-wide Profit & Loss totals across all Events for a given period.
    ?period=today|month|year|custom (default month) and ?year=YYYY (used only
    when period=year; defaults to the current year). period=custom takes
    ?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD (both inclusive).
    """

    # Revenue, costs and profit: money totals.
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "reports"

    def get(self, request):
        organization = _resolve_organization(request)
        if isinstance(organization, Response):
            return organization

        period = request.query_params.get("period", "month")
        now = timezone.now()

        if period == "custom":
            try:
                start_d = datetime.date.fromisoformat(
                    request.query_params.get("start_date", "")
                )
                end_d = datetime.date.fromisoformat(
                    request.query_params.get("end_date", "")
                )
            except ValueError:
                return Response(
                    {"error": "start_date and end_date must be YYYY-MM-DD."},
                    status=400,
                )
            if end_d < start_d:
                return Response(
                    {"error": "end_date must be on or after start_date."},
                    status=400,
                )
            start = datetime.datetime.combine(
                start_d, datetime.time.min, tzinfo=datetime.timezone.utc
            )
            end = datetime.datetime.combine(
                end_d + datetime.timedelta(days=1),
                datetime.time.min,
                tzinfo=datetime.timezone.utc,
            )
        elif period == "today":
            start = now.replace(hour=0, minute=0, second=0, microsecond=0)
            end = start + datetime.timedelta(days=1)
        elif period == "year":
            year = int(request.query_params.get("year", now.year))
            start = datetime.datetime(year, 1, 1, tzinfo=datetime.timezone.utc)
            end = datetime.datetime(year + 1, 1, 1, tzinfo=datetime.timezone.utc)
        else:
            start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            end = start + relativedelta(months=1)

        currency_totals = compute_period_totals(organization, start, end)

        # Project expenses saved before dates were required (fix list 5).
        undated_qs = ExpenseLineItem.objects.filter(
            organization=organization, date__isnull=True
        )
        undated = undated_qs.count()
        undated_projects = [
            {"event_id": r["event_id"], "name": r["event__name"], "count": r["n"]}
            for r in undated_qs.values("event_id", "event__name")
            .annotate(n=Count("pk"))
            .order_by("-n")[:10]
        ]
        return Response(
            {
                "period": period,
                "currencies": currency_totals,
                "undated_expenses": undated,
                "undated_projects": undated_projects,
            }
        )


class EventMonthlyBreakdownAPIView(APIView):
    """
    Month-by-month revenue/expenses/profit across all of an org's Events for
    ?year=YYYY (defaults to the current year) — feeds the dashboard bar chart.
    """

    # Revenue, costs and profit: money totals.
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "reports"

    def get(self, request):
        organization = _resolve_organization(request)
        if isinstance(organization, Response):
            return organization

        year = int(request.query_params.get("year", timezone.now().year))

        results = []
        for month in range(1, 13):
            start = datetime.datetime(year, month, 1, tzinfo=datetime.timezone.utc)
            end = start + relativedelta(months=1)
            currency_totals = compute_period_totals(organization, start, end)

            # Group by currency inside the month
            results.append(
                {
                    "month": month,
                    "label": start.strftime("%b"),
                    "currencies": currency_totals,
                }
            )

        return Response(results)


class EventViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Event.objects.all()
    serializer_class = EventSerializer
    permission_classes = [IsAuthenticated, HasModulePermission, PlanIncludes]
    plan_feature = "has_projects"
    required_module = "projects"
    pagination_class = StandardResultsSetPagination
    filter_backends = [
        django_filters.DjangoFilterBackend,
        drf_filters.SearchFilter,
        DateRangeOrderingFilter,
    ]
    filterset_fields = ["status"]

    def perform_destroy(self, instance):
        from payables.models import RepaymentAllocation
        from rest_framework.exceptions import ValidationError

        from inventory.delete_rules import event_delete_problem

        problem = event_delete_problem(instance)
        if problem:
            raise ValidationError({"error": problem})
        if RepaymentAllocation.objects.filter(event_expense__event=instance).exists():
            raise ValidationError(
                {
                    "error": "Some of this project's expenses have been repaid, so it can't be deleted. Remove those repayments first."
                }
            )
        instance.delete()

    # Search by name/description, linked invoice or its client, or vendor.
    search_fields = [
        "name",
        "description",
        "invoices__invoice_number",
        "invoices__client__business_name",
        "invoices__client__first_name",
        "invoices__client__last_name",
        "expenses__vendor__business_name",
    ]
    date_filter_fields = {
        "created": {"field": "created_at"},
        "updated": {"field": "updated_at"},
        "event": {"range": ("start_date", "end_date")},
    }

    def get_queryset(self):
        qs = super().get_queryset()
        if self.action == "list":
            from django.db.models import Q
            from django.utils import timezone

            top = Q(tasks__parent_task__isnull=True)
            qs = qs.annotate(
                tasks_total=Count("tasks", filter=top, distinct=True),
                tasks_done=Count(
                    "tasks", filter=top & Q(tasks__is_done=True), distinct=True
                ),
                tasks_late=Count(
                    "tasks",
                    filter=top
                    & Q(tasks__is_done=False, tasks__due_date__lt=timezone.now()),
                    distinct=True,
                ),
            )
        return qs

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user, "updated_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


def _save_and_refresh_reports(serializer, **kwargs):
    """Save an expense; if its date moved, rebuild the saved yearly reports
    of both years (fix list 5)."""
    from django.db import transaction

    from reports.services import refresh_saved_years

    inst = serializer.instance
    before = inst.date or inst.created_at.date()
    expense = serializer.save(**kwargs)
    if expense.date and expense.date != before:
        org = expense.organization
        transaction.on_commit(lambda: refresh_saved_years(org, [before, expense.date]))
    return expense


class ExpenseLineItemViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = ExpenseLineItem.objects.all()
    serializer_class = ExpenseLineItemSerializer
    permission_classes = [IsAuthenticated, HasModulePermission, PlanIncludes]
    plan_feature = "has_projects"
    required_module = "projects"
    pagination_class = StandardResultsSetPagination
    filter_backends = [django_filters.DjangoFilterBackend]
    filterset_fields = [
        "event",
        "expense_type",
        "funding_source",
        "claim_status",
        "creditor",
    ]

    def get_queryset(self):
        from events.serializers import sees_project_expenses

        qs = super().get_queryset()
        if not sees_project_expenses(self.request.user):
            qs = qs.filter(created_by=self.request.user)
        return qs

    def perform_destroy(self, instance):
        from payables.services import repaid_for
        from rest_framework.exceptions import ValidationError

        # Repayments point at this expense; removing it would erase what the
        # company has already paid back.
        if instance.is_debt and repaid_for(instance) > 0:
            raise ValidationError(
                {
                    "error": "Part of this expense has been repaid, so it can't be deleted. Remove the repayment first."
                }
            )
        instance.delete()

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        _save_and_refresh_reports(serializer)

    @action(detail=False, methods=["post"])
    def duplicate(self, request):
        user = request.user
        org = user.organization
        target_event_id = request.data.get("target_event")
        source_event_id = request.data.get("source_event")
        source_expense_id = request.data.get("source_expense")

        if not target_event_id:
            return Response({"error": "target_event is required."}, status=400)

        if not Event.objects.filter(pk=target_event_id, organization=org).exists():
            return Response({"error": "Target event not found."}, status=404)

        expenses_to_copy = []

        if source_expense_id:
            expense = ExpenseLineItem.objects.filter(
                pk=source_expense_id, organization=org
            ).first()
            if not expense:
                return Response({"error": "Source expense not found."}, status=404)
            expenses_to_copy = [expense]
        elif source_event_id:
            if not Event.objects.filter(pk=source_event_id, organization=org).exists():
                return Response({"error": "Source event not found."}, status=404)
            expenses_to_copy = list(
                ExpenseLineItem.objects.filter(event_id=source_event_id)
            )
        else:
            return Response(
                {"error": "Either source_event or source_expense is required."},
                status=400,
            )

        target = Event.objects.get(pk=target_event_id)
        created = []
        for expense in expenses_to_copy:
            new_expense = ExpenseLineItem.objects.create(
                event_id=target_event_id,
                organization=org,
                expense_type=expense.expense_type,
                vendor=expense.vendor,
                name=expense.name,
                # Planned, not spent (issue 85): last time's amount to go by,
                # nothing paid or owed until it's confirmed. Dated like a new
                # expense on this project (fix list 5).
                amount=0,
                planned_amount=expense.planned_amount or expense.amount,
                description=expense.description,
                date=target.default_expense_date(),
                created_by=user,
            )
            created.append(new_expense)

        serializer = ExpenseLineItemSerializer(
            created, many=True, context={"request": request}
        )
        return Response(serializer.data, status=201)

    @action(detail=True, methods=["post"])
    def confirm(self, request, pk=None):
        """Turn a planned cost into a real one: the amount spent (last
        time's unless given) and the date (today unless given)."""
        from datetime import date as date_cls
        from decimal import Decimal, InvalidOperation

        expense = self.get_object()
        if expense.planned_amount is None:
            return Response({"error": "This cost isn't planned."}, status=400)
        try:
            amount = Decimal(str(request.data.get("amount") or expense.planned_amount))
        except InvalidOperation:
            return Response({"error": "Enter a valid amount."}, status=400)
        if amount <= 0:
            return Response({"error": "Enter an amount greater than zero."}, status=400)
        try:
            when = date_cls.fromisoformat(
                str(
                    request.data.get("date")
                    or expense.date
                    or expense.event.default_expense_date()
                )
            )
        except ValueError:
            return Response({"error": "Enter a valid date."}, status=400)
        expense.amount = amount
        expense.date = when
        expense.planned_amount = None
        expense.save()
        return Response(
            ExpenseLineItemSerializer(expense, context={"request": request}).data
        )


class ChecklistTaskViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = ChecklistTask.objects.all()
    serializer_class = ChecklistTaskSerializer
    permission_classes = [IsAuthenticated, HasModulePermission, PlanIncludes]
    plan_feature = "has_projects"
    required_module = "projects"
    filter_backends = [django_filters.DjangoFilterBackend]
    filterset_fields = ["event", "checklist_type", "assigned_to", "is_done"]

    def get_queryset(self):
        """Top-level tasks only; subtasks are nested under each via the
        serializer. Extra filters for the all-projects list: ?mine=1,
        ?late=1, ?due_within=<days>, ?active=1 (project not finished)."""
        from datetime import timedelta

        from django.db.models import F
        from django.utils import timezone

        qs = (
            super()
            .get_queryset()
            .filter(parent_task__isnull=True)
            .select_related("event", "assigned_to")
            .prefetch_related("subtasks__assigned_to", "subtasks__event")
        )
        params = self.request.query_params
        now = timezone.now()
        if params.get("mine") in ("1", "true"):
            qs = qs.filter(assigned_to=self.request.user)
        if params.get("late") in ("1", "true"):
            qs = qs.filter(is_done=False, due_date__lt=now)
        days = params.get("due_within")
        if days and days.isdigit():
            qs = qs.filter(is_done=False, due_date__lt=now + timedelta(days=int(days)))
        if params.get("active") in ("1", "true"):
            qs = qs.exclude(event__status__in=["completed", "cancelled"])
        if "event" not in params:
            # Across projects: soonest due first, undated last.
            qs = qs.order_by(
                "is_done", F("due_date").asc(nulls_last=True), "event_id", "position"
            )
        return qs

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    @action(detail=False, methods=["post"])
    def duplicate(self, request):
        user = request.user
        org = user.organization
        source_event_id = request.data.get("source_event")
        target_event_id = request.data.get("target_event")
        if not source_event_id or not target_event_id:
            return Response(
                {"error": "source_event and target_event are required."}, status=400
            )

        if not Event.objects.filter(pk=source_event_id, organization=org).exists():
            return Response({"error": "Source event not found."}, status=404)
        if not Event.objects.filter(pk=target_event_id, organization=org).exists():
            return Response({"error": "Target event not found."}, status=404)

        source_tasks = ChecklistTask.objects.filter(
            event_id=source_event_id, parent_task__isnull=True
        )

        created = []
        for task in source_tasks:
            new_task = ChecklistTask.objects.create(
                event_id=target_event_id,
                organization=org,
                checklist_type=task.checklist_type,
                name=task.name,
                description=task.description,
                due_date=None,
                is_done=False,
                position=task.position,
                created_by=user,
            )
            created.append(new_task)
            for sub in task.subtasks.all():
                ChecklistTask.objects.create(
                    event_id=target_event_id,
                    organization=org,
                    checklist_type=sub.checklist_type,
                    parent_task=new_task,
                    name=sub.name,
                    description=sub.description,
                    due_date=None,
                    is_done=False,
                    position=sub.position,
                    created_by=user,
                )

        serializer = ChecklistTaskSerializer(
            created, many=True, context={"request": request}
        )
        return Response(serializer.data, status=201)

    @action(detail=False, methods=["get"])
    def download(self, request):
        event_id = request.query_params.get("event_id")
        if not event_id:
            return Response({"error": "event_id is required."}, status=400)

        org = request.user.organization
        event = Event.objects.filter(pk=event_id, organization=org).first()
        if not event:
            return Response({"error": "Event not found."}, status=404)

        tasks = ChecklistTask.objects.filter(event=event, parent_task__isnull=True)
        pdf_buffer = generate_checklist_pdf(event, tasks)
        filename = f"checklist_{event.name.replace(' ', '_')}.pdf"
        return FileResponse(
            pdf_buffer,
            as_attachment=True,
            filename=filename,
            content_type="application/pdf",
        )


def pending_vendor_reviews(organization):
    """Vendors used on a finished project (completed, or past its end date,
    and not cancelled) who haven't been reviewed for that project yet."""
    today = timezone.localdate()
    finished = (
        Event.objects.filter(organization=organization)
        .exclude(status="cancelled")
        .filter(
            django_models.Q(status="completed") | django_models.Q(end_date__lt=today)
        )
    )
    reviewed = set(
        VendorReview.objects.filter(event__in=finished).values_list(
            "event_id", "vendor_id"
        )
    )
    rows = (
        ExpenseLineItem.objects.filter(event__in=finished, vendor__isnull=False)
        .values(
            "event_id",
            "event__name",
            "event__end_date",
            "vendor_id",
            "vendor__business_name",
            "vendor__service",
        )
        .distinct()
        .order_by("-event__end_date", "event_id", "vendor__business_name")
    )
    pending = []
    for r in rows:
        if (r["event_id"], r["vendor_id"]) in reviewed:
            continue
        pending.append(
            {
                "event": r["event_id"],
                "event_name": r["event__name"],
                "event_end_date": r["event__end_date"],
                "vendor": r["vendor_id"],
                "vendor_name": r["vendor__business_name"],
                "vendor_service": r["vendor__service"],
            }
        )
    return pending


class VendorReviewViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    """Vendor performance reviews per project.
    Filters: ?event, ?vendor, ?punctuality, ?rating, ?search (vendor, project,
    comment), date range + ordering (see config.filters)."""

    queryset = VendorReview.objects.select_related("vendor", "event", "created_by")
    serializer_class = VendorReviewSerializer
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "projects"
    pagination_class = StandardResultsSetPagination
    filter_backends = [
        django_filters.DjangoFilterBackend,
        drf_filters.SearchFilter,
        DateRangeOrderingFilter,
    ]
    filterset_fields = ["event", "vendor", "punctuality", "rating"]
    search_fields = [
        "vendor__business_name",
        "vendor__service",
        "event__name",
        "comment",
    ]
    date_filter_fields = {
        "created": {"field": "created_at"},
        "updated": {"field": "updated_at"},
    }

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    @action(detail=False, methods=["get"])
    def pending(self, request):
        """Reviews still to do: [{event, event_name, vendor, vendor_name…}]."""
        org = getattr(request.user, "organization", None)
        if org is None:
            return Response([])
        data = pending_vendor_reviews(org)
        event = request.query_params.get("event")
        if event and event.isdigit():
            data = [p for p in data if p["event"] == int(event)]
        return Response(data)

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """Average rating, review count and punctuality breakdown per vendor."""
        from django.db.models import Avg, Count, Q

        qs = self.filter_queryset(self.get_queryset())
        rows = (
            qs.values("vendor_id")
            .annotate(
                avg_rating=Avg("rating"),
                reviews=Count("review_id"),
                early=Count("review_id", filter=Q(punctuality="early")),
                on_time=Count("review_id", filter=Q(punctuality="on_time")),
                late=Count("review_id", filter=Q(punctuality="late")),
                no_show=Count("review_id", filter=Q(punctuality="no_show")),
            )
            .order_by()
        )
        return Response(
            {
                str(r["vendor_id"]): {
                    **r,
                    "avg_rating": round(float(r["avg_rating"] or 0), 1),
                }
                for r in rows
            }
        )
