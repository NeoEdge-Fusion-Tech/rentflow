from django.test import TestCase
from django.contrib.auth import get_user_model
from users.models import Organization, Client
from payment.models import Invoice, InvoiceLineItem
from decimal import Decimal

User = get_user_model()


class InvoiceModelTest(TestCase):
    def setUp(self):
        # Create an organization
        self.org = Organization.objects.create(
            name="Test Org", email="test@org.com", primary_color="#123456"
        )
        # Create a user
        self.user = User.objects.create(
            username="testuser", email="testuser@example.com", organization=self.org
        )
        # Create a client
        self.client = Client.objects.create(
            organization=self.org,
            first_name="Test",
            last_name="Client",
            email="client@example.com",
            created_by=self.user,
        )

    def test_invoice_creation_generates_number(self):
        invoice = Invoice.objects.create(
            organization=self.org, client=self.client, status="draft"
        )
        # Check if invoice number was auto-generated
        self.assertTrue(invoice.invoice_number.startswith("INV-"))
        self.assertEqual(invoice.status, "draft")

    def test_invoice_line_item_calculates_total(self):
        invoice = Invoice.objects.create(
            organization=self.org, client=self.client, status="draft"
        )
        line_item = InvoiceLineItem.objects.create(
            invoice=invoice,
            name="Consulting",
            quantity=Decimal("2.5"),
            unit_price=Decimal("100.00"),
        )
        # 2.5 * 100 = 250.00
        self.assertEqual(line_item.total, Decimal("250.00"))


class IssueRequiresAmountTest(TestCase):
    """Invoices/quotations can stay draft while incomplete, but can't be
    issued/sent without a positive total."""

    def setUp(self):
        self.org = Organization.objects.create(
            name="Issue Org", email="issue@org.com", primary_color="#123456"
        )
        self.client_obj = Client.objects.create(
            organization=self.org, first_name="A", last_name="B", email="a@b.com"
        )

    def _payload(self, status, unit_price):
        return {
            "client": self.client_obj.pk,
            "status": status,
            "line_items": [{"name": "Item", "quantity": 1, "unit_price": unit_price}],
        }

    def _save(self, serializer_cls, data, instance=None, partial=False):
        s = serializer_cls(instance, data=data, partial=partial)
        valid = s.is_valid()
        if valid:
            return s.save(organization=self.org), s.errors
        return None, s.errors

    def test_invoice_zero_amount(self):
        from payment.serializers import InvoiceSerializer

        inv, errors = self._save(InvoiceSerializer, self._payload("issued", 0))
        self.assertIsNone(inv)
        self.assertIn("total_amount", errors)

        inv, errors = self._save(InvoiceSerializer, self._payload("draft", 0))
        self.assertIsNotNone(inv, errors)

        # Promoting the zero-amount draft is blocked
        _, errors = self._save(
            InvoiceSerializer, {"status": "issued"}, instance=inv, partial=True
        )
        self.assertIn("total_amount", errors)

        inv, errors = self._save(InvoiceSerializer, self._payload("issued", 500))
        self.assertIsNotNone(inv, errors)
        self.assertEqual(inv.status, "issued")

    def test_quotation_zero_amount(self):
        from payment.serializers import QuotationSerializer

        q, errors = self._save(QuotationSerializer, self._payload("sent", 0))
        self.assertIsNone(q)
        self.assertIn("total_amount", errors)

        q, errors = self._save(QuotationSerializer, self._payload("draft", 0))
        self.assertIsNotNone(q, errors)
        _, errors = self._save(
            QuotationSerializer, {"status": "sent"}, instance=q, partial=True
        )
        self.assertIn("total_amount", errors)


