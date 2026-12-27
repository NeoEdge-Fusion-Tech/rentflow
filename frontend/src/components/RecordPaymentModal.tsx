import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, X } from "lucide-react";
import { ReceiptFilePicker } from "./ReceiptFilePicker";
import { cn } from "../utils";

/** Matches Payment.METHOD_CHOICES on the server. */
export const PAYMENT_METHODS = [
  { value: "transfer", label: "Bank transfer" },
  { value: "cash", label: "Cash" },
  { value: "pos", label: "POS / card" },
  { value: "paystack", label: "Paystack" },
  { value: "cheque", label: "Cheque" },
  { value: "other", label: "Other" },
];

export interface PaymentInput {
  amount: number;
  method: string;
  payment_date: string;
  note?: string;
}

const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

interface Props {
  open: boolean;
  onClose: () => void;
  /** What is still owed: the payment can't be more than this. */
  balance: number;
  currencySymbol: string;
  /** Records the payment; throw to keep the form open (the error is shown). */
  onSubmit: (data: PaymentInput, receipt: File | null) => Promise<void>;
  title?: string;
}

/**
 * The one form for taking money, on bookings and invoices alike. Every
 * payment becomes a Payment record with a receipt, so the booking, the
 * invoice and cash collected always agree.
 */
export function RecordPaymentModal({
  open,
  onClose,
  balance,
  currencySymbol,
  onSubmit,
  title = "Record payment",
}: Props) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("transfer");
  const [date, setDate] = useState(today());
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setAmount("");
      setMethod("transfer");
      setDate(today());
      setNote("");
      setReceipt(null);
      setError("");
    }
  }, [open]);

  if (!open) return null;

  const fmt = (n: number) =>
    `${currencySymbol}${(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const value = parseFloat(amount);
  const tooMuch = !isNaN(value) && value > balance + 0.001;
  const futureDate = date > today();
  const problem =
    balance <= 0
      ? "Nothing is owed: this is fully paid."
      : tooMuch
        ? `That's more than the ${fmt(balance)} still owed.`
        : futureDate
          ? "The payment date can't be in the future."
          : "";
  const canSave = !saving && !problem && !isNaN(value) && value > 0 && !!date;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      await onSubmit(
        { amount: value, method, payment_date: date, note: note.trim() },
        receipt,
      );
      onClose();
    } catch (err: any) {
      setError(
        err?.response?.data?.error ||
          err?.response?.data?.detail ||
          "The payment couldn't be recorded.",
      );
    } finally {
      setSaving(false);
    }
  };

  const input =
    "w-full px-4 py-2.5 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary text-sm";

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-[60]"
      onClick={onClose}
    >
      <div
        className="bg-[var(--bg-surface)] rounded-2xl shadow-2xl border border-[var(--border-soft)] w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] shrink-0">
          <div>
            <h3 className="text-lg font-bold text-[var(--text-main)]">
              {title}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Still owed: <span className="font-bold">{fmt(balance)}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={submit} className="flex flex-col flex-1 min-h-0">
          <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-sm font-bold text-[var(--text-muted)]">
                  Amount ({currencySymbol})
                </label>
                {balance > 0 && (
                  <button
                    type="button"
                    onClick={() => setAmount(String(balance))}
                    className="text-xs font-bold text-brand-primary hover:underline"
                  >
                    Pay all {fmt(balance)}
                  </button>
                )}
              </div>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={cn(input, tooMuch && "border-rose-500")}
                autoFocus
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-bold text-[var(--text-muted)] mb-1.5">
                  Date received
                </label>
                <input
                  type="date"
                  value={date}
                  max={today()}
                  onChange={(e) => setDate(e.target.value)}
                  className={input}
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-[var(--text-muted)] mb-1.5">
                  Method
                </label>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                  className={input}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-sm font-bold text-[var(--text-muted)] mb-1.5">
                Note
              </label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional, e.g. transfer reference"
                className={input}
              />
            </div>
            <ReceiptFilePicker file={receipt} onChange={setReceipt} />
            {(problem || error) && (
              <p className="flex items-start gap-2 text-sm font-medium text-rose-600">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                {error || problem}
              </p>
            )}
          </div>
          <div className="flex gap-3 p-6 border-t border-[var(--border-soft)] shrink-0 bg-[var(--bg-surface)]">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 text-sm font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)] hover:bg-[var(--bg-app)] transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="flex-1 py-2.5 text-sm font-bold rounded-xl text-white bg-emerald-600 hover:bg-emerald-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? "Saving…" : "Record payment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
