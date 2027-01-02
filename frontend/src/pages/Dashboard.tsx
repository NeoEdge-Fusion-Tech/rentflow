import React, { useEffect, useState } from "react";
import {
  CacheAge,
  ListLoading,
  LoadFailed,
  readPageCache,
  writePageCache,
} from "../components/Loading";
import {
  TrendingUp,
  TrendingDown,
  Package,
  Users,
  Calendar,
  ArrowUpRight,
  ArrowDownRight,
  Clock,
  CheckCircle2,
  AlertCircle,
  Wallet,
  Building2,
  ShoppingBag,
  ExternalLink,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
} from "recharts";
import { StatsService, AuthService, EventService, api } from "../api";
import { RevenueDisplay } from "../components/RevenueDisplay";
import { AnnualReportsBanner } from "../components/AnnualReportsBanner";
import { useNotification } from "../context/NotificationContext";
import { Link } from "react-router-dom";
import { canSeeMoney } from "../context/usePermissions";
import { isProfileAllowed } from "../config/marketplaceAccess";

type PlPreset =
  | "today"
  | "month"
  | "last_month"
  | "year"
  | "last_year"
  | "custom";

const PL_PRESETS: { key: PlPreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "month", label: "This Month" },
  { key: "last_month", label: "Last Month" },
  { key: "year", label: "This Year" },
  { key: "last_year", label: "Last Year" },
  { key: "custom", label: "Custom" },
];

const toISODate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

// Inclusive [from, to] range for a preset, as YYYY-MM-DD in local time.
const presetRange = (preset: PlPreset) => {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (preset) {
    case "today":
      return { from: toISODate(now), to: toISODate(now) };
    case "last_month":
      return {
        from: toISODate(new Date(y, m - 1, 1)),
        to: toISODate(new Date(y, m, 0)),
      };
    case "year":
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "last_year":
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case "month":
    default:
      return {
        from: toISODate(new Date(y, m, 1)),
        to: toISODate(new Date(y, m + 1, 0)),
      };
  }
};

const formatRangeDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

const StatCard = ({ title, value, change, icon: Icon, trend }: any) => (
  <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm transition-all duration-300">
    <div className="flex items-center justify-between mb-4">
      <div className="p-2 bg-brand-primary/10 rounded-xl">
        <Icon className="w-6 h-6 text-brand-primary" />
      </div>
      <div
        className={`flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${
          trend === "up"
            ? "bg-emerald-500/10 text-emerald-500"
            : "bg-rose-500/10 text-rose-500"
        }`}
      >
        {trend === "up" ? (
          <ArrowUpRight className="w-3 h-3" />
        ) : (
          <ArrowDownRight className="w-3 h-3" />
        )}
        {change}
      </div>
    </div>
    <h3 className="text-[var(--text-muted)] text-sm font-medium">{title}</h3>
    <p className="text-2xl font-bold text-[var(--text-main)] mt-1">{value}</p>
  </div>
);

