import hmac

from django.conf import settings
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from users.models import Organization

from .models import AnnualReport
from .pdf import generate_annual_report_pdf, pdf_filename
from .permissions import CanViewReports
from .serializers import AnnualReportDetailSerializer, AnnualReportListSerializer
from .services import (
    ensure_annual_reports,
    generate_due_reports_for_all,
    mark_report_notifications_read,
    maybe_generate_due_reports,
)


def _mark_viewed(user, reports):
    years = set()
    for report in reports:
        report.viewed_by.add(user)
        years.add((report.organization, report.year))
    for org, year in years:
        mark_report_notifications_read(user, org, year)


class AnnualReportViewSet(viewsets.ReadOnlyModelViewSet):
    """Annual reports for the active organization.

    Filters: `year`, `report_type`. Super admins see every organization's
    reports and can narrow them with `organization`.
    """

    permission_classes = [permissions.IsAuthenticated, CanViewReports]

    def get_queryset(self):
        user = self.request.user
        qs = AnnualReport.objects.select_related("organization")
        params = self.request.query_params
        if user.is_superuser:
            if params.get("organization"):
                qs = qs.filter(organization_id=params["organization"])
        else:
            qs = qs.filter(organization=user.organization)
        if params.get("year"):
            qs = qs.filter(year=params["year"])
        if params.get("report_type") in AnnualReport.TYPES:
            qs = qs.filter(report_type=params["report_type"])
        return qs

    @action(detail=True, methods=["post"])
    def refresh(self, request, pk=None):
        """Rebuild this year's reports from today's data, e.g. after late
        costs were entered (issue 35). Admins of the organization only."""
        from .services import ensure_annual_reports

        report = self.get_object()
        user = request.user
        if not (user.is_superuser or user.role == "admin"):
            return Response(
                {"error": "Only organization admins can refresh reports."},
                status=status.HTTP_403_FORBIDDEN,
            )
        try:
            ensure_annual_reports(
                report.organization,
                report.year,
                trigger="manual",
                user=user,
                force=True,
                notify=False,
            )
        except ValueError as e:
            return Response({"error": str(e)}, status=400)
        return Response(
            {"message": f"{report.year} reports regenerated from today's data."}
        )

    def get_serializer_class(self):
        if self.action == "retrieve":
            return AnnualReportDetailSerializer
        return AnnualReportListSerializer

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        user = self.request.user
        if user.is_authenticated:
            ctx["viewed_ids"] = set(
                user.viewed_annual_reports.values_list("pk", flat=True)
            )
        return ctx

    def list(self, request, *args, **kwargs):
        # Small, bounded set (2 per year): no pagination.
        serializer = self.get_serializer(self.get_queryset(), many=True)
        return Response(serializer.data)

    def retrieve(self, request, *args, **kwargs):
        report = self.get_object()
        response = Response(self.get_serializer(report).data)
        _mark_viewed(request.user, [report])
        return response

    @action(detail=True, methods=["get"])
    def pdf(self, request, pk=None):
        report = self.get_object()
        content = generate_annual_report_pdf(report)
        response = HttpResponse(content, content_type="application/pdf")
        disposition = "inline" if request.query_params.get("inline") else "attachment"
        response["Content-Disposition"] = (
            f'{disposition}; filename="{pdf_filename(report)}"'
        )
        _mark_viewed(request.user, [report])
        return response

    @action(detail=False, methods=["get"])
    def now(self, request):
        """GET ?year=&report_type=financial|inventory: a report built now
        from today's data, without waiting for 1 January (issue 33). For this
        year it covers 1 January to today. Or ?start=&end= (YYYY-MM-DD) for
        any period: a day, a month, a quarter or dates of your choosing.
        Nothing is saved. A PDF, or with ?as=json the same data a saved
        report has, to view in the app."""
        from datetime import date

        from .builders import BUILDERS, custom_period

        org = request.user.organization
        if org is None:
            return Response({"error": "No organization."}, status=400)
        today = timezone.now().astimezone(org.tzinfo).date()
        report_type = request.query_params.get("report_type") or "financial"
        if report_type not in AnnualReport.TYPES:
            return Response({"error": "Unknown report type."}, status=400)
        start = request.query_params.get("start")
        end = request.query_params.get("end") or start
        if start:
            try:
                start, end = date.fromisoformat(start), date.fromisoformat(end)
            except ValueError:
                return Response({"error": "Dates must be YYYY-MM-DD."}, status=400)
            if end < start:
                return Response(
                    {"error": "The end date is before the start date."}, status=400
                )
            if start > today:
                return Response({"error": "The period hasn't started yet."}, status=400)
            if start.year < 2000 or (end - start).days > 3 * 366:
                return Response(
                    {"error": "Choose a period of up to three years."}, status=400
                )
            year = start.year
            data = BUILDERS[report_type](org, period=custom_period(org, start, end))
            so_far = end >= today
        else:
            try:
                year = int(request.query_params.get("year") or today.year)
            except ValueError:
                return Response({"error": "Invalid year."}, status=400)
            if year > today.year or year < 2000:
                return Response(
                    {"error": "Choose this year or an earlier one."}, status=400
                )
            data = BUILDERS[report_type](org, year)
            so_far = year == today.year
        currency = data.get("currency", {})
        report = AnnualReport(
            organization=org,
            year=year,
            report_type=report_type,
            data=data,
            currency_code=currency.get("code", ""),
            currency_symbol=currency.get("symbol", ""),
            generated_at=timezone.now(),
        )
        report.so_far = so_far
        if request.query_params.get("as") == "json":
            body = AnnualReportDetailSerializer(report).data
            body["so_far"] = report.so_far
            body["through"] = today if report.so_far else None
            return Response(body)
        content = generate_annual_report_pdf(report)
        response = HttpResponse(content, content_type="application/pdf")
        disposition = "inline" if request.query_params.get("inline") else "attachment"
        response["Content-Disposition"] = (
            f'{disposition}; filename="{pdf_filename(report)}"'
        )
        return response

    @action(detail=False, methods=["get"])
    def years(self, request):
        years = sorted(
            set(self.get_queryset().values_list("year", flat=True)), reverse=True
        )
        return Response({"years": years})

    @action(detail=False, methods=["get"])
    def unseen(self, request):
        """Reports this user hasn't opened yet, for the dashboard banner.

        Also the dashboard's backup trigger: generates last year's reports
        if they're due, or waits for a generation already under way, so the
        banner never misses reports created on this same page load."""
        if not request.user.is_superuser:
            maybe_generate_due_reports(request.user.organization, wait=True)
        qs = self.get_queryset().exclude(viewed_by=request.user)
        if request.user.is_superuser and not request.query_params.get("organization"):
            qs = qs.none()
        serializer = self.get_serializer(qs, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=["post"])
    def mark_viewed(self, request):
        """Dismiss reports without opening them. Body: {"ids": [..]}, or
        {"year": 2026} for a whole year."""
        qs = self.get_queryset()
        ids = request.data.get("ids")
        if ids:
            qs = qs.filter(pk__in=ids)
        elif request.data.get("year"):
            qs = qs.filter(year=request.data["year"])
        else:
            return Response(
                {"error": "Provide ids or year."}, status=status.HTTP_400_BAD_REQUEST
            )
        _mark_viewed(request.user, qs)
        return Response({"status": "ok"})


