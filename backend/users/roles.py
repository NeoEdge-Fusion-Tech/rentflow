"""Built-in team roles every organization starts with. They are ordinary,
editable Role rows; seeding never overwrites an existing role.

Each module is checked on the server (HasModulePermission, required_module
on each view), not only hidden in the menu:

    dashboard     the Dashboard page (operational counts)
    bookings      bookings, Validator scans of bookings
    invoices      invoices, their receipts, recording a payment on one
    quotations    quotations
    inventory     products and units
    clients       the client list (choosing a client on a booking)
    vendors       vendors
    projects      projects, their expenses, checklists and reviews
    expenses      logging general expenses (a claim for money you paid)
    payments      the Payments page (every payment, Cash collected) and
                  Payables (who is owed what)
    reports       money totals: revenue and profit on the Dashboard,
                  Analytics and the yearly reports
    team          team members and roles
    settings      company settings, bank accounts, store settings
    validator_app the Validator
"""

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

# Modules added on 30 Dec 2026. An existing role gets each one as it had the
# module that used to cover it, so no one gains or loses access by surprise.
NEW_MODULE_SOURCES = {
    "quotations": ("invoices",),
    "clients": ("bookings", "invoices"),
    "vendors": ("projects",),
    "expenses": ("projects", "payments"),
}

# Runs the daily work (bookings, invoices, quotations, stock, clients, the
# Validator) and never sees money totals: no revenue, profit, analytics,
# projects, expenses, Payables or the Payments page.
OPERATIONS_MODULES = (
    "bookings",
    "invoices",
    "quotations",
    "inventory",
    "clients",
    "validator_app",
)
OPERATIONS_PERMISSIONS = {
    m: (ALL if m in OPERATIONS_MODULES else READ if m == "dashboard" else NONE)
    for m in MODULES
}

DEFAULT_ROLES = {
    # Checks bookings out and in. Sees only the validator.
    "validator": {
        "description": "Checks equipment out and in. Sees only the Validator.",
        "permissions": {m: (ALL if m == "validator_app" else NONE) for m in MODULES},
    },
    "operations": {
        "description": (
            "Runs bookings, invoices, quotations, inventory and the Validator. "
            "Doesn't see revenue, profit, analytics, projects or expenses."
        ),
        "permissions": OPERATIONS_PERMISSIONS,
    },
}


def merged_module(perms, sources):
    """One module's flags: allowed if any of the source modules allowed it."""
    out = dict(NONE)
    for source in sources:
        value = perms.get(source)
        for action in out:
            if isinstance(value, dict):
                out[action] = out[action] or bool(value.get(action))
            else:
                out[action] = out[action] or action in (value or [])
    return out


def ensure_default_roles(organization, role_model=None):
    if role_model is None:
        from .models import Role as role_model
    for name, spec in DEFAULT_ROLES.items():
        role_model.objects.get_or_create(
            organization=organization,
            name=name,
            defaults={
                "description": spec["description"],
                "permissions": spec["permissions"],
            },
        )
