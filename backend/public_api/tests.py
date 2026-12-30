from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase
from users.models import User
from inventory.models import (
    ProductCategory,
    Organization,
    Product,
    ProductUnit,
    OrganizationBookingSettings,
    Booking,
    Client,
)


class PublicAPITests(APITestCase):
    def setUp(self):
        # Create an organization
        from users.models import Currency

        currency, _ = Currency.objects.get_or_create(
            code="NGN", defaults={"name": "Naira", "symbol": "₦"}
        )
        # A complete profile, so the store is listed on the marketplace.
        self.org = Organization.objects.create(
            name="Test Org",
            is_active=True,
            currency=currency,
            country="Nigeria",
            city="Lagos",
            address="1 Test Street",
        )

        # Create an owner
        self.owner = User.objects.create_user(
            username="owner@test.com",
            email="owner@test.com",
            password="testpassword",
            role="admin",
            organization=self.org,
        )
        self.category = ProductCategory.objects.create(
            organization=self.org, name="Kit"
        )

        # Create booking settings
        self.settings = OrganizationBookingSettings.objects.create(
            organization=self.org,
            is_accepting_requests=True,
            available_days=[
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday",
            ],
        )

        # Create a product available for rental
        self.product1 = Product.objects.create(
            name="Available Product",
            organization=self.org,
            category=self.category,
            available_for_rental=True,
            is_active=True,
            slug="available-product",
        )
        # Add a unit
        self.unit1 = ProductUnit.objects.create(
            product=self.product1,
            organization=self.org,
            status="available",
            rental_price=50.00,
        )
        self.product1.save()  # refresh its stock counts

        # Create a product NOT available for rental
        self.product2 = Product.objects.create(
            name="Not Available Product",
            organization=self.org,
            category=self.category,
            available_for_rental=False,
            is_active=True,
            slug="not-available",
        )

    def test_global_marketplace_list(self):
        url = reverse("global-marketplace-products")
        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        # Should only return product1
        data = response.data["results"] if "results" in response.data else response.data
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0]["name"], "Available Product")
        self.assertIn("organization_name", data[0])
        self.assertEqual(data[0]["organization_name"], "Test Org")

    def test_public_product_list(self):
        url = reverse("public-product-list", kwargs={"identifier": self.org.id})
        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        data = response.data["results"] if "results" in response.data else response.data
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0]["name"], "Available Product")

    def test_public_booking_settings(self):
        url = reverse("public-booking-settings", kwargs={"identifier": self.org.id})
        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["is_accepting_requests"], True)

    def test_public_booking_request(self):
        url = reverse("public-booking-request", kwargs={"identifier": self.org.id})
        payload = {
            "contact_name": "John Doe",
            "contact_phone": "1234567890",
            "email": "johndoe@example.com",
            "event_type": "wedding",
            "setup_date": "2026-10-01T10:00:00Z",
            "set_down_date": "2026-10-02T10:00:00Z",
            "event_date": "2026-10-01T14:00:00Z",
            "country": "Nigeria",
            "city": "Lagos",
            "address": "123 Event Hall",
            "note_for_org": "Please be on time",
            "items": [{"product_unit_id": self.unit1.pk, "quantity_booked": 1}],
        }
        response = self.client.post(url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

        # Verify Booking was created
        booking = Booking.objects.first()
        self.assertIsNotNone(booking)
        self.assertEqual(booking.status, "request")
        self.assertEqual(booking.client.email, "johndoe@example.com")
        self.assertEqual(booking.items.count(), 1)
        self.assertEqual(booking.items.first().product, self.product1)
