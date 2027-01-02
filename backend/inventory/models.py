from django.db import models
from django.utils.text import slugify
from django.db.models import Sum, Q
from django.utils import timezone
from django.db.models.signals import post_save, post_delete
from django.dispatch import receiver
from django.conf import settings
from users.models import Organization, Client


# Bookings that hold their items for their dates. A store request holds
# nothing until the owner accepts it; declined, expired and cancelled ones
# release theirs.
HOLDING_STATUSES = ["accepted", "reserved", "confirmed", "picked_up"]


class MarketplaceTag(models.Model):
    """Platform-wide tag managed by super admins. Products carry these so the
    event marketplace can filter on one shared vocabulary instead of every
    organization's own inventory categories."""

    name = models.CharField(max_length=100, unique=True)
    slug = models.SlugField(max_length=100, unique=True)
    description = models.CharField(max_length=255, blank=True, default="")
    sort_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["sort_order", "name"]

    def save(self, *args, **kwargs):
        if not self.slug:
            base_slug = slugify(self.name) or "tag"
            slug = base_slug
            counter = 1
            while MarketplaceTag.objects.filter(slug=slug).exclude(pk=self.pk).exists():
                slug = f"{base_slug}-{counter}"
                counter += 1
            self.slug = slug
        super().save(*args, **kwargs)

    def __str__(self):
        return self.name


class ProductCategory(models.Model):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="categories"
    )
    category_id = models.AutoField(primary_key=True)
    name = models.CharField(max_length=100)
    slug = models.SlugField(max_length=100)
    description = models.TextField(blank=True, null=True)
    is_active = models.BooleanField(default=True)
    # Pre-filled onto new products created in this category.
    default_marketplace_tags = models.ManyToManyField(
        MarketplaceTag, blank=True, related_name="default_for_categories"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_categories",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_categories",
    )

    def save(self, *args, **kwargs):
        if not self.slug:
            base_slug = slugify(self.name)
            slug = base_slug
            counter = 1
            while ProductCategory.objects.filter(slug=slug).exists():
                slug = f"{base_slug}-{counter}"
                counter += 1
            self.slug = slug
        super().save(*args, **kwargs)


