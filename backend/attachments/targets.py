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


def target_model(name):
    entry = TARGETS.get(name)
    return apps.get_model(entry[0]) if entry else None


def allowed_kinds(name):
    entry = TARGETS.get(name)
    return entry[1] if entry else []
