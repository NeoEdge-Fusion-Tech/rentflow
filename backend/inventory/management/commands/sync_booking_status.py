from django.core.management.base import BaseCommand
from django.db import transaction

from inventory.models import HANDOVER_STATUSES, Booking, handover_status


class Command(BaseCommand):
    help = (
        "Put bookings on the status their handover calls for: picked up once "
        "something is out, returned once everything is back. Dry run unless "
        "--apply is given."
    )

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Save the changes.")

    def handle(self, *args, **options):
        apply = options["apply"]
        bookings = (
            Booking.objects.filter(status__in=HANDOVER_STATUSES)
            .select_related("organization")
            .prefetch_related("items")
            .order_by("booking_id")
        )
        changes = 0
        with transaction.atomic():
            for booking in bookings:
                new_status = handover_status(booking)
                if not new_status or new_status == booking.status:
                    continue
                changes += 1
                self.stdout.write(
                    f"Booking #{booking.booking_id} ({booking.organization.name}): "
                    f"{booking.status} -> {new_status}"
                )
                if apply:
                    booking.status = new_status
                    booking.save(update_fields=["status"])
        verb = "Updated" if apply else "Would update"
        self.stdout.write(f"{verb} {changes} booking(s).")
