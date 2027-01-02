from datetime import timedelta
from rest_framework import serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from .models import (
    Organization,
    OrganizationAccountDetails,
    BankAccount,
    Subscription,
    SubscriptionPlan,
    User,
    Client,
    Vendor,
    Currency,
    Feedback,
    GlobalConfig,
    Waitlist,
)


class GlobalConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = GlobalConfig
        fields = [
            "free_tier_monthly_quota",
            "max_organizations_per_user",
            "annual_report_emails_enabled",
        ]


# "Remember me" sessions: the refresh token lasts this long and is renewed
# (rolling) every time the app refreshes its access token.
REMEMBER_ME_LIFETIME = timedelta(days=30)


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["remember_me"] = serializers.BooleanField(
            required=False, default=False
        )

    def validate(self, attrs):
        remember = bool(attrs.pop("remember_me", False))
        data = super().validate(attrs)
        if remember:
            refresh = self.get_token(self.user)
            refresh["remember"] = True
            refresh.set_exp(lifetime=REMEMBER_ME_LIFETIME)
            data["refresh"] = str(refresh)
            data["access"] = str(refresh.access_token)
        if not self.user.email_verified:
            # The page they go to says "We sent a 6-digit code": send one
            # now (the sign-up code may have expired or never arrived).
            from .utils import send_verification_email_if_due

            sent = send_verification_email_if_due(self.user)
            raise serializers.ValidationError(
                {
                    "email": "Please verify your email address before logging in.",
                    "code_sent": sent,
                }
            )
        # Check the subscription on every login: record an overdue renewal
        # as expired and tell the client so it can prompt for renewal.
        org = getattr(self.user, "organization", None)
        if org is not None and not self.user.is_superuser:
            from .subscriptions import expire_if_due, subscription_state

            expire_if_due(org)
            data["subscription"] = subscription_state(org)

        # JWT login doesn't go through django.contrib.auth.login(), so send
        # the standard signal ourselves. Receivers include the annual report
        # backup trigger (reports.signals).
        from django.contrib.auth.signals import user_logged_in

        user_logged_in.send(
            sender=self.user.__class__,
            request=self.context.get("request"),
            user=self.user,
        )
        return data


class CustomTokenRefreshSerializer(serializers.Serializer):
    """Issues a new access token *and* a new refresh token (rolling session),
    keeping a remember-me session's longer lifetime."""

    refresh = serializers.CharField()

    def validate(self, attrs):
        from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
        from rest_framework_simplejwt.settings import api_settings as jwt_settings
        from rest_framework_simplejwt.tokens import RefreshToken

        try:
            refresh = RefreshToken(attrs["refresh"])
        except TokenError as e:
            raise InvalidToken(e.args[0])

        data = {"access": str(refresh.access_token)}
        refresh.set_jti()
        refresh.set_exp(
            lifetime=(
                REMEMBER_ME_LIFETIME
                if refresh.get("remember")
                else jwt_settings.REFRESH_TOKEN_LIFETIME
            )
        )
        refresh.set_iat()
        data["refresh"] = str(refresh)
        return data


class CurrencySerializer(serializers.ModelSerializer):
    class Meta:
        model = Currency
        fields = ["id", "name", "code", "symbol", "status"]


class SubscriptionPlanSerializer(serializers.ModelSerializer):
    class Meta:
        model = SubscriptionPlan
        fields = [
            "id",
            "name",
            "description",
            "price",
            "billing_cycle",
            "max_invoices_per_month",
            "max_inventory_booking_per_month",
            "has_booking",
            "has_invoice",
            "has_inventory",
            "has_projects",
            "has_expenses",
            "is_free",
            "is_active",
            "created_at",
        ]


class FeedbackSerializer(serializers.ModelSerializer):
    class Meta:
        model = Feedback
        fields = [
            "id",
            "user",
            "organization",
            "type",
            "rating",
            "subject",
            "message",
            "created_at",
        ]
        read_only_fields = ["id", "user", "organization", "created_at"]


class SubscriptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = Subscription
        fields = [
            "id",
            "subscription_id",
            "plan_name",
            "status",
            "current_period_end",
            "max_invoices_per_month",
        ]
        read_only_fields = ["status", "current_period_end"]


class OrganizationAccountDetailsSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrganizationAccountDetails
        fields = ["account_name", "account_number", "bank_name", "bank_code"]


from users.mixins import TenantSerializerMixin


class BankAccountSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    class Meta:
        model = BankAccount
        fields = [
            "bank_account_id",
            "bank_name",
            "account_number",
            "account_name",
            "account_type",
            "swift_code",
            "notes",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]


class OrganizationSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    subscription = SubscriptionSerializer(read_only=True)
    account_details = OrganizationAccountDetailsSerializer(read_only=True)
    currency = CurrencySerializer(read_only=True)
    currency_id = serializers.PrimaryKeyRelatedField(
        queryset=Currency.objects.all(),
        source="currency",
        write_only=True,
        required=False,
        allow_null=True,
    )
    revenue = serializers.SerializerMethodField()
    financials_by_currency = serializers.SerializerMethodField()
    total_bookings = serializers.SerializerMethodField()
    total_invoices = serializers.SerializerMethodField()
    expenses = serializers.SerializerMethodField()
    detected_location = serializers.SerializerMethodField()
    marketplace_profile_missing = serializers.SerializerMethodField()

    company_logo = serializers.SerializerMethodField()
    company_logo_upload = serializers.ImageField(
        source="company_logo", write_only=True, required=False, allow_null=True
    )

    class Meta:
        model = Organization
        fields = [
            "id",
            "name",
            "company_logo",
            "company_logo_upload",
            "address",
            "country",
            "city",
            "timezone",
            "detected_location",
            "marketplace_profile_missing",
            "phone_number",
            "email",
            "tax_id",
            "payout_account_id",
            "subscription",
            "account_details",
            "currency",
            "currency_id",
            "primary_color",
            "vendor_payment_before_event_percentage",
            "vendor_payment_after_event_percentage",
            "is_active",
            "created_at",
            "revenue",
            "total_bookings",
            "total_invoices",
            "expenses",
            "financials_by_currency",
            "signup_source",
            "signup_campaign",
            "signup_referrer",
        ]
        read_only_fields = [
            "created_at",
            "signup_source",
            "signup_campaign",
            "signup_referrer",
        ]

    def get_company_logo(self, obj):
        """Return the full absolute URL for the logo (works with Cloudinary, S3, and local storage)."""
        if not obj.company_logo:
            return None
        try:
            url = obj.company_logo.url
            # Already a full URL (Cloudinary, S3)
            if url.startswith("http"):
                return url
            # Protocol-relative (//res.cloudinary.com/...)
            if url.startswith("//"):
                return "https:" + url
            # Relative URL — build absolute using request context
            request = self.context.get("request")
            if request:
                return request.build_absolute_uri(url)
            return url
        except Exception:
            return None

    def get_marketplace_profile_missing(self, obj):
        from .marketplace import marketplace_profile_missing

        return marketplace_profile_missing(obj)

    def validate_timezone(self, value):
        from zoneinfo import available_timezones

        if value not in available_timezones():
            raise serializers.ValidationError(f"'{value}' is not a valid time zone.")
        return value

    def get_detected_location(self, obj):
        from .location import parse_location

        city, country = parse_location(obj.address)
        return {"city": city, "country": country}

    def get_revenue(self, obj):
        return getattr(obj, "revenue", 0.00)

    def get_financials_by_currency(self, obj):
        from django.db.models import Sum
        from payment.models import Invoice

        default_currency_code = obj.currency.code if obj.currency else "NGN"
        default_currency_symbol = obj.currency.symbol if obj.currency else "₦"
        expenses = getattr(obj, "expenses", 0.00) or 0.00

        # Try to avoid N+1 if we don't strictly need to.
        # But for SuperAdmin paginated list, 10 queries is fine.
        invoices = (
            Invoice.objects.filter(organization=obj)
            .values("currency__code", "currency__symbol")
            .annotate(revenue=Sum("total_amount"))
        )

        results = {}
        for inv in invoices:
            code = inv["currency__code"] or default_currency_code
            symbol = inv["currency__symbol"] or default_currency_symbol
            results[code] = {
                "currency_code": code,
                "currency_symbol": symbol,
                "revenue": float(inv["revenue"] or 0.00),
                "expenses": 0.0,
            }

        if expenses > 0:
            if default_currency_code not in results:
                results[default_currency_code] = {
                    "currency_code": default_currency_code,
                    "currency_symbol": default_currency_symbol,
                    "revenue": 0.0,
                    "expenses": float(expenses),
                }
            else:
                results[default_currency_code]["expenses"] = float(expenses)

        if not results:
            results[default_currency_code] = {
                "currency_code": default_currency_code,
                "currency_symbol": default_currency_symbol,
                "revenue": 0.0,
                "expenses": 0.0,
            }

        return list(results.values())

    def get_total_bookings(self, obj):
        return getattr(obj, "total_bookings", 0)

    def get_total_invoices(self, obj):
        return getattr(obj, "total_invoices", 0)

    def get_expenses(self, obj):
        return getattr(obj, "expenses", 0.00)


class UserSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    organization_id = serializers.IntegerField(source="organization.id", read_only=True)
    organization_name = serializers.CharField(
        source="organization.name", read_only=True
    )
    organizations_list = serializers.SerializerMethodField()
    active_role_permissions = serializers.SerializerMethodField()
    subscription_plan = serializers.CharField(
        source="organization.subscription_plan", read_only=True
    )
    currency_symbol = serializers.SerializerMethodField()
    has_booking = serializers.SerializerMethodField()
    has_invoice = serializers.SerializerMethodField()
    subscription_usage = serializers.SerializerMethodField()
    subscription_state = serializers.SerializerMethodField()
    marketplace_profile_missing = serializers.SerializerMethodField()
    allow_store = serializers.SerializerMethodField()
    # What the plan includes, so the app can say so before a refusal.
    plan_features = serializers.SerializerMethodField()

    def get_plan_features(self, obj):
        org = getattr(obj, "organization", None)
        if org is None:
            return {}
        from .subscriptions import effective_plan

        plan = effective_plan(org)
        if plan is None:
            return {}
        return {
            "projects": plan.has_projects,
            "expenses": plan.has_expenses,
            "inventory": plan.has_inventory,
        }

    class Meta:
        model = User
        fields = [
            "id",
            "username",
            "email",
            "first_name",
            "last_name",
            "role",
            "organization_id",
            "organization_name",
            "organizations_list",
            "active_role_permissions",
            "subscription_plan",
            "currency_symbol",
            "has_booking",
            "has_invoice",
            "subscription_usage",
            "subscription_state",
            "marketplace_profile_missing",
            "allow_store",
            "plan_features",
            "is_active",
            "is_superuser",
        ]
        read_only_fields = ["is_active"]

    # Who someone is on the platform and in the account is never set by
    # themselves or by a team editor: only a platform super-admin can.
    PRIVILEGED_FIELDS = ("is_superuser", "role")

    def validate(self, attrs):
        attrs = super().validate(attrs)
        request = self.context.get("request")
        if not getattr(getattr(request, "user", None), "is_superuser", False):
            for field in self.PRIVILEGED_FIELDS:
                attrs.pop(field, None)
        return attrs

    def get_organizations_list(self, obj):
        orgs_dict = {}

        if hasattr(obj, "organizations"):
            for org in obj.organizations.all():
                if not getattr(org, "is_deleted", False):
                    orgs_dict[org.id] = {"id": org.id, "name": org.name}

        if obj.organization and not getattr(obj.organization, "is_deleted", False):
            orgs_dict[obj.organization.id] = {
                "id": obj.organization.id,
                "name": obj.organization.name,
            }

        from .models import OrganizationMembership, Organization

        # Include organizations they own/created
        for org in Organization.objects.filter(created_by=obj, is_deleted=False):
            orgs_dict[org.id] = {"id": org.id, "name": org.name}

        for membership in OrganizationMembership.objects.filter(
            user=obj, organization__is_deleted=False
        ):
            orgs_dict[membership.organization.id] = {
                "id": membership.organization.id,
                "name": membership.organization.name,
            }

        return list(orgs_dict.values())

    def get_active_role_permissions(self, obj):
        if obj.is_superuser:
            return {"_all": ["read", "write", "delete"]}

        org = obj.organization
        if not org:
            return {}

        try:
            membership = obj.memberships.get(organization=org, is_active=True)
            if membership.role:
                return membership.role.permissions
        except:
            pass

        # Legacy fallback: If no membership exists, but this is their primary legacy org
        # and they were a global admin, grant them admin access for backwards compatibility.
        if obj.role == "admin" and getattr(obj, "organization_id", None) == org.id:
            return {"_all": ["read", "write", "delete"]}

        return {}

    def get_marketplace_profile_missing(self, obj):
        from .marketplace import marketplace_profile_missing

        org = getattr(obj, "organization", None)
        return marketplace_profile_missing(org) if org else []

    def get_allow_store(self, obj):
        from django.conf import settings

        if getattr(obj, "is_superuser", False):
            return True
        allowed = [e.strip().lower() for e in getattr(settings, "ALLOW_STORE", [])]
        user_email = (getattr(obj, "email", None) or "").strip().lower()
        return bool(user_email and user_email in allowed)

    def get_subscription_state(self, obj):
        org = getattr(obj, "organization", None)
        if org is None:
            return None
        from .subscriptions import subscription_state

        return subscription_state(org)

    def get_currency_symbol(self, obj):
        if (
            hasattr(obj, "organization")
            and obj.organization
            and obj.organization.currency
        ):
            return obj.organization.currency.symbol
        return "$"

    def get_has_booking(self, obj):
        if hasattr(obj, "organization") and obj.organization:
            org = obj.organization
            from users.subscriptions import effective_plan_name

            plan_name = effective_plan_name(org)

            if plan_name:
                plan = SubscriptionPlan.objects.filter(
                    name__iexact=plan_name, is_active=True
                ).first()
                if plan:
                    return plan.has_booking

            # Fallback to free plan if we don't find it or if plan_name is empty
            free_plan = SubscriptionPlan.objects.filter(is_free=True).first()
            if free_plan:
                return free_plan.has_booking
        return False

    def get_has_invoice(self, obj):
        if hasattr(obj, "organization") and obj.organization:
            org = obj.organization
            from users.subscriptions import effective_plan_name

            plan_name = effective_plan_name(org)

            if plan_name:
                plan = SubscriptionPlan.objects.filter(
                    name__iexact=plan_name, is_active=True
                ).first()
                if plan:
                    return plan.has_invoice

            # Fallback to free plan if we don't find it or if plan_name is empty
            free_plan = SubscriptionPlan.objects.filter(is_free=True).first()
            if free_plan:
                return free_plan.has_invoice
        return False

    def get_subscription_usage(self, obj):
        usage = {
            "invoices_used": 0,
            "invoices_limit": 10,
            "bookings_used": 0,
            "bookings_limit": 10,
        }
        if hasattr(obj, "organization") and obj.organization:
            org = obj.organization
            from users.subscriptions import effective_plan_name

            plan_name = effective_plan_name(org)

            plan = None
            if plan_name:
                plan = SubscriptionPlan.objects.filter(
                    name__iexact=plan_name, is_active=True
                ).first()

            if not plan:
                plan = SubscriptionPlan.objects.filter(is_free=True).first()

            if plan:
                usage["invoices_limit"] = plan.max_invoices_per_month
                usage["bookings_limit"] = plan.max_inventory_booking_per_month

            from django.utils import timezone

            now = timezone.now()

            from payment.models import Invoice

            usage["invoices_used"] = Invoice.objects.filter(
                organization=org,
                booking__isnull=True,
                created_at__year=now.year,
                created_at__month=now.month,
            ).count()

            from inventory.models import Booking

            # Store requests count once the customer agrees (counted_at).
            usage["bookings_used"] = Booking.objects.filter(
                organization=org, counted_at__year=now.year, counted_at__month=now.month
            ).count()

        return usage


class ClientSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    bookings_count = serializers.IntegerField(read_only=True)
    standalone_invoices_count = serializers.IntegerField(read_only=True)
    invoices_count = serializers.IntegerField(read_only=True)
    created_by_name = serializers.SerializerMethodField()
    updated_by_name = serializers.SerializerMethodField()

    def get_created_by_name(self, obj):
        if obj.created_by:
            return (
                f"{obj.created_by.first_name} {obj.created_by.last_name}".strip()
                or obj.created_by.email
            )
        return None

    def get_updated_by_name(self, obj):
        if obj.updated_by:
            return (
                f"{obj.updated_by.first_name} {obj.updated_by.last_name}".strip()
                or obj.updated_by.email
            )
        return None

    def validate(self, data):
        """Phone numbers must look real, and the same phone or email can't
        be added twice in one organization (issue 46)."""
        import re

        from rest_framework.exceptions import ValidationError

        errors = {}
        for field in ("phone_number", "contact_phone"):
            value = (data.get(field) or "").strip()
            if value:
                digits = re.sub(r"\D", "", value)
                if not re.fullmatch(r"\+?[\d\s().-]+", value) or not (
                    7 <= len(digits) <= 15
                ):
                    errors[field] = "Enter a phone number like 0801 234 5678."
        if errors:
            raise ValidationError(errors)

        request = self.context.get("request")
        org_id = getattr(self.instance, "organization_id", None) or getattr(
            getattr(request, "user", None), "organization_id", None
        )
        if org_id and not (request and request.query_params.get("allow_duplicate")):
            others = Client.objects.filter(organization_id=org_id)
            if self.instance:
                others = others.exclude(pk=self.instance.pk)
            phone = re.sub(r"\D", "", data.get("phone_number") or "")[-10:]
            email = (data.get("email") or "").strip().lower()
            if self.instance:  # only check what is changing
                if phone == re.sub(r"\D", "", self.instance.phone_number or "")[-10:]:
                    phone = ""
                if email == (self.instance.email or "").strip().lower():
                    email = ""
            same = None
            if email:
                same = others.filter(email__iexact=email).first()
            if not same and len(phone) >= 7:
                for c in (
                    others.exclude(phone_number="")
                    .exclude(phone_number__isnull=True)
                    .only(
                        "client_id",
                        "phone_number",
                        "first_name",
                        "last_name",
                        "business_name",
                    )
                ):
                    if re.sub(r"\D", "", c.phone_number)[-10:] == phone:
                        same = c
                        break
            if same:
                name = (
                    same.business_name
                    or f"{same.first_name or ''} {same.last_name or ''}".strip()
                )
                raise ValidationError(
                    {
                        "duplicate": f"{name} already has this "
                        f"{'email' if email and (same.email or '').lower() == email else 'phone number'}.",
                        "duplicate_client_id": same.client_id,
                    }
                )
        return data

    class Meta:
        model = Client
        fields = [
            "client_id",
            "organization",
            "client_type",
            "first_name",
            "last_name",
            "business_name",
            "email",
            "phone_number",
            "contact_name",
            "contact_email",
            "contact_phone",
            "industry",
            "address",
            "city",
            "state",
            "country",
            "tax_information",
            "shipping_details",
            "additional_details",
            "account_name",
            "account_number",
            "bank_name",
            "bank_code",
            "logo",
            "status",
            "bookings_count",
            "standalone_invoices_count",
            "invoices_count",
            "created_by_name",
            "updated_by_name",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at", "organization"]


class VendorSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    created_by_name = serializers.SerializerMethodField()
    updated_by_name = serializers.SerializerMethodField()
    effective_before_event_payment_percentage = serializers.FloatField(read_only=True)
    effective_after_event_payment_percentage = serializers.FloatField(read_only=True)

    def get_created_by_name(self, obj):
        if obj.created_by:
            return (
                f"{obj.created_by.first_name} {obj.created_by.last_name}".strip()
                or obj.created_by.email
            )
        return None

    def get_updated_by_name(self, obj):
        if obj.updated_by:
            return (
                f"{obj.updated_by.first_name} {obj.updated_by.last_name}".strip()
                or obj.updated_by.email
            )
        return None

    class Meta:
        model = Vendor
        fields = [
            "vendor_id",
            "organization",
            "business_name",
            "contact_name",
            "contact_email",
            "contact_phone",
            "service",
            "description",
            "logo",
            "status",
            "before_event_payment_percentage",
            "after_event_payment_percentage",
            "effective_before_event_payment_percentage",
            "effective_after_event_payment_percentage",
            "created_by_name",
            "updated_by_name",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "created_at",
            "updated_at",
            "organization",
            "effective_before_event_payment_percentage",
            "effective_after_event_payment_percentage",
        ]


from django.db import transaction


MIN_PASSWORD_LENGTH = 8


def password_rule(value):
    """One password rule everywhere (issue 90): at least 8 characters, not
    all numbers and not a well-known password."""
    from django.contrib.auth.password_validation import (
        CommonPasswordValidator,
        NumericPasswordValidator,
    )
    from django.core.exceptions import ValidationError as DjangoValidationError

    if len(value or "") < MIN_PASSWORD_LENGTH:
        raise serializers.ValidationError(
            f"Use at least {MIN_PASSWORD_LENGTH} characters."
        )
    try:
        NumericPasswordValidator().validate(value)
    except DjangoValidationError:
        raise serializers.ValidationError("Use letters as well as numbers.")
    try:
        CommonPasswordValidator().validate(value)
    except DjangoValidationError:
        raise serializers.ValidationError(
            "That password is too common. Choose another."
        )
    return value


class RegisterSerializer(serializers.Serializer):
    company_name = serializers.CharField(max_length=255)
    full_name = serializers.CharField(max_length=255)
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, validators=[password_rule])
    currency_id = serializers.IntegerField(required=False, allow_null=True)
    # Where they came from: the sign-up link's ?ref= / utm_source and
    # utm_campaign, and the page that sent them (see signup_source).
    signup_source = serializers.CharField(
        required=False, allow_blank=True, max_length=100
    )
    signup_campaign = serializers.CharField(
        required=False, allow_blank=True, max_length=200
    )
    signup_referrer = serializers.CharField(
        required=False, allow_blank=True, max_length=500
    )

    def validate_email(self, value):
        if User.objects.filter(email=value).exists():
            raise serializers.ValidationError("A user with this email already exists.")
        return value

    def create(self, validated_data):
        with transaction.atomic():
            currency_id = validated_data.get("currency_id")
            currency_obj = None
            if currency_id:
                try:
                    currency_obj = Currency.objects.get(id=currency_id)
                except Currency.DoesNotExist:
                    pass
            from . import signup_source as src

            referrer = validated_data.get("signup_referrer", "")
            request = self.context.get("request")
            own_host = request.get_host().split(":")[0] if request else ""
            organization = Organization.objects.create(
                name=validated_data["company_name"],
                currency=currency_obj,
                signup_source=src.clean(
                    validated_data.get("signup_source"), referrer, own_host
                ),
                signup_campaign=(validated_data.get("signup_campaign") or "").strip()[
                    :100
                ],
                signup_referrer=src.referrer_host(referrer),
            )

            names = validated_data["full_name"].split(" ", 1)
            first_name = names[0]
            last_name = names[1] if len(names) > 1 else ""

            user = User.objects.create_user(
                username=validated_data["email"],
                email=validated_data["email"],
                password=validated_data["password"],
                first_name=first_name,
                last_name=last_name,
                role="admin",
                organization=organization,
            )
            return user


