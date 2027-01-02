import { useEffect, useState } from "react";
import { CheckCircle2, Paperclip, Upload, X } from "lucide-react";
import {
  AttachmentService,
  AuthService,
  BankAccountService,
  PayablesService,
  PROOF_MAX_BYTES,
} from "../../api";
import { usePermissions } from "../../context/usePermissions";
import { AttachmentsModal } from "../AttachmentsPanel";
import { apiError } from "./FundingPicker";
import { DebtStatusBadge, fmtMoney } from "./Ledger";
import type {
  CreditorLedger,
  DebtKind,
  DebtRow,
  RepaymentRecord,
} from "../../types";

/** Whether the signed-in user may record repayments (admins, or roles with
 * the payments module). Used to show "Pay back" in the expense pages. */
export function useCanPayBack() {
  const [me, setMe] = useState<any>(null);
  useEffect(() => {
    AuthService.getMe()
      .then((r) => setMe(r.data))
      .catch(() => {});
  }, []);
  const { hasPermission } = usePermissions(me);
  return !!me && (me.role === "admin" || hasPermission("payments", "write"));
}

/** An expense row that someone is owed for, approved, so it can be paid. */
export const isPayableExpense = (exp: any) =>
  !!exp?.creditor &&
  exp.funding_source &&
  exp.funding_source !== "company" &&
  exp.claim_status === "approved";

const field =
  "w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";
const labelCls =
  "text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider";

interface Props {
  creditorId: number;
  kind: DebtKind;
  expenseId: number;
  currencySymbol: string;
  onClose: () => void;
  /** After a payment is recorded. */
  onChanged?: () => void;
}

/**
 * One debt: how much is owed, what has been paid against it (with receipts),
 * and a form to pay some or all of what's left, receipt attached.
 */
