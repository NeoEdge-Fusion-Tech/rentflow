import React, { useEffect, useMemo, useState } from "react";
import { RevenueDisplay } from "../../components/RevenueDisplay";
import { useNavigate } from "react-router-dom";
import {
  Building2,
  Search,
  ExternalLink,
  MoreVertical,
  TrendingUp,
  Calendar,
  Users,
  ShieldCheck,
  Filter,
  FileText,
} from "lucide-react";
import { SuperAdminService } from "../../api";
import { SignupInsights, sourceLabel } from "./SignupInsights";

type Joined = "all" | "today" | "7" | "30" | "90" | "year" | "custom";
type Sort = "newest" | "oldest" | "name" | "bookings" | "invoices";

interface OrgStats {
  id: number;
  name: string;
  total_bookings: number;
  revenue: number;
  subscription_plan: string;
  created_at: string;
}

export function Organizations() {
  const navigate = useNavigate();
  const [orgs, setOrgs] = useState<OrgStats[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [sort, setSort] = useState<Sort>("newest");
  const [joined, setJoined] = useState<Joined>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [source, setSource] = useState("");
  const [plan, setPlan] = useState("");
  const currencySymbol = localStorage.getItem("currencySymbol") || "$";

  useEffect(() => {
    fetchOrgs();
  }, []);

  const fetchOrgs = async () => {
    try {
      setIsLoading(true);
      const res = await SuperAdminService.getOrganizations();
      // The API currently returns a simple list, but might need adjustment for the extra fields
      setOrgs(res.data.results || res.data);
    } catch (error) {
      console.error("Failed to fetch organizations", error);
    } finally {
      setIsLoading(false);
    }
  };

  const formatCurrency = (amount: number, symbol: string) => {
    const isNegative = amount < 0;
    const formattedAmount = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(amount));
    return `${isNegative ? "-" : ""}${symbol}${formattedAmount}`;
  };

  const planOf = (o: any) => o.subscription?.plan_name || "Free";
  const sources = useMemo(
    () => [...new Set(orgs.map((o: any) => o.signup_source || ""))].sort(),
    [orgs],
  );
  const plans = useMemo(() => [...new Set(orgs.map(planOf))].sort(), [orgs]);

  const filteredOrgs = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const since: Record<string, number> = {
      today: today.getTime(),
      "7": today.getTime() - 6 * 864e5,
      "30": today.getTime() - 29 * 864e5,
      "90": today.getTime() - 89 * 864e5,
      year: new Date(now.getFullYear(), 0, 1).getTime(),
    };
    const q = searchQuery.toLowerCase();
    const list = orgs.filter((org: any) => {
      if (!org.name.toLowerCase().includes(q)) return false;
      const t = new Date(org.created_at).getTime();
      if (joined === "custom") {
        if (from && t < new Date(`${from}T00:00:00`).getTime()) return false;
        if (to && t >= new Date(`${to}T00:00:00`).getTime() + 864e5)
          return false;
      } else if (joined !== "all" && t < since[joined]) return false;
      if (source && (org.signup_source || "") !== source.replace(/^-$/, ""))
        return false;
      if (plan && planOf(org) !== plan) return false;
      return true;
    });
    const by: Record<Sort, (a: any, b: any) => number> = {
      newest: (a, b) => +new Date(b.created_at) - +new Date(a.created_at),
      oldest: (a, b) => +new Date(a.created_at) - +new Date(b.created_at),
      name: (a, b) => a.name.localeCompare(b.name),
      bookings: (a, b) => (b.total_bookings || 0) - (a.total_bookings || 0),
      invoices: (a, b) => (b.total_invoices || 0) - (a.total_invoices || 0),
    };
    return [...list].sort(by[sort]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgs, searchQuery, joined, from, to, source, plan, sort]);

  const activeFilters =
    (joined !== "all" ? 1 : 0) + (source ? 1 : 0) + (plan ? 1 : 0);
  const clearFilters = () => {
    setJoined("all");
    setFrom("");
    setTo("");
    setSource("");
    setPlan("");
  };
  const field =
    "h-9 px-2.5 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] text-xs font-medium text-[var(--text-main)] outline-none focus:border-brand-primary";

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Organizations
          </h1>
          <p className="text-[var(--text-muted)]">
            Oversee and manage all tenants on the platform.
          </p>
        </div>
      </div>

      {/* Stats Overview */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-indigo-500/10 rounded-xl">
              <Building2 className="w-6 h-6 text-indigo-500" />
            </div>
            <div>
              <p className="text-sm font-medium text-[var(--text-muted)]">
                Total Tenants
              </p>
              <h3 className="text-2xl font-bold text-[var(--text-main)]">
                {orgs.length}
              </h3>
            </div>
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-emerald-500/10 rounded-xl">
              <TrendingUp className="w-6 h-6 text-emerald-500" />
            </div>
            <div>
              <p className="text-sm font-medium text-[var(--text-muted)]">
                Pro Subscriptions
              </p>
              <h3 className="text-2xl font-bold text-[var(--text-main)]">
                {
                  orgs.filter(
                    (o) =>
                      (o as any).subscription?.plan_name?.toLowerCase() ===
                      "pro",
                  ).length
                }
              </h3>
            </div>
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-amber-500/10 rounded-xl">
              <ShieldCheck className="w-6 h-6 text-amber-500" />
            </div>
            <div>
              <p className="text-sm font-medium text-[var(--text-muted)]">
                Active Status
              </p>
              <h3 className="text-2xl font-bold text-[var(--text-main)]">
                {orgs.filter((o: any) => o.is_active !== false).length}
              </h3>
            </div>
          </div>
        </div>
      </div>

      {!isLoading && (
        <SignupInsights orgs={orgs as any} shown={filteredOrgs as any} />
      )}

      {/* Organizations Table */}
      <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
        <div className="p-4 border-b border-[var(--border-subtle)] flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" />
            <input
              type="text"
              placeholder="Search organizations..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm outline-none focus:border-brand-primary placeholder-[var(--text-muted)] transition-all"
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
              className={field}
              aria-label="Sort"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="name">Name A–Z</option>
              <option value="bookings">Most bookings</option>
              <option value="invoices">Most invoices</option>
            </select>
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-label="Filters"
              className={`relative p-2 rounded-xl transition-colors border ${
                showFilters || activeFilters
                  ? "border-brand-primary text-brand-primary"
                  : "border-[var(--border-soft)] text-[var(--text-muted)] hover:bg-[var(--bg-app)]"
              }`}
            >
              <Filter className="w-4 h-4" />
              {activeFilters > 0 && (
                <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-brand-primary text-white text-[10px] font-bold flex items-center justify-center">
                  {activeFilters}
                </span>
              )}
            </button>
          </div>
        </div>
        {showFilters && (
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center gap-2">
            <select
              value={joined}
              onChange={(e) => setJoined(e.target.value as Joined)}
              className={field}
              aria-label="Joined"
            >
              <option value="all">Joined: any time</option>
              <option value="today">Joined today</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="year">This year</option>
              <option value="custom">Between dates…</option>
            </select>
            {joined === "custom" && (
              <>
                <input
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  className={field}
                  aria-label="Joined from"
                />
                <span className="text-xs text-[var(--text-muted)]">to</span>
                <input
                  type="date"
                  value={to}
                  min={from}
                  onChange={(e) => setTo(e.target.value)}
                  className={field}
                  aria-label="Joined to"
                />
              </>
            )}
            <select
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className={field}
              aria-label="Source"
            >
              <option value="">Source: all</option>
              {sources.map((s) => (
                <option key={s || "-"} value={s || "-"}>
                  {sourceLabel(s)}
                </option>
              ))}
            </select>
            <select
              value={plan}
              onChange={(e) => setPlan(e.target.value)}
              className={field}
              aria-label="Plan"
            >
              <option value="">Plan: all</option>
              {plans.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <span className="text-xs text-[var(--text-muted)]">
              {filteredOrgs.length} of {orgs.length}
            </span>
            {activeFilters > 0 && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs font-bold text-brand-primary"
              >
                Clear
              </button>
            )}
          </div>
        )}

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-app)]/50">
              <tr>
                <th className="px-6 py-4 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                  Organization
                </th>
                <th className="px-6 py-4 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                  Plan
                </th>
                <th className="px-6 py-4 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                  Activity
                </th>
                <th className="px-6 py-4 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                  Financials
                </th>
                <th className="px-6 py-4 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                  Joined
                </th>
                <th className="px-6 py-4"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {isLoading ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-8 text-center text-[var(--text-muted)]"
                  >
                    Loading tenants...
                  </td>
                </tr>
              ) : filteredOrgs.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-8 text-center text-[var(--text-muted)]"
                  >
                    No organizations found.
                  </td>
                </tr>
              ) : (
                filteredOrgs.map((org: any) => (
                  <tr
                    key={org.id}
                    className="hover:bg-[var(--bg-app)]/50 transition-colors"
                  >
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-indigo-500/10 rounded-xl flex items-center justify-center">
                          <Building2 className="w-5 h-5 text-indigo-500" />
                        </div>
                        <div>
                          <p
                            className="font-bold text-[var(--text-main)] cursor-pointer hover:text-brand-primary transition-colors"
                            onClick={() =>
                              navigate(`/superadmin/organizations/${org.id}`)
                            }
                          >
                            {org.name}
                          </p>
                          <p className="text-xs text-[var(--text-muted)]">
                            ID: {org.id}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <span
                        className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          (
                            org.subscription?.plan_name || "Free"
                          ).toLowerCase() === "pro"
                            ? "bg-purple-500/10 text-purple-500"
                            : "bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-soft)]"
                        }`}
                      >
                        {org.subscription?.plan_name || "Free"}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                          <Calendar className="w-3 h-3" />
                          <span>{org.total_bookings || 0} Bookings</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                          <FileText className="w-3 h-3" />
                          <span>{org.total_invoices || 0} Invoices</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-3">
                        {org.financials_by_currency ? (
                          org.financials_by_currency.map(
                            (fin: any, i: number) => (
                              <div
                                key={i}
                                className="flex flex-col gap-0.5 border-b border-[var(--border-soft)] last:border-0 pb-2 last:pb-0"
                              >
                                <p className="font-bold text-[var(--text-main)] text-sm">
                                  <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider block">
                                    Revenue ({fin.currency_code})
                                  </span>
                                  {formatCurrency(
                                    fin.revenue || 0,
                                    fin.currency_symbol || currencySymbol,
                                  )}
                                </p>
                                {(fin.expenses || 0) > 0 && (
                                  <p className="text-xs text-[var(--text-muted)] mt-1">
                                    Exp:{" "}
                                    {formatCurrency(
                                      fin.expenses,
                                      fin.currency_symbol || currencySymbol,
                                    )}
                                  </p>
                                )}
                                {((fin.revenue || 0) > 0 ||
                                  (fin.expenses || 0) > 0) && (
                                  <p
                                    className={`text-xs font-medium ${
                                      (fin.revenue || 0) -
                                        (fin.expenses || 0) >=
                                      0
                                        ? "text-emerald-500"
                                        : "text-rose-500"
                                    }`}
                                  >
                                    P/L:{" "}
                                    {formatCurrency(
                                      (fin.revenue || 0) - (fin.expenses || 0),
                                      fin.currency_symbol || currencySymbol,
                                    )}
                                  </p>
                                )}
                              </div>
                            ),
                          )
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <p className="font-bold text-[var(--text-main)] text-sm">
                              <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider block">
                                Revenue
                              </span>
                              {formatCurrency(
                                org.revenue || 0,
                                org.currency?.symbol || currencySymbol,
                              )}
                            </p>
                            {(org.expenses || 0) > 0 && (
                              <p className="text-xs text-[var(--text-muted)] mt-1">
                                Exp:{" "}
                                {formatCurrency(
                                  org.expenses,
                                  org.currency?.symbol || currencySymbol,
                                )}
                              </p>
                            )}
                            {((org.revenue || 0) > 0 ||
                              (org.expenses || 0) > 0) && (
                              <p
                                className={`text-xs font-medium ${
                                  (org.revenue || 0) - (org.expenses || 0) >= 0
                                    ? "text-emerald-500"
                                    : "text-rose-500"
                                }`}
                              >
                                P/L:{" "}
                                {formatCurrency(
                                  (org.revenue || 0) - (org.expenses || 0),
                                  org.currency?.symbol || currencySymbol,
                                )}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <p className="text-sm text-[var(--text-muted)]">
                        {new Date(org.created_at).toLocaleDateString()}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        via {sourceLabel(org.signup_source)}
                      </p>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() =>
                            navigate(`/superadmin/organizations/${org.id}`)
                          }
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-brand-primary bg-brand-primary/5 hover:bg-brand-primary/10 rounded-lg transition-all"
                        >
                          Manage
                          <ExternalLink className="w-3 h-3" />
                        </button>
                        <button className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-lg transition-all">
                          <MoreVertical className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile card list */}
        <div className="md:hidden divide-y divide-[var(--border-subtle)]">
          {isLoading ? (
            <div className="p-8 text-center text-[var(--text-muted)]">
              Loading tenants...
            </div>
          ) : filteredOrgs.length === 0 ? (
            <div className="p-8 text-center text-[var(--text-muted)]">
              No organizations found.
            </div>
          ) : (
            filteredOrgs.map((org: any) => (
              <div
                key={org.id}
                className="p-4 hover:bg-[var(--bg-app)] transition-colors"
              >
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-indigo-500/10 rounded-xl flex items-center justify-center shrink-0">
                      <Building2 className="w-5 h-5 text-indigo-500" />
                    </div>
                    <div>
                      <p
                        className="font-bold text-[var(--text-main)] text-sm cursor-pointer hover:text-brand-primary transition-colors"
                        onClick={() =>
                          navigate(`/superadmin/organizations/${org.id}`)
                        }
                      >
                        {org.name}
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        ID: {org.id}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                        (
                          org.subscription?.plan_name || "Free"
                        ).toLowerCase() === "pro"
                          ? "bg-purple-500/10 text-purple-500"
                          : "bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-soft)]"
                      }`}
                    >
                      {org.subscription?.plan_name || "Free"}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)] pl-11 mb-2">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="w-3 h-3" />
                    {org.total_bookings || 0} Bookings
                  </span>
                  <span className="flex items-center gap-1.5">
                    <FileText className="w-3 h-3" />
                    {org.total_invoices || 0} Invoices
                  </span>
                  <span>
                    Joined {new Date(org.created_at).toLocaleDateString()} · via{" "}
                    {sourceLabel(org.signup_source)}
                  </span>
                </div>
                <div className="pl-11 mb-3 flex flex-wrap gap-3">
                  {org.financials_by_currency ? (
                    org.financials_by_currency.map((fin: any, i: number) => (
                      <div
                        key={i}
                        className="flex flex-col gap-0.5 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg px-3 py-2"
                      >
                        <p className="font-bold text-[var(--text-main)] text-sm">
                          <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider block">
                            Revenue ({fin.currency_code})
                          </span>
                          {formatCurrency(
                            fin.revenue || 0,
                            fin.currency_symbol || currencySymbol,
                          )}
                        </p>
                        {(fin.expenses || 0) > 0 && (
                          <p className="text-xs text-[var(--text-muted)] mt-1">
                            Exp:{" "}
                            {formatCurrency(
                              fin.expenses,
                              fin.currency_symbol || currencySymbol,
                            )}
                          </p>
                        )}
                        {((fin.revenue || 0) > 0 ||
                          (fin.expenses || 0) > 0) && (
                          <p
                            className={`text-xs font-medium ${
                              (fin.revenue || 0) - (fin.expenses || 0) >= 0
                                ? "text-emerald-500"
                                : "text-rose-500"
                            }`}
                          >
                            P/L:{" "}
                            {formatCurrency(
                              (fin.revenue || 0) - (fin.expenses || 0),
                              fin.currency_symbol || currencySymbol,
                            )}
                          </p>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="flex flex-col gap-0.5 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg px-3 py-2">
                      <p className="font-bold text-[var(--text-main)] text-sm">
                        <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider block">
                          Revenue
                        </span>
                        {formatCurrency(
                          org.revenue || 0,
                          org.currency?.symbol || currencySymbol,
                        )}
                      </p>
                      {(org.expenses || 0) > 0 && (
                        <p className="text-xs text-[var(--text-muted)] mt-1">
                          Exp:{" "}
                          {formatCurrency(
                            org.expenses,
                            org.currency?.symbol || currencySymbol,
                          )}
                        </p>
                      )}
                      {((org.revenue || 0) > 0 || (org.expenses || 0) > 0) && (
                        <p
                          className={`text-xs font-medium ${
                            (org.revenue || 0) - (org.expenses || 0) >= 0
                              ? "text-emerald-500"
                              : "text-rose-500"
                          }`}
                        >
                          P/L:{" "}
                          {formatCurrency(
                            (org.revenue || 0) - (org.expenses || 0),
                            org.currency?.symbol || currencySymbol,
                          )}
                        </p>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 pl-11">
                  <button
                    onClick={() =>
                      navigate(`/superadmin/organizations/${org.id}`)
                    }
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-brand-primary bg-brand-primary/5 hover:bg-brand-primary/10 rounded-lg transition-all"
                  >
                    Manage
                    <ExternalLink className="w-3 h-3" />
                  </button>
                  <button className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg transition-all">
                    <MoreVertical className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
