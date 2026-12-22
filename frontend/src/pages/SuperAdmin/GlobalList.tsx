import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { SuperAdminService } from "../../api";
import { cn } from "../../utils";

export interface Option {
  value: string;
  label: string;
}

export interface Column {
  label: string;
  render: (row: any) => any;
  className?: string;
}

interface Props {
  title: string;
  subtitle: string;
  /** Calls the list endpoint with the filter params. */
  fetch: (params: Record<string, string>) => Promise<any>;
  rowKey: (row: any) => string | number;
  columns: Column[];
  searchPlaceholder: string;
  statusOptions: Option[];
  /** More single-choice filters, sent as `param`. */
  extraFilters?: { param: string; label: string; options: Option[] }[];
  /** Which date the range applies to (backend date_field). */
  dateFields: Option[];
  /** The list hides cancelled/trashed records unless asked for. */
  hidesCancelled?: boolean;
}

const RANGES: Option[] = [
  { value: "", label: "Any time" },
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "year", label: "This year" },
  { value: "custom", label: "Custom range" },
];

const iso = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);

function rangeDates(key: string): { from?: string; to?: string } {
  const t = new Date();
  const back = (n: number) =>
    iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - n));
  switch (key) {
    case "today":
      return { from: iso(t), to: iso(t) };
    case "7d":
      return { from: back(6), to: iso(t) };
    case "30d":
      return { from: back(29), to: iso(t) };
    case "90d":
      return { from: back(89), to: iso(t) };
    case "month":
      return {
        from: iso(new Date(t.getFullYear(), t.getMonth(), 1)),
        to: iso(t),
      };
    case "last_month":
      return {
        from: iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)),
        to: iso(new Date(t.getFullYear(), t.getMonth(), 0)),
      };
    case "year":
      return { from: iso(new Date(t.getFullYear(), 0, 1)), to: iso(t) };
    default:
      return {};
  }
}

const PAGE_SIZE = 25;

const control =
  "h-10 px-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";