class Product(models.Model):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="products"
    )
    product_id = models.AutoField(primary_key=True)
    category = models.ForeignKey(
        ProductCategory, on_delete=models.PROTECT, related_name="products"
    )
    name = models.CharField(max_length=255)
    slug = models.SlugField(max_length=255)
    description = models.TextField(blank=True, null=True)
    # What a lost item costs the customer (shown in the booking agreement).
    replacement_price = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    image = models.ImageField(upload_to="product_images/", null=True, blank=True)
    total_quantity = models.PositiveIntegerField(default=0)
    total_quantity_good_condition = models.PositiveIntegerField(default=0)
    total_quantity_good_condition_available = models.PositiveIntegerField(default=0)
    total_quantity_damaged_condition = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    available_for_rental = models.BooleanField(default=False)
    marketplace_tags = models.ManyToManyField(
        MarketplaceTag, blank=True, related_name="products"
    )
    total_cost_price = models.DecimalField(
        max_digits=10, decimal_places=2, default=0.00
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_products",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_products",
    )

    def save(self, *args, **kwargs):
        if not self.slug:
            base_slug = slugify(self.name)
            slug = base_slug
            counter = 1
            while Product.objects.filter(slug=slug).exclude(pk=self.pk).exists():
                slug = f"{base_slug}-{counter}"
                counter += 1
            self.slug = slug

        if self.pk:
            # Sync counts from related units
            summary = self.units.aggregate(
                total=Sum("quantity"),
                good=Sum("quantity_good"),
                available=Sum("quantity_available"),
                damaged=Sum("quantity_damaged"),
                rented=Sum("quantity_rented"),
                cost=Sum("cost_price"),
            )
            self.total_quantity = summary["total"] or 0
            self.total_quantity_good_condition = summary["good"] or 0
            self.total_quantity_good_condition_available = summary["available"] or 0
            self.total_quantity_damaged_condition = summary["damaged"] or 0
            self.total_cost_price = summary["cost"] or 0.00

        super().save(*args, **kwargs)

    def get_availability(self, start_date, end_date, exclude_booking_id=None):
        """
        Returns the number of units available for the given date range.
        Availability = total_quantity_good_condition - (sum of quantity_booked in overlapping confirmed/picked_up bookings)
        """
        if not start_date or not end_date:
            return self.total_quantity_good_condition

        from .models import BookingItem

        q = Q(
            product=self,
            booking__status__in=HOLDING_STATUSES,
            booking__pickup_date__lte=end_date,
            booking__return_date__gte=start_date,
        )
        if exclude_booking_id:
            q &= ~Q(booking_id=exclude_booking_id)

        overlapping_items_sum = (
            BookingItem.objects.filter(q).aggregate(
                total_booked=Sum("quantity_booked")
            )["total_booked"]
            or 0
        )

        return max(0, self.total_quantity_good_condition - overlapping_items_sum)

    def get_available_units(self, start_date, end_date, exclude_booking_id=None):
        """
        Returns a list of specific ProductUnit instances that have availability for the given range.
        For single units, it's 1 or 0. For bulk units, it returns all bulk units with their available capacity.
        """
        available, _ = self.unit_availability(start_date, end_date, exclude_booking_id)
        return available

    def unit_availability(self, start_date, end_date, exclude_booking_id=None):
        """(available units, unavailable units with the reason) for a range.

        Available units carry temp_available_qty. Each unavailable entry is
        {product_unit_id, serial_number, name, reason}, the reason being
        damage, maintenance, or the bookings holding it for those dates, so
        the booking form and the save error can both say why.
        """
        from .models import BookingItemUnit

        q = Q(
            product_unit__product=self,
            booking_item__booking__status__in=HOLDING_STATUSES,
            booking_item__booking__pickup_date__lte=end_date,
            booking_item__booking__return_date__gte=start_date,
        )
        if exclude_booking_id:
            q &= ~Q(booking_item__booking_id=exclude_booking_id)

        reserved_dict, holders = {}, {}
        for unit_id, booking_id, qty in BookingItemUnit.objects.filter(q).values_list(
            "product_unit_id", "booking_item__booking_id", "quantity"
        ):
            reserved_dict[unit_id] = reserved_dict.get(unit_id, 0) + (qty or 0)
            holders.setdefault(unit_id, set()).add(booking_id)

        available_units, unavailable = [], []
        for unit in self.units.all():

            def refuse(reason, unit=unit):
                unavailable.append(
                    {
                        "product_unit_id": unit.product_unit_id,
                        "serial_number": unit.serial_number,
                        "name": unit.name,
                        "reason": reason,
                    }
                )

            if unit.status == "damaged" and unit.unit_type != "bulk":
                refuse("marked damaged")
                continue
            if unit.status == "maintenance":
                refuse("in maintenance")
                continue
            # Damaged pieces of bulk stock can't be hired out.
            usable = unit.quantity
            if unit.unit_type == "bulk":
                usable = max(0, unit.quantity - (unit.quantity_damaged or 0))
            reserved = reserved_dict.get(unit.product_unit_id, 0)
            if usable > reserved:
                unit.temp_available_qty = usable - reserved
                available_units.append(unit)
            elif reserved:
                refs = ", ".join(
                    f"#{b}" for b in sorted(holders.get(unit.product_unit_id, ()))
                )
                refuse(f"booked on {refs} for these dates")
            else:
                refuse("all damaged")

        return available_units, unavailable


