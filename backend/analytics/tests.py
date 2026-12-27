from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from events.models import Event
from payment.models import Invoice
from users.models import Organization


class DashboardMatchesAnalyticsTest(TestCase):
    """Tester issue 4: the Dashboard counted only invoices on a project, so
    it showed less revenue than Analytics for the same month."""

    def setUp(self):
        self.org = Organization.objects.create(name="Same Org", email="s@o.com")
        self.user = get_user_model().objects.create(
            username="owner",
            email="owner@example.com",
            organization=self.org,
            role="admin",
        )
        self.api = APIClient()
        self.api.force_authenticate(self.user)
        now = timezone.now()

        def invoice(total, status="issued"):
            return Invoice.objects.create(
                organization=self.org,
                total_amount=Decimal(total),
                subtotal=Decimal(total),
                status=status,
                issue_date=now,
            )

        on_project = invoice("65000")
        invoice("100000")  # standalone, not yet paid
        invoice("65000", status="partially_paid")
        invoice("999", status="draft")  # not billed: never counts
        event = Event.objects.create(organization=self.org, name="Job")
        event.invoices.add(on_project)

    def test_dashboard_revenue_equals_analytics(self):
        today = timezone.now().astimezone(self.org.tzinfo).date()
        first = today.replace(day=1).isoformat()
        dash = self.api.get(
            "/api/events/dashboard-stats/",
            {"period": "custom", "start_date": first, "end_date": today.isoformat()},
        )
        self.assertEqual(dash.status_code, 200, dash.data)
        revenue = sum(
            Decimal(str(c["total_revenue"])) for c in dash.data["currencies"].values()
        )
        self.assertEqual(revenue, Decimal("230000"))

        from analytics.views import Period, money_totals

        p = Period(date.fromisoformat(first), today, self.org.tzinfo)
        self.assertEqual(money_totals(self.org, p)["revenue"], revenue)
