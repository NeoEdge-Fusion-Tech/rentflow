from django.db.models.signals import post_save
from django.dispatch import receiver
from inventory.models import Booking
from .models import Payment, Invoice, Receipt
from django.db.models import Sum
from .utils import compute_invoice_totals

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


@receiver(post_save, sender=Booking)
def create_invoice_on_booking_creation(sender, instance, created, **kwargs):
    """
    Automatically create an Invoice record when a booking is created.
    """
    if created:
        default_bank = (
            instance.organization.bank_accounts.order_by("bank_account_id").first()
            if instance.organization
            else None
        )
        Invoice.objects.get_or_create(
            booking=instance,
            organization=instance.organization,
            defaults={
                "client": instance.client,
                "currency": (
                    instance.organization.currency if instance.organization else None
                ),
                "bank_account": default_bank,
                "show_bank_details": True,
                "title": instance.booking_title or "Invoice",
                "event_date": instance.pickup_date or instance.booking_date,
                "discount_amount": instance.discount_amount or 0,
                "discount_percentage": instance.discount_percentage or 0,
                "total_amount": instance.total_amount,
                "notes": "Thank you for your service",
                "status": "issued",
                "created_by": instance.created_by,
            },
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

            # Sync payment status to invoice
            if instance.payment_status == "paid" and invoice.status != "paid":
                invoice.status = "paid"
                updated_fields.append("status")
            elif instance.payment_status != "paid" and invoice.status == "paid":
                invoice.status = (
                    "issued"  # revert to issued if booking is no longer fully paid
                )
                updated_fields.append("status")

            if invoice.amount_paid != instance.amount_paid:
                invoice.amount_paid = instance.amount_paid
                # Invoice.save derives status from amount_paid; persist it.
                updated_fields += ["amount_paid", "status"]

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


@receiver(post_save, sender=Booking)
def create_payment_on_booking_paid(sender, instance, **kwargs):
    """
    Automatically create a completed Payment record when a booking is marked as 'paid'
    if no completed payment for the total amount exists yet.
    """
    if instance.payment_status == "paid":
        # Check if we already have completed payments for this booking
        existing_paid_total = (
            Payment.objects.filter(booking=instance, status="completed").aggregate(
                total=Sum("amount")
            )["total"]
            or 0
        )

        # If the total paid is less than the booking amount, create a payment for the difference
        if existing_paid_total < instance.total_amount:
            remaining = instance.total_amount - existing_paid_total
            Payment.objects.create(
                booking=instance,
                amount=remaining,
                status="completed",
                invoice_id=f"AUTO-INV-{instance.booking_id}",
                receipt_id=f"AUTO-REC-{instance.booking_id}",
            )


@receiver(post_save, sender=Payment)
def update_booking_paid_amount(sender, instance, **kwargs):
    """
    Sync the linked Booking's amount_paid when a payment status changes.

    Payments are the source of truth for amount_paid: callers create the
    Payment and must not also add its amount to the booking/invoice by hand,
    or it is counted twice. A booking-linked invoice gets its amount_paid from
    the booking's post_save sync; a standalone invoice is summed here.
    """
    if instance.invoice_record_id and not instance.booking_id:
        invoice = instance.invoice_record
        total_paid = (
            Payment.objects.filter(
                invoice_record=invoice, status="completed"
            ).aggregate(total=Sum("amount"))["total"]
            or 0
        )
        if invoice.amount_paid != total_paid:
            invoice.amount_paid = total_paid
            invoice.save(update_fields=["amount_paid", "status"])

    if instance.booking:
        booking = instance.booking
        total_paid = (
            Payment.objects.filter(booking=booking, status="completed").aggregate(
                total=Sum("amount")
            )["total"]
            or 0
        )

        if booking.amount_paid != total_paid:
            booking.amount_paid = total_paid
            booking.save(update_fields=["amount_paid", "payment_status"])
        else:
            # Booking already agrees, so its post_save sync won't run: bring
            # the booking's invoice in line directly.
            invoice = Invoice.objects.filter(booking=booking).first()
            if invoice and invoice.amount_paid != total_paid:
                invoice.amount_paid = total_paid
                invoice.save(update_fields=["amount_paid", "status"])


from django.db.models.signals import post_delete
from inventory.models import BookingItem, BookingItemUnit
from .models import InvoiceLineItem


def _unit_line_item_name(product, unit):
    if unit.name:
        return unit.name
    if unit.serial_number:
        return f"{product.name} ({unit.serial_number})"
    return product.name


def sync_booking_items_to_invoice(booking):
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
        if booked_units:
            for biu in booked_units:
                unit = biu.product_unit
                qty = biu.quantity or 1
                InvoiceLineItem.objects.create(
                    invoice=invoice,
                    name=_unit_line_item_name(item.product, unit),
                    description=accessory_note
                    or unit.description
                    or item.product.description
                    or "",
                    quantity=qty,
                    unit_price=item.unit_price,
                    total=item.unit_price * qty,
                    position=position,
                )
                position += 1
        else:
            InvoiceLineItem.objects.create(
                invoice=invoice,
                name=item.product.name,
                description=accessory_note or item.product.description or "",
                quantity=item.quantity_booked,
                unit_price=item.unit_price,
                total=item.total_price,
                position=position,
            )
            position += 1

    invoice.save(update_fields=_apply_invoice_totals(invoice))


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


@receiver(post_save, sender=Invoice)
def create_payment_on_invoice_paid(sender, instance, **kwargs):
    """
    Automatically create a completed Payment record when an invoice is marked as 'paid'
    if no completed payment for the total amount exists yet.
    """
    if instance.status == "paid":
        # Check if we already have completed payments for this invoice
        existing_paid_total = (
            Payment.objects.filter(
                invoice_record=instance, status="completed"
            ).aggregate(total=Sum("amount"))["total"]
            or 0
        )

        # If the total paid is less than the invoice amount, create a payment for the difference
        if existing_paid_total < instance.total_amount:
            remaining = instance.total_amount - existing_paid_total
            Payment.objects.create(
                booking=instance.booking,
                invoice_record=instance,
                organization=instance.organization,
                amount=remaining,
                status="completed",
                invoice_id=instance.invoice_number,
                receipt_id=f"AUTO-REC-INV-{instance.invoice_id}",
                created_by=instance.created_by,
            )
