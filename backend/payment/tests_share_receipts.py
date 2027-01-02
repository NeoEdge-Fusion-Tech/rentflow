from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from payment.models import Invoice, Payment, Quotation, QuotationLineItem
from users.models import Client, Organization


class Base(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Shop", email="s@shop.test")
        self.user = get_user_model().objects.create(
            username="o", email="o@shop.test", organization=self.org, role="admin"
        )
        self.client_rec = Client.objects.create(
            organization=self.org, first_name="Ada", email="ada@client.test"
        )
        self.api = APIClient()
        self.api.force_authenticate(self.user)


class QuotationLinkTests(Base):
    def test_shared_quotation_opens_without_signing_in(self):
        q = Quotation.objects.create(
            organization=self.org, client=self.client_rec, status="sent"
        )
        QuotationLineItem.objects.create(
            quotation=q, name="Chairs", quantity=2, unit_price=Decimal("50")
        )
        token = self.api.get(f"/api/payment/quotations/{q.pk}/").json()["share_token"]
        public = APIClient()
        res = public.get(f"/api/payment/public/quotations/{token}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["quotation_number"], q.quotation_number)
        pdf = public.get(f"/api/payment/public/quotations/{token}/pdf/")
        self.assertEqual(pdf["Content-Type"], "application/pdf")
        missing = "00000000-0000-0000-0000-000000000000"
        res = public.get(f"/api/payment/public/quotations/{missing}/")
        self.assertEqual(res.status_code, 404)


class LineItemRuleTests(Base):
    def test_no_invoice_or_quotation_without_a_line_item(self):
        for kind in ("invoices", "quotations"):
            url = f"/api/payment/{kind}/"
            base = {"client": self.client_rec.pk, "status": "draft"}
            res = self.api.post(url, {**base, "line_items": []}, format="json")
            self.assertEqual(res.status_code, 400, kind)
            self.assertIn("line_items", res.json())
            res = self.api.post(
                url,
                {
                    **base,
                    "line_items": [{"name": "Item", "quantity": 1, "unit_price": "10"}],
                },
                format="json",
            )
            self.assertEqual(res.status_code, 201, res.json())
            pk = res.json().get("invoice_id") or res.json().get("quotation_id")
            # A draft can't be edited down to no items either.
            res = self.api.patch(f"{url}{pk}/", {"line_items": []}, format="json")
            self.assertEqual(res.status_code, 400, kind)

    def test_invoice_cant_be_due_before_it_is_issued(self):
        res = self.api.post(
            "/api/payment/invoices/",
            {
                "client": self.client_rec.pk,
                "status": "draft",
                "issue_date": "2026-12-10T09:00:00Z",
                "due_date": "2026-12-01T09:00:00Z",
                "line_items": [{"name": "Item", "quantity": 1, "unit_price": "10"}],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("due_date", res.json())

    def test_empty_quotation_cant_become_an_invoice(self):
        q = Quotation.objects.create(
            organization=self.org, client=self.client_rec, status="sent"
        )
        res = self.api.post(f"/api/payment/quotations/{q.pk}/convert_to_invoice/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("no line items", res.json()["error"])


class SendReceiptTests(Base):
    def setUp(self):
        super().setUp()
        self.invoice = Invoice.objects.create(
            organization=self.org,
            client=self.client_rec,
            invoice_number="INV-R-1",
            status="issued",
            total_amount=Decimal("1000"),
        )
        self.payment = Payment.objects.create(
            organization=self.org,
            invoice_record=self.invoice,
            amount=Decimal("400"),
            status="completed",
        )

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_part_payment_receipt_is_emailed_to_the_client(self, send):
        res = self.api.post(
            "/api/payment/receipts/send/",
            {"payment_id": self.payment.pk},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.json())
        self.assertEqual(res.json()["sent_to"], "ada@client.test")
        to, subject, body, _html, files = send.call_args[0]
        self.assertEqual(to, "ada@client.test")
        self.assertIn("Receipt", subject)
        self.assertIn("600.00", body)  # balance still to pay
        self.assertTrue(files[0]["content"].startswith(b"%PDF"))
        data = self.api.get(f"/api/payment/invoices/{self.invoice.pk}/").json()
        self.assertTrue(data["recorded_payments"][0]["receipt_sent_at"])

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_another_address_or_none(self, send):
        self.client_rec.email = ""
        self.client_rec.save()
        url = "/api/payment/receipts/send/"
        res = self.api.post(url, {"payment_id": self.payment.pk}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("no email", res.json()["error"])
        res = self.api.post(
            url,
            {"payment_id": self.payment.pk, "email": "accounts@client.test"},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(send.call_args[0][0], "accounts@client.test")
