from decimal import Decimal
from rest_framework import generics, status
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.permissions import AllowAny
from django.shortcuts import get_object_or_404
from django.db import transaction
from django.utils import timezone

from inventory.models import Product, OrganizationBookingSettings, Booking, BookingItem
from inventory.batching import booking_batch
from inventory.pricing import hire_periods, hire_window, line_total
from users.models import Organization, Client
from notification.whatsapp import WhatsAppService
from .serializers import (
    PublicProductSerializer,
    PublicBookingSettingsSerializer,
    PublicBookingRequestSerializer,
    GlobalMarketplaceProductSerializer,
    PublicMarketplaceTagSerializer,
)
from inventory.models import MarketplaceTag
from loguru import logger
from .booking_payments import (
    booking_from_token,
    confirmation_payload,
    deposit_amount,
    finalize_payment,
    safe_return_url,
    send_booking_email,
    start_payment,
    verify_with_paystack,
)
from users.marketplace import marketplace_ready_q


def get_organization_by_identifier(identifier):
    if str(identifier).isdigit():
        return get_object_or_404(Organization, id=identifier)
    else:
        settings = get_object_or_404(
            OrganizationBookingSettings, public_url_slug=identifier
        )
        return settings.organization


class GlobalMarketplaceProductListView(generics.ListAPIView):
    serializer_class = GlobalMarketplaceProductSerializer
    permission_classes = [AllowAny]

    def get_queryset(self):
        return (
            Product.objects.filter(
                is_active=True, available_for_rental=True, organization__isnull=False
            )
            # Only vendors with a complete profile appear on the marketplace.
            .filter(marketplace_ready_q())
            .select_related(
                "organization",
                "organization__currency",
                "organization__booking_settings",
                "category",
            )
            .prefetch_related("units", "marketplace_tags")
        )


class GlobalMarketplaceTagListView(generics.ListAPIView):
    serializer_class = PublicMarketplaceTagSerializer
    permission_classes = [AllowAny]
    pagination_class = None
    queryset = MarketplaceTag.objects.filter(is_active=True)


class PublicProductListView(generics.ListAPIView):
    serializer_class = PublicProductSerializer
    permission_classes = [AllowAny]

    def get_queryset(self):
        identifier = self.kwargs["identifier"]
        org = get_organization_by_identifier(identifier)
        return (
            Product.objects.filter(
                organization=org, is_active=True, available_for_rental=True
            )
            .select_related(
                "organization__currency", "organization__booking_settings", "category"
            )
            .prefetch_related("units")
        )


class PublicBookingSettingsView(generics.RetrieveAPIView):
    serializer_class = PublicBookingSettingsSerializer
    permission_classes = [AllowAny]

    def get_object(self):
        identifier = self.kwargs["identifier"]
        org = get_organization_by_identifier(identifier)
        settings, _ = OrganizationBookingSettings.objects.get_or_create(
            organization=org
        )
        return settings


def _find_or_make_client(org, name, email, phone):
    """The same customer coming back is matched by email, then phone."""
    client = None
    if email:
        client = Client.objects.filter(organization=org, email__iexact=email).first()
    if client is None and phone:
        digits = "".join(c for c in phone if c.isdigit())[-10:]
        if len(digits) >= 7:
            client = Client.objects.filter(
                organization=org, phone_number__endswith=digits
            ).first()
    if client is None:
        parts = name.split()
        return Client.objects.create(
            organization=org,
            email=email or None,
            first_name=parts[0] if parts else "",
            last_name=" ".join(parts[1:]),
            business_name=name,
            phone_number=phone,
            client_type="individual",
        )
    changed = []
    if not client.business_name:
        client.business_name = name
        changed.append("business_name")
    if phone and not client.phone_number:
        client.phone_number = phone
        changed.append("phone_number")
    if email and not client.email:
        client.email = email
        changed.append("email")
    if changed:
        client.save(update_fields=changed)
    return client


def _store_title(event_name, data, contact_name):
    """A title the owner can recognise (S19): event name if given."""
    name = event_name
    kind = (data.get("event_type") or "").strip()
    first = name or kind
    return f"{first} for {contact_name}" if first else f"Store request: {contact_name}"


