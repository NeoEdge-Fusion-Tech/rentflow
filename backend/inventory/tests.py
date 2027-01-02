from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from users.models import Client, Organization, SubscriptionPlan

from .models import (
    Booking,
    BookingItem,
    BookingItemUnit,
    HandoverCheck,
    Product,
    ProductCategory,
    ProductUnit,
    UnitAccessory,
)

User = get_user_model()


class KitTestCase(TestCase):
    """An organization, a staff member, a client, and scan helpers."""

    def setUp(self):
        SubscriptionPlan.objects.update_or_create(
            name="Free", defaults={"is_free": True, "has_inventory": True}
        )
        self.org = Organization.objects.create(name="Org", email="org@example.com")
        self.user = User.objects.create(
            username="staff",
            email="staff@example.com",
            organization=self.org,
            role="admin",
            first_name="Ahmed",
        )
        self.customer = Client.objects.create(
            organization=self.org, first_name="AY", last_name="Rentals"
        )
        category = ProductCategory.objects.create(organization=self.org, name="Booths")
        self.product = Product.objects.create(
            organization=self.org, category=category, name="360 Booth"
        )
        self.api = APIClient()
        self.api.force_authenticate(self.user)

    # --- helpers -----------------------------------------------------------

    def make_unit(self, serial, unit_type="single", quantity=1, kit=()):
        unit = ProductUnit.objects.create(
            product=self.product,
            serial_number=serial,
            unit_type=unit_type,
            quantity=quantity,
        )
        for i, (name, qty, critical) in enumerate(kit):
            UnitAccessory.objects.create(
                product_unit=unit,
                name=name,
                quantity=qty,
                is_critical=critical,
                sort_order=i,
            )
        return unit

    def book(self, unit, quantity=1):
        booking = Booking.objects.create(
            organization=self.org,
            client=self.customer,
            status="confirmed",
            pickup_date=timezone.now(),
            return_date=timezone.now() + timezone.timedelta(days=2),
        )
        item = BookingItem.objects.create(
            booking=booking,
            product=self.product,
            quantity_booked=quantity,
            unit_price=0,
        )
        return BookingItemUnit.objects.create(
            booking_item=item, product_unit=unit, quantity=quantity
        )

    def scan(self, **data):
        # Check ins say why the items are back; the app asks on the first one.
        if data.get("action") == "return":
            data.setdefault("return_reason", "after_use")
        return self.api.post("/api/inventory/scan/", data, format="json")

    def answers(self, lines, overrides=None):
        """All present, except {name: (confirmed, issue)} overrides."""
        overrides = overrides or {}
        result = []
        for line in lines:
            confirmed, issue = overrides.get(
                line["name"], (line["expected_quantity"], "")
            )
            result.append(
                {
                    "accessory_id": line["accessory_id"],
                    "confirmed_quantity": confirmed,
                    "issue": issue,
                }
            )
        return result

    def booth(self):
        return self.make_unit(
            "BOOTH-2",
            kit=[("Bolt", 4, True), ("Power cable", 1, True), ("Remote", 1, False)],
        )

    def checkout_all(self, serial):
        prompt = self.scan(serial_number=serial, action="pickup").json()
        return self.scan(
            serial_number=serial,
            action="pickup",
            checklist=self.answers(prompt["checklist"]),
        )

    def checkin(self, serial, overrides=None, condition="good"):
        base = dict(
            serial_number=serial,
            action="return",
            condition=condition,
            condition_submitted=True,
        )
        prompt = self.scan(**base).json()
        self.assertTrue(prompt.get("requires_checklist"), prompt)
        return prompt, self.scan(
            **base, checklist=self.answers(prompt["checklist"], overrides)
        )


