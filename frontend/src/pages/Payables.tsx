import { useEffect, useState } from "react";
import { ListLoading, LoadFailed } from "../components/Loading";
import { Check, CheckCircle2, HandCoins, PiggyBank, X } from "lucide-react";
import { AuthService, PayablesService, PROOF_MAX_BYTES } from "@/src/api";
import { cn } from "@/src/utils";
import { useNotification } from "../context/NotificationContext";
import { AttachmentsModal } from "../components/AttachmentsPanel";
import { apiError } from "../components/payables/FundingPicker";
import { RepaymentForm } from "../components/payables/RepaymentForm";
import { MoneyReceivedForm } from "../components/payables/MoneyReceivedForm";
import { PayDebtModal } from "../components/payables/PayDebtModal";
import {
  BalanceCards,
  DebtList,
  ExpenseSource,
  Money,
  RepaymentList,
} from "../components/payables/Ledger";
import type {
  CreditorBalance,
  CreditorLedger,
  DebtRow,
  RepaymentRecord,
} from "../types";

const KIND_LABEL: Record<string, string> = {
  member: "Team member",
  vendor: "Vendor",
  other: "Outside person",
};

/**
 * What the company owes: totals and aging, claims waiting for approval,
 * everyone owed, and each person's ledger with "Record repayment".
 */
