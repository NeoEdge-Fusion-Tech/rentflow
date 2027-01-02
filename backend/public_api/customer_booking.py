"""The customer's private booking page (no account, no password).

GET  /api/public/b/<token>/                 what the page shows
POST /api/public/b/<token>/<action>/        agree, no-thanks, cancel,
                                            no-longer-needed, pay
GET  /api/public/b/<token>/file/<kind>/     invoice or agreement PDF
POST /api/public/organizations/<store>/resend-link/   {email}

The token is long and random; the booking number is never in the link.
"""

from datetime import timedelta
from decimal import Decimal

from django.http import FileResponse, Http404
from django.utils import timezone
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from inventory import store_flow
from inventory.models import Booking
from payment import ledger

STATUS_FOR_CUSTOMER = {
    "request": "Requested",
    "accepted": "Accepted: please agree",
    "reserved": "Reserved",
    "confirmed": "Booked",
    "picked_up": "Collected",
    "returned": "Returned",
    "returned_incomplete": "Returned",
    "declined": "Declined",
    "expired": "Expired",
    "cancelled": "Cancelled",
}

CANCEL_REASONS = [
    "My plans changed",
    "I found another supplier",
    "The price is too high",
    store_flow.FAMILY_EMERGENCY,
    "Other",
]


class PageThrottle(AnonRateThrottle):
    rate = "60/min"


def _booking(token):
    if not token or len(token) < 20:
        raise Http404()
    booking = (
        Booking.objects.select_related(
            "organization", "organization__currency", "client"
        )
        .filter(public_token=token)
        .first()
    )
    if booking is None:
        raise Http404()
    return booking


def _iso(dt):
    return dt.isoformat() if dt else None


