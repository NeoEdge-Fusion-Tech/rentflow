import { useState } from "react";
import { AlertTriangle, CreditCard } from "lucide-react";
import { VendorPicker } from "./VendorPicker";
import { FundingPicker } from "./payables/FundingPicker";
import { ExpenseProof, type PendingProof } from "./ExpenseProof";
import type { AttachmentTarget } from "../api";
import type { FundingSource } from "../types";

/** The fields every expense shares (fix list 2 to 5). */
export interface ExpenseFormValues {
  vendor: number | string;
  name: string;
  amount: number | string;
  description: string;
  date: string;
  funding_source: FundingSource;
  creditor: number | null;
  pay_by: string | null;
  /** Company funds, part paid now: "" = all of it. */
  paid_now: string;
  /** This expense's own before-the-event share, in %: "" = vendor terms. */
  before_pct: string;
}

export interface ProjectDates {
  start_date?: string | null;
  end_date?: string | null;
}

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

/** An expense's date when none is chosen: the project's end date once it
 * has ended, else today (the same rule as the server). */
export function defaultExpenseDate(project?: ProjectDates | null) {
  const today = iso(new Date());
  if (project?.end_date && project.end_date < today) return project.end_date;
  return today;
}

export function emptyExpenseForm(
  project?: ProjectDates | null,
): ExpenseFormValues {
  return {
    vendor: "",
    name: "",
    amount: "",
    description: "",
    date: defaultExpenseDate(project),
    funding_source: "company",
    creditor: null,
    pay_by: "",
    paid_now: "",
    before_pct: "",
  };
}

/** The form values for an expense being edited. */
export function expenseFormFrom(exp: any): ExpenseFormValues {
  return {
    vendor: exp.vendor || "",
    name: exp.name || "",
    amount: parseFloat(exp.amount) || "",
    description: exp.description || "",
    // Undated (saved before dates were required): start from today; a
    // project page passes its own default.
    date: exp.date || defaultExpenseDate(),
    funding_source: exp.funding_source || "company",
    creditor:
      exp.vendor && exp.creditor_kind === "vendor" ? null : exp.creditor,
    pay_by: exp.pay_by || "",
    paid_now: exp.paid_now != null ? String(parseFloat(exp.paid_now)) : "",
    before_pct:
      exp.before_event_percentage_set != null
        ? String(parseFloat(exp.before_event_percentage_set))
        : "",
  };
}

/** What to send for the shared fields. */
export function expensePayload(f: ExpenseFormValues, withSplit: boolean) {
  const amount = Number(f.amount) || 0;
  const paidNow =
    f.funding_source === "company" &&
    f.vendor &&
    f.paid_now !== "" &&
    Number(f.paid_now) < amount
      ? f.paid_now
      : null;
  return {
    vendor: f.vendor ? parseInt(String(f.vendor)) : null,
    name: f.name.trim(),
    amount: f.amount,
    description: f.description,
    date: f.date || null,
    funding_source: f.funding_source,
    creditor: f.funding_source === "company" ? null : f.creditor,
    pay_by: f.funding_source === "company" ? null : f.pay_by || null,
    paid_now: paidNow,
    ...(withSplit
      ? {
          before_event_percentage_set:
            f.vendor && f.before_pct !== "" ? f.before_pct : null,
        }
      : {}),
  };
}

/** Why Save is grey, or null when it can be saved. */
export function expenseProblem(f: ExpenseFormValues) {
  if (!String(f.amount ?? "").trim()) return "Enter the amount.";
  if (!f.vendor && !f.name.trim())
    return "Say what it's for, or who it was paid to.";
  if (!f.date) return "Choose the date.";
  if (
    f.funding_source !== "company" &&
    !f.creditor &&
    !(f.funding_source === "on_credit" && f.vendor)
  )
    return "Choose who is owed.";
  return null;
}

const monthName = (d: string) =>
  d
    ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      })
    : "";

const daysBetween = (a: string, b: string) =>
  Math.round(
    (new Date(`${a}T12:00:00`).getTime() -
      new Date(`${b}T12:00:00`).getTime()) /
      86400000,
  );

const field =
  "w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all";
const label = "text-sm font-bold text-[var(--text-muted)]";