class IssueOnDownloadTest(TestCase):
    """Downloading a draft (?issue=1) issues it; previews don't."""

    def setUp(self):
        from rest_framework.test import APIClient

        User = get_user_model()
        self.org = Organization.objects.create(name="DL Org", email="dl@org.com")
        self.user = User.objects.create(
            username="dl", email="dl@example.com", organization=self.org, role="admin"
        )
        self.client_obj = Client.objects.create(
            organization=self.org, first_name="A", last_name="B"
        )
        self.api = APIClient()
        self.api.force_authenticate(self.user)

    def _invoice(self, price=100, status="draft", number="INV-DL-1"):
        from payment.serializers import InvoiceSerializer

        s = InvoiceSerializer(
            data={
                "client": self.client_obj.pk,
                "status": status,
                "invoice_number": number,
                "line_items": [{"name": "Tent", "quantity": 1, "unit_price": price}],
            }
        )
        s.is_valid(raise_exception=True)
        return s.save(organization=self.org)

    def _quotation(self, price=100):
        from payment.serializers import QuotationSerializer

        s = QuotationSerializer(
            data={
                "client": self.client_obj.pk,
                "status": "draft",
                "quotation_number": "QUO-DL-1",
                "line_items": [{"name": "Tent", "quantity": 1, "unit_price": price}],
            }
        )
        s.is_valid(raise_exception=True)
        return s.save(organization=self.org)

    def _download(self, kind, pk, issue=True):
        url = f"/api/payment/{kind}/{pk}/download/"
        return self.api.get(url, {"issue": "1"} if issue else {})

    def test_invoice_download_issues_draft(self):
        inv = self._invoice()
        res = self._download("invoices", inv.pk)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["X-Document-Status"], "issued")
        inv.refresh_from_db()
        self.assertEqual(inv.status, "issued")

    def test_preview_does_not_issue(self):
        inv = self._invoice()
        res = self._download("invoices", inv.pk, issue=False)
        self.assertEqual(res.status_code, 200)
        self.assertNotIn("X-Document-Status", res)
        inv.refresh_from_db()
        self.assertEqual(inv.status, "draft")

    def test_zero_total_draft_downloads_but_stays_draft(self):
        inv = self._invoice(price=0)
        res = self._download("invoices", inv.pk)
        self.assertEqual(res.status_code, 200)
        self.assertIn("greater than zero", res["X-Issue-Blocked"])
        inv.refresh_from_db()
        self.assertEqual(inv.status, "draft")

    def test_non_draft_status_is_left_alone(self):
        inv = self._invoice(status="issued")
        Invoice.objects.filter(pk=inv.pk).update(status="paid")
        self._download("invoices", inv.pk)
        inv.refresh_from_db()
        self.assertEqual(inv.status, "paid")

    def test_quotation_download_marks_sent(self):
        from payment.models import Quotation

        q = self._quotation()
        res = self._download("quotations", q.pk)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["X-Document-Status"], "sent")
        self.assertEqual(Quotation.objects.get(pk=q.pk).status, "sent")


from django.test import override_settings

_MEM = {"BACKEND": "django.core.files.storage.InMemoryStorage"}


