"""Generate, store and announce annual reports.

A year's reports are produced once per organization, on or after 1 January
of the following year in the organization's own time zone. Three things can
start that, and all go through `ensure_annual_reports`, which is idempotent:

* the scheduled job (Vercel Cron -> `AnnualReportCronView`, or the
  `generate_annual_reports` management command),
* `maybe_generate_due_reports`, called on login and on /users/me, so the
  reports still appear if the scheduled job didn't run,
* a super admin, from the API or the command, e.g. to backfill a year.
"""

import time

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.template.loader import render_to_string
from django.utils import timezone
from loguru import logger

from .builders import BUILDERS, headline
from .models import AnnualReport, AnnualReportRun


def due_year(org, now=None):
    """The most recent full year for `org`: last year in its time zone."""
    return (now or timezone.now()).astimezone(org.tzinfo).year - 1


def _org_existed_in(org, year):
    created = org.created_at
    if created is None:
        return True
    return created.astimezone(org.tzinfo).year <= year


def _auto_enabled_for(year):
    """Automatic runs only cover years from ANNUAL_REPORTS_FIRST_YEAR on, so
    launching the feature doesn't suddenly announce old years."""
    return year >= getattr(settings, "ANNUAL_REPORTS_FIRST_YEAR", 0)


def _is_empty(report_type, data):
    s = data.get("summary", {})
    if report_type == "financial":
        return not any(
            s.get(k)
            for k in ("revenue", "collected", "expenses", "invoice_count", "bookings")
        )
    return not (s.get("products") or s.get("bookings"))


# ---------------------------------------------------------------------------
# Who sees the reports
# ---------------------------------------------------------------------------


def can_view_reports(user, org):
    """Same rule as the `reports` module permission, for any organization."""
    from users.models import OrganizationMembership
    from users.permissions import module_allows

    if not user or not user.is_active or getattr(user, "is_deleted", False):
        return False
    if user.is_superuser or user.role == "admin":
        return True
    membership = (
        OrganizationMembership.objects.filter(
            user=user, organization=org, is_active=True
        )
        .select_related("role")
        .first()
    )
    if not membership or not membership.role:
        return False
    perms = membership.role.permissions or {}
    if "read" in (perms.get("_all") or []):
        return True
    return module_allows(perms.get("reports"), "read")


def report_recipients(org):
    from users.models import User

    candidates = (
        User.objects.filter(
            Q(organization=org)
            | Q(organizations=org)
            | Q(memberships__organization=org, memberships__is_active=True)
            | Q(pk=org.created_by_id),
            is_active=True,
            is_deleted=False,
            is_superuser=False,
        )
        .exclude(role="customer")
        .distinct()
    )
    return [u for u in candidates if can_view_reports(u, org)]


# ---------------------------------------------------------------------------
# Generation
# ---------------------------------------------------------------------------


def save_report(org, year, report_type, data, user=None):
    """Store a report's data, replacing an existing one for the same
    organization, year and type. Returns (report, created)."""
    currency = data.get("currency", {})
    fields = {
        "data": data,
        "currency_code": currency.get("code", ""),
        "currency_symbol": currency.get("symbol", ""),
        "generated_by": user,
    }
    existing = AnnualReport.objects.filter(
        organization=org, year=year, report_type=report_type
    ).first()
    if existing:
        for k, v in fields.items():
            setattr(existing, k, v)
        existing.save()
        AnnualReport.objects.filter(pk=existing.pk).update(generated_at=timezone.now())
        existing.refresh_from_db(fields=["generated_at"])
        return existing, False
    try:
        with transaction.atomic():
            return (
                AnnualReport.objects.create(
                    organization=org, year=year, report_type=report_type, **fields
                ),
                True,
            )
    except IntegrityError:  # created concurrently
        return (
            AnnualReport.objects.get(
                organization=org, year=year, report_type=report_type
            ),
            False,
        )


