from unittest import mock

from rest_framework.test import APIClient
from django.test import TestCase

from .models import Organization, User


@mock.patch("users.utils.dispatch_email", return_value=True)
class AdminManagementTests(TestCase):
    def setUp(self):
        self.me = User.objects.create(
            username="me", email="me@neo.test", is_staff=True, is_superuser=True
        )
        self.api = APIClient()
        self.api.force_authenticate(self.me)
        self.url = "/api/users/superadmin/admins/"

    def test_invite_gives_a_link_and_lists_the_admin(self, send):
        res = self.api.post(
            f"{self.url}invite/",
            {"email": "New@Neo.test", "first_name": "Bola"},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertIn("/set-password?uid=", res.data["invite_link"])
        self.assertTrue(res.data["admin"]["invite_pending"])
        new = User.objects.get(email="new@neo.test")
        self.assertTrue(new.is_superuser and new.is_staff)
        self.assertIsNone(new.organization_id)
        send.assert_called_once()
        emails = [a["email"] for a in self.api.get(self.url).data]
        self.assertEqual(sorted(emails), ["me@neo.test", "new@neo.test"])

        # Pending, so a new link can be sent.
        res = self.api.post(f"{self.url}{new.pk}/resend/")
        self.assertEqual(res.status_code, 200)

    def test_business_email_and_duplicates_are_refused(self, _):
        org = Organization.objects.create(name="Shop")
        User.objects.create(username="o", email="owner@shop.test", organization=org)
        res = self.api.post(
            f"{self.url}invite/",
            {"email": "owner@shop.test", "first_name": "O"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        res = self.api.post(
            f"{self.url}invite/", {"email": "me@neo.test", "first_name": "Me"}
        )
        self.assertEqual(res.status_code, 400)

    def test_cant_remove_yourself_or_the_last_admin(self, _):
        self.assertEqual(
            self.api.post(f"{self.url}{self.me.pk}/remove/").status_code, 400
        )
        other = User.objects.create(
            username="o", email="o@neo.test", is_staff=True, is_superuser=True
        )
        res = self.api.post(f"{self.url}{other.pk}/pause/")
        self.assertFalse(res.data["is_active"])
        # Now the only active admin is me; a paused one can still be removed.
        self.assertEqual(
            self.api.post(f"{self.url}{other.pk}/remove/").status_code, 204
        )
        other.refresh_from_db()
        self.assertFalse(other.is_superuser)

    def test_tenant_users_cant_use_it(self, _):
        org = Organization.objects.create(name="Shop")
        owner = User.objects.create(
            username="o", email="o@shop.test", organization=org, role="admin"
        )
        api = APIClient()
        api.force_authenticate(owner)
        self.assertEqual(api.get(self.url).status_code, 403)


class CustomerFilterTests(TestCase):
    def test_filters_by_join_date_role_and_status(self):
        from datetime import datetime, timezone as tz

        org = Organization.objects.create(name="Shop")
        old = User.objects.create(
            username="a", email="a@s.test", organization=org, role="admin"
        )
        User.objects.filter(pk=old.pk).update(
            date_joined=datetime(2026, 1, 5, 12, tzinfo=tz.utc)
        )
        User.objects.create(
            username="b",
            email="b@s.test",
            organization=org,
            role="staff",
            is_active=False,
        )
        root = User.objects.create(
            username="r", email="r@n.test", is_staff=True, is_superuser=True
        )
        api = APIClient()
        api.force_authenticate(root)
        url = "/api/users/superadmin/users/"

        def emails(**q):
            data = api.get(url, {"is_superuser": False, **q}).json()
            return [u["email"] for u in data["results"]]

        self.assertEqual(emails(), ["b@s.test", "a@s.test"])  # newest first
        self.assertEqual(emails(joined_before="2026-01-05"), ["a@s.test"])
        self.assertEqual(emails(joined_after="2026-02-01"), ["b@s.test"])
        self.assertEqual(emails(role="admin"), ["a@s.test"])
        self.assertEqual(emails(is_active=False), ["b@s.test"])
        self.assertEqual(emails(ordering="date_joined"), ["a@s.test", "b@s.test"])


class SetPlanTests(TestCase):
    def test_admin_puts_a_business_on_a_plan(self):
        from users.models import SubscriptionPlan

        SubscriptionPlan.objects.create(name="Pro", price=10, max_invoices_per_month=-1)
        org = Organization.objects.create(name="Shop")
        root = User.objects.create(
            username="r", email="r@n.test", is_staff=True, is_superuser=True
        )
        api = APIClient()
        api.force_authenticate(root)
        url = f"/api/users/superadmin/organizations/{org.pk}/set_plan/"
        res = api.post(url, {"plan": "pro", "until": "2099-01-31"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["subscription"]["plan_name"], "Pro")
        org.refresh_from_db()
        self.assertEqual(org.subscription.max_invoices_per_month, -1)
        self.assertEqual(org.subscription.current_period_end.year, 2099)
        self.assertEqual(api.post(url, {"plan": "Nope"}).status_code, 400)
        self.assertEqual(
            api.post(url, {"plan": "Pro", "until": "2000-01-01"}).status_code, 400
        )