export function Payables() {
  const sym = localStorage.getItem("currencySymbol") || "$";
  const { showNotification, showConfirm } = useNotification();
  const [me, setMe] = useState<any>(null);
  const [summary, setSummary] = useState<any>(null);
  const [claims, setClaims] = useState<DebtRow[]>([]);
  const [creditors, setCreditors] = useState<CreditorBalance[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [receiving, setReceiving] = useState(false);
  // Until the first answer, don't claim nobody is owed (issue 23).
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = async () => {
    setLoadFailed(false);
    try {
      const [s, c, cl] = await Promise.all([
        PayablesService.summary(),
        PayablesService.creditors({ owing: !showAll }),
        PayablesService.claims("pending"),
      ]);
      setSummary(s.data);
      setCreditors(c.data);
      setClaims(cl.data);
      setLoaded(true);
    } catch (err: any) {
      if (err?.response?.status === 403) setForbidden(true);
      else {
        setLoadFailed(true);
        showNotification(apiError(err), "error");
      }
    }
  };

  useEffect(() => {
    AuthService.getMe()
      .then((r) => setMe(r.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [showAll]);

  if (forbidden) {
    return (
      <div className="p-8 text-center text-[var(--text-muted)]">
        You don't have access to company payables.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Payables
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            What the company owes outside people, for expenses they paid, goods
            bought on credit and money they lent it, and what has been paid
            back.
          </p>
        </div>
        {!receiving && (
          <button
            type="button"
            onClick={() => setReceiving(true)}
            className="flex items-center justify-center gap-2 px-4 h-11 rounded-xl border border-emerald-500/40 text-emerald-700 text-xs font-black uppercase tracking-widest shrink-0"
          >
            <PiggyBank className="w-4 h-4" /> Record money received
          </button>
        )}
      </div>

      {receiving && (
        <MoneyReceivedForm
          onCancel={() => setReceiving(false)}
          onDone={() => {
            setReceiving(false);
            showNotification(
              "Recorded. It shows as owed until it is repaid.",
              "success",
            );
            load();
          }}
        />
      )}

      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat
            label="Total owed"
            value={<Money sym={sym} value={summary.total_owed} />}
            hint="Everything ever owed = repaid + still owed"
          />
          <Stat
            label="Total repaid"
            value={<Money sym={sym} value={summary.total_repaid} />}
            tone="text-emerald-600"
            hint="All repayments to date"
          />
          <Stat
            label="Still owed"
            value={<Money sym={sym} value={summary.outstanding} />}
            danger={Number(summary.outstanding) > 0}
            hint={
              <span className="block space-y-0.5">
                {(
                  [
                    ["Paid by others", summary.owed_to_people],
                    ["Bought on credit", summary.owed_to_vendors],
                    ["Money received", summary.owed_for_money_received],
                  ] as const
                ).map(([label, v]) => (
                  <span key={label} className="flex justify-between gap-2">
                    <span>{label}</span>
                    <span className="font-bold">
                      <Money sym={sym} value={v} />
                    </span>
                  </span>
                ))}
              </span>
            }
          />
          <Stat
            label="Repaid this month"
            value={<Money sym={sym} value={summary.repaid_this_month} />}
            tone="text-emerald-600"
          />
        </div>
      )}

      {summary &&
        (Number(summary.late_count) > 0 ||
          Number(summary.due_soon_count) > 0) && (
          <div className="flex flex-wrap gap-2">
            {Number(summary.late_count) > 0 && (
              <span className="px-3 py-2 rounded-xl bg-rose-500/10 text-rose-600 text-xs font-bold">
                {summary.late_count} late ·{" "}
                <Money sym={sym} value={summary.late_amount} />
              </span>
            )}
            {Number(summary.due_soon_count) > 0 && (
              <span className="px-3 py-2 rounded-xl bg-amber-500/10 text-amber-600 text-xs font-bold">
                {summary.due_soon_count} due in the next 7 days ·{" "}
                <Money sym={sym} value={summary.due_soon_amount} />
              </span>
            )}
          </div>
        )}

      {summary && Number(summary.outstanding) > 0 && (
        <section className="p-4 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)]">
          <p className="text-xs font-black uppercase tracking-widest text-[var(--text-muted)] mb-3">
            How long it's been owed (days)
          </p>
          <div className="grid grid-cols-4 gap-2">
            {summary.aging.map((a: any, i: number) => (
              <div key={a.bucket} className="text-center">
                <p
                  className={cn(
                    "text-sm font-black",
                    i === 3 && Number(a.amount) > 0
                      ? "text-rose-600"
                      : "text-[var(--text-main)]",
                  )}
                >
                  <Money sym={sym} value={a.amount} />
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {a.bucket}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {claims.length > 0 && (
        <ClaimsQueue sym={sym} claims={claims} onChanged={load} />
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-[var(--text-main)]">
            {showAll ? "Everyone" : "Who the company owes"}
          </h2>
          <button
            type="button"
            onClick={() => setShowAll(!showAll)}
            className="text-xs font-bold text-brand-primary"
          >
            {showAll ? "Only those owed" : "Show everyone"}
          </button>
        </div>
        {!loaded ? (
          loadFailed ? (
            <LoadFailed what="who the company owes" onRetry={load} />
          ) : (
            <ListLoading what="who the company owes" rows={3} />
          )
        ) : creditors.length === 0 ? (
          <div className="p-8 text-center rounded-2xl border border-dashed border-[var(--border-soft)] text-sm text-[var(--text-muted)]">
            <HandCoins className="w-8 h-8 mx-auto mb-2 opacity-50" />
            The company doesn't owe anyone right now. When an expense is paid
            with someone else's money or bought on credit, or someone lends the
            company money, it shows here.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-soft)] rounded-2xl overflow-hidden">
            {creditors.map((c) => (
              <button
                key={c.creditor_id}
                type="button"
                onClick={() => setOpenId(c.creditor_id)}
                className="w-full p-4 flex items-center justify-between gap-3 bg-[var(--bg-surface)] hover:bg-[var(--bg-app)] text-left"
              >
                <div className="min-w-0">
                  <p className="font-bold text-[var(--text-main)] truncate">
                    {c.display_name}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {KIND_LABEL[c.kind]}
                    {Number(c.pending) > 0 &&
                      ` · ${sym}${Number(
                        c.pending,
                      ).toLocaleString()} awaiting approval`}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  {c.settled ? (
                    <p className="flex items-center justify-end gap-1 font-black text-emerald-600">
                      <CheckCircle2 className="w-4 h-4" /> Settled
                    </p>
                  ) : (
                    <p className="font-black text-rose-600">
                      <Money sym={sym} value={c.outstanding} />
                    </p>
                  )}
                  <p className="text-[11px] text-[var(--text-muted)]">
                    repaid <Money sym={sym} value={c.repaid} />
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {openId !== null && (
        <CreditorDrawer
          id={openId}
          sym={sym}
          isAdmin={me?.role === "admin" || me?.is_superuser}
          onClose={() => setOpenId(null)}
          onChanged={load}
          showConfirm={showConfirm}
          showNotification={showNotification}
        />
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  tone = "text-[var(--text-main)]",
  danger,
  hint,
}: {
  label: string;
  value: any;
  tone?: string;
  /** Money the company still owes: shown in red. */
  danger?: boolean;
  hint?: any;
}) {
  return (
    <div
      className={cn(
        "p-4 rounded-2xl border",
        danger
          ? "bg-rose-500/10 border-rose-500/30"
          : "bg-[var(--bg-surface)] border-[var(--border-soft)]",
      )}
    >
      <p
        className={cn(
          "text-[10px] font-black uppercase tracking-widest",
          danger ? "text-rose-600" : "text-[var(--text-muted)]",
        )}
      >
        {label}
      </p>
      <p
        className={cn(
          "text-xl font-black mt-1",
          danger ? "text-rose-600" : tone,
        )}
      >
        {value}
      </p>
      {hint && (
        <div
          className={cn(
            "mt-2 text-[11px]",
            danger ? "text-rose-600/80" : "text-[var(--text-muted)]",
          )}
        >
          {hint}
        </div>
      )}
    </div>
  );
}

function ClaimsQueue({
  sym,
  claims,
  onChanged,
}: {
  sym: string;
  claims: DebtRow[];
  onChanged: () => void;
}) {
  const { showNotification } = useNotification();
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const review = async (d: DebtRow, decision: "approve" | "reject") => {
    setBusy(true);
    try {
      // Only expenses can be claims; money received is never pending.
      await PayablesService.reviewClaim(
        d.kind as "general" | "event",
        d.expense_id,
        decision,
        reason,
      );
      showNotification(
        decision === "approve" ? "Claim approved" : "Claim rejected",
        "success",
      );
      setRejecting(null);
      setReason("");
      onChanged();
    } catch (err) {
      showNotification(apiError(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3">
      <h2 className="font-bold text-[var(--text-main)]">
        Claims awaiting approval ({claims.length})
      </h2>
      <div className="divide-y divide-[var(--border-subtle)] border border-amber-500/30 rounded-2xl overflow-hidden">
        {claims.map((d) => {
          const k = `${d.kind}:${d.expense_id}`;
          return (
            <div key={k} className="p-4 bg-amber-500/5 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold text-[var(--text-main)] truncate">
                    {d.creditor_name} paid for {d.name}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {d.date}
                  </p>
                  <ExpenseSource d={d} />
                </div>
                <p className="font-black text-[var(--text-main)] shrink-0">
                  <Money sym={sym} value={d.amount} />
                </p>
              </div>
              {d.can_review ? (
                rejecting === k ? (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      autoFocus
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Why is it rejected?"
                      className="flex-1 h-10 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-rose-500"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setRejecting(null)}
                        className="px-3 h-10 text-xs font-bold text-[var(--text-muted)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy || !reason.trim()}
                        onClick={() => review(d, "reject")}
                        className="px-4 h-10 rounded-xl bg-rose-500 text-white text-xs font-black uppercase disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2 justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setRejecting(k);
                        setReason("");
                      }}
                      className="flex items-center gap-1 px-3 h-9 rounded-xl border border-rose-500/30 text-rose-600 text-xs font-bold"
                    >
                      <X className="w-3.5 h-3.5" /> Reject
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => review(d, "approve")}
                      className="flex items-center gap-1 px-4 h-9 rounded-xl bg-emerald-500 text-white text-xs font-black uppercase disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" /> Approve
                    </button>
                  </div>
                )
              ) : (
                <p className="text-[11px] text-[var(--text-muted)] text-right">
                  Another admin needs to review this.
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CreditorDrawer({
  id,
  sym,
  isAdmin,
  onClose,
  onChanged,
  showConfirm,
  showNotification,
}: {
  id: number;
  sym: string;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => void;
  showConfirm: any;
  showNotification: any;
}) {
  const [ledger, setLedger] = useState<CreditorLedger | null>(null);
  const [repaying, setRepaying] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [proofFor, setProofFor] = useState<RepaymentRecord | null>(null);
  const [receivedProof, setReceivedProof] = useState<DebtRow | null>(null);
  const [payDebt, setPayDebt] = useState<DebtRow | null>(null);

  const load = () =>
    PayablesService.creditor(id)
      .then((r) => setLedger(r.data))
      .catch((err) => showNotification(apiError(err), "error"));

  useEffect(() => {
    load();
  }, [id]);

  const undo = (r: RepaymentRecord) =>
    showConfirm({
      title: "Remove repayment",
      message: `Remove the ${sym}${Number(
        r.amount,
      ).toLocaleString()} repayment of ${
        r.date
      }? What it settled will be owed again.`,
      type: "danger",
      confirmText: "Remove",
      onConfirm: async () => {
        try {
          await PayablesService.deleteRepayment(r.repayment_id);
          showNotification("Repayment removed", "success");
          load();
          onChanged();
        } catch (err) {
          showNotification(apiError(err), "error");
        }
      },
    });

  const removeReceived = (d: DebtRow) =>
    showConfirm({
      title: "Remove money received",
      message: `Remove the ${sym}${Number(
        d.amount,
      ).toLocaleString()} received on ${d.date}? It will no longer be owed.`,
      type: "danger",
      confirmText: "Remove",
      onConfirm: async () => {
        try {
          await PayablesService.deleteMoneyReceived(d.expense_id);
          showNotification("Removed", "success");
          load();
          onChanged();
        } catch (err) {
          showNotification(apiError(err), "error");
        }
      },
    });

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-xl h-full overflow-y-auto bg-[var(--bg-surface)] border-l border-[var(--border-soft)] p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[var(--text-main)]">
              {ledger?.display_name || "…"}
            </h2>
            {ledger && (
              <p className="text-xs text-[var(--text-muted)]">
                {KIND_LABEL[ledger.kind]}
                {ledger.phone ? ` · ${ledger.phone}` : ""}
                {ledger.email ? ` · ${ledger.email}` : ""}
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

        {ledger && (
          <>
            <BalanceCards
              sym={sym}
              owed={ledger.owed}
              repaid={ledger.repaid}
              outstanding={ledger.outstanding}
              pending={ledger.pending}
            />

            {receiving ? (
              <MoneyReceivedForm
                creditor={ledger}
                onCancel={() => setReceiving(false)}
                onDone={() => {
                  setReceiving(false);
                  showNotification("Money received recorded", "success");
                  load();
                  onChanged();
                }}
              />
            ) : repaying ? (
              <RepaymentForm
                ledger={ledger}
                currencySymbol={sym}
                onCancel={() => setRepaying(false)}
                onDone={() => {
                  setRepaying(false);
                  showNotification("Repayment recorded", "success");
                  load();
                  onChanged();
                }}
              />
            ) : (
              <div className="flex flex-col sm:flex-row gap-2">
                {Number(ledger.outstanding) > 0 && (
                  <button
                    type="button"
                    onClick={() => setRepaying(true)}
                    className="w-full sm:flex-1 min-h-[2.75rem] py-2.5 px-4 rounded-xl bg-brand-primary text-brand-accent font-bold text-sm hover:opacity-90"
                  >
                    Record repayment
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReceiving(true)}
                  className="w-full sm:flex-1 min-h-[2.75rem] py-2.5 px-4 rounded-xl border border-[var(--border-soft)] text-[var(--text-main)] font-bold text-sm hover:border-brand-primary"
                  title="They lent or advanced the company money"
                >
                  Money received from them
                </button>
              </div>
            )}

            <section className="space-y-2">
              <h3 className="text-sm font-bold text-[var(--text-main)]">
                What the company owes them for
              </h3>
              <DebtList
                sym={sym}
                debts={ledger.debts}
                onProof={setReceivedProof}
                onDelete={removeReceived}
                onOpen={setPayDebt}
              />
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-bold text-[var(--text-main)]">
                Repayments
              </h3>
              <RepaymentList
                sym={sym}
                repayments={ledger.repayments}
                onProof={setProofFor}
                onUndo={isAdmin ? undo : undefined}
              />
            </section>
          </>
        )}
      </div>
      {proofFor && (
        <AttachmentsModal
          title="Proof of repayment"
          subtitle={`${sym}${Number(proofFor.amount).toLocaleString()} · ${
            proofFor.date
          }`}
          target="repayment"
          maxBytes={PROOF_MAX_BYTES}
          objectId={proofFor.repayment_id}
          kinds={[
            { value: "payment_receipt", label: "Transfer receipt" },
            { value: "other", label: "Other" },
          ]}
          onClose={() => setProofFor(null)}
        />
      )}
      {payDebt && (
        <PayDebtModal
          creditorId={id}
          kind={payDebt.kind}
          expenseId={payDebt.expense_id}
          currencySymbol={sym}
          onClose={() => setPayDebt(null)}
          onChanged={() => {
            load();
            onChanged();
          }}
        />
      )}
      {receivedProof && (
        <AttachmentsModal
          title="Proof of money received"
          subtitle={`${sym}${Number(receivedProof.amount).toLocaleString()} · ${
            receivedProof.date
          }`}
          target="money_received"
          maxBytes={PROOF_MAX_BYTES}
          objectId={receivedProof.expense_id}
          kinds={[
            { value: "payment_receipt", label: "Transfer receipt" },
            { value: "other", label: "Other" },
          ]}
          onClose={() => setReceivedProof(null)}
        />
      )}
    </div>
  );
}
