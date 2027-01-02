"""Store requests become bookings in steps (inventory/store_flow.py).

Follows the tester's checklist from the 29 Dec 2026 developer pack: a
request makes no invoice and isn't counted; accepting holds the items;
agreeing makes one correct invoice and counts once; declined, expired and
cancelled ones never count.
"""

from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from inventory import store_flow
from inventory.models import Booking, OrganizationBookingSettings, ProductUnit
from inventory.tests import KitTestCase
from notification.models import Notification
from payment.models import Invoice, Payment

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


@mock.patch("notification.services.EmailService.send", return_value=True)
class StoreFlowTests(KitTestCase):
    def setUp(self):
        super().setUp()
        self.org.timezone = "Africa/Lagos"
        self.org.save()
        OrganizationBookingSettings.objects.create(
            organization=self.org, available_days=DAYS, deposit_percent=50
        )
        self.plates = ProductUnit.objects.create(
            product=self.product,
            unit_type="bulk",
            quantity=200,
            rental_price=Decimal("500"),
            unit="per_day",
        )
        self.guest = APIClient()
        start = (timezone.now() + timedelta(days=12)).replace(
            hour=9, minute=0, second=0, microsecond=0
        )
        self.start, self.end = start, start + timedelta(days=2, hours=9)

    def send_request(self, qty=10, email="ada@example.com", phone="08012345678"):
        res = self.guest.post(
            f"/api/public/organizations/{self.org.id}/booking-requests/",
            {
                "contact_name": "Ada Obi",
                "contact_phone": phone,
                "email": email,
                "setup_date": self.start.isoformat(),
                "set_down_date": self.end.isoformat(),
                "items": [{"product_unit_id": self.plates.pk, "quantity_booked": qty}],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        return Booking.objects.get(pk=res.data["booking_id"])

    def revenue_invoices(self):
        return Invoice.objects.filter(organization=self.org).exclude(status="cancelled")

    def test_request_makes_no_invoice_and_alerts_owner(self, _send):
        booking = self.send_request()
        self.assertEqual(booking.status, "request")
        self.assertEqual(booking.source, "store")
        self.assertEqual(booking.total_amount, Decimal("15000"))  # 10 x 500 x 3
        self.assertIsNotNone(booking.pickup_date)  # S13
        self.assertIsNone(booking.counted_at)
        self.assertFalse(self.revenue_invoices().exists())
        self.assertGreaterEqual(len(booking.public_token), 40)
        self.assertTrue(Notification.objects.filter(user=self.user).exists())  # S15
        # Nothing is held yet.
        self.assertEqual(self.product.get_availability(self.start, self.end), 200)

    def test_accept_holds_items_then_agree_makes_one_correct_invoice(self, _send):
        booking = self.send_request()
        res = self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "accepted")
        self.assertEqual(self.product.get_availability(self.start, self.end), 190)
        self.assertFalse(self.revenue_invoices().exists())

        page = self.guest.get(f"/api/public/b/{booking.public_token}/")
        self.assertTrue(page.data["can_agree"])
        res = self.guest.post(
            f"/api/public/b/{booking.public_token}/agree/",
            {"name": "Ada Obi", "agree": True},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "reserved")
        self.assertIsNotNone(booking.counted_at)
        invoices = list(self.revenue_invoices())
        self.assertEqual(len(invoices), 1)
        self.assertEqual(invoices[0].total_amount, Decimal("15000"))  # S12
        line = invoices[0].line_items.get()
        self.assertEqual(line.quantity, 10)
        self.assertEqual(booking.deposit_due, Decimal("7500"))

        # The deposit comes in: booked.
        Payment.objects.create(
            organization=self.org,
            booking=booking,
            invoice_record=invoices[0],
            amount=Decimal("7500"),
            status="completed",
        )
        booking.refresh_from_db()
        self.assertEqual(booking.status, "confirmed")

    def test_accept_refused_when_items_taken(self, _send):
        first = self.send_request(qty=150)
        second = self.send_request(qty=100, email="bo@example.com", phone="0809999")
        self.assertEqual(
            self.api.post(f"/api/inventory/bookings/{first.pk}/accept/").status_code,
            200,
        )
        res = self.api.post(f"/api/inventory/bookings/{second.pk}/accept/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("already taken", res.data["error"])

    def test_decline_shows_reason_and_never_counts(self, _send):
        booking = self.send_request()
        self.api.post(
            f"/api/inventory/bookings/{booking.pk}/decline/",
            {"reason": "Not available that day"},
            format="json",
        )
        page = self.guest.get(f"/api/public/b/{booking.public_token}/")
        self.assertEqual(page.data["status"], "declined")
        self.assertIn("Not available that day", page.data["next_step"])
        booking.refresh_from_db()
        self.assertIsNone(booking.counted_at)

    def test_unanswered_request_expires_and_owner_can_accept_late(self, _send):
        booking = self.send_request()
        Booking.objects.filter(pk=booking.pk).update(
            respond_by=timezone.now() - timedelta(minutes=1)
        )
        store_flow.sweep(self.org)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "expired")
        self.assertEqual(booking.expired_from, "request")
        page = self.guest.get(f"/api/public/b/{booking.public_token}/")
        self.assertTrue(page.data["can_no_longer_need"])
        res = self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "accepted")

    def test_offer_expires_releases_items_and_late_agree_works(self, _send):
        booking = self.send_request()
        self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        Booking.objects.filter(pk=booking.pk).update(
            respond_by=timezone.now() - timedelta(minutes=1)
        )
        store_flow.sweep(self.org)
        self.assertEqual(self.product.get_availability(self.start, self.end), 200)
        res = self.guest.post(
            f"/api/public/b/{booking.public_token}/agree/",
            {"name": "Ada Obi", "agree": True},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "reserved")

    def test_price_change_after_agreeing_asks_again(self, _send):
        booking = self.send_request()
        self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        self.guest.post(
            f"/api/public/b/{booking.public_token}/agree/",
            {"name": "Ada Obi", "agree": True},
            format="json",
        )
        res = self.api.patch(
            f"/api/inventory/bookings/{booking.pk}/",
            {"discount_amount": "1000"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "accepted")

    def test_customer_cancel_needs_phone_digits_and_refund_rules(self, _send):
        booking = self.send_request()
        self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        self.guest.post(
            f"/api/public/b/{booking.public_token}/agree/",
            {"name": "Ada Obi", "agree": True},
            format="json",
        )
        invoice = self.revenue_invoices().get()
        Payment.objects.create(
            organization=self.org,
            booking=booking,
            invoice_record=invoice,
            amount=Decimal("7500"),
            status="completed",
        )
        url = f"/api/public/b/{booking.public_token}/cancel/"
        bad = self.guest.post(url, {"phone_last4": "1111"}, format="json")
        self.assertEqual(bad.status_code, 400)
        # 12 days ahead, free cancellation is 7 days: full refund.
        res = self.guest.post(
            url, {"phone_last4": "5678", "reason": "My plans changed"}, format="json"
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["cancellation"]["refund_state"], "due")
        self.assertEqual(res.data["cancellation"]["refund_due"], "7500.00")

    def test_late_cancel_is_settled_and_capped_at_deposit(self, _send):
        booking = self.send_request()
        self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        self.guest.post(
            f"/api/public/b/{booking.public_token}/agree/",
            {"name": "Ada Obi", "agree": True},
            format="json",
        )
        invoice = self.revenue_invoices().get()
        Payment.objects.create(
            organization=self.org,
            booking=booking,
            invoice_record=invoice,
            amount=Decimal("10000"),
            status="completed",
        )
        booking.refresh_from_db()
        with mock.patch(
            "inventory.store_flow.timezone.now",
            return_value=self.start - timedelta(days=2),
        ):
            store_flow.cancel(booking, "customer", "My plans changed")
        booking.refresh_from_db()
        self.assertEqual(booking.refund_state, "settling")
        res = self.api.post(
            f"/api/inventory/bookings/{booking.pk}/settle/",
            {"costs": [{"label": "Van hire", "amount": "20000"}]},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        # Kept at most the deposit (7,500 of 10,000 paid).
        self.assertEqual(booking.refund_due, Decimal("2500"))

        # Fix list 7: once the refund is paid only the kept part counts, as
        # revenue and as cash collected.
        res = self.api.post(f"/api/inventory/bookings/{booking.pk}/refund-paid/")
        self.assertEqual(res.status_code, 200, res.data)
        from analytics.views import money_totals
        from reports.builders import year_period

        totals = money_totals(self.org, year_period(self.org, self.start.year))
        now_totals = money_totals(self.org, year_period(self.org, timezone.now().year))
        if self.start.year == timezone.now().year:
            self.assertEqual(totals["revenue"], Decimal("7500"))
            self.assertEqual(totals["collected"], Decimal("7500"))
        else:
            self.assertEqual(totals["revenue"] + now_totals["revenue"], Decimal("7500"))

    def test_free_booking_limit_counts_only_agreed(self, _send):
        for i in range(3):
            self.send_request(email=f"c{i}@example.com", phone=f"0801000000{i}")
        usage = (
            Booking.objects.filter(organization=self.org, counted_at__isnull=False)
        ).count()
        self.assertEqual(usage, 0)

    def test_link_is_never_shown_on_resend(self, _send):
        booking = self.send_request()
        res = self.guest.post(
            f"/api/public/organizations/{self.org.id}/resend-link/",
            {"email": "ada@example.com"},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        self.assertNotIn(booking.public_token, str(res.data))

    def test_owner_cannot_skip_customer_agreement(self, _send):
        booking = self.send_request()
        res = self.api.patch(
            f"/api/inventory/bookings/{booking.pk}/",
            {"status": "confirmed"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_store_never_shows_cost_prices(self, _send):
        res = self.guest.get(f"/api/public/organizations/{self.org.id}/products/")
        self.assertNotIn("cost_price", str(res.data))

    @override_settings(BOOKING_AGREEMENT_ENABLED=True)
    def test_agreement_needs_both_ticks_when_switched_on(self, _send):
        booking = self.send_request()
        self.api.post(f"/api/inventory/bookings/{booking.pk}/accept/")
        url = f"/api/public/b/{booking.public_token}/agree/"
        res = self.guest.post(url, {"name": "Ada Obi", "agree": True}, format="json")
        self.assertEqual(res.status_code, 400)
        res = self.guest.post(
            url, {"name": "Ada Obi", "agree": True, "read_rules": True}, format="json"
        )
        self.assertEqual(res.status_code, 200, res.data)
        booking.refresh_from_db()
        self.assertTrue(booking.agreement["wording"]["money_rules"])


class TimeLimitTests(KitTestCase):
    def setUp(self):
        super().setUp()
        self.org.timezone = "Africa/Lagos"
        self.org.save()

    def booking(self, start_in):
        return Booking(
            organization=self.org,
            client=self.customer,
            pickup_date=timezone.now() + start_in,
        )

    def test_never_ends_at_night(self):
        from zoneinfo import ZoneInfo

        lagos = ZoneInfo("Africa/Lagos")
        night = timezone.datetime(2027, 1, 10, 22, 0, tzinfo=lagos)
        b = self.booking(timedelta(days=20))
        b.pickup_date = night + timedelta(days=20)
        end = store_flow.deadline(b, "owner", night)
        self.assertEqual(timezone.localtime(end, lagos).hour, 8)

    def test_short_notice_is_four_hours(self):
        from zoneinfo import ZoneInfo

        lagos = ZoneInfo("Africa/Lagos")
        morning = timezone.datetime(2027, 1, 10, 9, 0, tzinfo=lagos)
        b = self.booking(timedelta(days=1))
        b.pickup_date = morning + timedelta(days=1)
        end = store_flow.deadline(b, "owner", morning)
        self.assertEqual(end - morning, timedelta(hours=4))