class VerifyOTPSerializer(serializers.Serializer):
    email = serializers.EmailField()
    code = serializers.CharField(max_length=6)


class SetNewPasswordSerializer(serializers.Serializer):
    email = serializers.EmailField()
    code = serializers.CharField(max_length=6)
    new_password = serializers.CharField(write_only=True, validators=[password_rule])


class AdminChangePasswordSerializer(serializers.Serializer):
    new_password = serializers.CharField(write_only=True, validators=[password_rule])


class ChangePasswordSerializer(serializers.Serializer):
    current_password = serializers.CharField(write_only=True)
    new_password = serializers.CharField(write_only=True, validators=[password_rule])


class AcceptInviteSerializer(serializers.Serializer):
    uid = serializers.CharField()
    token = serializers.CharField()
    new_password = serializers.CharField(write_only=True, validators=[password_rule])


from .models import Role, OrganizationMembership


class RoleSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    class Meta:
        model = Role
        fields = [
            "id",
            "organization",
            "name",
            "description",
            "permissions",
            "created_at",
        ]
        read_only_fields = ["organization", "created_at"]


class OrganizationMembershipSerializer(
    TenantSerializerMixin, serializers.ModelSerializer
):
    user_email = serializers.CharField(source="user.email", read_only=True)
    user_first_name = serializers.CharField(source="user.first_name", read_only=True)
    user_last_name = serializers.CharField(source="user.last_name", read_only=True)
    role_name = serializers.CharField(source="role.name", read_only=True)

    class Meta:
        model = OrganizationMembership
        fields = [
            "id",
            "user",
            "organization",
            "role",
            "is_active",
            "created_at",
            "user_email",
            "user_first_name",
            "user_last_name",
            "role_name",
        ]
        read_only_fields = ["organization", "created_at"]


class WaitlistSerializer(serializers.ModelSerializer):
    referral_type = serializers.CharField(required=False, default="event_budget")

    class Meta:
        model = Waitlist
        fields = [
            "id",
            "first_name",
            "last_name",
            "company",
            "email",
            "referral_type",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate_referral_type(self, value):
        if not value:
            return "event_budget"
        normalized = value.strip().lower().replace(" ", "_").replace("-", "_")
        valid_types = dict(Waitlist.REFERRAL_TYPE_CHOICES).keys()
        if normalized in valid_types:
            return normalized
        return "event_budget"
