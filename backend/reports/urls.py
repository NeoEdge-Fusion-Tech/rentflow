from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import AnnualReportCronView, AnnualReportViewSet, GenerateAnnualReportsView

router = DefaultRouter()
router.register(r"annual", AnnualReportViewSet, basename="annual-report")

urlpatterns = [
    path(
        "annual/generate/",
        GenerateAnnualReportsView.as_view(),
        name="annual-report-generate",
    ),
    path("cron/annual/", AnnualReportCronView.as_view(), name="annual-report-cron"),
    path("", include(router.urls)),
]
