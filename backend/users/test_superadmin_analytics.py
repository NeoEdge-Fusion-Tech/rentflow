from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from events.models import Event
from users.models import Client, Organization, Vendor

User = get_user_model()
URL = "/api/users/superadmin/analytics/"


class SuperAdminAnalyticsTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Org", email="o@example.com")
        self.root = User.objects.create(
            username="root", email="root@example.com", is_superuser=True, is_staff=True
        )
        self.admin = User.objects.create(
            username="boss",
            email="boss@example.com",
            organization=self.org,
            role="admin",
        )
        Client.objects.create(organization=self.org, first_name="A")
        old = Client.objects.create(organization=self.org, first_name="B")
        Client.objects.filter(pk=old.pk).update(
            created_at=timezone.now() - timedelta(days=100)
        )
        Vendor.objects.create(organization=self.org, business_name="V", service="Sound")
        Event.objects.create(organization=self.org, name="Wedding")

    def get(self, user, **params):
        api = APIClient()
        api.force_authenticate(user)
        return api.get(URL, params)

    def test_only_super_admins(self):
        self.assertEqual(self.get(self.admin).status_code, 403)

    def test_counts_total_and_in_range(self):
        res = self.get(self.root)
        self.assertEqual(res.status_code, 200, res.data)
        m = {x["key"]: x for x in res.data["metrics"]}
        self.assertEqual((m["clients"]["total"], m["clients"]["in_range"]), (2, 1))
        self.assertEqual(m["vendors"]["in_range"], 1)
        self.assertEqual(m["projects"]["in_range"], 1)
        self.assertEqual(m["users"]["total"], 1)  # super admins aren't counted
        self.assertEqual(res.data["range"]["granularity"], "day")
        self.assertEqual(len(res.data["series"]), 30)
        self.assertEqual(sum(p["clients"] for p in res.data["series"]), 1)
        self.assertEqual(res.data["top_organizations"][0]["projects"], 1)

    def test_custom_range_monthly(self):
        today = timezone.localdate()
        res = self.get(
            self.root,
            start=(today - timedelta(days=200)).isoformat(),
            end=today.isoformat(),
        )
        m = {x["key"]: x for x in res.data["metrics"]}
        self.assertEqual(m["clients"]["in_range"], 2)
        self.assertEqual(res.data["range"]["granularity"], "month")
        self.assertEqual(sum(p["clients"] for p in res.data["series"]), 2)

    def test_all_time(self):
        res = self.get(self.root, all="true")
        m = {x["key"]: x for x in res.data["metrics"]}
        self.assertEqual(res.data["range"]["start"], timezone.localdate().isoformat())
        self.assertEqual(m["projects"]["in_range"], 1)

    def test_one_organization(self):
        other = Organization.objects.create(name="Other", email="x@example.com")
        Client.objects.create(organization=other, first_name="Z")
        Event.objects.create(organization=other, name="Party")
        res = self.get(self.root, organization=self.org.pk)
        self.assertEqual(res.status_code, 200, res.data)
        m = {x["key"]: x for x in res.data["metrics"]}
        self.assertNotIn("organizations", m)
        self.assertEqual(m["clients"]["total"], 2)
        self.assertEqual(m["projects"]["total"], 1)
        self.assertEqual(m["users"]["total"], 1)
        self.assertEqual(res.data["top_organizations"], [])
        self.assertEqual(res.data["organization"]["name"], "Org")
        res = self.get(self.root, organization=self.org.pk, all="true")
        self.assertEqual(
            res.data["range"]["start"],
            timezone.localdate(self.org.created_at).isoformat(),
        )
        self.assertEqual(self.get(self.root, organization=99999).status_code, 404)

    def test_finance_and_payables(self):
        from payables.models import (
            Creditor,
            MoneyReceived,
            Repayment,
            RepaymentAllocation,
        )
        from payment.models import GeneralExpense

        today = timezone.localdate()
        GeneralExpense.objects.create(
            organization=self.org,
            expense_type="item",
            name="Fuel",
            amount=300,
            date=today,
        )
        GeneralExpense.objects.create(
            organization=self.org,
            expense_type="item",
            name="Rejected",
            amount=999,
            date=today,
            funding_source="paid_by_other",
            claim_status="rejected",
            creditor=Creditor.objects.create(
                organization=self.org, kind="other", name="Q"
            ),
        )
        lender = Creditor.objects.create(
            organization=self.org, kind="other", name="Uncle"
        )
        loan = MoneyReceived.objects.create(
            organization=self.org, creditor=lender, amount=1000, date=today
        )
        rep = Repayment.objects.create(
            organization=self.org, creditor=lender, amount=400, date=today
        )
        RepaymentAllocation.objects.create(
            repayment=rep, money_received=loan, amount=400
        )

        d = self.get(self.root, organization=self.org.pk).data

        def total(rows):
            return sum(r["total"] for r in rows)

        self.assertEqual(total(d["finance"]["expenses"]), 300)
        self.assertEqual(total(d["finance"]["net_cash"]), -300)
        p = d["payables"]
        self.assertEqual(total(p["outstanding"]), 600)
        self.assertEqual(total(p["money_received_owed"]), 600)
        self.assertEqual(total(p["repaid_in_range"]), 400)
        self.assertEqual(total(p["money_received_in_range"]), 1000)
        self.assertEqual(p["creditors_owed"], 1)
        # The platform view adds up every organization.
        self.assertEqual(
            total(self.get(self.root).data["payables"]["outstanding"]), 600
        )
