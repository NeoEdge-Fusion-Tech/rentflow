"""Stage 1 of the 30 Dec 2026 plan: protect data.

The Operations role, server-side module checks, safe deletes, document
numbers that never repeat, a free item staying free, and the closed client
portal sign-up.
"""

from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APIClient

from inventory.models import Booking, BookingItem, BookingItemUnit, ProductUnit
from inventory.tests import KitTestCase, User
from payment.models import Invoice, Payment
from users.models import Client, OrganizationMembership, Role
from users.roles import ensure_default_roles


class OperationsRoleTests(KitTestCase):
    """Operations staff do the daily work and never see money totals."""

    def setUp(self):
        super().setUp()
        ensure_default_roles(self.org)
        self.ops = User.objects.create(
            username="ops",
            email="ops@example.com",
            organization=self.org,
            role="staff",
        )
        OrganizationMembership.objects.create(
            user=self.ops,
            organization=self.org,
            role=Role.objects.get(organization=self.org, name="operations"),
            is_active=True,
        )
        self.as_ops = APIClient()
        self.as_ops.force_authenticate(self.ops)

    def test_can_do_the_daily_work(self):
        for url in (
            "/api/inventory/bookings/",
            "/api/inventory/products/",
            "/api/payment/invoices/",
            "/api/payment/quotations/",
            "/api/users/clients/",
            "/api/payment/receipts/",
            "/api/users/bank-accounts/",
        ):
            self.assertEqual(self.as_ops.get(url).status_code, 200, url)
        res = self.as_ops.post(
            "/api/users/clients/",
            {"first_name": "New", "last_name": "Client"},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)

    def test_can_record_a_payment_on_an_invoice(self):
        invoice = Invoice.objects.create(
            organization=self.org,
            client=self.customer,
            status="issued",
            total_amount=Decimal("5000"),
        )
        res = self.as_ops.post(
            f"/api/payment/invoices/{invoice.pk}/record_payment/",
            {"amount": "2000", "method": "cash"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)

    def test_never_sees_money_totals(self):
        for url in (
            "/api/payment/payments/",
            "/api/payment/general-expenses/",
            "/api/events/events/",
            "/api/events/expenses/",
            "/api/analytics/overview/",
            "/api/payables/summary/",
            "/api/payables/creditors/",
        ):
            self.assertEqual(self.as_ops.get(url).status_code, 403, url)
        stats = self.as_ops.get("/api/inventory/stats/").json()
        self.assertIsNone(stats["monthly_revenue"])
        self.assertFalse(stats["sees_money"])
        self.assertTrue(all("revenue" not in m for m in stats["chart_data"]))
        # The owner still sees them.
        owner_stats = self.api.get("/api/inventory/stats/").json()
        self.assertIsNotNone(owner_stats["monthly_revenue"])

    def test_cannot_change_settings_team_or_their_own_role(self):
        org_url = f"/api/users/organizations/{self.org.pk}/"
        self.assertEqual(self.as_ops.get(org_url).status_code, 200)
        self.assertEqual(
            self.as_ops.patch(org_url, {"name": "Mine"}, format="json").status_code,
            403,
        )
        role = Role.objects.get(organization=self.org, name="operations")
        res = self.as_ops.patch(
            f"/api/users/roles/{role.pk}/",
            {"permissions": {"_all": ["read", "write", "delete"]}},
            format="json",
        )
        self.assertEqual(res.status_code, 403)
        self.assertEqual(self.as_ops.get("/api/users/team/").status_code, 403)
        self.assertEqual(
            self.as_ops.post(
                "/api/users/bank-accounts/", {"bank_name": "X"}, format="json"
            ).status_code,
            403,
        )
        # Nobody but a superadmin changes a plan.
        self.assertIn(
            self.api.post("/api/users/subscriptions/", {}, format="json").status_code,
            (403,),
        )

    def test_not_signed_in_gets_nothing(self):
        anon = APIClient()
        for url in ("/api/payment/invoices/", "/api/users/roles/"):
            self.assertIn(anon.get(url).status_code, (401, 403), url)


class SafeDeleteTests(KitTestCase):
    def _booking(self, status="request", paid=False):
        booking = Booking.objects.create(
            organization=self.org,
            client=self.customer,
            status=status,
            pickup_date=timezone.now(),
            return_date=timezone.now() + timezone.timedelta(days=1),
        )
        item = BookingItem.objects.create(
            booking=booking,
            product=self.product,
            quantity_booked=2,
            unit_price=Decimal("500"),
        )
        unit = ProductUnit.objects.create(
            product=self.product,
            serial_number=f"U{booking.pk}",
            unit_type="bulk",
            quantity=10,
        )
        BookingItemUnit.objects.create(booking_item=item, product_unit=unit, quantity=2)
        if paid:
            Payment.objects.create(
                booking=booking,
                invoice_record=Invoice.objects.get(booking=booking),
                organization=self.org,
                amount=Decimal("100"),
                status="completed",
            )
        return booking

    def test_request_booking_with_invoice_deletes_cleanly(self):
        # It used to fail with IntegrityError on payment_invoicelineitem.
        booking = self._booking("request")
        self.assertTrue(Invoice.objects.filter(booking=booking).exists())
        res = self.api.delete(f"/api/inventory/bookings/{booking.pk}/")
        self.assertEqual(res.status_code, 204)
        self.assertFalse(Booking.objects.filter(pk=booking.pk).exists())

    def test_paid_booking_is_kept_but_unpaid_confirmed_can_go(self):
        # Not picked up and not paid: it may be deleted (the app warns first).
        confirmed = self._booking("confirmed")
        check = self.api.get(
            f"/api/inventory/bookings/{confirmed.pk}/delete-check/"
        ).json()
        self.assertTrue(check["allowed"])
        self.assertTrue(any("Cancel keeps a record" in w for w in check["warnings"]))
        self.assertTrue(any("will be deleted too" in w for w in check["warnings"]))
        res = self.api.delete(f"/api/inventory/bookings/{confirmed.pk}/")
        self.assertEqual(res.status_code, 204)
        paid = self._booking("cancelled", paid=True)
        self.assertEqual(
            self.api.delete(f"/api/inventory/bookings/{paid.pk}/").status_code, 400
        )

    def test_client_with_history_is_kept(self):
        self._booking("request")
        res = self.api.delete(f"/api/users/clients/{self.customer.pk}/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("inactive", res.json()["error"])
        empty = Client.objects.create(organization=self.org, first_name="Nobody")
        self.assertEqual(
            self.api.delete(f"/api/users/clients/{empty.pk}/").status_code, 204
        )

    def test_product_on_a_booking_is_kept(self):
        self._booking("request")
        res = self.api.delete(f"/api/inventory/products/{self.product.pk}/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("inactive", res.json()["error"])

    def test_invoice_with_payments_survives_the_trash(self):
        invoice = Invoice.objects.create(
            organization=self.org, client=self.customer, status="cancelled"
        )
        Payment.objects.create(
            invoice_record=invoice,
            organization=self.org,
            amount=Decimal("100"),
            status="completed",
        )
        empty = Invoice.objects.create(
            organization=self.org, client=self.customer, status="cancelled"
        )
        res = self.api.delete(f"/api/payment/invoices/{invoice.pk}/")
        self.assertEqual(res.status_code, 400)
        res = self.api.delete("/api/payment/invoices/empty_trash/")
        self.assertEqual(res.data["kept"], 1)
        self.assertTrue(Invoice.objects.filter(pk=invoice.pk).exists())
        self.assertFalse(Invoice.objects.filter(pk=empty.pk).exists())


class NumbersNeverRepeatTests(KitTestCase):
    def test_deleting_the_newest_invoice_doesnt_free_its_number(self):
        first = Invoice.objects.create(organization=self.org, status="draft")
        second = Invoice.objects.create(organization=self.org, status="draft")
        taken = second.invoice_number
        second.delete()
        third = Invoice.objects.create(organization=self.org, status="draft")
        self.assertNotEqual(third.invoice_number, taken)
        tail = lambda n: int(n.rsplit("-", 1)[1])  # noqa: E731
        self.assertEqual(tail(third.invoice_number), tail(first.invoice_number) + 2)

    def test_carries_on_from_numbers_already_saved(self):
        Invoice.objects.create(
            organization=self.org, status="draft", invoice_number="INV-01-202601-0041"
        )
        new = Invoice.objects.create(organization=self.org, status="draft")
        self.assertTrue(new.invoice_number.endswith("-0042"), new.invoice_number)

    def test_a_used_number_is_refused_clearly(self):
        existing = Invoice.objects.create(organization=self.org, status="draft")
        res = self.api.post(
            "/api/payment/invoices/",
            {
                "invoice_number": existing.invoice_number,
                "client": self.customer.pk,
                "status": "draft",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("already used", str(res.data))


class FreeItemStaysFreeTests(KitTestCase):
    def test_zero_price_is_billed_at_zero(self):
        ProductUnit.objects.create(
            product=self.product, serial_number="P1", rental_price=Decimal("8000")
        )
        res = self.api.post(
            "/api/inventory/bookings/",
            {
                "client": self.customer.pk,
                "booking_title": "Free booth",
                "status": "confirmed",
                "pickup_date": timezone.now().isoformat(),
                "return_date": (
                    timezone.now() + timezone.timedelta(hours=20)
                ).isoformat(),
                "items": [
                    {"product": self.product.pk, "quantity_booked": 1, "unit_price": 0}
                ],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        item = BookingItem.objects.get(booking_id=res.data["booking_id"])
        self.assertEqual(item.unit_price, Decimal("0"))
        self.assertEqual(item.total_price, Decimal("0"))


class PortalSignUpClosedTests(KitTestCase):
    def test_register_is_refused(self):
        res = APIClient().post(
            f"/api/public/organizations/{self.org.pk}/client/register/",
            {"email": "someone@example.com", "password": "secret123"},
            format="json",
        )
        self.assertEqual(res.status_code, 403)
        self.assertFalse(Client.objects.filter(email="someone@example.com").exists())


class FirstSignInCodeTests(KitTestCase):
    def test_signing_in_unconfirmed_sends_a_code_once_a_minute(self):
        from users.models import OTP

        user = User.objects.create_user(
            username="new@example.com",
            email="new@example.com",
            password="pass-12345",
            organization=self.org,
        )
        user.email_verified = False
        user.save()
        login = lambda: APIClient().post(  # noqa: E731
            "/api/users/token/",
            {"username": "new@example.com", "password": "pass-12345"},
            format="json",
        )
        res = login()
        self.assertEqual(res.status_code, 400)
        self.assertIn("verify", str(res.data.get("email")), res.data)
        self.assertEqual(
            OTP.objects.filter(user=user, purpose="email_verification").count(), 1
        )
        login()  # a second try straight away doesn't send another
        self.assertEqual(
            OTP.objects.filter(user=user, purpose="email_verification").count(), 1
        )