class ProductUnit(models.Model):
    product_unit_id = models.AutoField(primary_key=True)
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="units")
    # Denormalized organization for fast tenant-scoped queries
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="product_units",
    )
    name = models.CharField(max_length=255, blank=True, null=True)
    unit_type = models.CharField(
        max_length=10,
        choices=[("single", "Single (SN)"), ("bulk", "Bulk")],
        default="single",
    )
    # Unique within an organization (see Meta), not across the platform.
    serial_number = models.CharField(max_length=100, null=True, blank=True)
    description = models.TextField(blank=True, null=True)
    # Where the unit is kept, e.g. "Warehouse A · Shelf 3".
    stock_location = models.CharField(max_length=255, blank=True, default="")
    status_choices = [
        ("available", "Available"),
        ("rented", "Rented"),
        ("damaged", "Damaged"),
        ("maintenance", "Maintenance"),
        # Marked lost at check-in: out of stock and out of the stock value.
        ("lost", "Lost"),
    ]
    status = models.CharField(
        max_length=20, choices=status_choices, default="available"
    )
    unit_cost_price = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    quantity = models.PositiveIntegerField(default=1)
    # The total cost price for this specific unit record (unit_cost_price * quantity)
    cost_price = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    rental_price = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    unit_choices = [
        ("pcs", "Pieces"),
        ("per_hour", "Per Hour"),
        ("per_day", "Per Day"),
        ("per_week", "Per Week"),
        ("per_year", "Per Year"),
    ]
    unit = models.CharField(
        max_length=20, blank=True, null=True, choices=unit_choices, default="per_day"
    )

    # --- Quantity breakdown tracking ---
    image = models.ImageField(upload_to="product_units/", null=True, blank=True)
    quantity_available = models.PositiveIntegerField(default=0)
    quantity_rented = models.PositiveIntegerField(default=0)
    quantity_good = models.PositiveIntegerField(default=0)
    quantity_damaged = models.PositiveIntegerField(default=0)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_product_units",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_product_units",
    )

    def sync_quantities(self):
        """
        Recompute derived quantity fields.

        quantity_damaged  — USER-SET (preserved for bulk units)
        quantity_good     = quantity - quantity_damaged
        quantity_rented   = derived from active BookingItemUnit records
        quantity_available = quantity_good - quantity_rented
        """
        from django.db.models import Sum
        from .models import BookingItemUnit

        if self.unit_type == "bulk":
            # quantity_damaged is user-set — clamp it to valid range
            qty_damaged = max(0, min(self.quantity_damaged, self.quantity))
            self.quantity_damaged = qty_damaged

            # good = total not damaged
            qty_good = max(0, self.quantity - qty_damaged)
            self.quantity_good = qty_good

            # rented = currently picked up but not returned
            if self.pk:
                agg = BookingItemUnit.objects.filter(product_unit=self).aggregate(
                    total_picked_up=Sum("quantity_picked_up"),
                    total_returned_good=Sum("quantity_returned_good"),
                    total_returned_damaged=Sum("quantity_returned_damaged"),
                )
            else:
                agg = {
                    "total_picked_up": 0,
                    "total_returned_good": 0,
                    "total_returned_damaged": 0,
                }
            picked_up = agg["total_picked_up"] or 0
            returned_good = agg["total_returned_good"] or 0
            returned_damaged = agg["total_returned_damaged"] or 0
            currently_rented = max(0, picked_up - returned_good - returned_damaged)
            self.quantity_rented = min(
                currently_rented, qty_good
            )  # can't exceed good qty

            # available = good units not currently out
            self.quantity_available = max(0, qty_good - self.quantity_rented)

        else:
            # Single unit — all four fields derived from status
            s = self.status
            self.quantity_available = 1 if s == "available" else 0
            self.quantity_rented = 1 if s == "rented" else 0
            # In maintenance it needs repair like a damaged one, and isn't
            # rented (issue 40). Lost is gone from stock (issue 83).
            self.quantity_damaged = 1 if s in ("damaged", "maintenance") else 0
            self.quantity_good = 1 if s in ("available", "rented") else 0

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "serial_number"],
                condition=Q(serial_number__isnull=False) & ~Q(serial_number=""),
                name="unique_serial_per_organization",
            )
        ]

    def save(self, *args, **kwargs):
        # Auto-populate organization from parent product
        if self.product_id and not self.organization_id:
            self.organization = self.product.organization
        # Auto-calculate cost_price for the unit record
        self.cost_price = self.unit_cost_price * self.quantity
        # Sync quantity breakdown before persisting
        self.sync_quantities()
        super().save(*args, **kwargs)
        # Explicitly update product counts
        if self.product:
            self.product.save()

    def delete(self, *args, **kwargs):
        product = self.product
        super().delete(*args, **kwargs)
        if product:
            try:
                product.save()
            except:
                pass