class PublicBookingRequestView(APIView):
    permission_classes = [AllowAny]

    @transaction.atomic
    def post(self, request, identifier):
        # Invoice lines and stock totals once, after every line is saved.
        with booking_batch():
            return self._post(request, identifier)

    def _post(self, request, identifier):
        org = get_organization_by_identifier(identifier)
        booking_settings, _ = OrganizationBookingSettings.objects.get_or_create(
            organization=org
        )
        if not booking_settings.is_accepting_requests:
            return Response(
                {"error": "This store is not accepting rental requests right now."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        serializer = PublicBookingRequestSerializer(
            data=request.data, context={"booking_settings": booking_settings}
        )

        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        data = serializer.validated_data
        # Paying comes later, after the owner says yes and the customer
        # agrees (inventory/store_flow.py): never on the first step.
        data.pop("pay_now", None)
        data.pop("return_url", None)
        email = (data.pop("email", "") or "").strip().lower()
        event_name = (data.pop("event_name", "") or "").strip()
        event_date = data.pop("event_date", None)
        if event_date:
            when_local = timezone.localtime(event_date, org.tzinfo)
            line = f"Event date: {when_local:%a %d %b %Y, %I:%M %p}"
            data["note_for_org"] = "\n".join(
                p for p in [line, data.get("note_for_org") or ""] if p
            )
        contact_name = (data.get("contact_name") or "").strip() or "Store customer"
        phone = (data.get("contact_phone") or "").strip()
        client = _find_or_make_client(org, contact_name, email, phone)
        items_data = data.pop("items")

        # The hire runs from setup to set down unless the customer gave
        # pickup and return times: either way the booking has real dates, so
        # its items can be held once the owner accepts (S13).
        data["pickup_date"] = data.get("pickup_date") or data.get("setup_date")
        data["return_date"] = data.get("return_date") or data.get("set_down_date")

        from inventory.models import ProductUnit, BookingItemUnit
        from inventory import store_flow

        booking = Booking.objects.create(
            organization=org,
            client=client,
            status="request",
            source="store",
            public_token=store_flow.new_token(),
            booking_title=_store_title(event_name, data, contact_name),
            **data,
        )

        total_amount = Decimal("0")
        for item in items_data:
            unit = get_object_or_404(
                ProductUnit, pk=item["product_unit_id"], product__organization=org
            )
            qty = item["quantity_booked"]
            price_unit = unit.unit or ""
            periods = (
                hire_periods(price_unit, *hire_window(booking)) if price_unit else 1
            )
            total_price = line_total(unit.rental_price, qty, periods)
            booking_item = BookingItem.objects.create(
                booking=booking,
                product=unit.product,
                organization=org,
                quantity_booked=qty,
                unit_price=unit.rental_price,
                price_unit=price_unit,
                periods=periods,
                total_price=total_price,
            )
            # The unit carries the quantity too: the invoice bills from it
            # (10 plates, not 1: S12).
            BookingItemUnit.objects.create(
                booking_item=booking_item,
                product_unit=unit,
                organization=org,
                quantity=qty,
            )
            total_amount += total_price

        from inventory.booking_accessories import sync_accessory_items

        if sync_accessory_items(booking):
            total_amount = sum(
                (i.total_price for i in booking.items.all()), Decimal("0")
            )
        booking.total_amount = total_amount
        booking.save()

        # Alerts the owner (bell + email) and emails the customer their link.
        store_flow.start_request(booking)

        if org.phone_number:
            WhatsAppService.send_template(
                to_phone_number=org.phone_number,
                template_name="new_booking_alert",
                language_code="en",
                components=[
                    {
                        "type": "body",
                        "parameters": [
                            {"type": "text", "text": contact_name},
                            {"type": "text", "text": str(booking.booking_id)},
                        ],
                    }
                ],
            )

        return Response(
            {
                "message": "Booking request sent.",
                "booking_id": booking.booking_id,
                "reply_by": booking.respond_by,
                "reply_by_text": store_flow.when(booking, booking.respond_by),
                "emailed": bool(email),
                # The private link, shown once to whoever just sent the
                # request, with a Copy button (fix list 10). Resending it
                # only ever goes to the customer's email.
                "link_token": booking.public_token,
            },
            status=status.HTTP_201_CREATED,
        )


class PublicPaymentVerifyView(APIView):
    """POST {reference}: called when Paystack sends the guest back."""

    permission_classes = [AllowAny]

    def post(self, request):
        reference = (request.data.get("reference") or "").strip()
        if not reference:
            return Response({"error": "Missing payment reference."}, status=400)
        data = verify_with_paystack(reference)
        booking = finalize_payment(reference, data, request=request)
        if booking is None:
            return Response(
                {
                    "error": "We couldn't confirm this payment yet. If you were "
                    "charged, contact the vendor with your reference."
                },
                status=400,
            )
        return Response(confirmation_payload(booking, request))


class PublicBookingDocumentView(APIView):
    """GET /public/bookings/<token>/<invoice|receipt>/ → PDF (signed link)."""

    permission_classes = [AllowAny]

    def get(self, request, token, kind):
        from django.http import FileResponse, Http404
        from payment.models import Invoice, Receipt
        from payment.utils import generate_invoice_pdf, generate_receipt_pdf

        if kind not in ("invoice", "receipt"):
            raise Http404()
        booking = booking_from_token(token)
        if booking is None:
            raise Http404("Link expired or invalid.")
        if kind == "invoice":
            doc = Invoice.objects.filter(booking=booking).first()
            if doc is None:
                raise Http404("No invoice yet.")
            buf, name = generate_invoice_pdf(doc), f"invoice_{doc.invoice_number}.pdf"
        else:
            doc = (
                Receipt.objects.filter(payment__booking=booking)
                .order_by("-created_at")
                .first()
            )
            if doc is None:
                raise Http404("No receipt yet.")
            buf, name = generate_receipt_pdf(doc), f"receipt_{doc.receipt_number}.pdf"
        return FileResponse(
            buf, as_attachment=False, filename=name, content_type="application/pdf"
        )
