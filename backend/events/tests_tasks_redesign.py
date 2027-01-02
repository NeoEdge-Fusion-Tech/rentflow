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
