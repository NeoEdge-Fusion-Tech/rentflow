"""Platform admins (super admins): who can run NeoOps itself.

Admins are invited by email: the link lets them choose a password (the
same set-password page team invites use). An admin can't remove or pause
themselves, and the last active admin can't be removed or paused."""

from django.conf import settings
from django.contrib.auth.tokens import default_token_generator
from django.db import transaction
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from .models import User


def invite_link(user):
    uid = urlsafe_base64_encode(force_bytes(user.pk))
    token = default_token_generator.make_token(user)
    return f"{settings.FRONTEND_URL}/set-password?uid={uid}&token={token}"


def send_admin_invite(user, invited_by):
    from .utils import dispatch_email

    link = invite_link(user)
    who = f"{invited_by.first_name} {invited_by.last_name}".strip() or invited_by.email
    body = (
        f"Hello {user.first_name or ''},\n\n"
        f"{who} has made you an admin of NeoOps.\n\n"
        f"Choose your password here: {link}\n\n"
        f"The link works for 3 days. Your sign-in email is {user.email}."
    )
    sent = dispatch_email(
        to_email=user.email,
        subject="You're now a NeoOps admin",
        body_text=body,
        body_html=None,
    )
    return link, bool(sent)


class AdminSerializer(serializers.ModelSerializer):
    name = serializers.SerializerMethodField()
    invite_pending = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "first_name",
            "last_name",
            "name",
            "is_active",
            "last_login",
            "date_joined",
            "invite_pending",
        ]

    def get_name(self, u):
        return f"{u.first_name} {u.last_name}".strip() or u.email

    def get_invite_pending(self, u):
        return not u.has_usable_password()


class AdminInviteSerializer(serializers.Serializer):
    email = serializers.EmailField()
    first_name = serializers.CharField(max_length=150)
    last_name = serializers.CharField(max_length=150, required=False, allow_blank=True)


def admins():
    return User.objects.filter(is_superuser=True, is_deleted=False)


class SuperAdminAdminViewSet(viewsets.ReadOnlyModelViewSet):
    """GET list; POST invite, {id}/resend, {id}/pause, {id}/remove."""

    permission_classes = [permissions.IsAdminUser]
    serializer_class = AdminSerializer

    def get_queryset(self):
        return admins().order_by("-date_joined")

    def _guard(self, request, admin, verb):
        if admin == request.user:
            return Response(
                {"error": f"You can't {verb} yourself."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        others = admins().filter(is_active=True).exclude(pk=admin.pk)
        if admin.is_active and not others.exists():
            return Response(
                {"error": f"You can't {verb} the last active admin."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return None

    @action(detail=False, methods=["post"])
    def invite(self, request):
        s = AdminInviteSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        email = s.validated_data["email"].strip().lower()
        existing = User.objects.filter(email__iexact=email).first()
        with transaction.atomic():
            if existing:
                if existing.is_superuser and not existing.is_deleted:
                    return Response(
                        {"error": "They're already an admin."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if existing.organization_id or existing.is_deleted:
                    return Response(
                        {
                            "error": "This email belongs to a business account. "
                            "Use a separate email for admin access."
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                user = existing
            else:
                user = User(username=email, email=email)
                user.set_unusable_password()
            user.first_name = s.validated_data["first_name"].strip()
            user.last_name = (s.validated_data.get("last_name") or "").strip()
            user.is_staff = user.is_superuser = user.is_active = True
            user.role = "admin"
            user.save()
        link, sent = send_admin_invite(user, request.user)
        return Response(
            {
                "admin": AdminSerializer(user).data,
                "invite_link": link,
                "invite_sent": sent,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"])
    def resend(self, request, pk=None):
        admin = self.get_object()
        if admin.has_usable_password():
            return Response(
                {"error": "They've already set a password."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        link, sent = send_admin_invite(admin, request.user)
        return Response({"invite_link": link, "invite_sent": sent})

    @action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        """Switch an admin's access off, or back on."""
        admin = self.get_object()
        if admin.is_active:
            problem = self._guard(request, admin, "pause")
            if problem:
                return problem
        admin.is_active = not admin.is_active
        admin.save(update_fields=["is_active"])
        return Response(AdminSerializer(admin).data)

    @action(detail=True, methods=["post"])
    def remove(self, request, pk=None):
        """Take admin rights away. The account is kept, signed out of the
        admin area, and can be invited back."""
        admin = self.get_object()
        problem = self._guard(request, admin, "remove")
        if problem:
            return problem
        admin.is_superuser = admin.is_staff = False
        admin.is_active = False
        admin.save(update_fields=["is_superuser", "is_staff", "is_active"])
        return Response(status=status.HTTP_204_NO_CONTENT)