export function ExpenseFields({
  value,
  onChange,
  vendors,
  onVendorCreated,
  project,
  locked,
  money,
  proof,
}: {
  value: ExpenseFormValues;
  onChange: (next: ExpenseFormValues) => void;
  vendors: any[];
  onVendorCreated: (v: any) => void;
  /** A project expense: its dates (for the default and the warning) and
   * the vendor's before/after terms. */
  project?: ProjectDates | null;
  /** Part of it has been repaid. */
  locked?: boolean;
  money: (n: number) => string;
  proof: {
    target: AttachmentTarget;
    objectId: number | null;
    pending: PendingProof[];
    onPendingChange: (p: PendingProof[]) => void;
  };
}) {
  const set = (patch: Partial<ExpenseFormValues>) =>
    onChange({ ...value, ...patch });
  const vendor = vendors.find(
    (v: any) => String(v.vendor_id) === String(value.vendor),
  );
  const amount = Number(value.amount) || 0;

  // --- Date (fix list 5) ---
  const bounds = project
    ? [project.start_date, project.end_date].filter(Boolean).sort()
    : [];
  let farOff = false;
  let projectDate = "";
  if (value.date && bounds.length) {
    const first = bounds[0] as string;
    const last = bounds[bounds.length - 1] as string;
    if (daysBetween(first, value.date) > 60) {
      farOff = true;
      projectDate = first;
    } else if (daysBetween(value.date, last) > 60) {
      farOff = true;
      projectDate = last;
    }
  }

  // --- Before / after the event (fix list 4) ---
  const [changingSplit, setChangingSplit] = useState(false);
  const [splitBy, setSplitBy] = useState<"pct" | "amount">("pct");
  const vendorPct =
    vendor?.effective_before_event_payment_percentage ??
    vendor?.before_event_payment_percentage ??
    70;
  const beforePct =
    value.before_pct !== "" ? Number(value.before_pct) : Number(vendorPct);
  const beforeAmt = Math.round(amount * beforePct) / 100;
  const afterAmt = Math.max(0, amount - beforeAmt);
  const showSplit = !!project && !!value.vendor;

  // --- Paid now (fix list 4) ---
  const canPartPay = value.funding_source === "company" && !!value.vendor;
  const paidNow = value.paid_now === "" ? amount : Number(value.paid_now);
  const stillOwed = canPartPay ? Math.max(0, amount - paidNow) : 0;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label className={label}>
          What is it for?{" "}
          {!value.vendor && <span className="text-rose-500">*</span>}
        </label>
        <input
          type="text"
          value={value.name}
          onChange={(e) => set({ name: e.target.value })}
          placeholder={
            vendor
              ? vendor.service || "e.g. Stage lights"
              : "e.g. Diesel, Chairs & Tables Rental"
          }
          className={field}
        />
      </div>

      <div className="space-y-2">
        <label className={label}>Paid to (optional)</label>
        <VendorPicker
          vendors={vendors}
          value={value.vendor}
          placeholder="Nobody in particular"
          onChange={(v) =>
            set({
              vendor: v,
              // A new person: their own terms and nothing paid yet.
              before_pct: "",
              paid_now: "",
            })
          }
          onVendorCreated={onVendorCreated}
        />
        <p className="text-xs text-[var(--text-muted)]">
          Vendors, drivers, loaders… anyone you pay. Saved under Vendors.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-2">
          <label className={label}>
            Amount <span className="text-rose-500">*</span>
          </label>
          <input
            required
            type="number"
            step="0.01"
            min="0"
            value={value.amount}
            onChange={(e) => set({ amount: e.target.value })}
            className={`${field} font-bold`}
          />
        </div>
        <div className="space-y-2">
          <label className={label}>
            Date <span className="text-rose-500">*</span>
          </label>
          <input
            required
            type="date"
            value={value.date}
            onChange={(e) => set({ date: e.target.value })}
            className={field}
          />
          {value.date && (
            <p className="text-xs text-[var(--text-muted)]">
              Counts in {monthName(value.date)}
            </p>
          )}
        </div>
      </div>
      {farOff && (
        <div className="flex items-start justify-between gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700">
          <span className="flex gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            This date is more than 60 days from the project's dates.
          </span>
          <button
            type="button"
            onClick={() => set({ date: projectDate })}
            className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold shrink-0"
          >
            Use the project's date
          </button>
        </div>
      )}

      {showSplit && (
        <div className="p-4 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <CreditCard className="w-3.5 h-3.5 text-brand-primary" />
              Vendor Payment Terms
            </span>
            <button
              type="button"
              onClick={() => setChangingSplit(!changingSplit)}
              className="text-xs font-bold text-brand-primary hover:underline"
            >
              {changingSplit ? "Done" : "Change"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 bg-[var(--bg-surface)] rounded-xl border border-[var(--border-soft)]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Before Event
                </span>
                <span className="text-[10px] font-bold text-brand-primary bg-brand-primary/10 px-1.5 py-0.5 rounded">
                  {Math.round(beforePct * 100) / 100}%
                </span>
              </div>
              <p className="text-base font-bold text-[var(--text-main)] mt-1">
                {money(beforeAmt)}
              </p>
            </div>
            <div className="p-3 bg-[var(--bg-surface)] rounded-xl border border-[var(--border-soft)]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  After Event
                </span>
                <span className="text-[10px] font-bold text-emerald-600 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                  {Math.round((100 - beforePct) * 100) / 100}%
                </span>
              </div>
              <p className="text-base font-bold text-[var(--text-main)] mt-1">
                {money(afterAmt)}
              </p>
            </div>
          </div>
          {changingSplit && (
            <div className="space-y-2">
              <div className="flex gap-2">
                {(["pct", "amount"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setSplitBy(k)}
                    className={`px-3 py-1.5 rounded-full border text-xs font-semibold ${
                      splitBy === k
                        ? "bg-brand-primary border-brand-primary text-white"
                        : "border-[var(--border-soft)] text-[var(--text-muted)]"
                    }`}
                  >
                    {k === "pct" ? "Percentage" : "Amount"}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min="0"
                max={splitBy === "pct" ? 100 : amount || undefined}
                step="0.01"
                value={
                  splitBy === "pct"
                    ? Math.round(beforePct * 100) / 100
                    : beforeAmt || ""
                }
                onChange={(e) => {
                  const n = Number(e.target.value);
                  const pct =
                    splitBy === "pct" ? n : amount > 0 ? (n / amount) * 100 : 0;
                  set({
                    before_pct: String(
                      Math.round(Math.max(0, Math.min(100, pct)) * 10000) /
                        10000,
                    ),
                  });
                }}
                placeholder={
                  splitBy === "pct" ? "% before the event" : "Amount before"
                }
                className={field}
              />
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>Only for this expense.</span>
                {value.before_pct !== "" && (
                  <button
                    type="button"
                    onClick={() => set({ before_pct: "" })}
                    className="font-bold text-brand-primary"
                  >
                    Use {vendor?.business_name || "the vendor"}'s terms
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <FundingPicker
        value={{
          funding_source: value.funding_source,
          creditor: value.creditor,
          pay_by: value.pay_by,
        }}
        onChange={(f) => set(f as Partial<ExpenseFormValues>)}
        locked={locked}
        vendorName={value.vendor ? vendor?.business_name || "" : null}
      />

      {canPartPay && (
        <div className="space-y-2">
          <label className={label}>Paid now</label>
          <div className="flex gap-2">
            <input
              type="number"
              min="0"
              step="0.01"
              max={amount || undefined}
              value={value.paid_now === "" ? value.amount : value.paid_now}
              onChange={(e) => set({ paid_now: e.target.value })}
              className={field}
            />
            {showSplit && beforeAmt > 0 && beforeAmt < amount && (
              <button
                type="button"
                onClick={() => set({ paid_now: String(beforeAmt) })}
                className="px-3 rounded-xl border border-[var(--border-soft)] text-xs font-bold text-brand-primary shrink-0"
              >
                Before-event part
              </button>
            )}
          </div>
          {stillOwed > 0 && (
            <p className="text-xs font-bold text-amber-600">
              {money(stillOwed)} still owed to {vendor?.business_name || "them"}
              . It goes to Payables.
            </p>
          )}
        </div>
      )}

      {value.funding_source !== "on_credit" && (
        <ExpenseProof
          target={proof.target}
          objectId={proof.objectId}
          pending={proof.pending}
          onPendingChange={proof.onPendingChange}
        />
      )}

      <div className="space-y-2">
        <label className={label}>Description</label>
        <textarea
          rows={2}
          value={value.description}
          onChange={(e) => set({ description: e.target.value })}
          className={`${field} resize-none`}
        />
      </div>
    </div>
  );
}