class Booking(models.Model):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="bookings"
    )
    booking_id = models.AutoField(primary_key=True)
    client = models.ForeignKey(
        Client, on_delete=models.CASCADE, related_name="bookings"
    )
    booking_date = models.DateTimeField(auto_now_add=True)
    pickup_date = models.DateTimeField(null=True, blank=True)
    return_date = models.DateTimeField(null=True, blank=True)
    delivery_mode = models.CharField(
        max_length=20,
        choices=[("pickup", "Pickup"), ("delivery", "Delivery")],
        default="pickup",
    )
    booking_title = models.CharField(max_length=255)
    event_location = models.TextField(blank=True, null=True)

    # Rental / Public Form fields
    setup_date = models.DateTimeField(null=True, blank=True)
    set_down_date = models.DateTimeField(null=True, blank=True)
    event_type = models.CharField(max_length=100, blank=True, null=True)
    COUNTRY_CHOICES = [
        ("Nigeria", "Nigeria"),
        ("Kenya", "Kenya"),
        ("Rwanda", "Rwanda"),
        ("USA", "USA"),
        ("UK", "UK"),
    ]
    country = models.CharField(
        max_length=100, choices=COUNTRY_CHOICES, default="Nigeria"
    )
    city = models.CharField(max_length=100, blank=True, null=True)
    address = models.TextField(blank=True, null=True)
    note_for_org = models.TextField(blank=True, null=True)

    contact_name = models.CharField(max_length=255, blank=True, null=True)
    contact_phone = models.CharField(max_length=50, blank=True, null=True)
    status_choices = [
        ("request", "Request"),
        # Store requests (inventory/store_flow.py): the owner said yes and
        # the items are held while the customer agrees.
        ("accepted", "Accepted"),
        # The customer agreed: invoice issued, waiting for the deposit.
        ("reserved", "Reserved"),
        # "Booked": deposit paid, or an owner's own booking.
        ("confirmed", "Confirmed"),
        ("picked_up", "Picked Up"),
        # Final state once everything that went out has come back.
        ("returned", "Returned"),
        # Everything came back, but a critical accessory was missing or
        # damaged at check-in. Moves to "returned" once every flag is resolved.
        ("returned_incomplete", "Return Incomplete"),
        ("cancelled", "Cancelled"),
        # Store requests that ended before they were booked.
        ("declined", "Declined"),
        ("expired", "Expired"),
    ]
    status = models.CharField(max_length=20, choices=status_choices, default="request")

    # ---- Store booking flow (inventory/store_flow.py) ----
    SOURCE_CHOICES = [("app", "Added in the app"), ("store", "Store request")]
    source = models.CharField(max_length=10, choices=SOURCE_CHOICES, default="app")
    # The customer's private page: long, random, never the booking number.
    public_token = models.CharField(
        max_length=64, unique=True, null=True, blank=True, editable=False
    )
    # Who has to act next, and by when ("owner" / "customer" / "").
    waiting_on = models.CharField(max_length=10, blank=True, default="")
    respond_by = models.DateTimeField(null=True, blank=True)
    # Status the request was in when it expired ("request" / "accepted"),
    # so a late reply picks up where it stopped.
    expired_from = models.CharField(max_length=20, blank=True, default="")
    accepted_at = models.DateTimeField(null=True, blank=True)
    # When the customer agreed: from here it is revenue and uses a free
    # booking (counted_at), and the invoice is made.
    agreed_at = models.DateTimeField(null=True, blank=True)
    counted_at = models.DateTimeField(null=True, blank=True)
    agreement = models.JSONField(default=dict, blank=True)
    owner_note = models.TextField(blank=True, default="")
    decline_reason = models.CharField(max_length=255, blank=True, default="")
    deposit_due = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    deposit_due_by = models.DateTimeField(null=True, blank=True)
    # Cancellation and refund (NeoOps shows the refund; it never moves money).
    cancelled_by = models.CharField(max_length=10, blank=True, default="")
    cancel_reason = models.CharField(max_length=255, blank=True, default="")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    # Why the items came back, asked at the first check in. "cancelled":
    # the hire was called off after pickup (the reason is in cancel_reason),
    # and the invoice can then be refunded.
    RETURN_AFTER_USE = "after_use"
    RETURN_CANCELLED = "cancelled"
    RETURN_REASONS = [
        ("", "Not returned yet"),
        (RETURN_AFTER_USE, "Returned after use"),
        (RETURN_CANCELLED, "Cancelled after pickup"),
    ]
    return_reason = models.CharField(
        max_length=10, choices=RETURN_REASONS, blank=True, default=""
    )
    REFUND_STATES = [
        ("", "None"),
        ("due", "Refund due"),
        ("settling", "Owner settling costs"),
        ("paid", "Refund paid"),
    ]
    refund_state = models.CharField(
        max_length=10, choices=REFUND_STATES, blank=True, default=""
    )
    refund_due = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    settle_by = models.DateTimeField(null=True, blank=True)
    cancellation_costs = models.JSONField(default=list, blank=True)
    reminders_sent = models.JSONField(default=list, blank=True)
    last_reminder_sent_at = models.DateTimeField(null=True, blank=True)
    amount_paid = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    comments = models.TextField(blank=True, null=True)
    payment_status = models.CharField(
        max_length=20,
        choices=[("pending", "Pending"), ("partial", "Partial"), ("paid", "Paid")],
        default="pending",
    )
    total_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    discount_percentage = models.DecimalField(
        max_digits=5, decimal_places=2, default=0.00
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_bookings",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_bookings",
    )

    def __str__(self):
        # Shown in delete messages and the deletion log (fix list 22).
        title = (self.booking_title or "").strip()
        return f"Booking #{self.booking_id}" + (f" {title}" if title else "")

    def save(self, *args, **kwargs):
        # Auto-update payment status based on amount_paid
        if self.total_amount <= 0:
            self.payment_status = "paid"
        else:
            if self.amount_paid >= self.total_amount:
                self.payment_status = "paid"
            elif self.amount_paid > 0:
                self.payment_status = "partial"
            else:
                self.payment_status = "pending"
        super().save(*args, **kwargs)


