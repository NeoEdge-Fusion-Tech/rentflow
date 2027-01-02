from django.db import models
from django.contrib.auth.models import AbstractUser
from django.conf import settings


class Currency(models.Model):
    name = models.CharField(max_length=50)
    code = models.CharField(max_length=10, unique=True)
    symbol = models.CharField(max_length=10)
    status = models.CharField(
        max_length=20,
        choices=[("active", "Active"), ("inactive", "Inactive")],
        default="active",
    )

    def __str__(self):
        return f"{self.code} - {self.name}"


class Organization(models.Model):
    name = models.CharField(max_length=255)
    company_logo = models.ImageField(upload_to="logos/", blank=True, null=True)
    address = models.TextField(blank=True, null=True)
    # Structured location, used by the marketplace's location filter.
    country = models.CharField(max_length=100, blank=True, default="")
    city = models.CharField(max_length=100, blank=True, default="")
    # IANA name, e.g. "Africa/Lagos". Opening hours and booking times are
    # interpreted in this zone.
    timezone = models.CharField(max_length=64, default="Africa/Lagos")
    phone_number = models.CharField(max_length=20, blank=True, null=True)
    email = models.EmailField(blank=True, null=True)
    tax_id = models.CharField(
        max_length=100, blank=True, null=True, help_text="VAT/Tax Identification Number"
    )
    payout_account_id = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text="Stripe Connect Account ID or similar",
    )
    currency = models.ForeignKey(
        Currency, on_delete=models.SET_NULL, null=True, blank=True
    )
    primary_color = models.CharField(
        max_length=7,
        blank=True,
        null=True,
        default="#7c3aed",
        help_text="Hex color code for invoices and branding",
    )
    vendor_payment_before_event_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        default=70.00,
        help_text="Default percentage of vendor payment due before event",
    )
    vendor_payment_after_event_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        default=30.00,
        help_text="Default percentage of vendor payment due after event",
    )
    subscription_plan = models.CharField(
        max_length=50,
        choices=[("free", "Free"), ("basic", "Basic"), ("pro", "Pro")],
        default="free",
    )
    is_active = models.BooleanField(default=True)
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    # Where the business signed up from: the sign-up link's ?ref= (or
    # utm_source), e.g. instagram, x, whatsapp; else the site that sent
    # them; "direct" when neither is known. Set once, at sign-up.
    signup_source = models.CharField(max_length=50, blank=True, default="")
    signup_campaign = models.CharField(max_length=100, blank=True, default="")
    signup_referrer = models.CharField(max_length=255, blank=True, default="")
    # Activity tracking (self-referential — set during create/update)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_organizations",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_organizations",
    )

    @property
    def tzinfo(self):
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

        try:
            return ZoneInfo(self.timezone or "UTC")
        except (ZoneInfoNotFoundError, ValueError):
            return ZoneInfo("UTC")

    @property
    def location(self):
        """(city, country): the explicit fields if set, otherwise whatever
        can be read from the free-text address."""
        from .location import parse_location

        city, country = self.city or "", self.country or ""
        if not (city and country):
            guess_city, guess_country = parse_location(self.address)
            country = country or guess_country
            # Only borrow the guessed city if it's in the same country.
            if not city and guess_country == country:
                city = guess_city
        return city, country


class OrganizationAccountDetails(models.Model):
    organization = models.OneToOneField(
        Organization, on_delete=models.CASCADE, related_name="account_details"
    )
    account_name = models.CharField(max_length=255, blank=True, null=True)
    account_number = models.CharField(max_length=255, blank=True, null=True)
    bank_name = models.CharField(max_length=255, blank=True, null=True)
    bank_code = models.CharField(max_length=255, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_org_account_details",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_org_account_details",
    )


class BankAccount(models.Model):
    """
    A bank account belonging to an organization that can be selected per-invoice
    (e.g. an org may quote different accounts for different currencies/banks).
    Distinct from OrganizationAccountDetails, which is the single payout account
    used for Paystack transfer reconciliation.
    """

    bank_account_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="bank_accounts"
    )
    bank_name = models.CharField(max_length=255)
    account_number = models.CharField(max_length=50)
    account_name = models.CharField(max_length=255)
    account_type = models.CharField(
        max_length=20,
        choices=[("savings", "Savings"), ("current", "Current")],
        default="savings",
    )
    swift_code = models.CharField(max_length=20, blank=True, null=True)
    notes = models.TextField(blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_bank_accounts",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_bank_accounts",
    )


