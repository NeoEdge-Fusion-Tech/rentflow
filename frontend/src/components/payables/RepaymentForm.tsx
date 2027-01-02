import { useEffect, useState } from "react";
import { BankAccountService, PayablesService } from "../../api";
import { apiError } from "./FundingPicker";
import {
  ExpenseProof,
  type PendingProof,
  uploadPendingProof,
} from "../ExpenseProof";
import { useNotification } from "../../context/NotificationContext";
import type { CreditorLedger, DebtRow } from "../../types";

interface Props {
  ledger: CreditorLedger;
  currencySymbol: string;
  onDone: () => void;
  onCancel: () => void;
}

const money = (sym: string, v: string | number) =>
  `${sym}${Number(v || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/**
 * Record money paid back to a creditor. The amount settles the oldest debts
 * first; the split is shown before saving and can be changed by hand.
 */
export function RepaymentForm({
  ledger,
  currencySymbol,
  onDone,
  onCancel,
}: Props) {
  const [amount, setAmount] = useState(ledger.outstanding);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [bankAccount, setBankAccount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [proof, setProof] = useState<PendingProof[]>([]);
  const { showNotification } = useNotification();
  const [accounts, setAccounts] = useState<any[]>([]);
  const [plan, setPlan] = useState<DebtRow[]>([]);
  const [manual, setManual] = useState(false);
  const [split, setSplit] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = ledger.debts.filter(
    (d) => d.claim_status === "approved" && Number(d.outstanding) > 0,
  );
  const key = (d: DebtRow) => `${d.kind}:${d.expense_id}`;

  useEffect(() => {
    BankAccountService.getAll()
      .then((r) => setAccounts(r.data.results || r.data))
      .catch(() => {});
  }, []);

  // Preview the oldest-first split whenever the amount changes.
  useEffect(() => {
    if (manual) return;
    const n = Number(amount);
    if (!n || n <= 0) {
      setPlan([]);
      return;
    }
    const t = setTimeout(() => {
      PayablesService.previewRepayment(ledger.creditor_id, amount)
        .then((r) => {
          setPlan(r.data.allocations);
          setError(null);
        })
        .catch((err) => {
          setPlan([]);
          setError(apiError(err));
        });
    }, 300);
    return () => clearTimeout(t);
  }, [amount, manual, ledger.creditor_id]);

  const startManual = () => {
    const initial: Record<string, string> = {};
    for (const d of open) {
      const p = plan.find((x) => key(x) === key(d));
      initial[key(d)] = p?.allocate || "";
    }
    setSplit(initial);
    setManual(true);
  };

  const manualTotal = Object.values(split).reduce<number>(
    (s, v) => s + (Number(v) || 0),
    0,
  );

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await PayablesService.recordRepayment({
        creditor: ledger.creditor_id,
        amount,
        date,
        bank_account: bankAccount || null,
        reference,
        note,
        ...(manual
          ? {
              allocations: open
                .filter((d) => Number(split[key(d)]) > 0)
                .map((d) => ({
                  kind: d.kind,
                  expense_id: d.expense_id,
                  amount: split[key(d)],
                })),
            }
          : {}),
      });
      // Proof of payment (fix list 3): the record stays even if it fails.
      if (proof.length && res?.data?.repayment_id) {
        const failed = await uploadPendingProof(
          "repayment",
          res.data.repayment_id,
          proof,
        );
        if (failed.length)
          showNotification(
            `Saved, but the proof didn't save: ${failed.join(
              ", ",
            )}. Add it from Receipts.`,
            "warning",
          );
      }
      setProof([]);
      onDone();
    } catch (err) {
      setError(apiError(err, "Couldn't record the repayment"));
    } finally {
      setBusy(false);
    }
  };

  const field =
    "w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";

  return (
    <div className="space-y-4 p-4 rounded-2xl border border-brand-primary/30 bg-brand-primary/5">
      <h4 className="font-bold text-[var(--text-main)]">
        Record repayment to {ledger.display_name}
      </h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
            Amount ({currencySymbol})
          </span>
          <input
            type="number"
            step="0.01"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={field}
          />
          <span className="text-[11px] text-[var(--text-muted)]">
            Owed: {money(currencySymbol, ledger.outstanding)}
          </span>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
            Date paid
          </span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={field}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
            Paid from
          </span>
          <select
            value={bankAccount}
            onChange={(e) => setBankAccount(e.target.value)}
            className={field}
          >
            <option value="">Not specified</option>
            {accounts.map((a) => (
              <option key={a.bank_account_id} value={a.bank_account_id}>
                {a.bank_name} · {a.account_number}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
            Reference
          </span>
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Transfer ref (optional)"
            className={field}
          />
        </label>
      </div>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        placeholder="Note (optional)"
        className="w-full px-3 py-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary resize-none"
      />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-[var(--text-muted)] uppercase">
            {manual ? "Your split" : "Settles (oldest first)"}
          </p>
          <button
            type="button"
            onClick={() => (manual ? setManual(false) : startManual())}
            className="text-xs font-bold text-brand-primary"
          >
            {manual ? "Back to oldest first" : "Change split"}
          </button>
        </div>
        {(manual ? open : plan).map((d) => (
          <div
            key={key(d)}
            className="flex items-center justify-between gap-3 text-sm"
          >
            <span className="min-w-0 truncate text-[var(--text-main)]">
              {d.name}
              {d.event_name && (
                <span className="text-[var(--text-muted)]">
                  {" "}
                  · {d.event_name}
                </span>
              )}
              <span className="block text-[11px] text-[var(--text-muted)]">
                {d.date} · owed {money(currencySymbol, d.outstanding || 0)}
              </span>
            </span>
            {manual ? (
              <input
                type="number"
                step="0.01"
                min="0"
                max={Number(d.outstanding)}
                value={split[key(d)] ?? ""}
                onChange={(e) =>
                  setSplit({ ...split, [key(d)]: e.target.value })
                }
                className="w-28 h-9 px-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg text-right text-sm text-[var(--text-main)]"
              />
            ) : (
              <span className="font-bold text-[var(--text-main)] shrink-0">
                {money(currencySymbol, d.allocate || 0)}
              </span>
            )}
          </div>
        ))}
        {manual && (
          <p
            className={
              Math.abs(manualTotal - Number(amount)) < 0.005
                ? "text-xs text-emerald-600 font-bold"
                : "text-xs text-rose-500 font-bold"
            }
          >
            Split total {money(currencySymbol, manualTotal)} of{" "}
            {money(currencySymbol, amount)}
          </p>
        )}
      </div>

      <ExpenseProof
        target="repayment"
        objectId={null}
        pending={proof}
        onPendingChange={setProof}
      />

      {error && <p className="text-sm font-bold text-rose-500">{error}</p>}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-bold text-[var(--text-muted)]"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={
            busy ||
            !Number(amount) ||
            (!manual && plan.length === 0) ||
            (manual && Math.abs(manualTotal - Number(amount)) >= 0.005)
          }
          onClick={submit}
          className="px-5 py-2 text-sm font-black uppercase tracking-wider rounded-xl bg-brand-primary text-brand-accent disabled:opacity-50"
        >
          {busy ? "Saving…" : "Record repayment"}
        </button>
      </div>
    </div>
  );
}
