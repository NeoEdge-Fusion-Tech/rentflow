"""The booking agreement shown on the customer's page.

DRAFT wording from the 29 Dec 2026 developer pack, waiting for a lawyer's
check. It is only used when BOOKING_AGREEMENT_ENABLED is on; until then the
customer just confirms the booking with their name.

agreement_document() returns the exact text as data, so the page, the PDF
and the saved record all use the same words.
"""

from io import BytesIO

from django.utils import timezone


def _money(booking, value):
    from .store_flow import money

    return money(booking, value)


def agreement_document(booking):
    from public_api.serializers import store_name

    from .store_flow import when

    org = booking.organization
    store = getattr(org, "booking_settings", None)
    shop = store_name(org)
    customer = booking.contact_name or (
        booking.client.business_name if booking.client else "the customer"
    )
    items = [
        f"{i.quantity_booked} x {i.product.name}"
        for i in booking.items.select_related("product")
    ]
    deposit = booking.deposit_due
    if deposit is None and store is not None:
        from .store_flow import deposit_for

        deposit = deposit_for(booking.total_amount, store.deposit_percent)
    contact = ". ".join(
        p
        for p in [
            ", ".join(x for x in [org.address or "", org.city or ""] if x),
            org.phone_number or "",
            org.email or "",
        ]
        if p
    )
    replacement = [
        f"{i.product.name}: {_money(booking, i.product.replacement_price)} each"
        for i in booking.items.select_related("product")
        if i.product.replacement_price
    ]
    late_fee = getattr(store, "late_fee_per_day", None)
    free_days = getattr(store, "free_cancel_days", 7)

    summary = [
        ("Items", ", ".join(items)),
        (
            "Dates",
            f"Pick up {when(booking, booking.pickup_date)}. "
            f"Return {when(booking, booking.return_date)}",
        ),
        ("Place", booking.address or booking.event_location or contact),
        ("Total price", f"{_money(booking, booking.total_amount)}. No other charges"),
        (
            "Payment",
            (
                f"Deposit of {_money(booking, deposit)}, as part of the price. "
                "The rest at pick-up"
                if deposit
                else "Paid at pick-up"
            ),
        ),
        ("Our contact", contact),
    ]
    money_rules = [
        (
            "If you cancel",
            f"Cancel at least {free_days} days before pick-up and you get "
            "everything back. After that we may keep only what your "
            "cancellation really costs us, and never more than your deposit. "
            "We'll show you how we worked it out. If you cancel because of a "
            "death or a hospital stay, we keep nothing, but we may ask for proof.",
        ),
        (
            "If we cancel",
            "We'll tell you straight away and refund everything you've paid.",
        ),
        (
            "If items are lost or damaged",
            "You pay the fair cost of repair. If an item is lost or can't be "
            "repaired, you pay its replacement price"
            + (f" ({'; '.join(replacement)})" if replacement else "")
            + ". Normal wear is free. You don't pay for faults we caused, or "
            "for damage that was there before.",
        ),
        (
            "If items come back late",
            (
                f"Each extra day costs {_money(booking, late_fee)} per item still "
                "with you, unless we agreed to it or caused the delay."
                if late_fee
                else "Tell us as soon as you can; we'll agree any extra days."
            ),
        ),
    ]
    promises = {
        "We promise to": [
            "Have the items ready on time, clean, working and as described.",
            "Keep the price, items and dates the same, unless you agree to a change.",
            "Put it right if something is wrong. Tell us as soon as you can. We'll "
            "repair, replace or refund the part you couldn't use.",
        ],
        "You promise to": [
            "Pay the amounts above on time.",
            "Look after the items, use them as they're meant to be used, and not "
            "lend them to anyone else.",
            "Return them on time, and tell us quickly if anything is lost, "
            "damaged or running late.",
        ],
        "We both agree to": [
            "Count and check the items together at pick-up and return, and take "
            "photos. We'll tell you about any damage within 2 days of return.",
            "Talk first if we disagree. Neither of us decides alone. You can still "
            "go to the consumer protection commission (FCCPC) or a court.",
        ],
    }
    footer = (
        "We'll pay any refund within 5 working days. If something outside our "
        "control stops the booking, such as a flood, we'll agree a new date or "
        "refund what you haven't used. Nothing here takes away your rights under "
        "Nigerian law. We use your details only for this booking and to meet our "
        "legal duties. NeoOps provides this page. It isn't part of this agreement "
        "and doesn't hold your money."
    )
    return {
        "parties": f'This agreement is between {shop} ("we") and {customer} ("you").',
        "summary": summary,
        "money_rules": money_rules,
        "promises": promises,
        "footer": footer,
        "ticks": {
            "rules": "I've read the money rules.",
            "agree": "I'm 18 or over and I agree to this agreement.",
        },
    }


def agreement_pdf(booking):
    """PDF of what the customer agreed to, for both sides."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

    doc = (booking.agreement or {}).get("wording") or agreement_document(booking)
    buf = BytesIO()
    styles = getSampleStyleSheet()
    body = styles["BodyText"]
    story = [Paragraph("Booking agreement", styles["Title"])]
    story.append(Paragraph(doc["parties"], body))
    story.append(Spacer(1, 8))
    for label, text in doc["summary"]:
        story.append(Paragraph(f"<b>{label}</b>: {text}", body))
    story.append(Spacer(1, 8))
    story.append(Paragraph("Money rules", styles["Heading3"]))
    for label, text in doc["money_rules"]:
        story.append(Paragraph(f"<b>{label}</b>: {text}", body))
    n = 1
    for heading, lines in doc["promises"].items():
        story.append(Paragraph(heading, styles["Heading3"]))
        for line in lines:
            story.append(Paragraph(f"{n}. {line}", body))
            n += 1
    story.append(Spacer(1, 8))
    story.append(Paragraph(doc["footer"], body))
    record = booking.agreement or {}
    if record.get("agreed_at"):
        story.append(Spacer(1, 12))
        story.append(
            Paragraph(
                f"Agreed by {record.get('name')} ({record.get('email') or 'no email'}, "
                f"{record.get('phone') or 'no phone'}) at {record.get('agreed_at')}.",
                body,
            )
        )
    story.append(
        Paragraph(f"Printed {timezone.now():%d %b %Y %H:%M} UTC", styles["Italic"])
    )
    SimpleDocTemplate(buf, pagesize=A4).build(story)
    buf.seek(0)
    return buf