class AccessoryChecklistTests(KitTestCase):
    """Kit checklists at check out (pickup) and check in (return)."""

    def test_pickup_asks_for_checklist_before_changing_anything(self):
        unit = self.booth()
        bu = self.book(unit)

        res = self.scan(serial_number="BOOTH-2", action="pickup").json()

        self.assertTrue(res["requires_checklist"])
        self.assertEqual(res["stage"], "check_out")
        self.assertEqual(
            [(ln["name"], ln["expected_quantity"]) for ln in res["checklist"]],
            [("Bolt", 4), ("Power cable", 1), ("Remote", 1)],
        )
        bu.refresh_from_db()
        self.assertEqual(bu.status, "pending")
        self.assertFalse(HandoverCheck.objects.exists())

    def test_full_checkout_and_checkin_completes_booking(self):
        unit = self.booth()
        bu = self.book(unit)

        res = self.checkout_all("BOOTH-2").json()
        self.assertTrue(res["success"])
        self.assertFalse(res["checklist"]["has_issues"])

        _, res = self.checkin("BOOTH-2")
        self.assertTrue(res.json()["success"])

        bu.refresh_from_db()
        self.assertEqual(bu.status, "returned")
        self.assertEqual(bu.booking_item.booking.status, "returned")
        self.assertEqual(bu.handover_checks.count(), 2)

    def test_missing_critical_part_marks_return_incomplete_until_resolved(self):
        unit = self.booth()
        bu = self.book(unit)
        self.checkout_all("BOOTH-2")

        _, res = self.checkin("BOOTH-2", {"Bolt": (3, "missing")})
        body = res.json()
        self.assertTrue(body["success"])
        self.assertTrue(body["checklist"]["is_incomplete"])
        self.assertEqual(
            body["checklist"]["flag_reason"], "Missing: 1 × Bolt (critical)"
        )

        bu.refresh_from_db()
        booking = bu.booking_item.booking
        self.assertEqual(bu.status, "returned_incomplete")
        self.assertEqual(booking.status, "returned_incomplete")
        # The unit itself is back in stock.
        unit.refresh_from_db()
        self.assertEqual(unit.status, "available")

        check = bu.handover_checks.get(stage="check_in")
        self.assertEqual(
            self.api.post(
                f"/api/inventory/handover-checks/{check.check_id}/resolve/", {}
            ).status_code,
            400,  # a note is required
        )
        res = self.api.post(
            f"/api/inventory/handover-checks/{check.check_id}/resolve/",
            {"note": "Replaced bolt from spares"},
            format="json",
        )
        self.assertEqual(res.status_code, 200)

        bu.refresh_from_db()
        booking.refresh_from_db()
        self.assertEqual(bu.status, "returned")
        self.assertEqual(booking.status, "returned")

    def test_missing_minor_part_is_flagged_but_return_completes(self):
        unit = self.booth()
        bu = self.book(unit)
        self.checkout_all("BOOTH-2")

        _, res = self.checkin("BOOTH-2", {"Remote": (0, "missing")})
        body = res.json()["checklist"]
        self.assertTrue(body["has_issues"])
        self.assertFalse(body["is_incomplete"])

        bu.refresh_from_db()
        self.assertEqual(bu.status, "returned")
        self.assertEqual(bu.booking_item.booking.status, "returned")

    def test_part_not_sent_at_checkout_is_not_expected_back(self):
        unit = self.booth()
        self.book(unit)
        prompt = self.scan(serial_number="BOOTH-2", action="pickup").json()
        self.scan(
            serial_number="BOOTH-2",
            action="pickup",
            checklist=self.answers(prompt["checklist"], {"Remote": (0, "not_sent")}),
        )

        prompt, _ = self.checkin("BOOTH-2")
        self.assertEqual(
            [ln["name"] for ln in prompt["checklist"]], ["Bolt", "Power cable"]
        )

    def test_consumed_part_does_not_count_as_a_loss(self):
        unit = self.make_unit("CAM-1", kit=[("Battery", 3, True)])
        bu = self.book(unit)
        self.checkout_all("CAM-1")

        _, res = self.checkin("CAM-1", {"Battery": (2, "consumed")})
        self.assertFalse(res.json()["checklist"]["has_issues"])
        bu.refresh_from_db()
        self.assertEqual(bu.status, "returned")

    def test_unit_without_accessories_is_unchanged(self):
        self.make_unit("CHAIR-1")
        self.book(ProductUnit.objects.get(serial_number="CHAIR-1"))

        res = self.scan(serial_number="CHAIR-1", action="pickup").json()

        # No checklist step, but the handover is still recorded.
        self.assertTrue(res["success"])
        self.assertFalse(res["checklist"]["has_issues"])
        check = HandoverCheck.objects.get()
        self.assertEqual(check.performed_by, self.user)
        self.assertEqual(check.lines.count(), 0)

    def test_pickup_without_checklist_expects_full_kit_on_return(self):
        """Items picked up before this feature still get checked in."""
        unit = self.booth()
        bu = self.book(unit)
        unit.status = "rented"
        unit.save()
        bu.status = "picked_up"
        bu.quantity_picked_up = 1
        bu.save()

        prompt, _ = self.checkin("BOOTH-2")
        self.assertEqual(
            [(ln["name"], ln["expected_quantity"]) for ln in prompt["checklist"]],
            [("Bolt", 4), ("Power cable", 1), ("Remote", 1)],
        )

    def test_bulk_quantities_scale_and_final_return_expects_the_rest(self):
        unit = self.make_unit(
            "TABLE-BULK", unit_type="bulk", quantity=10, kit=[("Leg bolt", 4, True)]
        )
        bu = self.book(unit, quantity=3)

        prompt = self.scan(
            serial_number="TABLE-BULK", action="pickup", quantity=3
        ).json()
        self.assertEqual(prompt["checklist"][0]["expected_quantity"], 12)
        self.scan(
            serial_number="TABLE-BULK",
            action="pickup",
            quantity=3,
            checklist=self.answers(prompt["checklist"], {"Leg bolt": (11, "missing")}),
        )

        # Partial return of 1 table: 4 bolts expected.
        prompt = self.scan(
            serial_number="TABLE-BULK", action="return", qty_good=1, qty_damaged=0
        ).json()
        self.assertEqual(prompt["checklist"][0]["expected_quantity"], 4)
        self.scan(
            serial_number="TABLE-BULK",
            action="return",
            qty_good=1,
            qty_damaged=0,
            checklist=self.answers(prompt["checklist"]),
        )

        # Final return: only the 7 bolts that actually went out remain.
        prompt = self.scan(
            serial_number="TABLE-BULK", action="return", qty_good=2, qty_damaged=0
        ).json()
        self.assertEqual(prompt["checklist"][0]["expected_quantity"], 7)
        res = self.scan(
            serial_number="TABLE-BULK",
            action="return",
            qty_good=2,
            qty_damaged=0,
            checklist=self.answers(prompt["checklist"], {"Leg bolt": (6, "missing")}),
        ).json()
        self.assertTrue(res["checklist"]["is_incomplete"])
        bu.refresh_from_db()
        self.assertEqual(bu.status, "returned_incomplete")

    def test_stale_checklist_is_shown_again(self):
        unit = self.booth()
        bu = self.book(unit)
        prompt = self.scan(serial_number="BOOTH-2", action="pickup").json()
        UnitAccessory.objects.create(product_unit=unit, name="Tripod", quantity=1)

        res = self.scan(
            serial_number="BOOTH-2",
            action="pickup",
            checklist=self.answers(prompt["checklist"]),
        ).json()

        self.assertTrue(res["requires_checklist"])
        self.assertIn("Tripod", [ln["name"] for ln in res["checklist"]])
        bu.refresh_from_db()
        self.assertEqual(bu.status, "pending")


