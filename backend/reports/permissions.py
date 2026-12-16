from rest_framework import permissions

from .services import can_view_reports


class CanViewReports(permissions.BasePermission):
    """Read access to the `reports` module in the active organization.
    Opening and dismissing reports is a read, so every method counts as one."""

    message = "You don't have access to reports."

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if user.is_superuser:
            return True
        org = getattr(user, "organization", None)
        return org is not None and can_view_reports(user, org)
