"""One rule for phone numbers: the Clients form, the store and bookings."""

import re

PHONE_HINT = "Enter a phone number like 0801 234 5678."


def phone_problem(value):
    """The message to show if `value` doesn't look like a real phone number,
    else None. Empty is fine: whether a phone is required is up to the form."""
    value = (value or "").strip()
    if not value:
        return None
    digits = re.sub(r"\D", "", value)
    if not re.fullmatch(r"\+?[\d\s().-]+", value) or not (7 <= len(digits) <= 15):
        return PHONE_HINT
    return None
