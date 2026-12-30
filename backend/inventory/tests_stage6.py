"""Stage 6 of the 30 Dec 2026 plan: daily work.

Issues 38 (picked up only by checking out), 39 (quantity never below what's
out), 40 (maintenance counts as needing repair), 83 (lost at check-in),
55/77 (late returns), 84 (delivery needs an address), the validator name
search, 46 (duplicate clients), 72 (restore invoices), 63 (deletion log),
87/89/90 (invites, reset link, password rule).
"""

from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.core import mail  # noqa: F401  (EmailService is mocked below)
from django.utils import timezone
from rest_framework.test import APIClient

from inventory.models import Booking, ProductUnit
from inventory.tests import KitTestCase
from payment.models import Invoice
from users.models import Client, DeletionLog, User


class DailyWorkTests(KitTestCase):
    def return_bulk(self, serial, **qty):
        return self.scan(serial_number=serial, action="return", **qty)

    def test_lost_single_item_leaves_stock_and_is_noted(self):
        self.product.replacement_price = Decimal("50000")
        self.product.save()
        unit = self.make_unit("CAM-1")
        bu = self.book(unit)
        self.assertTrue(
            self.scan(serial_number="CAM-1", action="pickup").json()["success"]
        )
        res = self.scan(
            serial_number="CAM-1",
            action="return",
            condition="lost",
            condition_submitted=True,
        ).json()
        self.assertTrue(res["success"], res)
        unit.refresh_from_db()
        bu.refresh_from_db()
        self.assertEqual(unit.status, "lost")
        self.assertEqual(unit.quantity_good, 0)
        self.assertEqual(unit.quantity_available, 0)
        self.assertEqual(bu.quantity_lost, 1)
        booking = bu.booking_item.booking
        booking.refresh_from_db()
        self.assertEqual(booking.status, "returned_incomplete")
        self.assertIn("Lost at check-in", booking.comments)
        self.assertIn("50,000.00", booking.comments)

    def test_lost_bulk_pieces_reduce_the_quantity(self):
        unit = self.make_unit("CHAIR", unit_type="bulk", quantity=10)
        bu = self.book(unit, quantity=4)
        self.scan(serial_number="CHAIR", action="pickup", quantity=4)
        res = self.return_bulk("CHAIR", qty_good=3, qty_damaged=0, qty_lost=1).json()
        self.assertTrue(res["success"], res)
        unit.refresh_from_db()
        bu.refresh_from_db()
        self.assertEqual(unit.quantity, 9)
        self.assertEqual(bu.quantity_lost, 1)
        self.assertEqual(bu.status, "returned")
        self.assertEqual(bu.booking_item.booking.status, "returned_incomplete")

    def test_maintenance_unit_is_not_good_or_rented(self):
        unit = self.make_unit("PRJ-1")
        unit.status = "maintenance"
        unit.sync_quantities()
        self.assertEqual(
            (unit.quantity_good, unit.quantity_rented, unit.quantity_damaged),
            (0, 0, 1),
        )

    def test_quantity_cannot_drop_below_what_is_out(self):
        unit = self.make_unit("TABLE", unit_type="bulk", quantity=10)
        self.book(unit, quantity=6)
        self.scan(serial_number="TABLE", action="pickup", quantity=6)
        res = self.api.patch(
            f"/api/inventory/products/{self.product.pk}/",
            {
                "units": [
                    {
                        "product_unit_id": unit.product_unit_id,
                        "serial_number": "TABLE",
                        "unit_type": "bulk",
                        "quantity": 4,
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400, res.data)
        self.assertIn("out with clients", str(res.data))

    def test_picked_up_needs_a_check_out(self):
        unit = self.make_unit("SPK-1")
        bu = self.book(unit)
        booking = bu.booking_item.booking
        res = self.api.patch(
            f"/api/inventory/bookings/{booking.pk}/",
            {"status": "picked_up"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("Check the items out", str(res.data))

    def test_overdue_bookings_show_days_late(self):
        unit = self.make_unit("LGT-1")
        bu = self.book(unit)
        self.scan(serial_number="LGT-1", action="pickup")
        booking = bu.booking_item.booking
        Booking.objects.filter(pk=booking.pk).update(
            return_date=timezone.now() - timedelta(days=2, hours=3)
        )
        rows = self.api.get("/api/inventory/bookings/?overdue=true").json()
        rows = rows.get("results", rows) if isinstance(rows, dict) else rows
        self.assertEqual([r["booking_id"] for r in rows], [booking.pk])
        self.assertEqual(rows[0]["days_late"], 3)

    def test_delivery_needs_an_address(self):
        res = self.api.post(
            "/api/inventory/bookings/",
            {
                "client": self.customer.pk,
                "booking_title": "Wedding",
                "delivery_mode": "delivery",
                "pickup_date": (timezone.now() + timedelta(days=3)).isoformat(),
                "return_date": (timezone.now() + timedelta(days=4)).isoformat(),
                "items": [{"product": self.product.pk, "quantity_booked": 1}],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("delivery address", str(res.data))

    def test_validator_finds_items_by_name(self):
        unit = self.make_unit("", unit_type="bulk", quantity=20)
        unit.name = "Gold chiavari chairs"
        unit.save()
        self.book(unit, quantity=5)
        res = self.api.get("/api/inventory/validation/lookup/?code=chiavari").json()
        self.assertEqual(len(res["choices"]), 1, res)
        self.assertEqual(res["choices"][0]["to_check_out"], 5)

    def test_duplicate_client_is_flagged(self):
        Client.objects.create(
            organization=self.org, first_name="Ada", phone_number="08012345678"
        )
        res = self.api.post(
            "/api/users/clients/",
            {
                "first_name": "Ada",
                "last_name": "B",
                "phone_number": "+234 801 234 5678",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("duplicate", res.data)
        bad = self.api.post(
            "/api/users/clients/",
            {"first_name": "Bo", "phone_number": "12ab"},
            format="json",
        )
        self.assertIn("phone_number", bad.data)

    def test_trashed_invoice_can_be_restored(self):
        inv = Invoice.objects.create(
            organization=self.org, client=self.customer, status="cancelled"
        )
        res = self.api.post(f"/api/payment/invoices/{inv.pk}/restore/")
        self.assertEqual(res.status_code, 200, res.data)
        inv.refresh_from_db()
        self.assertEqual(inv.status, "draft")

    def test_deletions_are_logged_with_who(self):
        client = Client.objects.create(organization=self.org, first_name="Temp")
        res = self.api.delete(f"/api/users/clients/{client.pk}/")
        self.assertIn(res.status_code, (204, 200), getattr(res, "data", None))
        row = DeletionLog.objects.get(kind="client")
        self.assertEqual(row.label, "Temp")
        log = self.api.get("/api/users/deletion-log/").json()
        self.assertEqual(log[0]["kind"], "client")


@mock.patch("notification.services.EmailService.send", return_value=True)
class AccountEmailTests(KitTestCase):
    def test_new_member_gets_invite_and_sets_password(self, send):
        res = self.api.post(
            "/api/users/team/",
            {"email": "new@example.com", "first_name": "New", "username": "new"},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertTrue(res.data["invite_sent"])
        user = User.objects.get(email="new@example.com")
        self.assertFalse(user.has_usable_password())
        body = send.call_args[0][2]
        link = body.split("Choose your password here: ")[1].split()[0]
        query = dict(p.split("=", 1) for p in link.split("?", 1)[1].split("&"))
        anon = APIClient()
        short = anon.post(
            "/api/users/accept-invite/", {**query, "new_password": "abc"}, format="json"
        )
        self.assertEqual(short.status_code, 400)
        ok = anon.post(
            "/api/users/accept-invite/",
            {**query, "new_password": "Sunny-Chairs-42"},
            format="json",
        )
        self.assertEqual(ok.status_code, 200, ok.data)
        user.refresh_from_db()
        self.assertTrue(user.check_password("Sunny-Chairs-42"))
        again = anon.post(
            "/api/users/accept-invite/",
            {**query, "new_password": "Other-Pass-99"},
            format="json",
        )
        self.assertEqual(again.status_code, 400)

    def test_reset_email_has_a_link(self, send):
        from users.utils import send_password_reset_email

        send_password_reset_email(self.user)
        body = send.call_args[0][2]
        self.assertIn("/reset-password?email=staff%40example.com&code=", body)


class SelfEditTests(KitTestCase):
    """Issue 88, and nobody can raise their own access."""

    def test_staff_cannot_make_themselves_admin_or_superuser(self):
        staff = User.objects.create(
            username="s2@example.com",
            email="s2@example.com",
            organization=self.org,
            role="staff",
        )
        api = APIClient()
        api.force_authenticate(staff)
        res = api.patch(
            "/api/users/me/",
            {"is_superuser": True, "role": "admin", "first_name": "Sade"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        staff.refresh_from_db()
        self.assertFalse(staff.is_superuser)
        self.assertEqual(staff.role, "staff")
        self.assertEqual(staff.first_name, "Sade")

    def test_team_editor_cannot_grant_superuser(self):
        res = self.api.post(
            "/api/users/team/",
            {
                "email": "x@example.com",
                "username": "x@example.com",
                "first_name": "X",
                "is_superuser": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertFalse(User.objects.get(email="x@example.com").is_superuser)

    def test_change_own_email(self):
        res = self.api.patch(
            "/api/users/me/", {"email": "New@Example.com"}, format="json"
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, "new@example.com")
        User.objects.create(username="o@example.com", email="o@example.com")
        clash = self.api.patch(
            "/api/users/me/", {"email": "o@example.com"}, format="json"
        )
        self.assertEqual(clash.status_code, 400)
