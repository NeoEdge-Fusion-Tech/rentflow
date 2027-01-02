from .superadmin_analytics import SuperAdminAnalyticsAPIView
from django.urls import path, include
from .admins import SuperAdminAdminViewSet
from rest_framework.routers import DefaultRouter
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView
from .views import (
    AcceptInviteAPIView,
    DeletionLogAPIView,
    OrganizationViewSet,
    SubscriptionViewSet,
    SubscriptionPlanViewSet,
    OrganizationAccountDetailsViewSet,
    BankAccountViewSet,
    UserViewSet,
    ClientViewSet,
    VendorViewSet,
    SuperAdminStatsAPIView,
    RegisterAPIView,
    VerifyEmailAPIView,
    TriggerPasswordResetAPIView,
    SetNewPasswordAPIView,
    SuperAdminOrganizationViewSet,
    SuperAdminUserViewSet,
    MeAPIView,
    CurrencyViewSet,
    ResendVerificationEmailAPIView,
    ChangePasswordAPIView,
    FeedbackAPIView,
    SwitchOrganizationAPIView,
    RoleViewSet,
    OrganizationMembershipViewSet,
    GlobalConfigAPIView,
    WaitlistAPIView,
    BudgetCalculatorExportAPIView,
)

router = DefaultRouter()
router.register(r"currencies", CurrencyViewSet, basename="currency")
router.register(r"organizations", OrganizationViewSet, basename="organization")
router.register(r"subscriptions", SubscriptionViewSet, basename="subscription")
router.register(
    r"subscription-plans", SubscriptionPlanViewSet, basename="subscription-plan"
)
router.register(
    r"organization-account-details",
    OrganizationAccountDetailsViewSet,
    basename="organizationaccountdetails",
)
router.register(r"bank-accounts", BankAccountViewSet, basename="bankaccount")
router.register(r"team", UserViewSet, basename="team")
router.register(r"roles", RoleViewSet, basename="role")
router.register(
    r"organization-memberships",
    OrganizationMembershipViewSet,
    basename="organizationmembership",
)
router.register(r"clients", ClientViewSet, basename="client")
router.register(r"vendors", VendorViewSet, basename="vendor")
router.register(
    r"superadmin/organizations",
    SuperAdminOrganizationViewSet,
    basename="superadmin-organizations",
)
router.register(r"superadmin/users", SuperAdminUserViewSet, basename="superadmin-users")
router.register(
    r"superadmin/admins", SuperAdminAdminViewSet, basename="superadmin-admins"
)


class CustomTokenRefreshView(TokenRefreshView):
    serializer_class = __import__(
        "users.serializers"
    ).serializers.CustomTokenRefreshSerializer


class CustomTokenObtainPairView(TokenObtainPairView):
    serializer_class = __import__(
        "users.serializers"
    ).serializers.CustomTokenObtainPairSerializer


urlpatterns = [
    path("me/", MeAPIView.as_view(), name="user-me"),
    path("register/", RegisterAPIView.as_view(), name="register"),
    path("verify-email/", VerifyEmailAPIView.as_view(), name="verify-email"),
    path(
        "resend-verification-email/",
        ResendVerificationEmailAPIView.as_view(),
        name="resend-verification-email",
    ),
    path(
        "password-reset/trigger/",
        TriggerPasswordResetAPIView.as_view(),
        name="trigger-password-reset",
    ),
    path(
        "password-reset/set/",
        SetNewPasswordAPIView.as_view(),
        name="set-password-reset",
    ),
    path("change-password/", ChangePasswordAPIView.as_view(), name="change-password"),
    path(
        "switch-organization/",
        SwitchOrganizationAPIView.as_view(),
        name="switch-organization",
    ),
    path("token/", CustomTokenObtainPairView.as_view(), name="token_obtain_pair"),
    path("token/refresh/", CustomTokenRefreshView.as_view(), name="token_refresh"),
    path(
        "superadmin/stats/", SuperAdminStatsAPIView.as_view(), name="superadmin-stats"
    ),
    path(
        "superadmin/analytics/",
        SuperAdminAnalyticsAPIView.as_view(),
        name="superadmin-analytics",
    ),
    path("feedback/", FeedbackAPIView.as_view(), name="feedback"),
    path("waitlist/", WaitlistAPIView.as_view(), name="waitlist"),
    path(
        "budget-calculator/export/",
        BudgetCalculatorExportAPIView.as_view(),
        name="budget-calculator-export",
    ),
    path("global-config/", GlobalConfigAPIView.as_view(), name="global_config"),
    path("deletion-log/", DeletionLogAPIView.as_view(), name="deletion-log"),
    path("accept-invite/", AcceptInviteAPIView.as_view(), name="accept-invite"),
    path("", include(router.urls)),
]
