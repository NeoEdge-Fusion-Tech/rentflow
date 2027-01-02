"""Stage 7 of the 30 Dec 2026 plan, second part: pay-by dates (22), the
vendor's before/after split (50), vendor profiles (51), expense categories
(74), tasks (79), the bell (78), plan limits (81), credit notes, reports
on request (33/34) and the closed client portal."""

from datetime import date, timedelta
from decimal import Decimal

from django.core.cache import cache
from django.utils import timezone

from events.models import ChecklistTask, Event
from inventory.models import Booking
from notification.alerts import send_due_alerts
from notification.models import Notification
from payables.tests import PayablesTestCase
from payment.models import CreditNote, Invoice, Payment
from users.models import SubscriptionPlan


class Stage7MoneyTests(PayablesTestCase):
    def test_pay_by_date_shows_late_and_due_soon(self):
        cid = self.creditor_for(self.staff)
        late = (date.today() - timedelta(days=3)).isoformat()
        soon = (date.today() + timedelta(days=2)).isoformat()
        self.general_expense(
            self.admin,
            "4000",
            funding_source="paid_by_other",
            creditor=cid,
            pay_by=late,
        )
        self.general_expense(
            self.admin,
            "1000",
            funding_source="paid_by_other",
            creditor=cid,
            pay_by=soon,
        )
        summary = self.api(self.admin).get("/api/payables/summary/").json()
        self.assertEqual(summary["late_count"], 1)
        self.assertEqual(summary["late_amount"], "4000.00")
        self.assertEqual(summary["due_soon_count"], 1)
        ledger = self.balance(cid)
        late_row = next(d for d in ledger["debts"] if d["amount"] == "4000.00")
        self.assertEqual(late_row["days_late"], 3)

    def test_company_funds_have_no_pay_by(self):
        exp = self.general_expense(
            self.admin, "500", pay_by=(date.today() + timedelta(days=5)).isoformat()
        )
        self.assertIsNone(exp["pay_by"])

    def test_vendor_terms_split_into_before_and_after(self):
        self.vendor.before_event_payment_percentage = Decimal("60")
        self.vendor.save()
        self.event.start_date = date.today() + timedelta(days=10)
        self.event.end_date = date.today() + timedelta(days=11)
        self.event.save()
        cid = (
            self.api(self.admin)
            .post("/api/payables/creditors/choices/", {"name": "Tunde"}, format="json")
            .data["creditor_id"]
        )
        self.event_expense(
            self.admin,
            "10000",
            expense_type="vendor",
            vendor=self.vendor.pk,
            funding_source="on_credit",
            creditor=cid,
        )
        row = self.balance(cid)["debts"][0]
        self.assertEqual(
            [(s["label"], s["amount"]) for s in row["schedule"]],
            [("Before the event", "6000.00"), ("After the event", "4000.00")],
        )
        self.assertEqual(str(row["pay_by"]), self.event.start_date.isoformat())

    def test_vendor_history(self):
        self.event_expense(
            self.admin, "2500", expense_type="vendor", vendor=self.vendor.pk
        )
        data = (
            self.api(self.admin)
            .get(f"/api/users/vendors/{self.vendor.pk}/history/")
            .json()
        )
        self.assertEqual(data["job_count"], 1)
        self.assertEqual(Decimal(data["spent"]), Decimal("2500"))

    def test_expense_categories(self):
        self.general_expense(self.admin, "300", category="fuel")
        self.general_expense(self.admin, "700", category="rent")
        rows = (
            self.api(self.admin)
            .get("/api/payment/general-expenses/by_category/")
            .json()
        )
        self.assertEqual([r["category"] for r in rows], ["rent", "fuel"])
        listed = (
            self.api(self.admin)
            .get("/api/payment/general-expenses/?category=fuel")
            .json()
        )
        listed = listed.get("results", listed)
        self.assertEqual(len(listed), 1)

    def test_task_assignment_and_late_alert(self):
        task = self.api(self.admin).post(
            "/api/events/checklist-tasks/",
            {
                "event": self.event.pk,
                "checklist_type": "pre_event",
                "name": "Book the van",
                "assigned_to": self.staff.pk,
                "due_date": (timezone.now() - timedelta(hours=2)).isoformat(),
            },
            format="json",
        )
        self.assertEqual(task.status_code, 201, task.data)
        self.assertTrue(task.data["is_late"])
        self.assertEqual(task.data["assigned_to_name"], "Ade")
        send_due_alerts(self.org)
        send_due_alerts(self.org)  # no repeats
        titles = list(
            Notification.objects.filter(user=self.staff).values_list("title", flat=True)
        )
        self.assertEqual(
            sorted(titles), ["A task of yours is late", "A task was given to you"]
        )

    def test_bell_gets_late_returns_and_overdue_invoices(self):
        from users.models import Client

        Booking.objects.create(
            organization=self.org,
            client=Client.objects.create(organization=self.org, first_name="Bisi"),
            status="picked_up",
            pickup_date=timezone.now() - timedelta(days=5),
            return_date=timezone.now() - timedelta(days=1),
        )
        Invoice.objects.create(
            organization=self.org,
            status="issued",
            total_amount=Decimal("5000"),
            due_date=date.today() - timedelta(days=2),
        )
        cache.clear()
        res = self.api(self.admin).get("/api/notification/notifications/")
        self.assertEqual(res.status_code, 200)
        titles = list(
            Notification.objects.filter(user=self.admin).values_list("title", flat=True)
        )
        self.assertTrue(any("late back" in t for t in titles), titles)
        self.assertTrue(any("overdue" in t for t in titles), titles)

    def test_plan_without_projects_cant_add_them(self):
        SubscriptionPlan.objects.update_or_create(
            name="Free", defaults={"is_free": True, "has_projects": False}
        )
        res = self.api(self.admin).post(
            "/api/events/events/", {"name": "New job"}, format="json"
        )
        self.assertEqual(res.status_code, 403)
        self.assertIn("plan", str(res.data))
        # what's there stays readable
        self.assertEqual(
            self.api(self.admin).get("/api/events/events/").status_code, 200
        )

    def test_credit_note_lowers_revenue_and_shows_refund(self):
        inv = Invoice.objects.create(
            organization=self.org, status="issued", total_amount=Decimal("10000")
        )
        Payment.objects.create(
            organization=self.org,
            invoice_record=inv,
            amount=Decimal("10000"),
            status="completed",
        )
        res = self.api(self.admin).post(
            f"/api/payment/invoices/{inv.pk}/credit_note/",
            {"amount": "2500", "reason": "Lens not supplied"},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        data = res.data["invoice"]
        self.assertEqual(Decimal(data["net_total"]), Decimal("7500"))
        self.assertEqual(Decimal(data["refund_due"]), Decimal("2500"))
        too_much = self.api(self.admin).post(
            f"/api/payment/invoices/{inv.pk}/credit_note/",
            {"amount": "8000", "reason": "x"},
            format="json",
        )
        self.assertEqual(too_much.status_code, 400)

        from analytics.views import Period, billed_revenue

        today = timezone.localdate()
        p = Period(today.replace(day=1), today, timezone.get_current_timezone())
        self.assertEqual(billed_revenue(self.org, p), Decimal("7500"))
        note = CreditNote.objects.get()
        ok = self.api(self.admin).post(
            f"/api/payment/invoices/{inv.pk}/credit_note/{note.pk}/refunded/"
        )
        self.assertEqual(ok.status_code, 200, ok.data)

    def test_report_on_request_and_payables_section(self):
        from reports.builders import build_financial_report

        cid = self.creditor_for(self.staff)
        self.general_expense(
            self.admin, "4000", funding_source="paid_by_other", creditor=cid
        )
        data = build_financial_report(self.org, date.today().year)
        self.assertEqual(data["payables"]["owed_now"], 4000.0)
        res = self.api(self.admin).get(
            f"/api/reports/annual/now/?year={date.today().year}"
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Content-Type"], "application/pdf")
        # The same report as data, to view in the app.
        view = self.api(self.admin).get(
            f"/api/reports/annual/now/?year={date.today().year}&as=json"
        )
        self.assertEqual(view.status_code, 200)
        self.assertTrue(view.data["so_far"])
        self.assertIsNone(view.data["id"])
        self.assertEqual(view.data["data"]["payables"]["owed_now"], 4000.0)
        self.assertIn("summary", view.data["data"])

    def test_client_portal_password_login_is_closed(self):
        res = self.api(self.admin).post(
            f"/api/public/organizations/{self.org.pk}/client/login/",
            {"email": "a@example.com", "password": "x"},
            format="json",
        )
        self.assertIn(res.status_code, (410, 404))

    def test_general_vendor_cost_on_credit_is_owed_to_the_vendor(self):
        exp = self.general_expense(
            self.admin,
            "3000",
            expense_type="vendor",
            vendor=self.vendor.pk,
            funding_source="on_credit",
        )
        from payables.models import Creditor

        owed = Creditor.objects.get(pk=exp["creditor"])
        self.assertEqual(owed.vendor_id, self.vendor.pk)
        history = (
            self.api(self.admin)
            .get(f"/api/users/vendors/{self.vendor.pk}/history/")
            .json()
        )
        self.assertEqual(Decimal(history["owed"]), Decimal("3000"))
        # Someone else named: they are owed instead.
        cid = self.creditor_for(self.staff)
        exp = self.general_expense(
            self.admin,
            "500",
            expense_type="vendor",
            vendor=self.vendor.pk,
            funding_source="on_credit",
            creditor=cid,
        )
        self.assertEqual(exp["creditor"], cid)

    def test_other_currencies_are_kept_apart(self):
        from analytics.views import Period, billed_revenue
        from reports.builders import build_financial_report
        from users.models import Currency

        ngn, _ = Currency.objects.get_or_create(
            code="NGN", defaults={"name": "Naira", "symbol": "₦"}
        )
        usd, _ = Currency.objects.get_or_create(
            code="USD", defaults={"name": "US dollar", "symbol": "$"}
        )
        self.org.currency = ngn
        self.org.save()
        Invoice.objects.create(
            organization=self.org, status="issued", total_amount=Decimal("50000")
        )
        Invoice.objects.create(
            organization=self.org,
            status="issued",
            total_amount=Decimal("50000"),
            currency=ngn,
        )
        dollars = Invoice.objects.create(
            organization=self.org,
            status="issued",
            total_amount=Decimal("300"),
            currency=usd,
        )
        Payment.objects.create(
            organization=self.org,
            invoice_record=dollars,
            amount=Decimal("100"),
            status="completed",
        )
        today = timezone.localdate()
        p = Period(today.replace(day=1), today, timezone.get_current_timezone())
        self.assertEqual(billed_revenue(self.org, p), Decimal("100000"))

        data = build_financial_report(self.org, today.year)
        self.assertEqual(data["summary"]["revenue"], 100000.0)
        self.assertEqual(data["summary"]["collected"], 0.0)
        self.assertEqual(data["summary"]["outstanding"], 100000.0)
        self.assertEqual(
            data["other_currencies"],
            [
                {
                    "code": "USD",
                    "symbol": "$",
                    "invoice_count": 1,
                    "revenue": 300.0,
                    "collected": 100.0,
                    "outstanding": 200.0,
                }
            ],
        )
        res = self.api(self.admin).get("/api/analytics/overview/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["other_currencies"][0]["code"], "USD")
        # Both print, in their own currency.
        pdf = self.api(self.admin).get(f"/api/reports/annual/now/?year={today.year}")
        self.assertEqual(pdf.status_code, 200)


from django.core.files.uploadedfile import SimpleUploadedFile  # noqa: E402
from django.test import override_settings  # noqa: E402

_MEM = {"BACKEND": "django.core.files.storage.InMemoryStorage"}


@override_settings(STORAGES={"default": _MEM, "attachments": _MEM, "staticfiles": _MEM})
class ExpenseProofTests(PayablesTestCase):
    """Proof on an expense: a file up to 500 KB, or a link."""

    def upload(self, exp_id, **data):
        return self.api(self.admin).post(
            "/api/attachments/",
            {"target": "general_expense", "object_id": exp_id, **data},
            format="multipart",
        )

    def test_files_over_500kb_are_refused_and_links_are_kept(self):
        exp = self.general_expense(self.admin, "100")
        eid = exp["general_expense_id"]
        big = SimpleUploadedFile(
            "slip.pdf", b"%PDF" + b"0" * (501 * 1024), content_type="application/pdf"
        )
        res = self.upload(eid, kind="payment_receipt", file=big)
        self.assertEqual(res.status_code, 400)
        self.assertIn("500 KB", str(res.data))
        small = SimpleUploadedFile(
            "slip.pdf", b"%PDF" + b"0" * 1000, content_type="application/pdf"
        )
        self.assertEqual(
            self.upload(eid, kind="payment_receipt", file=small).status_code, 201
        )

        bad = self.upload(eid, kind="client_invoice", link="not a link")
        self.assertEqual(bad.status_code, 400)
        ok = self.upload(
            eid, kind="client_invoice", link="https://drive.example.com/inv/42"
        )
        self.assertEqual(ok.status_code, 201, ok.data)
        self.assertTrue(ok.data["is_link"])
        self.assertEqual(ok.data["url"], "https://drive.example.com/inv/42")
        self.assertEqual(ok.data["original_name"], "drive.example.com")
        listed = (
            self.api(self.admin)
            .get(f"/api/attachments/?target=general_expense&object_id={eid}")
            .json()
        )
        self.assertEqual(len(listed), 2)
        # Deleting a link has no file to remove.
        self.assertEqual(
            self.api(self.admin)
            .delete(f"/api/attachments/{ok.data['id']}/")
            .status_code,
            204,
        )