class BookingItem(models.Model):
    booking_item_id = models.AutoField(primary_key=True)
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, on_delete=models.CASCADE)
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="booking_items",
    )
    # Set when this line was added because another line's product needs it
    # (see ProductAccessory). Such lines are managed by the server: they
    # follow the parent's quantity and go when the parent goes.
    parent_item = models.ForeignKey(
        "self",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="accessory_items",
    )
    quantity_booked = models.PositiveIntegerField()
    # The rate per pricing period (see inventory/pricing.py).
    unit_price = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    # The pricing unit this line was booked with (per_day, per_hour...);
    # blank on lines saved before hires were priced by length: flat price.
    price_unit = models.CharField(max_length=20, blank=True, default="")
    # Whole pricing periods from pickup to return (at least 1).
    periods = models.PositiveIntegerField(default=1)
    # unit_price x quantity_booked x periods.
    total_price = models.DecimalField(max_digits=12, decimal_places=2, default=0.00)
    total_picked_up = models.PositiveIntegerField(default=0)
    total_returned = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_booking_items",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_booking_items",
    )


class BookingItemUnit(models.Model):
    booking_item_unit_id = models.AutoField(primary_key=True)
    booking_item = models.ForeignKey(
        BookingItem, on_delete=models.CASCADE, related_name="units"
    )
    product_unit = models.ForeignKey(ProductUnit, on_delete=models.CASCADE)
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="booking_item_units",
    )
    quantity = models.PositiveIntegerField(default=1)
    quantity_picked_up = models.PositiveIntegerField(default=0)
    quantity_returned_good = models.PositiveIntegerField(default=0)
    quantity_returned_damaged = models.PositiveIntegerField(default=0)
    # Pieces that never came back (issue 83). They close the line like a
    # return, so the booking can finish, but leave the owner's stock.
    quantity_lost = models.PositiveIntegerField(default=0)
    pickup_date = models.DateTimeField(null=True, blank=True)
    return_date = models.DateTimeField(null=True, blank=True)
    return_condition = models.CharField(
        max_length=20,
        choices=[("good", "Good"), ("damaged", "Damaged"), ("lost", "Lost")],
        blank=True,
        null=True,
    )
    status = models.CharField(
        max_length=20,
        choices=[
            ("pending", "Pending"),
            ("picked_up", "Picked Up"),
            ("returned", "Returned"),
            # Back in, but with an unresolved critical accessory shortfall.
            ("returned_incomplete", "Return Incomplete"),
        ],
        default="pending",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_booking_item_units",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_booking_item_units",
    )

    @property
    def total_returned(self):
        return self.quantity_returned_good + self.quantity_returned_damaged

    def has_open_critical_issues(self):
        return self.handover_checks.filter(
            stage=HandoverCheck.STAGE_CHECK_IN,
            is_incomplete=True,
            resolved_at__isnull=True,
        ).exists()


