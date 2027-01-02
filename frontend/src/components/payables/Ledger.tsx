import { CheckCircle2, ExternalLink, Paperclip, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/src/utils";
import { RevenueDisplay } from "../RevenueDisplay";
import type { DebtRow, RepaymentRecord } from "../../types";

export const fmtMoney = (sym: string, v: string | number | null | undefined) =>
  `${sym}${Number(v || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/** An amount that respects "hide revenue", without its own eye toggle on
 * every figure (the toggle lives in one place, not on each number). */
export function Money({ sym, value }: { sym: string; value: any }) {
  return (
    <RevenueDisplay
      amount={fmtMoney(sym, value)}
      hideToggle
      className="inline-flex"
    />
  );
}

/** 2026-12-22 -> 22 Dec 2026 */
export const niceDate = (v?: string | null) =>
  v
    ? new Date(`${v.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

export function BalanceCards({
  sym,
  owed,
  repaid,
  outstanding,
  pending,
}: {
  sym: string;
  owed: string;
  repaid: string;
  outstanding: string;
  pending: string;
}) {
  const total = Number(owed) || 0;
  const pct = total > 0 ? Math.min(100, (Number(repaid) / total) * 100) : 0;
  const settled = total > 0 && Number(outstanding) <= 0;
  return (
    <div className="p-4 rounded-2xl bg-[var(--bg-app)] border border-[var(--border-soft)] space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-[var(--text-muted)]">
            {settled ? "All paid back" : "Still owed"}
          </p>
          <p
            className={cn(
              "text-3xl font-black",
              settled ? "text-emerald-600" : "text-rose-600",
            )}
          >
            <Money sym={sym} value={settled ? owed : outstanding} />
          </p>
        </div>
        {Number(pending) > 0 && (
          <span className="px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-700 text-xs font-bold">
            + {fmtMoney(sym, pending)} awaiting approval
          </span>
        )}
      </div>
      {total > 0 && (
        <div className="space-y-1.5">
          <div className="h-2 rounded-full bg-[var(--border-soft)] overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            <span className="font-bold text-emerald-600">
              <Money sym={sym} value={repaid} />
            </span>{" "}
            repaid of <Money sym={sym} value={owed} />
          </p>
        </div>
      )}
    </div>
  );
}

const STATUS: Record<string, { text: string; tone: string }> = {
  pending: {
    text: "Awaiting approval",
    tone: "bg-amber-500/10 text-amber-700",
  },
  rejected: { text: "Rejected", tone: "bg-rose-500/10 text-rose-600" },
  open: { text: "Open", tone: "bg-sky-500/10 text-sky-700" },
  part_paid: { text: "Part paid", tone: "bg-amber-500/10 text-amber-700" },
  closed: { text: "Closed", tone: "bg-emerald-500/10 text-emerald-700" },
};

export function DebtStatusBadge({
  status,
  closedOn,
  note,
}: {
  status: string;
  closedOn?: string | null;
  note?: string | null;
}) {
  const s = STATUS[status];
  if (!s) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold",
        s.tone,
      )}
    >
      {status === "closed" && <CheckCircle2 className="w-3 h-3" />}
      {s.text}
      {status === "closed" && closedOn ? ` ${niceDate(closedOn)}` : ""}
      {note ? `: ${note}` : ""}
    </span>
  );
}

/** Where the expense behind a debt lives: its project, or General expenses. */
export function expenseLink(d: DebtRow) {
  if (d.kind === "event" && d.event_id)
    return `/events/${d.event_id}?expense=${d.expense_id}`;
  if (d.kind === "general") return `/general-expenses?expense=${d.expense_id}`;
  return null;
}

/** "Project: name" or "General expense", linking to the expense. */
export function ExpenseSource({ d }: { d: DebtRow }) {
  const to = expenseLink(d);
  if (!to) return null;
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-primary hover:underline"
      title="Open the expense"
    >
      {d.kind === "event"
        ? `Project: ${d.event_name || "project"}`
        : "General expense"}
      <ExternalLink className="w-3 h-3" />
    </Link>
  );
}

function debtSubtitle(d: DebtRow) {
  if (d.kind === "received")
    return `Money received${d.reference ? ` · ref ${d.reference}` : ""}`;
  return `${d.event_name ? d.event_name : "General expense"}${
    d.funding_source === "on_credit" ? " · on credit" : ""
  }`;
}

