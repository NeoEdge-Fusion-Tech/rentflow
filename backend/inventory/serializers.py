from django.utils import timezone
from decimal import Decimal
from rest_framework import serializers
from .models import (
    ProductCategory,
    Product,
    ProductUnit,
    Booking,
    BookingItem,
    BookingItemUnit,
    OrganizationBookingSettings,
    MarketplaceTag,
    UnitAccessory,
    ProductAccessory,
    HandoverCheck,
    HandoverCheckLine,
)

from users.mixins import TenantSerializerMixin
from .booking_rules import normalize_days
from .booking_accessories import required_accessory_quantities, sync_accessory_items
from .booking_totals import discounted_booking_total, recalculate_booking_total
from .batching import booking_batch
from .pricing import (
    hire_periods,
    hire_window,
    line_total,
    price_unit_for,
    reprice_booking,
)


class OrganizationBookingSettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrganizationBookingSettings
        fields = [
            "available_days",
            "open_time",
            "close_time",
            "is_accepting_requests",
            "online_payments_enabled",
            "deposit_percent",
            "free_cancel_days",
            "late_fee_per_day",
            "public_url_slug",
            "storefront_name",
        ]
        extra_kwargs = {
            "deposit_percent": {"min_value": 0, "max_value": 100},
            "free_cancel_days": {"min_value": 0, "max_value": 60},
            "late_fee_per_day": {"min_value": 0},
        }

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Older rows may hold a comma-separated string; always return a list.
        try:
            data["available_days"] = normalize_days(data.get("available_days"))
        except ValueError:
            data["available_days"] = []
        # The store link works with the id when there's no custom address.
        data["organization_id"] = instance.organization_id
        return data

    def validate_available_days(self, value):
        try:
            return normalize_days(value)
        except ValueError as e:
            raise serializers.ValidationError(str(e))

    def validate_deposit_percent(self, value):
        if not 0 <= value <= 100:
            raise serializers.ValidationError("Deposit must be between 0% and 100%.")
        return value

    def validate_public_url_slug(self, value):
        # Blank slug means "use the organization id"; store NULL so the
        # unique constraint doesn't clash between organizations.
        return value or None

    def validate(self, attrs):
        open_t = attrs.get(
            "open_time", self.instance.open_time if self.instance else None
        )
        close_t = attrs.get(
            "close_time", self.instance.close_time if self.instance else None
        )
        if open_t and close_t and open_t >= close_t:
            raise serializers.ValidationError(
                {"close_time": "Close time must be later than open time."}
            )
        return attrs


class MarketplaceTagSerializer(serializers.ModelSerializer):
    product_count = serializers.IntegerField(read_only=True, required=False)

    class Meta:
        model = MarketplaceTag
        fields = [
            "id",
            "name",
            "slug",
            "description",
            "sort_order",
            "is_active",
            "product_count",
        ]
        read_only_fields = ["slug"]


class MarketplaceTagBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = MarketplaceTag
        fields = ["id", "name", "slug"]


def _active_tags_field(**kwargs):
    return serializers.PrimaryKeyRelatedField(
        many=True,
        required=False,
        queryset=MarketplaceTag.objects.filter(is_active=True),
        **kwargs,
    )


class ProductCategorySerializer(TenantSerializerMixin, serializers.ModelSerializer):
    default_marketplace_tags = _active_tags_field()

    class Meta:
        model = ProductCategory
        fields = [
            "category_id",
            "name",
            "slug",
            "description",
            "is_active",
            "default_marketplace_tags",
        ]
        read_only_fields = ["slug"]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Include ids of inactive tags too, so the UI can show them.
        data["default_marketplace_tags"] = [
            t.id for t in instance.default_marketplace_tags.all()
        ]
        return data


class UnitAccessorySerializer(serializers.ModelSerializer):
    accessory_id = serializers.IntegerField(required=False)
    quantity = serializers.IntegerField(min_value=1, default=1)

    class Meta:
        model = UnitAccessory
        fields = [
            "accessory_id",
            "kind",
            "name",
            "quantity",
            "description",
            "is_critical",
        ]


def sync_accessories(unit, accessories_data):
    """Make the unit's active accessories match `accessories_data`. Removed
    ones are deactivated (not deleted) so past checklists keep their link."""
    existing = {a.accessory_id: a for a in unit.accessories.filter(is_active=True)}
    for index, data in enumerate(accessories_data):
        data = dict(data)
        acc_id = data.pop("accessory_id", None)
        data["sort_order"] = index
        acc = existing.pop(acc_id, None) if acc_id else None
        if acc:
            for attr, value in data.items():
                setattr(acc, attr, value)
            acc.save()
        else:
            UnitAccessory.objects.create(product_unit=unit, **data)
    for acc in existing.values():
        acc.is_active = False
        acc.save(update_fields=["is_active", "updated_at"])


class ProductUnitSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    product_unit_id = serializers.IntegerField(required=False)
    accessories = UnitAccessorySerializer(many=True, required=False)
    # Override to remove automatic unique validator for nested updates
    serial_number = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )

    class Meta:
        model = ProductUnit
        fields = [
            "product_unit_id",
            "product",
            "name",
            "unit_type",
            "serial_number",
            "status",
            "description",
            "stock_location",
            "image",
            "unit_cost_price",
            "quantity",
            "cost_price",
            "rental_price",
            "unit",
            "quantity_available",
            "quantity_rented",
            "quantity_good",
            "quantity_damaged",
            "accessories",
        ]
        read_only_fields = [
            "product",
            "cost_price",
            "quantity_available",
            "quantity_rented",
            "quantity_good",
        ]
        # No negative prices (issue 43).
        extra_kwargs = {
            "unit_cost_price": {"min_value": 0},
            "rental_price": {"min_value": 0},
        }
        # quantity_damaged is writable — user can mark how many are damaged

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Only active accessories (removed ones are kept for history).
        data["accessories"] = UnitAccessorySerializer(
            [a for a in instance.accessories.all() if a.is_active], many=True
        ).data
        return data

    def create(self, validated_data):
        accessories = validated_data.pop("accessories", None)
        unit = super().create(validated_data)
        if accessories is not None:
            sync_accessories(unit, accessories)
        return unit

    def update(self, instance, validated_data):
        accessories = validated_data.pop("accessories", None)
        unit = super().update(instance, validated_data)
        if accessories is not None:
            sync_accessories(unit, accessories)
        return unit

    def validate_quantity_damaged(self, value):
        """Ensure quantity_damaged does not exceed the unit's total quantity."""
        # quantity may be in the incoming data or on the instance
        instance = getattr(self, "instance", None)
        quantity = (
            self.initial_data.get("quantity") if hasattr(self, "initial_data") else None
        )
        if quantity is None and instance:
            quantity = instance.quantity
        if quantity is not None:
            try:
                if value > int(quantity):
                    raise serializers.ValidationError(
                        f"Damaged quantity ({value}) cannot exceed total quantity ({quantity})."
                    )
            except (TypeError, ValueError):
                pass
        return value

    def _organization(self, data):
        product = data.get("product")
        if product is not None and getattr(product, "organization_id", None):
            return product.organization_id
        parent = getattr(self, "parent", None)
        root = getattr(parent, "parent", None) or parent
        instance = getattr(root, "instance", None)
        if instance is not None and getattr(instance, "organization_id", None):
            return instance.organization_id
        request = self.context.get("request")
        return getattr(getattr(request, "user", None), "organization_id", None)

    def validate(self, data):
        serial = (data.get("serial_number") or "").strip()
        if serial:
            data["serial_number"] = serial
            # Serial numbers are unique within an organization. product_unit_id
            # is writable here so edits don't clash with themselves.
            qs = ProductUnit.objects.filter(
                serial_number__iexact=serial,
                organization_id=self._organization(data),
            )
            unit_id = data.get("product_unit_id")
            if unit_id:
                qs = qs.exclude(product_unit_id=unit_id)
            clash = qs.select_related("product").first()
            if clash:
                raise serializers.ValidationError(
                    {
                        "serial_number": f"{serial} is already used by "
                        f"“{clash.product.name}”. Use a different one."
                    }
                )
        # You can't own fewer than you have out with clients (issue 39).
        unit_id = data.get("product_unit_id") or getattr(
            self.instance, "product_unit_id", None
        )
        if unit_id and "quantity" in data:
            from django.db.models import F, Sum

            out = (
                BookingItemUnit.objects.filter(product_unit_id=unit_id).aggregate(
                    n=Sum(
                        F("quantity_picked_up")
                        - F("quantity_returned_good")
                        - F("quantity_returned_damaged")
                    )
                )["n"]
                or 0
            )
            if data["quantity"] < out:
                raise serializers.ValidationError(
                    {
                        "quantity": f"{out} of these are out with clients right "
                        f"now, so the quantity can't be less than {out}."
                    }
                )
        return data


class ProductAccessoryLinkSerializer(serializers.ModelSerializer):
    """A stock product that goes out with this one (see ProductAccessory)."""

    accessory = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    accessory_name = serializers.ReadOnlyField(source="accessory.name")
    quantity = serializers.IntegerField(min_value=1, default=1)

    class Meta:
        model = ProductAccessory
        fields = ["accessory", "accessory_name", "quantity", "is_charged"]


def sync_linked_accessories(product, links_data):
    """Make the product's accessory products match `links_data`."""
    existing = {link.accessory_id: link for link in product.linked_accessories.all()}
    for index, data in enumerate(links_data):
        accessory = data["accessory"]
        link = existing.pop(accessory.pk, None) or ProductAccessory(
            product=product, accessory=accessory
        )
        link.quantity = data.get("quantity", 1)
        # Charged unless the owner chose "Included free": a missed choice
        # must not give an accessory away.
        link.is_charged = data.get("is_charged", True)
        link.sort_order = index
        link.save()
    for link in existing.values():
        link.delete()


class ProductSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)
    units = ProductUnitSerializer(many=True, required=False)
    # Omitted = leave as is.
    linked_accessories = ProductAccessoryLinkSerializer(many=True, required=False)
    marketplace_tags = _active_tags_field()
    created_by_name = serializers.SerializerMethodField()
    updated_by_name = serializers.SerializerMethodField()

    def get_created_by_name(self, obj):
        if obj.created_by:
            return (
                f"{obj.created_by.first_name} {obj.created_by.last_name}".strip()
                or obj.created_by.email
            )
        return None

    def get_updated_by_name(self, obj):
        if obj.updated_by:
            return (
                f"{obj.updated_by.first_name} {obj.updated_by.last_name}".strip()
                or obj.updated_by.email
            )
        return None

    class Meta:
        model = Product
        fields = [
            "product_id",
            "category",
            "category_name",
            "name",
            "slug",
            "description",
            "replacement_price",
            "image",
            "total_quantity",
            "total_quantity_good_condition",
            "total_quantity_good_condition_available",
            "total_quantity_damaged_condition",
            "is_active",
            "total_cost_price",
            "available_for_rental",
            "marketplace_tags",
            "units",
            "linked_accessories",
            "created_by_name",
            "updated_by_name",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {"replacement_price": {"min_value": 0}}
        read_only_fields = [
            "total_quantity_good_condition",
            "total_quantity_good_condition_available",
            "total_quantity_damaged_condition",
            "total_quantity",
            "total_cost_price",
            "slug",
            "created_at",
            "updated_at",
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        tags = list(instance.marketplace_tags.all())
        data["marketplace_tags"] = [t.id for t in tags]
        data["marketplace_tag_details"] = MarketplaceTagBriefSerializer(
            tags, many=True
        ).data
        return data

    def _check_marketplace_profile(self, data):
        """Listing on the marketplace needs a complete company profile."""
        listing = data.get("available_for_rental")
        if not listing:
            return
        request = self.context.get("request")
        org = (
            self.instance.organization
            if self.instance is not None
            else getattr(getattr(request, "user", None), "organization", None)
        )
        if request is not None and request.user.is_superuser and org is None:
            return
        from users.marketplace import marketplace_profile_missing, missing_message

        missing = marketplace_profile_missing(org)
        if missing:
            raise serializers.ValidationError(
                {"available_for_rental": missing_message(missing)}
            )

    def validate(self, data):
        self._check_marketplace_profile(data)
        # The same serial number twice in one save.
        seen = set()
        for unit in data.get("units") or []:
            serial = (unit.get("serial_number") or "").strip().lower()
            if not serial:
                continue
            if serial in seen:
                raise serializers.ValidationError(
                    {
                        "units": f"Serial number {unit['serial_number']} is used on more than one unit."
                    }
                )
            seen.add(serial)
        if not self.instance and not data.get("units"):
            raise serializers.ValidationError(
                {
                    "units": "At least one product unit is required when creating a product."
                }
            )
        self._check_linked_accessories(data.get("linked_accessories"))
        return data

    def _check_linked_accessories(self, links):
        if not links:
            return
        if self.instance is not None:
            org_id = self.instance.organization_id
        else:
            request = self.context.get("request")
            org_id = getattr(getattr(request, "user", None), "organization_id", None)
        seen = set()
        for link in links:
            accessory = link["accessory"]
            if accessory.organization_id != org_id:
                raise serializers.ValidationError(
                    {"linked_accessories": "Accessory product not found."}
                )
            if self.instance is not None and accessory.pk == self.instance.pk:
                raise serializers.ValidationError(
                    {"linked_accessories": "A product can't be its own accessory."}
                )
            if accessory.pk in seen:
                raise serializers.ValidationError(
                    {
                        "linked_accessories": f"“{accessory.name}” is listed more than once."
                    }
                )
            seen.add(accessory.pk)

    def create(self, validated_data):
        units_data = validated_data.pop("units", [])
        tags = validated_data.pop("marketplace_tags", None)
        links = validated_data.pop("linked_accessories", None)
        product = Product.objects.create(**validated_data)
        if links:
            sync_linked_accessories(product, links)
        if tags is None:
            # Fall back to the category's default tags.
            tags = list(
                product.category.default_marketplace_tags.filter(is_active=True)
            )
        product.marketplace_tags.set(tags)
        for unit_data in units_data:
            # Pop product_unit_id if present (could be None or dummy)
            unit_data.pop("product_unit_id", None)
            accessories = unit_data.pop("accessories", None)
            unit = ProductUnit.objects.create(product=product, **unit_data)
            if accessories:
                sync_accessories(unit, accessories)

        product.save()  # Trigger quantity sync from units
        return product

    def update(self, instance, validated_data):
        units_data = validated_data.pop("units", None)
        tags = validated_data.pop("marketplace_tags", None)
        links = validated_data.pop("linked_accessories", None)
        if links is not None:
            sync_linked_accessories(instance, links)
        if tags is not None:
            # Keep any now-inactive tags the product already had; only the
            # active ones are selectable, so the client can't resend them.
            inactive = list(instance.marketplace_tags.filter(is_active=False))
            instance.marketplace_tags.set([*tags, *inactive])

        # Update basic fields
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        instance.save()

        if units_data is not None:
            existing_units = {u.product_unit_id: u for u in instance.units.all()}

            for unit_data in units_data:
                unit_id = unit_data.pop("product_unit_id", None)
                accessories = unit_data.pop("accessories", None)
                if unit_id and unit_id in existing_units:
                    unit = existing_units.pop(unit_id)
                    for attr, value in unit_data.items():
                        setattr(unit, attr, value)
                    unit.save()
                else:
                    unit = ProductUnit.objects.create(product=instance, **unit_data)
                # Omitted = leave as is (older clients don't send it).
                if accessories is not None:
                    sync_accessories(unit, accessories)

            # Remaining units were removed
            for unit in existing_units.values():
                unit.delete()

        instance.save()  # Final sync
        return instance


class HandoverCheckLineSerializer(serializers.ModelSerializer):
    shortfall = serializers.ReadOnlyField()

    class Meta:
        model = HandoverCheckLine
        fields = [
            "line_id",
            "accessory",
            "kind",
            "name",
            "is_critical",
            "expected_quantity",
            "confirmed_quantity",
            "shortfall",
            "issue",
            "note",
        ]


def _user_name(user):
    if not user:
        return None
    full = " ".join(p for p in (user.first_name, user.last_name) if p).strip()
    return full or getattr(user, "email", None) or user.username


class HandoverCheckSerializer(serializers.ModelSerializer):
    lines = HandoverCheckLineSerializer(many=True, read_only=True)
    performed_by_name = serializers.SerializerMethodField()
    resolved_by_name = serializers.SerializerMethodField()
    booking_id = serializers.ReadOnlyField(
        source="booking_item_unit.booking_item.booking_id"
    )
    product_name = serializers.ReadOnlyField(
        source="booking_item_unit.product_unit.product.name"
    )
    serial_number = serializers.ReadOnlyField(
        source="booking_item_unit.product_unit.serial_number"
    )

    class Meta:
        model = HandoverCheck
        fields = [
            "check_id",
            "booking_item_unit",
            "booking_id",
            "product_name",
            "serial_number",
            "stage",
            "quantity",
            "quantity_damaged",
            "quantity_lost",
            "note",
            "has_issues",
            "is_incomplete",
            "flag_reason",
            "performed_by_name",
            "performed_at",
            "resolved_at",
            "resolved_by_name",
            "resolution_note",
            "lines",
        ]
        read_only_fields = fields

    def get_performed_by_name(self, obj):
        return _user_name(obj.performed_by)

    def get_resolved_by_name(self, obj):
        return _user_name(obj.resolved_by)


class BookingItemUnitSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    unit_name = serializers.ReadOnlyField(source="product_unit.name")
    serial_number = serializers.ReadOnlyField(source="product_unit.serial_number")
    status = serializers.ReadOnlyField()
    handover_checks = HandoverCheckSerializer(many=True, read_only=True)
    unit_type = serializers.ReadOnlyField(source="product_unit.unit_type")
    quantity_returned = serializers.ReadOnlyField(source="total_returned")

    class Meta:
        model = BookingItemUnit
        fields = [
            "booking_item_unit_id",
            "product_unit",
            "unit_name",
            "unit_type",
            "serial_number",
            "quantity",
            "quantity_picked_up",
            "quantity_returned_good",
            "quantity_returned_damaged",
            "quantity_lost",
            "quantity_returned",
            "pickup_date",
            "return_date",
            "status",
            "handover_checks",
        ]


def _handover_log(booking):
    """When it went out and came back, by whom, and what came back damaged or
    lost, for the booking page."""
    checks = list(
        HandoverCheck.objects.filter(booking_item_unit__booking_item__booking=booking)
        .select_related(
            "performed_by",
            "booking_item_unit__product_unit",
            "booking_item_unit__product_unit__product",
        )
        .order_by("-performed_at", "-check_id")
    )

    def last(stage):
        c = next((c for c in checks if c.stage == stage), None)
        return {"at": c.performed_at, "by": _user_name(c.performed_by)} if c else None

    problems = []
    for c in checks:
        if c.stage != HandoverCheck.STAGE_CHECK_IN:
            continue
        unit = c.booking_item_unit.product_unit
        name = unit.product.name + (
            f" ({unit.serial_number})" if unit.serial_number else ""
        )
        lost = c.quantity_lost
        damaged = max(0, c.quantity_damaged - (lost if unit.unit_type != "bulk" else 0))
        if damaged:
            problems.append({"kind": "damaged", "quantity": damaged, "name": name})
        if lost:
            problems.append({"kind": "lost", "quantity": lost, "name": name})
        for ln in c.lines.all():
            if ln.issue in ("missing", "damaged"):
                problems.append(
                    {
                        "kind": ln.issue,
                        "quantity": ln.expected_quantity - ln.confirmed_quantity,
                        "name": f"{ln.name} (with {unit.product.name})",
                    }
                )
    return {
        "last_check_out": last(HandoverCheck.STAGE_CHECK_OUT),
        "last_check_in": last(HandoverCheck.STAGE_CHECK_IN),
        "problems": problems,
        "can_undo": bool(checks) and booking.status != "cancelled",
        "last_action": (
            (
                "check_out"
                if checks[0].stage == HandoverCheck.STAGE_CHECK_OUT
                else "check_in"
            )
            if checks
            else None
        ),
    }


def _price_line(item_data, pickup, return_date, keep_unit=None):
    """Fill a line's rate (if missing), pricing unit, periods and total.

    keep_unit: an existing line's pricing unit, kept as booked ('' = an old
    flat-priced line). See inventory/pricing.py.
    """
    product = item_data.get("product")
    if item_data.get("unit_price") is None:
        first_unit = product.units.first() if product else None
        item_data["unit_price"] = first_unit.rental_price if first_unit else 0
    if keep_unit is not None:
        price_unit = keep_unit
    else:
        chosen = next(
            (
                u.get("product_unit")
                for u in item_data.get("units") or []
                if u.get("product_unit") is not None
            ),
            None,
        )
        price_unit = price_unit_for(product, chosen)
    periods = hire_periods(price_unit, pickup, return_date) if price_unit else 1
    item_data["price_unit"] = price_unit
    item_data["periods"] = periods
    item_data["total_price"] = line_total(
        item_data["unit_price"], item_data.get("quantity_booked"), periods
    )
    return item_data


class BookingItemSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    units = BookingItemUnitSerializer(many=True, required=False)

    product_name = serializers.ReadOnlyField(source="product.name")
    # Writable so an edit updates the existing line instead of deleting and
    # recreating it (which would drop its accessory lines and their units).
    booking_item_id = serializers.IntegerField(required=False)
    # Set on lines the server added because another line's product needs
    # them (ProductAccessory). Clients show these read-only.
    parent_item = serializers.PrimaryKeyRelatedField(read_only=True)
    accessory_for = serializers.ReadOnlyField(source="parent_item.product.name")

    class Meta:
        model = BookingItem
        fields = [
            "booking_item_id",
            "parent_item",
            "accessory_for",
            "product",
            "product_name",
            "quantity_booked",
            "unit_price",
            "price_unit",
            "periods",
            "total_price",
            "units",
            "total_picked_up",
            "total_returned",
        ]
        read_only_fields = ["total_price", "price_unit", "periods"]
        extra_kwargs = {"unit_price": {"min_value": 0}}

    def validate(self, data):
        # Default unit_price from product if not provided. A price of 0 is a
        # real price (a free item), so only a missing one is filled in.
        if data.get("unit_price") is None and data.get("product"):
            first_unit = data["product"].units.first()
            data["unit_price"] = first_unit.rental_price if first_unit else 0

        booking = data.get("booking") or getattr(self.instance, "booking", None)
        if data.get("product") is not None and booking is not None:
            keep = None
            if self.instance and self.instance.product_id == data["product"].pk:
                keep = self.instance.price_unit
            data.setdefault(
                "quantity_booked", getattr(self.instance, "quantity_booked", 0)
            )
            _price_line(data, *hire_window(booking), keep)
        elif data.get("unit_price") is not None and data.get("quantity_booked"):
            data["total_price"] = data["unit_price"] * data["quantity_booked"]

        return data


class ProductAvailabilitySerializer(serializers.Serializer):
    product_id = serializers.IntegerField()
    start_date = serializers.DateTimeField()
    end_date = serializers.DateTimeField()
    available_quantity = serializers.IntegerField()
    total_good_condition = serializers.IntegerField()
    available_units = serializers.JSONField()


class BookingSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    organization_id = serializers.IntegerField(read_only=True)
    # Money taken while creating the booking. It is recorded as a Payment
    # (with its receipt); amount_paid itself is read-only and always the sum
    # of the booking's payments (payment/ledger.py).
    initial_payment = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        min_value=0,
        required=False,
        write_only=True,
    )
    initial_payment_method = serializers.CharField(
        required=False, allow_blank=True, write_only=True
    )
    # Pieces booked / out / back, so a short return (188 of 200) shows on
    # the booking, not only in the validator.
    handover = serializers.SerializerMethodField()
    # Store requests: what the owner needs to decide (inventory/store_flow.py).
    flow = serializers.SerializerMethodField()
    # Out with the client after the return date (issue 55).
    days_late = serializers.SerializerMethodField()
    # The organization's currency, for lists that span organizations.
    currency_symbol = serializers.CharField(
        source="organization.currency.symbol", read_only=True, default=None
    )
    items = BookingItemSerializer(many=True, required=False)
    client_name = serializers.SerializerMethodField()
    client_phone = serializers.ReadOnlyField(source="client.phone_number")
    client_email = serializers.ReadOnlyField(source="client.email")
    created_by_name = serializers.SerializerMethodField()
    updated_by_name = serializers.SerializerMethodField()
    has_invoice = serializers.SerializerMethodField()
    receipts_summary = serializers.SerializerMethodField()
    invoices_summary = serializers.SerializerMethodField()
    organization_name = serializers.SerializerMethodField()

    def get_organization_name(self, obj):
        if obj.organization:
            return obj.organization.name
        return None

    def get_invoices_summary(self, obj):
        # Uses the list's prefetched invoices (one query for every booking).
        invoices = sorted(obj.invoices.all(), key=lambda i: i.invoice_id)
        return [
            {
                "invoice_id": inv.invoice_id,
                "invoice_number": inv.invoice_number,
                "amount": inv.total_amount,
                "date": inv.issue_date,
                "status": inv.status,
            }
            for inv in invoices
        ]

    def get_receipts_summary(self, obj):
        receipts = []
        for payment in obj.payments.all():
            receipt = getattr(payment, "receipt", None)
            if receipt is not None:
                receipts.append(receipt)
        return [
            {
                "receipt_id": r.receipt_id,
                "receipt_number": r.receipt_number,
                "amount": r.amount,
                "date": r.issue_date,
            }
            for r in sorted(receipts, key=lambda r: r.receipt_id)
        ]

    def get_has_invoice(self, obj):
        return len(obj.invoices.all()) > 0

    def get_days_late(self, obj):
        if obj.status != "picked_up" or not obj.return_date:
            return 0
        late = timezone.now() - obj.return_date
        if late.total_seconds() <= 0:
            return 0
        # Any part of a day late counts as a day.
        return late.days + (1 if late.seconds else 0)

    def get_flow(self, obj):
        if obj.source != "store":
            return None
        from . import store_flow

        data = {
            "customer_has_email": bool(obj.client_id and obj.client.email),
            "deposit_overdue": store_flow.deposit_overdue(obj),
            "missed": obj.status == "expired",
            "late_reply_possible": obj.status == "expired"
            and not store_flow.hire_has_started(obj),
            "agreement_enabled": store_flow.agreement_enabled(),
            "decline_reasons": store_flow.DECLINE_REASONS,
        }
        # The clash checks cost queries: only when one booking is opened
        # (or just changed), never for each row of the list.
        view = self.context.get("view")
        if getattr(view, "action", "") == "list":
            return data
        if obj.status in ("request", "expired"):
            data["clashes"] = store_flow.clashes(obj)
            data["other_requests"] = store_flow.other_requests_for_same_items(obj)
        if obj.status == "reserved":
            from payment.models import Payment

            data["unfinished_payment"] = Payment.objects.filter(
                booking=obj, status="pending"
            ).exists()
        return data

    def get_handover(self, obj):
        items = list(obj.items.all())
        booked = sum(i.quantity_booked or 0 for i in items)
        out = sum(i.total_picked_up or 0 for i in items)
        back = sum(i.total_returned or 0 for i in items)
        data = {
            "booked": booked,
            "out": out,
            "back": back,
            # Went out and hasn't come back yet.
            "not_returned": max(0, out - back),
            # Marked returned by hand before check ins were required: the
            # stock is still out until someone checks it in (fix list 1).
            "needs_check_in": obj.status in ("returned", "returned_incomplete")
            and out > back,
        }
        if self.context.get("view") is not None and getattr(
            self.context["view"], "action", None
        ) in ("retrieve", "check_in_all", "undo_handover"):
            data.update(_handover_log(obj))
        return data

    def get_client_name(self, obj):
        c = obj.client
        if not c:
            return "Unknown Client"
        return (
            c.business_name
            or f"{c.first_name or ''} {c.last_name or ''}".strip()
            or c.contact_name
            or obj.contact_name
            or "Unknown Client"
        )

    def get_created_by_name(self, obj):
        if obj.created_by:
            return (
                f"{obj.created_by.first_name} {obj.created_by.last_name}".strip()
                or obj.created_by.email
            )
        return None

    def get_updated_by_name(self, obj):
        if obj.updated_by:
            return (
                f"{obj.updated_by.first_name} {obj.updated_by.last_name}".strip()
                or obj.updated_by.email
            )
        return None

    class Meta:
        model = Booking
        fields = [
            "booking_id",
            "client",
            "client_name",
            "client_phone",
            "client_email",
            "booking_date",
            "pickup_date",
            "return_date",
            "delivery_mode",
            "booking_title",
            "event_location",
            "contact_name",
            "contact_phone",
            "status",
            "payment_status",
            "total_amount",
            "amount_paid",
            "initial_payment",
            "initial_payment_method",
            "discount_amount",
            "discount_percentage",
            "items",
            "organization_name",
            "organization_id",
            "handover",
            "currency_symbol",
            "created_by_name",
            "updated_by_name",
            "has_invoice",
            "receipts_summary",
            "invoices_summary",
            # Details a guest gave when requesting via storefront/marketplace.
            "note_for_org",
            "setup_date",
            "set_down_date",
            "event_type",
            "address",
            "city",
            "country",
            "created_at",
            "updated_at",
            "flow",
            "days_late",
            "source",
            "waiting_on",
            "respond_by",
            "expired_from",
            "accepted_at",
            "agreed_at",
            "owner_note",
            "decline_reason",
            "deposit_due",
            "deposit_due_by",
            "cancelled_by",
            "cancel_reason",
            "cancelled_at",
            "return_reason",
            "refund_state",
            "refund_due",
            "settle_by",
            "cancellation_costs",
        ]
        read_only_fields = [
            "return_reason",
            "source",
            "waiting_on",
            "respond_by",
            "expired_from",
            "accepted_at",
            "agreed_at",
            "decline_reason",
            "deposit_due",
            "deposit_due_by",
            "cancelled_by",
            "cancel_reason",
            "cancelled_at",
            "refund_state",
            "refund_due",
            "settle_by",
            "cancellation_costs",
            "total_amount",
            "amount_paid",
            "payment_status",
            "note_for_org",
            "setup_date",
            "set_down_date",
            "address",
            "city",
            "country",
            "created_at",
            "updated_at",
        ]

    def validate(self, data):
        # A delivery needs somewhere to deliver to (issue 84).
        inst = self.instance
        mode = data.get("delivery_mode", getattr(inst, "delivery_mode", "pickup"))
        where = data.get(
            "event_location", getattr(inst, "event_location", None)
        ) or getattr(inst, "address", None)
        if mode == "delivery" and not (where or "").strip():
            raise serializers.ValidationError(
                {"event_location": "Add the delivery address."}
            )
        # Validate existence of items
        if not self.instance and not data.get("items"):
            raise serializers.ValidationError(
                {
                    "items": "At least one booking item is required when creating a booking."
                }
            )

        # Validate availability for each item
        pickup = data.get("pickup_date")
        return_date = data.get("return_date")

        if pickup and return_date and pickup > return_date:
            raise serializers.ValidationError("Return date must be after pickup date.")

        # Aggregate requested quantities by product from the payload.
        # Accessory lines a client echoes back are managed by the server, so
        # they are dropped here and counted from the product links instead.
        items_payload = self._without_accessory_lines(data.get("items", []))
        if "items" in data:
            data["items"] = items_payload
        product_quantities = {}
        for item in items_payload:
            product = item.get("product")
            qty = item.get("quantity_booked", 0)
            if product:
                p_id = product.product_id
                product_quantities[p_id] = product_quantities.get(p_id, 0) + qty
        if "items" in data:
            accessory_needs = required_accessory_quantities(
                [(i.get("product"), i.get("quantity_booked", 0)) for i in items_payload]
            )
        else:
            accessory_needs = {}
        for p_id, qty in accessory_needs.items():
            product_quantities[p_id] = product_quantities.get(p_id, 0) + qty

        # Check availability for each unique product in the request
        for product_id, total_requested_qty in product_quantities.items():
            from .models import Product

            product = Product.objects.get(pk=product_id)

            exclude_id = self.instance.booking_id if self.instance else None

            # Use specific availability if dates are provided, otherwise fallback to total good condition
            unavailable = []
            if pickup and return_date:
                avail = product.get_availability(
                    pickup, return_date, exclude_booking_id=exclude_id
                )
                available_units_qs, unavailable = product.unit_availability(
                    pickup, return_date, exclude_booking_id=exclude_id
                )
                available_unit_ids = {
                    u.product_unit_id: u.temp_available_qty for u in available_units_qs
                }
            else:
                avail = product.total_quantity_good_condition
                available_unit_ids = {
                    u.product_unit_id: u.quantity_good
                    for u in product.units.exclude(status="damaged")
                }
            why = {u["product_unit_id"]: u["reason"] for u in unavailable}

            def unit_label(u):
                return u.get("serial_number") or u.get("name") or product.name

            # A specific unit first: its own reason is the most useful.
            for item in items_payload:
                if item.get("product", None) == product:
                    for unit_data in item.get("units", []):
                        unit_obj = unit_data.get("product_unit")
                        qty_req = unit_data.get("quantity", 1)
                        if unit_obj:
                            avail_qty_for_unit = available_unit_ids.get(
                                unit_obj.product_unit_id, 0
                            )
                            if qty_req > avail_qty_for_unit:
                                label = (
                                    unit_obj.serial_number
                                    or unit_obj.name
                                    or product.name
                                )
                                reason = why.get(
                                    unit_obj.product_unit_id,
                                    "not available for these dates",
                                )
                                raise serializers.ValidationError(
                                    f"{label} ({product.name}) can't be booked: {reason}."
                                )

            if total_requested_qty > avail:
                reasons = "; ".join(
                    f"{unit_label(u)} {u['reason']}" for u in unavailable[:3]
                )
                raise serializers.ValidationError(
                    f"Only {avail} of '{product.name}' can be booked for these dates"
                    + (f" ({reasons})." if reasons else ".")
                )

        return data

    def _without_accessory_lines(self, items):
        if not self.instance:
            return list(items)
        accessory_ids = set(
            self.instance.items.filter(parent_item__isnull=False).values_list(
                "booking_item_id", flat=True
            )
        )
        return [i for i in items if i.get("booking_item_id") not in accessory_ids]

    def create(self, validated_data):
        from django.db import transaction

        initial_payment = validated_data.pop("initial_payment", None) or 0
        method = validated_data.pop("initial_payment_method", "") or ""
        # Older clients sent the money as amount_paid; treat it the same way.
        initial_payment = initial_payment or self.initial_data.get("amount_paid") or 0
        with transaction.atomic():
            # Invoice lines and stock totals once, after every line is saved.
            with booking_batch():
                booking = self._create_booking(validated_data)
            if initial_payment and float(initial_payment) > 0:
                self._take_initial_payment(booking, initial_payment, method)
        booking.refresh_from_db()
        return booking

    def _take_initial_payment(self, booking, amount, method):
        from payment import ledger

        invoice = ledger.main_invoice(booking)
        if invoice is None:
            raise serializers.ValidationError(
                {"initial_payment": "This booking has no invoice to pay."}
            )
        invoice.refresh_from_db()
        request = self.context.get("request")
        try:
            ledger.record_payment(
                invoice=invoice,
                amount=amount,
                user=getattr(request, "user", None),
                method=method,
            )
        except ledger.PaymentError as e:
            raise serializers.ValidationError({"initial_payment": str(e)})

    def _create_booking(self, validated_data):
        items_data = validated_data.pop("items", [])

        pickup = validated_data.get("pickup_date")
        return_date = validated_data.get("return_date")
        for item_data in items_data:
            _price_line(item_data, pickup, return_date)

        # Calculate total_amount from items (rate x quantity x periods)
        total = sum((i["total_price"] for i in items_data), Decimal("0"))
        validated_data["total_amount"] = discounted_booking_total(
            total,
            validated_data.get("discount_amount", 0),
            validated_data.get("discount_percentage", 0),
        )

        booking = Booking.objects.create(**validated_data)
        for item_data in items_data:
            units_data = item_data.pop("units", [])
            item_data.pop("booking_item_id", None)

            booking_item = BookingItem.objects.create(booking=booking, **item_data)

            # Create BookingItemUnits if provided
            for unit_entry in units_data:
                BookingItemUnit.objects.create(
                    booking_item=booking_item,
                    product_unit=unit_entry["product_unit"],
                    quantity=unit_entry.get("quantity", 1),
                    pickup_date=booking.pickup_date,
                    return_date=booking.return_date,
                )
        if sync_accessory_items(booking):
            # Charged accessories add to the total.
            recalculate_booking_total(booking)
            booking.save()
        return booking

    def update(self, instance, validated_data):
        from django.db import transaction

        # Invoice lines and stock totals once, after every line is saved.
        with transaction.atomic(), booking_batch():
            return self._update_booking(instance, validated_data)

    def _update_booking(self, instance, validated_data):
        items_data = validated_data.pop("items", None)

        # Update basic fields
        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if items_data is not None:
            # For simplicity in this demo/MVP, we'll sync items
            # In a real app, you might want more granular updates
            # Accessory lines are not in the client's list; they follow
            # their parent line (see sync_accessory_items below).
            existing_items = {
                item.booking_item_id: item
                for item in instance.items.filter(parent_item__isnull=True)
            }

            for item_data in items_data:
                item_id = item_data.get("booking_item_id")
                units_data = item_data.pop("units", [])

                existing = existing_items.get(item_id) if item_id else None
                # A line keeps the pricing unit it was booked with unless
                # its product changes (old lines stay a flat price).
                keep = (
                    existing.price_unit
                    if existing is not None
                    and existing.product_id == item_data["product"].pk
                    else None
                )
                item_data["units"] = units_data
                _price_line(item_data, *hire_window(instance), keep)
                item_data.pop("units", None)

                item_data.pop("booking_item_id", None)
                if item_id and item_id in existing_items:
                    item = existing_items.pop(item_id)
                    for attr, value in item_data.items():
                        setattr(item, attr, value)
                    item.save()
                    booking_item = item
                else:
                    booking_item = BookingItem.objects.create(
                        booking=instance, **item_data
                    )

                # Sync Units
                if units_data is not None:
                    existing_units = {
                        u.booking_item_unit_id: u for u in booking_item.units.all()
                    }

                    for unit_entry in units_data:
                        unit_id = unit_entry.get("booking_item_unit_id")
                        # Basic fields for create/update
                        unit_fields = {
                            "product_unit": unit_entry["product_unit"],
                            "quantity": unit_entry.get("quantity", 1),
                            "quantity_picked_up": unit_entry.get(
                                "quantity_picked_up", 0
                            ),
                            "quantity_returned_good": unit_entry.get(
                                "quantity_returned_good", 0
                            ),
                            "quantity_returned_damaged": unit_entry.get(
                                "quantity_returned_damaged", 0
                            ),
                            "pickup_date": instance.pickup_date,
                            "return_date": instance.return_date,
                        }

                        if unit_id and unit_id in existing_units:
                            unit = existing_units.pop(unit_id)
                            for attr, value in unit_fields.items():
                                setattr(unit, attr, value)
                            unit.save()
                        else:
                            BookingItemUnit.objects.create(
                                booking_item=booking_item, **unit_fields
                            )

                    # Delete removed units
                    for unit in existing_units.values():
                        unit.delete()

            # Delete removed items (their accessory lines go with them)
            for item in existing_items.values():
                item.delete()

            sync_accessory_items(instance)

        # New dates change how many days (hours...) every line is hired for.
        reprice_booking(instance)
        # Recalculate on every edit so a discount-only change updates the total.
        recalculate_booking_total(instance)
        instance.save()
        return instance
