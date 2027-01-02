import { useEffect, useState } from "react";
import { MessageCircle, AlertTriangle, Clock } from "lucide-react";
import { BookingService } from "../api";
import { apiErrorMessage } from "../utils";

/** What each status is called on screen. */
export const STATUS_LABELS: Record<string, string> = {
  request: "Request",
  accepted: "Accepted",
  reserved: "Reserved",
  confirmed: "Booked",
  picked_up: "Picked up",
  returned: "Returned",
  returned_incomplete: "Return incomplete",
  declined: "Declined",
  expired: "Expired",
  cancelled: "Cancelled",
};

const WHAT_NEXT: Record<string, string> = {
  request:
    "A customer asked for this. Accept it to hold the items, or decline.",
  accepted:
    "You said yes. The items are held while the customer agrees on their page.",
  reserved:
    "The customer agreed and the invoice is issued. It's booked once the deposit is in.",
  confirmed: "Booked.",
  declined: "You declined this request.",
  expired: "Nobody answered in time. The items aren't held.",
  cancelled: "This booking was cancelled.",
};

type Notify = (message: string, kind: "success" | "error" | "warning") => void;

/**
 * The owner's steps for a store request (backend/inventory/store_flow.py):
 * accept or decline, send the WhatsApp message, give more time or release
 * when the deposit is late, and settle a late cancellation.
 */
