"""
Do a booking's follow-up work once per save, not once per line.

Saving a booking line (or one of its units) rebuilds the booking's invoice
lines through signals. Saving a whole booking saves many lines and units,
and each save cascades (a unit saves its line, which fires again), so the
same invoice was rebuilt over and over: several seconds per booking on a
remote database.

Inside `booking_batch()`, those signals only note which booking changed;
when the outermost batch ends, each invoice is rebuilt once. Outside a batch
(the scanner, admin edits) the signals work as before.
"""

import threading
from contextlib import contextmanager

_state = threading.local()


def _pending():
    return getattr(_state, "pending", None)


def batching():
    return _pending() is not None


def defer_invoice_sync(booking_id):
    """True if the work was deferred (the caller should skip it)."""
    pending = _pending()
    if pending is None or not booking_id:
        return False
    pending["invoices"].add(booking_id)
    return True


@contextmanager
def booking_batch():
    outer = _pending() is None
    if outer:
        _state.pending = {"invoices": set()}
    try:
        yield
        if outer:
            _flush()
    finally:
        if outer:
            _state.pending = None


def _flush():
    from payment.signals import sync_booking_items_to_invoice

    from .models import Booking

    pending = _state.pending
    # Run the deferred work outside the batch, so it isn't deferred again.
    _state.pending = None
    for booking in Booking.objects.filter(pk__in=pending["invoices"]):
        sync_booking_items_to_invoice(booking)