/** Organization name linking to its page (all global lists use it). */
export function OrgCell({ row }: { row: any }) {
  const id = row.organization_id ?? row.organization;
  const name = row.organization_name || "—";
  return (
    <span className="flex items-center gap-2">
      <Building2 className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
      {id ? (
        <Link
          to={`/superadmin/organizations/${id}`}
          className="font-medium text-[var(--text-main)] hover:text-brand-primary"
        >
          {name}
        </Link>
      ) : (
        <span className="font-medium text-[var(--text-main)]">{name}</span>
      )}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  const tone =
    {
      paid: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
      accepted: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
      converted: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
      returned: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
      successful: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
      issued: "bg-blue-500/10 text-blue-600 border-blue-500/20",
      sent: "bg-blue-500/10 text-blue-600 border-blue-500/20",
      confirmed: "bg-blue-500/10 text-blue-600 border-blue-500/20",
      booked: "bg-blue-500/10 text-blue-600 border-blue-500/20",
      picked_up: "bg-violet-500/10 text-violet-600 border-violet-500/20",
      partially_paid: "bg-amber-500/10 text-amber-700 border-amber-500/20",
      partial: "bg-amber-500/10 text-amber-700 border-amber-500/20",
      pending: "bg-amber-500/10 text-amber-700 border-amber-500/20",
      request: "bg-amber-500/10 text-amber-700 border-amber-500/20",
      returned_incomplete: "bg-rose-500/10 text-rose-600 border-rose-500/20",
      rejected: "bg-rose-500/10 text-rose-600 border-rose-500/20",
      expired: "bg-rose-500/10 text-rose-600 border-rose-500/20",
      failed: "bg-rose-500/10 text-rose-600 border-rose-500/20",
      cancelled: "bg-rose-500/10 text-rose-600 border-rose-500/20",
    }[status] ||
    "bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-soft)]";
  return (
    <span
      className={cn(
        "px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border whitespace-nowrap",
        tone,
      )}
    >
      {(status || "").replace(/_/g, " ")}
    </span>
  );
}

export const money = (sym: string | undefined, v: any) =>
  `${sym || ""}${Number(v || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export const shortDate = (v: any) =>
  v
    ? new Date(v).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";

/**
 * A platform-wide list with search, organization, status, date range,
 * amount range and sorting, all applied on the server.
 */
export function GlobalList({
  title,
  subtitle,
  fetch,
  rowKey,
  columns,
  searchPlaceholder,
  statusOptions,
  extraFilters = [],
  dateFields,
  hidesCancelled,
}: Props) {
  const [orgs, setOrgs] = useState<Option[]>([]);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [organization, setOrganization] = useState("");
  const [status, setStatus] = useState("");
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [dateField, setDateField] = useState<string>(
    dateFields[0]?.value || "created",
  );
  const [range, setRange] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [minAmount, setMinAmount] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  const [ordering, setOrdering] = useState("-created");
  const [showMore, setShowMore] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    SuperAdminService.getOrganizations({ all: "true" })
      .then((r) =>
        setOrgs(
          (r.data.results || r.data)
            .map((o: any) => ({ value: String(o.id), label: o.name }))
            .sort((a: Option, b: Option) => a.label.localeCompare(b.label)),
        ),
      )
      .catch(() => {});
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  const params = useMemo(() => {
    const p: Record<string, string> = { ordering };
    if (debounced) p.search = debounced;
    if (organization) p.organization = organization;
    if (status) p.status = status;
    for (const [k, v] of Object.entries(extra)) if (v) p[k] = String(v);
    const dates = range === "custom" ? { from, to } : rangeDates(range);
    if (dates.from || dates.to) {
      p.date_field = dateField;
      if (dates.from) p.date_from = dates.from;
      if (dates.to) p.date_to = dates.to;
    }
    if (minAmount) p.min_amount = minAmount;
    if (maxAmount) p.max_amount = maxAmount;
    return p;
  }, [
    debounced,
    organization,
    status,
    extra,
    dateField,
    range,
    from,
    to,
    minAmount,
    maxAmount,
    ordering,
  ]);

  // New filters start again from the first page.
  useEffect(() => setPage(1), [params]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    fetch({ ...params, page: String(page), page_size: String(PAGE_SIZE) })
      .then((r) => {
        const d = r.data;
        if (Array.isArray(d)) {
          // Not paginated by the server: page here.
          setCount(d.length);
          setRows(d.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE));
        } else {
          setCount(d.count ?? (d.results || []).length);
          setRows(d.results || []);
        }
      })
      .catch(() => setError("Couldn't load the list."))
      .finally(() => setLoading(false));
  }, [params, page]);

  const active = [
    debounced && {
      key: "search",
      label: `“${debounced}”`,
      clear: () => setSearch(""),
    },
    organization && {
      key: "org",
      label:
        orgs.find((o) => o.value === organization)?.label || "Organization",
      clear: () => setOrganization(""),
    },
    status && {
      key: "status",
      label: statusOptions.find((o) => o.value === status)?.label || status,
      clear: () => setStatus(""),
    },
    ...extraFilters
      .filter((f) => extra[f.param])
      .map((f) => ({
        key: f.param,
        label: `${f.label}: ${f.options.find((o) => o.value === extra[f.param])
          ?.label}`,
        clear: () => setExtra({ ...extra, [f.param]: "" }),
      })),
    range && {
      key: "range",
      label: `${dateFields.find((d) => d.value === dateField)?.label}: ${
        range === "custom"
          ? `${from || "…"} – ${to || "…"}`
          : RANGES.find((r) => r.value === range)?.label
      }`,
      clear: () => setRange(""),
    },
    (minAmount || maxAmount) && {
      key: "amount",
      label: `Amount ${minAmount || "0"} – ${maxAmount || "any"}`,
      clear: () => {
        setMinAmount("");
        setMaxAmount("");
      },
    },
  ].filter(Boolean) as { key: string; label: string; clear: () => void }[];

  const clearAll = () => {
    setSearch("");
    setOrganization("");
    setStatus("");
    setExtra({});
    setRange("");
    setFrom("");
    setTo("");
    setMinAmount("");
    setMaxAmount("");
  };

  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const sortOptions: Option[] = [
    { value: "-created", label: "Newest first" },
    { value: "created", label: "Oldest first" },
    { value: "-updated", label: "Recently updated" },
    { value: "-amount", label: "Highest amount" },
    { value: "amount", label: "Lowest amount" },
    ...dateFields
      .filter((d) => d.value === "paid")
      .map(() => ({ value: "-paid", label: "Recently paid" })),
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-main)]">{title}</h1>
        <p className="text-[var(--text-muted)] text-sm mt-1">{subtitle}</p>
      </div>

      <div className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)] space-y-3">
        <div className="flex flex-col lg:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={searchPlaceholder}
              className={cn(control, "w-full pl-9")}
            />
          </div>
          <select
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            className={cn(control, "lg:w-56")}
          >
            <option value="">All organizations</option>
            {orgs.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className={cn(control, "lg:w-44")}
          >
            <option value="">
              {hidesCancelled ? "Any status (not cancelled)" : "Any status"}
            </option>
            {statusOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={range}
            onChange={(e) => setRange(e.target.value)}
            className={cn(control, "lg:w-40")}
          >
            {RANGES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowMore(!showMore)}
            className={cn(
              control,
              "flex items-center justify-center gap-2 font-bold",
              showMore && "border-brand-primary text-brand-primary",
            )}
          >
            <SlidersHorizontal className="w-4 h-4" /> More
          </button>
        </div>

        {(showMore || range === "custom") && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {range === "custom" && (
              <>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                    From
                  </span>
                  <input
                    type="date"
                    value={from}
                    max={to || undefined}
                    onChange={(e) => setFrom(e.target.value)}
                    className={cn(control, "w-full")}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                    To
                  </span>
                  <input
                    type="date"
                    value={to}
                    min={from || undefined}
                    onChange={(e) => setTo(e.target.value)}
                    className={cn(control, "w-full")}
                  />
                </label>
              </>
            )}
            {showMore && (
              <>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                    Date range applies to
                  </span>
                  <select
                    value={dateField}
                    onChange={(e) => setDateField(e.target.value)}
                    className={cn(control, "w-full")}
                  >
                    {dateFields.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>
                {extraFilters.map((f) => (
                  <label key={f.param} className="space-y-1">
                    <span className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                      {f.label}
                    </span>
                    <select
                      value={extra[f.param] || ""}
                      onChange={(e) =>
                        setExtra({ ...extra, [f.param]: e.target.value })
                      }
                      className={cn(control, "w-full")}
                    >
                      <option value="">Any</option>
                      {f.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <label className="space-y-1">
                  <span className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                    Amount
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min="0"
                      placeholder="Min"
                      value={minAmount}
                      onChange={(e) => setMinAmount(e.target.value)}
                      className={cn(control, "w-full")}
                    />
                    <input
                      type="number"
                      min="0"
                      placeholder="Max"
                      value={maxAmount}
                      onChange={(e) => setMaxAmount(e.target.value)}
                      className={cn(control, "w-full")}
                    />
                  </div>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                    Sort by
                  </span>
                  <select
                    value={ordering}
                    onChange={(e) => setOrdering(e.target.value)}
                    className={cn(control, "w-full")}
                  >
                    {sortOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-bold text-[var(--text-main)]">
            {loading ? "Loading…" : `${count.toLocaleString()} found`}
          </span>
          {active.map((a) => (
            <button
              key={a.key}
              type="button"
              onClick={a.clear}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-brand-primary/10 text-brand-primary font-bold"
            >
              {a.label} <X className="w-3 h-3" />
            </button>
          ))}
          {active.length > 1 && (
            <button
              type="button"
              onClick={clearAll}
              className="font-bold text-[var(--text-muted)] hover:text-[var(--text-main)]"
            >
              Clear all
            </button>
          )}
        </div>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[var(--bg-app)] text-[var(--text-muted)] border-b border-[var(--border-soft)]">
              <tr>
                {columns.map((c) => (
                  <th
                    key={c.label}
                    className={cn(
                      "px-5 py-3 font-semibold whitespace-nowrap",
                      c.className,
                    )}
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody
              className={cn(
                "divide-y divide-[var(--border-soft)]",
                loading && "opacity-50",
              )}
            >
              {error ? (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="px-5 py-12 text-center text-rose-500 font-bold"
                  >
                    {error}
                  </td>
                </tr>
              ) : !loading && rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="px-5 py-12 text-center text-[var(--text-muted)]"
                  >
                    Nothing matches these filters.
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr
                    key={rowKey(row)}
                    className="hover:bg-[var(--bg-app)] transition-colors"
                  >
                    {columns.map((c) => (
                      <td
                        key={c.label}
                        className={cn("px-5 py-3", c.className)}
                      >
                        {c.render(row)}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--border-soft)] text-sm">
            <span className="text-[var(--text-muted)]">
              Page {page} of {pages}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
                className="p-2 rounded-lg border border-[var(--border-soft)] disabled:opacity-40"
                aria-label="Previous page"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
                className="p-2 rounded-lg border border-[var(--border-soft)] disabled:opacity-40"
                aria-label="Next page"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
