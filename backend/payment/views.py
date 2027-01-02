from rest_framework import viewsets, status, filters, serializers
from inventory.permissions import PlanIncludes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
import django_filters.rest_framework as django_filters
from loguru import logger
from rest_framework.decorators import action
from rest_framework.response import Response
from django.http import FileResponse
from .models import (
    Payment,
    Invoice,
    InvoiceLineItem,
    Quotation,
    Receipt,
    SubscriptionPayment,
    GeneralExpense,
)
from .serializers import (
    PaymentSerializer,
    InvoiceSerializer,
    QuotationSerializer,
    ReceiptSerializer,
    SubscriptionPaymentSerializer,
    SubscriptionSerializer,
    GeneralExpenseSerializer,
)
from django.db.models import Sum, Count
from django.utils import timezone
from rest_framework.views import APIView
from rest_framework.permissions import AllowAny, IsAuthenticated, IsAdminUser
from users.permissions import HasModulePermission
from users.models import Organization, Subscription
from .utils import (
    generate_invoice_pdf,
    generate_quotation_pdf,
    generate_receipt_pdf,
    initialize_paystack_transaction,
    initialize_paystack_transaction_for_invoice,
    initialize_paystack_transaction_for_subscription,
    compute_invoice_totals,
)
from inventory.models import Booking
from users.mixins import TenantIsolationMixin
from config.pagination import StandardResultsSetPagination
from config.filters import DateRangeOrderingFilter


def parse_paid_on(value):
    """A payment date from a form: a date (YYYY-MM-DD) or an ISO datetime."""
    from datetime import datetime, time
    from datetime import timezone as dt_timezone

    from django.utils.dateparse import parse_date, parse_datetime

    if not value:
        return None
    value = str(value)
    when = parse_datetime(value)
    if when is None:
        day = parse_date(value)
        if day is None:
            return None
        # Midday, so the date survives any time-zone shift.
        when = datetime.combine(day, time(12))
    if timezone.is_naive(when):
        when = timezone.make_aware(when, dt_timezone.utc)
    return when


class PaymentViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Payment.objects.all()
    serializer_class = PaymentSerializer
    # The Payments page: every payment and Cash collected.
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "payments"

    @action(detail=False, methods=["post"])
    def create_payment_link(self, request):
        booking_id = request.data.get("booking_id")
        amount = request.data.get("amount")
        try:
            booking = Booking.objects.get(
                pk=booking_id, organization=request.user.organization
            )

            # Use client email for Paystack
            email = booking.client.email or request.user.email

            paystack_data = initialize_paystack_transaction(email, amount, booking_id)

            payment = Payment.objects.create(
                booking=booking,
                amount=amount,
                status="pending",
                method="paystack",
                created_by=request.user,
                # Reference from Paystack
                invoice_id=paystack_data["data"]["reference"],
            )

            return Response(
                {
                    "payment_id": payment.payment_id,
                    "payment_link": paystack_data["data"]["authorization_url"],
                    "reference": paystack_data["data"]["reference"],
                    "message": "Paystack payment link generated.",
                }
            )
        except Exception as e:
            logger.error(f"Error creating payment link: {str(e)}")
            return Response(
                {"error": "Failed to create payment link"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=False, methods=["post"])
    def create_subscription_link(self, request):
        plan_name = request.data.get("plan_name")
        if not plan_name:
            return Response({"error": "Plan name is required"}, status=400)

        from users.models import SubscriptionPlan

        plan = SubscriptionPlan.objects.filter(
            name__iexact=plan_name, is_active=True
        ).first()
        if not plan:
            return Response({"error": "Invalid or inactive plan selected"}, status=400)

        if plan.is_free or plan.price <= 0:
            return Response({"error": "Cannot pay for a free plan"}, status=400)

        amount = plan.price

        try:
            email = request.user.email
            org_id = (
                request.user.organization.id
                if hasattr(request.user, "organization") and request.user.organization
                else None
            )

            if not org_id:
                return Response(
                    {"error": "No organization attached to user."}, status=400
                )

            paystack_data = initialize_paystack_transaction_for_subscription(
                email, amount, org_id, plan_name
            )

            return Response(
                {
                    "payment_url": paystack_data["data"]["authorization_url"],
                    "reference": paystack_data["data"]["reference"],
                    "message": "Paystack subscription payment link generated.",
                }
            )
        except Exception as e:
            logger.error(f"Error creating subscription payment link: {str(e)}")
            return Response(
                {"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )


class SubscriptionPaymentViewSet(viewsets.ModelViewSet):
    queryset = SubscriptionPayment.objects.all()
    serializer_class = SubscriptionPaymentSerializer
    permission_classes = [IsAuthenticated]
    pagination_class = StandardResultsSetPagination
    filter_backends = [
        django_filters.DjangoFilterBackend,
        filters.SearchFilter,
        DateRangeOrderingFilter,
    ]
    date_filter_fields = {
        "created": {"field": "payment_date"},
        "updated": {"field": "updated_at"},
    }
    filterset_fields = ["status"]
    amount_filter_field = "amount"
    search_fields = ["reference", "organization__name", "notes"]

    def get_queryset(self):
        user = self.request.user
        if user.is_superuser:
            qs = SubscriptionPayment.objects.select_related(
                "organization", "subscription"
            )
            org_id = self.request.query_params.get("organization")
            return qs.filter(organization_id=org_id) if org_id else qs
        if hasattr(user, "organization") and user.organization:
            return SubscriptionPayment.objects.filter(
                organization=user.organization
            ).order_by("-payment_date")
        return SubscriptionPayment.objects.none()


class SuperAdminRevenueAPIView(APIView):
    permission_classes = [IsAdminUser]

    def get(self, request):
        # Group revenue by the organization's currency symbol
        revenue_qs = (
            SubscriptionPayment.objects.filter(status="successful")
            .values("organization__currency__symbol", "currency")
            .annotate(total=Sum("amount"))
        )

        revenue_dict = {}
        for row in revenue_qs:
            # Prefer the linked currency symbol, fall back to the stored currency code
            sym = row["organization__currency__symbol"] or row["currency"] or "$"
            revenue_dict[sym] = revenue_dict.get(sym, 0.0) + float(row["total"] or 0)

        total_revenue_by_currency = [
            {"symbol": sym, "total": total} for sym, total in revenue_dict.items()
        ]
        if not total_revenue_by_currency:
            total_revenue_by_currency = [{"symbol": "$", "total": 0}]

        active_subscriptions = Subscription.objects.filter(status="active").count()

        # Breakdown by plan
        plan_breakdown = list(
            Subscription.objects.values("plan_name").annotate(
                count=Count("subscription_id")
            )
        )

        recent_payments = SubscriptionPaymentSerializer(
            SubscriptionPayment.objects.filter(status="successful").order_by(
                "-payment_date"
            )[:10],
            many=True,
        ).data

        return Response(
            {
                "total_revenue_by_currency": total_revenue_by_currency,
                "active_subscriptions": active_subscriptions,
                "plan_breakdown": plan_breakdown,
                "recent_payments": recent_payments,
            }
        )


class OrganizationSubscriptionAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not hasattr(request.user, "organization") or not request.user.organization:
            return Response(
                {"error": "No organization attached"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        org = request.user.organization
        subscription = getattr(org, "subscription", None)
        sub_data = SubscriptionSerializer(subscription).data if subscription else None

        return Response(
            {
                "organization_name": org.name,
                "subscription_plan": org.subscription_plan,
                "subscription_details": sub_data,
            }
        )


def issue_on_download(viewset, request, document, target_status):
    """A real download (``?issue=1``) of a draft issues it: invoices become
    "issued", quotations "sent". Previews don't pass the flag, so viewing a
    draft never changes it. Goes through the serializer, so the usual rules
    apply (client, named line items, total above zero); if they fail, the
    draft stays a draft and the reason is returned instead.

    Returns (new_status or None, blocked_reason or None).
    """
    if request.query_params.get("issue") not in ("1", "true"):
        return None, None
    if document.status != "draft":
        return None, None
    serializer = viewset.get_serializer(
        document, data={"status": target_status}, partial=True
    )
    if serializer.is_valid():
        serializer.save()
        return target_status, None
    errors = serializer.errors
    first = next(iter(errors.values()), "")
    if isinstance(first, (list, tuple)):
        first = first[0] if first else ""
    return None, str(first) or "This document isn't ready to issue yet."


def _with_issue_headers(response, new_status, blocked):
    # Exposed via CORS_EXPOSE_HEADERS so the app can refresh or warn.
    if new_status:
        response["X-Document-Status"] = new_status
    if blocked:
        response["X-Issue-Blocked"] = blocked.replace("\n", " ")[:300]
    return response


class InvoiceViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Invoice.objects.all()
    serializer_class = InvoiceSerializer
    # Recording a payment on an invoice is an invoice change (invoices write).
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "invoices"
    pagination_class = StandardResultsSetPagination
    filter_backends = [
        django_filters.DjangoFilterBackend,
        filters.SearchFilter,
        DateRangeOrderingFilter,
    ]
    date_filter_fields = {
        "created": {"field": "created_at"},
        "updated": {"field": "updated_at"},
        "paid": {"payments": "recorded_payments"},
    }
    filterset_fields = ["booking", "client", "status"]
    amount_filter_field = "total_amount"
    # Search by number, title, client, linked booking, line items or (for
    # super admins) organization.
    search_fields = [
        "invoice_number",
        "organization__name",
        "title",
        "client__business_name",
        "client__first_name",
        "client__last_name",
        "client__email",
        "client__contact_name",
        "client__phone_number",
        "booking__booking_title",
        "booking__contact_name",
        "line_items__name",
    ]

    def get_queryset(self):
        qs = super().get_queryset()
        status_param = self.request.query_params.get("status")
        # Trashed invoices are hidden from the list, but still reachable by
        # id (so they can be viewed, restored or permanently deleted).
        if not status_param and self.action == "list":
            qs = qs.exclude(status="cancelled")
        return qs.select_related(
            "client", "organization", "currency", "bank_account", "booking"
        ).prefetch_related(
            "line_items",
            "recorded_payments__receipt",
            "recorded_payments__created_by",
            "credit_notes",
        )

    @action(detail=False, methods=["post"])
    def upload_and_extract(self, request):
        if "file" not in request.FILES:
            return Response({"error": "No file uploaded"}, status=400)

        file_obj = request.FILES["file"]
        file_bytes = file_obj.read()
        file_type = file_obj.content_type

        from payment.utils import extract_invoice_data

        extracted_data = extract_invoice_data(file_bytes, file_type)

        return Response(extracted_data)

    def perform_create(self, serializer):
        user = self.request.user
        if (
            not user.is_superuser
            and hasattr(user, "organization")
            and user.organization
        ):
            org = user.organization
            from django.utils import timezone
            from rest_framework.exceptions import PermissionDenied
            from users.models import SubscriptionPlan

            from users.subscriptions import effective_plan_name

            plan_name = effective_plan_name(org)

            plan = None
            if plan_name:
                plan = SubscriptionPlan.objects.filter(
                    name__iexact=plan_name, is_active=True
                ).first()
            if not plan:
                plan = SubscriptionPlan.objects.filter(is_free=True).first()

            if plan:
                if not plan.has_invoice:
                    raise PermissionDenied(
                        "Your current subscription plan does not include the Invoicing module. Please upgrade to continue."
                    )

                if not serializer.validated_data.get("booking"):
                    quota = plan.max_invoices_per_month
                    if quota != -1:
                        now = timezone.now()
                        current_month_invoices = Invoice.objects.filter(
                            organization=org,
                            booking__isnull=True,
                            created_at__year=now.year,
                            created_at__month=now.month,
                        ).count()

                        if current_month_invoices >= quota:
                            raise PermissionDenied(
                                f"You have reached your limit of {quota} standalone invoices per month. Please upgrade your plan or contact support to continue."
                            )

        kwargs = {"created_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_destroy(self, instance):
        from rest_framework.exceptions import ValidationError, PermissionDenied

        if instance.status == "cancelled":
            if self.request.user.role != "admin":
                raise PermissionDenied(
                    "Only organization admins can permanently delete invoices from the trash."
                )
            from inventory.delete_rules import invoice_delete_problem

            problem = invoice_delete_problem(instance)
            if problem:
                raise ValidationError({"error": problem})
            super().perform_destroy(instance)
        elif instance.status != "draft":
            # Issued/sent/paid invoices are records that were shared with a
            # client; only drafts can be deleted.
            raise ValidationError(
                f"Only draft invoices can be deleted. This invoice is "
                f"{instance.get_status_display().lower()}."
            )
        else:
            instance.status = "cancelled"  # move to trash
            instance.save()

    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        """Take an invoice out of the trash, back to a draft (issue 72)."""
        invoice = self.get_object()
        if invoice.status != "cancelled":
            return Response({"error": "This invoice isn't in the trash."}, status=400)
        invoice.status = "draft"
        invoice.save()
        return Response({"message": f"{invoice.invoice_number} is back as a draft."})

    @action(detail=False, methods=["delete"])
    def empty_trash(self, request):
        from rest_framework.exceptions import PermissionDenied

        if request.user.role != "admin":
            raise PermissionDenied("Only organization admins can empty the trash.")

        org = request.user.organization
        trash = Invoice.objects.filter(organization=org, status="cancelled")
        # An invoice with payments stays, or its payments would be left with
        # no invoice (and still count in Cash collected).
        kept = trash.filter(recorded_payments__isnull=False).distinct()
        kept_count = kept.count()
        deleted = trash.exclude(pk__in=kept.values("pk"))
        count = deleted.count()
        deleted.delete()
        message = f"{count} invoice{'s' if count != 1 else ''} permanently deleted."
        if kept_count:
            message += (
                f" {kept_count} with payments recorded "
                f"{'were' if kept_count != 1 else 'was'} kept."
            )
        return Response({"message": message, "kept": kept_count}, status=200)

    @action(detail=True, methods=["post"])
    def credit_note(self, request, pk=None):
        """POST {amount, reason}: correct an invoice that has money on it
        (paid invoices are locked). It lowers what the invoice is worth and
        revenue in the month it's issued; any overpayment becomes a refund
        due to the client."""
        from decimal import Decimal, InvalidOperation

        from .models import CreditNote

        invoice = self.get_object()
        if invoice.status not in ("paid", "partially_paid", "issued"):
            return Response(
                {
                    "error": "Credit notes are for issued or paid invoices. Edit "
                    "a draft directly."
                },
                status=400,
            )
        if invoice.status == "issued" and not invoice.amount_paid:
            return Response(
                {
                    "error": "Nothing has been paid on this invoice yet, so you "
                    "can still edit it instead."
                },
                status=400,
            )
        try:
            amount = Decimal(str(request.data.get("amount"))).quantize(Decimal("0.01"))
        except (InvalidOperation, TypeError, ValueError):
            return Response({"error": "Enter the amount to credit."}, status=400)
        reason = (request.data.get("reason") or "").strip()
        if not reason:
            return Response({"error": "Say why, e.g. item not supplied."}, status=400)
        room = invoice.net_total
        if amount <= 0 or amount > room:
            return Response(
                {"error": f"Credit between 0.01 and {room:,.2f}."}, status=400
            )
        note = CreditNote.objects.create(
            invoice=invoice,
            organization=invoice.organization,
            amount=amount,
            reason=reason[:255],
            created_by=request.user,
        )
        invoice.refresh_from_db()
        return Response(
            {
                "message": f"{note.number} issued for {amount:,.2f}.",
                "invoice": self.get_serializer(invoice).data,
            },
            status=201,
        )

    @action(detail=True, methods=["post"])
    def refund(self, request, pk=None):
        """POST {amount, reason?}: give money back on the invoice of a booking
        that was cancelled after pickup (its items checked in with the reason
        "cancelled"). Recorded as a credit note already marked refunded, so
        it also comes off revenue."""
        from decimal import Decimal, InvalidOperation

        from .models import CreditNote

        invoice = self.get_object()
        booking = invoice.booking
        if booking is None or booking.return_reason != "cancelled":
            return Response(
                {
                    "error": "Refunds here are for bookings cancelled after "
                    'pickup: check the items in with the reason "Booking '
                    'cancelled" first.'
                },
                status=400,
            )
        room = invoice.refundable
        if invoice.status == "cancelled" or room <= 0:
            return Response(
                {"error": "There's no money on this invoice left to refund."},
                status=400,
            )
        try:
            amount = Decimal(str(request.data.get("amount"))).quantize(Decimal("0.01"))
        except (InvalidOperation, TypeError, ValueError):
            return Response({"error": "Enter the amount to refund."}, status=400)
        if amount <= 0 or amount > room:
            return Response(
                {"error": f"Refund between 0.01 and {room:,.2f}."}, status=400
            )
        reason = (request.data.get("reason") or "").strip() or (
            booking.cancel_reason or "Booking cancelled after pickup"
        )
        note = CreditNote.objects.create(
            invoice=invoice,
            organization=invoice.organization,
            amount=amount,
            reason=f"Refund: {reason}"[:255],
            refunded=True,
            created_by=request.user,
        )
        booking.refund_state = "paid"
        booking.refund_due = (booking.refund_due or 0) + amount
        booking.save(update_fields=["refund_state", "refund_due"])
        invoice = self.get_queryset().get(pk=invoice.pk)
        return Response(
            {
                "message": f"Refund of {amount:,.2f} recorded ({note.number}).",
                "invoice": self.get_serializer(invoice).data,
            },
            status=201,
        )

    @action(
        detail=True, methods=["post"], url_path=r"credit_note/(?P<note_id>\d+)/refunded"
    )
    def credit_note_refunded(self, request, pk=None, note_id=None):
        """Mark the money for a credit note as paid back to the client."""
        invoice = self.get_object()
        note = invoice.credit_notes.filter(pk=note_id).first()
        if note is None:
            return Response({"error": "Credit note not found."}, status=404)
        note.refunded = True
        note.save(update_fields=["refunded"])
        return Response({"message": f"{note.number} marked as refunded."})

    @action(
        detail=True,
        methods=["post"],
        parser_classes=[JSONParser, MultiPartParser, FormParser],
    )
    def record_payment(self, request, pk=None):
        """Body: amount, plus an optional `receipt` file (multipart) with the
        client's proof of payment. The payment and its receipt are saved
        together: a rejected file records nothing."""
        invoice = self.get_object()
        amount = request.data.get("amount")
        receipt_file = request.FILES.get("receipt")
        receipt_mime = None
        if receipt_file is not None:
            from attachments.serializers import validate_upload

            try:
                receipt_mime = validate_upload(receipt_file)
            except serializers.ValidationError as e:
                detail = e.detail[0] if isinstance(e.detail, list) else e.detail
                return Response({"error": str(detail)}, status=400)

        from . import ledger

        try:
            ledger.record_payment(
                invoice=invoice,
                amount=amount,
                user=request.user,
                method=request.data.get("method") or "",
                paid_on=parse_paid_on(request.data.get("payment_date")),
                note=request.data.get("note") or request.data.get("notes") or "",
                receipt_file=receipt_file,
                receipt_mime=receipt_mime,
            )
        except ledger.PaymentError as e:
            return Response({"error": str(e)}, status=400)

        invoice.refresh_from_db()
        return Response(InvoiceSerializer(invoice, context={"request": request}).data)

    @action(detail=False, methods=["get"])
    def prefill(self, request):
        """
        Returns an unsaved draft payload (client, line items, discount) built
        from a booking, for the frontend Invoice editor to populate. Creates
        nothing.
        """
        booking_id = request.query_params.get("booking_id")
        try:
            booking = Booking.objects.get(
                pk=booking_id, organization=request.user.organization
            )
        except Booking.DoesNotExist:
            return Response({"error": "Booking not found."}, status=404)

        line_items = []
        for item in (
            booking.items.select_related("product")
            .prefetch_related("units__product_unit")
            .all()
        ):
            booked_units = list(item.units.all())
            if booked_units:
                for biu in booked_units:
                    unit = biu.product_unit
                    name = (
                        unit.name
                        if unit.name
                        else (
                            f"{item.product.name} ({unit.serial_number})"
                            if unit.serial_number
                            else item.product.name
                        )
                    )
                    line_items.append(
                        {
                            "name": name,
                            "description": unit.description
                            or item.product.description
                            or "",
                            "quantity": biu.quantity or 1,
                            "unit_price": item.unit_price,
                        }
                    )
            else:
                line_items.append(
                    {
                        "name": item.product.name,
                        "description": item.product.description or "",
                        "quantity": item.quantity_booked,
                        "unit_price": item.unit_price,
                    }
                )

        default_bank = (
            booking.organization.bank_accounts.order_by("bank_account_id").first()
            if booking.organization
            else None
        )

        return Response(
            {
                "booking": booking.booking_id,
                "client": booking.client_id,
                "client_name": booking.client.business_name
                or f"{booking.client.first_name} {booking.client.last_name}".strip(),
                "bank_account": default_bank.bank_account_id if default_bank else None,
                "line_items": line_items,
                "discount_amount": booking.discount_amount,
                "discount_percentage": booking.discount_percentage,
                "title": booking.booking_title,
                "event_type": booking.event_type or "",
                "event_date": (
                    booking.pickup_date.date().isoformat()
                    if booking.pickup_date
                    else None
                ),
            }
        )

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        from .models import peek_document_number

        user = request.user
        if not hasattr(user, "organization") or not user.organization:
            return Response({"error": "No organization attached"}, status=400)

        last_invoice = (
            Invoice.objects.filter(organization=user.organization)
            .order_by("-created_at", "-invoice_id")
            .first()
        )
        if last_invoice and last_invoice.invoice_number:
            return Response(
                {
                    "last_invoice_number": last_invoice.invoice_number,
                    "last_issue_date": last_invoice.issue_date,
                    # Numbers never repeat (DocumentCounter), so this can be
                    # higher than the last one saved.
                    "next_invoice_number": peek_document_number(
                        Invoice, user.organization, "invoice_number", "INV"
                    ),
                }
            )
        return Response(
            {
                "last_invoice_number": None,
                "last_issue_date": None,
                "next_invoice_number": peek_document_number(
                    Invoice, user.organization, "invoice_number", "INV"
                ),
            }
        )

    @action(detail=True, methods=["post"])
    def generate_payment_link(self, request, pk=None):
        """
        Generates a Paystack payment link for this invoice.
        Only applicable when the client is Nigerian (NGN currency).
        Returns the authorization_url to share with the client.
        """
        invoice = self.get_object()

        if invoice.status == "paid":
            return Response({"error": "Invoice is already paid."}, status=400)

        if not invoice.client:
            return Response({"error": "Invoice has no client attached."}, status=400)

        client_email = invoice.client.email
        if not client_email:
            return Response({"error": "Client has no email address."}, status=400)

        try:
            result = initialize_paystack_transaction_for_invoice(
                email=client_email,
                amount=invoice.total_amount,
                invoice_id=invoice.invoice_id,
                invoice_number=invoice.invoice_number,
            )
            reference = result["data"]["reference"]
            auth_url = result["data"]["authorization_url"]

            # Persist reference so webhook can look up this invoice
            invoice.paystack_reference = reference
            invoice.save(update_fields=["paystack_reference"])

            return Response(
                {
                    "payment_url": auth_url,
                    "reference": reference,
                    "invoice_number": invoice.invoice_number,
                    "amount": str(invoice.total_amount),
                }
            )
        except Exception as e:
            logger.error(f"Paystack payment link error for invoice {pk}: {e}")
            return Response({"error": str(e)}, status=400)

    @action(detail=True, methods=["get"])
    def download(self, request, pk=None):
        invoice = self.get_object()
        new_status, blocked = issue_on_download(self, request, invoice, "issued")
        org = invoice.organization
        logo_name = org.company_logo.name if org and org.company_logo else "NO LOGO"
        logger.debug(
            f"Generating invoice PDF: {invoice.invoice_number} | org={org} | logo={logo_name}"
        )
        pdf_buffer = generate_invoice_pdf(invoice)
        filename = f"invoice_{invoice.invoice_number}.pdf"
        response = FileResponse(
            pdf_buffer,
            as_attachment=False,
            filename=filename,
            content_type="application/pdf",
        )
        response["Content-Disposition"] = f'inline; filename="{filename}"'
        response["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response["Pragma"] = "no-cache"
        response["Expires"] = "0"
        return _with_issue_headers(response, new_status, blocked)


class PublicInvoiceDetailAPIView(APIView):
    """Public unauthenticated endpoint to view a shared invoice by its share_token."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, share_token):
        invoice = (
            Invoice.objects.select_related(
                "client", "organization", "currency", "bank_account"
            )
            .prefetch_related("line_items")
            .filter(share_token=share_token)
            .first()
        )
        if not invoice:
            return Response({"detail": "Invoice not found."}, status=404)

        data = InvoiceSerializer(invoice, context={"request": request}).data
        org = invoice.organization
        if org:
            data["organization_primary_color"] = org.primary_color
            data["organization_email"] = org.email
            data["organization_phone"] = org.phone_number
            data["organization_address"] = org.address
            if data.get("show_bank_details") and not data.get("bank_account_details"):
                default_bank = org.bank_accounts.order_by("bank_account_id").first()
                if default_bank:
                    from users.serializers import BankAccountSerializer

                    data["bank_account_details"] = BankAccountSerializer(
                        default_bank
                    ).data
        return Response(data)


class PublicInvoicePdfAPIView(APIView):
    """Public unauthenticated endpoint to view or download a shared invoice PDF."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, share_token):
        invoice = (
            Invoice.objects.select_related(
                "client", "organization", "currency", "bank_account"
            )
            .prefetch_related("line_items")
            .filter(share_token=share_token)
            .first()
        )
        if not invoice:
            return Response({"detail": "Invoice not found."}, status=404)

        pdf_buffer = generate_invoice_pdf(invoice)
        filename = f"invoice_{invoice.invoice_number}.pdf"
        is_download = request.query_params.get("download") in ("1", "true", "yes")
        response = FileResponse(
            pdf_buffer,
            as_attachment=is_download,
            filename=filename,
            content_type="application/pdf",
        )
        disposition = "attachment" if is_download else "inline"
        response["Content-Disposition"] = f'{disposition}; filename="{filename}"'
        response["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response["Pragma"] = "no-cache"
        response["Expires"] = "0"
        return response


def _public_quotation(share_token):
    return (
        Quotation.objects.select_related(
            "client", "organization", "currency", "bank_account"
        )
        .prefetch_related("line_items")
        .filter(share_token=share_token)
        .first()
    )


class PublicQuotationDetailAPIView(APIView):
    """Public: the client's view of a shared quotation."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, share_token):
        from .serializers import QuotationSerializer

        quotation = _public_quotation(share_token)
        if not quotation:
            return Response({"detail": "Quotation not found."}, status=404)
        data = QuotationSerializer(quotation, context={"request": request}).data
        org = quotation.organization
        if org:
            data["organization_primary_color"] = org.primary_color
            data["organization_email"] = org.email
            data["organization_phone"] = org.phone_number
            data["organization_address"] = org.address
        return Response(data)


class PublicQuotationPdfAPIView(APIView):
    """Public: view or download a shared quotation's PDF."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, share_token):
        from .utils import generate_quotation_pdf

        quotation = _public_quotation(share_token)
        if not quotation:
            return Response({"detail": "Quotation not found."}, status=404)
        filename = f"quotation_{quotation.quotation_number}.pdf"
        is_download = request.query_params.get("download") in ("1", "true", "yes")
        response = FileResponse(
            generate_quotation_pdf(quotation),
            as_attachment=is_download,
            filename=filename,
            content_type="application/pdf",
        )
        disposition = "attachment" if is_download else "inline"
        response["Content-Disposition"] = f'{disposition}; filename="{filename}"'
        response["Cache-Control"] = "no-cache, no-store, must-revalidate"
        return response


class QuotationViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Quotation.objects.all()
    serializer_class = QuotationSerializer
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "quotations"
    filter_backends = [
        django_filters.DjangoFilterBackend,
        filters.SearchFilter,
        DateRangeOrderingFilter,
    ]
    date_filter_fields = {
        "created": {"field": "created_at"},
        "updated": {"field": "updated_at"},
    }
    filterset_fields = ["client", "status"]
    amount_filter_field = "total_amount"
    # Search by number, title, client, linked booking, line items or (for
    # super admins) organization.
    search_fields = [
        "quotation_number",
        "organization__name",
        "title",
        "client__business_name",
        "client__first_name",
        "client__last_name",
        "client__email",
        "client__contact_name",
        "client__phone_number",
        "booking__booking_title",
        "booking__contact_name",
        "line_items__name",
    ]

    def get_queryset(self):
        qs = super().get_queryset()
        status_param = self.request.query_params.get("status")
        if not status_param and self.action == "list":
            qs = qs.exclude(status="cancelled")
        return qs

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    # Where a quote can go next when the owner marks it (issue 75).
    QUOTE_MOVES = {
        "draft": {"sent", "accepted", "rejected"},
        "sent": {"accepted", "rejected", "draft"},
        "expired": {"sent", "accepted", "rejected"},
        "accepted": {"sent", "rejected"},
        "rejected": {"sent", "accepted"},
    }

    @action(detail=True, methods=["post"])
    def mark(self, request, pk=None):
        """POST {"status": "sent" | "accepted" | "rejected" | "draft"}."""
        quotation = self.get_object()
        wanted = request.data.get("status")
        if wanted not in self.QUOTE_MOVES.get(quotation.status, set()):
            return Response(
                {
                    "error": f"A {quotation.get_status_display().lower()} quote "
                    f"can't be marked {wanted}."
                },
                status=400,
            )
        quotation.status = wanted
        quotation.save(update_fields=["status"])
        return Response(self.get_serializer(quotation).data)

    @action(detail=False, methods=["get"])
    def counts(self, request):
        """How many quotes there are in each status, whichever tab is open
        (issue 94). The trash isn't in the total."""
        from django.db.models import Count

        qs = self.get_queryset()
        rows = {
            r["status"]: r["n"]
            for r in qs.order_by().values("status").annotate(n=Count("pk"))
        }
        rows["total"] = sum(n for k, n in rows.items() if k != "cancelled")
        return Response(rows)

    def perform_destroy(self, instance):
        from rest_framework.exceptions import ValidationError, PermissionDenied

        if instance.status == "cancelled":
            if self.request.user.role != "admin":
                raise PermissionDenied(
                    "Only organization admins can permanently delete quotations from the trash."
                )
            super().perform_destroy(instance)
        elif instance.status == "converted" and not instance.converted_invoice_id:
            # Its invoice was deleted (older data, before the quote reopened
            # itself): nothing depends on it now.
            instance.status = "cancelled"
            instance.save()
        elif instance.status != "draft":
            raise ValidationError(
                f"Only draft quotations can be deleted. This quotation is "
                f"{instance.get_status_display().lower()}."
            )
        else:
            instance.status = "cancelled"  # move to trash
            instance.save()

    @action(detail=False, methods=["delete"])
    def empty_trash(self, request):
        from rest_framework.exceptions import PermissionDenied

        if request.user.role != "admin":
            raise PermissionDenied("Only organization admins can empty the trash.")

        org = request.user.organization
        count, _ = Quotation.objects.filter(
            organization=org, status="cancelled"
        ).delete()
        return Response(
            {"message": f"{count} quotations permanently deleted."}, status=200
        )

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        user = request.user
        if not hasattr(user, "organization") or not user.organization:
            return Response({"error": "No organization attached"}, status=400)

        from .models import peek_document_number

        last_quotation = (
            Quotation.objects.filter(organization=user.organization)
            .order_by("-created_at", "-quotation_id")
            .first()
        )
        return Response(
            {
                "last_quotation_number": (
                    last_quotation.quotation_number if last_quotation else None
                ),
                "last_issue_date": (
                    last_quotation.issue_date if last_quotation else None
                ),
                # Numbers never repeat (DocumentCounter).
                "next_quotation_number": peek_document_number(
                    Quotation, user.organization, "quotation_number", "QUO"
                ),
            }
        )

    @action(detail=True, methods=["get"])
    def download(self, request, pk=None):
        quotation = self.get_object()
        new_status, blocked = issue_on_download(self, request, quotation, "sent")
        org = quotation.organization
        logo_name = org.company_logo.name if org and org.company_logo else "NO LOGO"
        logger.debug(
            f"Generating quotation PDF: {quotation.quotation_number} | org={org} | logo={logo_name}"
        )
        pdf_buffer = generate_quotation_pdf(quotation)
        filename = f"quotation_{quotation.quotation_number}.pdf"
        response = FileResponse(
            pdf_buffer,
            as_attachment=False,
            filename=filename,
            content_type="application/pdf",
        )
        response["Content-Disposition"] = f'inline; filename="{filename}"'
        return _with_issue_headers(response, new_status, blocked)

    @action(detail=True, methods=["post"])
    def convert_to_invoice(self, request, pk=None):
        quotation = self.get_object()

        # An expired quote needs a new expiry date (or to be marked
        # accepted) before it becomes an invoice (issue 75).
        if quotation.status in ("draft", "sent", "expired") and (
            quotation.status == "expired"
            or (quotation.expiry_date and quotation.expiry_date < timezone.now())
        ):
            return Response(
                {
                    "error": "This quote has expired. Give it a new expiry "
                    "date, or mark it accepted, before converting it."
                },
                status=400,
            )

        if quotation.status == "converted" and quotation.converted_invoice_id:
            return Response(
                {"error": "This quotation has already been converted to an invoice."},
                status=400,
            )
        if not quotation.line_items.exists():
            return Response(
                {
                    "error": "This quotation has no line items. Edit it and "
                    "add at least one before converting it."
                },
                status=400,
            )

        invoice = Invoice(
            client=quotation.client,
            organization=quotation.organization,
            currency=quotation.currency,
            bank_account=quotation.bank_account,
            show_bank_details=quotation.show_bank_details,
            title=(
                quotation.title.replace("Quotation", "Invoice").replace(
                    "quotation", "invoice"
                )
                if quotation.title
                else "Invoice"
            ),
            discount_amount=quotation.discount_amount,
            discount_percentage=quotation.discount_percentage,
            tax_percentage=quotation.tax_percentage,
            notes=quotation.notes or "Thank you for your service",
            created_by=request.user,
        )
        line_items = list(quotation.line_items.all())
        subtotal, discount_value, tax_amount, total_amount = compute_invoice_totals(
            line_items,
            discount_amount=invoice.discount_amount,
            discount_percentage=invoice.discount_percentage,
            tax_percentage=invoice.tax_percentage,
        )
        invoice.subtotal = subtotal
        invoice.tax_amount = tax_amount
        invoice.total_amount = total_amount
        invoice.save()

        for idx, item in enumerate(line_items):
            InvoiceLineItem.objects.create(
                invoice=invoice,
                position=idx,
                name=item.name,
                description=item.description,
                quantity=item.quantity,
                unit_price=item.unit_price,
            )

        quotation.status = "converted"
        quotation.converted_invoice = invoice
        quotation.converted_at = timezone.now()
        quotation.save(update_fields=["status", "converted_invoice", "converted_at"])

        return Response(
            InvoiceSerializer(invoice, context={"request": request}).data, status=201
        )


class ReceiptViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Receipt.objects.all()
    serializer_class = ReceiptSerializer
    # A receipt is printed with the invoice it belongs to.
    permission_classes = [IsAuthenticated, HasModulePermission]
    required_module = "invoices"
    filterset_fields = ["payment", "payment__booking"]

    @action(detail=False, methods=["post"])
    def generate(self, request):
        payment_id = request.data.get("payment_id")
        try:
            payment = Payment.objects.get(
                pk=payment_id, organization=request.user.organization
            )

            # Check if receipt already exists
            receipt = Receipt.objects.filter(payment=payment).first()
            if receipt:
                return Response(ReceiptSerializer(receipt).data)

            receipt = Receipt.objects.create(
                payment=payment,
                organization=request.user.organization,
                amount=payment.amount,
                status="issued",
                created_by=request.user,
            )
            return Response(
                ReceiptSerializer(receipt).data, status=status.HTTP_201_CREATED
            )
        except Exception as e:
            return Response({"error": str(e)}, status=400)

    @action(detail=False, methods=["post"])
    def send(self, request):
        """POST {payment_id, email?}: email the client the receipt for a
        payment (part or full), as a PDF. Makes the receipt first if there
        isn't one. `email` defaults to the client's."""
        from .receipt_email import send_receipt

        payment = Payment.objects.filter(
            pk=request.data.get("payment_id"),
            organization=request.user.organization,
            status="completed",
        ).first()
        if payment is None:
            return Response({"error": "Payment not found."}, status=404)
        try:
            receipt = send_receipt(
                payment, request.user, (request.data.get("email") or "").strip()
            )
        except ValueError as e:
            return Response({"error": str(e)}, status=400)
        return Response(ReceiptSerializer(receipt).data)

    @action(detail=True, methods=["get"])
    def download(self, request, pk=None):
        receipt = self.get_object()
        pdf_buffer = generate_receipt_pdf(receipt)
        filename = f"receipt_{receipt.receipt_number}.pdf"
        response = FileResponse(
            pdf_buffer,
            as_attachment=False,
            filename=filename,
            content_type="application/pdf",
        )
        response["Content-Disposition"] = f'inline; filename="{filename}"'
        return response


from django.conf import settings
from django.views.decorators.csrf import csrf_exempt
from django.utils.decorators import method_decorator
from rest_framework.views import APIView
import hashlib
import hmac


class PaystackWebhookView(APIView):
    permission_classes = []  # Publicly accessible
    authentication_classes = []

    @method_decorator(csrf_exempt)
    def post(self, request, *args, **kwargs):
        payload = request.body
        signature = request.headers.get("x-paystack-signature")

        # Verify signature
        if settings.PAYSTACK_SECRET_KEY != "sk_test_mock_key":
            expected_signature = hmac.new(
                settings.PAYSTACK_SECRET_KEY.encode("utf-8"),
                payload,
                digestmod=hashlib.sha512,
            ).hexdigest()

            if signature != expected_signature:
                return Response({"status": "invalid signature"}, status=400)

        data = request.data
        event = data.get("event")

        if event == "charge.success":
            reference = data["data"]["reference"]
            amount_paid = data["data"]["amount"] / 100  # Convert kobo → Naira

            # 1. Try to resolve as a subscription upgrade payment
            if data["data"].get("metadata", {}).get("source") == "subscription_upgrade":
                metadata = data["data"]["metadata"]
                org_id = metadata.get("organization_id")
                plan_name = metadata.get("plan_name")

                try:
                    org = Organization.objects.get(id=org_id)
                    org.subscription_plan = plan_name
                    org.save(update_fields=["subscription_plan"])

                    # Ensure subscription exists
                    from datetime import timedelta
                    from django.utils import timezone

                    subscription, _ = Subscription.objects.get_or_create(
                        organization=org, defaults={"plan_name": plan_name}
                    )
                    from users.models import SubscriptionPlan
                    from users.subscriptions import next_period_end

                    plan = SubscriptionPlan.objects.filter(
                        name__iexact=plan_name
                    ).first()
                    # Renewing the same plan early extends the current period.
                    if subscription.plan_name != plan_name:
                        subscription.current_period_end = None
                    subscription.current_period_end = next_period_end(
                        subscription, plan
                    )
                    subscription.plan_name = plan_name
                    subscription.status = "active"
                    subscription.save()

                    # Log the payment
                    SubscriptionPayment.objects.create(
                        organization=org,
                        subscription=subscription,
                        amount=amount_paid,
                        status="successful",
                        reference=reference,
                        notes=f"Upgraded to {plan_name}",
                    )
                    logger.info(
                        f"Subscription upgraded for org {org.name} to {plan_name}"
                    )
                    return Response(
                        {"status": "success", "source": "subscription_upgrade"},
                        status=200,
                    )
                except Organization.DoesNotExist:
                    logger.error(
                        f"Organization {org_id} not found for subscription payment {reference}"
                    )
                    return Response({"status": "organization not found"}, status=404)

            # 1b. Guest paying for a storefront/marketplace booking request
            if data["data"].get("metadata", {}).get("source") == "public_booking":
                from public_api.booking_payments import finalize_payment

                booking = finalize_payment(reference, data["data"], request=request)
                return Response(
                    {
                        "status": "success" if booking else "reference not found",
                        "source": "public_booking",
                    },
                    status=200 if booking else 404,
                )

            # 2. Try to resolve as an invoice payment link reference
            invoice = Invoice.objects.filter(paystack_reference=reference).first()
            if invoice and invoice.status != "paid":
                Payment.objects.create(
                    invoice_record=invoice,
                    booking=invoice.booking,
                    organization=invoice.organization,
                    amount=amount_paid,
                    status="completed",
                    method="paystack",
                    payment_date=timezone.now(),
                    invoice_id=reference,
                )
                # amount_paid/status on the invoice and booking are recomputed
                # from payment records by the Payment post_save signal.
                logger.info(
                    f"Invoice {invoice.invoice_number} received payment via Paystack ref {reference}"
                )
                return Response({"status": "success", "source": "invoice"}, status=200)

            # 2. Fall back to booking-based payment
            try:
                payment = Payment.objects.get(invoice_id=reference)
                if payment.status != "completed":
                    payment.status = "completed"
                    payment.save()
                return Response({"status": "success", "source": "payment"}, status=200)
            except Payment.DoesNotExist:
                pass

            return Response({"status": "reference not found"}, status=404)

        return Response({"status": "event ignored"}, status=200)


class GeneralExpenseViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = GeneralExpense.objects.all()
    serializer_class = GeneralExpenseSerializer
    permission_classes = [IsAuthenticated, HasModulePermission, PlanIncludes]
    plan_feature = "has_expenses"
    required_module = "expenses"
    pagination_class = StandardResultsSetPagination
    filter_backends = [django_filters.DjangoFilterBackend]
    filterset_fields = {
        "expense_type": ["exact"],
        "category": ["exact"],
        "date": ["exact", "gte", "lte"],
        "funding_source": ["exact"],
        "claim_status": ["exact"],
        "creditor": ["exact"],
    }

    @action(detail=False, methods=["get"])
    def by_category(self, request):
        """Totals per category, for ?date__gte / ?date__lte (issue 74).
        Rejected claims are left out, as in Analytics."""
        from django.db.models import Sum

        qs = self.filter_queryset(self.get_queryset()).exclude(claim_status="rejected")
        labels = dict(GeneralExpense.CATEGORY_CHOICES)
        rows = (
            qs.order_by()
            .values("category")
            .annotate(total=Sum("amount"))
            .order_by("-total")
        )
        return Response(
            [
                {
                    "category": r["category"],
                    "label": labels.get(r["category"], r["category"]),
                    "total": str(r["total"] or 0),
                }
                for r in rows
            ]
        )

    @action(detail=False, methods=["get"])
    def categories(self, request):
        return Response(
            [{"value": v, "label": l} for v, l in GeneralExpense.CATEGORY_CHOICES]
        )

    def perform_destroy(self, instance):
        from payables.services import repaid_for
        from rest_framework.exceptions import ValidationError

        # Repayments point at this expense; removing it would erase what the
        # company has already paid back.
        if instance.is_debt and repaid_for(instance) > 0:
            raise ValidationError(
                {
                    "error": "Part of this expense has been repaid, so it can't be deleted. Remove the repayment first."
                }
            )
        instance.delete()

    def perform_update(self, serializer):
        from events.views import _save_and_refresh_reports

        _save_and_refresh_reports(serializer)

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    @action(detail=False, methods=["get"])
    def stats(self, request):
        from django.db.models import Sum
        from django.utils import timezone

        queryset = self.filter_queryset(self.get_queryset())

        total_amount = queryset.aggregate(total=Sum("amount"))["total"] or 0
        total_count = queryset.count()

        current_month = timezone.now().date().replace(day=1)
        current_month_amount = (
            queryset.filter(date__gte=current_month).aggregate(total=Sum("amount"))[
                "total"
            ]
            or 0
        )

        return Response(
            {
                "total_amount": total_amount,
                "current_month_amount": current_month_amount,
                "total_count": total_count,
            }
        )
