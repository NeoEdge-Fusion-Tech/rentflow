import { useEffect, useState } from "react";
import { api } from "../api";
import { ListLoading, LoadFailed } from "./Loading";

const KIND_LABELS: Record<string, string> = {
  booking: "Booking",
  invoice: "Invoice",
  quotation: "Quotation",
  payment: "Payment",
  expense: "Expense",
  client: "Client",
  vendor: "Vendor",
  product: "Product",
  item: "Stock item",
  project: "Project",
};

/** Who deleted what, newest first (issue 63). Admins only. */
export function DeletionLog() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState("");

  const load = () => {
    setFailed(false);
    setRows(null);
    api
      .get("/users/deletion-log/", { params: kind ? { kind } : undefined })
      .then((res) => setRows(res.data))
      .catch(() => setFailed(true));
  };
  useEffect(load, [kind]);

  return (
    <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-4 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-main)]">
            Deletion log
          </h2>
          <p className="text-sm text-[var(--text-muted)]">
            Every booking, invoice, payment, client and item deleted, and who
            did it.
          </p>
        </div>
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className="border border-[var(--border-soft)] rounded-xl p-2.5 bg-[var(--bg-app)] text-[var(--text-main)] text-sm"
        >
          <option value="">Everything</option>
          {Object.entries(KIND_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {failed ? (
        <LoadFailed what="the deletion log" onRetry={load} />
      ) : rows === null ? (
        <ListLoading what="the deletion log" rows={4} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)] py-8 text-center">
          Nothing has been deleted yet.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border-soft)]">
          {rows.map((r) => (
            <li
              key={r.id}
              className="py-3 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4"
            >
              <span className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)] sm:w-24 shrink-0">
                {KIND_LABELS[r.kind] || r.kind}
              </span>
              <span className="flex-1 min-w-0 text-sm font-bold text-[var(--text-main)] truncate">
                {r.label || `#${r.record_id}`}
              </span>
              <span className="text-xs text-[var(--text-muted)] sm:text-right">
                {r.deleted_by} ·{" "}
                {new Date(r.deleted_at).toLocaleString(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
