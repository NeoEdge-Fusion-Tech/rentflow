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
