"""Fix list 1: one place to check items out and in, check in everything at
once, undo, and statuses that follow the stock."""

from inventory.models import Booking, BookingItem, BookingItemUnit
from inventory.tests import KitTestCase


class CheckInFlowTests(KitTestCase):
    def book_more(self, booking, unit, quantity=1):
        item = BookingItem.objects.create(
            booking=booking,
            product=self.product,
            quantity_booked=quantity,
            unit_price=0,
        )
        return BookingItemUnit.objects.create(
            booking_item=item, product_unit=unit, quantity=quantity
        )

    def url(self, booking, what):
        return f"/api/inventory/bookings/{booking.pk}/{what}/"

    def test_handover_statuses_cannot_be_set_by_hand(self):
        unit = self.make_unit("SPK-9")
        booking = self.book(unit).booking_item.booking
        for wanted in ("picked_up", "returned", "returned_incomplete"):
            res = self.api.patch(
                f"/api/inventory/bookings/{booking.pk}/",
                {"status": wanted},
                format="json",
            )
            self.assertEqual(res.status_code, 400, wanted)
            self.assertIn("Check the items out or in", str(res.data))

    def test_check_in_everything_in_good_condition(self):
        chairs = self.make_unit("CHR", unit_type="bulk", quantity=10)
        cam = self.make_unit("CAM-9")
        bu = self.book(chairs, quantity=4)
        booking = bu.booking_item.booking
        self.book_more(booking, cam)
        self.scan(serial_number="CHR", action="pickup", quantity=4)
        self.scan(serial_number="CAM-9", action="pickup")
        booking.refresh_from_db()
        self.assertEqual(booking.status, "picked_up")

        res = self.api.post(self.url(booking, "check-in-all"), {}, format="json")
        self.assertTrue(res.json().get("requires_return_reason"), res.json())
        res = self.api.post(
            self.url(booking, "check-in-all"),
            {"return_reason": "after_use"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "returned")
        chairs.refresh_from_db()
        cam.refresh_from_db()
        self.assertEqual(chairs.quantity_available, 10)
        self.assertEqual(cam.status, "available")
        log = self.api.get(f"/api/inventory/bookings/{booking.pk}/").json()
        self.assertIsNotNone(log["handover"]["last_check_in"])
        self.assertEqual(log["handover"]["problems"], [])

    def test_partial_return_is_return_incomplete(self):
        chairs = self.make_unit("CHR2", unit_type="bulk", quantity=10)
        booking = self.book(chairs, quantity=4).booking_item.booking
        self.scan(serial_number="CHR2", action="pickup", quantity=4)
        self.scan(serial_number="CHR2", action="return", qty_good=2, qty_damaged=0)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "returned_incomplete")

    def test_undo_check_in_then_check_out(self):
        chairs = self.make_unit("CHR3", unit_type="bulk", quantity=10)
        bu = self.book(chairs, quantity=4)
        booking = bu.booking_item.booking
        self.scan(serial_number="CHR3", action="pickup", quantity=4)
        self.scan(
            serial_number="CHR3", action="return", qty_good=2, qty_damaged=1, qty_lost=1
        )
        chairs.refresh_from_db()
        self.assertEqual(chairs.quantity, 9)

        res = self.api.post(self.url(booking, "undo-handover"), {}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        bu.refresh_from_db()
        chairs.refresh_from_db()
        booking.refresh_from_db()
        self.assertEqual(
            (bu.quantity_returned_good, bu.quantity_returned_damaged, bu.quantity_lost),
            (0, 0, 0),
        )
        self.assertEqual(chairs.quantity, 10)
        self.assertEqual(chairs.quantity_damaged, 0)
        self.assertEqual(booking.status, "picked_up")

        res = self.api.post(self.url(booking, "undo-handover"), {}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        bu.refresh_from_db()
        chairs.refresh_from_db()
        booking.refresh_from_db()
        self.assertEqual(bu.quantity_picked_up, 0)
        self.assertEqual(chairs.quantity_available, 10)
        self.assertEqual(booking.status, "confirmed")

        res = self.api.post(self.url(booking, "undo-handover"), {}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_undo_single_lost_check_in(self):
        cam = self.make_unit("CAM-8")
        booking = self.book(cam).booking_item.booking
        self.scan(serial_number="CAM-8", action="pickup")
        self.scan(
            serial_number="CAM-8",
            action="return",
            condition="lost",
            condition_submitted=True,
        )
        self.api.post(self.url(booking, "undo-handover"), {}, format="json")
        cam.refresh_from_db()
        booking.refresh_from_db()
        self.assertEqual(cam.status, "rented")
        self.assertEqual(booking.status, "picked_up")

    def test_old_bookings_marked_returned_need_checking_in(self):
        cam = self.make_unit("CAM-7")
        booking = self.book(cam).booking_item.booking
        self.scan(serial_number="CAM-7", action="pickup")
        Booking.objects.filter(pk=booking.pk).update(status="returned")
        rows = self.api.get("/api/inventory/bookings/?needs_check_in=true").json()
        rows = rows.get("results", rows) if isinstance(rows, dict) else rows
        self.assertEqual([r["booking_id"] for r in rows], [booking.pk])
        self.assertTrue(rows[0]["handover"]["needs_check_in"])


class NamesAndPhoneTests(KitTestCase):
    def test_readable_names_in_delete_log(self):
        from users.models import DeletionLog

        unit = self.make_unit("LOG-1")
        booking = self.book(unit).booking_item.booking
        self.assertEqual(str(booking), f"Booking #{booking.pk}")
        self.assertNotIn("object (", str(self.customer))
        booking.delete()
        log = DeletionLog.objects.filter(kind="booking").latest("pk")
        self.assertNotIn("object (", log.label)

    def test_store_request_needs_a_real_phone(self):
        from rest_framework.test import APIClient

        res = APIClient().post(
            f"/api/public/organizations/{self.org.id}/booking-requests/",
            {"contact_name": "Ada", "contact_phone": "abc", "items": []},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("contact_phone", res.json())
