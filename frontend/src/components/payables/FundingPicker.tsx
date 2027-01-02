import { useEffect, useState } from "react";
import { Building2, Clock, HandCoins, UserRound } from "lucide-react";
import { PayablesService } from "../../api";
import { cn } from "@/src/utils";
import type { Creditor, FundingSource } from "../../types";

/** Turn an API error into one readable line. */
export function apiError(err: any, fallback = "Something went wrong") {
  const data = err?.response?.data;
  if (!data) return err?.message || fallback;
  if (typeof data === "string") return data;
  if (data.error) return String(data.error);
  if (data.detail) return String(data.detail);
  const first = Object.values(data)[0];
  if (Array.isArray(first)) return String(first[0]);
  if (first) return String(first);
  return fallback;
}

export interface FundingValue {
  funding_source: FundingSource;
  creditor: number | null;
  /** When the company means to pay them back (optional). */
  pay_by?: string | null;
}

interface Props {
  value: FundingValue;
  onChange: (next: FundingValue) => void;
  /** Repaid in part: who is owed can no longer change. */
  locked?: boolean;
  /** Set on a vendor's cost: bought on credit, the vendor is owed unless
   *  someone else is named (issue 49). */
  vendorName?: string | null;
}

const OPTIONS: {
  key: FundingSource;
  label: string;
  hint: string;
  icon: any;
}[] = [
  {
    key: "company",
    label: "Company funds",
    hint: "Paid from company money. Nothing is owed.",
    icon: Building2,
  },
  {
    key: "paid_by_other",
    label: "Someone else paid",
    hint: "An outside person paid. The company owes them until it pays them back.",
    icon: UserRound,
  },
  {
    key: "on_credit",
    label: "Not yet paid",
    hint: "Bought on credit. The company owes the person who supplied it.",
    icon: Clock,
  },
];

/**
 * "Paid with" for an expense: company money, someone else's money, or on
 * credit. Either way an outside person is owed; they become creditors on the
 * fly; a new outside person can be added inline.
 */
