"""Records that can carry attachments, keyed by the name the API uses."""

from django.apps import apps

# api name -> (app_label.Model, kinds allowed on it)
TARGETS = {
    "product_unit": ("inventory.ProductUnit", ["purchase_receipt", "other"]),
    "expense": (
        "events.ExpenseLineItem",
        ["payment_receipt", "client_invoice", "other"],
    ),
    "general_expense": (
        "payment.GeneralExpense",
        ["payment_receipt", "client_invoice", "other"],
    ),
    # Proof of a client's payment against an invoice (bank transfer slip...).
    "payment": ("payment.Payment", ["payment_receipt", "other"]),
    # Proof the company paid back money it owed.
    "repayment": ("payables.Repayment", ["payment_receipt", "other"]),
    # Proof of money someone lent or advanced the company.
    "money_received": ("payables.MoneyReceived", ["payment_receipt", "other"]),
}


# Proof on expenses and debts (the invoice, the payment slip) is kept small:
# 500 KB a file. The app shrinks photos to fit before uploading; a link can
# be given instead of a file.
PROOF_MAX_BYTES = 500 * 1024
SMALL_TARGETS = {"expense", "general_expense", "repayment", "money_received"}


def max_bytes(name):
    """The largest file allowed on this kind of record, or None for the
    default (ATTACHMENT_MAX_BYTES)."""
    return PROOF_MAX_BYTES if name in SMALL_TARGETS else None


def target_model(name):
    entry = TARGETS.get(name)
    return apps.get_model(entry[0]) if entry else None


def allowed_kinds(name):
    entry = TARGETS.get(name)
    return entry[1] if entry else []
