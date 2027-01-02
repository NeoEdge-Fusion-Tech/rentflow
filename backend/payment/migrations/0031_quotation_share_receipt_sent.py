import uuid

from django.db import migrations, models


def fill_tokens(apps, schema_editor):
    Quotation = apps.get_model("payment", "Quotation")
    for q in Quotation.objects.filter(share_token__isnull=True).only("pk"):
        q.share_token = uuid.uuid4()
        q.save(update_fields=["share_token"])


class Migration(migrations.Migration):
    dependencies = [
        ("payment", "0030_invoice_event_type"),
    ]

    operations = [
        migrations.AddField(
            model_name="quotation",
            name="share_token",
            field=models.UUIDField(editable=False, null=True),
        ),
        migrations.RunPython(fill_tokens, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="quotation",
            name="share_token",
            field=models.UUIDField(
                db_index=True, default=uuid.uuid4, editable=False, unique=True
            ),
        ),
        migrations.AddField(
            model_name="receipt",
            name="sent_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="receipt",
            name="sent_to",
            field=models.EmailField(blank=True, default="", max_length=254),
        ),
    ]
