import { useState } from "react";
import { X } from "lucide-react";
import { InvoiceService } from "../api";
import { apiErrorMessage } from "@/src/utils";
import { useNotification } from "../context/NotificationContext";

/**
 * Refund the client on the invoice of a booking that was cancelled after
 * pickup (its items were checked in with the reason "Booking cancelled").
 * Saved as a credit note already marked refunded, so it also comes off
 * revenue.
 */
export function RefundModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const { showNotification } = useNotification();
  const max = Number(invoice.refund?.max_amount || 0);
  const [amount, setAmount] = useState(String(max));
  const [reason, setReason] = useState(invoice.refund?.reason || "");
  const [busy, setBusy] = useState(false);
  const sym = invoice.currency_symbol || "";
  const money = (v: any) =>
    `${sym}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const value = Number(amount);
  const valid = value > 0 && value <= max;

  const save = async () => {
    setBusy(true);
    try {
      const res = await InvoiceService.refund(invoice.invoice_id, {
        amount,
        reason: reason.trim(),
      });
      showNotification(res.data.message, "success");
      onDone();
      onClose();
    } catch (err) {
      showNotification(apiErrorMessage(err, "Couldn't record it"), "error");
    } finally {
      setBusy(false);
    }
  };

  const field =
    "w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
      <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-md border border-[var(--border-soft)] shadow-2xl">
        <div className="flex items-center justify-between p-5 border-b border-[var(--border-soft)]">
          <div>
            <h2 className="text-lg font-bold text-[var(--text-main)]">
              Process refund
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {invoice.invoice_number}
              {invoice.client_name && ` · ${invoice.client_name}`}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] rounded-full"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          <p className="p-3 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-300 text-sm">
            Booking #{invoice.refund?.booking_id} was cancelled after pickup
            {invoice.refund?.reason && `: ${invoice.refund.reason}`}.
          </p>
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="p-2 rounded-xl bg-[var(--bg-app)]">
              <p className="text-[11px] text-[var(--text-muted)]">Paid</p>
              <p className="text-sm font-bold">{money(invoice.amount_paid)}</p>
            </div>
            <div className="p-2 rounded-xl bg-[var(--bg-app)]">
              <p className="text-[11px] text-[var(--text-muted)]">Can refund</p>
              <p className="text-sm font-bold">{money(max)}</p>
            </div>
          </div>
          <label className="block space-y-1">
            <span className="text-sm font-bold text-[var(--text-muted)]">
              Amount to refund
            </span>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={max}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className={field}
            />
            {!valid && amount !== "" && (
              <span className="text-xs font-bold text-rose-500">
                Enter between {money(0.01)} and {money(max)}.
              </span>
            )}
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-bold text-[var(--text-muted)]">
              Note (optional)
            </span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. full refund, kept the delivery fee"
              className={field}
            />
          </label>
          <p className="text-xs text-[var(--text-muted)]">
            Record this once you've paid the money back. It comes off this
            invoice and off revenue.
          </p>
          <button
            type="button"
            disabled={busy || !valid}
            onClick={save}
            className="w-full py-3 rounded-xl bg-brand-primary text-brand-accent font-bold disabled:opacity-50"
          >
            {busy ? "Saving…" : `Record refund of ${money(value || 0)}`}
          </button>
        </div>
      </div>
    </div>
  );
}