@override_settings(
    STORAGES={
        "default": _MEM,
        "attachments": _MEM,
        "staticfiles": {
            "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"
        },
    }
)
class RecordPaymentReceiptTest(TestCase):
    """A payment can be recorded with the client's proof of payment."""

    def setUp(self):
        from rest_framework.test import APIClient

        User = get_user_model()
        self.org = Organization.objects.create(name="Pay Org", email="p@org.com")
        self.user = User.objects.create(
            username="payer",
            email="payer@example.com",
            organization=self.org,
            role="admin",
        )
        client = Client.objects.create(organization=self.org, first_name="C")
        self.invoice = Invoice.objects.create(
            organization=self.org,
            client=client,
            invoice_number="INV-PAY-1",
            status="issued",
            total_amount=Decimal("1000"),
        )
        self.api = APIClient()
        self.api.force_authenticate(self.user)
        self.url = f"/api/payment/invoices/{self.invoice.pk}/record_payment/"

    def _file(self, name="slip.pdf", content=b"%PDF-1.4 test", mime="application/pdf"):
        from django.core.files.uploadedfile import SimpleUploadedFile

        return SimpleUploadedFile(name, content, content_type=mime)

    def test_payment_with_receipt(self):
        from attachments.models import Attachment

        res = self.api.post(
            self.url, {"amount": "400", "receipt": self._file()}, format="multipart"
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "partially_paid")
        att = Attachment.objects.get()
        self.assertEqual(att.kind, "payment_receipt")
        self.assertEqual(att.original_name, "slip.pdf")
        self.assertEqual(att.organization, self.org)
        payments = res.data["recorded_payments"]
        self.assertEqual(payments[0]["attachments"][0]["original_name"], "slip.pdf")
        self.assertTrue(payments[0]["attachments"][0]["is_pdf"])

    def test_payment_without_receipt_still_works(self):
        res = self.api.post(self.url, {"amount": "1000"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "paid")
        self.assertEqual(res.data["recorded_payments"][0]["attachments"], [])

    def test_bad_file_records_nothing(self):
        from payment.models import Payment

        res = self.api.post(
            self.url,
            {
                "amount": "400",
                "receipt": self._file("x.exe", b"MZ", "application/x-msdownload"),
            },
            format="multipart",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("Only images", res.data["error"])
        self.assertFalse(Payment.objects.filter(invoice_record=self.invoice).exists())
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.amount_paid, 0)

    def test_receipt_listed_through_attachments_api(self):
        self.api.post(
            self.url, {"amount": "400", "receipt": self._file()}, format="multipart"
        )
        from payment.models import Payment

        pay = Payment.objects.get(invoice_record=self.invoice)
        res = self.api.get(
            "/api/attachments/", {"target": "payment", "object_id": pay.pk}
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 1)


class BookingInvoiceSyncTest(TestCase):
    """A booking's invoice keeps subtotal/total consistent and counts each
    payment once."""

    def setUp(self):
        from django.utils import timezone
        from rest_framework.test import APIClient
        from inventory.models import Booking, BookingItem, Product, ProductCategory

        User = get_user_model()
        self.org = Organization.objects.create(name="Sync Org", email="s@org.com")
        self.user = User.objects.create(
            username="syncer",
            email="syncer@example.com",
            organization=self.org,
            role="admin",
        )
        customer = Client.objects.create(organization=self.org, first_name="C")
        category = ProductCategory.objects.create(organization=self.org, name="Cams")
        self.camera = Product.objects.create(
            organization=self.org, category=category, name="Camera"
        )
        self.light = Product.objects.create(
            organization=self.org, category=category, name="Light"
        )
        self.booking = Booking.objects.create(
            organization=self.org,
            client=customer,
            status="confirmed",
            pickup_date=timezone.now(),
            return_date=timezone.now() + timezone.timedelta(days=2),
            total_amount=Decimal("12500"),
        )
        self.cam_item = BookingItem.objects.create(
            booking=self.booking,
            product=self.camera,
            quantity_booked=1,
            unit_price=Decimal("10000"),
            total_price=Decimal("10000"),
        )
        BookingItem.objects.create(
            booking=self.booking,
            product=self.light,
            quantity_booked=1,
            unit_price=Decimal("2500"),
            total_price=Decimal("2500"),
        )
        self.invoice = Invoice.objects.get(booking=self.booking)
        self.api = APIClient()
        self.api.force_authenticate(self.user)

    def _pay(self, amount):
        return self.api.post(
            f"/api/payment/invoices/{self.invoice.pk}/record_payment/",
            {"amount": amount},
            format="json",
        )

    def test_invoice_totals_follow_line_items(self):
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.subtotal, Decimal("12500"))
        self.assertEqual(self.invoice.total_amount, Decimal("12500"))

    def test_booking_total_does_not_override_invoice_total(self):
        # A booking whose stored total disagrees with its items must not push
        # that figure onto the invoice.
        self.booking.total_amount = Decimal("17500")
        self.booking.save()
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.subtotal, Decimal("12500"))
        self.assertEqual(self.invoice.total_amount, Decimal("12500"))

    def test_item_price_change_updates_issued_invoice(self):
        self.cam_item.unit_price = Decimal("15000")
        self.cam_item.total_price = Decimal("15000")
        self.cam_item.save()
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.subtotal, Decimal("17500"))
        self.assertEqual(self.invoice.total_amount, Decimal("17500"))

    def test_booking_discount_applies_to_invoice_total(self):
        self.booking.discount_amount = Decimal("500")
        self.booking.save()
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.subtotal, Decimal("12500"))
        self.assertEqual(self.invoice.total_amount, Decimal("12000"))

    def test_partial_payment_counted_once(self):
        res = self._pay("5000")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["amount_paid"]), Decimal("5000"))
        self.assertEqual(res.data["status"], "partially_paid")
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.amount_paid, Decimal("5000"))
        self.assertEqual(self.booking.payment_status, "partial")

    def test_full_payment_counted_once_and_no_phantom_payment(self):
        from payment.models import Payment

        res = self._pay("12500")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["amount_paid"]), Decimal("12500"))
        self.assertEqual(res.data["status"], "paid")
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.amount_paid, Decimal("12500"))
        self.assertEqual(self.booking.payment_status, "paid")
        self.assertEqual(Payment.objects.filter(booking=self.booking).count(), 1)

    def test_two_payments_sum_correctly(self):
        self._pay("5000")
        res = self._pay("7500")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["amount_paid"]), Decimal("12500"))
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.amount_paid, Decimal("12500"))

    # --- shared discount ---------------------------------------------------

    def test_booking_discount_after_part_payment_reaches_invoice(self):
        self._pay("5000")
        res = self.api.patch(
            f"/api/inventory/bookings/{self.booking.pk}/",
            {"discount_amount": "2500"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["total_amount"]), Decimal("10000"))
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.discount_amount, Decimal("2500"))
        self.assertEqual(self.invoice.subtotal, Decimal("12500"))
        self.assertEqual(self.invoice.total_amount, Decimal("10000"))
        self.assertEqual(self.invoice.status, "partially_paid")

    def test_discount_that_covers_balance_marks_both_paid(self):
        self._pay("10000")
        self.api.patch(
            f"/api/inventory/bookings/{self.booking.pk}/",
            {"discount_amount": "2500"},
            format="json",
        )
        self.invoice.refresh_from_db()
        self.booking.refresh_from_db()
        self.assertEqual(self.invoice.status, "paid")
        self.assertEqual(self.booking.payment_status, "paid")

    def test_invoice_discount_updates_booking(self):
        res = self.api.patch(
            f"/api/payment/invoices/{self.invoice.pk}/",
            {"discount_percentage": "20"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["total_amount"]), Decimal("10000"))
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.discount_percentage, Decimal("20"))
        self.assertEqual(self.booking.total_amount, Decimal("10000"))

    def test_booking_invoice_line_items_cannot_be_repriced(self):
        res = self.api.patch(
            f"/api/payment/invoices/{self.invoice.pk}/",
            {
                "line_items": [
                    {"name": "Camera", "quantity": 1, "unit_price": "1"},
                ]
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.line_items.count(), 2)
        self.assertEqual(self.invoice.total_amount, Decimal("12500"))


class PaymentsAreTheSourceOfTruthTest(TestCase):
    """Tester issues 2, 3 and 11: every naira received is a Payment, with a
    receipt, and the booking and invoice figures are worked out from them."""

    # Same booking and invoice as BookingInvoiceSyncTest, without its tests.
    setUp = BookingInvoiceSyncTest.setUp
    _pay = BookingInvoiceSyncTest._pay

    def _create_booking(self, **extra):
        from django.utils import timezone

        from inventory.models import Product, ProductUnit

        hire = Product.objects.create(
            organization=self.org, category=self.camera.category, name="Hire cam"
        )
        ProductUnit.objects.create(
            product=hire, serial_number="HIRE-1", rental_price=Decimal("50000")
        )
        payload = {
            "client": self.booking.client_id,
            "pickup_date": timezone.now().isoformat(),
            "return_date": (timezone.now() + timezone.timedelta(hours=6)).isoformat(),
            "status": "confirmed",
            "booking_title": "Test hire",
            "items": [
                {
                    "product": hire.pk,
                    "quantity_booked": 1,
                    "unit_price": "50000",
                }
            ],
        }
        payload.update(extra)
        return self.api.post("/api/inventory/bookings/", payload, format="json")

    def test_amount_paid_on_new_booking_is_kept_as_a_payment(self):
        from payment.models import Payment, Receipt

        res = self._create_booking(
            initial_payment="25000", initial_payment_method="cash"
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(Decimal(res.data["amount_paid"]), Decimal("25000"))
        payment = Payment.objects.get(booking_id=res.data["booking_id"])
        self.assertEqual(payment.method, "cash")
        self.assertTrue(Receipt.objects.filter(payment=payment).exists())
        invoice = Invoice.objects.get(booking_id=res.data["booking_id"])
        self.assertEqual(invoice.amount_paid, Decimal("25000"))
        self.assertEqual(invoice.status, "partially_paid")

    def test_old_clients_sending_amount_paid_also_make_a_payment(self):
        res = self._create_booking(amount_paid=25000)
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(Decimal(res.data["amount_paid"]), Decimal("25000"))

    def test_paying_more_than_the_booking_is_refused_and_saves_nothing(self):
        from inventory.models import Booking

        before = Booking.objects.count()
        res = self._create_booking(initial_payment="70000")
        self.assertEqual(res.status_code, 400)
        self.assertIn("initial_payment", res.data)
        self.assertEqual(Booking.objects.count(), before)

    def test_amount_paid_cannot_be_typed_onto_a_booking(self):
        res = self.api.patch(
            f"/api/inventory/bookings/{self.booking.pk}/",
            {"amount_paid": "9000"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.amount_paid, Decimal("0"))

    def test_booking_record_payment_reaches_invoice_receipt_and_cash(self):
        from payment.models import Payment, Receipt

        res = self.api.post(
            f"/api/inventory/bookings/{self.booking.pk}/record_payment/",
            {
                "amount": "5000",
                "method": "transfer",
                "payment_date": "2026-12-20",
                "note": "First part",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["amount_paid"]), Decimal("5000"))
        payment = Payment.objects.get(booking=self.booking)
        self.assertEqual(payment.invoice_record_id, self.invoice.pk)
        self.assertEqual(payment.payment_date.date().isoformat(), "2026-12-20")
        self.assertEqual(payment.note, "First part")
        self.assertTrue(Receipt.objects.filter(payment=payment).exists())
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.amount_paid, Decimal("5000"))

    def test_double_submit_records_one_payment(self):
        from datetime import timedelta

        from django.utils import timezone

        from payment.models import Payment

        # A double click sends the same payment twice: only one is kept.
        self.assertEqual(self._pay("50").status_code, 200)
        res = self._pay("50")
        self.assertEqual(res.status_code, 400)
        self.assertIn("just recorded", str(res.data))
        self.assertEqual(Payment.objects.filter(invoice_record=self.invoice).count(), 1)

        # A different amount straight away is a real payment.
        self.assertEqual(self._pay("70").status_code, 200)

        # The same amount again later is a real second payment.
        Payment.objects.filter(invoice_record=self.invoice).update(
            created_at=timezone.now() - timedelta(minutes=1)
        )
        self.assertEqual(self._pay("50").status_code, 200)
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.amount_paid, Decimal("170"))

    def test_overpayment_and_bad_method_are_refused(self):
        res = self._pay("70000")
        self.assertEqual(res.status_code, 400)
        res = self.api.post(
            f"/api/payment/invoices/{self.invoice.pk}/record_payment/",
            {"amount": "100", "method": "barter"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_future_payment_date_is_refused(self):
        res = self.api.post(
            f"/api/payment/invoices/{self.invoice.pk}/record_payment/",
            {"amount": "100", "payment_date": "2099-01-01"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_deleting_a_payment_takes_it_off_booking_and_invoice(self):
        from payment.models import Payment

        self._pay("5000")
        Payment.objects.get(booking=self.booking).delete()
        self.booking.refresh_from_db()
        self.invoice.refresh_from_db()
        self.assertEqual(self.booking.amount_paid, Decimal("0"))
        self.assertEqual(self.invoice.amount_paid, Decimal("0"))
        self.assertEqual(self.invoice.status, "issued")

    def test_no_hidden_payment_when_total_drops_to_zero(self):
        from payment.models import Payment

        self.booking.items.all().delete()
        self.booking.total_amount = 0
        self.booking.save()
        self.assertFalse(Payment.objects.filter(booking=self.booking).exists())

    def test_payments_list_loads_for_booking_payments(self):
        # Tester issue 6: a booking payment with no invoice currency made the
        # list fail (500), and the page showed "No payments found".
        from payment.models import Payment

        Payment.objects.create(
            booking=self.booking, amount=Decimal("100"), status="completed"
        )
        res = self.api.get("/api/payment/payments/")
        self.assertEqual(res.status_code, 200)
        rows = res.data["results"] if isinstance(res.data, dict) else res.data
        self.assertEqual(len(rows), 1)

    def test_reconcile_records_a_payment_typed_onto_a_booking(self):
        from io import StringIO

        from django.core.management import call_command

        from inventory.models import Booking
        from payment.models import Payment, Receipt

        # As the old form left it: money on the booking, no payment.
        Booking.objects.filter(pk=self.booking.pk).update(amount_paid=Decimal("2500"))
        out = StringIO()
        call_command("reconcile_paid_amounts", stdout=out)
        self.assertIn("payment of 2500.00 missing", out.getvalue())
        self.assertFalse(Payment.objects.filter(booking=self.booking).exists())

        call_command("reconcile_paid_amounts", "--apply", stdout=StringIO())
        payment = Payment.objects.get(booking=self.booking)
        self.assertEqual(payment.amount, Decimal("2500"))
        self.assertTrue(Receipt.objects.filter(payment=payment).exists())
        self.invoice.refresh_from_db()
        self.assertEqual(self.invoice.amount_paid, Decimal("2500"))
        out = StringIO()
        call_command("reconcile_paid_amounts", stdout=out)
        self.assertIn("Would add 0 missing", out.getvalue())

    def test_invoice_pdf_shows_amount_paid_and_balance_due(self):
        # Tester issue 5: the PDF said "Partially Paid" and nothing else.
        import io

        import pdfplumber

        from payment.utils import generate_invoice_pdf

        self._pay("5000")
        self.invoice.refresh_from_db()
        pdf = generate_invoice_pdf(self.invoice)
        data = pdf.getvalue() if hasattr(pdf, "getvalue") else pdf
        with pdfplumber.open(io.BytesIO(data)) as doc:
            text = "\n".join(page.extract_text() or "" for page in doc.pages)
        self.assertIn("Amount paid", text)
        self.assertIn("5,000.00", text)
        self.assertIn("Balance due", text)
        self.assertIn("7,500.00", text)
