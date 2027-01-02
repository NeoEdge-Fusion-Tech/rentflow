from rest_framework import viewsets, filters, serializers
from rest_framework.views import APIView
from rest_framework import permissions
from rest_framework.decorators import action
from django.utils import timezone
from .permissions import (
    HasModulePermission,
    ReadForMembersWritesNeedModule,
    SuperuserWritesOnly,
)
from .models import OTP
from rest_framework.permissions import IsAdminUser, IsAuthenticated
from rest_framework.throttling import AnonRateThrottle
from rest_framework.response import Response
from django.db.models import Sum, Count, Q
from django.db import transaction
from inventory.models import Booking
import django_filters.rest_framework as django_filters
from dateutil.relativedelta import relativedelta
from config.pagination import StandardResultsSetPagination
from .models import (
    Organization,
    OrganizationAccountDetails,
    BankAccount,
    Subscription,
    SubscriptionPlan,
    User,
    Client,
    Vendor,
    Feedback,
    GlobalConfig,
    Currency,
)
from .serializers import (
    GlobalConfigSerializer,
    OrganizationSerializer,
    SubscriptionSerializer,
    SubscriptionPlanSerializer,
    OrganizationAccountDetailsSerializer,
    BankAccountSerializer,
    UserSerializer,
    ClientSerializer,
    VendorSerializer,
    RegisterSerializer,
    VerifyOTPSerializer,
    SetNewPasswordSerializer,
    AdminChangePasswordSerializer,
    ChangePasswordSerializer,
    CurrencySerializer,
    FeedbackSerializer,
)
from users.mixins import TenantIsolationMixin
from .utils import send_verification_email, send_password_reset_email
from rest_framework import status
from payment.models import Payment, Invoice


class MeAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        # Sessions can outlive a renewal date; check on every app load too.
        org = getattr(request.user, "organization", None)
        if org is not None and not request.user.is_superuser:
            from .subscriptions import expire_if_due
            from reports.services import maybe_generate_due_reports

            expire_if_due(org)
            maybe_generate_due_reports(org)
        serializer = UserSerializer(request.user)
        return Response(serializer.data)

    # What people can change about themselves (issue 88). Never their role,
    # organization or platform access.
    SELF_EDITABLE = ("first_name", "last_name", "email")

    def put(self, request):
        user = request.user
        data = {k: request.data[k] for k in self.SELF_EDITABLE if k in request.data}
        email = (data.get("email") or "").strip().lower()
        if "email" in data:
            if not email:
                return Response({"email": ["Enter your email."]}, status=400)
            if User.objects.filter(email__iexact=email).exclude(pk=user.pk).exists():
                return Response(
                    {"email": ["Another account already uses this email."]},
                    status=400,
                )
            data["email"] = email
        old_email = user.email
        serializer = UserSerializer(
            user, data=data, partial=True, context={"request": request}
        )
        if serializer.is_valid():
            saved = serializer.save()
            # Sign-in uses the email as the username.
            if email and email != (old_email or "").lower():
                if saved.username == old_email:
                    saved.username = email
                saved.save(update_fields=["username"])
            return Response(UserSerializer(saved, context={"request": request}).data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def patch(self, request):
        return self.put(request)

    def delete(self, request):
        user = request.user
        user.delete()
        return Response(
            {"message": "Account deleted successfully."},
            status=status.HTTP_204_NO_CONTENT,
        )


class RegisterAPIView(APIView):
    permission_classes = []

    def post(self, request):
        serializer = RegisterSerializer(data=request.data, context={"request": request})
        if serializer.is_valid():
            user = serializer.save()
            sent = send_verification_email(user)
            return Response(
                {
                    "message": "Registration successful. Please check your email for the verification code.",
                    "user_id": user.id,
                    "email": user.email,
                    # False if the email failed: the page says so and offers
                    # "Send a new code" straight away.
                    "code_sent": sent,
                },
                status=status.HTTP_201_CREATED,
            )
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class VerifyEmailAPIView(APIView):
    permission_classes = []

    def post(self, request):
        serializer = VerifyOTPSerializer(data=request.data)
        if serializer.is_valid():
            email = serializer.validated_data["email"]
            code = serializer.validated_data["code"]
            try:
                user = User.objects.get(email=email)
                otp = OTP.objects.filter(
                    user=user,
                    code=code,
                    purpose="email_verification",
                    is_used=False,
                    expires_at__gt=timezone.now(),
                ).first()
                if otp:
                    otp.is_used = True
                    otp.save()
                    user.email_verified = True
                    user.save()
                    from rest_framework_simplejwt.tokens import RefreshToken

                    refresh = RefreshToken.for_user(user)
                    return Response(
                        {
                            "message": "Email verified successfully.",
                            "access": str(refresh.access_token),
                            "refresh": str(refresh),
                        },
                        status=status.HTTP_200_OK,
                    )
                return Response(
                    {"error": "Invalid or expired OTP."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            except User.DoesNotExist:
                return Response(
                    {"error": "User not found."}, status=status.HTTP_404_NOT_FOUND
                )
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class ResendVerificationEmailAPIView(APIView):
    permission_classes = []

    def post(self, request):
        email = request.data.get("email")
        if not email:
            return Response(
                {"error": "Email is required."}, status=status.HTTP_400_BAD_REQUEST
            )
        try:
            user = User.objects.get(email=email)
            if user.email_verified:
                return Response(
                    {"message": "Email is already verified."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not send_verification_email(user):
                return Response(
                    {
                        "error": "We couldn't send the email just now. Please "
                        "try again in a minute."
                    },
                    status=status.HTTP_502_BAD_GATEWAY,
                )
            return Response(
                {"message": "Verification email sent successfully."},
                status=status.HTTP_200_OK,
            )
        except User.DoesNotExist:
            return Response(
                {"error": "User not found."}, status=status.HTTP_404_NOT_FOUND
            )


class PasswordThrottle(AnonRateThrottle):
    """Codes are 6 digits: slow down guessing."""

    rate = "10/hour"


class TriggerPasswordResetAPIView(APIView):
    permission_classes = []
    throttle_classes = [PasswordThrottle]

    def post(self, request):
        email = request.data.get("email")
        try:
            user = User.objects.get(email=email)
            send_password_reset_email(user)
            return Response(
                {"message": "Password reset OTP sent to email."},
                status=status.HTTP_200_OK,
            )
        except User.DoesNotExist:
            return Response(
                {
                    "message": "If an account with that email exists, an OTP has been sent."
                },
                status=status.HTTP_200_OK,
            )


class SetNewPasswordAPIView(APIView):
    permission_classes = []
    throttle_classes = [PasswordThrottle]

    def post(self, request):
        serializer = SetNewPasswordSerializer(data=request.data)
        if serializer.is_valid():
            email = serializer.validated_data["email"]
            code = serializer.validated_data["code"]
            new_password = serializer.validated_data["new_password"]
            try:
                user = User.objects.get(email=email)
                otp = OTP.objects.filter(
                    user=user,
                    code=code,
                    purpose="password_reset",
                    is_used=False,
                    expires_at__gt=timezone.now(),
                ).first()
                if otp:
                    user.set_password(new_password)
                    user.save()
                    otp.is_used = True
                    otp.save()
                    return Response(
                        {"message": "Password updated successfully."},
                        status=status.HTTP_200_OK,
                    )
                return Response(
                    {"error": "Invalid or expired OTP."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            except User.DoesNotExist:
                return Response(
                    {"error": "User not found."}, status=status.HTTP_404_NOT_FOUND
                )
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class ChangePasswordAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data)
        if serializer.is_valid():
            user = request.user
            if not user.check_password(serializer.validated_data["current_password"]):
                return Response(
                    {"error": "Incorrect current password."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            user.set_password(serializer.validated_data["new_password"])
            user.save()
            return Response(
                {"message": "Password updated successfully."}, status=status.HTTP_200_OK
            )
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class SwitchOrganizationAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        organization_id = request.data.get("organization_id")
        if not organization_id:
            return Response(
                {"error": "organization_id is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = request.user
        try:
            org = user.organizations.get(id=organization_id)
            user.organization = org
            user.save()
            return Response(
                {
                    "message": "Organization switched successfully.",
                    "organization_id": org.id,
                    "organization_name": org.name,
                },
                status=status.HTTP_200_OK,
            )
        except Organization.DoesNotExist:
            return Response(
                {"error": "You do not have access to this organization."},
                status=status.HTTP_403_FORBIDDEN,
            )


class FeedbackAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = FeedbackSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save(
                user=request.user,
                organization=(
                    request.user.organization
                    if hasattr(request.user, "organization")
                    else None
                ),
            )
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class GlobalConfigAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated, permissions.IsAdminUser]

    def get(self, request):
        config = GlobalConfig.get_settings()
        serializer = GlobalConfigSerializer(config)
        return Response(serializer.data)

    def put(self, request):
        config = GlobalConfig.get_settings()
        serializer = GlobalConfigSerializer(config, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class OrganizationViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Organization.objects.all()
    serializer_class = OrganizationSerializer
    # Everyone reads the company details; only Settings may change them.
    permission_classes = [permissions.IsAuthenticated, ReadForMembersWritesNeedModule]
    required_module = "settings"

    def get_permissions(self):
        # Starting another business of your own isn't a settings change.
        if self.action == "create":
            return [permissions.IsAuthenticated()]
        return super().get_permissions()

    def perform_create(self, serializer):
        user = self.request.user

        from users.models import GlobalConfig

        config = GlobalConfig.get_settings()
        max_orgs = config.max_organizations_per_user

        # Count organizations where the user is the owner (creator)
        if Organization.objects.filter(created_by=user).count() >= max_orgs:
            raise serializers.ValidationError(
                {
                    "error": f"You have reached the maximum limit of {max_orgs} businesses."
                }
            )

        organization = serializer.save(created_by=user)

        if not user.is_superuser:
            # Add organization to user's list of organizations
            user.organizations.add(organization)
            if not user.organization:
                user.organization = organization
                user.save()

            from .models import Role, OrganizationMembership

            admin_role, _ = Role.objects.get_or_create(
                organization=organization,
                name="admin",
                defaults={"permissions": {"_all": ["read", "write", "delete"]}},
            )
            OrganizationMembership.objects.create(
                user=user, organization=organization, role=admin_role, is_active=True
            )
            from .roles import ensure_default_roles

            ensure_default_roles(organization)


class SubscriptionViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Subscription.objects.all()
    serializer_class = SubscriptionSerializer
    # A plan only changes through billing; members could otherwise give
    # themselves Premium.
    permission_classes = [SuperuserWritesOnly]


class SubscriptionPlanViewSet(viewsets.ModelViewSet):
    queryset = SubscriptionPlan.objects.all()
    serializer_class = SubscriptionPlanSerializer

    def get_permissions(self):
        if self.action in ["list", "retrieve"]:
            return [permissions.AllowAny()]
        return [permissions.IsAuthenticated()]

    # Usually only superadmins should manage plans, but any user can view them
    def get_permissions(self):
        if self.action in ["create", "update", "partial_update", "destroy"]:
            return [IsAdminUser()]
        return super().get_permissions()


class OrganizationAccountDetailsViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = OrganizationAccountDetails.objects.all()
    serializer_class = OrganizationAccountDetailsSerializer
    permission_classes = [permissions.IsAuthenticated, HasModulePermission]
    required_module = "settings"


class UserViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = User.objects.all()
    serializer_class = UserSerializer
    permission_classes = [permissions.IsAuthenticated, HasModulePermission]
    required_module = "team"
    pagination_class = StandardResultsSetPagination

    def create(self, request, *args, **kwargs):
        email = request.data.get("email")
        role_id_or_name = request.data.get("role")

        org = request.user.organization
        if not org:
            return Response(
                {"error": "Active organization required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        role = None
        if role_id_or_name:
            if str(role_id_or_name).isdigit():
                role = Role.objects.filter(id=role_id_or_name, organization=org).first()
            else:
                role = Role.objects.filter(
                    name=role_id_or_name, organization=org
                ).first()

            if not role:
                return Response(
                    {"error": "Invalid role specified."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        user = User.objects.filter(email=email).first()

        with transaction.atomic():
            if not user:
                data_copy = request.data.copy()
                data_copy.pop("role", None)
                serializer = self.get_serializer(data=data_copy)
                serializer.is_valid(raise_exception=True)
                user = serializer.save()

                # The new member chooses their own password from the invite
                # email (issue 87). An admin may still set one directly.
                password = request.data.get("password")
                if password:
                    from .serializers import password_rule

                    password_rule(password)
                    user.set_password(password)
                else:
                    user.set_unusable_password()
                user.save()
                invite_new_user = not password
            else:
                invite_new_user = False

            if org not in user.organizations.all():
                user.organizations.add(org)

            if not user.organization:
                user.organization = org
                user.save()

            if role:
                OrganizationMembership.objects.update_or_create(
                    user=user,
                    organization=org,
                    defaults={"role": role, "is_active": True},
                )

        invite_sent = None
        if invite_new_user:
            from .utils import send_invite_email

            invite_sent = bool(send_invite_email(user, org, request.user))
        data = dict(self.get_serializer(user).data)
        data["invite_sent"] = invite_sent
        return Response(data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop("partial", False)
        instance = self.get_object()

        # Check if email is changing and prevent duplicates manually to avoid crashing on existing logic if we want to
        data_copy = request.data.copy()
        data_copy.pop("role", None)
        serializer = self.get_serializer(instance, data=data_copy, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)

        role_id_or_name = request.data.get("role")
        if role_id_or_name:
            org = request.user.organization
            role = None
            if str(role_id_or_name).isdigit():
                role = Role.objects.filter(id=role_id_or_name, organization=org).first()
            else:
                role = Role.objects.filter(
                    name=role_id_or_name, organization=org
                ).first()

            if role:
                OrganizationMembership.objects.update_or_create(
                    user=instance, organization=org, defaults={"role": role}
                )

        if getattr(instance, "_prefetched_objects_cache", None):
            instance._prefetched_objects_cache = {}

        return Response(serializer.data)

    @action(
        detail=True, methods=["post"], permission_classes=[permissions.IsAuthenticated]
    )
    def admin_change_password(self, request, pk=None):
        user_to_modify = self.get_object()
        if request.user.role != "admin":
            return Response(
                {"error": "Only organization admins can change passwords."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if request.user == user_to_modify:
            return Response(
                {"error": "Use your profile to change your own password."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = AdminChangePasswordSerializer(data=request.data)
        if serializer.is_valid():
            user_to_modify.set_password(serializer.validated_data["new_password"])
            user_to_modify.save()
            return Response({"message": "User password updated successfully."})
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    @action(
        detail=True, methods=["post"], permission_classes=[permissions.IsAuthenticated]
    )
    def admin_trigger_reset(self, request, pk=None):
        user_to_modify = self.get_object()
        if request.user.role != "admin":
            return Response(
                {"error": "Only organization admins can trigger reset."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not user_to_modify.has_usable_password():
            # Never set a password: send the invite again instead.
            from .utils import send_invite_email

            send_invite_email(user_to_modify, request.user.organization, request.user)
            return Response({"message": "Invite sent again."})
        send_password_reset_email(user_to_modify)
        return Response({"message": "Password reset email sent to user."})

    @action(
        detail=True, methods=["post"], permission_classes=[permissions.IsAuthenticated]
    )
    def deactivate(self, request, pk=None):
        user_to_modify = self.get_object()
        if request.user.role != "admin":
            return Response(
                {"error": "Only organization admins can deactivate users."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if request.user == user_to_modify:
            return Response(
                {"error": "You cannot deactivate or activate yourself."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user_to_modify.is_active = not user_to_modify.is_active
        user_to_modify.save()
        status_text = "activated" if user_to_modify.is_active else "deactivated"
        return Response(
            {
                "message": f"User {status_text} safely.",
                "is_active": user_to_modify.is_active,
            }
        )

    def destroy(self, request, *args, **kwargs):
        user_to_modify = self.get_object()
        if request.user == user_to_modify:
            return Response(
                {
                    "error": "You cannot delete yourself from the team dashboard. Use your profile settings."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)


class ClientViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Client.objects.all()
    serializer_class = ClientSerializer
    permission_classes = [permissions.IsAuthenticated, HasModulePermission]
    required_module = "clients"

    @action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        """A client's bookings, invoices and what they owe (issue 45).

        Money only for people who may see it (same rule as the dashboard):
        Operations staff get the bookings without amounts."""
        from decimal import Decimal

        from inventory.models import Booking
        from payment.models import Invoice

        from .permissions import user_can

        client = self.get_object()
        sees_money = user_can(request.user, "reports")
        bookings = Booking.objects.filter(client=client).order_by("-pickup_date")[:50]
        data = {
            "sees_money": sees_money,
            "bookings": [
                {
                    "booking_id": b.booking_id,
                    "title": b.booking_title,
                    "status": b.status,
                    "pickup_date": b.pickup_date,
                    "return_date": b.return_date,
                    **({"total": str(b.total_amount)} if sees_money else {}),
                }
                for b in bookings
            ],
        }
        if sees_money and user_can(request.user, "invoices"):
            invoices = (
                Invoice.objects.filter(client=client)
                .exclude(status="cancelled")
                .order_by("-issue_date", "-pk")
            )
            owed = Decimal("0")
            rows = []
            for inv in invoices[:200]:
                balance = max(Decimal("0"), inv.total_amount - inv.amount_paid)
                if inv.status != "draft":
                    owed += balance
                if len(rows) < 50:
                    rows.append(
                        {
                            "invoice_id": inv.pk,
                            "invoice_number": inv.invoice_number,
                            "status": inv.status,
                            "issue_date": inv.issue_date,
                            "due_date": inv.due_date,
                            "total": str(inv.total_amount),
                            "paid": str(inv.amount_paid),
                            "balance": str(balance),
                        }
                    )
            data["invoices"] = rows
            data["owed"] = str(owed)
            data["currency_symbol"] = getattr(
                getattr(client.organization, "currency", None), "symbol", ""
            )
        return Response(data)

    def destroy(self, request, *args, **kwargs):
        from inventory.delete_rules import client_delete_problem

        problem = client_delete_problem(self.get_object())
        if problem:
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        return super().destroy(request, *args, **kwargs)

    filter_backends = [django_filters.DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["status"]
    search_fields = ["first_name", "last_name", "email", "phone_number", "company_name"]

    def get_queryset(self):
        return (
            super()
            .get_queryset()
            .exclude(
                Q(email__iexact="sunnexajayi@gmail.com")
                | Q(contact_email__iexact="sunnexajayi@gmail.com")
            )
            .annotate(
                bookings_count=Count("bookings", distinct=True),
                standalone_invoices_count=Count(
                    "invoices", filter=Q(invoices__booking__isnull=True), distinct=True
                ),
                # Every live invoice, from a booking or on its own (issue 32).
                invoices_count=Count(
                    "invoices",
                    filter=~Q(invoices__status="cancelled"),
                    distinct=True,
                ),
            )
        )

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user, "updated_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


def _vendor_payments(vendor, params):
    """Money paid to a vendor: company-paid costs (in full, or the part paid
    now) on the expense's date, and pay backs (part payments included) on
    their own date. ?start=&end= (YYYY-MM-DD) narrow it."""
    from datetime import date as date_cls
    from decimal import Decimal

    from events.models import ExpenseLineItem
    from payables.models import Creditor, RepaymentAllocation
    from payment.models import GeneralExpense

    def parse(v):
        try:
            return date_cls.fromisoformat(v) if v else None
        except ValueError:
            return None

    start, end = parse(params.get("start")), parse(params.get("end"))
    rows = []
    for model, kind in ((ExpenseLineItem, "project"), (GeneralExpense, "general")):
        qs = model.objects.filter(vendor=vendor, funding_source="company").exclude(
            claim_status="rejected"
        )
        if kind == "project":
            qs = qs.select_related("event")
        for e in qs:
            amount = Decimal(e.paid_now if e.is_part_paid else e.amount or 0)
            if amount <= 0:
                continue
            event = getattr(e, "event", None) if kind == "project" else None
            rows.append(
                {
                    "date": e.date or e.created_at.date(),
                    "amount": str(amount),
                    "what": e.name,
                    "project": event.name if event else None,
                    "event_id": event.pk if event else None,
                    "type": "part_paid" if e.is_part_paid else "paid",
                }
            )
    creditors = Creditor.objects.filter(vendor=vendor)
    for a in RepaymentAllocation.objects.filter(
        repayment__creditor__in=creditors
    ).select_related("repayment", "event_expense__event", "general_expense"):
        exp = a.event_expense or a.general_expense
        event = a.event_expense.event if a.event_expense_id else None
        rows.append(
            {
                "date": a.repayment.date,
                "amount": str(a.amount),
                "what": exp.name if exp else "Pay back",
                "project": event.name if event else None,
                "event_id": event.pk if event else None,
                "type": "pay_back",
            }
        )
    rows = [
        r
        for r in rows
        if (not start or r["date"] >= start) and (not end or r["date"] <= end)
    ]
    rows.sort(key=lambda r: r["date"], reverse=True)
    return rows


class VendorViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Vendor.objects.all()
    serializer_class = VendorSerializer
    permission_classes = [permissions.IsAuthenticated, HasModulePermission]
    required_module = "vendors"
    filter_backends = [django_filters.DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["status"]
    search_fields = ["business_name", "contact_name", "contact_email", "service"]

    @action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        """A vendor's jobs, what you've spent with them and what you still
        owe on their costs (issue 51). Amounts only for people who may see
        money."""
        from decimal import Decimal

        from events.models import ExpenseLineItem
        from payables import services as payables
        from payment.models import GeneralExpense

        from .permissions import user_can

        vendor = self.get_object()
        org = vendor.organization
        sees_money = user_can(request.user, "reports")
        jobs = []
        spent = Decimal("0")
        for e in (
            ExpenseLineItem.objects.filter(vendor=vendor)
            .exclude(claim_status="rejected")
            .select_related("event")
            .order_by("-date", "-created_at")
        ):
            if (e.amount or 0) > 0:
                spent += e.amount
            jobs.append(
                {
                    "kind": "project",
                    "id": e.pk,
                    "event_id": e.event_id,
                    "title": e.event.name if e.event_id else e.name,
                    "name": e.name,
                    "date": e.date or (e.event.start_date if e.event_id else None),
                    **({"amount": str(e.amount)} if sees_money else {}),
                }
            )
        for g in (
            GeneralExpense.objects.filter(vendor=vendor)
            .exclude(claim_status="rejected")
            .order_by("-date")
        ):
            spent += g.amount or 0
            jobs.append(
                {
                    "kind": "general",
                    "id": g.pk,
                    "title": g.name,
                    "name": g.name,
                    "date": g.date,
                    **({"amount": str(g.amount)} if sees_money else {}),
                }
            )
        jobs.sort(key=lambda j: str(j["date"] or ""), reverse=True)
        data = {
            "sees_money": sees_money,
            "jobs": jobs[:100],
            "job_count": len({j.get("event_id") or f"g{j['id']}" for j in jobs}),
        }
        if sees_money and org is not None:
            owed = sum(
                (
                    i["outstanding"]
                    for i in payables.debts(org)
                    if getattr(i["expense"], "vendor_id", None) == vendor.pk
                ),
                Decimal("0"),
            )
            payments = _vendor_payments(vendor, request.query_params)
            data["spent"] = str(spent)
            data["owed"] = str(owed)
            # Fix list 2: every payment made to them, with "Paid so far".
            data["payments"] = payments
            data["paid"] = str(
                sum((Decimal(p["amount"]) for p in payments), Decimal("0"))
            )
            data["currency_symbol"] = getattr(
                getattr(org, "currency", None), "symbol", ""
            )
        return Response(data)

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user, "updated_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


class BankAccountViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = BankAccount.objects.all()
    serializer_class = BankAccountSerializer
    # Invoices pick a bank account, so members read them; Settings edits.
    permission_classes = [permissions.IsAuthenticated, ReadForMembersWritesNeedModule]
    required_module = "settings"

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user, "updated_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


class SuperAdminStatsAPIView(APIView):
    permission_classes = [IsAdminUser]

    def get(self, request):
        total_orgs = Organization.objects.count()
        total_users = User.objects.count()

        from payment.models import Payment

        # Transactions logic
        total_transactions = Payment.objects.filter(status="completed").count()

        transaction_volume_qs = (
            Payment.objects.filter(status="completed")
            .values("organization__currency__symbol")
            .annotate(total=Sum("amount"))
        )

        transaction_volumes_dict = {}
        for v in transaction_volume_qs:
            sym = v["organization__currency__symbol"] or "$"
            transaction_volumes_dict[sym] = transaction_volumes_dict.get(
                sym, 0.0
            ) + float(v["total"] or 0)

        transaction_volumes = [
            {"symbol": sym, "total": total}
            for sym, total in transaction_volumes_dict.items()
        ]

        if not transaction_volumes:
            transaction_volumes = [{"symbol": "$", "total": 0}]

        # Total Platform Revenue grouped by Currency
        booking_revenue_qs = Booking.objects.values(
            "organization__currency__symbol"
        ).annotate(total=Sum("amount_paid"))

        invoice_revenue_qs = (
            Invoice.objects.filter(status="paid", booking__isnull=True)
            .values("organization__currency__symbol")
            .annotate(total=Sum("total_amount"))
        )

        revenue_dict = {}
        for b in booking_revenue_qs:
            sym = b["organization__currency__symbol"] or "$"
            revenue_dict[sym] = revenue_dict.get(sym, 0.0) + float(b["total"] or 0)

        for i in invoice_revenue_qs:
            sym = i["organization__currency__symbol"] or "$"
            revenue_dict[sym] = revenue_dict.get(sym, 0.0) + float(i["total"] or 0)

        platform_revenue = [
            {"symbol": sym, "total": total} for sym, total in revenue_dict.items()
        ]

        if not platform_revenue:
            platform_revenue = [{"symbol": "$", "total": 0}]

        # Global booking volume
        active_bookings = Booking.objects.exclude(
            status__in=["returned", "returned_incomplete", "cancelled"]
        ).count()

        # Chart Data (Last 6 Months)
        today = timezone.now()
        start_of_month = today.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        from dateutil.relativedelta import relativedelta

        chart_data = []
        for i in range(5, -1, -1):
            start = start_of_month - relativedelta(months=i)
            end = start + relativedelta(months=1)
            bookings_qs = Booking.objects.filter(
                created_at__gte=start, created_at__lt=end
            )
            b_count = bookings_qs.count()
            p_agg = bookings_qs.aggregate(total_rev=Sum("amount_paid"))

            inv_agg = Invoice.objects.filter(
                created_at__gte=start,
                created_at__lt=end,
                status="paid",
                booking__isnull=True,
            ).aggregate(total_rev=Sum("total_amount"))

            total_rev = float(p_agg["total_rev"] or 0) + float(
                inv_agg["total_rev"] or 0
            )

            chart_data.append(
                {
                    "name": start.strftime("%b"),
                    "revenue": total_rev,
                    "bookings": b_count,
                }
            )

        # Recent Activity (Global)
        recent_activity = []
        recent_bookings = Booking.objects.select_related("organization").order_by(
            "-updated_at"
        )[:5]
        for b in recent_bookings:
            recent_activity.append(
                {
                    "title": f"[{b.organization.name}] Booking #{b.booking_id} {b.get_status_display()}",
                    # In that workspace's time zone, not the server's (UTC).
                    "time": b.updated_at.astimezone(b.organization.tzinfo).strftime(
                        "%I:%M %p"
                    ),
                    "type": "booking",
                }
            )

        top_orgs_qs = Organization.objects.annotate(
            total_bookings=Count("bookings", distinct=True),
            revenue=Sum("bookings__amount_paid"),
        ).order_by("-total_bookings")[:10]

        orgs_overview = []
        for org in top_orgs_qs:
            orgs_overview.append(
                {
                    "id": org.id,
                    "name": org.name,
                    "total_bookings": org.total_bookings,
                    "revenue": float(org.revenue or 0),
                    "currency_symbol": org.currency.symbol if org.currency else "$",
                }
            )

        return Response(
            {
                "total_organizations": total_orgs,
                "total_users": total_users,
                "total_transactions": total_transactions,
                "transaction_volumes": transaction_volumes,
                "platform_revenue": platform_revenue,
                "active_bookings": active_bookings,
                "chart_data": chart_data,
                "recent_activity": recent_activity,
                "organizations_overview": orgs_overview,
            }
        )


class SuperAdminOrganizationViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAdminUser]
    queryset = Organization.objects.all()
    serializer_class = OrganizationSerializer
    filter_backends = [
        django_filters.DjangoFilterBackend,
        filters.SearchFilter,
        filters.OrderingFilter,
    ]
    filterset_fields = ["is_active"]
    search_fields = ["name"]
    ordering_fields = ["created_at", "name"]
    ordering = ["-created_at"]

    def get_queryset(self):
        from django.db import models
        from django.db.models import Sum, Q, Count, Value, Subquery, OuterRef
        from django.db.models.functions import Coalesce
        from payment.models import Invoice
        from events.models import ExpenseLineItem

        # Exclude deleted organizations by default unless specifically requested
        qs = super().get_queryset()
        if self.request.query_params.get("include_deleted") != "true":
            qs = qs.filter(is_deleted=False)

        revenue_subquery = (
            Invoice.objects.filter(organization=OuterRef("pk"))
            .values("organization")
            .annotate(total=Sum("total_amount"))
            .values("total")
        )

        expenses_subquery = (
            ExpenseLineItem.objects.filter(organization=OuterRef("pk"))
            .exclude(claim_status="rejected")
            .values("organization")
            .annotate(total=Sum("amount"))
            .values("total")
        )

        qs = qs.annotate(
            total_bookings=Count("bookings", distinct=True),
            total_invoices=Count("invoices", distinct=True),
            revenue=Coalesce(
                Subquery(revenue_subquery), Value(0), output_field=models.DecimalField()
            ),
            expenses=Coalesce(
                Subquery(expenses_subquery),
                Value(0),
                output_field=models.DecimalField(),
            ),
        )
        return qs

    @action(detail=True, methods=["post"])
    def set_plan(self, request, pk=None):
        """POST {plan, until?}: put a business on a plan by hand (a deal, a
        trial, a refund), without a payment. `until` (YYYY-MM-DD) is when
        it ends; a free plan never ends."""
        from datetime import date, datetime, time

        from .models import Subscription, SubscriptionPlan

        org = self.get_object()
        plan = SubscriptionPlan.objects.filter(
            name__iexact=(request.data.get("plan") or "").strip()
        ).first()
        if plan is None:
            return Response({"error": "Choose a plan."}, status=400)
        until = None
        if request.data.get("until") and not plan.is_free:
            try:
                day = date.fromisoformat(request.data["until"])
            except ValueError:
                return Response({"error": "The end date isn't valid."}, status=400)
            if day < timezone.localdate():
                return Response({"error": "The end date is in the past."}, status=400)
            until = datetime.combine(day, time(23, 59), tzinfo=org.tzinfo)
        sub, _ = Subscription.objects.get_or_create(
            organization=org, defaults={"plan_name": plan.name}
        )
        sub.plan_name = plan.name
        sub.status = "active"
        sub.max_invoices_per_month = plan.max_invoices_per_month
        sub.current_period_end = until
        sub.updated_by = request.user
        sub.save()
        org.subscription_plan = plan.name
        org.save(update_fields=["subscription_plan"])
        org = self.get_queryset().get(pk=org.pk)
        return Response(self.get_serializer(org).data)

    def perform_destroy(self, instance):
        timestamp = timezone.now().strftime("%Y%m%d%H%M%S")
        instance.is_deleted = True
        instance.is_active = False
        instance.deleted_at = timezone.now()
        instance.name = f"{instance.name}_deleted_{timestamp}"
        instance.save()

        # Soft delete users associated with the organization and free up their emails
        for user in instance.users.all():
            user.is_deleted = True
            user.is_active = False
            user.deleted_at = timezone.now()
            user.email = f"deleted_{timestamp}_{user.email}"
            user.save()


class SuperAdminUserViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAdminUser]
    queryset = User.objects.all()
    serializer_class = UserSerializer
    pagination_class = StandardResultsSetPagination
    filter_backends = [
        django_filters.DjangoFilterBackend,
        filters.SearchFilter,
        filters.OrderingFilter,
    ]
    filterset_fields = [
        "organization",
        "role",
        "is_active",
        "is_superuser",
        "email_verified",
    ]
    search_fields = ["username", "email", "first_name", "last_name"]
    ordering_fields = ["date_joined", "username", "first_name", "last_login"]
    ordering = ["-date_joined"]

    def get_queryset(self):
        """Also ?joined_after=&joined_before= (YYYY-MM-DD, both days
        included)."""
        from datetime import date, timedelta

        qs = super().get_queryset()
        p = self.request.query_params
        try:
            if p.get("joined_after"):
                qs = qs.filter(
                    date_joined__date__gte=date.fromisoformat(p["joined_after"])
                )
            if p.get("joined_before"):
                end = date.fromisoformat(p["joined_before"]) + timedelta(days=1)
                qs = qs.filter(date_joined__date__lt=end)
        except ValueError:
            pass
        return qs

    @action(detail=True, methods=["post"])
    def set_password(self, request, pk=None):
        user_to_modify = self.get_object()
        serializer = AdminChangePasswordSerializer(data=request.data)
        if serializer.is_valid():
            user_to_modify.set_password(serializer.validated_data["new_password"])
            user_to_modify.save()
            return Response(
                {"message": "User password updated successfully by Superadmin."}
            )
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        user_to_modify = self.get_object()
        if request.user == user_to_modify:
            return Response(
                {"error": "You cannot deactivate or activate yourself."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        user_to_modify.is_active = not user_to_modify.is_active
        user_to_modify.save()
        status_text = "activated" if user_to_modify.is_active else "deactivated"
        return Response(
            {
                "message": f"User {status_text} safely by Superadmin.",
                "is_active": user_to_modify.is_active,
            }
        )

    def destroy(self, request, *args, **kwargs):
        user_to_modify = self.get_object()
        if request.user == user_to_modify:
            return Response(
                {"error": "As a Superadmin, you cannot delete your own account here."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)


class CurrencyViewSet(viewsets.ModelViewSet):
    queryset = Currency.objects.all()
    serializer_class = CurrencySerializer
    filter_backends = [django_filters.DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["status"]
    search_fields = ["name", "code"]

    def get_permissions(self):
        if self.action in ["list", "retrieve"]:
            return []
        return [IsAdminUser()]

    def get_queryset(self):
        qs = super().get_queryset()
        if self.action == "list" and self.request.query_params.get("all") != "true":
            qs = qs.filter(status="active")
        return qs


from .models import Role, OrganizationMembership
from .serializers import RoleSerializer, OrganizationMembershipSerializer


class RoleViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Role.objects.all()
    serializer_class = RoleSerializer
    # Otherwise staff could give their own role every permission.
    permission_classes = [permissions.IsAuthenticated, HasModulePermission]
    required_module = "team"

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)


class OrganizationMembershipViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = OrganizationMembership.objects.all()
    serializer_class = OrganizationMembershipSerializer
    permission_classes = [permissions.IsAuthenticated, HasModulePermission]
    required_module = "team"

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)


from django.http import HttpResponse
from .models import Waitlist
from .serializers import WaitlistSerializer
from .budget_export import (
    generate_budget_calculator_pdf,
    generate_budget_calculator_csv,
)


class WaitlistAPIView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        serializer = WaitlistSerializer(data=request.data)
        if serializer.is_valid():
            entry = serializer.save()
            return Response(
                {
                    "success": True,
                    "message": "Thank you! You have been successfully added.",
                    "data": WaitlistSerializer(entry).data,
                },
                status=status.HTTP_201_CREATED,
            )
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class BudgetCalculatorExportAPIView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        fmt = request.data.get("format", "pdf").lower()
        user_info = request.data.get("user_info")

        if user_info and isinstance(user_info, dict):
            email = user_info.get("email", "").strip()
            first_name = user_info.get("first_name", "").strip()
            last_name = user_info.get("last_name", "").strip()
            company = user_info.get("company", "").strip()
            if email and (first_name or last_name):
                waitlist_data = {
                    "first_name": first_name,
                    "last_name": last_name,
                    "company": company,
                    "email": email,
                    "referral_type": "event_budget",
                }
                w_serializer = WaitlistSerializer(data=waitlist_data)
                if w_serializer.is_valid():
                    w_serializer.save()

        if fmt in ["excel", "xlsx", "csv"]:
            csv_content = generate_budget_calculator_csv(request.data)
            response = HttpResponse(csv_content, content_type="text/csv; charset=utf-8")
            response["Content-Disposition"] = (
                'attachment; filename="event_budget_report.csv"'
            )
            return response
        else:
            pdf_content = generate_budget_calculator_pdf(request.data)
            response = HttpResponse(pdf_content, content_type="application/pdf")
            response["Content-Disposition"] = (
                'attachment; filename="event_budget_report.pdf"'
            )
            return response


class DeletionLogAPIView(APIView):
    """GET: the organization's deletion log, newest first (admins only)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from .models import DeletionLog

        user = request.user
        if not user.organization_id or user.role != "admin":
            return Response(
                {"error": "Only organization admins can see the deletion log."},
                status=403,
            )
        qs = DeletionLog.objects.filter(
            organization_id=user.organization_id
        ).select_related("deleted_by")
        kind = request.query_params.get("kind")
        if kind:
            qs = qs.filter(kind=kind)
        return Response(
            [
                {
                    "id": row.id,
                    "kind": row.kind,
                    "record_id": row.record_id,
                    "label": row.label,
                    "details": row.details,
                    "deleted_at": row.deleted_at,
                    "deleted_by": (
                        (
                            f"{row.deleted_by.first_name} {row.deleted_by.last_name}".strip()
                            or row.deleted_by.email
                        )
                        if row.deleted_by
                        else "System"
                    ),
                }
                for row in qs[:300]
            ]
        )


class AcceptInviteAPIView(APIView):
    """POST uid, token, new_password: a new team member sets their password
    from the invite link (issue 87)."""

    permission_classes = []
    authentication_classes = []
    throttle_classes = [PasswordThrottle]

    def post(self, request):
        from django.contrib.auth.tokens import default_token_generator
        from django.utils.encoding import force_str
        from django.utils.http import urlsafe_base64_decode

        from .serializers import AcceptInviteSerializer

        serializer = AcceptInviteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            user = User.objects.get(pk=force_str(urlsafe_base64_decode(data["uid"])))
        except (User.DoesNotExist, ValueError, TypeError, OverflowError):
            user = None
        if not user or not default_token_generator.check_token(user, data["token"]):
            return Response(
                {
                    "error": "This link has run out or was already used. Use "
                    "Forgot password on the sign-in page to get a new one."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        user.set_password(data["new_password"])
        # The invite email proves they own the address.
        user.email_verified = True
        user.save()
        return Response(
            {"message": "Password set. You can sign in now.", "email": user.email}
        )
