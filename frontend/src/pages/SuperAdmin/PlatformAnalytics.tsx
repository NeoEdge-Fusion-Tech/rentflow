import { useEffect, useMemo, useState } from "react";
import {
  Boxes,
  Briefcase,
  Building2,
  CalendarCheck,
  CalendarRange,
  FileSpreadsheet,
  FileText,
  Truck,
  UserRound,
  Users,
  ArrowDownRight,
  ArrowUpRight,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SuperAdminService } from "../../api";
import { cn } from "../../utils";

type Preset =
  | "today"
  | "7d"
  | "30d"
  | "90d"
  | "month"
  | "last_month"
  | "year"
  | "all"
  | "custom";

const PRESETS: { key: Preset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
  { key: "month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "year", label: "This year" },
  { key: "all", label: "All time" },
  { key: "custom", label: "Custom" },
];

const iso = (d: Date) => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
};

function presetRange(p: Preset): {
  start?: string;
  end?: string;
  all?: string;
} {
  const today = new Date();
  const back = (n: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() - n);
    return d;
  };
  switch (p) {
    case "today":
      return { start: iso(today), end: iso(today) };
    case "7d":
      return { start: iso(back(6)), end: iso(today) };
    case "30d":
      return { start: iso(back(29)), end: iso(today) };
    case "90d":
      return { start: iso(back(89)), end: iso(today) };
    case "month":
      return {
        start: iso(new Date(today.getFullYear(), today.getMonth(), 1)),
        end: iso(today),
      };
    case "last_month":
      return {
        start: iso(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
        end: iso(new Date(today.getFullYear(), today.getMonth(), 0)),
      };
    case "year":
      return {
        start: iso(new Date(today.getFullYear(), 0, 1)),
        end: iso(today),
      };
    case "all":
      return { all: "true", end: iso(today) };
    default:
      return {};
  }
}

// The counts the platform cares most about, in display order.
const CARDS: {
  key: string;
  icon: any;
  tone: string;
}[] = [
  { key: "clients", icon: UserRound, tone: "text-sky-500 bg-sky-500/10" },
  { key: "inventory", icon: Boxes, tone: "text-amber-500 bg-amber-500/10" },
  { key: "vendors", icon: Truck, tone: "text-orange-500 bg-orange-500/10" },
  {
    key: "projects",
    icon: Briefcase,
    tone: "text-violet-500 bg-violet-500/10",
  },
  {
    key: "quotations",
    icon: FileSpreadsheet,
    tone: "text-teal-500 bg-teal-500/10",
  },
  {
    key: "invoices",
    icon: FileText,
    tone: "text-emerald-500 bg-emerald-500/10",
  },
  {
    key: "bookings",
    icon: CalendarCheck,
    tone: "text-rose-500 bg-rose-500/10",
  },
  {
    key: "organizations",
    icon: Building2,
    tone: "text-blue-500 bg-blue-500/10",
  },
  { key: "users", icon: Users, tone: "text-indigo-500 bg-indigo-500/10" },
];

const SERIES: { key: string; label: string; color: string }[] = [
  { key: "clients", label: "Clients", color: "#0ea5e9" },
  { key: "projects", label: "Projects", color: "#8b5cf6" },
  { key: "quotations", label: "Quotations", color: "#14b8a6" },
  { key: "invoices", label: "Invoices", color: "#10b981" },
  { key: "bookings", label: "Bookings", color: "#f43f5e" },
];

