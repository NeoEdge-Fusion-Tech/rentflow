import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { VendorService } from "../api";
import { ListLoading, LoadFailed } from "./Loading";

const day = (d?: string | null) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

/** Jobs done, money spent and still owed on a vendor's profile (issue 51). */
export function VendorHistory({ vendorId }: { vendorId: number }) {
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    setData(null);
    VendorService.history(vendorId)
      .then((r) => setData(r.data))
      .catch(() => setFailed(true));
  };
  useEffect(load, [vendorId]);

  if (failed) return <LoadFailed what="this vendor's history" onRetry={load} />;
  if (!data) return <ListLoading what="this vendor's history" rows={3} />;

  const sym = data.currency_symbol || "";
  const money = (v: string) =>
    `${sym}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div className="space-y-4 pt-4 border-t border-[var(--border-soft)]">
      <div className="grid grid-cols-3 gap-2">
        <div className="p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
          <p className="text-[11px] text-[var(--text-muted)]">Jobs</p>
          <p className="text-base font-bold text-[var(--text-main)]">
            {data.job_count}
          </p>
        </div>
        {data.spent !== undefined && (
          <div className="p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
            <p className="text-[11px] text-[var(--text-muted)]">Spent</p>
            <p className="text-base font-bold text-[var(--text-main)]">
              {money(data.spent)}
            </p>
          </div>
        )}
        {data.owed !== undefined && (
          <div
            className={`p-3 rounded-xl border ${
              Number(data.owed) > 0
                ? "bg-rose-500/10 border-rose-500/30"
                : "bg-[var(--bg-app)] border-[var(--border-soft)]"
            }`}
          >
            <p className="text-[11px] text-[var(--text-muted)]">Still owed</p>
            <p
              className={`text-base font-bold ${
                Number(data.owed) > 0
                  ? "text-rose-600"
                  : "text-[var(--text-main)]"
              }`}
            >
              {money(data.owed)}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-1">
        <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
          Work done
        </span>
        {data.jobs.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">
            No costs recorded with this vendor yet.
          </p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-soft)] rounded-xl overflow-hidden">
            {data.jobs.map((j: any) => (
              <div
                key={`${j.kind}:${j.id}`}
                className="p-3 flex items-center justify-between gap-3 bg-[var(--bg-surface)]"
              >
                <div className="min-w-0">
                  {j.event_id ? (
                    <Link
                      to={`/events/${j.event_id}`}
                      className="text-sm font-bold text-[var(--text-main)] hover:text-brand-primary truncate block"
                    >
                      {j.title}
                    </Link>
                  ) : (
                    <p className="text-sm font-bold text-[var(--text-main)] truncate">
                      {j.title}
                    </p>
                  )}
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {j.kind === "project" ? "Project" : "General expense"}
                    {j.date && ` · ${day(j.date)}`}
                  </p>
                </div>
                {j.amount !== undefined && (
                  <p className="text-sm font-bold text-[var(--text-main)] shrink-0">
                    {money(j.amount)}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