def ensure_annual_reports(
    org,
    year=None,
    *,
    trigger="schedule",
    user=None,
    force=False,
    notify=True,
    send_email=None,
):
    """Produce `org`'s reports for `year` (default: the year that just ended)
    unless they already exist. Returns the reports created or refreshed.

    `force` rebuilds existing reports from current data. `notify` sends the
    dashboard notification and email for newly created reports; `send_email`
    overrides the global email setting.
    """
    year = year or due_year(org)
    if year >= timezone.now().astimezone(org.tzinfo).year:
        raise ValueError(f"{year} has not ended yet for {org.name}.")
    if not force and not _org_existed_in(org, year):
        return []

    run, created = AnnualReportRun.objects.get_or_create(
        organization=org, year=year, defaults={"trigger": trigger}
    )
    if not created and not force:
        return []

    produced, new = [], []
    try:
        for report_type in AnnualReport.TYPES:
            exists = AnnualReport.objects.filter(
                organization=org, year=year, report_type=report_type
            ).exists()
            if exists and not force:
                continue
            data = BUILDERS[report_type](org, year)
            # Don't announce an empty report (e.g. no inventory at all).
            if not exists and _is_empty(report_type, data):
                continue
            report, was_created = save_report(org, year, report_type, data, user)
            produced.append(report)
            if was_created:
                new.append(report)
    except Exception:
        if created:
            run.delete()  # let a later attempt retry the whole year
        raise

    run.completed_at = timezone.now()
    if new and notify:
        notified, emailed = announce_reports(org, year, new, send_email=send_email)
        run.notified_users += notified
        run.emails_sent += emailed
        if emailed:
            run.emailed_at = timezone.now()
    run.save()
    logger.info(
        f"Annual reports {year} for org {org.pk} ({trigger}): "
        f"{len(produced)} produced, {len(new)} new."
    )
    return produced


def report_link(year):
    return f"/reports?year={year}"


def maybe_generate_due_reports(org, wait=False):
    """Cheap login-time check: generate last year's reports if nobody has.
    Never raises, so it can't break login.

    With `wait`, if another request is generating them right now, wait (up
    to ~15s) for it to finish, so the caller can show the new reports."""
    if org is None or not org.is_active or org.is_deleted:
        return
    try:
        year = due_year(org)
        if not _auto_enabled_for(year):
            return
        run = AnnualReportRun.objects.filter(organization=org, year=year).first()
        if run is not None:
            if wait and run.completed_at is None:
                _wait_for_run(run)
            return
        if not _org_existed_in(org, year):
            return
        ensure_annual_reports(org, year, trigger="login")
    except Exception as e:  # pragma: no cover - logged, never surfaced
        logger.exception(f"Annual report generation failed for org {org.pk}: {e}")


def _wait_for_run(run, timeout=15, interval=0.5):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        time.sleep(interval)
        current = AnnualReportRun.objects.filter(pk=run.pk).first()
        # Gone: the other attempt failed and rolled back. Done: finished.
        if current is None or current.completed_at is not None:
            return


def mark_report_notifications_read(user, org, year):
    """Once the user has opened (or dismissed) every report of `year`,
    clear the matching bell notification."""
    from notification.models import Notification

    remaining = (
        AnnualReport.objects.filter(organization=org, year=year)
        .exclude(viewed_by=user)
        .exists()
    )
    if not remaining:
        Notification.objects.filter(
            user=user, organization=org, link=report_link(year), is_read=False
        ).update(is_read=True)


def generate_due_reports_for_all(time_budget=None, send_email=None):
    """Scheduled job: every active organization whose year has closed.
    Stops after `time_budget` seconds; the next run (or a login) picks up
    the rest. Returns a summary dict."""
    from users.models import Organization

    started = time.monotonic()
    done = skipped = failed = 0
    remaining = 0
    orgs = Organization.objects.filter(is_active=True, is_deleted=False).select_related(
        "currency"
    )
    for org in orgs.iterator():
        year = due_year(org)
        if not _auto_enabled_for(year):
            continue
        if AnnualReportRun.objects.filter(organization=org, year=year).exists():
            skipped += 1
            continue
        if time_budget and time.monotonic() - started > time_budget:
            remaining += 1
            continue
        try:
            ensure_annual_reports(org, year, trigger="schedule", send_email=send_email)
            done += 1
        except Exception as e:
            failed += 1
            logger.exception(f"Annual report generation failed for org {org.pk}: {e}")
    return {
        "processed": done,
        "already_done": skipped,
        "failed": failed,
        "remaining": remaining,
    }


