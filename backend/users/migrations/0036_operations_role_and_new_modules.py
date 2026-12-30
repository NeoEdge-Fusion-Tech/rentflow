"""New permission modules, and Support becomes Operations.

1. Every role gets the new modules (quotations, clients, vendors, expenses),
   allowed as the module that used to cover each was, so nobody gains or
   loses access. Admin roles ({"_all": ...}) are left alone.
2. The built-in "support" role saw projects, payments, reports and the
   Dashboard's money. It becomes "operations": daily work without money
   totals. Each organization's owner gets a notification saying so.
3. Every organization gets the built-in "operations" role.

Values are written out here, so later changes to users/roles.py don't
change what this migration did.
"""

from django.db import migrations

ALL = {"read": True, "write": True, "delete": False}
NONE = {"read": False, "write": False, "delete": False}
READ = {"read": True, "write": False, "delete": False}

MODULES = [
    "dashboard",
    "bookings",
    "invoices",
    "quotations",
    "inventory",
    "clients",
    "vendors",
    "projects",
    "expenses",
    "payments",
    "reports",
    "team",
    "settings",
    "validator_app",
]
NEW_MODULE_SOURCES = {
    "quotations": ("invoices",),
    "clients": ("bookings", "invoices"),
    "vendors": ("projects",),
    "expenses": ("projects", "payments"),
}
OPERATIONS_MODULES = (
    "bookings",
    "invoices",
    "quotations",
    "inventory",
    "clients",
    "validator_app",
)
OPERATIONS = {
    m: (ALL if m in OPERATIONS_MODULES else READ if m == "dashboard" else NONE)
    for m in MODULES
}
OPERATIONS_DESCRIPTION = (
    "Runs bookings, invoices, quotations, inventory and the Validator. "
    "Doesn't see revenue, profit, analytics, projects or expenses."
)
VALIDATOR = {m: (ALL if m == "validator_app" else NONE) for m in MODULES}


def merged(perms, sources):
    out = dict(NONE)
    for source in sources:
        value = perms.get(source)
        for action in out:
            if isinstance(value, dict):
                out[action] = out[action] or bool(value.get(action))
            else:
                out[action] = out[action] or action in (value or [])
    return out


def forwards(apps, schema_editor):
    Role = apps.get_model("users", "Role")
    Organization = apps.get_model("users", "Organization")
    Notification = apps.get_model("notification", "Notification")

    switched_orgs = set()
    for role in Role.objects.all():
        perms = dict(role.permissions or {})
        if "_all" in perms:
            continue
        if role.name.lower() == "support":
            taken = (
                Role.objects.filter(organization_id=role.organization_id)
                .exclude(pk=role.pk)
                .filter(name__iexact="operations")
                .exists()
            )
            if not taken:
                role.name = "operations"
            role.description = OPERATIONS_DESCRIPTION
            role.permissions = dict(OPERATIONS)
            role.save(update_fields=["name", "description", "permissions"])
            switched_orgs.add(role.organization_id)
            continue
        changed = False
        for module, sources in NEW_MODULE_SOURCES.items():
            if module not in perms:
                perms[module] = merged(perms, sources)
                changed = True
        if changed:
            role.permissions = perms
            role.save(update_fields=["permissions"])

    for org in Organization.objects.all():
        for name, description, permissions in (
            (
                "validator",
                "Checks equipment out and in. Sees only the Validator.",
                VALIDATOR,
            ),
            ("operations", OPERATIONS_DESCRIPTION, OPERATIONS),
        ):
            if not Role.objects.filter(organization=org, name__iexact=name).exists():
                Role.objects.create(
                    organization=org,
                    name=name,
                    description=description,
                    permissions=permissions,
                )
        if org.id in switched_orgs and org.created_by_id:
            Notification.objects.create(
                user_id=org.created_by_id,
                organization=org,
                title="Support is now Operations",
                message=(
                    "The Support role is now called Operations. Staff with it "
                    "still do bookings, invoices, quotations, inventory, "
                    "clients and the Validator, but no longer see revenue, "
                    "profit, analytics, projects, expenses, Payables or the "
                    "Payments page. You can change this in Settings > Team."
                ),
                link="/settings?tab=team",
            )


class Migration(migrations.Migration):
    dependencies = [
        ("users", "0035_globalconfig_annual_report_emails_enabled"),
        ("notification", "0005_notification_link"),
    ]

    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
