import io
import os
from decimal import Decimal
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_CENTER
from reportlab.platypus import (
    SimpleDocTemplate,
    Table,
    TableStyle,
    Paragraph,
    Spacer,
    Image,
)
from reportlab.lib.units import inch
from django.db.models import Sum
import requests


def compute_period_totals(organization, start, end):
    """Dashboard P&L per currency for [start, end).

    Uses the same rules as Analytics (analytics.views.billed_invoices and
    expense_totals), so the two always agree: revenue is every billed
    invoice issued in the period, expenses go by their own date.
    """
    import datetime as _dt

    from analytics.views import Period, billed_invoices, expense_totals

    start_date = start.date() if hasattr(start, "date") else start
    end_date = end.date() if hasattr(end, "date") else end
    # [start, end) to the inclusive range Period takes.
    period = Period(start_date, end_date - _dt.timedelta(days=1), organization.tzinfo)

    org_currency = organization.currency.symbol if organization.currency else "$"
    currency_totals = {}

    def init_curr(sym):
        return currency_totals.setdefault(
            sym,
            {
                "total_revenue": Decimal("0"),
                "total_project_expenses": Decimal("0"),
                "total_general_expenses": Decimal("0"),
                "total_profit": Decimal("0"),
                "total_loss": Decimal("0"),
            },
        )

    for item in (
        billed_invoices(organization, period, all_currencies=True)
        .values("currency__symbol")
        .annotate(total=Sum("total_amount"))
    ):
        init_curr(item["currency__symbol"] or org_currency)["total_revenue"] += item[
            "total"
        ] or Decimal("0")
    # Credit notes take revenue back, in the month they're issued.
    from analytics.views import credit_notes

    for item in (
        credit_notes(organization, period, all_currencies=True)
        .values("invoice__currency__symbol")
        .annotate(total=Sum("amount"))
    ):
        init_curr(item["invoice__currency__symbol"] or org_currency)[
            "total_revenue"
        ] -= item["total"] or Decimal("0")

    # Expenses carry no currency: they are in the org's.
    project_exp, general_exp = expense_totals(organization, period)
    totals = init_curr(org_currency)
    totals["total_project_expenses"] += project_exp
    totals["total_general_expenses"] += general_exp

    for totals in currency_totals.values():
        net = (
            totals["total_revenue"]
            - totals["total_project_expenses"]
            - totals["total_general_expenses"]
        )
        totals["total_profit"] = net if net > 0 else Decimal("0")
        totals["total_loss"] = -net if net < 0 else Decimal("0")

    return currency_totals


def _load_logo_flowable(organization, size=1.1 * inch):
    """Loads the organization's uploaded logo from local path or URL."""
    try:
        if not organization.company_logo:
            return None

        # Try local file path first (works when MEDIA_ROOT is used)
        try:
            if hasattr(organization.company_logo, "path"):
                path = organization.company_logo.path
                if os.path.exists(path):
                    return Image(path, size, size)
        except Exception:
            pass

        # Fallback to URL (Cloudinary, S3, etc)
        if hasattr(organization.company_logo, "url"):
            url = organization.company_logo.url

            # Normalise protocol-relative URLs (//res.cloudinary.com/...)
            if url.startswith("//"):
                url = "https:" + url

            if url.startswith("http"):
                response = requests.get(url, timeout=10)
                if response.status_code == 200:
                    image_stream = io.BytesIO(response.content)
                    return Image(image_stream, size, size)
            else:
                # Relative local URL — resolve via MEDIA_ROOT
                from django.conf import settings as django_settings

                relative = url.lstrip("/")
                media_root = str(getattr(django_settings, "MEDIA_ROOT", ""))
                # Strip the MEDIA_URL prefix if present
                media_url_prefix = getattr(
                    django_settings, "MEDIA_URL", "/media/"
                ).lstrip("/")
                if relative.startswith(media_url_prefix):
                    relative = relative[len(media_url_prefix) :]
                local_path = os.path.join(media_root, relative)
                if os.path.exists(local_path):
                    return Image(local_path, size, size)
    except Exception as e:
        print(f"Error loading logo: {e}")

    return None


CHECKLIST_TYPE_LABELS = {
    "pre_event": "Pre-Event",
    "during_event": "During Event",
    "post_event": "Post-Event",
}