class UnitAccessory(models.Model):
    """
    A part that travels with a product unit (e.g. 4 bolts for "360 Booth #2",
    3 batteries for a camera). It is ticked off on a checklist at every check
    out and check in. Parts are not stock items: no counts, no serials.

    For bulk units, `quantity` is per piece and is multiplied by the number of
    pieces handed over.

    Removing an accessory deactivates it instead of deleting it, so a part
    that is out on a booking can still be checked back in.
    """

    KIND_ACCESSORY = "accessory"
    KIND_CONSUMABLE = "consumable"
    KIND_CHOICES = [
        (KIND_ACCESSORY, "Accessory"),
        # Expected to be used up (batteries, tape, cable ties). Must be
        # ticked at check out; optional at check in (with a reason) and never
        # a loss.
        (KIND_CONSUMABLE, "Consumable"),
    ]

    accessory_id = models.AutoField(primary_key=True)
    product_unit = models.ForeignKey(
        ProductUnit, on_delete=models.CASCADE, related_name="accessories"
    )
    kind = models.CharField(max_length=20, choices=KIND_CHOICES, default=KIND_ACCESSORY)
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="unit_accessories",
    )
    name = models.CharField(max_length=255)
    quantity = models.PositiveIntegerField(default=1)
    description = models.TextField(blank=True, null=True)
    # Critical = the unit cannot work without it. Missing or damaged at
    # check-in marks the return incomplete.
    is_critical = models.BooleanField(default=False)
    sort_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["sort_order", "accessory_id"]

    def save(self, *args, **kwargs):
        if not self.organization_id and self.product_unit_id:
            self.organization_id = self.product_unit.organization_id
        # Used-up items can't make a return incomplete.
        if self.kind == self.KIND_CONSUMABLE:
            self.is_critical = False
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.quantity} × {self.name}"


