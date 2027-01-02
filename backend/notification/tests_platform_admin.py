from datetime import timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from notification.alerts import _people
from notification.models import Notification
from payment.models import Invoice
from users.models import Organization, User


class PlatformAdminBellTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Shop")
        self.owner = User.objects.create(
            username="o", email="o@shop.test", organization=self.org, role="admin"
        )
        # A platform admin who is also attached to the business.
        self.root = User.objects.create(
            username="r",
            email="r@neo.test",
            organization=self.org,
            role="admin",
            is_staff=True,
            is_superuser=True,
        )

    def test_business_alerts_skip_platform_admins(self):
        people = _people(self.org, "invoices")
        self.assertIn(self.owner, people)
        self.assertNotIn(self.root, people)

    def test_bell_hides_business_alerts_from_platform_admins(self):
        Invoice.objects.create(
            organization=self.org,
            invoice_number="INV-9",
            status="issued",
            total_amount=Decimal("100"),
            due_date=timezone.now() - timedelta(days=3),
        )
        Notification.objects.create(
            user=self.root, organization=self.org, title="INV-9 is overdue"
        )
        Notification.objects.create(user=self.root, title="Platform notice")
        api = APIClient()
        api.force_authenticate(self.root)
        data = api.get("/api/notification/notifications/").json()
        rows = data["results"] if isinstance(data, dict) else data
        self.assertEqual([n["title"] for n in rows], ["Platform notice"])
