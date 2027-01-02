"""Fill each project's client from its first linked invoice (fix list 6)."""

from django.db import migrations


def backfill(apps, schema_editor):
    Event = apps.get_model("events", "Event")
    for event in Event.objects.filter(client__isnull=True):
        inv = event.invoices.filter(client__isnull=False).order_by("invoice_id").first()
        if inv is not None:
            event.client_id = inv.client_id
            event.save(update_fields=["client"])


class Migration(migrations.Migration):
    dependencies = [
        ("events", "0012_event_client_and_more"),
        ("payment", "0032_generalexpense_paid_now"),
    ]

    operations = [migrations.RunPython(backfill, migrations.RunPython.noop)]