class ProductAccessory(models.Model):
    """
    A product that goes out with another product (a tripod with a camera).

    Unlike UnitAccessory (a part with no stock of its own), the accessory is a
    stock product: booking the parent adds a booking line for it, so it is
    held for the dates, assigned a unit and scanned out and back in like any
    other item. It is free unless `is_charged` is set, in which case its own
    rental price is added.
    """

    accessory_link_id = models.AutoField(primary_key=True)
    product = models.ForeignKey(
        Product, on_delete=models.CASCADE, related_name="linked_accessories"
    )
    accessory = models.ForeignKey(
        Product, on_delete=models.CASCADE, related_name="accessory_for"
    )
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="product_accessories",
    )
    # Per piece of the parent: 2 per camera, 3 cameras booked -> 6.
    quantity = models.PositiveIntegerField(default=1)
    is_charged = models.BooleanField(default=False)
    sort_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["sort_order", "accessory_link_id"]
        constraints = [
            models.UniqueConstraint(
                fields=["product", "accessory"], name="unique_product_accessory"
            ),
            models.CheckConstraint(
                condition=~models.Q(product=models.F("accessory")),
                name="product_accessory_not_self",
            ),
        ]

    def save(self, *args, **kwargs):
        if not self.organization_id and self.product_id:
            self.organization_id = self.product.organization_id
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.quantity} × {self.accessory} with {self.product}"


class HandoverCheck(models.Model):
    """One accessory checklist, completed when a unit is checked out (picked
    up) or checked in (returned)."""

    STAGE_CHECK_OUT = "check_out"
    STAGE_CHECK_IN = "check_in"
    STAGE_CHOICES = [
        (STAGE_CHECK_OUT, "Check out"),
        (STAGE_CHECK_IN, "Check in"),
    ]

    check_id = models.AutoField(primary_key=True)
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="handover_checks",
    )
    booking_item_unit = models.ForeignKey(
        BookingItemUnit, on_delete=models.CASCADE, related_name="handover_checks"
    )
    stage = models.CharField(max_length=20, choices=STAGE_CHOICES)
    # Pieces handed over in this scan (always 1 for single units).
    quantity = models.PositiveIntegerField(default=1)
    # Of `quantity`, how many came back damaged (check in only).
    quantity_damaged = models.PositiveIntegerField(default=0)
    # Of the check in, how many never came back (so it can be undone).
    quantity_lost = models.PositiveIntegerField(default=0)
    note = models.TextField(blank=True, null=True)
    # Any part missing or damaged.
    has_issues = models.BooleanField(default=False)
    # A critical part missing or damaged at check-in.
    is_incomplete = models.BooleanField(default=False)
    # Generated summary, e.g. "Missing: 1 × Bolt (critical)".
    flag_reason = models.TextField(blank=True, null=True)
    performed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="handover_checks",
    )
    performed_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="resolved_handover_checks",
    )
    resolution_note = models.TextField(blank=True, null=True)

    class Meta:
        ordering = ["-performed_at"]


class HandoverCheckLine(models.Model):
    ISSUE_MISSING = "missing"
    ISSUE_DAMAGED = "damaged"
    ISSUE_CONSUMED = "consumed"
    ISSUE_NOT_SENT = "not_sent"
    ISSUE_CHOICES = [
        (ISSUE_MISSING, "Missing"),
        (ISSUE_DAMAGED, "Damaged"),
        (ISSUE_CONSUMED, "Used up"),
        (ISSUE_NOT_SENT, "Not sent"),
    ]
    # Shortfalls that count as a loss (consumed / not sent are expected).
    LOSS_ISSUES = (ISSUE_MISSING, ISSUE_DAMAGED)

    line_id = models.AutoField(primary_key=True)
    handover_check = models.ForeignKey(
        HandoverCheck, on_delete=models.CASCADE, related_name="lines"
    )
    accessory = models.ForeignKey(
        UnitAccessory,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="check_lines",
    )
    # Snapshots, so later edits to the accessory don't rewrite history.
    name = models.CharField(max_length=255)
    kind = models.CharField(max_length=20, default="accessory")
    is_critical = models.BooleanField(default=False)
    expected_quantity = models.PositiveIntegerField(default=0)
    confirmed_quantity = models.PositiveIntegerField(default=0)
    # Why confirmed < expected. Blank when everything was there.
    issue = models.CharField(
        max_length=20, choices=ISSUE_CHOICES, blank=True, default=""
    )
    note = models.TextField(blank=True, null=True)

    class Meta:
        ordering = ["line_id"]

    @property
    def shortfall(self):
        return max(0, self.expected_quantity - self.confirmed_quantity)