export function DebtList({
  sym,
  debts,
  onProof,
  onDelete,
  onOpen,
}: {
  sym: string;
  debts: DebtRow[];
  /** Proof for a money-received row. */
  onProof?: (d: DebtRow) => void;
  /** Remove a money-received row (only while nothing is repaid). */
  onDelete?: (d: DebtRow) => void;
  /** Open one debt: its payments and receipts, and pay what's left. */
  onOpen?: (d: DebtRow) => void;
}) {
  if (!debts.length)
    return (
      <p className="text-sm text-[var(--text-muted)]">Nothing recorded yet.</p>
    );
  return (
    <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-soft)] rounded-2xl overflow-hidden">
      {debts.map((d) => {
        const closed = d.status === "closed";
        const received = d.kind === "received";
        return (
          <div
            key={`${d.kind}:${d.expense_id}`}
            className={cn(
              "p-3 flex items-start justify-between gap-3 bg-[var(--bg-surface)]",
              closed && "opacity-70",
            )}
          >
            <div className="min-w-0">
              <p className="text-sm font-bold text-[var(--text-main)] truncate">
                {d.name}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {niceDate(d.date)} ·{" "}
                {d.kind === "received"
                  ? debtSubtitle(d)
                  : d.funding_source === "on_credit"
                    ? "On credit"
                    : "Paid by someone else"}
              </p>
              <ExpenseSource d={d} />
              {!closed && d.pay_by && (
                <p
                  className={cn(
                    "text-[11px] font-bold",
                    (d.days_late || 0) > 0
                      ? "text-rose-600"
                      : "text-[var(--text-muted)]",
                  )}
                >
                  {(d.days_late || 0) > 0
                    ? `${d.days_late} day${
                        d.days_late === 1 ? "" : "s"
                      } late · was due ${niceDate(d.pay_by)}`
                    : `Pay by ${niceDate(d.pay_by)}`}
                </p>
              )}
              {!closed && d.schedule && (
                <div className="mt-1 space-y-0.5">
                  {d.schedule.map((s) => (
                    <p
                      key={s.label}
                      className={cn(
                        "text-[11px]",
                        Number(s.outstanding) > 0
                          ? "text-[var(--text-main)]"
                          : "text-[var(--text-muted)] line-through",
                      )}
                    >
                      {s.label}: {fmtMoney(sym, s.amount)}
                      {s.due && ` · by ${niceDate(s.due)}`}
                    </p>
                  ))}
                </div>
              )}
              <div className="mt-1 flex items-center gap-1">
                <DebtStatusBadge
                  status={d.status}
                  closedOn={d.closed_on}
                  note={d.review_note}
                />
                {received && onProof && (
                  <button
                    type="button"
                    onClick={() => onProof(d)}
                    className="p-1 text-[var(--text-muted)] hover:text-brand-primary"
                    title="Proof the money came in"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                  </button>
                )}
                {received && onDelete && Number(d.repaid) <= 0 && (
                  <button
                    type="button"
                    onClick={() => onDelete(d)}
                    className="p-1 text-[var(--text-muted)] hover:text-rose-500"
                    title="Remove this record"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            <div className="text-right shrink-0 text-sm">
              <p className="font-bold text-[var(--text-main)]">
                <Money sym={sym} value={d.amount} />
              </p>
              {d.claim_status === "approved" &&
                (closed ? (
                  <p className="text-[11px] font-bold text-emerald-600">
                    Fully repaid
                  </p>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {Number(d.repaid) > 0 &&
                      `${fmtMoney(sym, d.repaid)} repaid · `}
                    {fmtMoney(sym, d.outstanding)} left
                  </p>
                ))}
              {onOpen && d.claim_status === "approved" && (
                <button
                  type="button"
                  onClick={() => onOpen(d)}
                  className={cn(
                    "mt-2 px-3 h-8 rounded-lg text-xs font-bold transition-colors",
                    closed
                      ? "border border-[var(--border-soft)] text-[var(--text-muted)] hover:text-[var(--text-main)]"
                      : "bg-brand-primary text-brand-accent hover:opacity-90",
                  )}
                >
                  {closed ? "View payments" : "Pay"}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function RepaymentList({
  sym,
  repayments,
  onProof,
  onUndo,
}: {
  sym: string;
  repayments: RepaymentRecord[];
  onProof?: (r: RepaymentRecord) => void;
  onUndo?: (r: RepaymentRecord) => void;
}) {
  if (!repayments.length)
    return (
      <p className="text-sm text-[var(--text-muted)]">No repayments yet.</p>
    );
  return (
    <div className="space-y-2">
      {repayments.map((r) => (
        <div
          key={r.repayment_id}
          className="p-3 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)]"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-black text-emerald-600">
                <Money sym={sym} value={r.amount} />
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {niceDate(r.date)}
                {r.bank_account_name ? ` · from ${r.bank_account_name}` : ""}
                {r.reference ? ` · ref ${r.reference}` : ""}
                {r.recorded_by_name ? ` · by ${r.recorded_by_name}` : ""}
              </p>
            </div>
            <div className="flex gap-1 shrink-0">
              {onProof && (
                <button
                  type="button"
                  onClick={() => onProof(r)}
                  className="p-2 text-[var(--text-muted)] hover:text-brand-primary"
                  title="Proof of payment"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
              )}
              {onUndo && (
                <button
                  type="button"
                  onClick={() => onUndo(r)}
                  className="p-2 text-[var(--text-muted)] hover:text-rose-500"
                  title="Remove this repayment"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <ul className="mt-2 space-y-0.5">
            {r.allocations.map((a) => (
              <li
                key={a.allocation_id}
                className="flex justify-between text-xs text-[var(--text-muted)]"
              >
                <span className="truncate">{a.expense_name}</span>
                <span>{fmtMoney(sym, a.amount)}</span>
              </li>
            ))}
          </ul>
          {r.note && (
            <p className="mt-1 text-xs italic text-[var(--text-muted)]">
              “{r.note}”
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
