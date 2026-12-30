"""Stage 7 of the 30 Dec 2026 plan: the rest.

Issues 30, 32, 43, 45, 75, 76, 94, plus who may change their own access.
"""

from datetime import timedelta
from decimal import Decimal

from django.utils import timezone

from inventory.tests import KitTestCase
from payment.models import Invoice, Quotation
from users.models import Role, OrganizationMembership, User


class Stage7Tests(KitTestCase):
    def quote(self, **kw):
        return Quotation.objects.create(
            organization=self.org, client=self.customer, **kw
        )

    def test_expired_quote_is_flagged_and_not_converted(self):
        q = self.quote(status="sent", expiry_date=timezone.now() - timedelta(days=1))
        row = self.api.get(f"/api/payment/quotations/{q.pk}/").json()
        self.assertTrue(row["is_expired"])
        res = self.api.post(f"/api/payment/quotations/{q.pk}/convert_to_invoice/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("expired", res.json()["error"])
        ok = self.api.post(
            f"/api/payment/quotations/{q.pk}/mark/",
            {"status": "accepted"},
            format="json",
        )
        self.assertEqual(ok.status_code, 200, ok.data)
        bad = self.api.post(
            f"/api/payment/quotations/{q.pk}/mark/",
            {"status": "converted"},
            format="json",
        )
        self.assertEqual(bad.status_code, 400)

    def test_deleting_the_invoice_reopens_its_quote(self):
        inv = Invoice.objects.create(organization=self.org, client=self.customer)
        q = self.quote(status="converted", converted_invoice=inv)
        inv.delete()
        q.refresh_from_db()
        self.assertEqual(q.status, "accepted")

    def test_quote_counts_cover_every_status(self):
        self.quote(status="draft")
        self.quote(status="rejected")
        self.quote(status="cancelled")
        counts = self.api.get("/api/payment/quotations/counts/").json()
        self.assertEqual(counts["total"], 2)
        self.assertEqual(counts["rejected"], 1)

    def test_client_counts_include_booking_invoices(self):
        Invoice.objects.create(
            organization=self.org, client=self.customer, status="issued"
        )
        row = (
            next(
                c
                for c in self.api.get("/api/users/clients/").json()["results"]
                if c["client_id"] == self.customer.pk
            )
            if isinstance(self.api.get("/api/users/clients/").json(), dict)
            else next(
                c
                for c in self.api.get("/api/users/clients/").json()
                if c["client_id"] == self.customer.pk
            )
        )
        self.assertEqual(row["invoices_count"], 1)

    def test_client_history_shows_what_they_owe(self):
        Invoice.objects.create(
            organization=self.org,
            client=self.customer,
            status="issued",
            total_amount=Decimal("5000"),
        )
        data = self.api.get(f"/api/users/clients/{self.customer.pk}/history/").json()
        self.assertEqual(Decimal(data["owed"]), Decimal("5000"))
        self.assertEqual(len(data["invoices"]), 1)

    def test_operations_staff_get_history_without_money(self):
        role = Role.objects.create(
            organization=self.org,
            name="operations",
            permissions={"clients": ["read"], "bookings": ["read"]},
        )
        ops = User.objects.create(
            username="ops@example.com",
            email="ops@example.com",
            organization=self.org,
            role="staff",
        )
        OrganizationMembership.objects.create(
            user=ops, organization=self.org, role=role
        )
        from rest_framework.test import APIClient

        api = APIClient()
        api.force_authenticate(ops)
        res = api.get(f"/api/users/clients/{self.customer.pk}/history/")
        self.assertEqual(res.status_code, 200, getattr(res, "data", None))
        self.assertNotIn("owed", res.json())
        self.assertNotIn("invoices", res.json())

    def test_negative_prices_are_refused(self):
        unit = self.make_unit("NEG-1")
        res = self.api.patch(
            f"/api/inventory/products/{self.product.pk}/",
            {
                "units": [
                    {
                        "product_unit_id": unit.product_unit_id,
                        "serial_number": "NEG-1",
                        "unit_cost_price": "-5000",
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
