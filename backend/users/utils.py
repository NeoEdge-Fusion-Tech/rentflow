import random
import string
from django.utils import timezone
from datetime import timedelta
from .models import OTP
from notification.services import dispatch_email

from django.template.loader import render_to_string


def generate_otp(user, purpose):
    # Invalidate previous un-used OTPs for this purpose
    OTP.objects.filter(user=user, purpose=purpose, is_used=False).update(is_used=True)

    code = "".join(random.choices(string.digits, k=6))
    expires_at = timezone.now() + timedelta(minutes=15)

    otp = OTP.objects.create(
        user=user, code=code, purpose=purpose, expires_at=expires_at
    )
    return otp


def send_verification_email(user):
    """Send a new sign-in code. Returns True if the email went out, so the
    page never says "We sent a code" when it didn't."""
    otp = generate_otp(user, "email_verification")
    subject = "Verify your NeoOps Account"
    body_text = f"Hello {user.first_name},\n\nYour verification code is: {otp.code}\n\nThis code will expire in 15 minutes."
    body_html = render_to_string("emails/verification.html", {"user": user, "otp": otp})
    return bool(
        dispatch_email(
            to_email=user.email,
            subject=subject,
            body_text=body_text,
            body_html=body_html,
        )
    )


def send_verification_email_if_due(user, every_seconds=60):
    """Send a fresh code unless one went out in the last minute (signing in
    twice shouldn't send two). Returns True if a code is waiting."""
    from .models import OTP

    recent = OTP.objects.filter(
        user=user,
        purpose="email_verification",
        is_used=False,
        expires_at__gt=timezone.now(),
        created_at__gte=timezone.now() - timedelta(seconds=every_seconds),
    ).exists()
    if recent:
        return True
    return send_verification_email(user)


def reset_link(user, code):
    from urllib.parse import urlencode

    from django.conf import settings

    query = urlencode({"email": user.email, "code": code})
    return f"{settings.FRONTEND_URL}/reset-password?{query}"


def send_password_reset_email(user):
    """Reset code plus a button that opens the reset page with it filled in
    (issue 89)."""
    otp = generate_otp(user, "password_reset")
    link = reset_link(user, otp.code)
    subject = "Reset your NeoOps password"
    body_text = (
        f"Hello {user.first_name},\n\n"
        "We got a request to reset your NeoOps password.\n\n"
        f"Open this link to choose a new one: {link}\n"
        f"Or enter this code on the reset page: {otp.code}\n\n"
        "The code works for 15 minutes. If you didn't ask for this, you can "
        "ignore this email: your password stays the same."
    )
    body_html = render_to_string(
        "emails/password_reset.html", {"user": user, "otp": otp, "link": link}
    )
    return dispatch_email(
        to_email=user.email, subject=subject, body_text=body_text, body_html=body_html
    )


def send_invite_email(user, organization, invited_by=None):
    """Invite a new team member to set their own password (issue 87).

    The link carries Django's password-reset token: it lasts
    PASSWORD_RESET_TIMEOUT (3 days) and stops working once a password is
    set, because the token is tied to the current password."""
    from django.conf import settings
    from django.contrib.auth.tokens import default_token_generator
    from django.utils.encoding import force_bytes
    from django.utils.http import urlsafe_base64_encode

    uid = urlsafe_base64_encode(force_bytes(user.pk))
    token = default_token_generator.make_token(user)
    link = f"{settings.FRONTEND_URL}/set-password?uid={uid}&token={token}"
    who = ""
    if invited_by:
        who = (
            f"{invited_by.first_name} {invited_by.last_name}".strip()
            or invited_by.email
        )
    org_name = getattr(organization, "name", "your team")
    subject = f"You've been added to {org_name} on NeoOps"
    body_text = (
        f"Hello {user.first_name or ''},\n\n"
        f"{who + ' has' if who else 'You have been'} added you to {org_name} on NeoOps.\n\n"
        f"Choose your password here: {link}\n\n"
        "The link works for 3 days. Your sign-in email is "
        f"{user.email}."
    )
    body_html = render_to_string(
        "emails/invite.html",
        {
            "user": user,
            "org_name": org_name,
            "who": who,
            "link": link,
        },
    )
    return dispatch_email(
        to_email=user.email, subject=subject, body_text=body_text, body_html=body_html
    )
