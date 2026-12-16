import uuid
from django.db import migrations, models


def populate_share_tokens(apps, schema_editor):
    Invoice = apps.get_model("payment", "Invoice")
    for inv in Invoice.objects.filter(share_token__isnull=True):
        inv.share_token = uuid.uuid4()
        inv.save(update_fields=["share_token"])


class Migration(migrations.Migration):
    dependencies = [
        ("payment", "0022_backfill_invoice_clients"),
    ]

    operations = [
        migrations.AddField(
            model_name="invoice",
            name="share_token",
            field=models.UUIDField(editable=False, null=True),
        ),
        migrations.RunPython(populate_share_tokens, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="invoice",
            name="share_token",
            field=models.UUIDField(
                db_index=True, default=uuid.uuid4, editable=False, unique=True
            ),
        ),
    ]
