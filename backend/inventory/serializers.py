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
    HandoverCheck,
    HandoverCheckLine,
)

from users.mixins import TenantSerializerMixin
from .booking_rules import normalize_days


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
            "public_url_slug",
            "storefront_name",
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Older rows may hold a comma-separated string; always return a list.
        try:
            data["available_days"] = normalize_days(data.get("available_days"))
        except ValueError:
            data["available_days"] = []
        return data

    def validate_available_days(self, value):
        try:
            return normalize_days(value)
        except ValueError as e:
            raise serializers.ValidationError(str(e))

    def validate_deposit_percent(self, value):
        if not 1 <= value <= 100:
            raise serializers.ValidationError("Deposit must be between 1% and 100%.")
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
        return data


class ProductSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)
    units = ProductUnitSerializer(many=True, required=False)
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
            "created_by_name",
            "updated_by_name",
            "created_at",
            "updated_at",
        ]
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
        return data

    def create(self, validated_data):
        units_data = validated_data.pop("units", [])
        tags = validated_data.pop("marketplace_tags", None)
        product = Product.objects.create(**validated_data)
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
            "quantity_returned",
            "pickup_date",
            "return_date",
            "status",
            "handover_checks",
        ]


class BookingItemSerializer(TenantSerializerMixin, serializers.ModelSerializer):
    units = BookingItemUnitSerializer(many=True, required=False)

    product_name = serializers.ReadOnlyField(source="product.name")

    class Meta:
        model = BookingItem
        fields = [
            "booking_item_id",
            "product",
            "product_name",
            "quantity_booked",
            "unit_price",
            "total_price",
            "units",
            "total_picked_up",
            "total_returned",
        ]
        read_only_fields = ["total_price"]

    def validate(self, data):
        # Default unit_price from product if not provided
        if not data.get("unit_price") and data.get("product"):
            first_unit = data["product"].units.first()
            data["unit_price"] = first_unit.rental_price if first_unit else 0

        # Calculate total_price
        if data.get("unit_price") and data.get("quantity_booked"):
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
    items = BookingItemSerializer(many=True, required=False)
    client_name = serializers.SerializerMethodField()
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
        from payment.models import Invoice

        invoices = Invoice.objects.filter(booking=obj)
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
        from payment.models import Receipt

        receipts = Receipt.objects.filter(payment__booking=obj)
        return [
            {
                "receipt_id": r.receipt_id,
                "receipt_number": r.receipt_number,
                "amount": r.amount,
                "date": r.issue_date,
            }
            for r in receipts
        ]

    def get_has_invoice(self, obj):
        from payment.models import Invoice

        return Invoice.objects.filter(booking=obj).exists()

    def get_client_name(self, obj):
        if obj.client:
            return f"{obj.client.business_name}"
        return "Unknown Client"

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
            "discount_amount",
            "discount_percentage",
            "items",
            "organization_name",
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
        ]
        read_only_fields = [
            "total_amount",
            "payment_status",
            "note_for_org",
            "setup_date",
            "set_down_date",
            "event_type",
            "address",
            "city",
            "country",
            "created_at",
            "updated_at",
        ]

    def validate(self, data):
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

        # Aggregate requested quantities by product from the payload
        product_quantities = {}
        items_payload = data.get("items", [])
        for item in items_payload:
            product = item.get("product")
            qty = item.get("quantity_booked", 0)
            if product:
                p_id = product.product_id
                product_quantities[p_id] = product_quantities.get(p_id, 0) + qty

        # Check availability for each unique product in the request
        for product_id, total_requested_qty in product_quantities.items():
            from .models import Product

            product = Product.objects.get(pk=product_id)

            exclude_id = self.instance.booking_id if self.instance else None

            # Use specific availability if dates are provided, otherwise fallback to total good condition
            if pickup and return_date:
                avail = product.get_availability(
                    pickup, return_date, exclude_booking_id=exclude_id
                )
                available_units_qs = product.get_available_units(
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

            if total_requested_qty > avail:
                raise serializers.ValidationError(
                    f"Overbooked: Only {avail} units of '{product.name}' are available for the selected configuration."
                )

            # Check if specific units requested are available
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
                                raise serializers.ValidationError(
                                    f"Overbooked: The specific unit '{unit_obj.serial_number or unit_obj.product_unit_id}' of '{product.name}' is not available for these dates."
                                )

        return data

    def create(self, validated_data):
        items_data = validated_data.pop("items", [])

        # Calculate total_amount from items
        total = 0
        for item in items_data:
            product = item.get("product")
            qty = item.get("quantity_booked", 0)
            first_unit = product.units.first() if product else None
            price = item.get("unit_price")
            if price is None:
                price = first_unit.rental_price if first_unit else 0
            total += price * qty

        # Apply discount logic
        discount_amt = validated_data.get("discount_amount", 0)
        discount_pct = validated_data.get("discount_percentage", 0)

        if discount_pct > 0:
            total = total * (1 - (discount_pct / 100))
        total -= discount_amt

        validated_data["total_amount"] = max(0, total)

        booking = Booking.objects.create(**validated_data)
        for item_data in items_data:
            units_data = item_data.pop("units", [])
            # Ensure price is set
            if item_data.get("unit_price") is None:
                first_unit = item_data["product"].units.first()
                item_data["unit_price"] = first_unit.rental_price if first_unit else 0
            item_data["total_price"] = (
                item_data["unit_price"] * item_data["quantity_booked"]
            )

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
        return booking

    def update(self, instance, validated_data):
        items_data = validated_data.pop("items", None)

        # Update basic fields
        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if items_data is not None:
            # For simplicity in this demo/MVP, we'll sync items
            # In a real app, you might want more granular updates
            existing_items = {
                item.booking_item_id: item for item in instance.items.all()
            }

            new_total = 0
            for item_data in items_data:
                item_id = item_data.get("booking_item_id")
                units_data = item_data.pop("units", [])

                # Default price
                if item_data.get("unit_price") is None:
                    first_unit = item_data["product"].units.first()
                    item_data["unit_price"] = (
                        first_unit.rental_price if first_unit else 0
                    )
                item_data["total_price"] = (
                    item_data["unit_price"] * item_data["quantity_booked"]
                )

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

                new_total += booking_item.total_price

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

            # Delete removed items
            for item in existing_items.values():
                item.delete()

            # Recalculate total_amount with discounts
            discount_amt = instance.discount_amount
            discount_pct = instance.discount_percentage

            if discount_pct > 0:
                new_total = new_total * (1 - (discount_pct / 100))
            new_total -= discount_amt
            instance.total_amount = max(0, new_total)

        instance.save()
        return instance
