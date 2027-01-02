from datetime import date, datetime, timezone as dt_tz
from decimal import Decimal
from unittest import mock

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from events.models import Event, ExpenseLineItem
from inventory.models import Booking, BookingItem, Product, ProductCategory, ProductUnit
from notification.models import Notification
from payment.models import GeneralExpense, Invoice, Payment
from users.models import (
    Client,
    GlobalConfig,
    Organization,
    OrganizationMembership,
    Role,
    SubscriptionPlan,
    User,
)

from .builders import build_financial_report, build_inventory_report
from .models import AnnualReport, AnnualReportRun
from .services import ensure_annual_reports, maybe_generate_due_reports

NOW = datetime(2027, 1, 1, 9, 0, tzinfo=dt_tz.utc)  # report time for 2026


def at(y, m, d):
    return datetime(y, m, d, 12, 0, tzinfo=dt_tz.utc)


class AnnualReportTestBase(TestCase):
    def setUp(self):
        SubscriptionPlan.objects.update_or_create(
            name="Free", defaults={"is_free": True, "has_inventory": True}
        )
        self.org = Organization.objects.create(name="Acme Events", email="a@x.com")
        Organization.objects.filter(pk=self.org.pk).update(created_at=at(2025, 3, 1))
        self.org.refresh_from_db()
        self.admin = User.objects.create(
            username="owner",
            email="owner@example.com",
            organization=self.org,
            role="admin",
            first_name="Ada",
            email_verified=True,
        )
        self.client_rec = Client.objects.create(
            organization=self.org, business_name="Big Client"
        )

    def seed_money(self):
        Invoice.objects.create(
            organization=self.org,
            client=self.client_rec,
            invoice_number="INV-1",
            issue_date=at(2026, 3, 10),
            status="paid",
            total_amount=Decimal("1000"),
            amount_paid=Decimal("1000"),
        )
        Invoice.objects.create(
            organization=self.org,
            client=self.client_rec,
            invoice_number="INV-2",
            issue_date=at(2026, 11, 5),
            status="partially_paid",
            total_amount=Decimal("500"),
            amount_paid=Decimal("200"),
        )
        # Different year and draft: excluded.
        Invoice.objects.create(
            organization=self.org,
            invoice_number="INV-3",
            issue_date=at(2025, 6, 1),
            status="paid",
            total_amount=Decimal("400"),
        )
        Invoice.objects.create(
            organization=self.org,
            invoice_number="INV-4",
            issue_date=at(2026, 6, 1),
            status="draft",
            total_amount=Decimal("9999"),
        )
        p = Payment.objects.create(
            organization=self.org, amount=Decimal("1200"), status="completed"
        )
        Payment.objects.filter(pk=p.pk).update(payment_date=at(2026, 4, 1))
        event = Event.objects.create(
            organization=self.org, name="Gala", start_date=date(2026, 3, 9)
        )
        ExpenseLineItem.objects.create(
            event=event,
            organization=self.org,
            expense_type="item",
            name="Chairs",
            amount=Decimal("300"),
            date=date(2026, 3, 9),
        )
        GeneralExpense.objects.create(
            organization=self.org,
            expense_type="item",
            name="Rent",
            amount=Decimal("100"),
            date=date(2026, 7, 1),
        )


@mock.patch("django.utils.timezone.now", return_value=NOW)
class FinancialBuilderTests(AnnualReportTestBase):
    def test_totals_monthly_and_comparison(self, _now):
        # Only Payment records count as collected; an invoice saved as paid
        # creates no payment of its own.
        self.seed_money()
        data = build_financial_report(self.org, 2026)
        s = data["summary"]
        self.assertEqual(s["revenue"], 1500.0)
        self.assertEqual(s["collected"], 1200.0)
        self.assertEqual(s["expenses"], 400.0)
        self.assertEqual(s["profit"], 1100.0)
        self.assertEqual(s["invoice_count"], 2)
        self.assertEqual(s["outstanding"], 300.0)
        self.assertEqual(data["previous"]["revenue"], 400.0)
        self.assertEqual(data["changes"]["revenue"], 275.0)
        self.assertEqual(data["monthly"][2]["revenue"], 1000.0)  # March
        self.assertEqual(data["monthly"][2]["expenses"], 300.0)
        self.assertEqual(data["quarterly"][0]["profit"], 700.0)
        self.assertEqual(data["top_clients"][0]["name"], "Big Client")
        self.assertEqual(data["projects"][0]["profit"], -300.0)