export function FundingPicker({ value, onChange, locked, vendorName }: Props) {
  const [creditors, setCreditors] = useState<Creditor[]>([]);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (value.funding_source === "company") return;
    PayablesService.creditorChoices()
      .then((r) => setCreditors(r.data))
      .catch(() => {});
  }, [value.funding_source]);

  // The company doesn't borrow from staff, so only outside people are
  // offered (a member recorded before still shows on its old expenses).
  const others = creditors
    .filter((c) => c.kind === "other" || c.creditor_id === value.creditor)
    .filter((c) => c.kind !== "vendor");

  const ensure = async (data: any) => {
    setBusy(true);
    setError(null);
    try {
      const res = await PayablesService.ensureCreditor(data);
      const c: Creditor = res.data;
      setCreditors((prev) =>
        prev.some((p) => p.creditor_id === c.creditor_id) ? prev : [...prev, c],
      );
      onChange({ ...value, creditor: c.creditor_id });
      return c;
    } catch (err) {
      setError(apiError(err, "Couldn't save that person"));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const selected = others.some((c) => c.creditor_id === value.creditor)
    ? `c:${value.creditor}`
    : "";
  // Nobody added yet: go straight to typing a name.
  const vendorOwed = value.funding_source === "on_credit" && vendorName != null;
  const showAdd = adding || (!locked && others.length === 0 && !vendorOwed);

  const pickPerson = async (key: string) => {
    if (key === "add") {
      setAdding(true);
      return;
    }
    if (!key) return onChange({ ...value, creditor: null });
    onChange({ ...value, creditor: parseInt(key.split(":")[1]) });
  };

  const addPerson = async () => {
    if (!newName.trim()) return;
    const c = await ensure({ name: newName.trim(), phone: newPhone.trim() });
    if (c) {
      setAdding(false);
      setNewName("");
      setNewPhone("");
    }
  };

  const field =
    "w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";

  return (
    <div className="space-y-3">
      <label className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
        Paid with
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {OPTIONS.map((o) => {
          const Icon = o.icon;
          const active = value.funding_source === o.key;
          return (
            <button
              key={o.key}
              type="button"
              disabled={locked && !active}
              title={o.hint}
              onClick={() =>
                onChange({
                  funding_source: o.key,
                  creditor:
                    o.key === value.funding_source ? value.creditor : null,
                })
              }
              className={cn(
                "flex items-center gap-2 px-3 py-2.5 rounded-xl border-2 text-left text-sm font-bold transition-colors disabled:opacity-40",
                active
                  ? "border-brand-primary bg-brand-primary/5 text-[var(--text-main)]"
                  : "border-[var(--border-soft)] text-[var(--text-muted)] hover:border-brand-primary/40",
              )}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {o.label}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        {OPTIONS.find((o) => o.key === value.funding_source)?.hint}
        {locked &&
          " Part of this has been repaid, so who is owed can't change."}
      </p>

      {value.funding_source === "on_credit" && vendorName != null && (
        <p className="text-xs font-bold text-[var(--text-main)] p-2 rounded-lg bg-[var(--bg-app)] border border-[var(--border-soft)]">
          {selected
            ? `${others.find((c) => `c:${c.creditor_id}` === selected)
                ?.display_name} is owed, not ${
                vendorName || "the vendor"
              }. Pick "${
                vendorName || "The vendor"
              }" below to owe the vendor instead.`
            : `${
                vendorName || "The vendor"
              } will be owed. Only choose a name below if someone else is owed instead.`}
        </p>
      )}

      {value.funding_source !== "company" && (
        <div className="space-y-2">
          {!showAdd && (
            <div className="flex gap-2">
              <select
                value={selected.startsWith("c:") ? selected : ""}
                disabled={busy || locked}
                onChange={(e) => pickPerson(e.target.value)}
                className={cn(field, "cursor-pointer flex-1")}
              >
                <option value="">
                  {vendorOwed
                    ? vendorName || "The vendor"
                    : "Choose someone added before"}
                </option>
                {others.map((c) => (
                  <option key={c.creditor_id} value={`c:${c.creditor_id}`}>
                    {c.display_name}
                  </option>
                ))}
              </select>
              {!locked && (
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="px-3 h-11 rounded-xl border border-[var(--border-soft)] text-xs font-bold text-brand-primary shrink-0"
                >
                  + New name
                </button>
              )}
            </div>
          )}

          {showAdd && (
            <div className="p-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] space-y-2">
              <p className="text-xs text-[var(--text-muted)]">
                {value.funding_source === "on_credit"
                  ? "Who is owed? Just their name; they won't get an account."
                  : "Who paid? Just their name; they won't get an account."}
              </p>
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addPerson();
                  }
                }}
                placeholder={
                  value.funding_source === "on_credit"
                    ? "Name of the person owed"
                    : "Name of the person who paid"
                }
                className={field}
              />
              <input
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="Phone (optional)"
                className={field}
              />
              <div className="flex gap-2 justify-end">
                {others.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAdding(false)}
                    className="px-3 py-2 text-xs font-bold text-[var(--text-muted)]"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !newName.trim()}
                  onClick={addPerson}
                  className="px-3 py-2 text-xs font-black uppercase rounded-lg bg-brand-primary text-brand-accent disabled:opacity-50"
                >
                  Use this name
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {value.funding_source !== "company" && value.pay_by !== undefined && (
        <div className="space-y-1">
          <label className="text-xs font-bold text-[var(--text-muted)]">
            Pay back by (optional)
          </label>
          <input
            type="date"
            value={value.pay_by || ""}
            onChange={(e) =>
              onChange({ ...value, pay_by: e.target.value || null })
            }
            className={field}
          />
        </div>
      )}

      {error && <p className="text-xs font-bold text-rose-500">{error}</p>}
    </div>
  );
}

/** Small status chip for an expense row. */
export function FundingBadge({
  expense,
  currencySymbol,
  onPay,
}: {
  expense: any;
  currencySymbol: string;
  /** Makes an approved debt clickable: opens its payments. */
  onPay?: () => void;
}) {
  if (!expense?.funding_source || expense.funding_source === "company")
    return null;
  const status = expense.claim_status;
  const money = (v: string | number) =>
    `${currencySymbol}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  let text: string;
  let tone: string;
  if (status === "pending") {
    text = `Claim by ${expense.creditor_name}: awaiting approval`;
    tone = "bg-amber-500/10 text-amber-700";
  } else if (status === "rejected") {
    text = `Claim rejected${
      expense.review_note ? `: ${expense.review_note}` : ""
    }`;
    tone = "bg-rose-500/10 text-rose-600";
  } else if (Number(expense.amount_outstanding) > 0) {
    text = `Owed to ${expense.creditor_name}: ${money(
      expense.amount_outstanding,
    )}`;
    tone = "bg-brand-primary/10 text-brand-primary";
  } else {
    text = `Repaid to ${expense.creditor_name}`;
    tone = "bg-emerald-500/10 text-emerald-600";
  }
  const cls = cn(
    "inline-block px-2 py-1 rounded-md text-[11px] font-bold tracking-wide",
    tone,
  );
  if (onPay && status === "approved") {
    const owed = Number(expense.amount_outstanding) > 0;
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className={cls}>{text}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onPay();
          }}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg font-bold transition-all",
            owed
              ? "px-3 py-1.5 text-xs bg-brand-primary text-white shadow-sm shadow-brand-primary/20 hover:opacity-90"
              : "px-2 py-0.5 text-[11px] text-emerald-600 hover:underline",
          )}
          title={owed ? "Record a payment to them" : "See the payments"}
        >
          {owed ? (
            <>
              <HandCoins className="w-3.5 h-3.5" /> Pay back
            </>
          ) : (
            "View payments"
          )}
        </button>
      </span>
    );
  }
  return <span className={cls}>{text}</span>;
}