const fmtDate = (s: string) =>
  new Date(`${s}T00:00:00`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

type Amounts = { symbol: string; total: number }[];

/** One amount per currency; organizations bill in their own currency. */
function Amount({ rows, tone }: { rows?: Amounts; tone?: string }) {
  const cls = cn("font-black", tone || "text-[var(--text-main)]");
  if (!rows || rows.length === 0) return <p className={cls}>0</p>;
  return (
    <>
      {rows.map((r) => (
        <p key={r.symbol} className={cls}>
          {r.total < 0 ? "−" : ""}
          {r.symbol}
          {Math.abs(r.total).toLocaleString(undefined, {
            maximumFractionDigits: 0,
          })}
        </p>
      ))}
    </>
  );
}

function Figure({
  label,
  rows,
  hint,
  tone,
  children,
}: {
  label: string;
  rows?: Amounts;
  hint?: string;
  tone?: string;
  children?: any;
}) {
  return (
    <div className="p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
      <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {label}
      </p>
      <div className="mt-1 text-base">
        {children ?? <Amount rows={rows} tone={tone} />}
      </div>
      {hint && (
        <p className="text-[11px] text-[var(--text-muted)] mt-0.5">{hint}</p>
      )}
    </div>
  );
}

function Change({ now, before }: { now: number; before: number }) {
  if (!before && !now) return null;
  if (!before)
    return <span className="text-[11px] font-bold text-emerald-600">New</span>;
  const pct = Math.round(((now - before) / before) * 100);
  const up = pct >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex items-center text-[11px] font-bold",
        up ? "text-emerald-600" : "text-rose-500",
      )}
      title={`${before} in the previous period`}
    >
      <Icon className="w-3 h-3" />
      {Math.abs(pct)}%
    </span>
  );
}

/**
 * Platform-wide counts for a date range: what exists across all
 * organizations, what was created in the range, and how that compares with
 * the period just before.
 */
