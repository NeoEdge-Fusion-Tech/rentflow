import uuid
from django.db import models, IntegrityError, transaction
from django.conf import settings
from django.utils import timezone
from inventory.models import Booking
from payables.models import FundedExpense


class DocumentCounter(models.Model):
    """The last number used for each kind of document in an organization.

    Numbers used to be worked out from the newest document still saved, so
    deleting the newest invoice handed its number to the next one, and two
    clients could hold different invoices with the same number. A counter
    only ever goes up, whatever is deleted.
    """

    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="+"
    )
    kind = models.CharField(max_length=10)  # INV, QUO, REC
    last_number = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "kind"], name="unique_document_counter"
            )
        ]


_TRAILING_DIGITS = __import__("re").compile(r"(\d+)(?!.*\d)")


def _highest_used(model, organization, number_field):
    """The highest trailing number on this organization's saved documents."""
    highest = 0
    for number in model.objects.filter(organization=organization).values_list(
        number_field, flat=True
    ):
        match = _TRAILING_DIGITS.search(number or "")
        if match:
            highest = max(highest, int(match.group(1)))
    return highest


def _format_number(organization, prefix, n):
    now = timezone.now()
    return f"{prefix}-{organization.id:02d}-{now.year}{now.month:02d}-{n:04d}"


def peek_document_number(model, organization, number_field, prefix):
    """The number the next document would get, without taking it."""
    counter = DocumentCounter.objects.filter(
        organization=organization, kind=prefix
    ).first()
    last = max(
        counter.last_number if counter else 0,
        _highest_used(model, organization, number_field),
    )
    return _format_number(organization, prefix, last + 1)


def _next_document_number(model, organization, number_field, prefix):
    """Take the next number for this kind of document, e.g.
    INV-27-202612-0015. Numbers never repeat, even after deletes."""
    with transaction.atomic():
        counter, created = DocumentCounter.objects.select_for_update().get_or_create(
            organization=organization, kind=prefix
        )
        if created:
            # First use: carry on from the documents already saved.
            counter.last_number = _highest_used(model, organization, number_field)
        counter.last_number += 1
        counter.save(update_fields=["last_number"])
        return _format_number(organization, prefix, counter.last_number)


class Payment(models.Model):
    payment_id = models.AutoField(primary_key=True)
    booking = models.ForeignKey(
        Booking,
        on_delete=models.CASCADE,
        related_name="payments",
        null=True,
        blank=True,
    )
    invoice_record = models.ForeignKey(
        "Invoice",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="recorded_payments",
    )
    # Denormalized for fast filtering without joins
    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="payments",
    )
    amount = models.DecimalField(max_digits=20, decimal_places=2)
    status = models.CharField(
        max_length=20,
        choices=[
            ("pending", "Pending"),
            ("completed", "Completed"),
            ("failed", "Failed"),
        ],
        default="pending",
    )
    METHOD_CHOICES = [
        ("transfer", "Bank transfer"),
        ("cash", "Cash"),
        ("pos", "POS / card"),
        ("paystack", "Paystack"),
        ("cheque", "Cheque"),
        ("other", "Other"),
    ]
    # When the money was received (may be earlier than when it was recorded).
    payment_date = models.DateTimeField(default=timezone.now)
    method = models.CharField(
        max_length=20, choices=METHOD_CHOICES, blank=True, default=""
    )
    note = models.TextField(blank=True, default="")
    # When it was entered in NeoOps (used to spot a double submit).
    created_at = models.DateTimeField(default=timezone.now, editable=False)
    # Keeping for legacy compatibility if needed
    invoice_id = models.CharField(max_length=100, blank=True, null=True)
    receipt_id = models.CharField(max_length=100, blank=True, null=True)
    # Activity tracking
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_payments",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_payments",
    )

    def save(self, *args, **kwargs):
        # Auto-populate organization from the linked booking
        if self.booking_id and not self.organization_id:
            self.organization = self.booking.organization
        elif self.invoice_record_id and not self.organization_id:
            self.organization = self.invoice_record.organization
        super().save(*args, **kwargs)


DEFAULT_DUE_DAYS = 7


