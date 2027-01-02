import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, PackageCheck, PackageOpen, Undo2 } from "lucide-react";
import { BookingService } from "../api";
import { useNotification } from "../context/NotificationContext";

const ENDED = ["cancelled", "declined", "expired"];

const when = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";

/**
 * One place to check a booking's items out and in (fix list 1): a button to
 * the Validator, when it went out and came back and by whom, anything
 * damaged or lost, and Undo for a check made by mistake.
 */
export function BookingHandoverPanel({
  booking,
  onChanged,
}: {
  booking: any;
  onChanged: (b: any) => void;
}) {
  const navigate = useNavigate();
  const { showNotification, showConfirm } = useNotification();
  const [busy, setBusy] = useState(false);
  const h = booking?.handover || {};
  const booked = Number(h.booked || 0);
  const out = Number(h.out || 0);
  const back = Number(h.back || 0);
  const stillOut = Math.max(0, out - back);
  const ended = ENDED.includes(booking?.status);
  const canCheckOut = !ended && out < booked && booking?.status !== "request";
  const canCheckIn = stillOut > 0;

  const go = () => navigate(`/validation/${booking.booking_id}`);

  const runUndo = async () => {
    setBusy(true);
    try {
      const res = await BookingService.undoHandover(booking.booking_id);
      showNotification(res.data.message, "success");
      onChanged(res.data.booking);
    } catch (e: any) {
      showNotification(
        e?.response?.data?.error || "That couldn't be undone.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  const undo = () => {
    const isOut = h.last_action === "check_out";
    showConfirm({
      title: `Undo the last ${isOut ? "check out" : "check in"}?`,
      message: isOut
        ? "The items go back into stock as if they never left."
        : "The items count as still out with the client, and any damaged or lost count is taken back.",
      confirmText: "Undo",
      onConfirm: runUndo,
    });
  };

  if (!booked && !out) return null;

  return (
    <div className="p-3 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)] space-y-3">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
          Items out and in
        </label>
        <span className="text-[11px] font-bold text-[var(--text-muted)]">
          {out} of {booked} out · {back} back
        </span>
      </div>

      {h.needs_check_in && (
        <p className="flex items-start gap-2 text-xs font-semibold text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          Needs checking in: this was marked returned by hand, but {
            stillOut
          }{" "}
          {stillOut === 1 ? "piece is" : "pieces are"} still counted as out.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {canCheckIn ? (
          <button
            type="button"
            onClick={go}
            className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-brand-primary text-white font-black text-xs uppercase tracking-wide rounded-xl hover:opacity-90 transition-all"
          >
            <PackageCheck className="w-4 h-4" /> Check in items
          </button>
        ) : canCheckOut ? (
          <button
            type="button"
            onClick={go}
            className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-brand-primary text-white font-black text-xs uppercase tracking-wide rounded-xl hover:opacity-90 transition-all"
          >
            <PackageOpen className="w-4 h-4" /> Check out items
          </button>
        ) : null}
        {canCheckIn && canCheckOut && (
          <button
            type="button"
            onClick={go}
            className="px-4 py-2.5 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] font-black text-xs uppercase tracking-wide rounded-xl hover:border-brand-primary/50 transition-all"
          >
            Check out the rest
          </button>
        )}
        {h.can_undo && (
          <button
            type="button"
            onClick={undo}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-muted)] font-bold text-xs rounded-xl hover:text-[var(--text-main)] transition-all disabled:opacity-50"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo last {h.last_action === "check_out" ? "check out" : "check in"}
          </button>
        )}
      </div>

      {(h.last_check_out || h.last_check_in) && (
        <div className="text-xs text-[var(--text-muted)] space-y-0.5">
          {h.last_check_out && (
            <p>
              Checked out {when(h.last_check_out.at)}
              {h.last_check_out.by ? ` by ${h.last_check_out.by}` : ""}
            </p>
          )}
          {h.last_check_in && (
            <p>
              Checked in {when(h.last_check_in.at)}
              {h.last_check_in.by ? ` by ${h.last_check_in.by}` : ""}
            </p>
          )}
        </div>
      )}

      {h.problems?.length > 0 && (
        <ul className="text-xs space-y-1">
          {h.problems.map((p: any, i: number) => (
            <li
              key={i}
              className={
                p.kind === "lost"
                  ? "text-rose-600 font-semibold"
                  : "text-amber-600 font-semibold"
              }
            >
              {p.quantity} × {p.name}:{" "}
              {p.kind === "lost"
                ? "lost"
                : p.kind === "missing"
                  ? "missing"
                  : "damaged"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
