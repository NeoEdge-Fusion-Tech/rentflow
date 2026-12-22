from rest_framework import viewsets, status, filters, serializers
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


class PaymentViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Payment.objects.all()
    serializer_class = PaymentSerializer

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
            "client", "organization", "currency", "bank_account"
        ).prefetch_related(
            "line_items", "recorded_payments__receipt", "recorded_payments__created_by"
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

    @action(detail=False, methods=["delete"])
    def empty_trash(self, request):
        from rest_framework.exceptions import PermissionDenied

        if request.user.role != "admin":
            raise PermissionDenied("Only organization admins can empty the trash.")

        org = request.user.organization
        count, _ = Invoice.objects.filter(organization=org, status="cancelled").delete()
        return Response(
            {"message": f"{count} invoices permanently deleted."}, status=200
        )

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

        from decimal import Decimal, InvalidOperation

        try:
            amount = Decimal(str(amount))
        except (TypeError, ValueError, InvalidOperation):
            return Response({"error": "Invalid amount."}, status=400)

        if amount <= 0:
            return Response({"error": "Amount must be greater than zero."}, status=400)

        if invoice.amount_left <= 0 or invoice.status == "paid":
            return Response({"error": "Invoice is already fully paid."}, status=400)

        if amount > invoice.amount_left:
            return Response(
                {
                    "error": f"Amount exceeds remaining balance of {invoice.amount_left}."
                },
                status=400,
            )

        from django.db import transaction

        with transaction.atomic():
            # Taking money on a draft issues it, so the signals below can move
            # it to partially_paid / paid (Invoice.save never leaves draft).
            if invoice.status == "draft":
                invoice.status = "issued"
                invoice.save(update_fields=["status"])

            payment = Payment.objects.create(
                invoice_record=invoice,
                booking=invoice.booking,
                organization=invoice.organization,
                amount=amount,
                status="completed",
                payment_date=timezone.now(),
                created_by=request.user,
            )
            if receipt_file is not None:
                from django.contrib.contenttypes.models import ContentType

                from attachments.models import Attachment

                Attachment.objects.create(
                    organization=invoice.organization,
                    content_type=ContentType.objects.get_for_model(Payment),
                    object_id=payment.pk,
                    kind=Attachment.KIND_PAYMENT_RECEIPT,
                    file=receipt_file,
                    original_name=receipt_file.name[:255],
                    mime_type=receipt_mime,
                    size=receipt_file.size,
                    uploaded_by=request.user,
                )

        # The Payment post_save signal recomputes amount_paid/status on the
        # invoice and booking from the payment records; adding `amount` here
        # as well would count it twice.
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
                "event_date": (
                    booking.pickup_date.date().isoformat()
                    if booking.pickup_date
                    else None
                ),
            }
        )

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        user = request.user
        if not hasattr(user, "organization") or not user.organization:
            return Response({"error": "No organization attached"}, status=400)

        last_invoice = (
            Invoice.objects.filter(organization=user.organization)
            .order_by("-created_at", "-invoice_id")
            .first()
        )

        if last_invoice and last_invoice.invoice_number:
            import re

            last_number_str = last_invoice.invoice_number
            match = re.search(r"(\d+)(?!.*\d)", last_number_str)
            if match:
                number_str = match.group(1)
                prefix = last_number_str[: match.start()]
                suffix = last_number_str[match.end() :]
                next_number_int = int(number_str) + 1
                next_number_padded = str(next_number_int).zfill(len(number_str))
                next_invoice_number = f"{prefix}{next_number_padded}{suffix}"
            else:
                next_invoice_number = f"{last_number_str}-01"

            return Response(
                {
                    "last_invoice_number": last_number_str,
                    "last_issue_date": last_invoice.issue_date,
                    "next_invoice_number": next_invoice_number,
                }
            )
        else:
            import datetime

            year = datetime.datetime.now().year
            return Response(
                {
                    "last_invoice_number": None,
                    "last_issue_date": None,
                    "next_invoice_number": f"INV-{user.organization.id:02d}-{year}-0001",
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


class QuotationViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Quotation.objects.all()
    serializer_class = QuotationSerializer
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

    def perform_destroy(self, instance):
        from rest_framework.exceptions import ValidationError, PermissionDenied

        if instance.status == "cancelled":
            if self.request.user.role != "admin":
                raise PermissionDenied(
                    "Only organization admins can permanently delete quotations from the trash."
                )
            super().perform_destroy(instance)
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

        last_quotation = (
            Quotation.objects.filter(organization=user.organization)
            .order_by("-created_at", "-quotation_id")
            .first()
        )

        if last_quotation and last_quotation.quotation_number:
            import re

            last_number_str = last_quotation.quotation_number
            match = re.search(r"(\d+)(?!.*\d)", last_number_str)
            if match:
                number_str = match.group(1)
                prefix = last_number_str[: match.start()]
                suffix = last_number_str[match.end() :]
                next_number_int = int(number_str) + 1
                next_number_padded = str(next_number_int).zfill(len(number_str))
                next_quotation_number = f"{prefix}{next_number_padded}{suffix}"
            else:
                next_quotation_number = f"{last_number_str}-01"

            return Response(
                {
                    "last_quotation_number": last_number_str,
                    "last_issue_date": last_quotation.issue_date,
                    "next_quotation_number": next_quotation_number,
                }
            )
        else:
            import datetime

            year = datetime.datetime.now().year
            return Response(
                {
                    "last_quotation_number": None,
                    "last_issue_date": None,
                    "next_quotation_number": f"QUO-{user.organization.id:02d}-{year}-0001",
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

        if quotation.status == "converted" and quotation.converted_invoice_id:
            return Response(
                {"error": "This quotation has already been converted to an invoice."},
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
    pagination_class = StandardResultsSetPagination
    filter_backends = [django_filters.DjangoFilterBackend]
    filterset_fields = {
        "expense_type": ["exact"],
        "date": ["exact", "gte", "lte"],
        "funding_source": ["exact"],
        "claim_status": ["exact"],
        "creditor": ["exact"],
    }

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
