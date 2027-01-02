"""Project and tasks redesign: task progress on projects, all-projects list."""

from datetime import timedelta

from django.utils import timezone

from events.models import ChecklistTask, Event
from payables.tests import PayablesTestCase


class TaskProgressTests(PayablesTestCase):
    def setUp(self):
        super().setUp()
        now = timezone.now()
        self.other = Event.objects.create(
            organization=self.org, name="Party", status="completed"
        )
        mk = ChecklistTask.objects.create
        self.late = mk(
            event=self.event,
            checklist_type="pre_event",
            name="Book hall",
            due_date=now - timedelta(days=1),
            assigned_to=self.staff,
        )
        self.soon = mk(
            event=self.event,
            checklist_type="pre_event",
            name="Call DJ",
            due_date=now + timedelta(days=2),
        )
        mk(event=self.event, checklist_type="post_event", name="Pay", is_done=True)
        # A subtask doesn't count as a task of its own.
        mk(
            event=self.event,
            checklist_type="pre_event",
            name="Deposit",
            parent_task=self.soon,
        )
        mk(event=self.other, checklist_type="pre_event", name="Old one")

    def test_project_list_and_detail_show_progress(self):
        api = self.api(self.admin)
        rows = api.get("/api/events/events/").data["results"]
        wedding = next(r for r in rows if r["event_id"] == self.event.pk)
        self.assertEqual(
            {k: wedding["tasks"][k] for k in ("total", "done", "open", "late")},
            {"total": 3, "done": 1, "open": 2, "late": 1},
        )
        detail = api.get(f"/api/events/events/{self.event.pk}/").data["tasks"]
        self.assertEqual(detail["late"], 1)
        self.assertEqual(detail["next"]["name"], "Book hall")

    def test_all_projects_task_filters(self):
        api = self.api(self.admin)
        url = "/api/events/checklist-tasks/"
        names = lambda q: [t["name"] for t in api.get(url, q).data]  # noqa: E731
        self.assertEqual(names({"late": 1}), ["Book hall"])
        self.assertEqual(names({"due_within": 7}), ["Book hall", "Call DJ"])
        self.assertNotIn("Old one", names({"active": 1}))
        self.assertEqual(names({"is_done": "true"}), ["Pay"])
        mine = self.api(self.staff).get(url, {"mine": 1}).data
        self.assertEqual([t["name"] for t in mine], ["Book hall"])
        self.assertEqual(mine[0]["event_name"], "Wedding")


class ProjectMoneyHiddenTests(PayablesTestCase):
    """A role with Projects but not Reports (e.g. Operations given projects)
    sees the project and its tasks, not its money."""

    def make_ops(self):
        from users.models import OrganizationMembership, Role, User

        user = User.objects.create(
            username="ops", email="ops@example.com", organization=self.org
        )
        role = Role.objects.create(
            organization=self.org,
            name="ops",
            permissions={"projects": {"read": True, "write": True}},
        )
        OrganizationMembership.objects.create(
            user=user, organization=self.org, role=role, is_active=True
        )
        return user

    def test_money_left_out_for_roles_without_reports(self):
        from decimal import Decimal

        from events.models import ExpenseLineItem

        ExpenseLineItem.objects.create(
            event=self.event,
            name="Tent",
            amount=Decimal("5000"),
            created_by=self.admin,
        )
        ops = self.make_ops()
        api = self.api(ops)
        row = api.get(f"/api/events/events/{self.event.pk}/").data
        self.assertTrue(row["money_hidden"])
        for key in ("revenue", "total_expenses", "profit", "amount_unpaid"):
            self.assertNotIn(key, row)
        self.assertIn("tasks", row)
        listed = api.get("/api/events/expenses/", {"event": self.event.pk}).data
        self.assertEqual(listed["count"], 0)
        # The boss still sees everything.
        boss = self.api(self.admin).get(f"/api/events/events/{self.event.pk}/").data
        self.assertNotIn("money_hidden", boss)
        self.assertEqual(Decimal(str(boss["total_expenses"])), Decimal("5000"))
        # A clerk with Expenses still sees the project's costs.
        clerk = self.api(self.staff).get(
            "/api/events/expenses/", {"event": self.event.pk}
        )
        self.assertEqual(clerk.data["count"], 1)
