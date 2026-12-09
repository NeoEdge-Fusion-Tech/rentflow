from django.core.management.base import BaseCommand, CommandError

from reports.services import ensure_annual_reports, generate_due_reports_for_all
from users.models import Organization


class Command(BaseCommand):
    help = (
        "Generate annual financial and inventory reports. With no options, "
        "produces last year's reports for every organization that doesn't "
        "have them yet (safe to run daily from cron)."
    )

    def add_arguments(self, parser):
        parser.add_argument("--year", type=int, help="Year to report on (backfill).")
        parser.add_argument("--org", type=int, help="Only this organization id.")
        parser.add_argument(
            "--force", action="store_true", help="Rebuild reports that already exist."
        )
        parser.add_argument(
            "--no-notify",
            action="store_true",
            help="Don't send dashboard notifications or emails.",
        )
        parser.add_argument(
            "--no-email", action="store_true", help="Notify on the dashboard only."
        )

    def handle(self, *args, **opts):
        send_email = False if opts["no_email"] else None
        if not (opts["year"] or opts["org"] or opts["force"]):
            result = generate_due_reports_for_all(send_email=send_email)
            self.stdout.write(self.style.SUCCESS(f"Done: {result}"))
            return

        orgs = Organization.objects.filter(is_active=True, is_deleted=False)
        if opts["org"]:
            orgs = orgs.filter(pk=opts["org"])
            if not orgs.exists():
                raise CommandError(f"Organization {opts['org']} not found.")
        total = 0
        for org in orgs:
            try:
                reports = ensure_annual_reports(
                    org,
                    opts["year"],
                    trigger="command",
                    force=opts["force"],
                    notify=not opts["no_notify"],
                    send_email=send_email,
                )
            except ValueError as e:
                raise CommandError(str(e))
            total += len(reports)
            if reports:
                self.stdout.write(f"{org.name}: " + ", ".join(r.title for r in reports))
        self.stdout.write(self.style.SUCCESS(f"Generated {total} reports."))
