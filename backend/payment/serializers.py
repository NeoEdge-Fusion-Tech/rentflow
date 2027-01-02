from decimal import Decimal

from rest_framework import serializers
from payables.serializers import FUNDING_FIELDS, FundingFieldsMixin
from users.mixins import TenantSerializerMixin
from .models import (
    Payment,
    Invoice,
    InvoiceLineItem,
    Quotation,
    QuotationLineItem,
    Receipt,
    SubscriptionPayment,
    GeneralExpense,
)
from .utils import compute_invoice_totals


def validate_ready_to_issue(serializer, data, draft_statuses, label, action):
    """
    A document may be saved as a draft while incomplete, but it can't leave
    draft (issued/sent/etc.) until it has a client, named line items and a
    total greater than zero. Checked on create, on a status change, and
    whenever line items/pricing are edited on a non-draft document.
    """
    instance = serializer.instance
    status = data.get("status", instance.status if instance else "draft")
    if status in draft_statuses:
        return

    pricing_fields = (
        "line_items",
        "discount_amount",
        "discount_percentage",
        "tax_percentage",
    )
    status_changed = instance is None or status != instance.status
    if not status_changed and not any(f in data for f in pricing_fields):
        return

    if "line_items" in data:
        line_items = data.get("line_items") or []
    elif instance is not None:
        line_items = list(instance.line_items.all())
    else:
        line_items = []

    def _field(name):
        if name in data:
            return data.get(name)
        return getattr(instance, name, 0) if instance is not None else 0

    errors = {}
    if not line_items:
        errors["line_items"] = (
            f"Add at least one line item before you {action} this {label}."
        )
    elif any(
        not (i.get("name") if isinstance(i, dict) else i.name) for i in line_items
    ):
        errors["line_items"] = "Every line item needs a name."
    else:
        _, _, _, total = compute_invoice_totals(
            line_items,
            discount_amount=_field("discount_amount"),
            discount_percentage=_field("discount_percentage"),
            tax_percentage=_field("tax_percentage"),
        )
        if total <= 0:
            errors["total_amount"] = (
                f"The {label} total must be greater than zero before you {action} it. "
                "Save it as a draft until the amounts are filled in."
            )
    if errors:
        raise serializers.ValidationError(errors)


from users.models import Organization, Subscription
from users.serializers import ClientSerializer, BankAccountSerializer


def client_display_name(client):
    """Business name, else full name, else contact name/email."""
    if client is None:
        return None
    is_individual = getattr(client, "client_type", None) == "individual"
    full_name = f"{client.first_name or ''} {client.last_name or ''}".strip()
    biz_name = (client.business_name or "").strip()
    contact = (client.contact_name or "").strip()
    email = (client.email or "").strip()

    candidates = (
        [full_name, biz_name, contact, email]
        if is_individual
        else [biz_name, full_name, contact, email]
    )
    for value in candidates:
        if value and str(value).strip().lower() != "none":
            return str(value).strip()
    return None


def document_client_name(obj):
    """Who an invoice/quotation is billed to: its client, else the linked
    booking's client or contact."""
    name = client_display_name(getattr(obj, "client", None))
    booking = getattr(obj, "booking", None)
    if not name and booking is not None:
        name = client_display_name(booking.client) or booking.contact_name
    return name or None


class SubscriptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = Subscription
        fields = ["subscription_id", "plan_name", "status", "current_period_end"]


class SubscriptionPaymentSerializer(serializers.ModelSerializer):
    organization_name = serializers.CharField(
        source="organization.name", read_only=True
    )
    organization_id = serializers.IntegerField(read_only=True)
    plan_name = serializers.CharField(
        source="subscription.plan_name", read_only=True, default=None
    )

    class Meta:
        model = SubscriptionPayment
        fields = "__all__"


class InvoiceLineItemSerializer(serializers.ModelSerializer):
    line_item_id = serializers.IntegerField(required=False)

    class Meta:
        model = InvoiceLineItem
        fields = [
            "line_item_id",
            "name",
            "description",
            "quantity",
            "unit_price",
            "total",
            "position",
        ]
        read_only_fields = ["total"]


class InvoiceSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    organization_id = serializers.IntegerField(read_only=True)
    invoice_number = serializers.CharField(
        required=False, allow_blank=True, allow_null=True
    )
    line_items = InvoiceLineItemSerializer(many=True, required=False)
    client_name = serializers.SerializerMethodField()
    client_details = serializers.SerializerMethodField()
    bank_account_details = BankAccountSerializer(source="bank_account", read_only=True)
    organization_name = serializers.CharField(
        source="organization.name", read_only=True
    )
    organization_logo = serializers.SerializerMethodField()
    currency_symbol = serializers.SerializerMethodField()
    amount_left = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True
    )
    recorded_payments = serializers.SerializerMethodField()
    # Corrections to a locked (paid) invoice.
    credit_notes = serializers.SerializerMethodField()
    credited = serializers.DecimalField(max_digits=20, decimal_places=2, read_only=True)
    net_total = serializers.DecimalField(
        max_digits=20, decimal_places=2, read_only=True
    )
    refund_due = serializers.DecimalField(
        max_digits=20, decimal_places=2, read_only=True
    )
    refunded = serializers.DecimalField(max_digits=20, decimal_places=2, read_only=True)
    # A booking cancelled after pickup can be refunded from its invoice.
    refund = serializers.SerializerMethodField()

    def get_refund(self, obj):
        booking = getattr(obj, "booking", None)
        if booking is None or booking.return_reason != "cancelled":
            return None
        return {
            "allowed": obj.refundable > 0 and obj.status != "cancelled",
            "max_amount": str(obj.refundable),
            "reason": booking.cancel_reason,
            "booking_id": booking.booking_id,
        }

    def get_credit_notes(self, obj):
        return [
            {
                "credit_note_id": c.credit_note_id,
                "number": c.number,
                "amount": str(c.amount),
                "reason": c.reason,
                "issue_date": c.issue_date,
                "refunded": c.refunded,
            }
            for c in obj.credit_notes.all()
        ]

    class Meta:
        model = Invoice
        fields = [
            "invoice_id",
            "share_token",
            "booking",
            "client",
            "client_name",
            "client_details",
            "title",
            "invoice_number",
            "issue_date",
            "due_date",
            "event_date",
            "event_type",
            "status",
            "currency",
            "currency_symbol",
            "bank_account",
            "bank_account_details",
            "show_bank_details",
            "subtotal",
            "discount_amount",
            "discount_percentage",
            "tax_percentage",
            "tax_amount",
            "total_amount",
            "amount_paid",
            "amount_left",
            "credit_notes",
            "credited",
            "net_total",
            "refund_due",
            "refunded",
            "refund",
            "notes",
            "line_items",
            "organization_name",
            "organization_id",
            "organization_logo",
            "recorded_payments",
        ]
        read_only_fields = [
            "share_token",
            "subtotal",
            "tax_amount",
            "total_amount",
            "amount_paid",
            "amount_left",
        ]

    def validate_invoice_number(self, value):
        # Numbers are unique across NeoOps; say so instead of failing on save.
        if not value:
            return value
        taken = Invoice.objects.filter(invoice_number=value)
        if self.instance is not None:
            taken = taken.exclude(pk=self.instance.pk)
        if taken.exists():
            raise serializers.ValidationError(
                "That number is already used. Leave it empty to get the next "
                "free number."
            )
        return value

    def get_organization_logo(self, obj):
        if obj.organization and obj.organization.company_logo:
            request = self.context.get("request")
            if request:
                return request.build_absolute_uri(obj.organization.company_logo.url)
            return obj.organization.company_logo.url
        return None

    def get_client_name(self, obj):
        return document_client_name(obj)

    def get_currency_symbol(self, obj):
        currency = obj.currency or (
            obj.organization.currency if obj.organization_id else None
        )
        return currency.symbol if currency else None

    def get_recorded_payments(self, obj):
        from django.contrib.contenttypes.models import ContentType

        from attachments.models import Attachment
        from attachments.serializers import AttachmentSerializer

        payments = list(obj.recorded_payments.filter(status="completed"))
        # Proof-of-payment files uploaded with each payment, one query.
        files = {}
        for a in Attachment.objects.filter(
            content_type=ContentType.objects.get_for_model(Payment),
            object_id__in=[p.pk for p in payments],
        ).select_related("uploaded_by"):
            files.setdefault(a.object_id, []).append(a)
        return [
            {
                "attachments": AttachmentSerializer(
                    files.get(p.pk, []), many=True, context=self.context
                ).data,
                "payment_id": p.payment_id,
                "amount": p.amount,
                "payment_date": p.payment_date,
                # receipt_id kept as the receipt *number* for compatibility.
                "receipt_id": (
                    p.receipt.receipt_number if hasattr(p, "receipt") else None
                ),
                "receipt_pk": p.receipt.receipt_id if hasattr(p, "receipt") else None,
                "receipt_sent_at": (
                    p.receipt.sent_at if hasattr(p, "receipt") else None
                ),
                "receipt_sent_to": (p.receipt.sent_to if hasattr(p, "receipt") else ""),
                "created_by": p.created_by.get_full_name() if p.created_by else None,
            }
            for p in payments
        ]

    def get_client_details(self, obj):
        client = obj.client or (obj.booking.client if obj.booking else None)
        if client:
            return ClientSerializer(client, context=self.context).data
        return None

    def validate(self, data):
        booking = data.get("booking") or (
            self.instance.booking if self.instance else None
        )
        client = (
            data.get("client")
            or (self.instance.client if self.instance else None)
            or (booking.client if booking else None)
        )
        if not client:
            raise serializers.ValidationError({"client": "A client is required."})
        if not data.get("client") and client:
            data["client"] = client
        # Never without a line item, even as a draft: on create, or when an
        # edit sends the list empty.
        if (not self.instance or "line_items" in data) and not data.get("line_items"):
            raise serializers.ValidationError(
                {"line_items": "Add at least one line item."}
            )
        # Due on or after the day it's issued (fix list 20).
        issued = data.get("issue_date", getattr(self.instance, "issue_date", None))
        due = data.get("due_date", getattr(self.instance, "due_date", None))
        if ("issue_date" in data or "due_date" in data) and issued and due:
            if due.date() < issued.date():
                raise serializers.ValidationError(
                    {"due_date": "The due date can't be before the issue date."}
                )
        validate_ready_to_issue(self, data, ("draft", "cancelled"), "invoice", "issue")
        return data

    def _apply_totals(self, instance, line_items_data):
        subtotal, discount_value, tax_amount, total_amount = compute_invoice_totals(
            line_items_data,
            discount_amount=instance.discount_amount,
            discount_percentage=instance.discount_percentage,
            tax_percentage=instance.tax_percentage,
        )
        instance.subtotal = subtotal
        instance.tax_amount = tax_amount
        instance.total_amount = total_amount

    def create(self, validated_data):
        line_items_data = validated_data.pop("line_items", [])
        if "notes" not in validated_data or validated_data.get("notes") is None:
            validated_data["notes"] = "Thank you for your service"
        if not validated_data.get("currency"):
            organization = validated_data.get("organization")
            if organization and organization.currency:
                validated_data["currency"] = organization.currency
        invoice = Invoice(**validated_data)
        self._apply_totals(invoice, line_items_data)
        invoice.save()

        for idx, item_data in enumerate(line_items_data):
            item_data.pop("line_item_id", None)
            InvoiceLineItem.objects.create(invoice=invoice, position=idx, **item_data)
        return invoice

    MONEY_FIELDS = (
        "discount_amount",
        "discount_percentage",
        "tax_percentage",
        "currency",
    )

    def _check_locked(self, instance, validated_data, line_items_data):
        """Money on an invoice is history: once it's fully paid its amounts
        can't change, and once anything is paid it can't go back to draft
        or drop below what was paid (issue 70). Corrections: cancel it and
        issue a new invoice, and record any refund."""
        from . import ledger

        paid = ledger.invoice_paid(instance)
        if paid <= 0:
            return
        if validated_data.get("status") == "draft":
            raise serializers.ValidationError(
                {"error": "This invoice has payments, so it can't go back to draft."}
            )
        if instance.status != "paid":
            return
        changed = [
            f
            for f in self.MONEY_FIELDS
            if f in validated_data and validated_data[f] != getattr(instance, f)
        ]
        if line_items_data is not None and not instance.booking_id:
            old = [
                (i.name, Decimal(i.quantity), Decimal(i.unit_price))
                for i in instance.line_items.order_by("position")
            ]
            new = [
                (
                    d.get("name"),
                    Decimal(str(d.get("quantity", 0))),
                    Decimal(str(d.get("unit_price", 0))),
                )
                for d in line_items_data
            ]
            if old != new:
                changed.append("line_items")
        if changed:
            raise serializers.ValidationError(
                {
                    "error": "This invoice is paid, so its amounts are locked. "
                    "To correct it, cancel it and issue a new one."
                }
            )

    def update(self, instance, validated_data):
        line_items_data = validated_data.pop("line_items", None)
        self._check_locked(instance, validated_data, line_items_data)
        if instance.booking_id:
            # A booking's invoice takes its items and prices from the booking
            # (kept in step by the booking-item signals). Price changes are
            # made with a discount instead, which is shared with the booking.
            line_items_data = None
            validated_data.pop("booking", None)

        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if line_items_data is not None:
            existing_items = {
                item.line_item_id: item for item in instance.line_items.all()
            }

            kept_items = []
            for idx, item_data in enumerate(line_items_data):
                item_id = item_data.pop("line_item_id", None)
                item_data["position"] = idx
                if item_id and item_id in existing_items:
                    item = existing_items.pop(item_id)
                    for attr, value in item_data.items():
                        setattr(item, attr, value)
                    item.save()
                    kept_items.append(item)
                else:
                    kept_items.append(
                        InvoiceLineItem.objects.create(invoice=instance, **item_data)
                    )

            # Remaining items were removed by the client
            for item in existing_items.values():
                item.delete()

            self._apply_totals(instance, kept_items)
        else:
            self._apply_totals(instance, instance.line_items.all())

        instance.save()
        if instance.booking_id:
            self._sync_discount_to_booking(instance)
        return instance

    @staticmethod
    def _sync_discount_to_booking(invoice):
        """A discount given on a booking's invoice is the booking's discount."""
        from inventory.booking_totals import recalculate_booking_total

        booking = invoice.booking
        if (
            booking.discount_amount == invoice.discount_amount
            and booking.discount_percentage == invoice.discount_percentage
        ):
            return
        booking.discount_amount = invoice.discount_amount
        booking.discount_percentage = invoice.discount_percentage
        recalculate_booking_total(booking)
        booking.save(
            update_fields=[
                "discount_amount",
                "discount_percentage",
                "total_amount",
                "payment_status",
            ]
        )


