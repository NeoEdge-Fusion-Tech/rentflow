from django.db import models
from django.conf import settings
from payables.models import FundedExpense


class Event(models.Model):
    """
    A project/event that Profit & Loss and Task Checklist attach to.
    Deliberately independent of Booking (the rental-specific model) so
    orgs can track non-rental projects too.
    """

    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="events"
    )
    event_id = models.AutoField(primary_key=True)
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, null=True)
    status_choices = [
        ("planned", "Planned"),
        ("ongoing", "Ongoing"),
        ("completed", "Completed"),
        ("cancelled", "Cancelled"),
    ]
    status = models.CharField(max_length=20, choices=status_choices, default="planned")
    start_date = models.DateField(blank=True, null=True)
    end_date = models.DateField(blank=True, null=True)
    # Who the project is for (fix list 6). Optional.
    client = models.ForeignKey(
        "users.Client",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="events",
    )

    invoices = models.ManyToManyField(
        "payment.Invoice",
        blank=True,
        related_name="events",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_events",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_events",
    )

    def __str__(self):
        return self.name

    def default_expense_date(self):
        """An expense's date when none is chosen: the project's end date once
        it has ended, else today (fix list 5)."""
        from django.utils import timezone

        today = timezone.localdate()
        if self.end_date and self.end_date < today:
            return self.end_date
        return today


class ExpenseLineItem(FundedExpense):
    expense_id = models.AutoField(primary_key=True)
    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="expenses")
    # Denormalized for tenant-isolation filtering without a join (matches Payment.organization).
    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="expense_items",
    )
    expense_type_choices = [
        ("vendor", "Vendor"),
        ("item", "Item"),
    ]
    expense_type = models.CharField(max_length=10, choices=expense_type_choices)
    vendor = models.ForeignKey(
        "users.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="expenses",
    )
    name = models.CharField(max_length=255)
    amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    # A cost copied from another project (issue 85): last time's amount is
    # shown here, but nothing is spent (amount 0) until someone confirms it.
    planned_amount = models.DecimalField(
        max_digits=20, decimal_places=2, null=True, blank=True
    )
    description = models.TextField(blank=True, null=True)
    date = models.DateField(blank=True, null=True)
    # This expense's own split, before the event (0-100), instead of the
    # vendor's terms (fix list 4). Empty: the vendor's terms.
    before_event_percentage_set = models.DecimalField(
        max_digits=7, decimal_places=4, null=True, blank=True
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_expense_items",
    )

    @property
    def before_event_payment_percentage(self):
        if self.expense_type == "vendor" and self.vendor:
            if self.before_event_percentage_set is not None:
                return float(self.before_event_percentage_set)
            return self.vendor.effective_before_event_payment_percentage
        return None

    @property
    def after_event_payment_percentage(self):
        before = self.before_event_payment_percentage
        if before is None:
            return None
        if self.before_event_percentage_set is not None:
            return 100 - float(before)
        return self.vendor.effective_after_event_payment_percentage

    @property
    def before_event_amount(self):
        pct = self.before_event_payment_percentage
        if pct is not None and self.amount is not None:
            from decimal import Decimal

            return round(
                Decimal(str(self.amount)) * (Decimal(str(pct)) / Decimal("100")), 2
            )
        return None

    @property
    def after_event_amount(self):
        pct = self.after_event_payment_percentage
        if pct is not None and self.amount is not None:
            from decimal import Decimal

            return round(
                Decimal(str(self.amount)) * (Decimal(str(pct)) / Decimal("100")), 2
            )
        return None

    def save(self, *args, **kwargs):
        if self.event_id and not self.organization_id:
            self.organization = self.event.organization
        # "What is it for?" is optional once "Paid to" is filled (fix list 2).
        if self.vendor_id and not (self.name or "").strip():
            self.name = self.vendor.service or self.vendor.business_name
        super().save(*args, **kwargs)


class ChecklistTask(models.Model):
    task_id = models.AutoField(primary_key=True)
    event = models.ForeignKey(Event, on_delete=models.CASCADE, related_name="tasks")
    # Denormalized for tenant-isolation filtering without a join (matches Payment.organization).
    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="checklist_tasks",
    )
    checklist_type_choices = [
        ("pre_event", "Pre-Event"),
        ("during_event", "During Event"),
        ("post_event", "Post-Event"),
    ]
    checklist_type = models.CharField(max_length=20, choices=checklist_type_choices)
    parent_task = models.ForeignKey(
        "self", on_delete=models.CASCADE, null=True, blank=True, related_name="subtasks"
    )
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, null=True)
    due_date = models.DateTimeField(blank=True, null=True)
    # Who does it (issue 79).
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_checklist_tasks",
    )
    is_done = models.BooleanField(default=False)
    position = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_checklist_tasks",
    )

    class Meta:
        ordering = ["checklist_type", "position", "task_id"]

    def save(self, *args, **kwargs):
        if self.event_id and not self.organization_id:
            self.organization = self.event.organization
        super().save(*args, **kwargs)


class VendorReview(models.Model):
    """How a vendor performed on a project: punctuality, a 1–5 star rating
    and a comment. One review per vendor per project."""

    PUNCTUALITY_CHOICES = [
        ("early", "Early"),
        ("on_time", "On time"),
        ("late", "Late"),
        ("no_show", "No-show"),
    ]

    review_id = models.AutoField(primary_key=True)
    event = models.ForeignKey(
        Event, on_delete=models.CASCADE, related_name="vendor_reviews"
    )
    vendor = models.ForeignKey(
        "users.Vendor", on_delete=models.CASCADE, related_name="reviews"
    )
    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        related_name="vendor_reviews",
    )
    punctuality = models.CharField(max_length=10, choices=PUNCTUALITY_CHOICES)
    rating = models.PositiveSmallIntegerField()  # 1–5, 5 = best
    comment = models.TextField(blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="vendor_reviews",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["event", "vendor"], name="one_review_per_vendor_per_project"
            )
        ]

    def save(self, *args, **kwargs):
        if self.event_id and not self.organization_id:
            self.organization_id = self.event.organization_id
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.vendor} on {self.event}: {self.rating}★"
