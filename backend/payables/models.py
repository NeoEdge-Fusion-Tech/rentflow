"""What the company owes, and to whom.

An expense is a cost whoever paid for it. Who funded it only decides whether
the company now owes someone:

* company        - paid from company money. Nothing owed.
* paid_by_other  - a team member or outside person paid. They are owed.
* on_credit      - not paid yet; the vendor is owed.

Money can also come in the other way: someone lends or advances the company
cash (MoneyReceived). That is a debt too, but not an expense.

Repayments settle those debts. A repayment is never an expense itself (the
cost was counted when it was incurred), so it never touches profit and loss.

Amounts repaid and outstanding are always summed from RepaymentAllocation
rows, never stored, so they cannot drift.
"""

from django.conf import settings
from django.db import models
from django.db.models import Q


class FundedExpense(models.Model):
    """Funding fields shared by GeneralExpense and events.ExpenseLineItem."""

    FUNDING_COMPANY = "company"
    FUNDING_OTHER = "paid_by_other"
    FUNDING_CREDIT = "on_credit"
    FUNDING_CHOICES = [
        (FUNDING_COMPANY, "Company funds"),
        (FUNDING_OTHER, "Paid by someone else"),
        (FUNDING_CREDIT, "Not yet paid (on credit)"),
    ]
    DEBT_SOURCES = (FUNDING_OTHER, FUNDING_CREDIT)

    CLAIM_APPROVED = "approved"
    CLAIM_PENDING = "pending"
    CLAIM_REJECTED = "rejected"
    CLAIM_CHOICES = [
        (CLAIM_APPROVED, "Approved"),
        (CLAIM_PENDING, "Pending approval"),
        (CLAIM_REJECTED, "Rejected"),
    ]

    funding_source = models.CharField(
        max_length=20, choices=FUNDING_CHOICES, default=FUNDING_COMPANY
    )
    creditor = models.ForeignKey(
        "payables.Creditor",
        on_delete=models.RESTRICT,
        null=True,
        blank=True,
        related_name="+",
    )
    # Only debts can be pending/rejected; company-funded spend is approved.
    claim_status = models.CharField(
        max_length=20, choices=CLAIM_CHOICES, default=CLAIM_APPROVED
    )
    review_note = models.TextField(blank=True, null=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    # When a debt should be paid (issue 22). Only for debts.
    pay_by = models.DateField(null=True, blank=True)
    # Company funds, part paid now (fix list 4): the rest is owed to the
    # person paid (the creditor). Empty means paid in full.
    paid_now = models.DecimalField(
        max_digits=20, decimal_places=2, null=True, blank=True
    )

    class Meta:
        abstract = True

    @property
    def is_part_paid(self):
        from decimal import Decimal

        return (
            self.funding_source == self.FUNDING_COMPANY
            and self.paid_now is not None
            and bool(self.creditor_id)
            and Decimal(self.paid_now) < Decimal(self.amount or 0)
        )

    @property
    def is_debt(self):
        return self.funding_source in self.DEBT_SOURCES or self.is_part_paid

    @property
    def owed_amount(self):
        """What the company owes on it: all of it for a debt, the part not
        paid now for company funds."""
        from decimal import Decimal

        amount = Decimal(self.amount or 0)
        if self.funding_source in self.DEBT_SOURCES:
            return amount
        if self.is_part_paid:
            return amount - Decimal(self.paid_now)
        return Decimal("0")


class Creditor(models.Model):
    """Someone the company can owe: a team member, a vendor, or anyone else."""

    KIND_MEMBER = "member"
    KIND_VENDOR = "vendor"
    KIND_OTHER = "other"
    KIND_CHOICES = [
        (KIND_MEMBER, "Team member"),
        (KIND_VENDOR, "Vendor"),
        (KIND_OTHER, "Other person or business"),
    ]

    creditor_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="creditors"
    )
    kind = models.CharField(max_length=20, choices=KIND_CHOICES)
    # SET_NULL: the name is kept on the record, so history survives if the
    # member or vendor is removed.
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="creditor_records",
    )
    vendor = models.ForeignKey(
        "users.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="creditor_records",
    )
    # For "other"; kept as a fallback label for members and vendors.
    name = models.CharField(max_length=255, blank=True)
    phone = models.CharField(max_length=30, blank=True, null=True)
    email = models.EmailField(blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )

    class Meta:
        ordering = ["name", "creditor_id"]
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "user"],
                condition=Q(user__isnull=False),
                name="unique_member_creditor",
            ),
            models.UniqueConstraint(
                fields=["organization", "vendor"],
                condition=Q(vendor__isnull=False),
                name="unique_vendor_creditor",
            ),
        ]

    def save(self, *args, **kwargs):
        # Keep a name snapshot so the record still reads right if the member
        # or vendor is later removed.
        if self.user_id and not self.name:
            self.name = (
                f"{self.user.first_name} {self.user.last_name}".strip()
                or self.user.email
            )
        if self.vendor_id and not self.name:
            self.name = self.vendor.business_name
        super().save(*args, **kwargs)

    @property
    def display_name(self):
        if self.user_id:
            full = f"{self.user.first_name} {self.user.last_name}".strip()
            return full or self.user.email
        if self.vendor_id:
            return self.vendor.business_name
        return self.name

    def __str__(self):
        return self.display_name