export function PlatformAnalytics({
  organizationId,
}: {
  /** Limit everything to one organization. */
  organizationId?: number | string;
} = {}) {
  const [preset, setPreset] = useState<Preset>("30d");
  const [custom, setCustom] = useState(() => presetRange("30d"));
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const params = useMemo(
    () => ({
      ...(preset === "custom" ? custom : presetRange(preset)),
      ...(organizationId ? { organization: String(organizationId) } : {}),
    }),
    [preset, custom, organizationId],
  );

  useEffect(() => {
    if (preset === "custom" && (!custom.start || !custom.end)) return;
    setLoading(true);
    setError(null);
    SuperAdminService.getAnalytics(params)
      .then((r) => setData(r.data))
      .catch(() => setError("Couldn't load platform analytics."))
      .finally(() => setLoading(false));
  }, [params]);

  const metrics: Record<string, any> = Object.fromEntries(
    (data?.metrics || []).map((m: any) => [m.key, m]),
  );
  const units = metrics.units;
  const isAll = preset === "all";

  return (
    <section className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-main)]">
            {organizationId ? "Analytics" : "Platform analytics"}
          </h2>
          <p className="text-sm text-[var(--text-muted)]">
            {data
              ? `${fmtDate(data.range.start)} – ${fmtDate(data.range.end)}${
                  isAll
                    ? ""
                    : ` · compared with the ${data.range.days} days before`
                }`
              : organizationId
                ? "This organization's activity"
                : "Across all organizations"}
          </p>
        </div>
        <div className="flex flex-col items-start lg:items-end gap-2">
          <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
            {PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  if (p.key === "custom" && preset !== "custom")
                    setCustom(
                      data
                        ? { start: data.range.start, end: data.range.end }
                        : presetRange("30d"),
                    );
                  setPreset(p.key);
                }}
                className={cn(
                  "px-3 h-8 rounded-lg text-xs font-bold transition-colors",
                  preset === p.key
                    ? "bg-[var(--bg-surface)] text-[var(--text-main)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                )}
              >
                {p.key === "custom" && (
                  <CalendarRange className="inline w-3.5 h-3.5 mr-1 -mt-0.5" />
                )}
                {p.label}
              </button>
            ))}
          </div>
          {preset === "custom" && (
            <div className="flex items-center gap-2 text-xs">
              <input
                type="date"
                value={custom.start || ""}
                max={custom.end}
                onChange={(e) =>
                  setCustom({ ...custom, start: e.target.value })
                }
                className="h-9 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)]"
              />
              <span className="text-[var(--text-muted)]">to</span>
              <input
                type="date"
                value={custom.end || ""}
                min={custom.start}
                max={iso(new Date())}
                onChange={(e) => setCustom({ ...custom, end: e.target.value })}
                className="h-9 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)]"
              />
            </div>
          )}
        </div>
      </div>

      {error && <p className="text-sm font-bold text-rose-500">{error}</p>}

      <div
        className={cn(
          "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 transition-opacity",
          loading && "opacity-50",
        )}
      >
        {CARDS.filter((c) => !organizationId || c.key !== "organizations").map(
          ({ key, icon: Icon, tone }) => {
            const m = metrics[key];
            return (
              <div
                key={key}
                className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)]"
              >
                <div className="flex items-center justify-between">
                  <div className={cn("p-2 rounded-xl", tone)}>
                    <Icon className="w-4 h-4" />
                  </div>
                  {m && !isAll && (
                    <Change now={m.in_range} before={m.previous} />
                  )}
                </div>
                <p className="mt-3 text-xs font-medium text-[var(--text-muted)]">
                  {m?.label || key}
                </p>
                <p className="text-2xl font-black text-[var(--text-main)]">
                  {m ? (isAll ? m.total : m.in_range).toLocaleString() : "–"}
                  {!isAll && (
                    <span className="ml-1 text-xs font-bold text-[var(--text-muted)]">
                      new
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {m ? `${m.total.toLocaleString()} in total` : ""}
                  {key === "inventory" && units
                    ? ` · ${units.total.toLocaleString()} units`
                    : ""}
                </p>
              </div>
            );
          },
        )}
      </div>

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)]">
            <h3 className="font-bold text-[var(--text-main)]">
              Created over time
            </h3>
            <p className="text-xs text-[var(--text-muted)] mb-4">
              New records per {data.range.granularity}
            </p>
            <div className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.series}
                  margin={{ top: 0, right: 0, left: -25, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border-soft)"
                  />
                  <XAxis
                    dataKey="label"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                    minTickGap={12}
                  />
                  <YAxis
                    allowDecimals={false}
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                  />
                  <Tooltip
                    cursor={{ fill: "var(--bg-app)" }}
                    contentStyle={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-soft)",
                      borderRadius: "0.75rem",
                      color: "var(--text-main)",
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {SERIES.map((s) => (
                    <Bar
                      key={s.key}
                      dataKey={s.key}
                      name={s.label}
                      stackId="a"
                      fill={s.color}
                      maxBarSize={36}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)] space-y-4">
            <h3 className="font-bold text-[var(--text-main)]">Value</h3>
            {(
              [
                ["invoiced", "Invoiced"],
                ["quoted", "Quoted"],
                ["payments_received", "Payments received"],
              ] as const
            ).map(([k, label]) => (
              <div key={k}>
                <p className="text-xs text-[var(--text-muted)]">{label}</p>
                {data.money[k].length === 0 ? (
                  <p className="text-lg font-black text-[var(--text-main)]">
                    0
                  </p>
                ) : (
                  data.money[k].map((m: any) => (
                    <p
                      key={m.symbol}
                      className="text-lg font-black text-[var(--text-main)]"
                    >
                      {m.symbol}
                      {m.total.toLocaleString(undefined, {
                        maximumFractionDigits: 0,
                      })}
                    </p>
                  ))
                )}
              </div>
            ))}
            <p className="text-[11px] text-[var(--text-muted)]">
              Shown per currency; organizations bill in their own currency.
            </p>
          </div>
        </div>
      )}

      {data?.finance && data?.payables && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)] space-y-3">
            <div>
              <h3 className="font-bold text-[var(--text-main)]">Money</h3>
              <p className="text-xs text-[var(--text-muted)]">
                Cash in and out in this period; what clients owe right now
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              <Figure
                label="Received"
                rows={data.finance.payments_received}
                tone="text-emerald-600"
              />
              <Figure
                label="Expenses"
                rows={data.finance.expenses}
                tone="text-rose-500"
              />
              <Figure label="Net cash" rows={data.finance.net_cash} />
              <Figure
                label="General expenses"
                rows={data.finance.general_expenses}
              />
              <Figure
                label="Project expenses"
                rows={data.finance.project_expenses}
              />
              <Figure label="Invoiced" rows={data.money.invoiced} />
              <Figure
                label="Owed by clients"
                rows={data.finance.receivable}
                hint={`${data.finance.open_invoices} open invoices · now`}
              />
              <Figure
                label="Overdue"
                rows={data.finance.overdue}
                tone="text-rose-500"
                hint={`${data.finance.overdue_invoices} invoices past due`}
              />
              <Figure
                label="Quotation win rate"
                hint={`${data.finance.quotations_won} of ${data.finance.quotations_sent} sent`}
              >
                <p className="font-black text-[var(--text-main)]">
                  {data.finance.quotation_win_rate === null
                    ? "–"
                    : `${data.finance.quotation_win_rate}%`}
                </p>
              </Figure>
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)] space-y-3">
            <div>
              <h3 className="font-bold text-[var(--text-main)]">Payables</h3>
              <p className="text-xs text-[var(--text-muted)]">
                What organizations owe outside people: expenses they paid,
                credit and loans
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              <Figure
                label="Still owed"
                rows={data.payables.outstanding}
                tone="text-brand-primary"
                hint={`${data.payables.creditors_owed} people or vendors · now`}
              />
              <Figure
                label="Paid by others"
                rows={data.payables.owed_to_people}
              />
              <Figure
                label="Bought on credit"
                rows={data.payables.owed_to_vendors}
              />
              <Figure
                label="Loans still owed"
                rows={data.payables.money_received_owed}
              />
              <Figure
                label="Repaid"
                rows={data.payables.repaid_in_range}
                tone="text-emerald-600"
                hint={`${data.payables.repayments_in_range} repayments in period`}
              />
              <Figure
                label="Money received"
                rows={data.payables.money_received_in_range}
                hint="Lent or advanced in period"
              />
              <Figure
                label="Claims awaiting approval"
                rows={data.payables.pending_amount}
                tone="text-amber-600"
                hint={`${data.payables.pending_claims} claims · now`}
              />
            </div>
          </div>
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {(
            [
              ["invoices", "Invoices by status"],
              ["quotations", "Quotations by status"],
              ["projects", "Projects by status"],
              ["bookings", "Bookings by status"],
            ] as const
          ).map(([k, title]) => {
            const rows: any[] = data.status[k];
            const max = Math.max(1, ...rows.map((r) => r.count));
            return (
              <div
                key={k}
                className="p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)]"
              >
                <h3 className="font-bold text-sm text-[var(--text-main)] mb-3">
                  {title}
                </h3>
                {rows.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    None in this period.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {rows.map((r) => (
                      <li key={r.status}>
                        <div className="flex justify-between text-xs">
                          <span className="text-[var(--text-muted)]">
                            {r.label}
                          </span>
                          <span className="font-bold text-[var(--text-main)]">
                            {r.count}
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-[var(--bg-app)] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-brand-primary"
                            style={{ width: `${(r.count / max) * 100}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}

      {data && !organizationId && (
        <div className="p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)]">
          <h3 className="font-bold text-[var(--text-main)]">
            Most active organizations
          </h3>
          <p className="text-xs text-[var(--text-muted)] mb-3">
            Records created in this period
          </p>
          {data.top_organizations.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">
              No activity in this period.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                    <th className="py-2 pr-4 font-bold">Organization</th>
                    <th className="py-2 px-2 font-bold text-right">Projects</th>
                    <th className="py-2 px-2 font-bold text-right">
                      Quotations
                    </th>
                    <th className="py-2 px-2 font-bold text-right">Invoices</th>
                    <th className="py-2 px-2 font-bold text-right">Bookings</th>
                    <th className="py-2 pl-2 font-bold text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {data.top_organizations.map((o: any) => (
                    <tr key={o.id}>
                      <td className="py-2 pr-4 font-semibold text-[var(--text-main)]">
                        <a
                          href={`/superadmin/organizations/${o.id}`}
                          className="hover:text-brand-primary"
                        >
                          {o.name}
                        </a>
                      </td>
                      <td className="py-2 px-2 text-right">{o.projects}</td>
                      <td className="py-2 px-2 text-right">{o.quotations}</td>
                      <td className="py-2 px-2 text-right">{o.invoices}</td>
                      <td className="py-2 px-2 text-right">{o.bookings}</td>
                      <td className="py-2 pl-2 text-right font-black text-[var(--text-main)]">
                        {o.activity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
