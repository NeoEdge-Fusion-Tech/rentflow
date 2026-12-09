from django.contrib import admin

from .models import AnnualReport, AnnualReportRun


@admin.register(AnnualReport)
class AnnualReportAdmin(admin.ModelAdmin):
    list_display = ("organization", "year", "report_type", "generated_at")
    list_filter = ("year", "report_type")
    search_fields = ("organization__name",)
    readonly_fields = ("generated_at",)
    exclude = ("viewed_by",)


@admin.register(AnnualReportRun)
class AnnualReportRunAdmin(admin.ModelAdmin):
    list_display = (
        "organization",
        "year",
        "trigger",
        "started_at",
        "completed_at",
        "notified_users",
        "emails_sent",
    )
    list_filter = ("year", "trigger")
    search_fields = ("organization__name",)
