from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    PaymentViewSet,
    InvoiceViewSet,
    PublicInvoiceDetailAPIView,
    PublicInvoicePdfAPIView,
    PublicQuotationDetailAPIView,
    PublicQuotationPdfAPIView,
    QuotationViewSet,
    ReceiptViewSet,
    PaystackWebhookView,
    SubscriptionPaymentViewSet,
    SuperAdminRevenueAPIView,
    OrganizationSubscriptionAPIView,
    GeneralExpenseViewSet,
)

router = DefaultRouter()
router.register(r"payments", PaymentViewSet)
router.register(r"invoices", InvoiceViewSet)
router.register(r"quotations", QuotationViewSet)
router.register(r"receipts", ReceiptViewSet)
router.register(
    r"subscription-payments",
    SubscriptionPaymentViewSet,
    basename="subscription-payments",
)
router.register(r"general-expenses", GeneralExpenseViewSet, basename="general-expenses")
urlpatterns = [
    path("webhook/paystack/", PaystackWebhookView.as_view(), name="paystack-webhook"),
    path(
        "super-admin/revenue/",
        SuperAdminRevenueAPIView.as_view(),
        name="super-admin-revenue",
    ),
    path(
        "organization/subscription/",
        OrganizationSubscriptionAPIView.as_view(),
        name="organization-subscription",
    ),
    path(
        "public/invoices/<uuid:share_token>/",
        PublicInvoiceDetailAPIView.as_view(),
        name="public-invoice-detail",
    ),
    path(
        "public/invoices/<uuid:share_token>/pdf/",
        PublicInvoicePdfAPIView.as_view(),
        name="public-invoice-pdf",
    ),
    path(
        "public/quotations/<uuid:share_token>/",
        PublicQuotationDetailAPIView.as_view(),
        name="public-quotation-detail",
    ),
    path(
        "public/quotations/<uuid:share_token>/pdf/",
        PublicQuotationPdfAPIView.as_view(),
        name="public-quotation-pdf",
    ),
    path("", include(router.urls)),
]