def default_due_date(invoice):
    from datetime import timedelta

    from django.utils import timezone

    issued = invoice.issue_date or timezone.now()
    pickup = invoice.booking.pickup_date if invoice.booking_id else None
    return pickup or issued + timedelta(days=DEFAULT_DUE_DAYS)


class Invoice(models.Model):
    invoice_id = models.AutoField(primary_key=True)
    booking = models.ForeignKey(
        Booking,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="invoices",
    )
    client = models.ForeignKey(
        "users.Client",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="invoices",
    )
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="invoices"
    )
    currency = models.ForeignKey(
        "users.Currency",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="invoices",
    )
    bank_account = models.ForeignKey(
        "users.BankAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="invoices",
    )
    show_bank_details = models.BooleanField(default=True)
    invoice_number = models.CharField(max_length=50, unique=True)
    issue_date = models.DateTimeField(default=timezone.now)
    due_date = models.DateTimeField(null=True, blank=True)
    event_date = models.DateTimeField(
        null=True, blank=True, help_text="The date of the event/job"
    )
    # What the job is for (corporate, wedding, party...), as on bookings.
    event_type = models.CharField(max_length=100, blank=True, default="")
    title = models.CharField(max_length=255, blank=True, null=True, default="Invoice")
    status_choices = [
        ("draft", "Draft"),
        ("issued", "Issued"),
        ("partially_paid", "Partially Paid"),
        ("paid", "Paid"),
        ("cancelled", "Cancelled"),
    ]
    status = models.CharField(max_length=20, choices=status_choices, default="draft")
    subtotal = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    discount_percentage = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    tax_percentage = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    tax_amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    total_amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    amount_paid = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    notes = models.TextField(blank=True, null=True)
    paystack_reference = models.CharField(
        max_length=100, blank=True, null=True, unique=True
    )
    share_token = models.UUIDField(
        default=uuid.uuid4, unique=True, editable=False, db_index=True
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_invoices",
    )

    def save(self, *args, **kwargs):
        if self.status not in ["draft", "cancelled"]:
            if self.total_amount > 0 and self.amount_paid >= self.total_amount:
                self.status = "paid"
            elif self.amount_paid > 0 and self.amount_paid < self.total_amount:
                self.status = "partially_paid"
            elif self.amount_paid == 0 and self.status in ["paid", "partially_paid"]:
                self.status = "issued"

        # Every invoice has a due date, so "Nothing overdue" can be trusted
        # (issue 26): a booking's invoice is due at pickup, any other one
        # DEFAULT_DUE_DAYS after it is issued.
        if not self.due_date:
            self.due_date = default_due_date(self)

        # An invoice never changes its booking's status: a request stays a
        # request until someone confirms it. (It used to move it to a hidden
        # "processed" status the moment its invoice was created.)

        if not self.invoice_number:
            max_retries = 3
            for attempt in range(max_retries):
                self.invoice_number = _next_document_number(
                    Invoice, self.organization, "invoice_number", "INV"
                )
                try:
                    with transaction.atomic():
                        super().save(*args, **kwargs)
                    break
                except IntegrityError as e:
                    if "invoice_number" in str(e) and attempt < max_retries - 1:
                        self.invoice_number = None
                        continue
                    raise
        else:
            super().save(*args, **kwargs)

        # amount_paid is never copied to the booking from here: both are
        # worked out from Payment records (see payment/ledger.py).

    @property
    def credited(self):
        """Total of credit notes against this invoice."""
        from django.db.models import Sum

        if not self.pk:
            return 0
        cache = getattr(self, "_prefetched_objects_cache", {})
        if "credit_notes" in cache:  # the list view prefetches them
            from decimal import Decimal

            return sum((c.amount for c in cache["credit_notes"]), Decimal("0"))
        return self.credit_notes.aggregate(t=Sum("amount"))["t"] or 0

    @property
    def net_total(self):
        """What the invoice is worth after credit notes."""
        return max(0, self.total_amount - self.credited)

    @property
    def amount_left(self):
        return max(0, self.net_total - self.amount_paid)

    @property
    def refunded(self):
        """Money already given back: credit notes marked refunded."""
        from decimal import Decimal

        cache = getattr(self, "_prefetched_objects_cache", {})
        if "credit_notes" in cache:
            notes = cache["credit_notes"]
        elif self.pk:
            notes = self.credit_notes.all()
        else:
            notes = []
        return sum((c.amount for c in notes if c.refunded), Decimal("0"))

    @property
    def refund_due(self):
        """Paid more than it is now worth, less what has been given back."""
        return max(0, self.amount_paid - self.refunded - self.net_total)

    @property
    def refundable(self):
        """The most that can still be refunded: money held on it, up to what
        the invoice is still worth."""
        return max(0, min(self.amount_paid - self.refunded, self.net_total))