class InventoryBuilderTests(AnnualReportTestBase):
    def test_stock_and_rentals(self):
        cat = ProductCategory.objects.create(organization=self.org, name="Booths")
        booth = Product.objects.create(
            organization=self.org, category=cat, name="Booth"
        )
        idle = Product.objects.create(organization=self.org, category=cat, name="Idle")
        ProductUnit.objects.create(
            product=booth, unit_type="bulk", quantity=4, unit_cost_price=Decimal("50")
        )
        ProductUnit.objects.create(
            product=idle, unit_type="bulk", quantity=2, unit_cost_price=Decimal("100")
        )
        b = Booking.objects.create(
            organization=self.org,
            client=self.client_rec,
            booking_title="Wedding",
            pickup_date=at(2026, 5, 2),
            status="returned",
        )
        BookingItem.objects.create(
            booking=b, product=booth, quantity_booked=3, total_price=Decimal("90")
        )
        with mock.patch("django.utils.timezone.now", return_value=NOW):
            data = build_inventory_report(self.org, 2026)
        s = data["summary"]
        self.assertEqual(s["products"], 2)
        self.assertEqual(s["total_quantity"], 6)
        self.assertEqual(s["inventory_value"], 400.0)
        self.assertEqual(s["bookings"], 1)
        self.assertEqual(s["items_rented"], 3)
        self.assertEqual(s["rental_revenue"], 90.0)
        self.assertEqual(data["monthly"][4]["items"], 3)
        self.assertEqual(data["top_by_revenue"][0]["name"], "Booth")
        self.assertEqual([x["name"] for x in data["idle_products"]], ["Idle"])


