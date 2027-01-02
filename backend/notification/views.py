from rest_framework import viewsets, permissions
from rest_framework.decorators import action
from rest_framework.response import Response
from .models import Notification
from .serializers import NotificationSerializer


class NotificationViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = NotificationSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        qs = Notification.objects.filter(user=self.request.user)
        # A platform admin's bell is for the platform, not a business's
        # invoices or bookings (older alerts may have reached them).
        if self.request.user.is_superuser:
            qs = qs.filter(organization__isnull=True)
        return qs

    def list(self, request, *args, **kwargs):
        # Late items and overdue invoices land in the bell (issue 78).
        from .alerts import maybe_send_due_alerts

        try:
            if not request.user.is_superuser:
                maybe_send_due_alerts(getattr(request.user, "organization", None))
        except Exception:
            pass
        return super().list(request, *args, **kwargs)

    @action(detail=True, methods=["post", "patch"])
    def mark_read(self, request, pk=None):
        notification = self.get_object()
        notification.is_read = True
        notification.save()
        return Response({"status": "notification marked as read"})

    @action(detail=False, methods=["post"])
    def mark_all_read(self, request):
        self.get_queryset().update(is_read=True)
        return Response({"status": "all notifications marked as read"})