class InvoiceLineItem(models.Model):
    line_item_id = models.AutoField(primary_key=True)
    invoice = models.ForeignKey(
        Invoice, on_delete=models.CASCADE, related_name="line_items"
    )
    name = models.CharField(max_length=500)
    description = models.TextField(blank=True, null=True)
    quantity = models.DecimalField(max_digits=20, decimal_places=2, default=1)
    unit_price = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    total = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "line_item_id"]

    def save(self, *args, **kwargs):
        self.total = (self.quantity or 0) * (self.unit_price or 0)
        super().save(*args, **kwargs)


class Quotation(models.Model):
    quotation_id = models.AutoField(primary_key=True)
    booking = models.ForeignKey(
        Booking,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="quotations",
    )
    client = models.ForeignKey(
        "users.Client",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="quotations",
    )
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="quotations"
    )
    currency = models.ForeignKey(
        "users.Currency",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="quotations",
    )
    bank_account = models.ForeignKey(
        "users.BankAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="quotations",
    )
    show_bank_details = models.BooleanField(default=True)
    quotation_number = models.CharField(max_length=50, unique=True)
    issue_date = models.DateTimeField(default=timezone.now)
    expiry_date = models.DateTimeField(null=True, blank=True)
    title = models.CharField(max_length=255, blank=True, null=True, default="Quotation")
    status_choices = [
        ("draft", "Draft"),
        ("sent", "Sent"),
        ("accepted", "Accepted"),
        ("rejected", "Rejected"),
        ("expired", "Expired"),
        ("converted", "Converted"),
        ("cancelled", "Cancelled"),
    ]
    status = models.CharField(max_length=20, choices=status_choices, default="draft")
    subtotal = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    discount_percentage = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    tax_percentage = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    tax_amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    total_amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    notes = models.TextField(blank=True, null=True)
    converted_invoice = models.ForeignKey(
        Invoice,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="source_quotation",
    )
    converted_at = models.DateTimeField(null=True, blank=True)
    # For the client's link to view the quotation (/q/<token>).
    share_token = models.UUIDField(
        default=uuid.uuid4, unique=True, editable=False, db_index=True
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_quotations",
    )

    def save(self, *args, **kwargs):
        if not self.quotation_number:
            max_retries = 3
            for attempt in range(max_retries):
                self.quotation_number = _next_document_number(
                    Quotation, self.organization, "quotation_number", "QUO"
                )
                try:
                    with transaction.atomic():
                        super().save(*args, **kwargs)
                    break
                except IntegrityError as e:
                    if "quotation_number" in str(e) and attempt < max_retries - 1:
                        self.quotation_number = None
                        continue
                    raise
        else:
            super().save(*args, **kwargs)


class QuotationLineItem(models.Model):
    line_item_id = models.AutoField(primary_key=True)
    quotation = models.ForeignKey(
        Quotation, on_delete=models.CASCADE, related_name="line_items"
    )
    name = models.CharField(max_length=500)
    description = models.TextField(blank=True, null=True)
    quantity = models.DecimalField(max_digits=20, decimal_places=2, default=1)
    unit_price = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    total = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "line_item_id"]

    def save(self, *args, **kwargs):
        self.total = (self.quantity or 0) * (self.unit_price or 0)
        super().save(*args, **kwargs)