@mock.patch("django.utils.timezone.now", return_value=NOW)
class GenerationTests(AnnualReportTestBase):
    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_generates_once_notifies_and_emails(self, send, _now):
        self.seed_money()
        reports = ensure_annual_reports(self.org)
        # No inventory at all, so only the financial report is produced.
        self.assertEqual([r.report_type for r in reports], ["financial"])
        self.assertEqual(reports[0].year, 2026)
        self.assertEqual(
            Notification.objects.filter(user=self.admin, organization=self.org).count(),
            1,
        )
        send.assert_called_once()
        args = send.call_args[0]
        self.assertEqual(args[0], "owner@example.com")
        self.assertTrue(args[4][0]["content"].startswith(b"%PDF"))
        run = AnnualReportRun.objects.get(organization=self.org, year=2026)
        self.assertEqual(run.emails_sent, 1)

        # Second call: nothing new, nothing re-sent.
        self.assertEqual(ensure_annual_reports(self.org), [])
        send.assert_called_once()

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_email_toggle_off_still_notifies_on_dashboard(self, send, _now):
        self.seed_money()
        cfg = GlobalConfig.get_settings()
        cfg.annual_report_emails_enabled = False
        cfg.save()
        ensure_annual_reports(self.org)
        send.assert_not_called()
        self.assertEqual(Notification.objects.filter(user=self.admin).count(), 1)

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_staff_without_reports_permission_not_notified(self, send, _now):
        self.seed_money()
        role = Role.objects.create(
            organization=self.org,
            name="Desk",
            permissions={"reports": {"read": False}, "bookings": {"read": True}},
        )
        staff = User.objects.create(
            username="staff",
            email="staff@example.com",
            organization=self.org,
            role="staff",
        )
        OrganizationMembership.objects.create(
            user=staff, organization=self.org, role=role
        )
        ensure_annual_reports(self.org)
        self.assertFalse(Notification.objects.filter(user=staff).exists())
        self.assertEqual(send.call_count, 1)

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_login_hook_skips_org_created_after_year(self, send, _now):
        Organization.objects.filter(pk=self.org.pk).update(created_at=at(2027, 1, 1))
        self.org.refresh_from_db()
        maybe_generate_due_reports(self.org)
        self.assertFalse(AnnualReport.objects.exists())
        self.assertFalse(AnnualReportRun.objects.exists())

    @override_settings(ANNUAL_REPORTS_FIRST_YEAR=2027)
    def test_automatic_runs_skip_years_before_launch(self, _now):
        self.seed_money()
        maybe_generate_due_reports(self.org)
        self.assertFalse(AnnualReport.objects.exists())
        # A manual backfill still works.
        self.assertEqual(len(ensure_annual_reports(self.org, 2026, notify=False)), 1)

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_login_generates_reports_when_cron_missed(self, send, _now):
        self.seed_money()
        self.admin.set_password("pass-1234!")
        self.admin.save()
        res = APIClient().post(
            "/api/users/token/",
            {"username": "owner@example.com", "password": "pass-1234!"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(
            AnnualReport.objects.filter(organization=self.org, year=2026).exists()
        )
        self.assertEqual(
            AnnualReportRun.objects.get(organization=self.org, year=2026).trigger,
            "login",
        )
        send.assert_called_once()
        # Logging in again doesn't regenerate or re-email.
        APIClient().post(
            "/api/users/token/",
            {"username": "owner@example.com", "password": "pass-1234!"},
            format="json",
        )
        send.assert_called_once()

    def test_current_year_cannot_be_generated(self, _now):
        with self.assertRaises(ValueError):
            ensure_annual_reports(self.org, 2027)

    @mock.patch("notification.services.EmailService.send", return_value=True)
    def test_force_rebuilds_without_renotifying(self, send, _now):
        self.seed_money()
        ensure_annual_reports(self.org)
        GeneralExpense.objects.create(
            organization=self.org,
            expense_type="item",
            name="Late",
            amount=Decimal("50"),
            date=date(2026, 12, 31),
        )
        ensure_annual_reports(self.org, 2026, force=True)
        report = AnnualReport.objects.get(
            organization=self.org, report_type="financial"
        )
        self.assertEqual(report.data["summary"]["expenses"], 450.0)
        send.assert_called_once()


@mock.patch("django.utils.timezone.now", return_value=NOW)
@mock.patch("notification.services.EmailService.send", return_value=True)
class ApiTests(AnnualReportTestBase):
    def setUp(self):
        super().setUp()
        self.api = APIClient()
        self.api.force_authenticate(self.admin)

    def make_reports(self):
        self.seed_money()
        with mock.patch("django.utils.timezone.now", return_value=NOW):
            ensure_annual_reports(self.org, notify=False)
            AnnualReport.objects.create(
                organization=self.org,
                year=2025,
                report_type="inventory",
                data={"summary": {"products": 1}},
            )

    def test_list_filters_and_years(self, *_):
        self.make_reports()
        res = self.api.get("/api/reports/annual/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 2)
        res = self.api.get(
            "/api/reports/annual/", {"year": 2026, "report_type": "financial"}
        )
        self.assertEqual([r["title"] for r in res.data], ["2026 Financial report"])
        self.assertEqual(res.data[0]["headline"]["revenue"], 1500.0)
        res = self.api.get("/api/reports/annual/years/")
        self.assertEqual(res.data["years"], [2026, 2025])

    def test_open_marks_viewed_and_unseen_shrinks(self, *_):
        self.make_reports()
        self.assertEqual(len(self.api.get("/api/reports/annual/unseen/").data), 2)
        report = AnnualReport.objects.get(year=2026)
        res = self.api.get(f"/api/reports/annual/{report.pk}/")
        self.assertEqual(res.data["data"]["summary"]["revenue"], 1500.0)
        self.assertEqual(len(self.api.get("/api/reports/annual/unseen/").data), 1)
        self.api.post("/api/reports/annual/mark_viewed/", {"year": 2025}, format="json")
        self.assertEqual(self.api.get("/api/reports/annual/unseen/").data, [])

    def test_custom_periods(self, *_):
        self.seed_money()
        url = "/api/reports/annual/now/"

        def get(**q):
            return self.api.get(url, {"as": "json", **q})

        # A quarter: months, one quarter row, compared with the quarter before.
        res = get(start="2026-01-01", end="2026-03-31")
        self.assertEqual(res.status_code, 200, res.data)
        d = res.data["data"]
        self.assertEqual(res.data["title"], "Q1 2026 Financial report")
        self.assertEqual(d["previous_label"], "Q4 2025")
        self.assertEqual(d["summary"]["revenue"], 1000.0)
        self.assertEqual([m["label"] for m in d["monthly"]], ["Jan", "Feb", "Mar"])
        self.assertEqual(len(d["quarterly"]), 1)

        # A month is broken into days.
        d = get(start="2026-03-01", end="2026-03-31").data["data"]
        self.assertEqual(d["period_label"], "March 2026")
        self.assertEqual(d["breakdown"], "day")
        self.assertEqual(len(d["monthly"]), 31)
        self.assertEqual(d["monthly"][9]["revenue"], 1000.0)
        self.assertEqual(d["quarterly"], [])

        # One day, and a range of dates.
        d = get(start="2026-03-10").data["data"]
        self.assertEqual(d["period_label"], "10 Mar 2026")
        self.assertEqual(d["summary"]["revenue"], 1000.0)
        d = get(start="2026-03-11", end="2026-11-30").data["data"]
        self.assertEqual(d["period_label"], "11 Mar – 30 Nov 2026")
        self.assertEqual(d["summary"]["revenue"], 500.0)
        self.assertEqual(d["breakdown"], "month")

        # Inventory works the same way, and both come as a PDF.
        d = get(start="2026-03-01", end="2026-03-31", report_type="inventory")
        self.assertEqual(d.status_code, 200)
        res = self.api.get(url, {"start": "2026-03-01", "end": "2026-03-31"})
        self.assertTrue(res.content.startswith(b"%PDF"))
        self.assertIn("March-2026", res["Content-Disposition"])
        res = self.api.get(
            url,
            {"start": "2026-03-01", "report_type": "inventory", "end": "2026-03-05"},
        )
        self.assertTrue(res.content.startswith(b"%PDF"))

        # Bad periods.
        self.assertEqual(get(start="2026-03-10", end="2026-03-01").status_code, 400)
        self.assertEqual(get(start="2099-01-01").status_code, 400)
        self.assertEqual(get(start="nope").status_code, 400)

    def test_pdf_download(self, *_):
        self.make_reports()
        report = AnnualReport.objects.get(year=2026)
        res = self.api.get(f"/api/reports/annual/{report.pk}/pdf/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Content-Type"], "application/pdf")
        self.assertTrue(res.content.startswith(b"%PDF"))

    def test_other_org_and_unpermitted_staff_blocked(self, *_):
        self.make_reports()
        other = Organization.objects.create(name="Other")
        outsider = User.objects.create(
            username="x", email="x@example.com", organization=other, role="admin"
        )
        self.api.force_authenticate(outsider)
        self.assertEqual(self.api.get("/api/reports/annual/").data, [])
        report = AnnualReport.objects.get(year=2026)
        self.assertEqual(
            self.api.get(f"/api/reports/annual/{report.pk}/").status_code, 404
        )

        staff = User.objects.create(
            username="s", email="s@example.com", organization=self.org, role="staff"
        )
        self.api.force_authenticate(staff)
        self.assertEqual(self.api.get("/api/reports/annual/").status_code, 403)

    @override_settings(CRON_SECRET="s3cret")
    def test_cron_requires_secret(self, *_):
        self.seed_money()
        self.assertEqual(self.api.get("/api/reports/cron/annual/").status_code, 401)
        anon = APIClient()
        res = anon.get("/api/reports/cron/annual/", HTTP_AUTHORIZATION="Bearer s3cret")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["processed"], 1)
        self.assertTrue(
            AnnualReport.objects.filter(organization=self.org, year=2026).exists()
        )

    def test_global_config_exposes_toggle(self, *_):
        root = User.objects.create(
            username="root", email="r@example.com", is_superuser=True, is_staff=True
        )
        self.api.force_authenticate(root)
        res = self.api.put(
            "/api/users/global-config/",
            {"annual_report_emails_enabled": False},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.data["annual_report_emails_enabled"])
        self.assertFalse(GlobalConfig.get_settings().annual_report_emails_enabled)


@mock.patch("django.utils.timezone.now", return_value=NOW)
@mock.patch("notification.services.EmailService.send", return_value=True)
class DashboardNotificationTests(AnnualReportTestBase):
    def setUp(self):
        super().setUp()
        self.api = APIClient()
        self.api.force_authenticate(self.admin)

    def test_dashboard_check_generates_and_shows_unseen(self, *_):
        # Cron never ran and the user didn't log in (remember-me session):
        # the dashboard's unseen request still produces and shows them.
        self.seed_money()
        res = self.api.get("/api/reports/annual/unseen/")
        self.assertEqual([r["title"] for r in res.data], ["2026 Financial report"])
        notif = self.api.get("/api/notification/notifications/").data
        notif = notif["results"] if isinstance(notif, dict) else notif
        self.assertEqual(notif[0]["link"], "/reports?year=2026")
        self.assertFalse(notif[0]["is_read"])

    def test_opening_all_reports_clears_bell_notification(self, *_):
        self.seed_money()
        self.api.get("/api/reports/annual/unseen/")
        report = AnnualReport.objects.get(organization=self.org, year=2026)
        self.api.get(f"/api/reports/annual/{report.pk}/")
        self.assertTrue(
            Notification.objects.get(user=self.admin, link="/reports?year=2026").is_read
        )
        self.assertEqual(self.api.get("/api/reports/annual/unseen/").data, [])

    def test_dismissing_banner_clears_bell_notification(self, *_):
        self.seed_money()
        self.api.get("/api/reports/annual/unseen/")
        self.api.post("/api/reports/annual/mark_viewed/", {"year": 2026}, format="json")
        self.assertTrue(
            Notification.objects.get(user=self.admin, link="/reports?year=2026").is_read
        )

    def test_waits_for_generation_in_progress(self, *_):
        self.seed_money()
        run = AnnualReportRun.objects.create(organization=self.org, year=2026)
        from . import services

        def finish(*a, **k):  # the other request finishes while we wait
            AnnualReportRun.objects.filter(pk=run.pk).update(completed_at=NOW)

        with mock.patch.object(services.time, "sleep", side_effect=finish) as sleep:
            services.maybe_generate_due_reports(self.org, wait=True)
        sleep.assert_called_once()
