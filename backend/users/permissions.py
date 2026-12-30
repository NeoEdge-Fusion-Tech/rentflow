from rest_framework import permissions


def module_allows(module_perms, action):
    """Role permissions come as a list (["read", "write"]) or, from the
    role editor, a dict ({"read": True, "write": False})."""
    if isinstance(module_perms, dict):
        return bool(module_perms.get(action))
    return action in (module_perms or [])


class HasModulePermission(permissions.BasePermission):
    """
    Checks if the user has the required granular permission for a specific module.
    The module name must be provided in the view using the `required_module` attribute.

    Admins (creators) bypass this check.
    """

    def has_permission(self, request, view):
        # 1. Superusers bypass all checks
        if request.user.is_superuser:
            return True

        # 2. Check if the user is the owner (creator/admin) of the active organization
        # We assume if request.user.role == "admin" (legacy) or they are the creator, they bypass
        # For a truly robust system, we check if they are the creator of the org, or if they have an 'admin' legacy role
        org = getattr(request.user, "organization", None)
        if not org:
            return False

        if request.user.role == "admin":
            return True

        # 3. If they are not an admin, check their active OrganizationMembership
        required_module = getattr(view, "required_module", None)
        if not required_module:
            # If the view hasn't defined a required module, we allow access by default
            # (or we could deny, but allowing makes backward compatibility easier)
            return True

        # Determine the action type based on HTTP method
        if request.method in permissions.SAFE_METHODS:
            action = "read"
        elif request.method == "DELETE":
            action = "delete"
        else:
            action = "write"

        # Find the user's role in this organization
        try:
            from .models import OrganizationMembership

            membership = OrganizationMembership.objects.get(
                user=request.user, organization=org, is_active=True
            )
            if not membership.role:
                return False

            role_perms = membership.role.permissions or {}
            if action in (role_perms.get("_all") or []):
                return True
            return module_allows(role_perms.get(required_module), action)
        except OrganizationMembership.DoesNotExist:
            # Fallback to legacy behavior if they don't have a membership yet
            return False


def role_permissions(user):
    """The permissions of the user's role in their active organization
    (same rules as UserSerializer.active_role_permissions)."""
    if user.is_superuser:
        return {"_all": ["read", "write", "delete"]}
    org_id = getattr(user, "organization_id", None)
    if not org_id:
        return {}
    from .models import OrganizationMembership

    membership = (
        OrganizationMembership.objects.filter(
            user=user, organization_id=org_id, is_active=True
        )
        .select_related("role")
        .first()
    )
    if membership and membership.role:
        return membership.role.permissions or {}
    if user.role == "admin":
        return {"_all": ["read", "write", "delete"]}
    return {}


def can_use_validator(user, action="read"):
    """Validator users, admins, and any role granted the `validator_app`
    module (e.g. Support) may check bookings out and in."""
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser or user.role in ("admin", "validator"):
        return True
    perms = role_permissions(user)
    if action in (perms.get("_all") or []):
        return True
    return module_allows(perms.get("validator_app"), action)


class CanUseValidator(permissions.BasePermission):
    message = "You don't have access to the validator."

    def has_permission(self, request, view):
        action = "read" if request.method in permissions.SAFE_METHODS else "write"
        return can_use_validator(request.user, action)


def user_can(user, module, action="read"):
    """Same rule as HasModulePermission, for use inside a view (e.g. to leave
    money figures out of a reply)."""
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser or getattr(user, "role", None) == "admin":
        return True
    perms = role_permissions(user)
    if action in (perms.get("_all") or []):
        return True
    return module_allows(perms.get(module), action)


class ReadForMembersWritesNeedModule(HasModulePermission):
    """Any member may read (the app needs the organization's name, currency
    and bank accounts everywhere); changes need the view's module."""

    def has_permission(self, request, view):
        if request.method in permissions.SAFE_METHODS:
            return bool(
                request.user
                and request.user.is_authenticated
                and (
                    request.user.is_superuser
                    or getattr(request.user, "organization", None)
                )
            )
        return super().has_permission(request, view)


class SuperuserWritesOnly(permissions.BasePermission):
    """Members may read; only NeoOps superadmins change it (e.g. a
    subscription, which only changes through billing)."""

    def has_permission(self, request, view):
        if not (request.user and request.user.is_authenticated):
            return False
        return request.method in permissions.SAFE_METHODS or request.user.is_superuser
