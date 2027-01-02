from django.core.signals import request_started
from django.db.models.signals import post_delete, post_save, pre_delete
from django.dispatch import receiver
from inventory.models import Booking
from .models import Payment, Invoice, Receipt
from .utils import compute_invoice_totals
from . import ledger

# Invoices whose line items and totals still follow the booking. Once money
# has been taken (partially_paid / paid) or the invoice is cancelled, the
# invoice is left as it was issued.
INVOICE_SYNCABLE_STATUSES = ("draft", "issued")


def _apply_invoice_totals(invoice):
    """Recompute subtotal/tax/total from the invoice's line items.

    Sets the fields on `invoice` without saving and returns their names.
    """
    subtotal, _discount, tax_amount, total_amount = compute_invoice_totals(
        invoice.line_items.all(),
        discount_amount=invoice.discount_amount,
        discount_percentage=invoice.discount_percentage,
        tax_percentage=invoice.tax_percentage,
    )
    invoice.subtotal = subtotal
    invoice.tax_amount = tax_amount
    invoice.total_amount = total_amount
    return ["subtotal", "tax_amount", "total_amount"]


def booking_invoice_defaults(booking):
    org = booking.organization
    default_bank = (
        org.bank_accounts.order_by("bank_account_id").first() if org else None
    )
    return {
        "client": booking.client,
        "currency": org.currency if org else None,
        "bank_account": default_bank,
        "show_bank_details": True,
        "title": booking.booking_title or "Invoice",
        "event_date": booking.pickup_date or booking.booking_date,
        "event_type": booking.event_type or "",
        "discount_amount": booking.discount_amount or 0,
        "discount_percentage": booking.discount_percentage or 0,
        "total_amount": booking.total_amount,
        "notes": "Thank you for your service",
        "status": "issued",
        "created_by": booking.created_by,
    }


@receiver(post_save, sender=Booking)
def create_invoice_on_booking_creation(sender, instance, created, **kwargs):
    """
    An owner's own booking gets its invoice straight away. A store request
    gets one only when the customer agrees (inventory/store_flow.py), so
    requests are never revenue.
    """
    if created:
        if instance.source == "store":
            return
        Invoice.objects.get_or_create(
            booking=instance,
            organization=instance.organization,
            defaults=booking_invoice_defaults(instance),
        )
    else:
        # Keep the invoice in step with booking discounts and payments. The
        # invoice total is never copied from the booking: it is always computed
        # from the invoice's own line items so subtotal and total can't diverge.
        invoice = Invoice.objects.filter(booking=instance).first()
        if invoice:
            updated_fields = []
            # The booking and its invoice share one discount. Unlike line
            # items it follows the booking even after part payment (a discount
            # agreed later is normal); only a cancelled invoice is left alone.
            if invoice.status != "cancelled" and (
                invoice.discount_amount != (instance.discount_amount or 0)
                or invoice.discount_percentage != (instance.discount_percentage or 0)
            ):
                invoice.discount_amount = instance.discount_amount or 0
                invoice.discount_percentage = instance.discount_percentage or 0
                updated_fields += ["discount_amount", "discount_percentage", "status"]
                updated_fields += _apply_invoice_totals(invoice)

            # Money received is not copied here: the invoice and booking
            # each work it out from Payment records (payment/ledger.py).

            if updated_fields:
                invoice.save(update_fields=list(dict.fromkeys(updated_fields)))


@receiver(post_save, sender=Payment)
def create_receipt_on_payment_completion(sender, instance, **kwargs):
    """
    Automatically create a Receipt record when a payment is marked as 'completed'.
    """
    if instance.status == "completed":
        # Check if receipt already exists for this payment
        if not hasattr(instance, "receipt"):
            Receipt.objects.create(
                payment=instance,
                organization=instance.organization,
                amount=instance.amount,
                status="issued",
                created_by=instance.created_by,
            )


@receiver([post_save, post_delete], sender=Payment)
def refresh_paid_amounts(sender, instance, **kwargs):
    """Every payment saved or deleted re-derives what its booking and
    invoice have received. Nothing else writes amount_paid."""
    ledger.refresh_for_payment(instance)


from inventory.models import BookingItem, BookingItemUnit
from inventory.pricing import describe_periods
from .models import InvoiceLineItem


def _unit_line_item_name(product, unit):
    if unit.name:
        return unit.name
    if unit.serial_number:
        return f"{product.name} ({unit.serial_number})"
    return product.name


