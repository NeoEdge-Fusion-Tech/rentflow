from django.urls import path

from . import views

urlpatterns = [
    path("creditors/", views.CreditorListView.as_view(), name="payables-creditors"),
    path(
        "creditors/choices/",
        views.CreditorChoicesView.as_view(),
        name="payables-creditor-choices",
    ),
    path(
        "creditors/<int:pk>/",
        views.CreditorDetailView.as_view(),
        name="payables-creditor",
    ),
    path("received/", views.MoneyReceivedListView.as_view(), name="payables-received"),
    path(
        "received/<int:pk>/",
        views.MoneyReceivedDetailView.as_view(),
        name="payables-received-detail",
    ),
    path("repayments/", views.RepaymentListView.as_view(), name="payables-repayments"),
    path(
        "repayments/preview/",
        views.RepaymentPreviewView.as_view(),
        name="payables-repayment-preview",
    ),
    path(
        "repayments/<int:pk>/",
        views.RepaymentDetailView.as_view(),
        name="payables-repayment",
    ),
    path("claims/", views.ClaimListView.as_view(), name="payables-claims"),
    path(
        "claims/<str:kind>/<int:pk>/<str:decision>/",
        views.ClaimReviewView.as_view(),
        name="payables-claim-review",
    ),
    path("me/", views.OwedToMeView.as_view(), name="payables-me"),
    path("summary/", views.SummaryView.as_view(), name="payables-summary"),
    path("members/", views.MemberListView.as_view(), name="payables-members"),
]