class QuotationLineItemSerializer(serializers.ModelSerializer):
    line_item_id = serializers.IntegerField(required=False)

    class Meta:
        model = QuotationLineItem
        fields = [
            "line_item_id",
            "name",
            "description",
            "quantity",
            "unit_price",
            "total",
            "position",
        ]
        read_only_fields = ["total"]


class QuotationSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    organization_id = serializers.IntegerField(read_only=True)
    quotation_number = serializers.CharField(
        required=False, allow_blank=True, allow_null=True
    )
    line_items = QuotationLineItemSerializer(many=True, required=False)
    client_name = serializers.SerializerMethodField()
    client_details = serializers.SerializerMethodField()
    bank_account_details = BankAccountSerializer(source="bank_account", read_only=True)
    organization_name = serializers.CharField(
        source="organization.name", read_only=True
    )
    organization_logo = serializers.SerializerMethodField()
    currency_symbol = serializers.SerializerMethodField()
    # Past its expiry date and not yet decided (issue 75).
    is_expired = serializers.SerializerMethodField()

    def get_is_expired(self, obj):
        from django.utils import timezone

        return (
            bool(
                obj.expiry_date
                and obj.expiry_date < timezone.now()
                and obj.status in ("draft", "sent", "expired")
            )
            or obj.status == "expired"
        )

    class Meta:
        model = Quotation
        fields = [
            "quotation_id",
            "booking",
            "client",
            "client_name",
            "client_details",
            "title",
            "quotation_number",
            "issue_date",
            "expiry_date",
            "status",
            "currency",
            "currency_symbol",
            "bank_account",
            "bank_account_details",
            "show_bank_details",
            "subtotal",
            "discount_amount",
            "discount_percentage",
            "tax_percentage",
            "tax_amount",
            "total_amount",
            "notes",
            "line_items",
            "organization_name",
            "organization_id",
            "organization_logo",
            "converted_invoice",
            "converted_at",
            "is_expired",
            "share_token",
        ]
        read_only_fields = [
            "subtotal",
            "tax_amount",
            "total_amount",
            "converted_invoice",
            "converted_at",
        ]

    def validate_quotation_number(self, value):
        # Numbers are unique across NeoOps; say so instead of failing on save.
        if not value:
            return value
        taken = Quotation.objects.filter(quotation_number=value)
        if self.instance is not None:
            taken = taken.exclude(pk=self.instance.pk)
        if taken.exists():
            raise serializers.ValidationError(
                "That number is already used. Leave it empty to get the next "
                "free number."
            )
        return value

    def get_organization_logo(self, obj):
        if obj.organization and obj.organization.company_logo:
            request = self.context.get("request")
            if request:
                return request.build_absolute_uri(obj.organization.company_logo.url)
            return obj.organization.company_logo.url
        return None

    def get_client_name(self, obj):
        return document_client_name(obj)

    def get_client_details(self, obj):
        client = obj.client or (obj.booking.client if obj.booking else None)
        if client:
            return ClientSerializer(client, context=self.context).data
        return None

    def get_currency_symbol(self, obj):
        currency = obj.currency or (
            obj.organization.currency if obj.organization_id else None
        )
        return currency.symbol if currency else None

    def validate(self, data):
        booking = data.get("booking") or (
            self.instance.booking if self.instance else None
        )
        client = (
            data.get("client")
            or (self.instance.client if self.instance else None)
            or (booking.client if booking else None)
        )
        if not client:
            raise serializers.ValidationError({"client": "A client is required."})
        if not data.get("client") and client:
            data["client"] = client
        # Never without a line item, even as a draft: on create, or when an
        # edit sends the list empty.
        if (not self.instance or "line_items" in data) and not data.get("line_items"):
            raise serializers.ValidationError(
                {"line_items": "Add at least one line item."}
            )
        validate_ready_to_issue(self, data, ("draft", "cancelled"), "quotation", "send")
        return data

    def _apply_totals(self, instance, line_items_data):
        subtotal, discount_value, tax_amount, total_amount = compute_invoice_totals(
            line_items_data,
            discount_amount=instance.discount_amount,
            discount_percentage=instance.discount_percentage,
            tax_percentage=instance.tax_percentage,
        )
        instance.subtotal = subtotal
        instance.tax_amount = tax_amount
        instance.total_amount = total_amount

    def create(self, validated_data):
        line_items_data = validated_data.pop("line_items", [])
        if "notes" not in validated_data or validated_data.get("notes") is None:
            validated_data["notes"] = "Thank you for your service"
        if not validated_data.get("currency"):
            organization = validated_data.get("organization")
            if organization and organization.currency:
                validated_data["currency"] = organization.currency
        quotation = Quotation(**validated_data)
        self._apply_totals(quotation, line_items_data)
        quotation.save()

        for idx, item_data in enumerate(line_items_data):
            item_data.pop("line_item_id", None)
            QuotationLineItem.objects.create(
                quotation=quotation, position=idx, **item_data
            )
        return quotation

    def update(self, instance, validated_data):
        line_items_data = validated_data.pop("line_items", None)
        if instance.booking_id:
            # A booking's invoice takes its items and prices from the booking
            # (kept in step by the booking-item signals). Price changes are
            # made with a discount instead, which is shared with the booking.
            line_items_data = None
            validated_data.pop("booking", None)

        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if line_items_data is not None:
            existing_items = {
                item.line_item_id: item for item in instance.line_items.all()
            }

            kept_items = []
            for idx, item_data in enumerate(line_items_data):
                item_id = item_data.pop("line_item_id", None)
                item_data["position"] = idx
                if item_id and item_id in existing_items:
                    item = existing_items.pop(item_id)
                    for attr, value in item_data.items():
                        setattr(item, attr, value)
                    item.save()
                    kept_items.append(item)
                else:
                    kept_items.append(
                        QuotationLineItem.objects.create(
                            quotation=instance, **item_data
                        )
                    )

            for item in existing_items.values():
                item.delete()

            self._apply_totals(instance, kept_items)
        else:
            self._apply_totals(instance, instance.line_items.all())

        instance.save()
        return instance


class ReceiptSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    organization_name = serializers.CharField(
        source="organization.name", read_only=True
    )
    breakdown = serializers.SerializerMethodField()

    def get_breakdown(self, obj):
        """Payment position as of this receipt (see payment.utils)."""
        from .utils import receipt_breakdown

        try:
            b = receipt_breakdown(obj)
        except Exception:
            return None
        cur = obj.organization.currency if obj.organization_id else None
        return {
            "invoice_number": b["invoice_number"],
            "booking_id": b["booking_id"],
            "client_name": b["client_name"],
            "total": str(b["total"]),
            "previously_paid": str(b["previously_paid"]),
            "this_payment": str(b["this_payment"]),
            "paid_to_date": str(b["paid_to_date"]),
            "balance": str(b["balance"]),
            "is_full": b["is_full"],
            "payment_date": b["payment_date"],
            "currency_symbol": cur.symbol if cur else "",
            "history": [
                {"date": h["date"], "amount": str(h["amount"]), "is_this": h["is_this"]}
                for h in b["history"]
            ],
        }

    class Meta:
        model = Receipt
        fields = [
            "receipt_id",
            "payment",
            "receipt_number",
            "issue_date",
            "status",
            "amount",
            "notes",
            "organization_name",
            "breakdown",
            "sent_at",
            "sent_to",
        ]
        # A receipt states what its payment was: the amount (and which
        # payment) can't be edited on the receipt, or the two would disagree.
        read_only_fields = [
            "receipt_number",
            "issue_date",
            "amount",
            "payment",
            "sent_at",
            "sent_to",
        ]


class PaymentSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    client_name = serializers.SerializerMethodField()
    booking_ref = serializers.CharField(source="booking.booking_id", read_only=True)
    invoice_number = serializers.CharField(
        source="invoice_record.invoice_number", read_only=True
    )
    receipt = ReceiptSerializer(read_only=True)
    currency_symbol = serializers.SerializerMethodField()

    def get_client_name(self, obj):
        if obj.booking:
            name = client_display_name(obj.booking.client) or obj.booking.contact_name
            if name:
                return name
        if obj.invoice_record:
            name = document_client_name(obj.invoice_record)
            if name:
                return name
        return "System Generated"

    def get_currency_symbol(self, obj):
        if obj.invoice_record and obj.invoice_record.currency:
            return obj.invoice_record.currency.symbol
        # Bookings carry no currency of their own: they use the org's.
        org = obj.organization or (obj.booking.organization if obj.booking else None)
        if org and org.currency:
            return org.currency.symbol
        if obj.organization and obj.organization.currency:
            return obj.organization.currency.symbol
        return "$"

    class Meta:
        model = Payment
        fields = [
            "payment_id",
            "booking",
            "booking_ref",
            "client_name",
            "amount",
            "status",
            "payment_date",
            "method",
            "note",
            "invoice_id",
            "invoice_record",
            "invoice_number",
            "receipt_id",
            "receipt",
            "currency_symbol",
        ]
        read_only_fields = [
            "payment_date",
            "invoice_id",
            "receipt_id",
            "currency_symbol",
        ]


class GeneralExpenseSerializer(
    TenantSerializerMixin, FundingFieldsMixin, serializers.ModelSerializer
):
    vendor_name = serializers.CharField(source="vendor.business_name", read_only=True)

    category_label = serializers.CharField(
        source="get_category_display", read_only=True
    )

    class Meta:
        model = GeneralExpense
        fields = [
            "general_expense_id",
            "organization",
            "expense_type",
            "vendor",
            "vendor_name",
            "name",
            "category",
            "category_label",
            "amount",
            "description",
            "date",
            "created_at",
            "updated_at",
            "created_by",
            *FUNDING_FIELDS,
        ]
        read_only_fields = ["created_at", "updated_at", "created_by", "organization"]
        extra_kwargs = {
            "name": {"required": False, "allow_blank": True},
            "expense_type": {"required": False},
        }

    def validate(self, data):
        data = self.validate_basics(data)
        return self.validate_funding(data)