@receiver([post_save, post_delete], sender=BookingItemUnit)
def update_booking_and_item_status(sender, instance, **kwargs):
    """
    Sync total_picked_up/total_returned on BookingItem + Check for Booking completion.
    """
    if instance.booking_item:
        item = instance.booking_item
        agg = item.units.aggregate(
            total_picked_up=Sum("quantity_picked_up"),
            total_returned_good=Sum("quantity_returned_good"),
            total_returned_damaged=Sum("quantity_returned_damaged"),
        )
        item.total_picked_up = agg["total_picked_up"] or 0
        item.total_returned = (agg["total_returned_good"] or 0) + (
            agg["total_returned_damaged"] or 0
        )
        item.save(update_fields=["total_picked_up", "total_returned"])

        sync_booking_status(item.booking)


# Statuses the handover may move a booking between.
HANDOVER_STATUSES = (
    "reserved",
    "confirmed",
    "picked_up",
    "returned",
    "returned_incomplete",
)


def handover_status(booking):
    """The status a booking's handover says it should have, or None to leave it."""
    if booking.status not in HANDOVER_STATUSES:
        return None
    items = list(booking.items.all())
    total_picked_up = sum(i.total_picked_up or 0 for i in items)
    total_returned = sum(i.total_returned or 0 for i in items)
    if total_picked_up == 0:
        return None
    # Everything that went out has come back: the booking is done, unless a
    # critical accessory came back missing or damaged.
    if total_picked_up == total_returned:
        incomplete = BookingItemUnit.objects.filter(
            Q(status="returned_incomplete") | Q(quantity_lost__gt=0),
            booking_item__booking=booking,
        ).exists()
        # A hire called off after pickup ends as cancelled once it's all back.
        if booking.return_reason == "cancelled":
            return "cancelled"
        return "returned_incomplete" if incomplete else "returned"
    # Something is still with the client: "return incomplete" once part of
    # it is back (188 of 200), "picked up" until then.
    if total_returned > 0:
        return "returned_incomplete"
    return "picked_up"


def sync_booking_status(booking):
    """Move the booking to the status its handover calls for. Returns it if changed."""
    new_status = handover_status(booking)
    if new_status and new_status != booking.status:
        booking.status = new_status
        booking.save(update_fields=["status"])
        if new_status == "cancelled":
            from .store_flow import close_unpaid_invoice

            close_unpaid_invoice(booking)
        return new_status
    return None


class OrganizationBookingSettings(models.Model):
    organization = models.OneToOneField(
        Organization, on_delete=models.CASCADE, related_name="booking_settings"
    )
    available_days = models.JSONField(
        default=list, help_text='List of available days, e.g., ["Monday", "Tuesday"]'
    )
    open_time = models.TimeField(null=True, blank=True)
    close_time = models.TimeField(null=True, blank=True)
    is_accepting_requests = models.BooleanField(default=True)
    # Guests can pay online when requesting (or just send a request).
    online_payments_enabled = models.BooleanField(default=True)
    # Deposit to secure a store booking, as a share of the total (0–100).
    # If the customer cancels late, this is the most the owner can keep.
    deposit_percent = models.PositiveSmallIntegerField(default=100)
    # Customers who cancel at least this many days before the hire get
    # everything back.
    free_cancel_days = models.PositiveSmallIntegerField(default=7)
    # For the booking agreement (switched off until the wording is final).
    late_fee_per_day = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    storefront_name = models.CharField(
        max_length=255,
        null=True,
        blank=True,
        help_text="Custom name for the storefront",
    )
    public_url_slug = models.SlugField(
        max_length=255,
        unique=True,
        null=True,
        blank=True,
        help_text="Custom slug for public marketplace URL",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Booking Settings for {self.organization.name}"
