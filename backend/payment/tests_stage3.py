"""Stage 3 of the 30 Dec 2026 plan: every money figure right.

Issues 21 (no future repayments), 26 (every invoice has a due date), 53
(cancelling a booking cancels its unpaid invoice), 70 (paid invoices are
locked), 73 (expenses always have a date) and 85 (copied costs are only
planned).
"""

from datetime import timedelta
from decimal import Decimal

from django.utils import timezone

from events.models import Event, ExpenseLineItem
from inventory.models import Booking
from inventory.tests import KitTestCase
from payment.models import GeneralExpense, Invoice, InvoiceLineItem, Payment


class MoneyFigureTests(KitTestCase):
    def test_every_invoice_gets_a_due_date(self):
        inv = Invoice.objects.create(
            organization=self.org,
            client=self.customer,
            status="issued",
            total_amount=Decimal("1000"),
        )
        self.assertIsNotNone(inv.due_date)
        booking = Booking.objects.create(
            organization=self.org,
            client=self.customer,
            status="confirmed",
            pickup_date=timezone.now() + timedelta(days=5),
            return_date=timezone.now() + timedelta(days=6),
        )
        self.assertEqual(booking.invoices.get().due_date, booking.pickup_date)

    def test_cancelling_a_booking_cancels_its_unpaid_invoice(self):
        booking = Booking.objects.create(
            organization=self.org,
            client=self.customer,
            status="confirmed",
            pickup_date=timezone.now() + timedelta(days=5),
            return_date=timezone.now() + timedelta(days=6),
        )
        res = self.api.patch(
            f"/api/inventory/bookings/{booking.pk}/",
            {"status": "cancelled"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(booking.invoices.get().status, "cancelled")

    def test_paid_invoice_amounts_are_locked(self):
        inv = Invoice.objects.create(
            organization=self.org, client=self.customer, status="issued"
        )
        InvoiceLineItem.objects.create(
            invoice=inv,
            name="Hire",
            quantity=1,
            unit_price=Decimal("10000"),
            total=Decimal("10000"),
        )
        inv.total_amount = Decimal("10000")
        inv.save()
        Payment.objects.create(
            organization=self.org,
            invoice_record=inv,
            amount=Decimal("10000"),
            status="completed",
        )
        inv.refresh_from_db()
        self.assertEqual(inv.status, "paid")
        res = self.api.patch(
            f"/api/payment/invoices/{inv.pk}/",
            {
                "line_items": [
                    {
                        "name": "Hire",
                        "quantity": 1,
                        "unit_price": "5000",
                        "total": "5000",
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("locked", str(res.data))
        res = self.api.patch(
            f"/api/payment/invoices/{inv.pk}/", {"status": "draft"}, format="json"
        )
        self.assertEqual(res.status_code, 400)

    def test_expense_without_a_date_gets_today(self):
        e = GeneralExpense.objects.create(
            organization=self.org, expense_type="item", name="Fuel", amount=4000
        )
        self.assertEqual(e.date, timezone.localdate())

    def test_copied_costs_are_planned_not_spent(self):
        old = Event.objects.create(organization=self.org, name="Last year")
        new = Event.objects.create(organization=self.org, name="This year")
        ExpenseLineItem.objects.create(
            event=old,
            organization=self.org,
            expense_type="item",
            name="Generator",
            amount=Decimal("35000"),
            date=timezone.localdate(),
        )
        res = self.api.post(
            "/api/events/expenses/duplicate/",
            {"target_event": new.pk, "source_event": old.pk},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        copy = ExpenseLineItem.objects.get(event=new)
        self.assertEqual(copy.amount, 0)
        self.assertEqual(copy.planned_amount, Decimal("35000"))
        # Dated like a new expense on the project (fix list 5).
        self.assertIsNotNone(copy.date)
        res = self.api.post(
            f"/api/events/expenses/{copy.pk}/confirm/", {}, format="json"
        )
        self.assertEqual(res.status_code, 200, res.data)
        copy.refresh_from_db()
        self.assertEqual(copy.amount, Decimal("35000"))
        self.assertIsNone(copy.planned_amount)

    def test_repayment_cannot_be_dated_in_the_future(self):
        from payables.models import Creditor

        creditor = Creditor.objects.create(
            organization=self.org, kind="other", name="Tunde"
        )
        res = self.api.post(
            "/api/payables/repayments/",
            {
                "creditor": creditor.pk,
                "amount": "1000",
                "date": (timezone.localdate() + timedelta(days=400)).isoformat(),
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("future", res.data["error"])
