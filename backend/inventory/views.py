from config.filters import DateRangeOrderingFilter
from django.db import models
from rest_framework import viewsets, permissions, filters, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from .permissions import HasPaidSubscription
from rest_framework.decorators import action
from rest_framework.response import Response
import django_filters.rest_framework as django_filters
from .models import (
    ProductCategory,
    Product,
    ProductUnit,
    Booking,
    BookingItem,
    BookingItemUnit,
    OrganizationBookingSettings,
    MarketplaceTag,
    HandoverCheck,
    sync_booking_status,
)
from .serializers import (
    ProductCategorySerializer,
    ProductSerializer,
    ProductUnitSerializer,
    BookingSerializer,
    BookingItemSerializer,
    BookingItemUnitSerializer,
    ProductAvailabilitySerializer,
    OrganizationBookingSettingsSerializer,
    MarketplaceTagSerializer,
    HandoverCheckSerializer,
)
from django.utils.dateparse import parse_datetime
import datetime
from django.utils import timezone
from dateutil.relativedelta import relativedelta
from django.db.models import Sum, Q, Count, F
from django.db import transaction
from .stock_rules import check_out_problem
from .handover import (
    ChecklistOutOfDate,
    build_checklist,
    check_summary,
    normalize_submission,
    record_check,
)
from rest_framework.views import APIView
from rest_framework.response import Response
from users.models import Client, Vendor
from users.mixins import TenantIsolationMixin
from payment.models import Payment, Invoice
from users.permissions import (
    HasModulePermission,
    ReadForMembersWritesNeedModule,
    user_can,
)


class OrganizationBookingSettingsAPIView(APIView):
    # Members read the store settings (store link, hours); Settings edits.
    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        ReadForMembersWritesNeedModule,
    ]
    required_module = "settings"

    def get(self, request):
        if not hasattr(request.user, "organization") or not request.user.organization:
            return Response(
                {"error": "No organization associated with user"}, status=400
            )

        settings, _ = OrganizationBookingSettings.objects.get_or_create(
            organization=request.user.organization
        )
        serializer = OrganizationBookingSettingsSerializer(settings)
        return Response(serializer.data)

    def put(self, request):
        if not hasattr(request.user, "organization") or not request.user.organization:
            return Response(
                {"error": "No organization associated with user"}, status=400
            )

        settings, _ = OrganizationBookingSettings.objects.get_or_create(
            organization=request.user.organization
        )
        serializer = OrganizationBookingSettingsSerializer(
            settings, data=request.data, partial=True
        )
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class MarketplaceTagViewSet(viewsets.ModelViewSet):
    """Global marketplace tags. Any signed-in user can list active tags (to
    tag products); only super admins can create, edit or delete them, and
    they can pass ?all=true to include inactive tags."""

    queryset = MarketplaceTag.objects.all()
    serializer_class = MarketplaceTagSerializer
    pagination_class = None
    filter_backends = [filters.SearchFilter]
    search_fields = ["name"]

    def get_permissions(self):
        if self.action in ["list", "retrieve"]:
            return [permissions.IsAuthenticated()]
        return [permissions.IsAdminUser()]

    def get_queryset(self):
        qs = super().get_queryset().annotate(product_count=Count("products"))
        show_all = (
            self.request.user.is_staff
            and self.request.query_params.get("all") == "true"
        )
        if self.action == "list" and not show_all:
            qs = qs.filter(is_active=True)
        return qs


class ProductCategoryViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = ProductCategory.objects.all()
    serializer_class = ProductCategorySerializer
    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "inventory"

    def get_queryset(self):
        qs = super().get_queryset()
        if self.action == "list" and self.request.query_params.get("all") != "true":
            qs = qs.filter(is_active=True)
        return qs

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user, "updated_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)
        self._reload(serializer)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)
        self._reload(serializer)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.products.exists():
            return Response(
                {
                    "error": "Cannot delete this category because it contains products. Remove or reassign them first."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)


class ProductViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Product.objects.all()
    serializer_class = ProductSerializer

    def destroy(self, request, *args, **kwargs):
        from .delete_rules import product_delete_problem

        problem = product_delete_problem(self.get_object())
        if problem:
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        return super().destroy(request, *args, **kwargs)

    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "inventory"
    filter_backends = [django_filters.DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["category", "is_active"]
    # Serial numbers and item names too (issue 41).
    search_fields = [
        "name",
        "slug",
        "description",
        "units__serial_number",
        "units__name",
    ]

    def get_queryset(self):
        qs = super().get_queryset()
        params = self.request.query_params
        if self.action == "list" and params.get("all") != "true":
            qs = qs.filter(is_active=True)
        # ?marketplace_tag=<id> | untagged (listed, no tags) | unlisted
        tag = params.get("marketplace_tag") if self.action == "list" else None
        if tag == "untagged":
            qs = qs.filter(available_for_rental=True, marketplace_tags__isnull=True)
        elif tag == "unlisted":
            qs = qs.filter(available_for_rental=False)
        elif tag and tag.isdigit():
            qs = qs.filter(marketplace_tags__id=int(tag)).distinct()
        return qs.prefetch_related(
            "marketplace_tags", "units__accessories", "linked_accessories__accessory"
        ).order_by("-created_at")

    def perform_create(self, serializer):
        user = self.request.user
        kwargs = {"created_by": user, "updated_by": user}
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)

    @action(detail=True, methods=["get"])
    def availability(self, request, pk=None):
        product = self.get_object()
        start_date_str = request.query_params.get("start_date")
        end_date_str = request.query_params.get("end_date")
        exclude_booking_id = request.query_params.get("exclude_booking_id")

        if not start_date_str or not end_date_str:
            return Response(
                {"error": "start_date and end_date are required."}, status=400
            )

        try:
            start_date = parse_datetime(start_date_str)
            end_date = parse_datetime(end_date_str)
        except Exception:
            return Response(
                {"error": "Invalid date format. Use ISO format."}, status=400
            )

        if not start_date or not end_date:
            return Response({"error": "Invalid date format."}, status=400)

        available_qty = product.get_availability(
            start_date, end_date, exclude_booking_id=exclude_booking_id
        )
        available_units, unavailable_units = product.unit_availability(
            start_date, end_date, exclude_booking_id=exclude_booking_id
        )

        # If excluding a booking, we want to know the fulfillment of units already in that booking
        booking_units_stats = {}
        if exclude_booking_id:
            from .models import BookingItemUnit

            bus = BookingItemUnit.objects.filter(
                booking_item__booking_id=exclude_booking_id
            )
            for bu in bus:
                booking_units_stats[bu.product_unit_id] = {
                    "quantity_picked_up": bu.quantity_picked_up,
                    "quantity_returned_good": bu.quantity_returned_good,
                    "quantity_returned_damaged": bu.quantity_returned_damaged,
                }

        data = {
            "product_id": product.product_id,
            "start_date": start_date,
            "end_date": end_date,
            "available_quantity": available_qty,
            "total_good_condition": product.total_quantity_good_condition,
            # Each with why it can't be booked (damaged, booked on #25...).
            "unavailable_units": unavailable_units,
            "available_units": [
                {
                    "product_unit_id": u.product_unit_id,
                    "serial_number": u.serial_number,
                    "name": u.name or u.serial_number,
                    "quantity_picked_up": booking_units_stats.get(
                        u.product_unit_id, {}
                    ).get("quantity_picked_up", 0),
                    "quantity_returned_good": booking_units_stats.get(
                        u.product_unit_id, {}
                    ).get("quantity_returned_good", 0),
                    "quantity_returned_damaged": booking_units_stats.get(
                        u.product_unit_id, {}
                    ).get("quantity_returned_damaged", 0),
                }
                for u in available_units
            ],
        }
        return Response(data)

    @action(detail=True, methods=["post"], parser_classes=[MultiPartParser, FormParser])
    def upload_image(self, request, pk=None):
        product = self.get_object()
        if "image" in request.FILES:
            product.image = request.FILES["image"]
            product.save()
            return Response(
                {
                    "status": "Image uploaded successfully",
                    "image_url": product.image.url,
                }
            )
        return Response({"error": "No image provided"}, status=400)


class ProductUnitViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = ProductUnit.objects.all()
    serializer_class = ProductUnitSerializer
    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "inventory"

    def get_queryset(self):
        qs = super().get_queryset()
        if self.action == "list" and self.request.query_params.get("all") != "true":
            qs = qs.filter(product__is_active=True)
        return qs

    @action(detail=False, methods=["get"], url_path="locations")
    def locations(self, request):
        """Stock locations already in use, for suggestions in the unit form."""
        names = (
            ProductUnit.objects.filter(organization_id=request.user.organization_id)
            .exclude(stock_location="")
            .values_list("stock_location", flat=True)
            .distinct()
            .order_by("stock_location")
        )
        return Response(list(names))

    @action(detail=False, methods=["get"], url_path="check-serial")
    def check_serial(self, request):
        """
        GET ?serial=SN000001[&exclude=<unit id>][&reserved=SN000019,SN000020]
        Is this serial free in the user's organization? Also returns the most
        recently added serial (as a hint) and the next free one (to suggest).
        `reserved` lists serials already typed elsewhere in the open form.
        """
        import re

        org_id = getattr(request.user, "organization_id", None)
        units = (
            ProductUnit.objects.filter(organization_id=org_id)
            .exclude(serial_number__isnull=True)
            .exclude(serial_number="")
        )

        serial = (request.query_params.get("serial") or "").strip()
        exclude = request.query_params.get("exclude")
        reserved = {
            s.strip().lower()
            for s in (request.query_params.get("reserved") or "").split(",")
            if s.strip()
        }

        clash = None
        if serial:
            qs = units.filter(serial_number__iexact=serial)
            if exclude and str(exclude).isdigit():
                qs = qs.exclude(product_unit_id=int(exclude))
            clash = qs.select_related("product").first()

        last = (
            units.order_by("-product_unit_id")
            .values_list("serial_number", flat=True)
            .first()
        )

        # Next free serial: follow the org's pattern (prefix + zero-padded
        # number) after its highest number, skipping anything taken/reserved.
        taken = {s.lower() for s in units.values_list("serial_number", flat=True)}
        taken |= reserved
        best_num, prefix, width = 0, "SN", 6
        for s in units.values_list("serial_number", flat=True):
            m = re.match(r"^(.*?)(\d+)$", s)
            if m and int(m.group(2)) >= best_num:
                best_num, prefix, width = int(m.group(2)), m.group(1), len(m.group(2))
        n = best_num + 1
        suggestion = f"{prefix}{str(n).zfill(width)}"
        while suggestion.lower() in taken:
            n += 1
            suggestion = f"{prefix}{str(n).zfill(width)}"

        return Response(
            {
                "serial": serial,
                "available": serial != "" and clash is None,
                "used_by": (
                    {
                        "product_id": clash.product_id,
                        "product_name": clash.product.name,
                        "unit_name": clash.name,
                    }
                    if clash
                    else None
                ),
                "last_serial": last,
                "suggestion": suggestion,
            }
        )

    @action(detail=True, methods=["post"], parser_classes=[MultiPartParser, FormParser])
    def upload_image(self, request, pk=None):
        unit = self.get_object()
        if "image" in request.FILES:
            unit.image = request.FILES["image"]
            unit.save()
            return Response(
                {"status": "Image uploaded successfully", "image_url": unit.image.url}
            )
        return Response({"error": "No image provided"}, status=400)


class BookingFilter(django_filters.FilterSet):
    pickup_after = django_filters.DateTimeFilter(
        field_name="pickup_date", lookup_expr="gte"
    )
    pickup_before = django_filters.DateTimeFilter(
        field_name="pickup_date", lookup_expr="lte"
    )
    return_after = django_filters.DateTimeFilter(
        field_name="return_date", lookup_expr="gte"
    )
    return_before = django_filters.DateTimeFilter(
        field_name="return_date", lookup_expr="lte"
    )
    booking_date_after = django_filters.DateTimeFilter(
        field_name="booking_date", lookup_expr="gte"
    )
    booking_date_before = django_filters.DateTimeFilter(
        field_name="booking_date", lookup_expr="lte"
    )

    class Meta:
        model = Booking
        fields = [
            "status",
            "payment_status",
            "delivery_mode",
            "client",
            "overdue",
            "needs_check_in",
        ]

    # Out with the client after the return date (issue 55).
    overdue = django_filters.BooleanFilter(method="filter_overdue")

    def filter_overdue(self, queryset, name, value):
        if not value:
            return queryset
        return queryset.filter(status="picked_up", return_date__lt=timezone.now())

    # Marked returned by hand while stock is still out (fix list 1).
    needs_check_in = django_filters.BooleanFilter(method="filter_needs_check_in")

    def filter_needs_check_in(self, queryset, name, value):
        if not value:
            return queryset
        return (
            queryset.filter(status__in=["returned", "returned_incomplete"])
            .annotate(
                _out=Sum("items__total_picked_up"),
                _back=Sum("items__total_returned"),
            )
            .filter(_out__gt=F("_back"))
        )


class BookingViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = Booking.objects.all()
    serializer_class = BookingSerializer

    def destroy(self, request, *args, **kwargs):
        from .delete_rules import booking_delete_problem

        problem = booking_delete_problem(self.get_object())
        if problem:
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=["post"], url_path="check-in-all")
    def check_in_all(self, request, pk=None):
        """Everything that's out is back in good condition (fix list 1)."""
        from . import handover_actions

        booking = self.get_object()
        why, note, ask = ScanItemAPIView._return_reason(request, booking)
        if ask:
            return ask
        try:
            n = handover_actions.check_in_all(booking, request.user)
        except handover_actions.HandoverError as e:
            return Response({"error": str(e)}, status=400)
        ScanItemAPIView._save_return_reason(booking, why, note, request.user)
        booking = self.get_queryset().get(pk=booking.pk)
        return Response(
            {
                "message": f"{n} checked in, all in good condition.",
                "booking": self.get_serializer(booking).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="undo-handover")
    def undo_handover(self, request, pk=None):
        """Undo the latest check out or check in, made by mistake."""
        from . import handover_actions

        booking = self.get_object()
        try:
            what = handover_actions.undo_last(booking, request.user)
        except handover_actions.HandoverError as e:
            return Response({"error": str(e)}, status=400)
        booking = self.get_queryset().get(pk=booking.pk)
        return Response({"message": what, "booking": self.get_serializer(booking).data})

    @action(detail=True, methods=["get"], url_path="delete-check")
    def delete_check(self, request, pk=None):
        """Before deleting: {allowed, problem} and, when allowed, what else
        goes with it (warnings), so the app can warn first."""
        from .delete_rules import booking_delete_problem, booking_delete_warnings

        booking = self.get_object()
        problem = booking_delete_problem(booking)
        return Response(
            {
                "allowed": problem is None,
                "problem": problem,
                "warnings": [] if problem else booking_delete_warnings(booking),
            }
        )

    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "bookings"
    filter_backends = [
        django_filters.DjangoFilterBackend,
        filters.SearchFilter,
        DateRangeOrderingFilter,
    ]
    date_filter_fields = {
        "created": {"field": "created_at"},
        "updated": {"field": "updated_at"},
        "paid": {"payments": "payments"},
    }
    filterset_class = BookingFilter
    amount_filter_field = "total_amount"
    # Search by ID, title, client, contact, venue, booked product or (for
    # super admins) organization.
    search_fields = [
        "booking_id",
        "organization__name",
        "booking_title",
        "event_location",
        "contact_name",
        "contact_phone",
        "client__business_name",
        "client__first_name",
        "client__last_name",
        "client__email",
        "items__product__name",
        "invoices__invoice_number",
    ]

    def get_queryset(self):
        # Everything the booking serializer reads, in a few queries rather
        # than one per line, unit and product (slow on a remote database).
        return (
            super()
            .get_queryset()
            .select_related(
                "client",
                "organization__currency",
                "created_by",
                "updated_by",
            )
            .prefetch_related(
                "items__product",
                "items__parent_item__product",
                "items__units__product_unit",
                "items__units__handover_checks__lines",
                "items__units__handover_checks__performed_by",
                "items__units__handover_checks__resolved_by",
                "invoices",
                "payments__receipt",
            )
        )

    def _reload(self, serializer):
        """Answer with the saved booking loaded the efficient way."""
        serializer.instance = self.get_queryset().get(pk=serializer.instance.pk)

    def perform_create(self, serializer):
        from rest_framework.exceptions import ValidationError

        user = self.request.user
        # A new booking hasn't gone out yet (fix list 1).
        if serializer.validated_data.get("status") in HANDOVER_ONLY:
            raise ValidationError(
                {
                    "error": "A new booking starts as a request or booked; "
                    "check the items out once it's saved."
                }
            )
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
                if not plan.has_booking:
                    raise PermissionDenied(
                        "Your current subscription plan does not include the Inventory Booking module. Please upgrade to continue."
                    )

                quota = plan.max_inventory_booking_per_month
                if quota != -1:
                    now = timezone.now()
                    # Only bookings that went ahead count: an owner's own,
                    # and store requests the customer agreed to.
                    current_month_bookings = Booking.objects.filter(
                        organization=org,
                        counted_at__year=now.year,
                        counted_at__month=now.month,
                    ).count()

                    if current_month_bookings >= quota:
                        raise PermissionDenied(
                            f"You have reached your limit of {quota} bookings per month. Please upgrade your plan to continue."
                        )

        kwargs = {
            "created_by": user,
            "updated_by": user,
            "source": "app",
            "counted_at": timezone.now(),
        }
        if not user.is_superuser:
            kwargs["organization"] = user.organization
        serializer.save(**kwargs)

    def perform_update(self, serializer):
        from rest_framework.exceptions import ValidationError

        from . import store_flow

        before = serializer.instance.status
        wants = serializer.validated_data.get("status")
        booking = serializer.instance
        type_before = booking.event_type or ""
        # A fully paid invoice is locked (issue 70): its booking's discount
        # can't change it any more.
        changes_discount = any(
            f in serializer.validated_data
            and serializer.validated_data[f] != getattr(booking, f)
            for f in ("discount_amount", "discount_percentage")
        )
        if changes_discount and booking.invoices.filter(status="paid").exists():
            raise ValidationError(
                {
                    "error": "This booking's invoice is paid, so its amounts are "
                    "locked. To correct it, cancel the invoice and issue a new one."
                }
            )
        # Store bookings move through their own steps (accept, cancel...),
        # so the customer is told and refunds are worked out.
        # "Picked up" means the items went out: check them out, so the stock
        # moves too (issue 38).
        # Once anything has gone out, the booking is finished by checking it
        # in (with the reason "cancelled" if the hire was called off), never
        # by cancelling: stock would be left out with nothing to bring it in.
        if wants == "cancelled" and before != "cancelled":
            if store_flow.was_picked_up(booking):
                raise ValidationError({"error": store_flow.PICKED_UP_CANT_CANCEL})
        # Picked up, returned and return incomplete follow the check out and
        # check in (fix list 1): they can't be chosen by hand.
        if wants in HANDOVER_ONLY and wants != before:
            raise ValidationError(
                {
                    "error": "Check the items out or in instead (Check out "
                    "items / Check in items): the status follows the stock."
                }
            )
        if booking.source == "store" and wants and wants != before:
            if wants == "cancelled" and before not in store_flow.ENDED:
                serializer.validated_data.pop("status")
                serializer.save(updated_by=self.request.user)
                try:
                    store_flow.cancel(
                        booking,
                        "owner",
                        self.request.data.get("cancel_reason") or "Cancelled by us",
                        user=self.request.user,
                    )
                except store_flow.FlowError as e:
                    raise ValidationError({"error": str(e)})
                return
            if before in ("request", "accepted", "expired", "declined") and wants in (
                "confirmed",
                "reserved",
                "accepted",
            ):
                raise ValidationError(
                    {
                        "error": "Use Accept on a store request: the customer "
                        "then agrees before it's booked."
                    }
                )
        serializer.save(updated_by=self.request.user)
        # A cancelled booking's unpaid invoice is cancelled too, so it stops
        # counting as revenue and money owed (issue 53). One with money on it
        # stays, so the refund can be seen against it.
        if wants == "cancelled" and before != "cancelled":
            store_flow.close_unpaid_invoice(serializer.instance)
        store_flow.check_terms_changed(serializer.instance)
        # Its invoices follow a change to what the booking is for, unless
        # an invoice was given its own.
        type_now = serializer.instance.event_type or ""
        if type_now != type_before:
            serializer.instance.invoices.filter(
                event_type__in=[type_before, ""]
            ).update(event_type=type_now)

    def list(self, request, *args, **kwargs):
        from . import store_flow

        if getattr(request.user, "organization", None) is not None:
            store_flow.sweep(request.user.organization)
        return super().list(request, *args, **kwargs)

    def _flow(self, request, step):
        from . import store_flow

        booking = self.get_object()
        try:
            step(booking, store_flow)
        except store_flow.FlowError as e:
            return Response({"error": str(e)}, status=400)
        booking = self.get_queryset().get(pk=booking.pk)
        return Response(self.get_serializer(booking).data)

    @action(detail=True, methods=["post"])
    def accept(self, request, pk=None):
        return self._flow(
            request,
            lambda b, f: f.accept(b, request.user, request.data.get("note", "")),
        )

    @action(detail=True, methods=["post"])
    def decline(self, request, pk=None):
        return self._flow(
            request, lambda b, f: f.decline(b, request.data.get("reason"), request.user)
        )

    @action(detail=True, methods=["post"], url_path="cancel-booking")
    def cancel_booking(self, request, pk=None):
        reason = (request.data.get("reason") or "").strip()
        if not reason:
            return Response({"error": "Please give a reason."}, status=400)

        def step(b, f):
            if b.source == "store":
                return f.cancel(b, "owner", reason, user=request.user)
            if f.was_picked_up(b):
                raise f.FlowError(f.PICKED_UP_CANT_CANCEL)
            b.status = "cancelled"
            b.cancelled_by, b.cancel_reason = "owner", reason[:255]
            b.cancelled_at = timezone.now()
            b.updated_by = request.user
            b.save()
            f.close_unpaid_invoice(b)

        return self._flow(request, step)

    @action(detail=True, methods=["post"], url_path="more-time")
    def more_time(self, request, pk=None):
        return self._flow(
            request, lambda b, f: f.give_more_time(b, 24, user=request.user)
        )

    @action(detail=True, methods=["post"])
    def release(self, request, pk=None):
        return self._flow(request, lambda b, f: f.release(b, user=request.user))

    @action(detail=True, methods=["post"])
    def settle(self, request, pk=None):
        return self._flow(
            request,
            lambda b, f: f.settle(
                b, request.data.get("costs") or [], user=request.user
            ),
        )

    @action(detail=True, methods=["post"], url_path="refund-paid")
    def refund_paid(self, request, pk=None):
        return self._flow(
            request, lambda b, f: f.mark_refund_paid(b, user=request.user)
        )

    @action(detail=True, methods=["get"])
    def whatsapp(self, request, pk=None):
        """The message (with the customer's link) for the owner to send."""
        from . import store_flow

        booking = self.get_object()
        if not booking.public_token:
            return Response({"error": "This booking has no customer page."}, status=400)
        return Response(
            {
                "url": store_flow.whatsapp_url(booking),
                "text": store_flow.whatsapp_text(booking),
                "has_phone": bool(booking.contact_phone),
            }
        )

    @action(
        detail=True,
        methods=["post"],
        parser_classes=[JSONParser, MultiPartParser, FormParser],
    )
    def record_payment(self, request, pk=None):
        """Take money on a booking. It is recorded against the booking's
        invoice, so the booking, the invoice, the receipt and cash collected
        all agree. Body as for invoices: amount, method, payment_date, note,
        and an optional `receipt` file."""
        from payment import ledger
        from payment.views import parse_paid_on

        booking = self.get_object()
        invoice = ledger.main_invoice(booking)
        if invoice is None:
            return Response({"error": "This booking has no invoice."}, status=400)
        receipt_file = request.FILES.get("receipt")
        receipt_mime = None
        if receipt_file is not None:
            from attachments.serializers import validate_upload
            from rest_framework import serializers as drf_serializers

            try:
                receipt_mime = validate_upload(receipt_file)
            except drf_serializers.ValidationError as e:
                detail = e.detail[0] if isinstance(e.detail, list) else e.detail
                return Response({"error": str(detail)}, status=400)
        try:
            ledger.record_payment(
                invoice=invoice,
                amount=request.data.get("amount"),
                user=request.user,
                method=request.data.get("method") or "",
                paid_on=parse_paid_on(request.data.get("payment_date")),
                note=request.data.get("note") or "",
                receipt_file=receipt_file,
                receipt_mime=receipt_mime,
            )
        except ledger.PaymentError as e:
            return Response({"error": str(e)}, status=400)
        booking.refresh_from_db()
        return Response(self.get_serializer(booking).data)

    @action(detail=False, methods=["post"])
    def send_reminders(self, request):
        booking_ids = request.data.get("booking_ids", [])
        if not booking_ids:
            return Response(
                {"error": "No booking IDs provided"}, status=status.HTTP_400_BAD_REQUEST
            )

        bookings = Booking.objects.filter(
            booking_id__in=booking_ids, organization=request.user.organization
        )
        if not bookings.exists():
            return Response(
                {"error": "No valid bookings found"}, status=status.HTTP_404_NOT_FOUND
            )

        import resend
        from django.conf import settings

        resend.api_key = getattr(settings, "RESEND_API_KEY", "")

        sent_count = 0
        now = timezone.now()
        for booking in bookings:
            if not booking.client or not booking.client.email:
                continue

            try:
                resend.Emails.send(
                    {
                        "from": f"{booking.organization.name} <noreply@rentflow.com>",
                        "to": booking.client.email,
                        "subject": f"Reminder for your booking #{booking.booking_id}",
                        "html": f"<p>Dear {booking.client.first_name},</p><p>This is a reminder regarding your booking {booking.booking_title}.</p>",
                    }
                )
                booking.last_reminder_sent_at = now
                booking.save(update_fields=["last_reminder_sent_at"])
                sent_count += 1
            except Exception as e:
                pass

        return Response({"message": f"Successfully sent {sent_count} reminders."})


class BookingItemViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = BookingItem.objects.all()
    serializer_class = BookingItemSerializer
    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "bookings"

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user, updated_by=self.request.user)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


