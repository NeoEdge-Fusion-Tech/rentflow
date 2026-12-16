import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FileBarChart2, X } from "lucide-react";
import { ReportService } from "../api";

interface UnseenReport {
  id: number;
  year: number;
  report_type: "financial" | "inventory";
  title: string;
}

const refreshBell = () =>
  window.dispatchEvent(new Event("notifications:refresh"));

/**
 * Dashboard banner announcing annual reports this user hasn't opened yet.
 * Renders nothing when there are none or the user can't see reports.
 */
export function AnnualReportsBanner() {
  const [reports, setReports] = useState<UnseenReport[]>([]);

  useEffect(() => {
    let live = true;
    ReportService.unseen()
      .then((res) => {
        if (!live) return;
        setReports(res.data || []);
        // This request may have just generated the reports (and their bell
        // notification), so let the bell catch up.
        if (res.data?.length) refreshBell();
      })
      .catch(() => {}); // no access or offline: just don't show the banner
    return () => {
      live = false;
    };
  }, []);

  if (!reports.length) return null;

  const year = Math.max(...reports.map((r) => r.year));
  const ofYear = reports.filter((r) => r.year === year);

  const dismiss = () => {
    const ids = reports.map((r) => r.id);
    setReports([]);
    ReportService.markViewed({ ids })
      .then(refreshBell)
      .catch(() => {});
  };

  return (
    <div className="relative overflow-hidden rounded-2xl border border-brand-primary/25 bg-gradient-to-r from-brand-primary/10 via-brand-primary/5 to-transparent p-5">
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="absolute top-3 right-3 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] transition-colors"
      >
        <X className="w-4 h-4" />
      </button>
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 pr-8">
        <div className="w-11 h-11 shrink-0 rounded-xl bg-brand-primary/15 text-brand-primary flex items-center justify-center">
          <FileBarChart2 className="w-6 h-6" />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-bold text-[var(--text-main)]">
            Your {year} annual {ofYear.length > 1 ? "reports are" : "report is"}{" "}
            ready
          </h3>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            See how the year went: revenue, expenses and profit, plus how your
            inventory performed.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          {ofYear.map((r) => (
            <Link
              key={r.id}
              to={`/reports/${r.id}`}
              className="px-3.5 py-2 text-xs font-bold rounded-xl bg-brand-primary text-white hover:bg-brand-accent transition-colors shadow-sm"
            >
              {r.report_type === "financial"
                ? "Financial report"
                : "Inventory report"}
            </Link>
          ))}
          {reports.length > ofYear.length && (
            <Link
              to="/reports"
              className="px-3.5 py-2 text-xs font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)] hover:bg-[var(--bg-app)] transition-colors"
            >
              All reports
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