def generate_checklist_pdf(event, top_level_tasks):
    """
    Generates a PDF of an event's task checklist, grouped by checklist type,
    with subtasks indented beneath their parent.
    """
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        rightMargin=0.5 * inch,
        leftMargin=0.5 * inch,
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
    )
    styles = getSampleStyleSheet()
    organization = event.organization

    title_style = ParagraphStyle(
        "TitleStyle",
        parent=styles["Heading1"],
        fontSize=24,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=6,
        fontName="Helvetica-Bold",
    )
    subtitle_style = ParagraphStyle(
        "SubtitleStyle",
        parent=styles["Normal"],
        fontSize=10,
        textColor=colors.HexColor("#64748b"),
    )
    section_style = ParagraphStyle(
        "SectionStyle",
        parent=styles["Heading2"],
        fontSize=13,
        textColor=colors.white,
        fontName="Helvetica-Bold",
    )
    task_style = ParagraphStyle(
        "TaskStyle",
        parent=styles["Normal"],
        fontSize=10,
        textColor=colors.HexColor("#0f172a"),
        leading=14,
    )
    subtask_style = ParagraphStyle(
        "SubtaskStyle",
        parent=styles["Normal"],
        fontSize=9,
        textColor=colors.HexColor("#334155"),
        leftIndent=16,
        leading=13,
    )
    desc_style = ParagraphStyle(
        "DescStyle",
        parent=styles["Normal"],
        fontSize=8,
        textColor=colors.HexColor("#64748b"),
        leftIndent=16,
    )

    elements = []

    header_left = [Paragraph(f"{event.name} — Task Checklist", title_style)]
    if event.description:
        header_left.append(Paragraph(event.description, subtitle_style))

    header_right = []
    logo = _load_logo_flowable(organization, size=1.1 * inch)
    if logo:
        header_right.append(logo)

    top_table = Table([[header_left, header_right]], colWidths=[5.2 * inch, 2 * inch])
    top_table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("ALIGN", (1, 0), (1, 0), "RIGHT"),
            ]
        )
    )
    elements.append(top_table)
    elements.append(Spacer(1, 0.3 * inch))

    tasks_by_type = {"pre_event": [], "during_event": [], "post_event": []}
    for task in top_level_tasks:
        tasks_by_type.setdefault(task.checklist_type, []).append(task)

    for checklist_type in ["pre_event", "during_event", "post_event"]:
        tasks = tasks_by_type.get(checklist_type, [])

        section_header = Table(
            [[Paragraph(CHECKLIST_TYPE_LABELS[checklist_type], section_style)]],
            colWidths=[7.2 * inch],
        )
        section_header.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (0, 0), colors.HexColor("#0f172a")),
                    ("PADDING", (0, 0), (0, 0), 8),
                ]
            )
        )
        elements.append(section_header)
        elements.append(Spacer(1, 0.1 * inch))

        if not tasks:
            elements.append(Paragraph("No tasks in this section.", subtitle_style))
        else:
            for task in tasks:
                box = "☑" if task.is_done else "☐"
                due = (
                    f" — Due {task.due_date.strftime('%b %d, %Y %H:%M')}"
                    if task.due_date
                    else ""
                )
                elements.append(Paragraph(f"{box} {task.name}{due}", task_style))
                if task.description:
                    elements.append(Paragraph(task.description, desc_style))
                for sub in task.subtasks.all():
                    sub_box = "☑" if sub.is_done else "☐"
                    sub_due = (
                        f" — Due {sub.due_date.strftime('%b %d, %Y %H:%M')}"
                        if sub.due_date
                        else ""
                    )
                    elements.append(
                        Paragraph(f"{sub_box} {sub.name}{sub_due}", subtask_style)
                    )
                    if sub.description:
                        elements.append(Paragraph(sub.description, desc_style))
        elements.append(Spacer(1, 0.25 * inch))

    small_style = ParagraphStyle(
        "SmallStyle",
        parent=styles["Normal"],
        fontSize=8,
        textColor=colors.HexColor("#94a3b8"),
        alignment=TA_CENTER,
    )
    elements.append(Spacer(1, 0.2 * inch))
    elements.append(Paragraph("Powered by NeoOps", small_style))

    doc.build(elements)
    buffer.seek(0)
    return buffer
