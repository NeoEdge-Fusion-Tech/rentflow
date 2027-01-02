"""Fix list 2, 4, 5, 6 and 24: Paid to, part paid now, per-expense split,
required dates, a project's client, end before start."""

from datetime import date, timedelta
from decimal import Decimal

from events.models import Event, ExpenseLineItem
from users.models import Client, Vendor

from .tests import PayablesTestCase


class ExpenseFixListTests(PayablesTestCase):
    def post_event(self, **data):
        return self.api(self.admin).post(
            "/api/events/expenses/",
            {"event": self.event.pk, "date": "2026-06-01", **data},
            format="json",
        )

    def test_paid_to_alone_is_enough_and_sets_the_type(self):
        res = self.post_event(vendor=self.vendor.pk, amount="3000")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["expense_type"], "vendor")
        self.assertEqual(res.data["name"], "Lighting")
        res = self.post_event(name="Fuel", amount="500")
        self.assertEqual(res.data["expense_type"], "item")
        res = self.post_event(amount="500")
        self.assertEqual(res.status_code, 400)
        self.assertIn("name", res.data)

    def test_own_words_are_kept_with_a_vendor(self):
        res = self.post_event(vendor=self.vendor.pk, name="Stage lights", amount="1")
        self.assertEqual(res.data["name"], "Stage lights")

    def test_vendor_service_is_optional(self):
        res = self.api(self.admin).post(
            "/api/users/vendors/", {"business_name": "Musa (driver)"}, format="json"
        )
        self.assertEqual(res.status_code, 201, res.data)

    def test_not_yet_paid_is_owed_to_paid_to(self):
        res = self.post_event(
            vendor=self.vendor.pk, amount="4000", funding_source="on_credit"
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["creditor_kind"], "vendor")
        self.assertEqual(res.data["amount_outstanding"], "4000.00")

    def test_part_paid_now_owes_the_rest(self):
        self.vendor.before_event_payment_percentage = Decimal("60")
        self.vendor.save()
        self.event.start_date = date.today() + timedelta(days=5)
        self.event.save()
        res = self.post_event(
            vendor=self.vendor.pk,
            amount="10000",
            funding_source="company",
            paid_now="6000",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["amount_outstanding"], "4000.00")
        summary = self.api(self.admin).get("/api/payables/summary/").json()
        self.assertEqual(summary["outstanding"], "4000.00")
        self.assertEqual(summary["owed_to_vendors"], "4000.00")
        ledger = (
            self.api(self.admin)
            .get(f"/api/payables/creditors/{res.data['creditor']}/")
            .json()
        )
        row = ledger["debts"][0]
        self.assertEqual(row["amount"], "4000.00")
        self.assertEqual(row["full_amount"], "10000.00")
        # Paid now covers the before-the-event part.
        self.assertEqual(row["schedule"][0]["outstanding"], "0.00")
        self.assertEqual(row["schedule"][1]["outstanding"], "4000.00")
        # Profit still counts the full cost.
        ev = self.api(self.admin).get(f"/api/events/events/{self.event.pk}/").json()
        self.assertEqual(Decimal(str(ev["total_expenses"])), Decimal("10000"))

    def test_paid_now_in_full_is_company_funds(self):
        res = self.post_event(
            vendor=self.vendor.pk,
            amount="500",
            funding_source="company",
            paid_now="500",
        )
        self.assertIsNone(res.data["paid_now"])
        self.assertIsNone(res.data["creditor"])

    def test_paid_now_needs_paid_to(self):
        res = self.post_event(
            name="Fuel", amount="500", funding_source="company", paid_now="100"
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("paid_now", res.data)

    def test_split_for_this_expense_only(self):
        self.vendor.before_event_payment_percentage = Decimal("60")
        self.vendor.save()
        res = self.post_event(
            vendor=self.vendor.pk, amount="1000", before_event_percentage_set="25"
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["before_event_amount"], "250.00")
        self.assertEqual(res.data["after_event_amount"], "750.00")
        other = self.post_event(vendor=self.vendor.pk, amount="1000").data
        self.assertEqual(other["before_event_amount"], "600.00")
        bad = self.post_event(
            vendor=self.vendor.pk, amount="1", before_event_percentage_set="120"
        )
        self.assertEqual(bad.status_code, 400)

    def test_date_is_required_and_cannot_be_cleared(self):
        res = self.api(self.admin).post(
            "/api/events/expenses/",
            {"event": self.event.pk, "name": "Fuel", "amount": "1"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("date", res.data)
        res = self.api(self.admin).post(
            "/api/payment/general-expenses/",
            {"name": "Fuel", "amount": "1"},
            format="json",
        )
        self.assertIn("date", res.data)
        exp = self.post_event(name="Fuel", amount="1").data
        res = self.api(self.admin).patch(
            f"/api/events/expenses/{exp['expense_id']}/", {"date": None}, format="json"
        )
        self.assertEqual(res.status_code, 400)

    def test_default_date_is_the_end_of_a_finished_project(self):
        self.event.end_date = date(2026, 3, 10)
        self.assertEqual(self.event.default_expense_date(), date(2026, 3, 10))
        self.event.end_date = date.today() + timedelta(days=3)
        self.assertEqual(self.event.default_expense_date(), date.today())

    def test_dashboard_counts_undated_expenses(self):
        ExpenseLineItem.objects.create(
            event=self.event, organization=self.org, expense_type="item", name="Old"
        )
        data = self.api(self.admin).get("/api/events/dashboard-stats/").json()
        self.assertEqual(data["undated_expenses"], 1)


class ProjectFixListTests(PayablesTestCase):
    def test_client_name_and_end_before_start(self):
        person = Client.objects.create(
            organization=self.org, first_name="Ada", last_name="Obi"
        )
        res = self.api(self.admin).post(
            "/api/events/events/",
            {"name": "Party", "client": person.pk},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["client_name"], "Ada Obi")
        res = self.api(self.admin).post(
            "/api/events/events/",
            {"name": "Bad", "start_date": "2026-05-10", "end_date": "2026-05-01"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("end_date", res.data)

    def test_client_from_linked_invoice(self):
        from payment.models import Invoice

        biz = Client.objects.create(
            organization=self.org, client_type="business", business_name="Acme"
        )
        inv = Invoice.objects.create(
            organization=self.org, client=biz, total_amount=100
        )
        res = self.api(self.admin).post(
            "/api/events/events/", {"name": "Gig", "invoices": [inv.pk]}, format="json"
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(Event.objects.get(pk=res.data["event_id"]).client_id, biz.pk)
        self.assertEqual(res.data["client_name"], "Acme")


class VendorNames(PayablesTestCase):
    def test_vendor_list_still_works_without_service(self):
        Vendor.objects.create(organization=self.org, business_name="Loader Sam")
        res = self.api(self.admin).get("/api/users/vendors/")
        self.assertEqual(res.status_code, 200)


class VendorPaidSoFarTests(PayablesTestCase):
    def test_paid_so_far_counts_company_paid_and_pay_backs(self):
        api = self.api(self.admin)

        def post(**data):
            res = api.post(
                "/api/events/expenses/",
                {"event": self.event.pk, "vendor": self.vendor.pk, **data},
                format="json",
            )
            self.assertEqual(res.status_code, 201, res.data)
            return res.data

        post(amount="1000", date="2026-02-01")
        part = post(amount="5000", date="2026-03-01", paid_now="2000")
        api.post(
            "/api/payables/repayments/",
            {
                "creditor": part["creditor"],
                "amount": "1000",
                "date": "2026-04-01",
            },
            format="json",
        )
        data = api.get(f"/api/users/vendors/{self.vendor.pk}/history/").json()
        self.assertEqual(Decimal(data["paid"]), Decimal("4000"))
        self.assertEqual(Decimal(data["owed"]), Decimal("2000"))
        self.assertEqual(len(data["payments"]), 3)
        march = api.get(
            f"/api/users/vendors/{self.vendor.pk}/history/"
            "?start=2026-03-01&end=2026-03-31"
        ).json()
        self.assertEqual(Decimal(march["paid"]), Decimal("2000"))
