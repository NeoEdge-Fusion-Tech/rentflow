from django.conf import settings
from django.db import models


class AnnualReport(models.Model):
    """A frozen, year-end snapshot of an organization's numbers.

    `data` is computed once, when the year closes, so the report reads the
    same however the underlying records change later. PDFs are rendered from
    `data` on demand.
    """

    TYPE_FINANCIAL = "financial"
    TYPE_INVENTORY = "inventory"
    TYPE_CHOICES = [
        (TYPE_FINANCIAL, "Financial report"),
        (TYPE_INVENTORY, "Inventory report"),
    ]
    TYPES = [TYPE_FINANCIAL, TYPE_INVENTORY]

    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="annual_reports"
    )
    year = models.PositiveIntegerField()
    report_type = models.CharField(max_length=20, choices=TYPE_CHOICES)
    data = models.JSONField(default=dict)
    currency_code = models.CharField(max_length=10, blank=True, default="")
    currency_symbol = models.CharField(max_length=10, blank=True, default="")
    generated_at = models.DateTimeField(auto_now_add=True)
    # Null when the scheduled job made it.
    generated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )
    viewed_by = models.ManyToManyField(
        settings.AUTH_USER_MODEL, blank=True, related_name="viewed_annual_reports"
    )

    class Meta:
        ordering = ["-year", "report_type"]
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "year", "report_type"],
                name="unique_annual_report_per_org_year_type",
            )
        ]
        indexes = [models.Index(fields=["organization", "year"])]

    def __str__(self):
        return f"{self.organization} · {self.year} {self.get_report_type_display()}"

    @property
    def title(self):
        label = (self.data or {}).get("period_label") or self.year
        return f"{label} {self.get_report_type_display()}"


class AnnualReportRun(models.Model):
    """Marks that a year's reports were produced for an organization.

    Created before generation starts, so it also stops two requests from
    generating (and emailing) the same year twice. The login-time check
    only has to look for this one row.
    """

    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        related_name="annual_report_runs",
    )
    year = models.PositiveIntegerField()
    started_at = models.DateTimeField(auto_now_add=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    # How the run was started: "schedule", "login", "command" or "admin".
    trigger = models.CharField(max_length=20, default="schedule")
    notified_users = models.PositiveIntegerField(default=0)
    emails_sent = models.PositiveIntegerField(default=0)
    emailed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-year", "-started_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "year"], name="unique_annual_report_run"
            )
        ]

    def __str__(self):
        return f"{self.organization} · {self.year}"