export function PayDebtModal({
  creditorId,
  kind,
  expenseId,
  currencySymbol: sym,
  onClose,
  onChanged,
}: Props) {
  const [ledger, setLedger] = useState<CreditorLedger | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [bankAccount, setBankAccount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [proofFor, setProofFor] = useState<RepaymentRecord | null>(null);

  const load = () =>
    PayablesService.creditor(creditorId)
      .then((r) => {
        setLedger(r.data);
        const d = (r.data as CreditorLedger).debts.find(
          (x) => x.kind === kind && x.expense_id === expenseId,
        );
        setAmount(
          d?.outstanding && Number(d.outstanding) > 0 ? d.outstanding : "",
        );
      })
      .catch((err) => setLoadError(apiError(err)));

  useEffect(() => {
    load();
    BankAccountService.getAll()
      .then((r) => setAccounts(r.data.results || r.data))
      .catch(() => {});
  }, [creditorId, kind, expenseId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const debt: DebtRow | undefined = ledger?.debts.find(
    (d) => d.kind === kind && d.expense_id === expenseId,
  );
  // Repayments that paid part of this debt, with the part they paid.
  const history = (ledger?.repayments || [])
    .map((r) => ({
      r,
      part: r.allocations.find(
        (a) => a.kind === kind && a.expense_id === expenseId,
      ),
    }))
    .filter((x) => x.part);
  const left = Number(debt?.outstanding || 0);
  const canPay = debt?.claim_status === "approved" && left > 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await PayablesService.recordRepayment({
        creditor: creditorId,
        amount,
        date,
        bank_account: bankAccount || null,
        reference: reference.trim() || null,
        note: note.trim() || null,
        allocations: [{ kind, expense_id: expenseId, amount }],
      });
      if (receipt) {
        try {
          await AttachmentService.upload(
            "repayment",
            res.data.repayment_id,
            "payment_receipt",
            receipt,
          );
        } catch (err) {
          setError(
            `Payment saved, but the receipt didn't upload: ${apiError(err)}`,
          );
        }
      }
      setReceipt(null);
      setReference("");
      setNote("");
      await load();
      onChanged?.();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-soft)] p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[var(--text-main)] truncate">
              {debt ? `Pay back: ${debt.name}` : "Pay back"}
            </h2>
            {debt && (
              <p className="text-xs text-[var(--text-muted)]">
                Owed to <span className="font-bold">{debt.creditor_name}</span>{" "}
                · {debt.date}
                {debt.event_name ? ` · ${debt.event_name}` : ""}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loadError && (
          <p className="text-sm font-bold text-rose-500">{loadError}</p>
        )}

        {debt && (
          <>
            <div className="grid grid-cols-3 gap-2">
              {[
                ["Amount", debt.amount, "text-[var(--text-main)]"],
                ["Paid back", debt.repaid, "text-emerald-600"],
                ["Left", debt.outstanding, "text-brand-primary"],
              ].map(([label, v, tone]) => (
                <div
                  key={label}
                  className="p-3 rounded-2xl bg-[var(--bg-app)] border border-[var(--border-soft)]"
                >
                  <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
                    {label}
                  </p>
                  <p className={`text-sm font-black mt-1 ${tone}`}>
                    {fmtMoney(sym, v)}
                  </p>
                </div>
              ))}
            </div>
            <DebtStatusBadge
              status={debt.status}
              closedOn={debt.closed_on}
              note={debt.review_note}
            />

            {debt.status === "closed" && (
              <p className="flex items-center gap-2 p-3 rounded-xl bg-emerald-500/10 text-sm font-bold text-emerald-700">
                <CheckCircle2 className="w-4 h-4" /> Fully paid back
                {debt.closed_on ? ` on ${debt.closed_on}` : ""}.
              </p>
            )}
            {debt.claim_status === "pending" && (
              <p className="text-sm text-amber-700">
                This claim needs an admin's approval before it can be paid.
              </p>
            )}

            {canPay && (
              <div className="space-y-3 p-4 rounded-2xl border border-brand-primary/30 bg-brand-primary/5">
                <h3 className="font-bold text-[var(--text-main)] text-sm">
                  Record a payment for this expense
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className={labelCls}>Amount</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      max={left}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className={field}
                    />
                    <span className="text-[11px] text-[var(--text-muted)]">
                      Up to {fmtMoney(sym, left)}
                    </span>
                  </label>
                  <label className="space-y-1">
                    <span className={labelCls}>Date paid</span>
                    <input
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className={field}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className={labelCls}>Paid from</span>
                    <select
                      value={bankAccount}
                      onChange={(e) => setBankAccount(e.target.value)}
                      className={`${field} cursor-pointer`}
                    >
                      <option value="">Not specified / cash</option>
                      {accounts.map((a) => (
                        <option
                          key={a.bank_account_id}
                          value={a.bank_account_id}
                        >
                          {a.bank_name} · {a.account_number}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className={labelCls}>Reference</span>
                    <input
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                      placeholder="Transfer reference"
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
                <label className="flex items-center gap-2 px-3 h-11 rounded-xl border border-dashed border-[var(--border-soft)] bg-[var(--bg-app)] text-sm text-[var(--text-muted)] cursor-pointer hover:border-brand-primary">
                  <Upload className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    {receipt
                      ? receipt.name
                      : "Attach payment receipt (optional)"}
                  </span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => setReceipt(e.target.files?.[0] || null)}
                  />
                </label>
                {error && (
                  <p className="text-xs font-bold text-rose-500">{error}</p>
                )}
                <button
                  type="button"
                  disabled={
                    busy || !(Number(amount) > 0) || Number(amount) > left
                  }
                  onClick={save}
                  className="w-full h-11 rounded-xl bg-brand-primary text-brand-accent text-xs font-black uppercase tracking-widest disabled:opacity-50"
                >
                  {busy
                    ? "Saving…"
                    : Number(amount) >= left
                      ? "Pay in full and close"
                      : "Record part payment"}
                </button>
              </div>
            )}
            {!canPay && error && (
              <p className="text-xs font-bold text-rose-500">{error}</p>
            )}

            <section className="space-y-2">
              <h3 className="text-xs font-black uppercase tracking-widest text-[var(--text-muted)]">
                Payments made for this expense
              </h3>
              {history.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                  Nothing paid back yet.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-soft)] rounded-2xl overflow-hidden">
                  {history.map(({ r, part }) => (
                    <div
                      key={r.repayment_id}
                      className="p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-emerald-600">
                          {fmtMoney(sym, part!.amount)}
                          {Number(part!.amount) !== Number(r.amount) && (
                            <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">
                              of a {fmtMoney(sym, r.amount)} payment
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-[var(--text-muted)] truncate">
                          {r.date}
                          {r.bank_account_name
                            ? ` · from ${r.bank_account_name}`
                            : ""}
                          {r.reference ? ` · ref ${r.reference}` : ""}
                          {r.recorded_by_name
                            ? ` · by ${r.recorded_by_name}`
                            : ""}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setProofFor(r)}
                        className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold text-[var(--text-muted)] hover:text-brand-primary shrink-0"
                      >
                        <Paperclip className="w-3.5 h-3.5" /> Receipt
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
      {proofFor && (
        <div onClick={(e) => e.stopPropagation()}>
          <AttachmentsModal
            title="Payment receipt"
            subtitle={`${fmtMoney(sym, proofFor.amount)} · ${proofFor.date}`}
            target="repayment"
            maxBytes={PROOF_MAX_BYTES}
            objectId={proofFor.repayment_id}
            kinds={[
              { value: "payment_receipt", label: "Transfer receipt" },
              { value: "other", label: "Other" },
            ]}
            onClose={() => setProofFor(null)}
          />
        </div>
      )}
    </div>
  );
}