class UnitAccessoryApiTests(TestCase):
    def setUp(self):
        SubscriptionPlan.objects.update_or_create(
            name="Free", defaults={"is_free": True, "has_inventory": True}
        )
        self.org = Organization.objects.create(name="Org", email="org@example.com")
        self.user = User.objects.create(
            username="owner", email="o@example.com", organization=self.org, role="admin"
        )
        self.category = ProductCategory.objects.create(
            organization=self.org, name="Cameras"
        )
        self.api = APIClient()
        self.api.force_authenticate(self.user)

    def test_accessories_are_saved_updated_and_removed_per_unit(self):
        res = self.api.post(
            "/api/inventory/products/",
            {
                "name": "Camera",
                "category": self.category.pk,
                "units": [
                    {
                        "serial_number": "CAM-1",
                        "accessories": [
                            {"name": "Battery", "quantity": 3, "is_critical": True},
                            {"name": "Lens cap", "quantity": 1},
                        ],
                    },
                    {"serial_number": "CAM-2", "accessories": []},
                ],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        units = {u["serial_number"]: u for u in res.json()["units"]}
        cam1 = units["CAM-1"]
        self.assertEqual(
            [(a["name"], a["quantity"]) for a in cam1["accessories"]],
            [("Battery", 3), ("Lens cap", 1)],
        )
        self.assertEqual(units["CAM-2"]["accessories"], [])

        battery = cam1["accessories"][0]
        cam1["accessories"] = [{**battery, "quantity": 2}]  # drop the lens cap
        res = self.api.put(
            f"/api/inventory/products/{res.json()['product_id']}/",
            {
                "name": "Camera",
                "category": self.category.pk,
                "units": [cam1, units["CAM-2"]],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        cam1 = next(u for u in res.json()["units"] if u["serial_number"] == "CAM-1")
        self.assertEqual(
            [(a["accessory_id"], a["quantity"]) for a in cam1["accessories"]],
            [(battery["accessory_id"], 2)],
        )
        # Removed accessories are kept (inactive) for checklist history.
        self.assertFalse(UnitAccessory.objects.get(name="Lens cap").is_active)


class ValidatorAppTests(KitTestCase):
    """The validator's booking list, booking detail and access rules."""

    def test_list_defaults_to_today_and_searches(self):
        today = self.book(self.booth()).booking_item.booking
        later = self.book(self.make_unit("CAM-9")).booking_item.booking
        later.pickup_date = timezone.now() + timezone.timedelta(days=5)
        later.return_date = timezone.now() + timezone.timedelta(days=6)
        later.save()

        ids = [
            b["booking_id"]
            for b in self.api.get("/api/inventory/validation/bookings/").json()
        ]
        self.assertEqual(ids, [today.booking_id])

        res = self.api.get(
            "/api/inventory/validation/bookings/", {"date": "all", "search": "AY"}
        ).json()
        self.assertEqual(
            {b["booking_id"] for b in res}, {today.booking_id, later.booking_id}
        )
        self.assertEqual(res[0]["client_name"], "AY Rentals")

    def test_list_custom_range_and_phase_filters(self):
        url = "/api/inventory/validation/bookings/"
        out = self.book(self.booth()).booking_item.booking
        self.checkout_all("BOOTH-2")
        waiting = self.book(self.make_unit("CAM-7")).booking_item.booking
        later = self.book(self.make_unit("CAM-9")).booking_item.booking
        later.pickup_date = timezone.now() + timezone.timedelta(days=5)
        later.return_date = timezone.now() + timezone.timedelta(days=6)
        later.save()
        done = self.book(self.make_unit("CAM-3")).booking_item.booking
        Booking.objects.filter(pk=done.pk).update(status="returned")

        def ids(**params):
            return {b["booking_id"] for b in self.api.get(url, params).json()}

        today = timezone.localdate()
        in6 = today + timezone.timedelta(days=6)
        self.assertEqual(
            ids(**{"from": today.isoformat(), "to": in6.isoformat()}),
            {out.pk, waiting.pk, later.pk, done.pk},
        )
        # Range that only covers the later booking (reversed bounds are swapped).
        d5 = (today + timezone.timedelta(days=5)).isoformat()
        self.assertEqual(ids(**{"from": in6.isoformat(), "to": d5}), {later.pk})

        self.assertEqual(ids(date="all", phase="out"), {out.pk})
        self.assertEqual(ids(date="all", phase="to_check_out"), {waiting.pk, later.pk})
        self.assertEqual(ids(date="all", phase="checked_in"), {done.pk})

    def test_detail_shows_kit_actions_and_history(self):
        bu = self.book(self.booth())
        booking_id = bu.booking_item.booking_id
        self.checkout_all("BOOTH-2")

        res = self.api.get(f"/api/inventory/validation/bookings/{booking_id}/")
        self.assertEqual(res.status_code, 200)
        unit = res.json()["items"][0]["units"][0]
        self.assertEqual(len(unit["accessories"]), 3)
        self.assertFalse(unit["can_check_out"])
        self.assertTrue(unit["can_check_in"])
        self.assertEqual(len(unit["checks"]), 1)
        self.assertEqual(unit["checks"][0]["stage"], "check_out")
        self.assertEqual(unit["checks"][0]["performed_by_name"], "Ahmed")

    def test_scan_targets_the_exact_booking_line(self):
        unit = self.make_unit("CAM-1")
        first = self.book(unit)
        second = self.book(unit)

        self.scan(
            serial_number="CAM-1",
            action="pickup",
            booking_item_unit_id=second.booking_item_unit_id,
        )

        first.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual(first.status, "pending")
        self.assertEqual(second.status, "picked_up")

    def test_unit_without_serial_is_checked_by_booking_line(self):
        unit = self.make_unit(None, unit_type="bulk", quantity=2)
        bu = self.book(unit, quantity=2)

        res = self.scan(
            action="pickup",
            quantity=2,
            booking_item_unit_id=bu.booking_item_unit_id,
        )

        self.assertEqual(res.status_code, 200, res.json())
        bu.refresh_from_db()
        self.assertEqual(bu.quantity_picked_up, 2)

    def test_no_serial_and_no_booking_line_is_rejected(self):
        self.assertEqual(self.scan(action="pickup").status_code, 400)

    def test_booking_line_from_another_org_is_not_found(self):
        other = Organization.objects.create(name="Other", email="o@example.com")
        product = Product.objects.create(
            organization=other,
            category=ProductCategory.objects.create(organization=other, name="X"),
            name="Theirs",
        )
        theirs = ProductUnit.objects.create(product=product, unit_type="bulk")
        bu = self.book(theirs)
        res = self.scan(action="pickup", booking_item_unit_id=bu.booking_item_unit_id)
        self.assertEqual(res.status_code, 404)

    def test_access_by_role(self):
        from users.models import OrganizationMembership, Role
        from users.roles import ensure_default_roles

        ensure_default_roles(self.org)
        url = "/api/inventory/validation/bookings/"

        def user_with(username, legacy_role="staff", role_name=None):
            u = User.objects.create(
                username=username,
                email=f"{username}@example.com",
                organization=self.org,
                role=legacy_role,
            )
            if role_name:
                OrganizationMembership.objects.create(
                    user=u,
                    organization=self.org,
                    role=Role.objects.get(organization=self.org, name=role_name),
                    is_active=True,
                )
            api = APIClient()
            api.force_authenticate(u)
            return api

        self.assertEqual(user_with("v1", "validator").get(url).status_code, 200)
        self.assertEqual(
            user_with("v2", role_name="validator").get(url).status_code, 200
        )
        self.assertEqual(
            user_with("s1", role_name="operations").get(url).status_code, 200
        )
        # A plain staff member without the validator_app permission.
        self.assertEqual(user_with("x1").get(url).status_code, 403)


class ValidatorScanLookupTests(KitTestCase):
    """Scanning a code in the validator finds the booking(s) it belongs to."""

    url = "/api/inventory/validation/lookup/"

    def test_single_open_booking_opens_check_out(self):
        bu = self.book(self.make_unit("CAM-1"))
        res = self.api.get(self.url, {"code": "cam-1"}).json()  # any case
        self.assertEqual(res["serial_number"], "CAM-1")
        self.assertEqual(len(res["matches"]), 1)
        m = res["matches"][0]
        self.assertEqual(m["booking_id"], bu.booking_item.booking_id)
        self.assertEqual(m["booking_item_unit_id"], bu.booking_item_unit_id)
        self.assertEqual(m["mode"], "check_out")

    def test_unit_that_is_out_suggests_check_in_first(self):
        unit = self.make_unit("CAM-2")
        out = self.book(unit)
        self.scan(
            serial_number="CAM-2",
            action="pickup",
            booking_item_unit_id=out.booking_item_unit_id,
        )
        upcoming = self.book(unit)
        Booking.objects.filter(pk=upcoming.booking_item.booking_id).update(
            pickup_date=timezone.now() + timezone.timedelta(days=3)
        )
        matches = self.api.get(self.url, {"code": "CAM-2"}).json()["matches"]
        self.assertEqual(
            [(m["booking_item_unit_id"], m["mode"]) for m in matches],
            [
                (out.booking_item_unit_id, "check_in"),
                (upcoming.booking_item_unit_id, "check_out"),
            ],
        )

    def test_partly_out_bulk_lets_the_user_choose(self):
        bu = self.book(self.make_unit("CHAIR", unit_type="bulk", quantity=10), 10)
        self.scan(
            serial_number="CHAIR",
            action="pickup",
            quantity=4,
            booking_item_unit_id=bu.booking_item_unit_id,
        )
        m = self.api.get(self.url, {"code": "CHAIR"}).json()["matches"][0]
        self.assertTrue(m["can_check_out"] and m["can_check_in"])
        self.assertIsNone(m["mode"])

    def test_finished_bookings_and_unknown_codes(self):
        bu = self.book(self.make_unit("CAM-3"))
        Booking.objects.filter(pk=bu.booking_item.booking_id).update(status="returned")
        res = self.api.get(self.url, {"code": "CAM-3"}).json()
        self.assertEqual(res["product_name"], self.product.name)
        self.assertEqual(res["matches"], [])

        self.assertEqual(self.api.get(self.url, {"code": "NOPE"}).status_code, 404)
        self.assertEqual(self.api.get(self.url).status_code, 400)

    def test_other_organizations_units_are_invisible(self):
        other = Organization.objects.create(name="Other")
        product = Product.objects.create(
            organization=other,
            category=ProductCategory.objects.create(organization=other, name="X"),
            name="Theirs",
        )
        ProductUnit.objects.create(product=product, serial_number="THEIRS-1")
        self.assertEqual(self.api.get(self.url, {"code": "THEIRS-1"}).status_code, 404)


class StockLocationTests(KitTestCase):
    def test_location_is_saved_listed_and_shown_to_validator(self):
        unit = self.booth()
        unit.stock_location = "Warehouse A · Shelf 3"
        unit.save()
        self.make_unit("CAM-1")  # no location
        bu = self.book(unit)

        self.assertEqual(
            self.api.get("/api/inventory/units/locations/").json(),
            ["Warehouse A · Shelf 3"],
        )
        detail = self.api.get(
            f"/api/inventory/validation/bookings/{bu.booking_item.booking_id}/"
        ).json()
        self.assertEqual(
            detail["items"][0]["units"][0]["stock_location"], "Warehouse A · Shelf 3"
        )
        prompt = self.scan(serial_number="BOOTH-2", action="pickup").json()
        self.assertEqual(prompt["stock_location"], "Warehouse A · Shelf 3")


class ConsumableTests(KitTestCase):
    def camera(self):
        unit = self.make_unit("CAM-1", kit=[("Lens cap", 1, False)])
        UnitAccessory.objects.create(
            product_unit=unit, name="AA battery", quantity=4, kind="consumable"
        )
        return unit

    def test_consumables_are_compulsory_at_check_out(self):
        self.book(self.camera())
        prompt = self.scan(serial_number="CAM-1", action="pickup").json()
        self.assertEqual(
            [(ln["name"], ln["kind"]) for ln in prompt["checklist"]],
            [("Lens cap", "accessory"), ("AA battery", "consumable")],
        )
        only_accessory = [
            a for a in self.answers(prompt["checklist"]) if a["confirmed_quantity"] == 1
        ]
        res = self.scan(
            serial_number="CAM-1", action="pickup", checklist=only_accessory
        ).json()
        self.assertTrue(res["requires_checklist"])  # battery not answered

    def test_consumables_are_optional_at_check_in_and_never_a_loss(self):
        bu = self.book(self.camera())
        self.checkout_all("CAM-1")
        base = dict(
            serial_number="CAM-1",
            action="return",
            condition="good",
            condition_submitted=True,
        )
        prompt = self.scan(**base).json()
        lens = [
            a for a in self.answers(prompt["checklist"]) if a["confirmed_quantity"] == 1
        ]

        # Batteries skipped entirely: the return still completes.
        res = self.scan(**base, checklist=lens).json()
        self.assertTrue(res["success"])
        self.assertFalse(res["checklist"]["has_issues"])
        bu.refresh_from_db()
        self.assertEqual(bu.status, "returned")
        check = bu.handover_checks.get(stage="check_in")
        self.assertEqual([ln.name for ln in check.lines.all()], ["Lens cap"])

    def test_short_consumables_at_check_in_are_used_up(self):
        bu = self.book(self.camera())
        self.checkout_all("CAM-1")
        _, res = self.checkin("CAM-1", {"AA battery": (1, "missing")})
        self.assertFalse(res.json()["checklist"]["has_issues"])
        line = bu.handover_checks.get(stage="check_in").lines.get(name="AA battery")
        self.assertEqual((line.confirmed_quantity, line.issue), (1, "consumed"))

    def test_reason_is_kept_for_consumables_not_returned(self):
        bu = self.book(self.camera())
        self.checkout_all("CAM-1")
        base = dict(
            serial_number="CAM-1",
            action="return",
            condition="good",
            condition_submitted=True,
        )
        prompt = self.scan(**base).json()
        answers = self.answers(prompt["checklist"], {"AA battery": (0, "")})
        for a in answers:
            if a["confirmed_quantity"] == 0:
                a["note"] = "Exhausted"
        res = self.scan(**base, checklist=answers).json()
        self.assertFalse(res["checklist"]["has_issues"])
        line = bu.handover_checks.get(stage="check_in").lines.get(name="AA battery")
        self.assertEqual((line.issue, line.note), ("consumed", "Exhausted"))

    def test_consumable_is_never_critical(self):
        acc = UnitAccessory.objects.create(
            product_unit=self.make_unit("CAM-2"),
            name="Gaffer tape",
            kind="consumable",
            is_critical=True,
        )
        self.assertFalse(acc.is_critical)


class ProductAccessoryTests(KitTestCase):
    """A stock product can go out with another product (a tripod with a
    camera): it gets its own booking line, held for the dates and scanned
    like any other item."""

    def setUp(self):
        # Explicit, not super(): HireLengthPricingTests borrows this setUp.
        KitTestCase.setUp(self)
        SubscriptionPlan.objects.filter(name="Free").update(
            has_booking=True, max_inventory_booking_per_month=-1
        )
        category = self.product.category
        self.camera = Product.objects.create(
            organization=self.org, category=category, name="Camera"
        )
        ProductUnit.objects.create(
            product=self.camera, serial_number="CAM-1", rental_price=15000
        )
        ProductUnit.objects.create(
            product=self.camera, serial_number="CAM-2", rental_price=15000
        )
        self.tripod = Product.objects.create(
            organization=self.org, category=category, name="Tripod"
        )
        for n in range(3):
            ProductUnit.objects.create(
                product=self.tripod, serial_number=f"TRI-{n}", rental_price=2000
            )
        for p in (self.camera, self.tripod):
            p.save()  # refresh stock counts

    def link(self, quantity=1, is_charged=False):
        return self.api.patch(
            f"/api/inventory/products/{self.camera.pk}/",
            {
                "linked_accessories": [
                    {
                        "accessory": self.tripod.pk,
                        "quantity": quantity,
                        "is_charged": is_charged,
                    }
                ]
            },
            format="json",
        )

    def create_booking(self, qty=1, start_offset=0, days=1):
        start = timezone.now() + timezone.timedelta(days=10 + start_offset)
        return self.api.post(
            "/api/inventory/bookings/",
            {
                "client": self.customer.pk,
                "booking_title": "Shoot",
                "pickup_date": start.isoformat(),
                "return_date": (start + timezone.timedelta(days=days)).isoformat(),
                "status": "confirmed",
                "items": [
                    {
                        "product": self.camera.pk,
                        "quantity_booked": qty,
                        "unit_price": "15000",
                    }
                ],
            },
            format="json",
        )

    def lines(self, booking_id):
        return {
            i.product.name: i for i in BookingItem.objects.filter(booking_id=booking_id)
        }

    # --- product setup ----------------------------------------------------

    def test_link_is_saved_and_returned(self):
        res = self.link(quantity=2)
        self.assertEqual(res.status_code, 200, res.json())
        self.assertEqual(
            res.json()["linked_accessories"],
            [
                {
                    "accessory": self.tripod.pk,
                    "accessory_name": "Tripod",
                    "quantity": 2,
                    "is_charged": False,
                }
            ],
        )

    def test_product_cannot_be_its_own_accessory(self):
        res = self.api.patch(
            f"/api/inventory/products/{self.camera.pk}/",
            {"linked_accessories": [{"accessory": self.camera.pk}]},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_other_orgs_product_cannot_be_linked(self):
        other = Organization.objects.create(name="Other", email="o@example.com")
        theirs = Product.objects.create(
            organization=other,
            category=ProductCategory.objects.create(organization=other, name="X"),
            name="Theirs",
        )
        res = self.api.patch(
            f"/api/inventory/products/{self.camera.pk}/",
            {"linked_accessories": [{"accessory": theirs.pk}]},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    # --- bookings ---------------------------------------------------------

    def test_booking_adds_free_accessory_line(self):
        self.link(quantity=2)
        res = self.create_booking(qty=1)
        self.assertEqual(res.status_code, 201, res.json())
        lines = self.lines(res.json()["booking_id"])
        tripod = lines["Tripod"]
        self.assertEqual(tripod.parent_item, lines["Camera"])
        self.assertEqual(tripod.quantity_booked, 2)
        self.assertEqual(tripod.unit_price, 0)
        self.assertEqual(Decimal(res.json()["total_amount"]), Decimal("15000"))

    def test_charged_accessory_adds_to_total(self):
        self.link(is_charged=True)
        res = self.create_booking(qty=1)
        self.assertEqual(res.status_code, 201, res.json())
        booking = Booking.objects.get(pk=res.json()["booking_id"])
        self.assertEqual(booking.total_amount, Decimal("17000"))

    def test_accessory_stock_is_held(self):
        # 2 tripods per camera, 3 tripods in stock: the second camera
        # booking for the same dates would need 4.
        self.link(quantity=2)
        self.assertEqual(self.create_booking(qty=1).status_code, 201)
        res = self.create_booking(qty=1)
        self.assertEqual(res.status_code, 400)
        self.assertIn("Tripod", str(res.json()))

    def test_edit_keeps_accessory_line_and_follows_quantity(self):
        self.link()
        booking = self.create_booking(qty=1).json()
        tripod_before = self.lines(booking["booking_id"])["Tripod"]
        camera = next(i for i in booking["items"] if i["parent_item"] is None)
        # The client echoes every line back, accessory included.
        res = self.api.patch(
            f"/api/inventory/bookings/{booking['booking_id']}/",
            {
                "items": [
                    {
                        "booking_item_id": camera["booking_item_id"],
                        "product": self.camera.pk,
                        "quantity_booked": 2,
                        "unit_price": "15000",
                    },
                    {
                        "booking_item_id": tripod_before.pk,
                        "product": self.tripod.pk,
                        "quantity_booked": 1,
                        "unit_price": "0",
                    },
                ]
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.json())
        items = BookingItem.objects.filter(booking_id=booking["booking_id"])
        self.assertEqual(items.count(), 2)
        tripod = items.get(product=self.tripod)
        self.assertEqual(tripod.pk, tripod_before.pk)
        self.assertEqual(tripod.quantity_booked, 2)
        self.assertEqual(items.get(product=self.camera).pk, camera["booking_item_id"])

    def test_removing_parent_removes_accessory(self):
        self.link()
        self.make_unit("BOOTH-1")
        self.product.save()
        booking = self.create_booking(qty=1).json()
        res = self.api.patch(
            f"/api/inventory/bookings/{booking['booking_id']}/",
            {
                "items": [
                    {
                        "product": self.product.pk,
                        "quantity_booked": 1,
                        "unit_price": "0",
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.json())
        names = set(self.lines(booking["booking_id"]))
        self.assertEqual(names, {"360 Booth"})

    def test_invoice_shows_included_accessory(self):
        from payment.models import Invoice

        self.link()
        booking = self.create_booking(qty=1).json()
        invoice = Invoice.objects.get(booking_id=booking["booking_id"])
        lines = list(
            invoice.line_items.values_list("name", "unit_price", "description")
        )
        self.assertEqual(lines[0][:2], ("Camera", Decimal("15000")))
        self.assertEqual(lines[1], ("Tripod", Decimal("0"), "Included with Camera"))
        self.assertEqual(invoice.total_amount, Decimal("15000"))

    def test_link_without_a_choice_is_charged(self):
        res = self.api.patch(
            f"/api/inventory/products/{self.camera.pk}/",
            {"linked_accessories": [{"accessory": self.tripod.pk}]},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.json())
        self.assertTrue(res.json()["linked_accessories"][0]["is_charged"])

    def test_validator_counts_accessory_that_has_not_gone_out(self):
        self.link(is_charged=True)
        booking = self.create_booking(qty=1).json()
        res = self.api.get(
            f"/api/inventory/validation/bookings/{booking['booking_id']}/"
        ).json()
        self.assertEqual(res["counts"]["booked"], 2)
        self.assertEqual(
            [(r["product_name"], r["accessory_for"]) for r in res["not_checked_out"]],
            [("Camera", None), ("Tripod", "Camera")],
        )

    def test_validator_labels_accessory(self):
        self.link()
        booking = self.create_booking(qty=1).json()
        res = self.api.get(
            f"/api/inventory/validation/bookings/{booking['booking_id']}/"
        )
        self.assertEqual(res.status_code, 200)
        items = res.json()["items"]
        self.assertEqual(
            [(i["product_name"], i["accessory_for"]) for i in items],
            [("Camera", None), ("Tripod", "Camera")],
        )


class BookingStatusFollowsHandoverTests(KitTestCase):
    def test_out_then_short_return_is_return_incomplete(self):
        unit = self.make_unit("PLATES", unit_type="bulk", quantity=200)
        bu = self.book(unit, quantity=200)
        booking = bu.booking_item.booking

        self.scan(serial_number="PLATES", action="pickup", quantity=200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "picked_up")

        self.scan(serial_number="PLATES", action="return", qty_good=188, qty_damaged=0)
        booking.refresh_from_db()
        # Fix list 1: part back, part still out.
        self.assertEqual(booking.status, "returned_incomplete")
        handover = self.api.get(f"/api/inventory/bookings/{booking.pk}/").json()[
            "handover"
        ]
        self.assertEqual(handover["not_returned"], 12)

        self.scan(serial_number="PLATES", action="return", qty_good=12, qty_damaged=0)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "returned")

    def test_repair_command_fixes_bookings_left_on_confirmed(self):
        from io import StringIO

        from django.core.management import call_command

        unit = self.make_unit("PLATES", unit_type="bulk", quantity=200)
        bu = self.book(unit, quantity=200)
        booking = bu.booking_item.booking
        self.scan(serial_number="PLATES", action="pickup", quantity=200)
        # As saved before the status rule existed.
        Booking.objects.filter(pk=booking.pk).update(status="confirmed")

        out = StringIO()
        call_command("sync_booking_status", stdout=out)
        booking.refresh_from_db()
        self.assertEqual(booking.status, "confirmed")  # dry run
        self.assertIn("confirmed -> picked_up", out.getvalue())

        call_command("sync_booking_status", "--apply", stdout=StringIO())
        booking.refresh_from_db()
        self.assertEqual(booking.status, "picked_up")


class StockCanOnlyBeOutOnceTests(KitTestCase):
    """Tester issues 7 and 8."""

    def test_camera_still_out_cannot_go_out_on_another_booking(self):
        unit = self.make_unit("SN000005")
        first = self.book(unit)
        second = self.book(unit)
        res = self.scan(
            booking_item_unit_id=first.pk, serial_number="SN000005", action="pickup"
        )
        self.assertEqual(res.status_code, 200, res.data)

        res = self.scan(
            booking_item_unit_id=second.pk, serial_number="SN000005", action="pickup"
        )
        self.assertEqual(res.status_code, 400)
        booking = first.booking_item.booking
        self.assertIn(f"still out on booking #{booking.booking_id}", res.data["error"])
        second.refresh_from_db()
        self.assertEqual(second.quantity_picked_up, 0)

        # The validator says why before anyone presses the button.
        detail = self.api.get(
            f"/api/inventory/validation/bookings/{second.booking_item.booking_id}/"
        )
        self.assertEqual(detail.status_code, 200, detail.data)
        line = detail.data["items"][0]["units"][0]
        self.assertFalse(line["can_check_out"])
        self.assertIn("still out", line["check_out_blocked"])

    def test_damaged_unit_cannot_go_out(self):
        unit = self.make_unit("SN-DMG")
        unit.status = "damaged"
        unit.save()
        bu = self.book(unit)
        res = self.scan(
            booking_item_unit_id=bu.pk, serial_number="SN-DMG", action="pickup"
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("damaged", res.data["error"])

    def test_bulk_cannot_go_out_beyond_what_is_in_store(self):
        unit = self.make_unit("PLATES", unit_type="bulk", quantity=200)
        first = self.book(unit, quantity=150)
        second = self.book(unit, quantity=100)
        self.scan(
            booking_item_unit_id=first.pk,
            serial_number="PLATES",
            action="pickup",
            quantity=150,
        )
        res = self.scan(
            booking_item_unit_id=second.pk,
            serial_number="PLATES",
            action="pickup",
            quantity=100,
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("Only 50", res.data["error"])

    def test_damaged_return_is_on_the_check_in_record(self):
        from .models import HandoverCheck

        unit = self.make_unit("SN-CAM")
        bu = self.book(unit)
        self.scan(booking_item_unit_id=bu.pk, serial_number="SN-CAM", action="pickup")
        res = self.scan(
            booking_item_unit_id=bu.pk,
            serial_number="SN-CAM",
            action="return",
            condition="damaged",
            condition_submitted=True,
        )
        self.assertEqual(res.status_code, 200, res.data)
        check = HandoverCheck.objects.get(
            booking_item_unit=bu, stage=HandoverCheck.STAGE_CHECK_IN
        )
        self.assertEqual(check.quantity_damaged, 1)
        self.assertTrue(check.has_issues)
        self.assertIn("came back damaged", check.flag_reason)

    def test_booking_a_damaged_or_taken_unit_says_why(self):
        # Tester issue 9: "Overbooked: Only 0 available" even for damage.
        damaged = self.make_unit("SN-BROKEN")
        damaged.status = "damaged"
        damaged.save()
        taken = self.make_unit("SN-TAKEN")
        holder = self.book(taken).booking_item.booking
        start = timezone.now()
        end = start + timezone.timedelta(days=1)

        res = self.api.get(
            f"/api/inventory/products/{self.product.pk}/availability/",
            {"start_date": start.isoformat(), "end_date": end.isoformat()},
        )
        self.assertEqual(res.status_code, 200, res.data)
        reasons = {
            u["serial_number"]: u["reason"] for u in res.data["unavailable_units"]
        }
        self.assertEqual(reasons["SN-BROKEN"], "marked damaged")
        self.assertIn(f"#{holder.booking_id}", reasons["SN-TAKEN"])

        def book(unit):
            return self.api.post(
                "/api/inventory/bookings/",
                {
                    "client": self.customer.pk,
                    "booking_title": "Hire",
                    "status": "confirmed",
                    "pickup_date": start.isoformat(),
                    "return_date": end.isoformat(),
                    "items": [
                        {
                            "product": self.product.pk,
                            "quantity_booked": 1,
                            "unit_price": "100",
                            "units": [{"product_unit": unit.pk, "quantity": 1}],
                        }
                    ],
                },
                format="json",
            )

        res = book(damaged)
        self.assertEqual(res.status_code, 400)
        self.assertIn("SN-BROKEN", str(res.data))
        self.assertIn("marked damaged", str(res.data))
        res = book(taken)
        self.assertEqual(res.status_code, 400)
        self.assertIn(f"booked on #{holder.booking_id}", str(res.data))


class HireLengthPricingTests(KitTestCase):
    """Tester issue 1: a 7-day hire at a per-day price was billed one day."""

    setUp = ProductAccessoryTests.setUp
    link = ProductAccessoryTests.link
    create_booking = ProductAccessoryTests.create_booking
    lines = ProductAccessoryTests.lines

    def test_periods_round_up_and_have_a_floor_of_one(self):
        from datetime import datetime, timedelta

        from .pricing import hire_periods

        t = datetime(2026, 12, 1, 10, 0)
        self.assertEqual(hire_periods("per_day", t, t + timedelta(hours=8)), 1)
        self.assertEqual(hire_periods("per_day", t, t + timedelta(days=1)), 1)
        self.assertEqual(
            hire_periods("per_day", t, t + timedelta(days=1, seconds=30)), 1
        )
        self.assertEqual(hire_periods("per_day", t, t + timedelta(hours=25)), 2)
        self.assertEqual(hire_periods("per_day", t, t + timedelta(days=7)), 7)
        self.assertEqual(hire_periods("per_hour", t, t + timedelta(minutes=150)), 3)
        self.assertEqual(hire_periods("per_week", t, t + timedelta(days=8)), 2)
        self.assertEqual(hire_periods("pcs", t, t + timedelta(days=7)), 1)
        self.assertEqual(hire_periods("per_day", t, t), 1)

    def test_seven_day_hire_with_charged_lens(self):
        self.link(is_charged=True)
        res = self.create_booking(days=7)
        self.assertEqual(res.status_code, 201, res.data)
        lines = self.lines(res.data["booking_id"])
        self.assertEqual(lines["Camera"].periods, 7)
        self.assertEqual(lines["Camera"].total_price, Decimal("105000"))
        self.assertEqual(lines["Tripod"].periods, 7)
        self.assertEqual(lines["Tripod"].total_price, Decimal("14000"))
        self.assertEqual(Decimal(res.data["total_amount"]), Decimal("119000"))

        from payment.models import Invoice

        invoice = Invoice.objects.get(booking_id=res.data["booking_id"])
        self.assertEqual(invoice.total_amount, Decimal("119000"))
        cam = invoice.line_items.get(name__startswith="Camera")
        self.assertIn("per day × 7 days", cam.description)

    def test_changing_the_dates_reprices_the_booking(self):
        res = self.create_booking(days=2)
        booking_id = res.data["booking_id"]
        self.assertEqual(Decimal(res.data["total_amount"]), Decimal("30000"))
        booking = Booking.objects.get(pk=booking_id)
        res = self.api.patch(
            f"/api/inventory/bookings/{booking_id}/",
            {
                "return_date": (
                    booking.pickup_date + timezone.timedelta(days=5)
                ).isoformat()
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(Decimal(res.data["total_amount"]), Decimal("75000"))

    def test_old_flat_priced_lines_are_not_repriced(self):
        res = self.create_booking(days=3)
        booking_id = res.data["booking_id"]
        # As saved before hires were priced by length.
        BookingItem.objects.filter(booking_id=booking_id).update(
            price_unit="", periods=1, total_price=Decimal("15000")
        )
        res = self.api.patch(
            f"/api/inventory/bookings/{booking_id}/",
            {"discount_amount": "0"},
            format="json",
        )
        self.assertEqual(Decimal(res.data["total_amount"]), Decimal("15000"))


class RequestStaysARequestTests(KitTestCase):
    """Tester issue 10: a "Request" became "Processed", which had no tab or
    counter, so the counters didn't add up to the total."""

    def test_request_keeps_its_status_and_counters_add_up(self):
        unit = self.make_unit("REQ-1")
        bu = self.book(unit)
        booking = bu.booking_item.booking
        booking.status = "request"
        booking.save()

        from payment.models import Invoice

        invoice = Invoice.objects.get(booking=booking)
        invoice.status = "issued"
        invoice.save()
        booking.refresh_from_db()
        self.assertEqual(booking.status, "request")

        stats = self.api.get("/api/inventory/stats/").data["booking_stats"]
        counted = sum(v for k, v in stats.items() if k != "total")
        self.assertEqual(counted, stats["total"])
        self.assertEqual(stats["request"], 1)

    def test_bulk_check_out_lowers_what_is_available(self):
        unit = self.make_unit("CHAIRS", unit_type="bulk", quantity=100)
        bu = self.book(unit, quantity=40)
        res = self.scan(
            booking_item_unit_id=bu.pk,
            serial_number="CHAIRS",
            action="pickup",
            quantity=40,
        )
        self.assertEqual(res.status_code, 200, res.data)
        unit.refresh_from_db()
        self.product.refresh_from_db()
        self.assertEqual(unit.quantity_rented, 40)
        self.assertEqual(unit.quantity_available, 60)
        self.assertEqual(self.product.total_quantity_good_condition_available, 60)
