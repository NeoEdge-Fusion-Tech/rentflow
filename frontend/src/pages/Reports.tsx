import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Boxes,
  CalendarDays,
  Download,
  Eye,
  FileBarChart2,
  Loader2,
  Package,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { AuthService, ReportService } from "../api";
import { PdfViewerModal } from "../components/PdfViewerModal";
import { OtherCurrencies } from "../components/OtherCurrencies";
import { useVisibility } from "../context/VisibilityContext";
import { useNotification } from "../context/NotificationContext";
import { cn } from "../utils";

type ReportType = "financial" | "inventory";

interface ReportSummary {
  id: number;
  organization_name: string;
  year: number;
  report_type: ReportType;
  title: string;
  currency_code: string;
  currency_symbol: string;
  generated_at: string;
  headline: Record<string, number | null>;
  is_new: boolean;
}

const TYPE_META: Record<
  ReportType,
  { label: string; icon: React.ElementType; tone: string }
> = {
  financial: {
    label: "Financial report",
    icon: Wallet,
    tone: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  inventory: {
    label: "Inventory report",
    icon: Boxes,
    tone: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
  },
};

const pretty = (s: string) =>
  s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** Money / number / percent formatters for one report's currency. */
function useFormat(symbol: string) {
  const { isRevenueHidden } = useVisibility();
  return useMemo(() => {
    const money = (v: number | null | undefined, compact = false) => {
      if (isRevenueHidden) return "••••";
      const n = Number(v || 0);
      const body = compact
        ? Intl.NumberFormat(undefined, {
            notation: "compact",
            maximumFractionDigits: 1,
          }).format(Math.abs(n))
        : Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 0 });
      return `${n < 0 ? "-" : ""}${symbol}${body}`;
    };
    const num = (v: number | null | undefined) =>
      Number(v || 0).toLocaleString();
    const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`);
    return { money, num, pct, hidden: isRevenueHidden };
  }, [symbol, isRevenueHidden]);
}

async function downloadPdf(r: ReportSummary) {
  const res = await ReportService.pdf(r.id);
  const url = URL.createObjectURL(
    new Blob([res.data], { type: "application/pdf" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `${r.organization_name}-${r.year}-${r.report_type}-report.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------------ */
/* List                                                                */
/* ------------------------------------------------------------------ */

export function Reports() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const year = params.get("year") || "";
  const type = (params.get("type") || "") as ReportType | "";
  const [years, setYears] = useState<number[]>([]);
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    AuthService.getMe()
      .then((r) => setIsAdmin(r.data?.role === "admin" || r.data?.is_superuser))
      .catch(() => {});
  }, []);
  const { showNotification } = useNotification();

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    ReportService.years()
      .then((res) => setYears(res.data.years || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    ReportService.list({
      year: year || undefined,
      report_type: type || undefined,
    })
      .then((res) => live && setReports(res.data || []))
      .catch((e) => {
        if (!live) return;
        setError(
          e.response?.status === 403
            ? "You don't have access to reports. Ask an admin to give your role the Reports permission."
            : "Couldn't load reports. Please try again.",
        );
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [year, type, reloadKey]);

  const grouped = useMemo(() => {
    const m = new Map<number, ReportSummary[]>();
    for (const r of reports) m.set(r.year, [...(m.get(r.year) || []), r]);
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  }, [reports]);

  // Admins can rebuild a year's reports from today's data (issue 35).
  const onRefresh = async (y: number, id: number) => {
    setRefreshing(y);
    try {
      const res = await ReportService.refresh(id);
      showNotification(res.data?.message || "Reports regenerated.", "success");
      setReloadKey((k) => k + 1);
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Couldn't regenerate the reports.",
        "error",
      );
    } finally {
      setRefreshing(null);
    }
  };

  // Build a report from today's data and open it in the app (issue 33).
  const onMakeNow = (kind: "financial" | "inventory") => {
    const y = Number(year) || new Date().getFullYear();
    navigate(`/reports/now/${kind}?year=${y}`);
  };

  const onDownload = async (r: ReportSummary) => {
    setDownloading(r.id);
    try {
      await downloadPdf(r);
    } catch {
      showNotification("Couldn't download the PDF. Please try again.", "error");
    } finally {
      setDownloading(null);
    }
  };

  const nextRun = new Date().getFullYear() + 1;
  const filtered = Boolean(year || type);
  // With no reports at all, filters can't be why the list is empty: keep the
  // "ready on 1 January" message (issue 36).
  const hasAnyReports = years.length > 0;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)] flex items-center gap-3">
            <FileBarChart2 className="w-8 h-8 text-brand-primary p-1.5 bg-brand-primary/10 rounded-xl" />
            Annual Reports
          </h1>
          <p className="text-[var(--text-muted)] mt-1 text-sm">
            Year-end financial and inventory reports, produced automatically on
            1 January for the year that just ended. Need one sooner? Make it now
            from today's figures.
          </p>
          <div className="flex flex-wrap gap-2 mt-3">
            {(["financial", "inventory"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => onMakeNow(k)}
                className="flex items-center gap-1.5 px-3 h-9 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] text-xs font-bold text-brand-primary disabled:opacity-50"
              >
                <Eye className="w-3.5 h-3.5" />
                {k === "financial" ? "Financial" : "Inventory"} report{" "}
                {year && Number(year) < new Date().getFullYear()
                  ? `for ${year}`
                  : "so far"}
              </button>
            ))}
          </div>
          <PeriodPicker
            onOpen={(kind, start, end) =>
              navigate(`/reports/now/${kind}?start=${start}&end=${end}`)
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={year}
            onChange={(e) => setFilter("year", e.target.value)}
            className="h-10 px-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] text-sm font-medium text-[var(--text-main)] outline-none focus:border-brand-primary"
            aria-label="Year"
          >
            <option value="">All years</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <div className="inline-flex p-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-soft)]">
            {(
              [
                ["", "All types"],
                ["financial", "Financial"],
                ["inventory", "Inventory"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter("type", k)}
                className={cn(
                  "px-3 py-1.5 text-xs font-bold rounded-lg transition-colors",
                  type === k
                    ? "bg-brand-primary text-white shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-24">
          <Loader2 className="w-8 h-8 animate-spin text-brand-primary" />
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-6 text-sm text-rose-600 dark:text-rose-400 flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 shrink-0" /> {error}
        </div>
      ) : !reports.length ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-soft)] bg-[var(--bg-surface)] p-12 text-center">
          <CalendarDays className="w-10 h-10 mx-auto text-[var(--text-muted)]" />
          <h3 className="mt-4 font-bold text-[var(--text-main)]">
            {filtered && hasAnyReports
              ? "No reports match these filters"
              : "No annual reports yet"}
          </h3>
          <p className="mt-1 text-sm text-[var(--text-muted)] max-w-md mx-auto">
            {filtered && hasAnyReports
              ? "Try another year or report type."
              : `Your ${
                  nextRun - 1
                } reports will be ready on 1 January ${nextRun}. You'll get a notification here and by email.`}
          </p>
        </div>
      ) : (
        grouped.map(([y, items]) => (
          <section key={y} className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {y}
              </h2>
              {isAdmin && items[0] && (
                <button
                  type="button"
                  onClick={() => onRefresh(y, items[0].id)}
                  disabled={refreshing === y}
                  className="flex items-center gap-1.5 text-xs font-bold text-brand-primary disabled:opacity-50"
                  title="Regenerate from today's data, e.g. after late costs were added"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      refreshing === y ? "animate-spin" : ""
                    }`}
                  />
                  {refreshing === y ? "Regenerating..." : "Regenerate report"}
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {items.map((r) => (
                <ReportCard
                  key={r.id}
                  report={r}
                  downloading={downloading === r.id}
                  onDownload={() => onDownload(r)}
                />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

const ReportCard: React.FC<{
  report: ReportSummary;
  downloading: boolean;
  onDownload: () => void;
}> = ({ report: r, downloading, onDownload }) => {
  const f = useFormat(r.currency_symbol || "");
  const meta = TYPE_META[r.report_type];
  const h = r.headline || {};
  const figures: [string, string][] =
    r.report_type === "financial"
      ? [
          ["Revenue", f.money(h.revenue, true)],
          ["Expenses", f.money(h.expenses, true)],
          ["Net profit", f.money(h.profit, true)],
        ]
      : [
          ["Stock value", f.money(h.inventory_value, true)],
          ["Bookings", f.num(h.bookings)],
          ["Rental revenue", f.money(h.rental_revenue, true)],
        ];

  return (
    <div className="group bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl p-5 hover:border-brand-primary/40 transition-colors">
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "w-10 h-10 shrink-0 rounded-xl flex items-center justify-center",
            meta.tone,
          )}
        >
          <meta.icon className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-0">
          <Link
            to={`/reports/${r.id}`}
            className="font-bold text-[var(--text-main)] hover:text-brand-primary flex items-center gap-2"
          >
            {r.title}
            {r.is_new && (
              <span className="px-1.5 py-0.5 text-[10px] font-black uppercase rounded-md bg-brand-primary text-white">
                New
              </span>
            )}
          </Link>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            {r.organization_name} · Generated {fmtDate(r.generated_at)}
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-3 mt-4">
        {figures.map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl bg-[var(--bg-app)] px-3 py-2.5"
          >
            <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {label}
            </dt>
            <dd className="text-sm font-black text-[var(--text-main)] tabular-nums mt-0.5 truncate">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex gap-2 mt-4">
        <Link
          to={`/reports/${r.id}`}
          className="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold rounded-xl bg-brand-primary text-white hover:bg-brand-accent transition-colors"
        >
          <Eye className="w-4 h-4" /> View report
        </Link>
        <button
          type="button"
          onClick={onDownload}
          disabled={downloading}
          className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)] hover:bg-[var(--bg-app)] transition-colors disabled:opacity-50"
        >
          {downloading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Download className="w-4 h-4" />
          )}
          PDF
        </button>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Detail                                                              */
/* ------------------------------------------------------------------ */

function Section({
  title,
  icon: Icon,
  children,
  className,
}: {
  title: string;
  icon?: React.ElementType;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl p-5 min-w-0",
        className,
      )}
    >
      <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-4">
        {Icon && <Icon className="w-4 h-4" />}
        {title}
      </h3>
      {children}
    </section>
  );
}

function Kpi({
  label,
  value,
  note,
  change,
  invert,
}: {
  label: string;
  value: string;
  note?: React.ReactNode;
  change?: number | null;
  invert?: boolean;
}) {
  return (
    <div className="bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl p-4 min-w-0">
      <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {label}
      </p>
      <p className="text-xl font-black text-[var(--text-main)] tabular-nums mt-1 truncate">
        {value}
      </p>
      {change !== undefined && <ChangeTag value={change} invert={invert} />}
      {note && (
        <p className="text-xs text-[var(--text-muted)] mt-1 truncate">{note}</p>
      )}
    </div>
  );
}

// A report for any period: one day, a month, a quarter, a year, or dates
// of your choosing. Built from today's figures and not saved.
type PeriodKind = "day" | "month" | "quarter" | "year" | "range";

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

function PeriodPicker({
  onOpen,
}: {
  onOpen: (kind: ReportType, start: string, end: string) => void;
}) {
  const today = new Date();
  const thisYear = today.getFullYear();
  const [kind, setKind] = useState<PeriodKind>("month");
  const [day, setDay] = useState(iso(today));
  const [month, setMonth] = useState(iso(today).slice(0, 7));
  const [qYear, setQYear] = useState(thisYear);
  const [quarter, setQuarter] = useState(Math.floor(today.getMonth() / 3) + 1);
  const [yYear, setYYear] = useState(thisYear);
  const [from, setFrom] = useState(
    iso(new Date(thisYear, today.getMonth(), 1)),
  );
  const [to, setTo] = useState(iso(today));

  const years = Array.from({ length: thisYear - 2019 }, (_, i) => thisYear - i);
  let start = "";
  let end = "";
  if (kind === "day") start = end = day;
  if (kind === "month" && month) {
    const [y, m] = month.split("-").map(Number);
    start = iso(new Date(y, m - 1, 1));
    end = iso(new Date(y, m, 0));
  }
  if (kind === "quarter") {
    start = iso(new Date(qYear, (quarter - 1) * 3, 1));
    end = iso(new Date(qYear, quarter * 3, 0));
  }
  if (kind === "year") {
    start = `${yYear}-01-01`;
    end = `${yYear}-12-31`;
  }
  if (kind === "range") {
    start = from;
    end = to;
  }
  const problem =
    !start || !end
      ? "Choose the dates."
      : end < start
        ? "The end date is before the start date."
        : start > iso(today)
          ? "That period hasn't started yet."
          : "";

  const field =
    "h-9 px-2.5 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-main)] outline-none focus:border-brand-primary";
  return (
    <div className="mt-3 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-3 space-y-2 max-w-2xl">
      <p className="text-xs font-bold text-[var(--text-main)] flex items-center gap-1.5">
        <CalendarDays className="w-3.5 h-3.5 text-brand-primary" />
        Report for a period
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as PeriodKind)}
          className={field}
          aria-label="Period"
        >
          <option value="day">A day</option>
          <option value="month">A month</option>
          <option value="quarter">A quarter</option>
          <option value="year">A year</option>
          <option value="range">Specific dates</option>
        </select>
        {kind === "day" && (
          <input
            type="date"
            value={day}
            max={iso(today)}
            onChange={(e) => setDay(e.target.value)}
            className={field}
            aria-label="Day"
          />
        )}
        {kind === "month" && (
          <input
            type="month"
            value={month}
            max={iso(today).slice(0, 7)}
            onChange={(e) => setMonth(e.target.value)}
            className={field}
            aria-label="Month"
          />
        )}
        {kind === "quarter" && (
          <>
            <select
              value={quarter}
              onChange={(e) => setQuarter(Number(e.target.value))}
              className={field}
              aria-label="Quarter"
            >
              {[1, 2, 3, 4].map((q) => (
                <option key={q} value={q}>
                  Q{q} ({["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"][q - 1]})
                </option>
              ))}
            </select>
            <select
              value={qYear}
              onChange={(e) => setQYear(Number(e.target.value))}
              className={field}
              aria-label="Year"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </>
        )}
        {kind === "year" && (
          <select
            value={yYear}
            onChange={(e) => setYYear(Number(e.target.value))}
            className={field}
            aria-label="Year"
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        )}
        {kind === "range" && (
          <>
            <input
              type="date"
              value={from}
              max={iso(today)}
              onChange={(e) => setFrom(e.target.value)}
              className={field}
              aria-label="From"
            />
            <span className="text-xs text-[var(--text-muted)]">to</span>
            <input
              type="date"
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
              className={field}
              aria-label="To"
            />
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {(["financial", "inventory"] as const).map((k) => (
          <button
            key={k}
            type="button"
            disabled={Boolean(problem)}
            onClick={() => onOpen(k, start, end)}
            className="flex items-center gap-1.5 px-3 h-9 rounded-xl bg-brand-primary text-white text-xs font-bold disabled:opacity-50"
          >
            <Eye className="w-3.5 h-3.5" />
            {k === "financial" ? "Financial" : "Inventory"} report
          </button>
        ))}
        {problem && (
          <span className="text-xs text-rose-600 dark:text-rose-400">
            {problem}
          </span>
        )}
      </div>
    </div>
  );
}

// What a report covers, in words: a year, or any other period (a day, a
// month, a quarter or chosen dates).
function periodWords(d: any) {
  const isYear = (d.period_kind || "year") === "year";
  const daily = d.breakdown === "day";
  return {
    isYear,
    span: isYear ? "this year" : "in this period",
    the: isYear ? "the year" : "the period",
    cur: d.period_label || String(d.year),
    prev: d.previous_label || String(d.year - 1),
    unit: daily ? "Day" : "Month",
    units: daily ? "Daily" : "Monthly",
  };
}

// The period a report's changes are measured against ("last year").
const VsContext = createContext("last year");

function ChangeTag({
  value,
  invert,
}: {
  value: number | null;
  invert?: boolean;
}) {
  const vs = useContext(VsContext);
  if (value == null)
    return (
      <p className="text-xs text-[var(--text-muted)] mt-1">No data for {vs}</p>
    );
  const up = value >= 0;
  const good = invert ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <p
      className={cn(
        "text-xs font-bold mt-1 inline-flex items-center gap-0.5",
        good
          ? "text-emerald-600 dark:text-emerald-400"
          : "text-rose-600 dark:text-rose-400",
      )}
    >
      <Icon className="w-3.5 h-3.5" />
      {Math.abs(value)}%
      <span className="font-normal text-[var(--text-muted)] ml-1">vs {vs}</span>
    </p>
  );
}

type Col<T> = {
  label: string;
  render: (row: T) => React.ReactNode;
  numeric?: boolean;
};

function DataTable<T>({
  cols,
  rows,
  empty = "Nothing recorded.",
  footer,
}: {
  cols: Col<T>[];
  rows: T[];
  empty?: string;
  footer?: React.ReactNode[];
}) {
  if (!rows?.length)
    return (
      <p className="text-sm text-[var(--text-muted)] text-center py-6">
        {empty}
      </p>
    );
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--border-soft)]">
            {cols.map((c) => (
              <th
                key={c.label}
                className={cn(
                  "px-2 py-2 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] whitespace-nowrap",
                  c.numeric ? "text-right" : "text-left",
                )}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={i}
              className="border-b border-[var(--border-soft)]/60 last:border-0"
            >
              {cols.map((c) => (
                <td
                  key={c.label}
                  className={cn(
                    "px-2 py-2 text-[var(--text-main)]",
                    c.numeric
                      ? "text-right tabular-nums whitespace-nowrap"
                      : "max-w-[16rem] truncate",
                  )}
                >
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer && (
          <tfoot>
            <tr className="border-t-2 border-[var(--border-soft)] font-bold">
              {footer.map((v, i) => (
                <td
                  key={i}
                  className={cn(
                    "px-2 py-2 text-[var(--text-main)]",
                    i ? "text-right tabular-nums whitespace-nowrap" : "",
                  )}
                >
                  {v}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

const SERIES = {
  revenue: "#2563eb",
  expenses: "#f59e0b",
  profit: "#10b981",
  items: "#0ea5e9",
  bookings: "#8b5cf6",
};

function ChartBox({ children }: { children: React.ReactElement }) {
  return (
    <div className="h-72 -ml-2">
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

const axisProps = {
  tick: { fontSize: 11, fill: "var(--text-muted)" },
  axisLine: false,
  tickLine: false,
} as const;

const tooltipStyle = {
  contentStyle: {
    background: "var(--bg-surface)",
    border: "1px solid var(--border-soft)",
    borderRadius: 12,
    fontSize: 12,
  },
};

export function ReportDetail() {
  const { id, kind } = useParams();
  const [search] = useSearchParams();
  // /reports/now/:kind?year= (or ?start=&end= for any period) is built
  // from today's data and not saved.
  const nowStart = search.get("start") || "";
  const nowEnd = search.get("end") || nowStart;
  const nowYear = Number(search.get("year")) || new Date().getFullYear();
  const nowParams = nowStart
    ? { start: nowStart, end: nowEnd }
    : { year: nowYear };
  const isNow = kind === "financial" || kind === "inventory";
  const navigate = useNavigate();
  const [report, setReport] = useState<(ReportSummary & { data: any }) | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ open: boolean; blob: Blob | null }>({
    open: false,
    blob: null,
  });
  const [downloading, setDownloading] = useState(false);
  const { showNotification } = useNotification();

  useEffect(() => {
    if (!id && !isNow) return;
    setReport(null);
    setError(null);
    const load = isNow
      ? ReportService.nowData({
          ...nowParams,
          report_type: kind as "financial" | "inventory",
        })
      : ReportService.get(id as string);
    load
      .then((res) => {
        setReport(res.data);
        // Opening a report can clear its bell notification.
        if (!isNow) window.dispatchEvent(new Event("notifications:refresh"));
      })
      .catch((e) =>
        setError(
          e.response?.data?.error ||
            (e.response?.status === 404
              ? "This report doesn't exist or belongs to another business."
              : e.response?.status === 403
                ? "You don't have access to reports."
                : "Couldn't load this report."),
        ),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isNow, kind, nowYear, nowStart, nowEnd]);

  const fetchPdf = () =>
    isNow
      ? ReportService.now({
          ...nowParams,
          report_type: kind as "financial" | "inventory",
        })
      : ReportService.pdf((report as ReportSummary).id);

  const openPdf = useCallback(async () => {
    if (!report) return;
    setPdf({ open: true, blob: null });
    try {
      const res = await fetchPdf();
      setPdf({
        open: true,
        blob: new Blob([res.data], { type: "application/pdf" }),
      });
    } catch {
      setPdf({ open: false, blob: null });
      showNotification("Couldn't load the PDF.", "error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, showNotification]);

  const onDownload = async () => {
    if (!report) return;
    setDownloading(true);
    try {
      const res = await fetchPdf();
      const url = URL.createObjectURL(
        new Blob([res.data], { type: "application/pdf" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      showNotification("Couldn't download the PDF.", "error");
    } finally {
      setDownloading(false);
    }
  };

  if (error)
    return (
      <div className="space-y-4">
        <button
          onClick={() => navigate("/reports")}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--text-muted)] hover:text-[var(--text-main)]"
        >
          <ArrowLeft className="w-4 h-4" /> All reports
        </button>
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-6 text-sm text-rose-600 dark:text-rose-400 flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 shrink-0" /> {error}
        </div>
      </div>
    );
  if (!report)
    return (
      <div className="flex justify-center py-24">
        <Loader2 className="w-8 h-8 animate-spin text-brand-primary" />
      </div>
    );

  const meta = TYPE_META[report.report_type];
  const soFar = Boolean((report as any).so_far);
  const words = periodWords(report.data);
  const slug = (t: string) =>
    t.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const fileName = `${slug(report.organization_name)}-${slug(words.cur)}-${
    report.report_type
  }-report${soFar ? "-so-far" : ""}.pdf`;
  const p = report.data.period;
  const fmtDay = (iso: string) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  const range =
    report.data.period_label && p
      ? p.start === p.end
        ? fmtDay(p.start)
        : `${fmtDay(p.start)} – ${soFar ? "today" : fmtDay(p.end)}`
      : `1 Jan – ${soFar ? "today" : "31 Dec"} ${report.year}`;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <Link
        to={`/reports?year=${report.year}`}
        className="inline-flex items-center gap-2 text-sm font-medium text-[var(--text-muted)] hover:text-[var(--text-main)]"
      >
        <ArrowLeft className="w-4 h-4" /> All reports
      </Link>
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "w-12 h-12 rounded-2xl flex items-center justify-center",
              meta.tone,
            )}
          >
            <meta.icon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-[var(--text-main)]">
              {report.title}
            </h1>
            <p className="text-sm text-[var(--text-muted)]">
              {report.organization_name} · {range} ·{" "}
              {isNow ? "Made now from today's figures, not saved" : "Generated"}{" "}
              {!isNow && fmtDate(report.generated_at)}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={openPdf}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)] hover:bg-[var(--bg-app)] transition-colors"
          >
            <Eye className="w-4 h-4" /> View PDF
          </button>
          <button
            type="button"
            onClick={onDownload}
            disabled={downloading}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl bg-brand-primary text-white hover:bg-brand-accent transition-colors shadow-sm disabled:opacity-50"
          >
            {downloading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            Download PDF
          </button>
        </div>
      </div>

      <VsContext.Provider value={words.prev}>
        {report.report_type === "financial" ? (
          <FinancialView report={report} />
        ) : (
          <InventoryView report={report} />
        )}
      </VsContext.Provider>

      {pdf.open && (
        <PdfViewerModal
          title={report.title}
          blob={pdf.blob}
          filename={fileName}
          onClose={() => setPdf({ open: false, blob: null })}
        />
      )}
    </div>
  );
}

function FinancialView({ report }: { report: ReportSummary & { data: any } }) {
  const d = report.data;
  const s = d.summary;
  const f = useFormat(report.currency_symbol || "");
  const w = periodWords(d);
  const maxCat = Math.max(1, ...d.expense_categories.map((c: any) => c.amount));

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi
          label="Revenue (invoiced)"
          value={f.money(s.revenue)}
          change={d.changes.revenue}
        />
        <Kpi
          label="Cash collected"
          value={f.money(s.collected)}
          change={d.changes.collected}
        />
        <Kpi
          label="Total expenses"
          value={f.money(s.expenses)}
          change={d.changes.expenses}
          invert
        />
        <Kpi
          label="Net profit"
          value={f.money(s.profit)}
          change={d.changes.profit}
        />
        <Kpi label="Profit margin" value={f.pct(s.margin)} />
        <Kpi label="Collection rate" value={f.pct(s.collection_rate)} />
        <Kpi
          label="Invoices issued"
          value={f.num(s.invoice_count)}
          note={`Average ${f.money(s.average_invoice)}`}
        />
        <Kpi
          label="Clients still owe"
          value={f.money(s.outstanding)}
          note={`${f.num(s.outstanding_count)} unpaid invoices from ${w.cur}`}
        />
        {d.payables && (
          <Kpi
            label="You owe others"
            value={f.money(d.payables.owed_now)}
            note="Payables, when the report was made"
          />
        )}
      </div>

      <OtherCurrencies rows={d.other_currencies} hidden={f.hidden} />

      <Section
        title={`${w.units} revenue, expenses and profit`}
        icon={CalendarDays}
      >
        {!f.hidden && (
          <ChartBox>
            <ComposedChart data={d.monthly}>
              <CartesianGrid vertical={false} stroke="var(--border-soft)" />
              <XAxis dataKey="label" {...axisProps} />
              <YAxis
                {...axisProps}
                width={56}
                tickFormatter={(v) =>
                  Intl.NumberFormat(undefined, { notation: "compact" }).format(
                    v,
                  )
                }
              />
              <Tooltip {...tooltipStyle} formatter={(v: any) => f.money(v)} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar
                dataKey="revenue"
                name="Revenue"
                fill={SERIES.revenue}
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey="expenses"
                name="Expenses"
                fill={SERIES.expenses}
                radius={[4, 4, 0, 0]}
              />
              <Line
                dataKey="profit"
                name="Profit"
                stroke={SERIES.profit}
                strokeWidth={2}
                dot={false}
              />
            </ComposedChart>
          </ChartBox>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-[var(--text-muted)] mt-3">
          {d.highlights.best_revenue_month && (
            <span>
              Best revenue {w.unit.toLowerCase()}:{" "}
              <b className="text-[var(--text-main)]">
                {d.highlights.best_revenue_month.label}
              </b>{" "}
              ({f.money(d.highlights.best_revenue_month.revenue)})
            </span>
          )}
          {d.highlights.best_profit_month && (
            <span>
              Most profitable:{" "}
              <b className="text-[var(--text-main)]">
                {d.highlights.best_profit_month.label}
              </b>{" "}
              ({f.money(d.highlights.best_profit_month.profit)})
            </span>
          )}
          {d.highlights.loss_months?.length > 0 && (
            <span>
              Loss {w.unit.toLowerCase()}s:{" "}
              <b className="text-rose-600 dark:text-rose-400">
                {d.highlights.loss_months.join(", ")}
              </b>
            </span>
          )}
        </div>
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title={`${w.units} breakdown`}>
          <DataTable
            rows={d.monthly}
            cols={[
              { label: w.unit, render: (m: any) => m.label },
              {
                label: "Revenue",
                numeric: true,
                render: (m: any) => f.money(m.revenue),
              },
              {
                label: "Collected",
                numeric: true,
                render: (m: any) => f.money(m.collected),
              },
              {
                label: "Expenses",
                numeric: true,
                render: (m: any) => f.money(m.expenses),
              },
              {
                label: "Profit",
                numeric: true,
                render: (m: any) => (
                  <span
                    className={
                      m.profit < 0 ? "text-rose-600 dark:text-rose-400" : ""
                    }
                  >
                    {f.money(m.profit)}
                  </span>
                ),
              },
            ]}
            footer={[
              "Total",
              f.money(s.revenue),
              f.money(s.collected),
              f.money(s.expenses),
              f.money(s.profit),
            ]}
          />
        </Section>
        <div className="space-y-6">
          {d.quarterly?.length > 0 && (
            <Section title="Quarterly summary">
              <DataTable
                rows={d.quarterly}
                cols={[
                  { label: "Quarter", render: (q: any) => q.quarter },
                  {
                    label: "Revenue",
                    numeric: true,
                    render: (q: any) => f.money(q.revenue),
                  },
                  {
                    label: "Expenses",
                    numeric: true,
                    render: (q: any) => f.money(q.expenses),
                  },
                  {
                    label: "Profit",
                    numeric: true,
                    render: (q: any) => f.money(q.profit),
                  },
                ]}
              />
            </Section>
          )}
          <Section
            title={
              w.isYear
                ? `Year on year (${w.prev} vs ${w.cur})`
                : `Compared with ${w.prev}`
            }
          >
            <DataTable
              rows={[
                ["Revenue", "revenue", true],
                ["Cash collected", "collected", true],
                ["Expenses", "expenses", true],
                ["Net profit", "profit", true],
                ["Bookings", "bookings", false],
              ]}
              cols={[
                { label: "Metric", render: (r: any) => r[0] },
                {
                  label: w.prev,
                  numeric: true,
                  render: (r: any) =>
                    r[2] ? f.money(d.previous[r[1]]) : f.num(d.previous[r[1]]),
                },
                {
                  label: w.cur,
                  numeric: true,
                  render: (r: any) =>
                    r[2] ? f.money(s[r[1]]) : f.num(s[r[1]]),
                },
                {
                  label: "Change",
                  numeric: true,
                  render: (r: any) => {
                    const v = d.changes[r[1]];
                    return v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`;
                  },
                },
              ]}
            />
          </Section>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title="Where the money went">
          {d.expense_categories.length ? (
            <div className="space-y-3">
              {d.expense_categories.map((c: any) => (
                <div key={c.label}>
                  <div className="flex justify-between text-sm">
                    <span className="font-medium text-[var(--text-main)]">
                      {c.label}
                    </span>
                    <span className="tabular-nums text-[var(--text-main)] font-bold">
                      {f.money(c.amount)}{" "}
                      <span className="font-normal text-[var(--text-muted)]">
                        {f.pct(c.share)}
                      </span>
                    </span>
                  </div>
                  <div className="h-2 mt-1 rounded-full bg-[var(--bg-app)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-amber-500"
                      style={{ width: `${(c.amount / maxCat) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-[var(--text-muted)] text-center py-6">
              No expenses recorded {w.span}.
            </p>
          )}
          <div className="mt-6">
            <DataTable
              rows={d.top_expenses}
              cols={[
                { label: "Largest expenses", render: (e: any) => e.name },
                { label: "Charged to", render: (e: any) => e.source },
                {
                  label: "Amount",
                  numeric: true,
                  render: (e: any) => f.money(e.amount),
                },
              ]}
            />
          </div>
        </Section>
        <Section title="Top clients">
          <DataTable
            rows={d.top_clients}
            cols={[
              { label: "Client", render: (c: any) => c.name },
              {
                label: "Invoices",
                numeric: true,
                render: (c: any) => f.num(c.invoices),
              },
              {
                label: "Billed",
                numeric: true,
                render: (c: any) => f.money(c.billed),
              },
              {
                label: "Still owes",
                numeric: true,
                render: (c: any) => f.money(c.outstanding),
              },
              {
                label: "Share",
                numeric: true,
                render: (c: any) => f.pct(c.share),
              },
            ]}
          />
          <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mt-6 mb-2">
            Top vendors by spend
          </h4>
          <DataTable
            rows={d.top_vendors}
            cols={[
              { label: "Vendor", render: (v: any) => v.name },
              { label: "Service", render: (v: any) => v.service },
              {
                label: "Projects",
                numeric: true,
                render: (v: any) => f.num(v.projects),
              },
              {
                label: "Spend",
                numeric: true,
                render: (v: any) => f.money(v.spend),
              },
            ]}
          />
        </Section>
      </div>

      <Section title={`Projects (${d.project_count})`}>
        <DataTable
          rows={d.projects}
          cols={[
            { label: "Project", render: (p: any) => p.name },
            { label: "Status", render: (p: any) => pretty(p.status) },
            {
              label: "Revenue",
              numeric: true,
              render: (p: any) => f.money(p.revenue),
            },
            {
              label: "Expenses",
              numeric: true,
              render: (p: any) => f.money(p.expenses),
            },
            {
              label: "Profit",
              numeric: true,
              render: (p: any) => (
                <span
                  className={
                    p.profit < 0 ? "text-rose-600 dark:text-rose-400" : ""
                  }
                >
                  {f.money(p.profit)}
                </span>
              ),
            },
            {
              label: "Margin",
              numeric: true,
              render: (p: any) => f.pct(p.margin),
            },
          ]}
        />
        {d.project_count > d.projects.length && (
          <p className="text-xs text-[var(--text-muted)] mt-2">
            Showing the top {d.projects.length} projects by profit.
          </p>
        )}
      </Section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Section title="Invoices by status">
          <DataTable
            rows={d.invoice_status}
            cols={[
              { label: "Status", render: (i: any) => pretty(i.status) },
              {
                label: "Count",
                numeric: true,
                render: (i: any) => f.num(i.count),
              },
              {
                label: "Amount",
                numeric: true,
                render: (i: any) => f.money(i.amount),
              },
            ]}
          />
        </Section>
        <Section title="Quotations">
          <div className="grid grid-cols-2 gap-3">
            {[
              ["Sent", f.num(d.quotations.sent)],
              ["Won", f.num(d.quotations.won)],
              ["Win rate", f.pct(d.quotations.win_rate)],
              ["Value won", f.money(d.quotations.value_won)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-[var(--bg-app)] p-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {k}
                </p>
                <p className="text-lg font-black text-[var(--text-main)] tabular-nums">
                  {v}
                </p>
              </div>
            ))}
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-4">
            {f.num(s.bookings)} bookings · {f.num(s.projects)} projects ·{" "}
            {f.num(s.new_clients)} new clients {w.span}
          </p>
        </Section>
      </div>
      {d.payables && (
        <Section title="What the business owes" icon={Wallet}>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              [`New debts in ${w.cur}`, f.money(d.payables.new_debts)],
              [`Paid back in ${w.cur}`, f.money(d.payables.repaid)],
              ["Still owed", f.money(d.payables.owed_now)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-[var(--bg-app)] p-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {k}
                </p>
                <p className="text-lg font-black text-[var(--text-main)] tabular-nums">
                  {v}
                </p>
              </div>
            ))}
          </div>
          {d.payables.top_creditors?.length > 0 && (
            <div className="mt-4">
              <DataTable
                cols={[
                  { label: "Owed to", render: (c: any) => c.name },
                  {
                    label: "Still owed",
                    numeric: true,
                    render: (c: any) => f.money(c.outstanding),
                  },
                ]}
                rows={d.payables.top_creditors}
              />
            </div>
          )}
          <p className="text-xs text-[var(--text-muted)] mt-3">
            <Link to="/payables" className="text-brand-primary font-bold">
              Open Payables
            </Link>{" "}
            for each person and what to pay next.
          </p>
        </Section>
      )}

      <p className="text-xs text-[var(--text-muted)]">
        Revenue is the total of invoices issued in {w.the} (issued, partially
        paid or paid). Cash collected is completed payments received in {w.the}.
        "Clients still owe" is what was still unpaid on {w.the}'s invoices when
        the report was made. "You owe others" is the opposite direction: what
        the business owes people and suppliers (Payables).
      </p>
    </>
  );
}

function InventoryView({ report }: { report: ReportSummary & { data: any } }) {
  const d = report.data;
  const s = d.summary;
  const c = d.condition;
  const w = periodWords(d);
  const f = useFormat(report.currency_symbol || "");

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi
          label="Inventory value (cost)"
          value={f.money(s.inventory_value)}
        />
        <Kpi
          label="Total quantity"
          value={f.num(s.total_quantity)}
          note={`${f.num(s.products)} products · ${f.num(
            s.categories,
          )} categories`}
        />
        <Kpi
          label="Bookings"
          value={f.num(s.bookings)}
          note={`${f.num(s.items_rented)} items rented out`}
        />
        <Kpi
          label="Rental revenue"
          value={f.money(s.rental_revenue)}
          note={`${f.pct(s.return_on_cost)} of inventory cost`}
        />
        <Kpi
          label="Damaged"
          value={f.num(s.quantity_damaged)}
          note={`${f.pct(s.damage_rate)} of stock`}
        />
        <Kpi
          label="Available now"
          value={f.num(s.quantity_available)}
          note={`${f.num(s.quantity_good)} in good condition`}
        />
        <Kpi
          label={`Added ${w.span}`}
          value={f.num(s.added_quantity)}
          note={`${f.money(s.added_value)} at cost`}
        />
        <Kpi
          label="Idle products"
          value={f.num(s.idle_products)}
          note={`${f.money(s.idle_value)} never booked`}
        />
      </div>
      <p className="text-xs text-[var(--text-muted)] -mt-2">
        Stock figures are as at the date the report was generated; activity
        figures cover {w.cur}.
      </p>

      <Section title={`${w.units} rental activity`} icon={CalendarDays}>
        <ChartBox>
          <ComposedChart data={d.monthly}>
            <CartesianGrid vertical={false} stroke="var(--border-soft)" />
            <XAxis dataKey="label" {...axisProps} />
            <YAxis yAxisId="items" {...axisProps} width={40} />
            <YAxis
              yAxisId="bookings"
              orientation="right"
              {...axisProps}
              width={32}
              allowDecimals={false}
            />
            <Tooltip {...tooltipStyle} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar
              yAxisId="items"
              dataKey="items"
              name="Items rented"
              fill={SERIES.items}
              radius={[4, 4, 0, 0]}
            />
            <Line
              yAxisId="bookings"
              dataKey="bookings"
              name="Bookings"
              stroke={SERIES.bookings}
              strokeWidth={2}
              dot={{ r: 3 }}
            />
          </ComposedChart>
        </ChartBox>
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title="Top products by rental revenue" icon={Package}>
          <DataTable
            rows={d.top_by_revenue}
            cols={[
              { label: "Product", render: (p: any) => p.name },
              {
                label: "Bookings",
                numeric: true,
                render: (p: any) => f.num(p.bookings),
              },
              {
                label: "Revenue",
                numeric: true,
                render: (p: any) => f.money(p.revenue),
              },
              {
                label: "Return",
                numeric: true,
                render: (p: any) => f.pct(p.return_on_cost),
              },
            ]}
          />
        </Section>
        <Section title="Most frequently booked" icon={Package}>
          <DataTable
            rows={d.top_by_bookings}
            cols={[
              { label: "Product", render: (p: any) => p.name },
              { label: "Category", render: (p: any) => p.category },
              {
                label: "Bookings",
                numeric: true,
                render: (p: any) => f.num(p.bookings),
              },
              {
                label: "Qty rented",
                numeric: true,
                render: (p: any) => f.num(p.quantity),
              },
            ]}
          />
        </Section>
      </div>

      <Section title="Stock by category" icon={Boxes}>
        <DataTable
          rows={d.categories}
          cols={[
            { label: "Category", render: (x: any) => x.name },
            {
              label: "Products",
              numeric: true,
              render: (x: any) => f.num(x.products),
            },
            {
              label: "Quantity",
              numeric: true,
              render: (x: any) => f.num(x.quantity),
            },
            { label: "Good", numeric: true, render: (x: any) => f.num(x.good) },
            {
              label: "Damaged",
              numeric: true,
              render: (x: any) => f.num(x.damaged),
            },
            {
              label: "Value",
              numeric: true,
              render: (x: any) => f.money(x.value),
            },
          ]}
        />
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title={`Idle stock (never booked ${w.span})`}>
          <DataTable
            rows={d.idle_products}
            empty="Every active product was booked at least once."
            cols={[
              { label: "Product", render: (p: any) => p.name },
              {
                label: "Stock",
                numeric: true,
                render: (p: any) => f.num(p.stock),
              },
              {
                label: "Cost value",
                numeric: true,
                render: (p: any) => f.money(p.value),
              },
            ]}
          />
        </Section>
        <Section title={`Stock added ${w.span}`}>
          <DataTable
            rows={d.additions}
            empty={`No new stock was added ${w.span}.`}
            cols={[
              { label: "Product", render: (p: any) => p.name },
              {
                label: "Quantity",
                numeric: true,
                render: (p: any) => f.num(p.quantity),
              },
              {
                label: "Cost value",
                numeric: true,
                render: (p: any) => f.money(p.value),
              },
            ]}
          />
        </Section>
      </div>

      <Section title="Condition and handover checks" icon={AlertTriangle}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
          {[
            [
              "Checks done",
              `${f.num(c.checks)}`,
              `${f.num(c.check_outs)} out · ${f.num(c.check_ins)} in`,
            ],
            ["With issues", f.num(c.with_issues), null],
            ["Incomplete returns", f.num(c.incomplete), null],
            ["Still unresolved", f.num(c.unresolved), null],
          ].map(([k, v, note]) => (
            <div
              key={k as string}
              className="rounded-xl bg-[var(--bg-app)] p-3"
            >
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {k}
              </p>
              <p className="text-lg font-black text-[var(--text-main)] tabular-nums">
                {v}
              </p>
              {note && (
                <p className="text-xs text-[var(--text-muted)]">{note}</p>
              )}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <DataTable
            rows={c.damaged_returns}
            empty={`No damaged returns recorded ${w.span}.`}
            cols={[
              { label: "Damaged on return", render: (x: any) => x.name },
              {
                label: "Quantity",
                numeric: true,
                render: (x: any) => f.num(x.quantity),
              },
            ]}
          />
          <DataTable
            rows={c.accessory_losses}
            empty="No missing or damaged accessories recorded."
            cols={[
              { label: "Accessory losses", render: (x: any) => x.name },
              {
                label: "Missing",
                numeric: true,
                render: (x: any) => f.num(x.missing),
              },
              {
                label: "Damaged",
                numeric: true,
                render: (x: any) => f.num(x.damaged),
              },
            ]}
          />
        </div>
      </Section>
    </>
  );
}