export function Dashboard() {
  const { showNotification } = useNotification();
  const [isAdmin, setIsAdmin] = useState(false);
  const [stats, setStats] = useState<any>(null);
  const [orgs, setOrgs] = useState<any[]>([]);
  const [currencySymbol, setCurrencySymbol] = useState(
    localStorage.getItem("currencySymbol") || "$",
  );
  // Coming back: last figures at once (with their age), then updated.
  const cachedDashboard = readPageCache<any>("dashboard");
  const [isLoading, setIsLoading] = useState(!cachedDashboard);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(
    cachedDashboard?.savedAt ?? null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [bookingSettings, setBookingSettings] = useState<any>(null);

  const [plPreset, setPlPreset] = useState<PlPreset>("month");
  const [plRange, setPlRange] = useState(() => presetRange("month"));
  const plRangeValid = Boolean(
    plRange.from && plRange.to && plRange.from <= plRange.to,
  );
  // The monthly chart covers a calendar year: the year the range starts in.
  const plYear = Number(plRange.from?.slice(0, 4)) || new Date().getFullYear();

  const selectPlPreset = (preset: PlPreset) => {
    setPlPreset(preset);
    if (preset !== "custom") setPlRange(presetRange(preset));
  };
  const [plStats, setPlStats] = useState<any>(null);
  const [plMonthly, setPlMonthly] = useState<any[]>([]);
  const [plLoading, setPlLoading] = useState(false);
  // Revenue and profit follow the role's Reports permission (the server
  // refuses this data to roles without it, e.g. Operations).
  const showPl = !isAdmin && canSeeMoney(currentUser);

  const formatCurrency = (amount: number | string, overrideSymbol?: string) => {
    // If a currency symbol is not provided, we try to grab it from local state if available.
    // Assuming currencySymbol is available in the component scope.
    let sym = overrideSymbol || "";
    try {
      sym = sym || currencySymbol || "";
    } catch (e) {}

    const isRWF =
      sym.toUpperCase().includes("RWF") || sym.toUpperCase().includes("RW");
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: isRWF ? 0 : 2,
      maximumFractionDigits: isRWF ? 0 : 2,
    }).format(Number(amount));
  };

  useEffect(() => {
    if (cachedDashboard) {
      const c = cachedDashboard.data;
      setCurrentUser(c.user);
      setIsAdmin(Boolean(c.user?.is_superuser));
      setStats(c.stats);
      if (c.currencySymbol) setCurrencySymbol(c.currencySymbol);
      if (c.bookingSettings) setBookingSettings(c.bookingSettings);
    }
    fetchUserAndStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!showPl || !plRangeValid) return;
    (async () => {
      try {
        setPlLoading(true);
        const res = await EventService.getDashboardStats({
          period: "custom",
          start_date: plRange.from,
          end_date: plRange.to,
        });
        setPlStats(res.data);
      } catch (e) {
        console.error("Failed fetching P&L stats", e);
      } finally {
        setPlLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plRange.from, plRange.to, showPl]);

  useEffect(() => {
    if (!showPl) return;
    EventService.getMonthlyBreakdown({ year: plYear })
      .then((res) => {
        const flattened = res.data.map((m: any) => {
          const currData = m.currencies?.[currencySymbol] || {};
          const rev = currData.total_revenue || 0;
          const projExp = currData.total_project_expenses || 0;
          const genExp = currData.total_general_expenses || 0;
          const prof = currData.total_profit || 0;
          // loss is total_loss

          return {
            ...m,
            revenue: parseFloat(rev),
            expenses: parseFloat(projExp) + parseFloat(genExp),
            profit: parseFloat(prof),
          };
        });
        setPlMonthly(flattened);
      })
      .catch((e) => console.error("Failed fetching monthly P&L breakdown", e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plYear, showPl, currencySymbol]);

  const fetchUserAndStats = async () => {
    if (!savedAt) setIsLoading(true);
    setRefreshing(true);
    setLoadFailed(false);
    let user = null;
    let gotStats: any = null;
    let symbol = "";
    let gotSettings: any = null;
    try {
      const res = await AuthService.getMe();
      user = res.data;
      setCurrentUser(user);
    } catch (e) {
      console.error("Failed fetching user", e);
    }

    if (user?.is_superuser) {
      setIsAdmin(true);
      try {
        const response = await StatsService.getSuperAdminStats();
        setStats(response.data);
        gotStats = response.data;
        symbol = response.data.currency_symbol || "";
        if (response.data.currency_symbol) {
          setCurrencySymbol(response.data.currency_symbol);
        }
      } catch (error) {
        console.error("Failed fetching super admin stats", error);
      }
    } else {
      setIsAdmin(false);
      try {
        const tenantResponse = await StatsService.getTenantStats();
        setStats(tenantResponse.data);
        gotStats = tenantResponse.data;
        symbol = tenantResponse.data.currency_symbol || "";
        if (tenantResponse.data.currency_symbol) {
          setCurrencySymbol(tenantResponse.data.currency_symbol);
        }
        try {
          const settingsRes = await api.get("/inventory/booking-settings/");
          setBookingSettings(settingsRes.data);
          gotSettings = settingsRes.data;
        } catch (se) {
          console.error("Failed fetching booking settings", se);
        }
      } catch (tenantError) {
        console.error("Failed fetching tenant stats", tenantError);
      }
    }
    if (gotStats) {
      writePageCache("dashboard", {
        user,
        stats: gotStats,
        currencySymbol: symbol,
        bookingSettings: gotSettings,
      });
      setSavedAt(null);
    } else if (!savedAt) {
      setLoadFailed(true);
    }
    setRefreshing(false);
    setIsLoading(false);
  };

  if (loadFailed && !stats) {
    return <LoadFailed what="dashboard" onRetry={fetchUserAndStats} />;
  }
  if (isLoading) {
    return (
      <ListLoading
        what="dashboard"
        rows={3}
        rowClassName="h-28"
        onRetry={fetchUserAndStats}
      />
    );
  }

  const isStoreAllowed = isProfileAllowed(currentUser);

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Dashboard Overview
          </h1>
          <CacheAge savedAt={savedAt} refreshing={refreshing} />
          <p className="text-[var(--text-muted)]">
            Welcome back, here's what's happening today.
          </p>
        </div>
        {isStoreAllowed && (
          <div className="flex items-center gap-2">
            <Link
              to="/marketplace"
              className="px-4 py-2.5 bg-brand-primary text-white text-xs font-bold rounded-xl hover:bg-brand-accent transition-colors shadow-sm flex items-center gap-2 shrink-0"
            >
              <ShoppingBag className="w-4 h-4" />
              Event Marketplace
            </Link>
          </div>
        )}
      </div>

      {!isAdmin && currentUser && <AnnualReportsBanner />}

      {!isAdmin && currentUser && isStoreAllowed && (
        <div className="bg-brand-primary/10 border border-brand-primary/20 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold text-brand-primary flex items-center gap-2">
              <Building2 className="w-4 h-4" /> Your Public Marketplace Store
            </h3>
            <p className="text-xs text-brand-primary/80 mt-1">
              Share this link with your customers so they can view and rent your
              products online.
            </p>
          </div>
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto">
            <div className="bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl px-3 py-2 text-xs font-medium text-[var(--text-main)] flex-1 sm:flex-initial truncate max-w-[250px]">
              {window.location.origin}/public/store/
              {bookingSettings?.public_url_slug || currentUser?.organization_id}
            </div>
            <a
              href={`/public/store/${
                bookingSettings?.public_url_slug || currentUser?.organization_id
              }`}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 bg-brand-primary text-white text-xs font-bold rounded-xl hover:bg-brand-accent transition-colors shrink-0 flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Visit Store
            </a>
            <button
              onClick={() => {
                navigator.clipboard.writeText(
                  `${window.location.origin}/public/store/${
                    bookingSettings?.public_url_slug ||
                    currentUser?.organization_id
                  }`,
                );
                showNotification("Store link copied to clipboard!", "success");
              }}
              className="px-4 py-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] text-xs font-bold rounded-xl hover:border-brand-primary/50 transition-colors shrink-0"
            >
              Copy Link
            </button>
            <Link
              to="/rental-settings"
              className="px-4 py-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] text-xs font-bold rounded-xl hover:border-brand-primary/50 transition-colors shrink-0"
            >
              Customize
            </Link>
          </div>
        </div>
      )}

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {isAdmin ? (
          <>
            <StatCard
              title="Total Organizations"
              value={stats?.total_organizations || 0}
              change={0}
              icon={Users}
              trend="up"
            />
            <StatCard
              title="Total Users"
              value={stats?.total_users || 0}
              change={0}
              icon={Users}
              trend="up"
            />
            <StatCard
              title="Active System Bookings"
              value={stats?.active_bookings || 0}
              change={0}
              icon={Calendar}
              trend="up"
            />
            <StatCard
              title="Platform Gross Revenue"
              value={
                <RevenueDisplay
                  amount={`${currencySymbol}${formatCurrency(
                    stats?.platform_revenue || 0,
                  )}`}
                />
              }
              change={0}
              icon={TrendingUp}
              trend="up"
            />
          </>
        ) : (
          <>
            <StatCard
              title="Total Products"
              value={stats?.total_products || 0}
              change={0}
              icon={Package}
              trend="up"
            />
            <StatCard
              title="Active Bookings"
              value={stats?.active_bookings || 0}
              change={0}
              icon={Calendar}
              trend="up"
            />
            <StatCard
              title="Total Clients"
              value={stats?.total_clients || 0}
              change={0}
              icon={Users}
              trend="up"
            />
            <StatCard
              title="Total Vendors"
              value={stats?.total_vendors || 0}
              change={0}
              icon={Building2}
              trend="up"
            />
          </>
        )}
      </div>

      {/* Today's work: no money in it, so every role sees it. */}
      {!isAdmin && stats?.today && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            {
              label: "Going out today",
              value: stats.today.pickups_today,
              icon: ArrowUpRight,
              to: "/bookings",
            },
            {
              label: "Coming back today",
              value: stats.today.returns_today,
              icon: ArrowDownRight,
              to: "/bookings",
            },
            {
              label: "Late returns",
              value: stats.today.late_returns,
              icon: AlertCircle,
              to: "/validation",
              alert: stats.today.late_returns > 0,
            },
            {
              label: "Requests waiting",
              value: stats.today.requests_waiting,
              icon: Clock,
              to: "/bookings",
              alert: stats.today.requests_waiting > 0,
            },
          ].map(({ label, value, icon: Icon, to, alert }) => (
            <Link
              key={label}
              to={to}
              className={`min-w-0 flex items-center gap-3 p-4 rounded-2xl border transition-colors ${
                alert
                  ? "bg-amber-500/10 border-amber-500/30 hover:bg-amber-500/15"
                  : "bg-[var(--bg-surface)] border-[var(--border-soft)] hover:border-brand-primary/40"
              }`}
            >
              <span
                className={`shrink-0 w-10 h-10 rounded-xl flex items-center justify-center ${
                  alert
                    ? "bg-amber-500/20 text-amber-600"
                    : "bg-brand-primary/10 text-brand-primary"
                }`}
              >
                <Icon className="w-5 h-5" />
              </span>
              <span className="min-w-0">
                <span className="block text-2xl font-black text-[var(--text-main)] leading-none">
                  {value ?? 0}
                </span>
                <span className="block text-xs font-bold text-[var(--text-muted)] mt-1 truncate">
                  {label}
                </span>
              </span>
            </Link>
          ))}
        </div>
      )}

      {/* Expenses saved before dates were required (fix list 5). */}
      {showPl && Number(plStats?.undated_expenses) > 0 && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-sm text-amber-800 dark:text-amber-300 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-bold">
            {plStats.undated_expenses} expense
            {plStats.undated_expenses === 1 ? " has" : "s have"} no date
          </span>
          <span>They count in the month they were added. Fix them in:</span>
          {(plStats.undated_projects || []).map((p: any) => (
            <Link
              key={p.event_id}
              to={`/events/${p.event_id}`}
              className="font-bold underline"
            >
              {p.name} ({p.count})
            </Link>
          ))}
        </div>
      )}

      {/* Profit & Loss */}
      {showPl && (
        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm transition-all duration-300 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h3 className="font-bold text-[var(--text-main)]">Profit & Loss</h3>
            <div className="flex flex-col items-stretch sm:items-end gap-2">
              <div className="flex items-center bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-1 overflow-x-auto">
                {PL_PRESETS.map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => selectPlPreset(opt.key)}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors whitespace-nowrap ${
                      plPreset === opt.key
                        ? "bg-brand-primary text-white shadow-sm"
                        : "text-[var(--text-muted)] hover:text-[var(--text-main)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {plPreset === "custom" ? (
                <div className="flex items-center gap-2 text-xs">
                  <label className="flex items-center gap-2 font-bold text-[var(--text-muted)]">
                    From
                    <input
                      type="date"
                      value={plRange.from}
                      max={plRange.to || undefined}
                      onChange={(e) =>
                        setPlRange((r) => ({ ...r, from: e.target.value }))
                      }
                      className="border border-[var(--border-soft)] rounded-xl bg-[var(--bg-app)] text-[var(--text-main)] px-3 py-2 outline-none focus:border-brand-primary"
                    />
                  </label>
                  <label className="flex items-center gap-2 font-bold text-[var(--text-muted)]">
                    To
                    <input
                      type="date"
                      value={plRange.to}
                      min={plRange.from || undefined}
                      onChange={(e) =>
                        setPlRange((r) => ({ ...r, to: e.target.value }))
                      }
                      className="border border-[var(--border-soft)] rounded-xl bg-[var(--bg-app)] text-[var(--text-main)] px-3 py-2 outline-none focus:border-brand-primary"
                    />
                  </label>
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)] font-medium">
                  {plRange.from === plRange.to
                    ? formatRangeDate(plRange.from)
                    : `${formatRangeDate(plRange.from)} – ${formatRangeDate(
                        plRange.to,
                      )}`}
                </p>
              )}
              {plPreset === "custom" && !plRangeValid && (
                <p className="text-xs text-rose-500 font-medium">
                  Pick a start date on or before the end date.
                </p>
              )}
            </div>
          </div>

          {plStats?.currencies &&
            Object.entries(plStats.currencies).map(
              ([sym, stats]: [string, any]) => {
                const tRevenue = stats.total_revenue || 0;
                const tProjExp = stats.total_project_expenses || 0;
                const tGenExp = stats.total_general_expenses || 0;
                const tExp = parseFloat(tProjExp) + parseFloat(tGenExp);
                const tProfit = stats.total_profit || 0;
                const tLoss = stats.total_loss || 0;

                return (
                  <div key={sym} className="mb-6">
                    <h3 className="text-sm font-bold text-[var(--text-main)] mb-3 bg-[var(--bg-app)] inline-block px-3 py-1 rounded-full border border-[var(--border-soft)]">
                      Currency: {sym}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="p-4 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
                        <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                          Total Revenue
                        </p>
                        <p className="text-lg font-black text-[var(--text-main)]">
                          {plLoading ? (
                            "…"
                          ) : (
                            <RevenueDisplay
                              amount={`${sym}${formatCurrency(tRevenue, sym)}`}
                            />
                          )}
                        </p>
                      </div>
                      <div className="p-4 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
                        <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                          Total Expenses
                        </p>
                        <p className="text-lg font-black text-[var(--text-main)]">
                          {plLoading ? (
                            "…"
                          ) : (
                            <RevenueDisplay
                              amount={`${sym}${formatCurrency(tExp, sym)}`}
                            />
                          )}
                        </p>
                        {!plLoading && (
                          <div className="mt-2 space-y-1">
                            <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
                              <span>Projects:</span>
                              <span className="font-bold">
                                <RevenueDisplay
                                  amount={`${sym}${formatCurrency(
                                    tProjExp,
                                    sym,
                                  )}`}
                                />
                              </span>
                            </div>
                            <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
                              <span>General:</span>
                              <span className="font-bold">
                                <RevenueDisplay
                                  amount={`${sym}${formatCurrency(
                                    tGenExp,
                                    sym,
                                  )}`}
                                />
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="p-4 rounded-xl bg-emerald-500/5 border border-emerald-500/10">
                        <p className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                          <TrendingUp className="w-3 h-3" /> Total Profit
                        </p>
                        <p className="text-lg font-black text-emerald-600 dark:text-emerald-400">
                          {plLoading ? (
                            "…"
                          ) : (
                            <RevenueDisplay
                              amount={`${sym}${formatCurrency(tProfit, sym)}`}
                            />
                          )}
                        </p>
                      </div>
                      <div className="p-4 rounded-xl bg-rose-500/5 border border-rose-500/10">
                        <p className="text-[10px] font-black text-rose-600 dark:text-rose-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                          <TrendingDown className="w-3 h-3" /> Total Loss
                        </p>
                        <p className="text-lg font-black text-rose-600 dark:text-rose-400">
                          {plLoading ? (
                            "…"
                          ) : (
                            <RevenueDisplay
                              amount={`${sym}${formatCurrency(tLoss, sym)}`}
                            />
                          )}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              },
            )}

          <div>
            <h4 className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest mb-3">
              Monthly Revenue, Expenses & Profit/Loss — {plYear}
            </h4>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={plMonthly}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border-subtle)"
                  />
                  <XAxis
                    dataKey="label"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "var(--bg-surface)",
                      borderRadius: "12px",
                      border: "1px solid var(--border-soft)",
                      boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.1)",
                      color: "var(--text-main)",
                    }}
                    itemStyle={{ color: "var(--text-main)" }}
                    labelStyle={{ color: "var(--text-muted)" }}
                    formatter={(value: any) =>
                      `${currencySymbol}${formatCurrency(value)}`
                    }
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar
                    dataKey="revenue"
                    name="Revenue"
                    fill="#4f46e5"
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                    dataKey="expenses"
                    name="Expenses"
                    fill="#f43f5e"
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                    dataKey="profit"
                    name="Profit / Loss"
                    fill="#10b981"
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Bookings Chart */}
        <div className="lg:col-span-2 bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm transition-all duration-300">
          <div className="flex items-center justify-between mb-6">
            <h3 className="font-bold text-[var(--text-main)]">Bookings</h3>
            {/* The chart always covers six months: say so, rather than
                offer choices that did nothing (issue 65). */}
            <span className="text-xs font-medium text-[var(--text-muted)]">
              Last 6 months
            </span>
          </div>
          <div className="h-64 sm:h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={stats?.chart_data || []}>
                <defs>
                  <linearGradient
                    id="colorBookings"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="5%" stopColor="#4f46e5" stopOpacity={0.1} />
                    <stop offset="95%" stopColor="#4f46e5" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke="var(--border-subtle)"
                />
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                  dy={10}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                  allowDecimals={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--bg-surface)",
                    borderRadius: "12px",
                    border: "1px solid var(--border-soft)",
                    boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.1)",
                    color: "var(--text-main)",
                  }}
                  itemStyle={{ color: "var(--text-main)" }}
                  labelStyle={{ color: "var(--text-muted)" }}
                />
                <Area
                  type="monotone"
                  dataKey="bookings"
                  stroke="var(--color-brand-accent)"
                  strokeWidth={3}
                  fillOpacity={0.2}
                  fill="var(--color-brand-accent)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Dynamic Activity / Clients Sidebar */}
        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm transition-all duration-300">
          <h3 className="font-bold text-[var(--text-main)] mb-6">
            {isAdmin ? "SaaS Tenants Overview" : "Recent Activity"}
          </h3>
          <div className="space-y-6">
            {isAdmin ? (
              (stats?.organizations_overview || []).length > 0 ? (
                stats.organizations_overview.map((org: any, i: number) => (
                  <div
                    key={org.id || i}
                    className="flex items-center justify-between"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-brand-primary/5 text-brand-primary font-bold flex items-center justify-center rounded-xl">
                        {org.name.substring(0, 2).toUpperCase()}
                      </div>
                      <div>
                        <p className="font-bold text-sm text-[var(--text-main)]">
                          {org.name}
                        </p>
                        <p className="text-xs text-[var(--text-muted)] flex items-center gap-1">
                          {org.total_bookings} Bookings •{" "}
                          <RevenueDisplay
                            amount={`${
                              org.currency_symbol || currencySymbol
                            }${formatCurrency(org.revenue)}`}
                          />
                        </p>
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-sm text-[var(--text-muted)]">
                  No organizations found.
                </div>
              )
            ) : (stats?.recent_activity || []).length > 0 ? (
              stats.recent_activity.map((item: any, i: number) => {
                let Icon = CheckCircle2;
                let colorClass = "text-emerald-500";
                let bgClass = "bg-emerald-500/10";

                if (item.title.toLowerCase().includes("request")) {
                  Icon = Clock;
                  colorClass = "text-amber-500";
                  bgClass = "bg-amber-500/10";
                } else if (item.title.toLowerCase().includes("cancel")) {
                  Icon = AlertCircle;
                  colorClass = "text-rose-500";
                  bgClass = "bg-rose-500/10";
                } else if (item.title.toLowerCase().includes("pick")) {
                  Icon = Package;
                  colorClass = "text-brand-primary";
                  bgClass = "bg-brand-primary/10";
                }

                return (
                  <div key={i} className="flex gap-4 group cursor-default">
                    <div
                      className={`p-2 rounded-xl h-fit transition-colors ${bgClass}`}
                    >
                      <Icon className={`w-5 h-5 ${colorClass}`} />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-[var(--text-main)] group-hover:text-brand-primary transition-colors">
                        {item.title}
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        {item.time}
                      </p>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="text-sm text-[var(--text-muted)]">
                No recent activity found.
              </div>
            )}
          </div>
          <Link
            to={isAdmin ? "/superadmin/organizations" : "/bookings"}
            className="block text-center w-full mt-8 py-2 text-sm font-medium text-brand-primary hover:bg-brand-primary/5 rounded-xl transition-colors"
          >
            {isAdmin ? "View All Tenants" : "View all bookings"}
          </Link>
        </div>
      </div>
    </div>
  );
}