class Receipt(models.Model):
    receipt_id = models.AutoField(primary_key=True)
    payment = models.OneToOneField(
        Payment, on_delete=models.CASCADE, related_name="receipt"
    )
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="receipts"
    )
    receipt_number = models.CharField(max_length=50, unique=True)
    issue_date = models.DateTimeField(auto_now_add=True)
    status_choices = [("issued", "Issued"), ("cancelled", "Cancelled")]
    status = models.CharField(max_length=20, choices=status_choices, default="issued")
    amount = models.DecimalField(max_digits=20, decimal_places=2)
    notes = models.TextField(blank=True, null=True)
    # When it was last emailed to the client, and to which address.
    sent_at = models.DateTimeField(null=True, blank=True)
    sent_to = models.EmailField(blank=True, default="")

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_receipts",
    )

    def save(self, *args, **kwargs):
        if not self.receipt_number:
            max_retries = 3
            for attempt in range(max_retries):
                self.receipt_number = _next_document_number(
                    Receipt, self.organization, "receipt_number", "REC"
                )
                try:
                    with transaction.atomic():
                        super().save(*args, **kwargs)
                    break
                except IntegrityError as e:
                    if "receipt_number" in str(e) and attempt < max_retries - 1:
                        self.receipt_number = None
                        continue
                    raise
        else:
            super().save(*args, **kwargs)


class SubscriptionPayment(models.Model):
    """
    Tracks payments made by Organizations for their SaaS subscription plans.
    """

    subscription_payment_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        related_name="subscription_payments",
    )
    subscription = models.ForeignKey(
        "users.Subscription",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="payments",
    )
    amount = models.DecimalField(max_digits=20, decimal_places=2)
    currency = models.CharField(max_length=10, default="NGN")
    status_choices = [
        ("pending", "Pending"),
        ("successful", "Successful"),
        ("failed", "Failed"),
    ]
    status = models.CharField(max_length=20, choices=status_choices, default="pending")
    payment_date = models.DateTimeField(auto_now_add=True)
    reference = models.CharField(max_length=100, unique=True, blank=True, null=True)
    notes = models.TextField(blank=True, null=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.organization.name} - {self.amount} - {self.status}"


class GeneralExpense(FundedExpense):
    general_expense_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="general_expenses"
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
        related_name="general_expenses",
    )
    name = models.CharField(max_length=255)
    # Where the money goes each month (issue 74).
    CATEGORY_CHOICES = [
        ("rent", "Rent"),
        ("salaries", "Salaries and wages"),
        ("fuel", "Fuel and transport"),
        ("repairs", "Repairs and maintenance"),
        ("equipment", "New equipment"),
        ("utilities", "Power, internet and phone"),
        ("marketing", "Marketing"),
        ("fees", "Bank fees and taxes"),
        ("other", "Other"),
    ]
    category = models.CharField(
        max_length=20, choices=CATEGORY_CHOICES, default="other"
    )
    amount = models.DecimalField(max_digits=20, decimal_places=2, default=0)
    description = models.TextField(blank=True, null=True)
    date = models.DateField(blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_general_expenses",
    )

    def save(self, *args, **kwargs):
        if self.vendor_id and not (self.name or "").strip():
            self.name = self.vendor.service or self.vendor.business_name
        # An expense always has a date, so "This month" and the date filters
        # count it (issue 73). No date given means today.
        if not self.date:
            from django.utils import timezone

            self.date = timezone.localdate()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} - {self.amount}"


class CreditNote(models.Model):
    """A correction to an invoice that has been paid (so is locked): it
    lowers what the invoice is worth, and revenue with it, without changing
    the invoice that was sent. If the client paid more than the new total,
    the difference is what you owe them back."""

    credit_note_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="credit_notes"
    )
    invoice = models.ForeignKey(
        Invoice, on_delete=models.PROTECT, related_name="credit_notes"
    )
    number = models.CharField(max_length=50, unique=True)
    amount = models.DecimalField(max_digits=20, decimal_places=2)
    reason = models.CharField(max_length=255)
    issue_date = models.DateTimeField(default=timezone.now)
    refunded = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )

    class Meta:
        ordering = ["-issue_date", "-credit_note_id"]

    def save(self, *args, **kwargs):
        if self.invoice_id and not self.organization_id:
            self.organization_id = self.invoice.organization_id
        if not self.number:
            base = (self.invoice.invoice_number or f"INV-{self.invoice_id}")[:40]
            n = CreditNote.objects.filter(invoice_id=self.invoice_id).count() + 1
            self.number = f"CN-{base}-{n}"
            while CreditNote.objects.filter(number=self.number).exists():
                n += 1
                self.number = f"CN-{base}-{n}"
        super().save(*args, **kwargs)

    def __str__(self):
        return self.number
