from django.contrib.auth.signals import user_logged_in
from django.dispatch import receiver

from .services import maybe_generate_due_reports


@receiver(user_logged_in, dispatch_uid="reports_generate_on_login")
def generate_due_reports_on_login(sender, user, **kwargs):
    """Backup for the New Year cron job: on the first login after the year
    closes, generate last year's reports if they don't exist yet. Does
    nothing (one indexed query) once they do."""
    if user.is_superuser:
        return
    maybe_generate_due_reports(getattr(user, "organization", None))