class BookingItemUnitViewSet(TenantIsolationMixin, viewsets.ModelViewSet):
    queryset = BookingItemUnit.objects.all()
    serializer_class = BookingItemUnitSerializer
    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "bookings"

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user, updated_by=self.request.user)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


class TenantStatsAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated, HasPaidSubscription]

    def get(self, request):
        user = request.user

        # Super admin can optionally query stats for a specific organization
        if user.is_superuser:
            org_id = request.query_params.get("organization")
            if org_id:
                from users.models import Organization

                try:
                    organization = Organization.objects.get(id=org_id)
                except Organization.DoesNotExist:
                    return Response({"error": "Organization not found"}, status=404)
            else:
                # If superuser and no organization specified, return an error or default to superuser's org if any
                return Response(
                    {"error": "Superuser must specify an organization ID"}, status=400
                )
        elif hasattr(request.user, "organization") and request.user.organization:
            organization = request.user.organization
        else:
            return Response(
                {"error": "No organization associated with user"}, status=400
            )

        # Total Products
        total_products = Product.objects.filter(organization_id=organization.id).count()

        # Granular Booking Stats
        # One count per status, from the status list itself, so the counters
        # always add up to the total.
        booking_stats = Booking.objects.filter(
            organization_id=organization.id
        ).aggregate(
            total=Count("booking_id"),
            **{
                value: Count("booking_id", filter=Q(status=value))
                for value, _label in Booking.status_choices
            },
        )

        # Active Bookings (Confirmed + Picked Up)
        active_bookings = booking_stats["confirmed"] + booking_stats["picked_up"]

        # Revenue follows the same rule as Analytics and the P&L dashboard:
        # every billed invoice issued in the month (analytics.views).
        from analytics.views import Period, billed_revenue

        tz = organization.tzinfo
        today = timezone.now().astimezone(tz).date()
        start_of_month = today.replace(day=1)

        # Today's work, for everyone (no money in it): what goes out and
        # comes back today, what is late, and requests waiting for an answer.
        day_start = datetime.datetime.combine(today, datetime.time.min, tzinfo=tz)
        day_end = day_start + datetime.timedelta(days=1)
        org_bookings = Booking.objects.filter(organization_id=organization.id)
        today_work = {
            "pickups_today": org_bookings.filter(
                status="confirmed", pickup_date__gte=day_start, pickup_date__lt=day_end
            ).count(),
            "returns_today": org_bookings.filter(
                status="picked_up", return_date__gte=day_start, return_date__lt=day_end
            ).count(),
            "late_returns": org_bookings.filter(
                status="picked_up", return_date__lt=timezone.now()
            ).count(),
            "requests_waiting": booking_stats["request"],
        }

        def month_revenue(first_day):
            last_day = (first_day + relativedelta(months=1)) - datetime.timedelta(
                days=1
            )
            period = Period(first_day, last_day, tz)
            return float(billed_revenue(organization, period))

        monthly_revenue = month_revenue(start_of_month)

        # Total Clients and Vendors
        total_clients = (
            Client.objects.filter(organization_id=organization.id)
            .exclude(
                Q(email__iexact="sunnexajayi@gmail.com")
                | Q(contact_email__iexact="sunnexajayi@gmail.com")
            )
            .count()
        )
        total_vendors = Vendor.objects.filter(organization_id=organization.id).count()

        # Chart Data
        chart_data = []
        for i in range(5, -1, -1):
            first_day = start_of_month - relativedelta(months=i)
            month_start = datetime.datetime.combine(
                first_day, datetime.time.min, tzinfo=tz
            )
            b_count = Booking.objects.filter(
                organization_id=organization.id,
                created_at__gte=month_start,
                created_at__lt=month_start + relativedelta(months=1),
            ).count()
            chart_data.append(
                {
                    "name": first_day.strftime("%b"),
                    "revenue": month_revenue(first_day),
                    "bookings": b_count,
                }
            )

        # Recent Activity
        recent_activity = []
        recent_bookings = Booking.objects.filter(
            organization_id=organization.id
        ).order_by("-updated_at")[:4]
        for b in recent_bookings:
            recent_activity.append(
                {
                    "title": f"Booking #{b.booking_id} {b.get_status_display()}",
                    # In the org's time zone, not the server's (UTC).
                    "time": b.updated_at.astimezone(tz).strftime("%I:%M %p"),
                    "timestamp": b.updated_at.isoformat(),
                    "type": "booking",
                }
            )

        # Revenue is a money total: only roles that may see Reports get it.
        sees_money = user_can(request.user, "reports")
        if not sees_money:
            monthly_revenue = None
            for month in chart_data:
                month.pop("revenue", None)
        return Response(
            {
                "total_products": total_products,
                "active_bookings": active_bookings,
                "total_clients": total_clients,
                "total_vendors": total_vendors,
                "monthly_revenue": (
                    float(monthly_revenue) if monthly_revenue is not None else None
                ),
                "sees_money": sees_money,
                "today": today_work,
                "currency_symbol": (
                    organization.currency.symbol if organization.currency else "$"
                ),
                "chart_data": chart_data,
                "recent_activity": recent_activity,
                "booking_stats": booking_stats,
            }
        )