class SubscriptionPlan(models.Model):
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True, null=True)
    price = models.DecimalField(max_digits=10, decimal_places=2, default=0.0)
    billing_cycle = models.CharField(
        max_length=20,
        choices=[("monthly", "Monthly"), ("yearly", "Yearly")],
        default="monthly",
    )
    max_invoices_per_month = models.IntegerField(
        default=10, help_text="Set to -1 for unlimited."
    )
    max_inventory_booking_per_month = models.IntegerField(
        default=10, help_text="Set to -1 for unlimited."
    )
    has_booking = models.BooleanField(default=True)
    has_invoice = models.BooleanField(default=True)
    has_inventory = models.BooleanField(default=True)
    # Projects (with their checklists and costs) and general expenses
    # (issue 81). On by default so no plan loses anything until a super
    # admin turns them off to match the Pricing page.
    has_projects = models.BooleanField(default=True)
    has_expenses = models.BooleanField(default=True)
    is_free = models.BooleanField(default=False)

    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def save(self, *args, **kwargs):
        if self.is_free:
            SubscriptionPlan.objects.filter(is_free=True).exclude(pk=self.pk).update(
                is_free=False
            )
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} (${self.price}/{self.billing_cycle})"


class Feedback(models.Model):
    TYPE_CHOICES = [
        ("feedback", "Product Feedback"),
        ("contact", "Contact Support"),
        ("rating", "App Rating"),
    ]
    user = models.ForeignKey("User", on_delete=models.CASCADE, related_name="feedbacks")
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        related_name="feedbacks",
        null=True,
        blank=True,
    )
    type = models.CharField(max_length=20, choices=TYPE_CHOICES, default="feedback")
    rating = models.PositiveIntegerField(null=True, blank=True)
    subject = models.CharField(max_length=255, null=True, blank=True)
    message = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.type} by {self.user.email}"


class Subscription(models.Model):
    organization = models.OneToOneField(
        Organization, on_delete=models.CASCADE, related_name="subscription"
    )
    subscription_id = models.CharField(max_length=255, blank=True, null=True)
    plan_name = models.CharField(max_length=50)
    status = models.CharField(max_length=50, default="active")
    max_invoices_per_month = models.IntegerField(
        default=10,
        help_text="Maximum number of invoices this subscription can generate per month. Set to -1 for unlimited.",
    )
    current_period_end = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_subscriptions",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_subscriptions",
    )


class User(AbstractUser):
    ROLE_CHOICES = (
        ("admin", "Admin"),
        ("staff", "Staff"),
        ("validator", "Validator"),
        ("customer", "Customer"),
    )
    email = models.EmailField(unique=True)
    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default="staff")
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        related_name="users",
        null=True,
        blank=True,
    )
    organizations = models.ManyToManyField(
        Organization,
        related_name="members",
        blank=True,
    )
    phone_number = models.CharField(max_length=20, blank=True, null=True)
    email_verified = models.BooleanField(default=False)
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)
    # Track who last modified this user
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="modified_users",
    )


class Client(models.Model):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="clients"
    )
    client_id = models.AutoField(primary_key=True)
    client_type = models.CharField(
        max_length=20,
        choices=[("business", "Business"), ("individual", "Individual")],
        default="business",
    )
    logo = models.ImageField(upload_to="client_logos/", blank=True, null=True)
    business_name = models.CharField(max_length=255, blank=True, null=True)
    first_name = models.CharField(max_length=255, blank=True, null=True)
    last_name = models.CharField(max_length=255, blank=True, null=True)
    email = models.EmailField(blank=True, null=True)
    phone_number = models.CharField(max_length=20, blank=True, null=True)
    contact_name = models.CharField(max_length=255, blank=True, null=True)
    contact_email = models.EmailField(blank=True, null=True)
    contact_phone = models.CharField(max_length=20, blank=True, null=True)
    industry = models.CharField(max_length=100, blank=True, null=True)
    address = models.TextField(blank=True, null=True)
    city = models.CharField(max_length=100, blank=True, null=True)
    state = models.CharField(max_length=100, blank=True, null=True)
    country = models.CharField(max_length=100, blank=True, null=True)
    tax_information = models.TextField(blank=True, null=True)
    shipping_details = models.TextField(blank=True, null=True)
    additional_details = models.TextField(blank=True, null=True)
    account_name = models.CharField(max_length=255, blank=True, null=True)
    account_number = models.CharField(max_length=255, blank=True, null=True)
    bank_name = models.CharField(max_length=255, blank=True, null=True)
    bank_code = models.CharField(max_length=255, blank=True, null=True)
    status = models.CharField(
        max_length=20,
        choices=[("active", "Active"), ("inactive", "Inactive")],
        default="active",
    )
    password = models.CharField(max_length=128, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_clients",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_clients",
    )

    def __str__(self):
        # Shown in delete messages and the deletion log (fix list 22).
        name = f"{self.first_name or ''} {self.last_name or ''}".strip()
        if self.client_type == "business" and self.business_name:
            name = self.business_name
        return (
            name
            or self.business_name
            or self.email
            or self.phone_number
            or f"Client {self.pk}"
        )