class MoneyReceived(models.Model):
    """Cash the company received from someone and must pay back: a loan, an
    advance, or a member putting in their own money. Not income and not an
    expense, so it never touches profit and loss; repayments close it."""

    # Lets debt rows treat this like an expense.
    funding_source = "received"
    claim_status = FundedExpense.CLAIM_APPROVED
    review_note = None

    money_received_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        "users.Organization",
        on_delete=models.CASCADE,
        related_name="money_received",
    )
    creditor = models.ForeignKey(
        Creditor, on_delete=models.RESTRICT, related_name="money_received"
    )
    amount = models.DecimalField(max_digits=20, decimal_places=2)
    date = models.DateField()
    purpose = models.CharField(max_length=255, blank=True)
    # When the company means to pay it back (issue 22).
    pay_by = models.DateField(null=True, blank=True)
    # The company account the money landed in.
    bank_account = models.ForeignKey(
        "users.BankAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="money_received",
    )
    reference = models.CharField(max_length=255, blank=True, null=True)
    note = models.TextField(blank=True, null=True)
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-date", "-money_received_id"]
        verbose_name_plural = "money received"
        constraints = [
            models.CheckConstraint(
                condition=Q(amount__gt=0), name="money_received_amount_positive"
            ),
        ]

    @property
    def name(self):
        return self.purpose or "Money received"

    def __str__(self):
        return f"{self.amount} from {self.creditor}"


class Repayment(models.Model):
    """Money the company paid back to a creditor."""

    repayment_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        "users.Organization", on_delete=models.CASCADE, related_name="repayments"
    )
    creditor = models.ForeignKey(
        Creditor, on_delete=models.RESTRICT, related_name="repayments"
    )
    amount = models.DecimalField(max_digits=20, decimal_places=2)
    date = models.DateField()
    # The company account the money came from.
    bank_account = models.ForeignKey(
        "users.BankAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="repayments",
    )
    reference = models.CharField(max_length=255, blank=True, null=True)
    note = models.TextField(blank=True, null=True)
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-date", "-repayment_id"]

    def __str__(self):
        return f"{self.amount} to {self.creditor}"


class RepaymentAllocation(models.Model):
    """The part of a repayment that settles one expense. Fixed when the
    repayment is recorded, so later edits never rewrite history."""

    allocation_id = models.AutoField(primary_key=True)
    repayment = models.ForeignKey(
        Repayment, on_delete=models.CASCADE, related_name="allocations"
    )
    general_expense = models.ForeignKey(
        "payment.GeneralExpense",
        # RESTRICT: an expense with repayments can't be deleted on its own,
        # but deleting the whole organization still works.
        on_delete=models.RESTRICT,
        null=True,
        blank=True,
        related_name="repayment_allocations",
    )
    event_expense = models.ForeignKey(
        "events.ExpenseLineItem",
        on_delete=models.RESTRICT,
        null=True,
        blank=True,
        related_name="repayment_allocations",
    )
    money_received = models.ForeignKey(
        MoneyReceived,
        on_delete=models.RESTRICT,
        null=True,
        blank=True,
        related_name="repayment_allocations",
    )
    amount = models.DecimalField(max_digits=20, decimal_places=2)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(
                        general_expense__isnull=False,
                        event_expense__isnull=True,
                        money_received__isnull=True,
                    )
                    | Q(
                        general_expense__isnull=True,
                        event_expense__isnull=False,
                        money_received__isnull=True,
                    )
                    | Q(
                        general_expense__isnull=True,
                        event_expense__isnull=True,
                        money_received__isnull=False,
                    )
                ),
                name="allocation_targets_one_debt",
            ),
            models.CheckConstraint(
                condition=Q(amount__gt=0), name="allocation_amount_positive"
            ),
        ]

    @property
    def expense(self):
        return self.general_expense or self.event_expense or self.money_received

    @property
    def kind(self):
        if self.money_received_id:
            return "received"
        return "event" if self.event_expense_id else "general"
