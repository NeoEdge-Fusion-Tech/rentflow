import React, { useState } from "react";
import { Loader2, Mail, X } from "lucide-react";
import { ReceiptService } from "../api";
import { useNotification } from "../context/NotificationContext";

export type ReceiptTarget = {
  paymentId: number;
  amount: string;
  /** Who it goes to unless changed: the client's email. */
  email?: string;
  sentTo?: string;
  sentAt?: string | null;
  /** Shown straight after a payment is recorded. */
  justRecorded?: boolean;
};

/** Email the client the receipt for a payment (part or full). */
export function SendReceiptModal({
  target,
  onClose,
  onSent,
}: {
  target: ReceiptTarget;
  onClose: () => void;
  onSent?: () => void;
}) {
  const { showNotification } = useNotification();
  const [email, setEmail] = useState(target.sentTo || target.email || "");
  const [sending, setSending] = useState(false);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      const res = await ReceiptService.send(target.paymentId, email.trim());
      showNotification(
        `Receipt ${res.data.receipt_number} sent to ${res.data.sent_to}.`,
        "success",
      );
      onSent?.();
      onClose();
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Couldn't send the receipt.",
        "error",
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <form
        onSubmit={send}
        className="w-full max-w-md bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-xl p-6 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[var(--text-main)]">
            {target.justRecorded ? "Payment recorded" : "Send receipt"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-app)]"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-sm text-[var(--text-muted)]">
          {target.justRecorded
            ? "Send the client a receipt for "
            : "Email the receipt for "}
          <b className="text-[var(--text-main)]">{target.amount}</b>. It shows
          what they've paid so far and anything still to pay, with the receipt
          attached as a PDF.
        </p>
        {target.sentAt && (
          <p className="text-xs text-emerald-600 dark:text-emerald-400">
            Already sent to {target.sentTo} on{" "}
            {new Date(target.sentAt).toLocaleDateString()}. Sending again is
            fine.
          </p>
        )}
        <div>
          <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-2">
            Send to
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="client@example.com"
            className="w-full h-11 px-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] text-sm text-[var(--text-main)] outline-none focus:border-brand-primary"
          />
          {!target.email && (
            <p className="text-xs text-[var(--text-muted)] mt-1">
              This client has no email saved. Type where to send it.
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)]"
          >
            {target.justRecorded ? "Not now" : "Cancel"}
          </button>
          <button
            type="submit"
            disabled={sending || !email.trim()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-bold rounded-xl bg-brand-primary text-white disabled:opacity-50"
          >
            {sending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Mail className="w-4 h-4" />
            )}
            Send receipt
          </button>
        </div>
      </form>
    </div>
  );
}

/** The newest recorded payment on an invoice, as a receipt target. */
export function latestReceiptTarget(
  invoice: any,
  money: (v: number | string) => string,
  justRecorded = false,
): ReceiptTarget | null {
  const payments: any[] = invoice?.recorded_payments || [];
  if (!payments.length) return null;
  const p = [...payments].sort((a, b) => b.payment_id - a.payment_id)[0];
  return {
    paymentId: p.payment_id,
    amount: money(p.amount),
    email:
      invoice.client_details?.email || invoice.client_details?.contact_email,
    sentTo: p.receipt_sent_to,
    sentAt: p.receipt_sent_at,
    justRecorded,
  };
}