class Vendor(models.Model):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="vendors"
    )
    vendor_id = models.AutoField(primary_key=True)
    logo = models.ImageField(upload_to="vendor_logos/", blank=True, null=True)
    business_name = models.CharField(max_length=255)
    contact_name = models.CharField(max_length=255, blank=True, null=True)
    contact_email = models.EmailField(blank=True, null=True)
    contact_phone = models.CharField(max_length=20, blank=True, null=True)
    # What they do: optional (drivers and loaders are saved here too).
    service = models.CharField(max_length=255, blank=True, default="")
    description = models.TextField(blank=True, null=True)
    status = models.CharField(
        max_length=20,
        choices=[("active", "Active"), ("inactive", "Inactive")],
        default="active",
    )
    password = models.CharField(max_length=128, blank=True, null=True)
    before_event_payment_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Percentage of payment due before event. If null, inherits from organization.",
    )
    after_event_payment_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Percentage of payment due after event. If null, inherits from organization.",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_vendors",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_vendors",
    )

    @property
    def effective_before_event_payment_percentage(self):
        if self.before_event_payment_percentage is not None:
            return float(self.before_event_payment_percentage)
        if (
            self.organization
            and self.organization.vendor_payment_before_event_percentage is not None
        ):
            return float(self.organization.vendor_payment_before_event_percentage)
        return 70.0

    @property
    def effective_after_event_payment_percentage(self):
        if self.after_event_payment_percentage is not None:
            return float(self.after_event_payment_percentage)
        if (
            self.organization
            and self.organization.vendor_payment_after_event_percentage is not None
        ):
            return float(self.organization.vendor_payment_after_event_percentage)
        return 30.0

    def __str__(self):
        return self.business_name


class OTP(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="otps")
    code = models.CharField(max_length=6)
    purpose = models.CharField(
        max_length=50,
        choices=[
            ("email_verification", "Email Verification"),
            ("password_reset", "Password Reset"),
        ],
    )
    is_used = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()

    def __str__(self):
        return f"{self.user.email} - {self.purpose} - {self.code}"


class Role(models.Model):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="roles"
    )
    name = models.CharField(max_length=100)
    description = models.TextField(blank=True, null=True)
    permissions = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ("organization", "name")

    def __str__(self):
        return f"{self.name} - {self.organization.name}"


class OrganizationMembership(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="memberships"
    )
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="memberships"
    )
    role = models.ForeignKey(
        Role,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="memberships",
    )
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ("user", "organization")

    def __str__(self):
        return f"{self.user.email} - {self.organization.name}"


class GlobalConfig(models.Model):
    free_tier_monthly_quota = models.IntegerField(
        default=10, help_text="Default monthly invoice/booking quota for free users."
    )
    max_organizations_per_user = models.IntegerField(
        default=5, help_text="Maximum number of businesses a single user can create."
    )
    annual_report_emails_enabled = models.BooleanField(
        default=True,
        help_text="Email organizations their annual financial and inventory "
        "reports when the year closes. Reports are generated either way.",
    )

    class Meta:
        verbose_name = "Global Configuration"
        verbose_name_plural = "Global Configuration"

    @classmethod
    def get_settings(cls):
        obj, created = cls.objects.get_or_create(id=1)
        return obj


class Waitlist(models.Model):
    REFERRAL_TYPE_CHOICES = (
        ("event_budget", "Event Budget"),
        ("waitlist", "Waitlist"),
        ("event_market_space", "Event Market Space"),
    )
    first_name = models.CharField(max_length=150)
    last_name = models.CharField(max_length=150)
    company = models.CharField(max_length=255, blank=True, default="")
    email = models.EmailField()
    referral_type = models.CharField(
        max_length=50,
        choices=REFERRAL_TYPE_CHOICES,
        default="event_budget",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Waitlist"
        verbose_name_plural = "Waitlist Entries"

    def __str__(self):
        return f"{self.first_name} {self.last_name} ({self.email}) - {self.get_referral_type_display()}"


class DeletionLog(models.Model):
    """Who deleted what and when (issue 63). Written by delete signals, so
    every way of deleting is covered; kept after the record itself is gone."""

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, null=True, blank=True
    )
    deleted_by = models.ForeignKey(
        "User", on_delete=models.SET_NULL, null=True, blank=True
    )
    kind = models.CharField(max_length=40)
    record_id = models.CharField(max_length=64)
    label = models.CharField(max_length=255, blank=True)
    details = models.JSONField(default=dict, blank=True)
    deleted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-deleted_at"]
        indexes = [models.Index(fields=["organization", "-deleted_at"])]

    def __str__(self):
        return f"{self.kind} {self.label or self.record_id}"
