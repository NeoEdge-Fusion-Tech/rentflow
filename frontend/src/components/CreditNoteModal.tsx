import { useState } from "react";
import { X } from "lucide-react";
import { InvoiceService } from "../api";
import { apiErrorMessage } from "@/src/utils";
import { useNotification } from "../context/NotificationContext";

interface Props {
  invoice: any;
  onClose: () => void;
  /** Called with the updated invoice after a change. */
  onChanged: (invoice?: any) => void;
}

/**
 * Credit notes for an invoice that has been paid (in part): the amount is
 * taken off what the invoice is worth, and off revenue. Anything paid over
 * the new total is shown as a refund due to the client.
 */
export function CreditNoteModal({ invoice, onClose, onChanged }: Props) {
  const { showNotification } = useNotification();
  const [current, setCurrent] = useState<any>(invoice);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const sym = current.currency_symbol || "";
  const money = (v: any) =>
    `${sym}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const notes: any[] = current.credit_notes || [];
  const room = Number(current.net_total ?? current.total_amount);

  const reload = async () => {
    const res = await InvoiceService.get(current.invoice_id);
    setCurrent(res.data);
    onChanged(res.data);
  };

  const issue = async () => {
    setBusy(true);
    try {
      const res = await InvoiceService.creditNote(current.invoice_id, {
        amount,
        reason: reason.trim(),
      });
      showNotification(res.data.message, "success");
      setCurrent(res.data.invoice);
      onChanged(res.data.invoice);
      setAmount("");
      setReason("");
    } catch (err) {
      showNotification(apiErrorMessage(err, "Couldn't issue it"), "error");
    } finally {
      setBusy(false);
    }
  };

  const refunded = async (noteId: number) => {
    setBusy(true);
    try {
      const res = await InvoiceService.creditNoteRefunded(
        current.invoice_id,
        noteId,
      );
      showNotification(res.data.message, "success");
      await reload();
    } catch (err) {
      showNotification(apiErrorMessage(err, "Couldn't save it"), "error");
    } finally {
      setBusy(false);
    }
  };

  const field =
    "w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
      <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl">
        <div className="flex items-center justify-between p-5 border-b border-[var(--border-soft)]">
          <div>
            <h2 className="text-lg font-bold text-[var(--text-main)]">
              Credit note
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {current.invoice_number}
              {current.client_name && ` · ${current.client_name}`}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] rounded-full"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 rounded-xl bg-[var(--bg-app)]">
              <p className="text-[11px] text-[var(--text-muted)]">Invoice</p>
              <p className="text-sm font-bold">{money(current.total_amount)}</p>
            </div>
            <div className="p-2 rounded-xl bg-[var(--bg-app)]">
              <p className="text-[11px] text-[var(--text-muted)]">Credited</p>
              <p className="text-sm font-bold">{money(current.credited)}</p>
            </div>
            <div className="p-2 rounded-xl bg-[var(--bg-app)]">
              <p className="text-[11px] text-[var(--text-muted)]">Now worth</p>
              <p className="text-sm font-bold">
                {money(current.net_total ?? current.total_amount)}
              </p>
            </div>
          </div>

          {Number(current.refund_due) > 0 && (
            <p className="p-3 rounded-xl bg-amber-500/10 text-amber-700 text-sm font-bold">
              The client has paid {money(current.refund_due)} more than the
              invoice is now worth. Pay it back, then mark the note refunded.
            </p>
          )}

          {notes.length > 0 && (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-soft)] rounded-xl">
              {notes.map((n) => (
                <div
                  key={n.credit_note_id}
                  className="p-3 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[var(--text-main)]">
                      {n.number} · {money(n.amount)}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {n.reason}
                    </p>
                  </div>
                  {n.refunded ? (
                    <span className="text-[11px] font-bold text-emerald-600 shrink-0">
                      Refunded
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => refunded(n.credit_note_id)}
                      className="text-[11px] font-bold text-brand-primary shrink-0 disabled:opacity-50"
                    >
                      Mark refunded
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {room > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-bold text-[var(--text-main)]">
                New credit note
              </p>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={room}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={`Amount (up to ${money(room)})`}
                className={field}
              />
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why, e.g. one speaker not supplied"
                className={field}
              />
              <button
                type="button"
                disabled={busy || !amount || !reason.trim()}
                onClick={issue}
                className="w-full py-3 rounded-xl bg-brand-primary text-brand-accent font-bold disabled:opacity-50"
              >
                {busy ? "Saving…" : "Issue credit note"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