export function StoreRequestPanel({
  booking,
  currencySymbol,
  onChanged,
  notify,
}: {
  booking: any;
  currencySymbol: string;
  onChanged: (b: any) => void;
  notify: Notify;
}) {
  const [busy, setBusy] = useState("");
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [costs, setCosts] = useState([{ label: "", amount: "" }]);
  // The list leaves out the clash checks (they're slow): load them for the
  // booking that's open.
  const [detailFlow, setDetailFlow] = useState<any>(null);
  useEffect(() => {
    let live = true;
    setDetailFlow(null);
    BookingService.get(booking.booking_id)
      .then((r) => live && setDetailFlow(r.data.flow))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [booking.booking_id, booking.status, booking.updated_at]);
  const flow = { ...(booking.flow || {}), ...(detailFlow || {}) };
  const status = booking.status;
  const money = (v: any) =>
    `${currencySymbol}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const when = (v?: string) =>
    v
      ? new Date(v).toLocaleString(undefined, {
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "numeric",
          minute: "2-digit",
        })
      : "";

  const run = async (name: string, call: () => Promise<any>, done: string) => {
    if (busy) return;
    setBusy(name);
    try {
      const res = await call();
      onChanged(res.data);
      notify(done, "success");
      setDeclining(false);
    } catch (e) {
      notify(
        apiErrorMessage(e, "That didn't work. Please try again."),
        "error",
      );
    } finally {
      setBusy("");
    }
  };

  const openWhatsApp = async () => {
    try {
      const res = await BookingService.whatsapp(booking.booking_id);
      if (!res.data.has_phone) {
        notify("This customer gave no phone number.", "warning");
        return;
      }
      window.open(res.data.url, "_blank", "noopener");
    } catch (e) {
      notify(apiErrorMessage(e, "Couldn't open WhatsApp."), "error");
    }
  };

  const canAccept =
    status === "request" ||
    (status === "expired" &&
      flow.late_reply_possible &&
      booking.expired_from === "request");
  const btn =
    "px-4 py-2.5 rounded-xl text-sm font-bold disabled:opacity-40 transition-opacity";

  return (
    <section
      aria-label="Store request"
      className="rounded-2xl border border-sky-200 bg-sky-50/60 dark:bg-sky-500/5 p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-sky-700">
            Store request · {STATUS_LABELS[status] || status}
          </p>
          <p className="text-sm text-[var(--text-main)] mt-1">
            {WHAT_NEXT[status]}
          </p>
          {booking.respond_by && ["request", "accepted"].includes(status) && (
            <p className="text-xs text-[var(--text-muted)] mt-1 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              {booking.waiting_on === "owner"
                ? "Reply by"
                : "Customer agrees by"}{" "}
              {when(booking.respond_by)}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={openWhatsApp}
          className={`${btn} inline-flex items-center gap-1.5 bg-emerald-600 text-white`}
        >
          <MessageCircle className="w-4 h-4" /> Send on WhatsApp
        </button>
      </div>

      {!flow.customer_has_email && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
          This customer gave no email, so they won't get updates by email. Send
          them the WhatsApp message after each step.
        </p>
      )}

      {flow.clashes?.length > 0 && (
        <div className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-2.5 flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <div>
            <p className="font-bold">Some items are taken on these dates:</p>
            <ul className="list-disc pl-4">
              {flow.clashes.map((c: string) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <p className="mt-1">
              Change the dates, items or quantity, then accept.
            </p>
          </div>
        </div>
      )}
      {flow.other_requests?.length > 0 && (
        <p className="text-xs text-[var(--text-muted)]">
          Other requests want the same items on these dates:{" "}
          {flow.other_requests.map((id: number) => `#${id}`).join(", ")}. The
          first one you accept holds them.
        </p>
      )}

      {canAccept && !declining && (
        <div className="space-y-2">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note for the customer (optional)"
            className="w-full text-sm border border-[var(--border-soft)] rounded-lg p-2.5 bg-[var(--bg-surface)] text-[var(--text-main)]"
          />
          <div className="flex flex-wrap gap-2">
            <button
              disabled={!!busy || flow.clashes?.length > 0}
              onClick={() =>
                run(
                  "accept",
                  () => BookingService.accept(booking.booking_id, note),
                  "Accepted. The customer has been asked to agree.",
                )
              }
              className={`${btn} bg-brand-primary text-[var(--text-on-brand)]`}
            >
              {busy === "accept"
                ? "Accepting…"
                : status === "expired"
                  ? "Accept late"
                  : "Accept"}
            </button>
            <button
              disabled={!!busy}
              onClick={() => setDeclining(true)}
              className={`${btn} border border-[var(--border-soft)] text-[var(--text-main)]`}
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {declining && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-[var(--text-main)]">
            Why can't you take it?
          </p>
          <div className="flex flex-wrap gap-2">
            {(flow.decline_reasons || []).map((r: string) => (
              <button
                key={r}
                onClick={() => setReason(r === "Other" ? "" : r)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
                  reason === r
                    ? "bg-brand-primary text-[var(--text-on-brand)] border-transparent"
                    : "border-[var(--border-soft)] text-[var(--text-main)]"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="The customer sees this reason"
            className="w-full text-sm border border-[var(--border-soft)] rounded-lg p-2.5 bg-[var(--bg-surface)] text-[var(--text-main)]"
          />
          <div className="flex gap-2">
            <button
              disabled={!reason.trim() || !!busy}
              onClick={() =>
                run(
                  "decline",
                  () => BookingService.decline(booking.booking_id, reason),
                  "Declined. The customer has been told.",
                )
              }
              className={`${btn} bg-rose-600 text-white`}
            >
              {busy === "decline" ? "Declining…" : "Decline request"}
            </button>
            <button
              onClick={() => setDeclining(false)}
              className={`${btn} border border-[var(--border-soft)] text-[var(--text-main)]`}
            >
              Back
            </button>
          </div>
        </div>
      )}

      {status === "reserved" && (
        <div className="text-sm space-y-2">
          <p className="text-[var(--text-main)]">
            Deposit {money(booking.deposit_due)}, due by{" "}
            {when(booking.deposit_due_by)}.
          </p>
          {flow.unfinished_payment && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
              The customer started paying online but didn't finish.
            </p>
          )}
          {flow.deposit_overdue && (
            <div className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
              <p className="font-bold">Deposit overdue</p>
              <p>
                Give the customer more time, or release the items. Nothing is
                cancelled on its own.
              </p>
              <div className="flex gap-2 mt-2">
                <button
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "more",
                      () => BookingService.moreTime(booking.booking_id),
                      "The customer has 24 more hours.",
                    )
                  }
                  className={`${btn} bg-brand-primary text-[var(--text-on-brand)]`}
                >
                  Give more time
                </button>
                <button
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "release",
                      () => BookingService.release(booking.booking_id),
                      "Released. The items are free again.",
                    )
                  }
                  className={`${btn} border border-rose-300 text-rose-700`}
                >
                  Release
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {status === "cancelled" && (
        <div className="text-sm space-y-2 text-[var(--text-main)]">
          <p>
            Cancelled by{" "}
            {booking.cancelled_by === "customer" ? "the customer" : "you"}
            {booking.cancel_reason ? `: ${booking.cancel_reason}` : ""}.
          </p>
          {(booking.cancellation_costs || []).length > 0 &&
            booking.refund_state !== "settling" && (
              <div className="rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)] p-3 space-y-1">
                <p className="font-bold">Settled</p>
                <ul className="text-xs list-disc pl-4">
                  {booking.cancellation_costs.map((c: any, i: number) => (
                    <li key={i}>
                      {c.label}: {money(c.amount)}
                    </li>
                  ))}
                </ul>
                <p>
                  Kept:{" "}
                  <span className="font-bold">
                    {money(
                      Math.max(
                        0,
                        Number(booking.amount_paid || 0) -
                          Number(booking.refund_due || 0),
                      ),
                    )}
                  </span>{" "}
                  · Refunded: {money(booking.refund_due || 0)}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  What's kept can't be more than the deposit (
                  {money(booking.deposit_due)}).
                </p>
              </div>
            )}
          {booking.refund_state === "due" && (
            <div className="flex items-center gap-2 flex-wrap">
              <p className="font-bold">
                Refund due: {money(booking.refund_due)}
              </p>
              <button
                disabled={!!busy}
                onClick={() =>
                  run(
                    "refund",
                    () => BookingService.refundPaid(booking.booking_id),
                    "Marked as refunded.",
                  )
                }
                className={`${btn} border border-[var(--border-soft)]`}
              >
                I've paid the refund
              </button>
            </div>
          )}
          {booking.refund_state === "paid" && (
            <p className="font-bold">
              Refund paid: {money(booking.refund_due)}
            </p>
          )}
          {booking.refund_state === "settling" && (
            <div className="space-y-2">
              <p className="font-bold">Settle cancellation</p>
              <p className="text-xs text-[var(--text-muted)]">
                List what this late cancellation really cost you. You can keep
                that, never more than the deposit ({money(booking.deposit_due)}
                ). The rest is refunded. If you don't settle by{" "}
                {when(booking.settle_by)}, the customer is shown a full refund.
              </p>
              {costs.map((c, i) => (
                <div key={i} className="flex gap-2">
                  <input
                    value={c.label}
                    onChange={(e) =>
                      setCosts(
                        costs.map((x, j) =>
                          j === i ? { ...x, label: e.target.value } : x,
                        ),
                      )
                    }
                    placeholder="e.g. Van booked for delivery"
                    className="flex-1 text-sm border border-[var(--border-soft)] rounded-lg p-2 bg-[var(--bg-surface)]"
                  />
                  <input
                    value={c.amount}
                    inputMode="decimal"
                    onChange={(e) =>
                      setCosts(
                        costs.map((x, j) =>
                          j === i ? { ...x, amount: e.target.value } : x,
                        ),
                      )
                    }
                    placeholder="Amount"
                    className="w-28 text-sm border border-[var(--border-soft)] rounded-lg p-2 bg-[var(--bg-surface)]"
                  />
                </div>
              ))}
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    setCosts([...costs, { label: "", amount: "" }])
                  }
                  className={`${btn} border border-[var(--border-soft)]`}
                >
                  Add a cost
                </button>
                <button
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "settle",
                      () =>
                        BookingService.settle(
                          booking.booking_id,
                          costs.filter((c) => c.label.trim() || c.amount),
                        ),
                      "Settled. The customer can see the refund.",
                    )
                  }
                  className={`${btn} bg-brand-primary text-[var(--text-on-brand)]`}
                >
                  Save and show the refund
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
