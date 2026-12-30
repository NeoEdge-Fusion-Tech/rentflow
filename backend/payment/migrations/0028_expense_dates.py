from django.db import migrations


def date_undated_expenses(apps, schema_editor):
    """Expenses saved without a date get the day they were entered, so they
    show in "This month" and the date filters (issue 73)."""
    GeneralExpense = apps.get_model("payment", "GeneralExpense")
    for e in GeneralExpense.objects.filter(date__isnull=True).iterator():
        e.date = e.created_at.date()
        e.save(update_fields=["date"])


def give_invoices_due_dates(apps, schema_editor):
    """Invoices with no due date get one, as new ones do (issue 26): a
    booking's invoice is due at pickup, any other 7 days after it was made."""
    from datetime import timedelta

    Invoice = apps.get_model("payment", "Invoice")
    for inv in Invoice.objects.filter(due_date__isnull=True).select_related("booking"):
        pickup = inv.booking.pickup_date if inv.booking_id else None
        inv.due_date = pickup or (inv.issue_date or inv.created_at) + timedelta(days=7)
        inv.save(update_fields=["due_date"])


class Migration(migrations.Migration):
    dependencies = [("payment", "0027_document_counter")]

    operations = [
        migrations.RunPython(date_undated_expenses, migrations.RunPython.noop),
        migrations.RunPython(give_invoices_due_dates, migrations.RunPython.noop),
    ]