def sync_booking_items_to_invoice(booking):
    from inventory.batching import being_deleted, defer_invoice_sync

    # A booking that is being deleted takes its invoice with it: nothing to
    # rebuild (inventory/batching.py).
    if being_deleted(booking.pk):
        return
    # While a whole booking is being saved, rebuild its invoice once at the
    # end (inventory/batching.py), not once per line and unit.
    if defer_invoice_sync(booking.pk):
        return
    invoice = Invoice.objects.filter(booking=booking).first()
    # Only sync if invoice is in a mutable state
    if not invoice or invoice.status not in INVOICE_SYNCABLE_STATUSES:
        return

    # Clear existing items and recreate to ensure exact match
    invoice.line_items.all().delete()

    position = 0
    items = (
        booking.items.select_related("product", "parent_item__product")
        .prefetch_related("units__product_unit")
        .all()
    )
    # Each accessory line right after the item it goes with.
    items = sorted(
        items,
        key=lambda i: (
            i.parent_item_id or i.booking_item_id,
            i.parent_item_id is not None,
            i.booking_item_id,
        ),
    )
    for item in items:
        booked_units = list(item.units.all())
        # A product that goes out with another one says so on the invoice.
        accessory_note = ""
        if item.parent_item_id:
            accessory_note = (
                f"Included with {item.parent_item.product.name}"
                if not item.unit_price
                else f"Goes with {item.parent_item.product.name}"
            )
        # A line priced by hire length bills the whole hire per piece and
        # says how it was worked out ("15,000.00 per day x 7 days").
        periods = item.periods or 1
        hire_price = item.unit_price * periods
        hire_note = ""
        length = describe_periods(item.price_unit, periods)
        if length and item.unit_price:
            per = item.price_unit.replace("per_", "")
            hire_note = f"{item.unit_price:,.2f} per {per} × {length}"

        def describe(*fallbacks):
            text = accessory_note or next((f for f in fallbacks if f), "")
            return " · ".join(p for p in (text, hire_note) if p)

        if booked_units:
            for biu in booked_units:
                unit = biu.product_unit
                qty = biu.quantity or 1
                InvoiceLineItem.objects.create(
                    invoice=invoice,
                    name=_unit_line_item_name(item.product, unit),
                    description=describe(unit.description, item.product.description),
                    quantity=qty,
                    unit_price=hire_price,
                    total=hire_price * qty,
                    position=position,
                )
                position += 1
        else:
            InvoiceLineItem.objects.create(
                invoice=invoice,
                name=item.product.name,
                description=describe(item.product.description),
                quantity=item.quantity_booked,
                unit_price=hire_price,
                total=item.total_price,
                position=position,
            )
            position += 1

    invoice.save(update_fields=_apply_invoice_totals(invoice))


@receiver(pre_delete, sender=Booking)
def mark_booking_deleting(sender, instance, **kwargs):
    from inventory.batching import start_deleting

    start_deleting(instance.pk)


@receiver(post_delete, sender=Booking)
def unmark_booking_deleting(sender, instance, **kwargs):
    from inventory.batching import done_deleting

    done_deleting(instance.pk)


@receiver(request_started)
def forget_failed_deletes(sender, **kwargs):
    # A delete that failed and rolled back never reaches post_delete; don't
    # let its mark outlive the request on this worker thread.
    from inventory.batching import clear_deleting

    clear_deleting()


@receiver(post_save, sender=BookingItem)
def update_invoice_on_booking_item_save(sender, instance, **kwargs):
    if instance.booking:
        sync_booking_items_to_invoice(instance.booking)


@receiver(post_delete, sender=BookingItem)
def update_invoice_on_booking_item_delete(sender, instance, **kwargs):
    if getattr(instance, "booking", None):
        sync_booking_items_to_invoice(instance.booking)


@receiver(post_save, sender=BookingItemUnit)
def update_invoice_on_booking_item_unit_save(sender, instance, **kwargs):
    if instance.booking_item and instance.booking_item.booking:
        sync_booking_items_to_invoice(instance.booking_item.booking)


@receiver(post_delete, sender=BookingItemUnit)
def update_invoice_on_booking_item_unit_delete(sender, instance, **kwargs):
    booking_item = getattr(instance, "booking_item", None)
    if booking_item and getattr(booking_item, "booking", None):
        sync_booking_items_to_invoice(booking_item.booking)


# No signal makes up payments. An invoice or booking is paid because its
# Payment records add up (payment/ledger.py); a status alone never creates
# money. Marking paid by hand goes through record_payment for what is left.


@receiver(pre_delete, sender=Invoice)
def reopen_quote_when_its_invoice_goes(sender, instance, **kwargs):
    """A quote converted into this invoice is no longer converted once the
    invoice is deleted: back to accepted, so it can be converted again or
    deleted, and isn't counted as won (issue 76)."""
    from .models import Quotation

    Quotation.objects.filter(converted_invoice=instance, status="converted").update(
        status="accepted", converted_at=None
    )