def page_data(booking):
    from public_api.serializers import store_name

    org = booking.organization
    store = getattr(org, "booking_settings", None)
    paid = ledger.booking_paid(booking)
    total = Decimal(booking.total_amount or 0)
    status = booking.status
    late_agree = status == "expired" and booking.expired_from == "accepted"
    late_owner = status == "expired" and booking.expired_from == "request"
    started = store_flow.hire_has_started(booking)
    show_money_details = status in (
        "reserved",
        "confirmed",
        "picked_up",
        "returned",
        "returned_incomplete",
    ) or (status == "cancelled" and paid > 0)
    bank = None
    if show_money_details:
        account = org.bank_accounts.order_by("bank_account_id").first()
        if account is not None:
            bank = {
                "bank_name": account.bank_name,
                "account_name": account.account_name,
                "account_number": account.account_number,
            }
    phone = org.phone_number or ""
    digits = "".join(c for c in phone if c.isdigit())
    if digits.startswith("0") and len(digits) == 11:
        digits = "234" + digits[1:]
    agreement = None
    if store_flow.agreement_enabled() and status in ("accepted", "expired"):
        agreement = store_flow.agreement_text(booking)

    waiting = booking.waiting_on
    if status == "reserved":
        waiting = "customer"
    next_step = {
        "request": f"{store_name(org)} will reply by "
        f"{store_flow.when(booking, booking.respond_by)}. You won't pay anything "
        "until they accept.",
        "accepted": "Please check the details and agree by "
        f"{store_flow.when(booking, booking.respond_by)} to keep the items.",
        "reserved": f"Your booking is reserved. It's confirmed once the deposit of "
        f"{store_flow.money(booking, booking.deposit_due)} is received, by "
        f"{store_flow.when(booking, booking.deposit_due_by)}.",
        "confirmed": "You're booked. See you at pick-up.",
        "declined": f"Sorry, this booking can't go ahead: {booking.decline_reason}.",
        "cancelled": store_flow._cancel_sentence(booking),
    }.get(status, "")
    if late_owner:
        next_step = (
            f"{store_name(org)} hasn't replied yet. You can call or WhatsApp them, "
            "pick another date, or tell them you no longer need this."
        )
    if late_agree:
        next_step = (
            "The time to agree ran out and the items were released. You can still "
            "agree at the same price if they're free."
        )

    return {
        "booking_number": booking.booking_id,
        "status": status,
        "status_label": STATUS_FOR_CUSTOMER.get(status, status.title()),
        "next_step": next_step,
        "waiting_on": waiting,
        "respond_by": _iso(booking.respond_by),
        "respond_by_text": store_flow.when(booking, booking.respond_by),
        "title": booking.booking_title,
        "pickup_date": _iso(booking.pickup_date),
        "return_date": _iso(booking.return_date),
        "pickup_text": store_flow.when(booking, booking.pickup_date),
        "return_text": store_flow.when(booking, booking.return_date),
        "address": booking.address or "",
        "items": [
            {
                "name": i.product.name,
                "quantity": i.quantity_booked,
                "unit_price": str(i.unit_price),
                "periods": i.periods or 1,
                "price_unit": i.price_unit or "",
                "total": str(i.total_price),
            }
            for i in booking.items.select_related("product").order_by("booking_item_id")
        ],
        "currency_symbol": org.currency.symbol if org.currency else "",
        "total": str(total),
        "deposit_due": str(booking.deposit_due) if booking.deposit_due else None,
        "deposit_due_by_text": store_flow.when(booking, booking.deposit_due_by),
        "paid": str(paid),
        "balance": str(max(total - paid, Decimal("0"))),
        "owner_note": booking.owner_note,
        "decline_reason": booking.decline_reason,
        "cancellation": (
            {
                "by": booking.cancelled_by,
                "reason": booking.cancel_reason,
                "at": store_flow.when(booking, booking.cancelled_at),
                "refund_state": booking.refund_state,
                "refund_due": (
                    str(booking.refund_due) if booking.refund_due is not None else None
                ),
                "costs": booking.cancellation_costs,
                "settle_by": store_flow.when(booking, booking.settle_by),
            }
            if status == "cancelled"
            else None
        ),
        "shop": {
            "name": store_name(org),
            "phone": phone,
            "whatsapp": f"https://wa.me/{digits}" if digits else "",
            "email": org.email or "",
            "store": getattr(store, "public_url_slug", None) or str(org.id),
            "logo": org.company_logo.url if org.company_logo else None,
        },
        "bank": bank,
        "has_invoice": booking.invoices.exclude(status="cancelled").exists()
        and show_money_details,
        "agreement_enabled": store_flow.agreement_enabled(),
        "agreement": agreement,
        "agreed": bool(booking.agreed_at),
        "can_agree": (status == "accepted" or late_agree) and not started,
        "can_say_no": status in ("accepted",) or late_agree,
        "can_no_longer_need": status == "request" or late_owner,
        "can_cancel": status in ("reserved", "confirmed") and not started,
        "can_pay_online": status == "reserved"
        and store_flow.online_payments_enabled(booking),
        "cancel_reasons": CANCEL_REASONS,
        "free_cancel_days": getattr(store, "free_cancel_days", 7),
        # Shown above "I agree" (fix list 9): what the deposit will be, how
        # long there is to pay it, and the cancellation terms.
        "terms": {
            "deposit_percent": (store.deposit_percent if store is not None else 100),
            "deposit": str(
                booking.deposit_due
                if booking.deposit_due is not None
                else store_flow.deposit_for(
                    total, store.deposit_percent if store is not None else 100
                )
            ),
            "deposit_hours": store_flow.conf("deposit_hours"),
            "free_cancel_days": getattr(store, "free_cancel_days", 7),
        },
    }


class CustomerBookingView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [PageThrottle]

    def get(self, request, token):
        booking = _booking(token)
        store_flow.sweep(booking.organization)
        booking.refresh_from_db()
        response = Response(page_data(booking))
        response["X-Robots-Tag"] = "noindex, nofollow"
        return response


