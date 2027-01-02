import { useEffect, useState } from "react";
import { BankAccountService, PayablesService } from "../../api";
import { apiError } from "./FundingPicker";
import {
  ExpenseProof,
  type PendingProof,
  uploadPendingProof,
} from "../ExpenseProof";
import { useNotification } from "../../context/NotificationContext";
import type { Creditor } from "../../types";

interface Props {
  /** Preset when opened from someone's ledger. */
  creditor?: Creditor | null;
  onDone: () => void;
  onCancel: () => void;
}

const field =
  "w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";
const labelCls =
  "text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider";

/**
 * Money someone lent or advanced the company. It is owed back until
 * repayments close it, and it is neither income nor an expense.
 */
export function MoneyReceivedForm({ creditor, onDone, onCancel }: Props) {
  const [creditorId, setCreditorId] = useState<number | null>(
    creditor?.creditor_id ?? null,
  );
  const [creditors, setCreditors] = useState<Creditor[]>([]);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [amount, setAmount] = useState("");
  const [proof, setProof] = useState<PendingProof[]>([]);
  const { showNotification } = useNotification();
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [purpose, setPurpose] = useState("");
  const [payBy, setPayBy] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [accounts, setAccounts] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    BankAccountService.getAll()
      .then((r) => setAccounts(r.data.results || r.data))
      .catch(() => {});
    if (creditor) return;
    PayablesService.creditorChoices()
      .then((r) => setCreditors(r.data))
      .catch(() => {});
  }, [creditor]);

  // "m:<user id>" for members (their creditor record may not exist yet),
  // "c:<creditor id>" for everyone else.
  const selected = (() => {
    const c = creditors.find((x) => x.creditor_id === creditorId);
    if (!c) return "";
    return c.kind === "member" && c.user ? `m:${c.user}` : `c:${c.creditor_id}`;
  })();

  const ensure = async (data: any) => {
    setBusy(true);
    setError(null);
    try {
      const c: Creditor = (await PayablesService.ensureCreditor(data)).data;
      setCreditors((prev) =>
        prev.some((p) => p.creditor_id === c.creditor_id) ? prev : [...prev, c],
      );
      setCreditorId(c.creditor_id);
      return c;
    } catch (err) {
      setError(apiError(err, "Couldn't save that person"));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const pick = async (key: string) => {
    if (key === "add") return setAdding(true);
    if (!key) return setCreditorId(null);
    const [type, raw] = key.split(":");
    const id = parseInt(raw);
    if (type === "c") return setCreditorId(id);
    const existing = creditors.find(
      (c) => c.kind === "member" && c.user === id,
    );
    if (existing) return setCreditorId(existing.creditor_id);
    await ensure({ user: id });
  };

  const addPerson = async () => {
    if (!newName.trim()) return;
    if (await ensure({ name: newName.trim(), phone: newPhone.trim() })) {
      setAdding(false);
      setNewName("");
      setNewPhone("");
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await PayablesService.recordMoneyReceived({
        creditor: creditorId,
        amount,
        date,
        purpose: purpose.trim(),
        bank_account: bankAccount || null,
        reference: reference.trim() || null,
        note: note.trim() || null,
        pay_by: payBy || null,
      });
      // Proof of payment (fix list 3): the record stays even if it fails.
      if (proof.length && res?.data?.money_received_id) {
        const failed = await uploadPendingProof(
          "money_received",
          res.data.money_received_id,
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
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const others = creditors.filter((c) => c.kind === "other");
  const vendors = creditors.filter((c) => c.kind === "vendor");

  return (
    <div className="space-y-4 p-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/5">
      <div>
        <h4 className="font-bold text-[var(--text-main)]">
          Record money received
        </h4>
        <p className="text-xs text-[var(--text-muted)]">
          Cash someone lent or advanced the company. It stays owed to them until
          repayments close it. It isn't counted as income or as an expense.
        </p>
      </div>

      <label className="block space-y-1">
        <span className={labelCls}>From</span>
        {creditor ? (
          <p className="text-sm font-bold text-[var(--text-main)]">
            {creditor.display_name}
          </p>
        ) : adding ? (
          <div className="p-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] space-y-2">
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Name of person or business"
              className={field}
            />
            <input
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder="Phone (optional)"
              className={field}
            />
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="px-3 py-2 text-xs font-bold text-[var(--text-muted)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !newName.trim()}
                onClick={addPerson}
                className="px-3 py-2 text-xs font-black uppercase rounded-lg bg-brand-primary text-brand-accent disabled:opacity-50"
              >
                Add
              </button>
            </div>
          </div>
        ) : (
          <select
            value={selected}
            disabled={busy}
            onChange={(e) => pick(e.target.value)}
            className={`${field} cursor-pointer`}
          >
            <option value="">Who gave the company money?</option>
            {others.length > 0 && (
              <optgroup label="Others">
                {others.map((c) => (
                  <option key={c.creditor_id} value={`c:${c.creditor_id}`}>
                    {c.display_name}
                  </option>
                ))}
              </optgroup>
            )}
            {vendors.length > 0 && (
              <optgroup label="Vendors">
                {vendors.map((c) => (
                  <option key={c.creditor_id} value={`c:${c.creditor_id}`}>
                    {c.display_name}
                  </option>
                ))}
              </optgroup>
            )}
            <option value="add">+ Someone else…</option>
          </select>
        )}
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className={labelCls}>Amount</span>
          <input
            type="number"
            min="0"
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={field}
          />
        </label>
        <label className="space-y-1">
          <span className={labelCls}>Date received</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={field}
          />
        </label>
        <label className="space-y-1">
          <span className={labelCls}>Pay back by (optional)</span>
          <input
            type="date"
            value={payBy}
            min={date}
            onChange={(e) => setPayBy(e.target.value)}
            className={field}
          />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className={labelCls}>What it's for</span>
          <input
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="e.g. Loan for new generator"
            className={field}
          />
        </label>
        <label className="space-y-1">
          <span className={labelCls}>Paid into</span>
          <select
            value={bankAccount}
            onChange={(e) => setBankAccount(e.target.value)}
            className={`${field} cursor-pointer`}
          >
            <option value="">Not specified / cash</option>
            {accounts.map((a) => (
              <option key={a.bank_account_id} value={a.bank_account_id}>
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
        placeholder="Note, e.g. agreed repayment terms (optional)"
        className="w-full px-3 py-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary resize-none"
      />

      <ExpenseProof
        target="money_received"
        objectId={null}
        pending={proof}
        onPendingChange={setProof}
        title="Proof the money came in (optional)"
      />

      {error && <p className="text-xs font-bold text-rose-500">{error}</p>}

      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 h-11 text-xs font-bold text-[var(--text-muted)]"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy || !creditorId || !(Number(amount) > 0)}
          onClick={save}
          className="px-5 h-11 rounded-xl bg-emerald-600 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50"
        >
          Save
        </button>
      </div>
    </div>
  );
}