class HandoverCheckViewSet(TenantIsolationMixin, viewsets.ReadOnlyModelViewSet):
    """
    Accessory checklists completed at check out / check in.

    Filters: ?booking=<id>  ?product_unit=<id>  ?open=true (unresolved
    incomplete returns)  ?has_issues=true
    """

    queryset = HandoverCheck.objects.select_related(
        "performed_by",
        "resolved_by",
        "booking_item_unit__booking_item",
        "booking_item_unit__product_unit__product",
    ).prefetch_related("lines")
    serializer_class = HandoverCheckSerializer
    permission_classes = [
        permissions.IsAuthenticated,
        HasPaidSubscription,
        HasModulePermission,
    ]
    required_module = "bookings"

    def get_queryset(self):
        qs = super().get_queryset()
        params = self.request.query_params
        if params.get("booking"):
            qs = qs.filter(
                booking_item_unit__booking_item__booking_id=params["booking"]
            )
        if params.get("product_unit"):
            qs = qs.filter(booking_item_unit__product_unit_id=params["product_unit"])
        if params.get("open") == "true":
            qs = qs.filter(is_incomplete=True, resolved_at__isnull=True)
        if params.get("has_issues") == "true":
            qs = qs.filter(has_issues=True)
        return qs

    @action(detail=True, methods=["post"])
    def resolve(self, request, pk=None):
        """Close a flagged check-in (part found, replaced or written off)."""
        check = self.get_object()
        note = (request.data.get("note") or "").strip()
        if not note:
            return Response(
                {"error": "Add a note saying how this was resolved."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if check.resolved_at:
            return Response(
                {"error": "This has already been resolved."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            check.resolved_at = timezone.now()
            check.resolved_by = request.user
            check.resolution_note = note
            check.save(update_fields=["resolved_at", "resolved_by", "resolution_note"])

            # Last open flag on this unit: the return is now complete. Saving
            # the unit re-evaluates the booking status (signal).
            bu = check.booking_item_unit
            if bu.status == "returned_incomplete" and not bu.has_open_critical_issues():
                bu.status = "returned"
                bu.save(update_fields=["status"])

        return Response(self.get_serializer(check).data)


def note_lost(booking_unit, unit, qty):
    """Write on the booking what was lost and what it costs (issue 83)."""
    booking = booking_unit.booking_item.booking
    price = unit.product.replacement_price
    cost = f", replacement {price * qty:,.2f}" if price else ""
    line = f"Lost at check-in: {qty} x {unit.product.name}"
    if unit.serial_number:
        line += f" ({unit.serial_number})"
    line += f"{cost} ({timezone.localdate():%d %b %Y})."
    booking.comments = "\n".join(p for p in [booking.comments or "", line] if p)
    booking.save(update_fields=["comments"])


HANDOVER_ONLY = ("picked_up", "returned", "returned_incomplete")


class ScanItemAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated, HasPaidSubscription]

    @staticmethod
    def _return_reason(request, booking):
        """On a booking's first check in, why it's coming back: after use, or
        the hire was cancelled after pickup (then a reason is required).
        Returns (reason, note, None) or (None, None, Response) to send back."""
        if booking.return_reason:
            return booking.return_reason, "", None
        reason = (request.data.get("return_reason") or "").strip()
        note = (request.data.get("return_note") or "").strip()
        if not reason:
            return (
                None,
                None,
                Response(
                    {
                        "requires_return_reason": True,
                        "booking_id": booking.booking_id,
                        "message": "Why is this coming back: returned after "
                        "use, or the booking was cancelled?",
                    }
                ),
            )
        if reason not in (Booking.RETURN_AFTER_USE, Booking.RETURN_CANCELLED):
            return (
                None,
                None,
                Response(
                    {"error": "Choose why it's coming back."},
                    status=status.HTTP_400_BAD_REQUEST,
                ),
            )
        if reason == Booking.RETURN_CANCELLED and not note:
            return (
                None,
                None,
                Response(
                    {"error": "Say why the booking was cancelled."},
                    status=status.HTTP_400_BAD_REQUEST,
                ),
            )
        return reason, note, None

    @staticmethod
    def _save_return_reason(booking, reason, note, user):
        """Kept on the booking once the first return has gone through."""
        if booking.return_reason or not reason:
            return
        booking.refresh_from_db()
        booking.return_reason = reason
        fields = ["return_reason"]
        if reason == Booking.RETURN_CANCELLED:
            booking.cancelled_by = "owner"
            booking.cancel_reason = note[:255]
            booking.cancelled_at = timezone.now()
            fields += ["cancelled_by", "cancel_reason", "cancelled_at"]
        if user is not None:
            booking.updated_by = user
            fields.append("updated_by")
        booking.save(update_fields=fields)
        # Once everything is back, a cancelled hire ends as cancelled.
        sync_booking_status(booking)

    def _checklist(self, request, unit, booking_unit, stage, qty):
        """
        Returns (lines, None) when the handover may proceed: lines is empty
        if the unit has no accessories. Returns (None, Response) when the
        client must first confirm the accessory checklist.
        """
        lines = build_checklist(booking_unit, stage, qty)
        if not lines:
            return [], None

        booking = booking_unit.booking_item.booking
        verb = (
            "checking out" if stage == HandoverCheck.STAGE_CHECK_OUT else "checking in"
        )
        prompt = {
            "requires_checklist": True,
            "stage": stage,
            "checklist": lines,
            "quantity": qty,
            "product_name": unit.product.name,
            "unit_name": unit.name,
            "serial_number": unit.serial_number,
            "stock_location": unit.stock_location,
            "booking_id": f"#{booking.booking_id}",
            "client_name": f"{booking.client.first_name} {booking.client.last_name}",
            "message": f"Confirm the accessories you are {verb} with {unit.product.name}.",
        }
        submitted = request.data.get("checklist")
        if submitted is None:
            return None, Response(prompt)
        try:
            return normalize_submission(lines, submitted, stage), None
        except ChecklistOutOfDate:
            prompt["message"] = (
                "The accessory list for this item has changed. Please confirm it again."
            )
            return None, Response(prompt)

    @transaction.atomic
    def post(self, request):
        if not hasattr(request.user, "organization") or not request.user.organization:
            return Response(
                {"error": "No organization associated with user"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serial_number = request.data.get("serial_number")
        action = request.data.get("action")  # 'verify', 'pickup', 'return'
        req_quantity = request.data.get("quantity")
        qty_good = request.data.get("qty_good")
        qty_damaged = request.data.get("qty_damaged")
        qty_lost = request.data.get("qty_lost")
        # For single units: good, damaged or lost (issue 83).
        condition = request.data.get("condition", "good")
        # The validator app knows the exact booking line; the plain scanner
        # matches the first open booking for the serial.
        target = {}
        if request.data.get("booking_item_unit_id"):
            target["pk"] = request.data["booking_item_unit_id"]

        if not serial_number and not target:
            return Response(
                {"error": "Serial number is required"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if serial_number:
            unit_lookup = {"serial_number": serial_number}
        else:
            # No serial/code on the unit (common for bulk stock): the validator
            # names the booking line instead, so resolve the unit through it.
            unit_lookup = {"bookingitemunit__pk": target["pk"]}
        try:
            unit = ProductUnit.objects.select_related("product").get(
                product__organization_id=request.user.organization_id,
                **unit_lookup,
            )
        except (ProductUnit.DoesNotExist, ValueError):
            return Response(
                {"error": "Unit not found on this account"},
                status=status.HTTP_404_NOT_FOUND,
            )

        if action == "verify":
            return Response(
                {
                    "serial_number": unit.serial_number,
                    "product_name": unit.product.name,
                    "unit_name": unit.name,
                    "unit_type": unit.unit_type,
                    "stock_location": unit.stock_location,
                    "status": unit.status,
                    "quantity": unit.quantity,  # total qty (bulk)
                    "available_quantity": unit.quantity_available,  # units available right now
                    "quantity_rented": unit.quantity_rented,
                    "quantity_good": unit.quantity_good,
                    "quantity_damaged": unit.quantity_damaged,
                }
            )

        elif action == "pickup":
            # Handle Single vs Bulk
            if unit.unit_type == "bulk":
                # Find associated BookingItemUnit that still needs picking up
                booking_unit = (
                    BookingItemUnit.objects.filter(
                        product_unit=unit,
                        **target,
                        quantity_picked_up__lt=models.F("quantity"),
                        booking_item__booking__status__in=[
                            "reserved",
                            "confirmed",
                            "picked_up",
                        ],
                    )
                    .select_related(
                        "booking_item__booking", "booking_item__booking__client"
                    )
                    .first()
                )

                if not booking_unit:
                    return Response(
                        {"error": "No pending bulk booking items found for this unit"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if req_quantity is None:
                    # Request quantity from UI
                    remaining = booking_unit.quantity - booking_unit.quantity_picked_up
                    return Response(
                        {
                            "requires_quantity": True,
                            "max_quantity": remaining,
                            "product_name": unit.product.name,
                            "message": f"How many {unit.product.name} are being picked up? ({remaining} remaining)",
                        }
                    )

                try:
                    qty = int(req_quantity)
                    if qty <= 0:
                        raise ValueError()
                except:
                    return Response(
                        {"error": "Invalid quantity"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                remaining = booking_unit.quantity - booking_unit.quantity_picked_up
                if qty > remaining:
                    return Response(
                        {
                            "error": f"Quantity exceeds remaining booking amount ({remaining})"
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                problem = check_out_problem(unit, booking_unit, qty)
                if problem:
                    return Response(
                        {"error": problem}, status=status.HTTP_400_BAD_REQUEST
                    )

                lines, prompt = self._checklist(
                    request, unit, booking_unit, HandoverCheck.STAGE_CHECK_OUT, qty
                )
                if prompt:
                    return prompt

                booking_unit.quantity_picked_up += qty
                if booking_unit.quantity_picked_up == booking_unit.quantity:
                    booking_unit.status = "picked_up"
                    # For bulk, the inventory unit remains rented as long as some items are out
                    unit.status = "rented"
                booking_unit.pickup_date = timezone.now()
                booking_unit.save()
                # Recount what is out (sync_quantities) and the product's
                # totals; before, a bulk check out never lowered "available".
                unit.save()

                # Update parent item pick-up count
                item = booking_unit.booking_item
                item.total_picked_up = (
                    item.units.aggregate(total=Sum("quantity_picked_up"))["total"] or 0
                )
                item.save()

                check = record_check(
                    booking_unit,
                    HandoverCheck.STAGE_CHECK_OUT,
                    qty,
                    lines,
                    request.user,
                    request.data.get("checklist_note", ""),
                )

                booking = item.booking
                return Response(
                    {
                        "success": True,
                        "checklist": check_summary(check),
                        "message": f"Marked {qty} items as Picked Up",
                        "product_name": unit.product.name,
                        "booking_id": f"#{booking.booking_id}",
                        "client_name": f"{booking.client.first_name} {booking.client.last_name}",
                    }
                )

            else:
                # Original single unit logic
                booking_unit = (
                    BookingItemUnit.objects.filter(
                        product_unit=unit,
                        **target,
                        status="pending",
                        booking_item__booking__status__in=[
                            "reserved",
                            "confirmed",
                            "picked_up",
                        ],
                    )
                    .select_related(
                        "booking_item__booking", "booking_item__booking__client"
                    )
                    .first()
                )

                if not booking_unit:
                    return Response(
                        {"error": "No pending booking found for this unit"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                # Still out on another booking, or damaged: it can't go out.
                problem = check_out_problem(unit, booking_unit)
                if problem:
                    return Response(
                        {"error": problem}, status=status.HTTP_400_BAD_REQUEST
                    )

                lines, prompt = self._checklist(
                    request, unit, booking_unit, HandoverCheck.STAGE_CHECK_OUT, 1
                )
                if prompt:
                    return prompt

                unit.status = "rented"
                unit.save()  # triggers sync_quantities()

                booking_unit.status = "picked_up"
                booking_unit.quantity_picked_up = 1
                booking_unit.pickup_date = timezone.now()
                booking_unit.save()

                item = booking_unit.booking_item
                item.total_picked_up = item.units.filter(status="picked_up").count()
                item.save()

                check = record_check(
                    booking_unit,
                    HandoverCheck.STAGE_CHECK_OUT,
                    1,
                    lines,
                    request.user,
                    request.data.get("checklist_note", ""),
                )

                booking = item.booking
                return Response(
                    {
                        "success": True,
                        "checklist": check_summary(check),
                        "message": "Item marked as Picked Up",
                        "product_name": unit.product.name,
                        "serial_number": unit.serial_number,
                        "booking_id": f"#{booking.booking_id}",
                        "client_name": f"{booking.client.first_name} {booking.client.last_name}",
                    }
                )

        elif action == "return":
            if unit.unit_type == "bulk":
                booking_unit = (
                    BookingItemUnit.objects.filter(
                        product_unit=unit,
                        **target,
                        # Consider both fully picked up and partially returned
                        quantity_picked_up__gt=models.F("quantity_returned_good")
                        + models.F("quantity_returned_damaged"),
                    )
                    .select_related(
                        "booking_item__booking", "booking_item__booking__client"
                    )
                    .first()
                )

                if not booking_unit:
                    return Response(
                        {"error": "No items currently picked up for this bulk unit"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                why, why_note, ask = self._return_reason(
                    request, booking_unit.booking_item.booking
                )
                if ask:
                    return ask

                if qty_good is None and qty_damaged is None and qty_lost is None:
                    total_out = booking_unit.quantity_picked_up - (
                        booking_unit.quantity_returned_good
                        + booking_unit.quantity_returned_damaged
                    )
                    return Response(
                        {
                            "requires_quantity": True,
                            "is_return": True,
                            "max_quantity": total_out,
                            "product_name": unit.product.name,
                            "message": f"How many {unit.product.name} are being returned? ({total_out} currently out)",
                        }
                    )

                try:
                    q_good = int(qty_good or 0)
                    q_damaged = int(qty_damaged or 0)
                    q_lost = int(qty_lost or 0)
                    if (
                        min(q_good, q_damaged, q_lost) < 0
                        or (q_good + q_damaged + q_lost) <= 0
                    ):
                        raise ValueError()
                except:
                    return Response(
                        {"error": "Invalid quantities"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                # Lost pieces close the line like a return (issue 83).
                total_returning = q_good + q_damaged + q_lost
                total_out = booking_unit.quantity_picked_up - (
                    booking_unit.quantity_returned_good
                    + booking_unit.quantity_returned_damaged
                )

                if total_returning > total_out:
                    return Response(
                        {
                            "error": f"Quantity exceeds currently out amount ({total_out})"
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                lines, prompt = self._checklist(
                    request,
                    unit,
                    booking_unit,
                    HandoverCheck.STAGE_CHECK_IN,
                    total_returning,
                )
                if prompt:
                    return prompt
                # Recorded before the counts change: expected quantities
                # depend on how many pieces were already back.
                check = record_check(
                    booking_unit,
                    HandoverCheck.STAGE_CHECK_IN,
                    total_returning,
                    lines,
                    request.user,
                    request.data.get("checklist_note", ""),
                    damaged=q_damaged,
                    lost=q_lost,
                )

                booking_unit.quantity_returned_good += q_good
                # Lost pieces count as back-but-not-good, so the hire can
                # close; quantity_lost says which ones never came back.
                booking_unit.quantity_returned_damaged += q_damaged + q_lost
                booking_unit.quantity_lost += q_lost

                # Sync with ghost fields to satisfy NOT NULL constraints
                booking_unit.quantity_returned_in_good_condition = (
                    booking_unit.quantity_returned_good
                )
                booking_unit.quantity_returned_in_damaged_condition = (
                    booking_unit.quantity_returned_damaged
                )

                if (
                    booking_unit.quantity_returned_good
                    + booking_unit.quantity_returned_damaged
                    == booking_unit.quantity_picked_up
                ):
                    booking_unit.status = (
                        "returned_incomplete"
                        if booking_unit.has_open_critical_issues()
                        else "returned"
                    )
                    # Bulk unit return: if all are back, set inventory status
                    unit.status = "available"

                booking_unit.return_date = timezone.now()
                booking_unit.save()

                # Update quantity_damaged on the same unit and re-sync
                if q_damaged > 0:
                    unit.quantity_damaged = min(
                        unit.quantity, (unit.quantity_damaged or 0) + q_damaged
                    )
                # Lost pieces leave the stock and its value.
                if q_lost > 0:
                    unit.quantity = max(0, unit.quantity - q_lost)
                    note_lost(booking_unit, unit, q_lost)
                unit.sync_quantities()  # recalculates good / available
                unit.save()

                # Update parent item return count
                item = booking_unit.booking_item
                item.total_returned = (
                    item.units.aggregate(
                        total=Sum("quantity_returned_good")
                        + Sum("quantity_returned_damaged")
                    )["total"]
                    or 0
                )
                item.save()

                booking = item.booking
                self._save_return_reason(booking, why, why_note, request.user)
                return Response(
                    {
                        "success": True,
                        "checklist": check_summary(check),
                        "message": f"Returned {q_good} good and {q_damaged} damaged"
                        + (f"; {q_lost} lost" if q_lost else ""),
                        "product_name": unit.product.name,
                        "booking_id": f"#{booking.booking_id}",
                        "client_name": f"{booking.client.first_name} {booking.client.last_name}",
                    }
                )

            else:
                # Single unit return
                booking_unit = (
                    BookingItemUnit.objects.filter(
                        product_unit=unit, status="picked_up", **target
                    )
                    .select_related(
                        "booking_item__booking", "booking_item__booking__client"
                    )
                    .first()
                )

                if not booking_unit:
                    return Response(
                        {
                            "error": "This item is not currently marked as picked up in any booking"
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                why, why_note, ask = self._return_reason(
                    request, booking_unit.booking_item.booking
                )
                if ask:
                    return ask

                # Check for condition in request
                if not request.data.get("condition_submitted"):
                    return Response(
                        {
                            "requires_condition": True,
                            "product_name": unit.product.name,
                            "serial_number": unit.serial_number,
                            "message": f"What is the condition of {unit.product.name} (SN: {unit.serial_number})?",
                        }
                    )

                lines, prompt = self._checklist(
                    request, unit, booking_unit, HandoverCheck.STAGE_CHECK_IN, 1
                )
                if prompt:
                    return prompt
                check = record_check(
                    booking_unit,
                    HandoverCheck.STAGE_CHECK_IN,
                    1,
                    lines,
                    request.user,
                    request.data.get("checklist_note", ""),
                    damaged=1 if condition in ("damaged", "lost") else 0,
                    lost=1 if condition == "lost" else 0,
                )

                if condition == "lost":
                    unit.status = "lost"
                    booking_unit.quantity_returned_damaged = 1
                    booking_unit.quantity_returned_in_damaged_condition = 1
                    booking_unit.quantity_lost = 1
                    booking_unit.return_condition = "lost"
                    note_lost(booking_unit, unit, 1)
                elif condition == "damaged":
                    unit.status = "damaged"
                    booking_unit.quantity_returned_damaged = 1
                    booking_unit.quantity_returned_in_damaged_condition = 1
                    booking_unit.return_condition = "damaged"
                else:
                    unit.status = "available"
                    booking_unit.quantity_returned_good = 1
                    booking_unit.quantity_returned_in_good_condition = 1
                    booking_unit.return_condition = "good"

                unit.save()

                booking_unit.status = (
                    "returned_incomplete"
                    if (check and check.is_incomplete) or condition == "lost"
                    else "returned"
                )
                booking_unit.return_date = timezone.now()
                booking_unit.save()

                item = booking_unit.booking_item
                item.total_returned = item.units.filter(
                    status__in=["returned", "returned_incomplete"]
                ).count()
                item.save()

                booking = item.booking
                self._save_return_reason(booking, why, why_note, request.user)
                return Response(
                    {
                        "success": True,
                        "checklist": check_summary(check),
                        "message": (
                            f"Item returned ({condition}) — incomplete: {check.flag_reason}"
                            if check and check.is_incomplete
                            else f"Item marked as Returned ({condition})"
                        ),
                        "product_name": unit.product.name,
                        "serial_number": unit.serial_number,
                        "booking_id": f"#{booking.booking_id}",
                        "client_name": f"{booking.client.first_name} {booking.client.last_name}",
                    }
                )

        return Response({"error": "Invalid action"}, status=status.HTTP_400_BAD_REQUEST)


class StoreFlowCronView(APIView):
    """Scheduled run of the store booking clock (expiry, reminders, unsettled
    cancellations). The same sweep also runs whenever bookings are listed or a
    customer opens their page, so this only catches quiet stores."""

    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        import hmac

        from django.conf import settings

        from . import store_flow

        secret = settings.CRON_SECRET
        auth = request.headers.get("Authorization", "")
        if not secret or not hmac.compare_digest(auth, f"Bearer {secret}"):
            return Response({"error": "Unauthorized"}, status=401)
        store_flow.sweep()
        # The same daily run fills the bell for quiet accounts (issue 78).
        from notification.alerts import send_all_due_alerts

        send_all_due_alerts()
        return Response({"ok": True})