class CustomerBookingActionView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [PageThrottle]

    def post(self, request, token, action):
        booking = _booking(token)
        store_flow.sweep(booking.organization)
        booking.refresh_from_db()
        data = request.data
        try:
            if action == "agree":
                store_flow.customer_agree(
                    booking,
                    data.get("name", ""),
                    {
                        "rules": bool(data.get("read_rules")),
                        "agree": bool(data.get("agree")),
                    },
                    meta={
                        "ip": request.META.get("REMOTE_ADDR", ""),
                        "device": request.META.get("HTTP_USER_AGENT", ""),
                    },
                )
            elif action == "no-thanks":
                store_flow.customer_says_no(booking, "Customer said no, thanks")
            elif action == "no-longer-needed":
                store_flow.customer_says_no(booking, "Customer no longer needs this")
            elif action == "cancel":
                last4 = "".join(
                    c for c in str(data.get("phone_last4", "")) if c.isdigit()
                )
                phone = "".join(c for c in (booking.contact_phone or "") if c.isdigit())
                if len(last4) != 4 or not phone.endswith(last4):
                    return Response(
                        {
                            "error": "That doesn't match the phone number on this "
                            "booking. Type its last 4 digits."
                        },
                        status=400,
                    )
                reason = (data.get("reason") or "").strip() or "Other"
                store_flow.cancel(booking, "customer", reason)
            elif action == "pay":
                return self._pay(request, booking)
            else:
                raise Http404()
        except store_flow.FlowError as e:
            return Response({"error": str(e)}, status=400)
        booking.refresh_from_db()
        return Response(page_data(booking))

    def _pay(self, request, booking):
        from .booking_payments import safe_return_url, start_payment

        if not page_data(booking)["can_pay_online"]:
            return Response({"error": "Online payment isn't available."}, status=400)
        email = booking.client.email if booking.client else ""
        if not email:
            return Response(
                {"error": "Add an email to pay online, or pay by bank transfer."},
                status=400,
            )
        amount = max(
            (booking.deposit_due or Decimal("0")) - ledger.booking_paid(booking),
            Decimal("0"),
        )
        if amount <= 0:
            return Response({"error": "Nothing to pay right now."}, status=400)
        url, reference = start_payment(
            booking, email, amount, safe_return_url(request.data.get("return_url"))
        )
        return Response({"authorization_url": url, "reference": reference})


class CustomerBookingFileView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [PageThrottle]

    def get(self, request, token, kind):
        from payment.utils import generate_invoice_pdf

        from inventory.agreement import agreement_pdf

        booking = _booking(token)
        if kind == "invoice":
            if not page_data(booking)["has_invoice"]:
                raise Http404()
            invoice = booking.invoices.exclude(status="cancelled").first()
            buf, name = (
                generate_invoice_pdf(invoice),
                f"invoice_{invoice.invoice_number}.pdf",
            )
        elif kind == "agreement":
            if not booking.agreed_at or not (booking.agreement or {}).get("wording"):
                raise Http404()
            buf, name = agreement_pdf(booking), f"agreement_{booking.booking_id}.pdf"
        else:
            raise Http404()
        return FileResponse(buf, filename=name, content_type="application/pdf")


class ResendLinkView(APIView):
    """A customer who lost their link types their email; any bookings with
    that email at this store are emailed again. The answer is the same
    either way, and the link is never shown on screen."""

    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [PageThrottle]

    def post(self, request, identifier):
        from .views import get_organization_by_identifier

        org = get_organization_by_identifier(identifier)
        email = (request.data.get("email") or "").strip()
        if email:
            since = timezone.now() - timedelta(days=120)
            for booking in Booking.objects.filter(
                organization=org,
                source="store",
                client__email__iexact=email,
                created_at__gte=since,
            ).select_related("organization", "client")[:5]:
                event = {
                    "request": "requested",
                    "accepted": "accepted",
                    "reserved": "reserved",
                    "confirmed": "booked",
                    "declined": "declined",
                    "expired": "expired_owner",
                    "cancelled": "cancelled",
                }.get(booking.status, "booked")
                store_flow.notify_customer(booking, event)
        return Response(
            {
                "message": "If we have a booking for that email, we've sent its "
                "link again. Check your inbox."
            }
        )
