"""Picked-up bookings can't be cancelled; check ins say why items are back
(after use, or the booking was cancelled), and a booking cancelled after
pickup can be refunded from its invoice."""

from decimal import Decimal

from inventory.models import Booking
from inventory.tests import KitTestCase
from payment.models import Invoice, Payment


class ReturnReasonTests(KitTestCase):
    def picked_up_booking(self, serial="CAM-1"):
        unit = self.make_unit(serial)
        bu = self.book(unit)
        self.assertTrue(
            self.scan(serial_number=serial, action="pickup").json()["success"]
        )
        booking = bu.booking_item.booking
        booking.refresh_from_db()
        self.assertEqual(booking.status, "picked_up")
        return booking

    def test_picked_up_booking_cant_be_cancelled_any_way(self):
        booking = self.picked_up_booking()
        url = f"/api/inventory/bookings/{booking.pk}/"
        res = self.api.patch(url, {"status": "cancelled"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("picked up", str(res.data))
        res = self.api.post(f"{url}cancel-booking/", {"reason": "x"}, format="json")
        self.assertEqual(res.status_code, 400)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "picked_up")

    def test_returned_booking_cant_be_cancelled_either(self):
        booking = self.picked_up_booking()
        self.scan(serial_number="CAM-1", action="return", condition_submitted=True)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "returned")
        res = self.api.patch(
            f"/api/inventory/bookings/{booking.pk}/",
            {"status": "cancelled"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_first_check_in_asks_why(self):
        booking = self.picked_up_booking()
        res = self.api.post(
            "/api/inventory/scan/",
            {
                "serial_number": "CAM-1",
                "action": "return",
                "condition_submitted": True,
            },
            format="json",
        ).json()
        self.assertTrue(res.get("requires_return_reason"), res)
        # Cancelled needs a reason.
        res = self.scan(
            serial_number="CAM-1",
            action="return",
            condition_submitted=True,
            return_reason="cancelled",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("why", res.json()["error"])
        booking.refresh_from_db()
        self.assertEqual(booking.status, "picked_up")
        self.assertEqual(booking.return_reason, "")

    def test_cancelled_return_records_the_reason_and_allows_a_refund(self):
        booking = self.picked_up_booking()
        invoice = Invoice.objects.create(
            organization=self.org,
            booking=booking,
            client=self.customer,
            status="issued",
            total_amount=Decimal("10000"),
        )
        Payment.objects.create(
            organization=self.org,
            invoice_record=invoice,
            amount=Decimal("10000"),
            status="completed",
        )
        # Not refundable before the items are back as "cancelled".
        res = self.api.post(
            f"/api/payment/invoices/{invoice.pk}/refund/",
            {"amount": "1"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

        res = self.scan(
            serial_number="CAM-1",
            action="return",
            condition_submitted=True,
            return_reason="cancelled",
            return_note="Event was called off by the client",
        ).json()
        self.assertTrue(res["success"], res)
        booking.refresh_from_db()
        self.assertEqual(booking.return_reason, Booking.RETURN_CANCELLED)
        self.assertEqual(booking.cancel_reason, "Event was called off by the client")
        # Called off: it ends as cancelled, not returned. Paid, so the
        # invoice stays for the refund.
        self.assertEqual(booking.status, "cancelled")
        invoice.refresh_from_db()
        self.assertNotEqual(invoice.status, "cancelled")

        data = self.api.get(f"/api/payment/invoices/{invoice.pk}/").json()
        self.assertTrue(data["refund"]["allowed"])
        self.assertEqual(Decimal(data["refund"]["max_amount"]), Decimal("10000"))

        too_much = self.api.post(
            f"/api/payment/invoices/{invoice.pk}/refund/",
            {"amount": "10001"},
            format="json",
        )
        self.assertEqual(too_much.status_code, 400)
        res = self.api.post(
            f"/api/payment/invoices/{invoice.pk}/refund/",
            {"amount": "7000"},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        inv = res.data["invoice"]
        self.assertEqual(Decimal(inv["refunded"]), Decimal("7000"))
        self.assertEqual(Decimal(inv["net_total"]), Decimal("3000"))
        self.assertEqual(Decimal(inv["refund_due"]), Decimal("0"))
        self.assertEqual(Decimal(inv["refund"]["max_amount"]), Decimal("3000"))
        self.assertIn("called off", inv["credit_notes"][0]["reason"])
        booking.refresh_from_db()
        self.assertEqual(booking.refund_state, "paid")

    def test_cancelled_return_closes_the_unpaid_invoice(self):
        booking = self.picked_up_booking()
        invoice = Invoice.objects.create(
            organization=self.org,
            booking=booking,
            client=self.customer,
            status="issued",
            total_amount=Decimal("10000"),
        )
        self.scan(
            serial_number="CAM-1",
            action="return",
            condition_submitted=True,
            return_reason="cancelled",
            return_note="Client got an alternative",
        )
        booking.refresh_from_db()
        invoice.refresh_from_db()
        self.assertEqual(booking.status, "cancelled")
        self.assertEqual(invoice.status, "cancelled")
        # And it can't be deleted: the items went out.
        res = self.api.delete(f"/api/inventory/bookings/{booking.pk}/")
        self.assertEqual(res.status_code, 400)

    def test_after_use_return_is_not_refundable(self):
        booking = self.picked_up_booking()
        invoice = Invoice.objects.create(
            organization=self.org,
            booking=booking,
            status="issued",
            total_amount=Decimal("500"),
        )
        self.scan(serial_number="CAM-1", action="return", condition_submitted=True)
        booking.refresh_from_db()
        self.assertEqual(booking.return_reason, Booking.RETURN_AFTER_USE)
        data = self.api.get(f"/api/payment/invoices/{invoice.pk}/").json()
        self.assertIsNone(data["refund"])


class DeleteBookingTests(KitTestCase):
    def test_items_out_block_delete_with_a_warning(self):
        unit = self.make_unit("CAM-9")
        bu = self.book(unit)
        self.scan(serial_number="CAM-9", action="pickup")
        booking = bu.booking_item.booking
        # Even a wrongly cancelled booking can't be deleted while items are out.
        Booking.objects.filter(pk=booking.pk).update(status="cancelled")
        url = f"/api/inventory/bookings/{booking.pk}/"
        check = self.api.get(f"{url}delete-check/").json()
        self.assertFalse(check["allowed"])
        self.assertIn("still out", check["problem"])
        self.assertEqual(self.api.delete(url).status_code, 400)
        self.assertTrue(Booking.objects.filter(pk=booking.pk).exists())

    def test_returned_booking_is_kept(self):
        unit = self.make_unit("CAM-8")
        bu = self.book(unit)
        self.scan(serial_number="CAM-8", action="pickup")
        self.scan(serial_number="CAM-8", action="return", condition_submitted=True)
        booking = bu.booking_item.booking
        check = self.api.get(
            f"/api/inventory/bookings/{booking.pk}/delete-check/"
        ).json()
        self.assertFalse(check["allowed"])
        self.assertIn("came back", check["problem"])

    def test_untouched_booking_can_be_deleted(self):
        unit = self.make_unit("CAM-7")
        booking = self.book(unit).booking_item.booking
        url = f"/api/inventory/bookings/{booking.pk}/"
        check = self.api.get(f"{url}delete-check/").json()
        self.assertTrue(check["allowed"], check)
        self.assertEqual(self.api.delete(url).status_code, 204)


class EventTypeTests(KitTestCase):
    def test_what_is_it_for_is_saved_on_edit(self):
        unit = self.make_unit("CAM-9")
        booking = self.book(unit).booking_item.booking
        url = f"/api/inventory/bookings/{booking.pk}/"
        res = self.api.patch(url, {"event_type": "party"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertEqual(booking.event_type, "party")

    def test_invoice_carries_it_and_follows_changes(self):
        from payment.models import Invoice
        from payment.utils import generate_invoice_pdf

        unit = self.make_unit("CAM-8")
        booking = self.book(unit).booking_item.booking
        inv = Invoice.objects.create(
            organization=self.org,
            booking=booking,
            client=self.customer,
            invoice_number="INV-ET-1",
            status="issued",
        )
        url = f"/api/inventory/bookings/{booking.pk}/"
        self.api.patch(url, {"event_type": "wedding"}, format="json")
        inv.refresh_from_db()
        self.assertEqual(inv.event_type, "wedding")
        data = self.api.get(f"/api/payment/invoices/{inv.pk}/").json()
        self.assertEqual(data["event_type"], "wedding")
        self.assertTrue(generate_invoice_pdf(inv))
        # An invoice given its own type keeps it.
        inv.event_type = "corporate"
        inv.save()
        self.api.patch(url, {"event_type": "party"}, format="json")
        inv.refresh_from_db()
        self.assertEqual(inv.event_type, "corporate")