class GenerateAnnualReportsView(APIView):
    """Super admin: generate (or, with force, rebuild) a year's reports.

    Body: {"year": 2026, "organization": <id, optional>, "force": false,
    "notify": true}. Without an organization, runs for every active one.
    """

    permission_classes = [permissions.IsAuthenticated, permissions.IsAdminUser]

    def post(self, request):
        try:
            year = int(request.data.get("year") or timezone.now().year - 1)
        except (TypeError, ValueError):
            return Response({"error": "Invalid year."}, status=400)
        force = bool(request.data.get("force"))
        notify = request.data.get("notify", True) not in (False, "false", "0", 0)
        orgs = Organization.objects.filter(is_active=True, is_deleted=False)
        if request.data.get("organization"):
            orgs = orgs.filter(pk=request.data["organization"])
            if not orgs.exists():
                return Response({"error": "Organization not found."}, status=404)

        results = {"generated": 0, "organizations": 0, "errors": []}
        for org in orgs:
            try:
                reports = ensure_annual_reports(
                    org,
                    year,
                    trigger="admin",
                    user=request.user,
                    force=force,
                    notify=notify,
                )
            except ValueError as e:
                return Response({"error": str(e)}, status=400)
            except Exception as e:  # keep going for the other organizations
                results["errors"].append({"organization": org.pk, "error": str(e)})
                continue
            if reports:
                results["organizations"] += 1
                results["generated"] += len(reports)
        return Response(results)


class AnnualReportCronView(APIView):
    """Daily scheduled job (Vercel Cron). Idempotent: it only generates the
    reports of organizations whose year has closed and that don't have them
    yet, so running it every day is safe and catches up after a miss."""

    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        secret = settings.CRON_SECRET
        auth = request.headers.get("Authorization", "")
        if not secret or not hmac.compare_digest(auth, f"Bearer {secret}"):
            return Response({"error": "Unauthorized"}, status=401)
        # Stay well inside the serverless time limit; the next daily run
        # (or a login) picks up any organizations left over.
        return Response(generate_due_reports_for_all(time_budget=25))