# ---------------------------------------------------------------------------
# Announcing
# ---------------------------------------------------------------------------


def emails_enabled():
    from users.models import GlobalConfig

    return GlobalConfig.get_settings().annual_report_emails_enabled


def _fmt_money(report, value):
    symbol = report.currency_symbol or (
        f"{report.currency_code} " if report.currency_code else ""
    )
    v = float(value or 0)
    return f"{'-' if v < 0 else ''}{symbol}{abs(v):,.2f}"


def _email_lines(report):
    h = headline(report.report_type, report.data)
    if report.report_type == "financial":
        return [
            ("Revenue", _fmt_money(report, h["revenue"])),
            ("Expenses", _fmt_money(report, h["expenses"])),
            ("Net profit", _fmt_money(report, h["profit"])),
        ]
    return [
        ("Inventory value", _fmt_money(report, h["inventory_value"])),
        ("Bookings", f"{h['bookings'] or 0:,}"),
        ("Rental revenue", _fmt_money(report, h["rental_revenue"])),
    ]


def announce_reports(org, year, reports, send_email=None):
    """Dashboard notification for everyone who can view reports, plus an
    email with the PDFs when enabled. Returns (notified, emailed)."""
    from notification.models import Notification
    from notification.services import EmailService

    from .pdf import generate_annual_report_pdf, pdf_filename

    recipients = report_recipients(org)
    if not recipients:
        return 0, 0
    names = " and ".join(r.get_report_type_display().lower() for r in reports)
    Notification.objects.bulk_create(
        [
            Notification(
                user=u,
                organization=org,
                title=f"Your {year} annual reports are ready",
                message=f"Your {names} for {year} are ready to view in Reports.",
                link=report_link(year),
            )
            for u in recipients
        ]
    )

    if send_email is None:
        send_email = emails_enabled()
    if not send_email:
        return len(recipients), 0

    attachments = []
    for r in reports:
        try:
            attachments.append(
                {"filename": pdf_filename(r), "content": generate_annual_report_pdf(r)}
            )
        except Exception as e:
            logger.exception(f"Annual report PDF failed for report {r.pk}: {e}")

    link = f"{settings.FRONTEND_URL}/reports?year={year}"
    subject = f"{org.name}: your {year} annual reports are ready"
    sections = [{"title": r.title, "lines": _email_lines(r)} for r in reports]
    emailed = 0
    for u in recipients:
        body_text = (
            f"Hello {u.first_name or 'there'},\n\n"
            f"{org.name}'s {names} for {year} are ready.\n\n"
            + "\n".join(
                f"{s['title']}: " + ", ".join(f"{k} {v}" for k, v in s["lines"])
                for s in sections
            )
            + f"\n\nView them in NeoOps: {link}"
        )
        body_html = render_to_string(
            "emails/annual_report.html",
            {
                "user": u,
                "org": org,
                "year": year,
                "sections": sections,
                "link": link,
                "has_attachments": bool(attachments),
            },
        )
        if EmailService.send(u.email, subject, body_text, body_html, attachments):
            emailed += 1
    return len(recipients), emailed


def refresh_saved_years(org, dates):
    """Rebuild the saved yearly reports of the years these dates fall in,
    e.g. after an expense's date changed (fix list 5). Years without a saved
    report, and the current year, are left alone."""
    if org is None:
        return
    years = {d.year for d in dates if d}
    saved = set(
        AnnualReport.objects.filter(organization=org, year__in=years).values_list(
            "year", flat=True
        )
    )
    for year in sorted(saved):
        try:
            ensure_annual_reports(org, year, trigger="manual", force=True, notify=False)
        except ValueError:
            continue
