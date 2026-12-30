import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ClientService } from "../api";
import { ListLoading, LoadFailed } from "./Loading";

const STATUS: Record<string, string> = {
  request: "Requested",
  accepted: "Accepted",
  reserved: "Reserved",
  confirmed: "Booked",
  picked_up: "Picked up",
  returned: "Returned",
  returned_incomplete: "Return incomplete",
  declined: "Declined",
  expired: "Missed",
  cancelled: "Cancelled",
  draft: "Draft",
  issued: "Issued",
  partially_paid: "Part paid",
  paid: "Paid",
};

const day = (d?: string | null) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

/** Bookings, invoices and amount owed on a client's profile (issue 45). */
export function ClientHistory({ clientId }: { clientId: number }) {
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    setData(null);
    ClientService.history(clientId)
      .then((r) => setData(r.data))
      .catch(() => setFailed(true));
  };
  useEffect(load, [clientId]);

  if (failed) return <LoadFailed what="this client's history" onRetry={load} />;
  if (!data) return <ListLoading what="this client's history" rows={3} />;

  const sym = data.currency_symbol || "";
  const money = (v: string) =>
    `${sym}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div className="space-y-5 pt-4 border-t border-[var(--border-soft)]">
      {data.owed !== undefined && (
        <div
          className={`p-4 rounded-2xl border ${
            Number(data.owed) > 0
              ? "bg-rose-500/5 border-rose-500/20"
              : "bg-emerald-500/5 border-emerald-500/20"
          }`}
        >
          <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
            They owe you
          </p>
          <p
            className={`text-2xl font-black ${
              Number(data.owed) > 0 ? "text-rose-600" : "text-emerald-600"
            }`}
          >
            {money(data.owed)}
          </p>
        </div>
      )}

      <section>
        <h4 className="text-xs font-bold text-[var(--text-muted)] uppercase mb-2">
          Bookings ({data.bookings.length})
        </h4>
        {data.bookings.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">No bookings yet.</p>
        ) : (
          <ul className="divide-y divide-[var(--border-soft)] text-sm">
            {data.bookings.map((b: any) => (
              <li
                key={b.booking_id}
                className="py-2 flex items-center justify-between gap-3"
              >
                <Link
                  to={`/bookings?booking=${b.booking_id}`}
                  className="min-w-0 hover:text-brand-primary"
                >
                  <span className="block font-bold text-[var(--text-main)] truncate">
                    #{b.booking_id} {b.title}
                  </span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    {day(b.pickup_date)} · {STATUS[b.status] || b.status}
                  </span>
                </Link>
                {b.total !== undefined && (
                  <span className="shrink-0 font-bold tabular-nums text-[var(--text-main)]">
                    {money(b.total)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.invoices && (
        <section>
          <h4 className="text-xs font-bold text-[var(--text-muted)] uppercase mb-2">
            Invoices ({data.invoices.length})
          </h4>
          {data.invoices.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No invoices yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--border-soft)] text-sm">
              {data.invoices.map((i: any) => (
                <li
                  key={i.invoice_id}
                  className="py-2 flex items-center justify-between gap-3"
                >
                  <Link
                    to={`/invoices/${i.invoice_id}/preview`}
                    className="min-w-0 hover:text-brand-primary"
                  >
                    <span className="block font-bold text-[var(--text-main)] truncate">
                      {i.invoice_number}
                    </span>
                    <span className="block text-xs text-[var(--text-muted)]">
                      {day(i.issue_date)} · {STATUS[i.status] || i.status}
                    </span>
                  </Link>
                  <span className="shrink-0 text-right tabular-nums">
                    <span className="block font-bold text-[var(--text-main)]">
                      {money(i.total)}
                    </span>
                    {Number(i.balance) > 0 && i.status !== "draft" && (
                      <span className="block text-xs text-rose-600 font-bold">
                        {money(i.balance)} due
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
