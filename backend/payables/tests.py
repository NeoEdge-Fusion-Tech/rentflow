from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from events.models import Event, ExpenseLineItem
from payment.models import GeneralExpense
from users.models import Organization, Vendor

from .models import Creditor, Repayment

User = get_user_model()


class PayablesTestCase(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Org", email="org@example.com")
        self.admin = self.make_user("boss", "admin")
        self.staff = self.make_user("ade", "staff")
        self.event = Event.objects.create(organization=self.org, name="Wedding")
        self.vendor = Vendor.objects.create(
            organization=self.org, business_name="Lights Co", service="Lighting"
        )

    def make_user(self, username, role):
        user = User.objects.create(
            username=username,
            email=f"{username}@example.com",
            first_name=username.title(),
            organization=self.org,
            role=role,
        )
        if role != "admin":
            # A team member who may log expenses and project costs.
            from users.models import OrganizationMembership, Role

            can = {"read": True, "write": True, "delete": False}
            member_role, _ = Role.objects.get_or_create(
                organization=self.org,
                name="expenses clerk",
                defaults={"permissions": {"expenses": can, "projects": can}},
            )
            OrganizationMembership.objects.create(
                user=user, organization=self.org, role=member_role, is_active=True
            )
        return user

    def api(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def creditor_for(self, user):
        res = self.api(self.admin).post(
            "/api/payables/creditors/choices/", {"user": user.pk}, format="json"
        )
        self.assertEqual(res.status_code, 201, res.data)
        return res.data["creditor_id"]

    def general_expense(self, by, amount="1000", **extra):
        res = self.api(by).post(
            "/api/payment/general-expenses/",
            {
                "expense_type": "item",
                "name": "Fuel",
                "amount": amount,
                "date": "2026-06-01",
                **extra,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def event_expense(self, by, amount="1000", **extra):
        res = self.api(by).post(
            "/api/events/expenses/",
            {
                "event": self.event.pk,
                "expense_type": "item",
                "date": "2026-06-01",
                "name": "Chairs",
                "amount": amount,
                "date": "2026-06-01",
                **extra,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def balance(self, creditor_id):
        res = self.api(self.admin).get(f"/api/payables/creditors/{creditor_id}/")
        self.assertEqual(res.status_code, 200, res.data)
        return res.data


class FundingTests(PayablesTestCase):
    def test_company_funded_owes_nobody(self):
        exp = self.general_expense(self.admin)
        self.assertEqual(exp["funding_source"], "company")
        self.assertIsNone(exp["creditor"])
        self.assertIsNone(exp["amount_outstanding"])

    def test_admin_recording_for_member_is_approved_and_owed(self):
        cid = self.creditor_for(self.staff)
        exp = self.general_expense(
            self.admin, "5000", funding_source="paid_by_other", creditor=cid
        )
        self.assertEqual(exp["claim_status"], "approved")
        self.assertEqual(exp["amount_outstanding"], "5000.00")
        self.assertEqual(self.balance(cid)["outstanding"], "5000.00")

    def test_paid_by_other_needs_someone(self):
        res = self.api(self.admin).post(
            "/api/payment/general-expenses/",
            {
                "expense_type": "item",
                "date": "2026-06-01",
                "name": "Fuel",
                "amount": "10",
                "funding_source": "paid_by_other",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("creditor", res.data)

    def test_on_credit_is_owed_to_an_outside_person(self):
        cid = (
            self.api(self.admin)
            .post("/api/payables/creditors/choices/", {"name": "Tunde"}, format="json")
            .data["creditor_id"]
        )
        exp = self.event_expense(
            self.admin, "8000", funding_source="on_credit", creditor=cid
        )
        self.assertEqual(Creditor.objects.get(pk=exp["creditor"]).kind, "other")
        self.assertEqual(exp["amount_outstanding"], "8000.00")
        res = self.api(self.admin).post(
            "/api/events/expenses/",
            {
                "event": self.event.pk,
                "expense_type": "vendor",
                "date": "2026-06-01",
                "vendor": self.vendor.pk,
                "name": "x",
                "amount": "10",
                "funding_source": "on_credit",
            },
            format="json",
        )
        # A vendor's cost on credit is owed to the vendor (issue 49).
        self.assertEqual(res.status_code, 201, res.data)
        owed = Creditor.objects.get(pk=res.data["creditor"])
        self.assertEqual((owed.kind, owed.vendor_id), ("vendor", self.vendor.pk))
        self.assertEqual(res.data["amount_outstanding"], "10.00")
        # An item bought on credit still needs a person named.
        res = self.api(self.admin).post(
            "/api/events/expenses/",
            {
                "event": self.event.pk,
                "expense_type": "item",
                "date": "2026-06-01",
                "name": "x",
                "amount": "10",
                "funding_source": "on_credit",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("creditor", res.data)

    def test_vendor_cannot_be_owed(self):
        cid = (
            self.api(self.admin)
            .post(
                "/api/payables/creditors/choices/",
                {"vendor": self.vendor.pk},
                format="json",
            )
            .data["creditor_id"]
        )
        res = self.api(self.admin).post(
            "/api/payment/general-expenses/",
            {
                "expense_type": "item",
                "date": "2026-06-01",
                "name": "x",
                "amount": "10",
                "funding_source": "paid_by_other",
                "creditor": cid,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_other_orgs_creditor_rejected(self):
        other = Organization.objects.create(name="Other", email="o@example.com")
        theirs = Creditor.objects.create(organization=other, kind="other", name="X")
        res = self.api(self.admin).post(
            "/api/payment/general-expenses/",
            {
                "expense_type": "item",
                "date": "2026-06-01",
                "name": "x",
                "amount": "10",
                "funding_source": "paid_by_other",
                "creditor": theirs.pk,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)


class ApprovalTests(PayablesTestCase):
    def test_member_claim_is_pending_and_not_owed_yet(self):
        cid = self.creditor_for(self.staff)
        exp = self.general_expense(
            self.staff, "3000", funding_source="paid_by_other", creditor=cid
        )
        self.assertEqual(exp["claim_status"], "pending")
        bal = self.balance(cid)
        self.assertEqual(bal["outstanding"], "0.00")
        self.assertEqual(bal["pending"], "3000.00")

    def test_admin_approves_then_it_is_owed(self):
        cid = self.creditor_for(self.staff)
        exp = self.general_expense(
            self.staff, "3000", funding_source="paid_by_other", creditor=cid
        )
        res = self.api(self.admin).post(
            f"/api/payables/claims/general/{exp['general_expense_id']}/approve/"
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self.balance(cid)["outstanding"], "3000.00")

    def test_claimant_cannot_approve_own_claim(self):
        cid = self.creditor_for(self.staff)
        exp = self.general_expense(
            self.staff, "3000", funding_source="paid_by_other", creditor=cid
        )
        res = self.api(self.staff).post(
            f"/api/payables/claims/general/{exp['general_expense_id']}/approve/"
        )
        self.assertEqual(res.status_code, 403)

    def test_sole_admin_own_claim_is_approved(self):
        cid = self.creditor_for(self.admin)
        exp = self.general_expense(
            self.admin, "100", funding_source="paid_by_other", creditor=cid
        )
        self.assertEqual(exp["claim_status"], "approved")

    def test_admin_own_claim_needs_another_admin(self):
        second = self.make_user("second", "admin")
        cid = self.creditor_for(self.admin)
        exp = self.general_expense(
            self.admin, "100", funding_source="paid_by_other", creditor=cid
        )
        self.assertEqual(exp["claim_status"], "pending")
        url = f"/api/payables/claims/general/{exp['general_expense_id']}/approve/"
        self.assertEqual(self.api(self.admin).post(url).status_code, 403)
        self.assertEqual(self.api(second).post(url).status_code, 200)

    def test_reject_needs_reason_and_leaves_pl(self):
        cid = self.creditor_for(self.staff)
        exp = self.event_expense(
            self.staff, "700", funding_source="paid_by_other", creditor=cid
        )
        url = f"/api/payables/claims/event/{exp['expense_id']}/reject/"
        self.assertEqual(self.api(self.admin).post(url).status_code, 400)
        res = self.api(self.admin).post(url, {"note": "No receipt"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["claim_status"], "rejected")
        event = self.api(self.admin).get(f"/api/events/events/{self.event.pk}/")
        self.assertEqual(event.status_code, 200, event.data)
        self.assertEqual(Decimal(str(event.data["total_expenses"])), 0)

    def test_raising_approved_amount_needs_approval_again(self):
        cid = self.creditor_for(self.staff)
        exp = self.general_expense(
            self.admin, "1000", funding_source="paid_by_other", creditor=cid
        )
        url = f"/api/payment/general-expenses/{exp['general_expense_id']}/"
        res = self.api(self.staff).patch(url, {"amount": "800"}, format="json")
        self.assertEqual(res.data["claim_status"], "approved")
        res = self.api(self.staff).patch(url, {"amount": "1200"}, format="json")
        self.assertEqual(res.data["claim_status"], "pending")


class RepaymentTests(PayablesTestCase):
    def setUp(self):
        super().setUp()
        self.cid = self.creditor_for(self.staff)
        old = (date.today() - timedelta(days=40)).isoformat()
        self.first = self.general_expense(
            self.admin,
            "3000",
            funding_source="paid_by_other",
            creditor=self.cid,
            date=old,
        )
        self.second = self.event_expense(
            self.admin,
            "2000",
            funding_source="paid_by_other",
            creditor=self.cid,
            date=date.today().isoformat(),
        )

    def repay(self, amount, **extra):
        return self.api(self.admin).post(
            "/api/payables/repayments/",
            {
                "creditor": self.cid,
                "amount": amount,
                "date": date.today().isoformat(),
                **extra,
            },
            format="json",
        )

    def test_preview_then_oldest_first(self):
        res = self.api(self.admin).get(
            "/api/payables/repayments/preview/",
            {"creditor": self.cid, "amount": "4000"},
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(
            [(a["name"], a["allocate"]) for a in res.data["allocations"]],
            [("Fuel", "3000.00"), ("Chairs", "1000.00")],
        )
        res = self.repay("4000")
        self.assertEqual(res.status_code, 201, res.data)
        bal = self.balance(self.cid)
        self.assertEqual(bal["repaid"], "4000.00")
        self.assertEqual(bal["outstanding"], "1000.00")
        debts = {d["name"]: d for d in bal["debts"]}
        self.assertEqual(debts["Fuel"]["outstanding"], "0.00")
        self.assertEqual(debts["Chairs"]["outstanding"], "1000.00")

    def test_cannot_overpay(self):
        res = self.repay("5000.01")
        self.assertEqual(res.status_code, 400)
        self.assertFalse(Repayment.objects.exists())

    def test_manual_split(self):
        res = self.repay(
            "1500",
            allocations=[
                {
                    "kind": "event",
                    "expense_id": self.second["expense_id"],
                    "amount": "1500",
                }
            ],
        )
        self.assertEqual(res.status_code, 201, res.data)
        debts = {d["name"]: d for d in self.balance(self.cid)["debts"]}
        self.assertEqual(debts["Fuel"]["outstanding"], "3000.00")
        self.assertEqual(debts["Chairs"]["outstanding"], "500.00")

    def test_manual_split_must_add_up(self):
        res = self.repay(
            "1500",
            allocations=[
                {
                    "kind": "event",
                    "expense_id": self.second["expense_id"],
                    "amount": "1000",
                }
            ],
        )
        self.assertEqual(res.status_code, 400)

    def test_undo_repayment(self):
        rid = self.repay("4000").data["repayment_id"]
        res = self.api(self.admin).delete(f"/api/payables/repayments/{rid}/")
        self.assertEqual(res.status_code, 204)
        self.assertEqual(self.balance(self.cid)["outstanding"], "5000.00")

    def test_repaid_expense_is_guarded(self):
        self.repay("1000")
        url = f"/api/payment/general-expenses/{self.first['general_expense_id']}/"
        api = self.api(self.admin)
        self.assertEqual(
            api.patch(url, {"amount": "500"}, format="json").status_code, 400
        )
        self.assertEqual(
            api.patch(url, {"funding_source": "company"}, format="json").status_code,
            400,
        )
        self.assertEqual(api.delete(url).status_code, 400)
        self.assertTrue(
            GeneralExpense.objects.filter(pk=self.first["general_expense_id"]).exists()
        )

    def test_event_with_repaid_expense_cannot_be_deleted(self):
        self.repay("5000")
        res = self.api(self.admin).delete(f"/api/events/events/{self.event.pk}/")
        self.assertEqual(res.status_code, 400, res.data)
        self.assertTrue(
            ExpenseLineItem.objects.filter(pk=self.second["expense_id"]).exists()
        )

    def test_organization_can_still_be_deleted(self):
        self.repay("4000")
        self.org.delete()
        self.assertFalse(Repayment.objects.exists())

    def test_member_sees_only_what_they_are_owed(self):
        self.repay("1000")
        res = self.api(self.staff).get("/api/payables/me/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["outstanding"], "4000.00")
        self.assertEqual(res.data["repaid"], "1000.00")
        self.assertEqual(len(res.data["repayments"]), 1)
        other = self.make_user("bola", "staff")
        self.assertEqual(
            self.api(other).get("/api/payables/me/").data["outstanding"], "0.00"
        )

    def test_staff_without_payments_role_cannot_see_all_balances(self):
        self.assertEqual(
            self.api(self.staff).get("/api/payables/creditors/").status_code, 403
        )
        self.assertEqual(
            self.api(self.staff).get("/api/payables/members/").status_code, 200
        )

    def test_summary_and_aging(self):
        self.repay("1000")
        res = self.api(self.admin).get("/api/payables/summary/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["outstanding"], "4000.00")
        self.assertEqual(res.data["total_owed"], "5000.00")
        self.assertEqual(res.data["total_repaid"], "1000.00")
        self.assertEqual(res.data["repaid_this_month"], "1000.00")
        aging = {a["bucket"]: a["amount"] for a in res.data["aging"]}
        self.assertEqual(aging["0-30"], "2000.00")
        self.assertEqual(aging["31-60"], "2000.00")


class MoneyReceivedTests(PayablesTestCase):
    def setUp(self):
        super().setUp()
        res = self.api(self.admin).post(
            "/api/payables/creditors/choices/", {"name": "Uncle Tunde"}, format="json"
        )
        self.cid = res.data["creditor_id"]

    def receive(self, amount="10000", **extra):
        return self.api(self.admin).post(
            "/api/payables/received/",
            {
                "creditor": self.cid,
                "amount": amount,
                "date": date.today().isoformat(),
                "purpose": "Loan for generator",
                **extra,
            },
            format="json",
        )

    def repay(self, amount, **extra):
        return self.api(self.admin).post(
            "/api/payables/repayments/",
            {
                "creditor": self.cid,
                "amount": amount,
                "date": date.today().isoformat(),
                **extra,
            },
            format="json",
        )

    def test_money_received_is_owed_until_repaid_then_closed(self):
        res = self.receive()
        self.assertEqual(res.status_code, 201, res.data)
        rid = res.data["money_received_id"]
        self.assertEqual(res.data["status"], "open")
        bal = self.balance(self.cid)
        self.assertEqual(bal["outstanding"], "10000.00")
        self.assertFalse(bal["settled"])

        self.assertEqual(self.repay("4000").status_code, 201)
        row = self.api(self.admin).get(f"/api/payables/received/{rid}/").data
        self.assertEqual(
            (row["status"], row["amount_outstanding"]), ("part_paid", "6000.00")
        )

        self.assertEqual(self.repay("6000").status_code, 201)
        bal = self.balance(self.cid)
        self.assertEqual(bal["outstanding"], "0.00")
        self.assertTrue(bal["settled"])
        debt = bal["debts"][0]
        self.assertEqual((debt["kind"], debt["status"]), ("received", "closed"))
        self.assertEqual(debt["closed_on"], date.today())
        self.assertEqual(
            {a["kind"] for r in bal["repayments"] for a in r["allocations"]},
            {"received"},
        )
        self.assertEqual(self.repay("1").status_code, 400)

    def test_not_counted_as_expense_or_income(self):
        self.receive()
        summary = self.api(self.admin).get("/api/payables/summary/").data
        self.assertEqual(summary["owed_for_money_received"], "10000.00")
        self.assertEqual(summary["outstanding"], "10000.00")
        self.assertFalse(GeneralExpense.objects.exists())

    def test_repayment_settles_expenses_and_money_received_oldest_first(self):
        old = (date.today() - timedelta(days=10)).isoformat()
        self.general_expense(
            self.admin,
            "3000",
            funding_source="paid_by_other",
            creditor=self.cid,
            date=old,
        )
        rid = self.receive("2000").data["money_received_id"]
        self.repay("4000")
        debts = {d["kind"]: d for d in self.balance(self.cid)["debts"]}
        self.assertEqual(debts["general"]["status"], "closed")
        self.assertEqual(debts["received"]["status"], "part_paid")
        res = self.repay(
            "1000",
            allocations=[{"kind": "received", "expense_id": rid, "amount": "1000"}],
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertTrue(self.balance(self.cid)["settled"])

    def test_repaid_record_is_guarded(self):
        rid = self.receive().data["money_received_id"]
        self.repay("3000")
        url = f"/api/payables/received/{rid}/"
        api = self.api(self.admin)
        self.assertEqual(
            api.patch(url, {"amount": "2000"}, format="json").status_code, 400
        )
        self.assertEqual(
            api.patch(url, {"amount": "12000"}, format="json").status_code, 200
        )
        self.assertEqual(api.delete(url).status_code, 400)

    def test_unrepaid_record_can_be_deleted(self):
        rid = self.receive().data["money_received_id"]
        self.assertEqual(
            self.api(self.admin).delete(f"/api/payables/received/{rid}/").status_code,
            204,
        )
        self.assertEqual(self.balance(self.cid)["outstanding"], "0.00")

    def test_needs_payments_access(self):
        res = self.api(self.staff).post(
            "/api/payables/received/",
            {"creditor": self.cid, "amount": "100", "date": date.today().isoformat()},
            format="json",
        )
        self.assertEqual(res.status_code, 403)

    def test_rejects_zero_and_other_org_creditor(self):
        self.assertEqual(self.receive("0").status_code, 400)
        other = Organization.objects.create(name="Other", email="o@example.com")
        foreign = Creditor.objects.create(organization=other, kind="other", name="X")
        self.assertEqual(self.receive(creditor=foreign.pk).status_code, 400)


class CreditorListTests(PayablesTestCase):
    def test_deleted_expense_leaves_no_payable(self):
        res = self.api(self.admin).post(
            "/api/payables/creditors/choices/", {"name": "SS"}, format="json"
        )
        cid = res.data["creditor_id"]
        exp = self.general_expense(
            self.admin, "12000", funding_source="paid_by_other", creditor=cid
        )

        def names():
            res = self.api(self.admin).get("/api/payables/creditors/")
            return [r["display_name"] for r in res.data]

        self.assertEqual(names(), ["SS"])
        url = f"/api/payment/general-expenses/{exp['general_expense_id']}/"
        self.assertEqual(self.api(self.admin).delete(url).status_code, 204)
        self.assertEqual(names(), [])
