import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  Briefcase,
  Search,
  Plus,
  Calendar,
  TrendingUp,
  TrendingDown,
  User,
  X,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ArrowUpRight,
  LayoutGrid,
  List,
  Eye,
  EyeOff,
} from "lucide-react";
import { apiErrorMessage, cn } from "@/src/utils";
import { useNotification } from "../context/NotificationContext";
import { EventService, InvoiceService, FeedbackService } from "@/src/api";
import { RevenueDisplay } from "../components/RevenueDisplay";
import { InvoiceMultiSelect } from "../components/InvoiceMultiSelect";
import {
  DateFilterBar,
  DEFAULT_DATE_FILTER,
  DateFilterValue,
  dateFilterParams,
} from "../components/DateFilterBar";
import { ActionMenu } from "../components/ActionMenu";
import { useVisibility } from "../context/VisibilityContext";
import {
  ProjectClientField,
  clientFromInvoices,
} from "../components/ProjectClientField";
import { clientName } from "../utils/clientName";
import { TaskChip } from "../components/ProjectTaskProgress";

const formatDateRange = (start?: string, end?: string) => {
  const s = start ? new Date(start) : null;
  const e = end ? new Date(end) : null;
  const full: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
  };
  if (!s && !e) return "—";
  if (!s || !e) return (s || e)!.toLocaleDateString(undefined, full);
  if (s.getFullYear() === e.getFullYear()) {
    return `${s.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
    })} – ${e.toLocaleDateString(undefined, full)}`;
  }
  return `${s.toLocaleDateString(undefined, full)} – ${e.toLocaleDateString(
    undefined,
    full,
  )}`;
};

export function Events() {
  const navigate = useNavigate();
  const { isRevenueHidden, toggleRevenueVisibility } = useVisibility();
  const { showNotification, showConfirm } = useNotification();
  const [events, setEvents] = useState<any[]>([]);
  // Roles without Reports (e.g. Operations) get projects without money.
  const moneyHidden = events.some((e) => e.money_hidden);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [feedbackForms, setFeedbackForms] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(12); // Adjusted for better grid display
  const [dateFilter, setDateFilter] =
    useState<DateFilterValue>(DEFAULT_DATE_FILTER);
  const [statusFilter, setStatusFilter] = useState("");
  const [totalCount, setTotalCount] = useState(0);
  const [viewType, setViewType] = useState<"card" | "list">(
    (localStorage.getItem("projectsViewType") as "card" | "list") || "card",
  );
  const defaultCurrencySymbol = localStorage.getItem("currencySymbol") || "$";

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [formData, setFormData] = useState({
    name: "",
    description: "",
    status: "planned",
    start_date: "",
    end_date: "",
    invoices: [] as (number | string)[],
    feedback_template_id: "" as number | string,
    client: null as number | null,
  });

  const fetchEvents = async (page = 1) => {
    setIsLoading(true);
    try {
      const response = await EventService.getAll({
        page,
        page_size: itemsPerPage,
        ...dateFilterParams(dateFilter),
        ...(searchTerm.trim() ? { search: searchTerm.trim() } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      });
      setEvents(response.data.results || response.data);
      setTotalCount(
        response.data.count || (response.data.results || response.data).length,
      );
    } catch (e) {
      console.error("Failed to fetch events", e);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchInvoices = async () => {
    try {
      const response = await InvoiceService.getAll({ page_size: 500 });
      setInvoices(response.data.results || response.data);
    } catch (e) {
      console.error(e);
    }
  };

  const fetchForms = async () => {
    try {
      const response = await FeedbackService.getForms();
      setFeedbackForms(response.data.results || response.data);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    // Short pause after typing before searching.
    const t = setTimeout(() => fetchEvents(currentPage), searchTerm ? 350 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, searchTerm, dateFilter, statusFilter]);

  useEffect(() => {
    fetchInvoices();
    fetchForms();
  }, []);

  const formatCurrency = (amount: number | string) => {
    const num = typeof amount === "string" ? parseFloat(amount) : amount;
    return (num || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  const openAddModal = () => {
    setFormData({
      name: "",
      description: "",
      status: "planned",
      start_date: "",
      end_date: "",
      invoices: [],
      feedback_template_id: "",
      client: null,
    });
    setIsModalOpen(true);
  };

  const handleDelete = (id: number) => {
    showConfirm({
      title: "Delete Project",
      message:
        "Are you sure you want to delete this project? Its expenses and task checklist will also be removed.",
      type: "danger",
      confirmText: "Delete",
      onConfirm: async () => {
        try {
          await EventService.delete(id);
          showNotification("Project deleted successfully", "success");
          fetchEvents();
        } catch (e) {
          console.error("Failed to delete project", e);
          showNotification(
            apiErrorMessage(e, "Failed to delete project"),
            "error",
          );
        }
      },
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    try {
      setIsSaving(true);
      const payload = {
        ...formData,
        start_date: formData.start_date || null,
        end_date: formData.end_date || null,
        invoices: formData.invoices.map((inv) => parseInt(String(inv))),
        feedback_template_id: formData.feedback_template_id
          ? parseInt(String(formData.feedback_template_id))
          : null,
      };
      const res = await EventService.create(payload);
      setIsModalOpen(false);
      showNotification("Project created!", "success");
      navigate(`/events/${res.data.event_id}`);
    } catch (error) {
      console.error("Failed to save project", error);
      showNotification("Failed to save project", "error");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Projects
          </h1>
          <p className="text-[var(--text-muted)]">
            Plan each project's tasks and track its profit & loss.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl p-1 shadow-sm mr-2">
            <button
              onClick={() => {
                setViewType("card");
                localStorage.setItem("projectsViewType", "card");
              }}
              className={cn(
                "p-1.5 rounded-lg transition-colors flex items-center justify-center",
                viewType === "card"
                  ? "bg-brand-primary/10 text-brand-primary"
                  : "text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)]",
              )}
              title="Card View"
            >
              <LayoutGrid className="w-5 h-5" />
            </button>
            <button
              onClick={() => {
                setViewType("list");
                localStorage.setItem("projectsViewType", "list");
              }}
              className={cn(
                "p-1.5 rounded-lg transition-colors flex items-center justify-center",
                viewType === "list"
                  ? "bg-brand-primary/10 text-brand-primary"
                  : "text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)]",
              )}
              title="List View"
            >
              <List className="w-5 h-5" />
            </button>
          </div>
          <button
            onClick={openAddModal}
            className="flex items-center justify-center gap-2 bg-brand-primary text-brand-accent px-4 py-2.5 rounded-xl font-bold hover:opacity-90 transition-colors shadow-sm shadow-brand-primary/20"
          >
            <Plus className="w-5 h-5" />
            New Project
          </button>
        </div>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-muted)]" />
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            setCurrentPage(1);
          }}
          placeholder="Search by project, description, client, invoice or vendor…"
          className="w-full pl-10 pr-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all shadow-sm"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <DateFilterBar
          value={dateFilter}
          onChange={(v) => {
            setDateFilter(v);
            setCurrentPage(1);
          }}
          fields={[
            { value: "event", label: "Project dates" },
            { value: "created", label: "Date created" },
            { value: "updated", label: "Last updated" },
          ]}
          sorts={[
            { value: "-created", label: "Newest created" },
            { value: "created", label: "Oldest created" },
            { value: "-event", label: "Latest project date" },
            { value: "event", label: "Earliest project date" },
            { value: "-updated", label: "Recently updated" },
          ]}
        />
        <select
          aria-label="Status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setCurrentPage(1);
          }}
          className="h-10 pl-3 pr-8 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl text-sm font-medium text-[var(--text-main)] outline-none focus:border-brand-primary cursor-pointer"
        >
          <option value="">All statuses</option>
          <option value="planned">Planned</option>
          <option value="ongoing">Ongoing</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-primary"></div>
        </div>
      ) : events.length === 0 ? (
        <div className="text-center py-12 text-[var(--text-muted)] bg-[var(--bg-app)] rounded-2xl border border-dashed border-[var(--border-soft)]">
          No projects found.
        </div>
      ) : viewType === "card" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
          {events.map((ev) => {
            const profit = parseFloat(ev.profit) || 0;
            return (
              <div
                key={ev.event_id}
                onClick={() => navigate(`/events/${ev.event_id}`)}
                className="bg-[var(--bg-surface)] rounded-3xl border border-[var(--border-soft)] p-6 hover:shadow-xl hover:border-brand-primary/10 transition-all group cursor-pointer"
              >
                <div className="flex items-start justify-between mb-4">
                  <div className="p-3 bg-brand-primary/10 rounded-xl text-brand-primary">
                    <Briefcase size={20} />
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider",
                        ev.status === "ongoing"
                          ? "bg-blue-500/10 text-blue-500"
                          : ev.status === "completed"
                            ? "bg-emerald-500/10 text-emerald-500"
                            : ev.status === "cancelled"
                              ? "bg-rose-500/10 text-rose-500"
                              : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                      )}
                    >
                      {ev.status}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(ev.event_id);
                      }}
                      className="p-1 text-[var(--text-muted)] hover:text-rose-500"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <h3 className="text-lg font-bold text-[var(--text-main)] mb-1">
                  {ev.name}
                </h3>
                {(ev.client_name || ev.client_details?.business_name) && (
                  <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] mb-1.5">
                    <User className="w-3.5 h-3.5" />
                    {ev.client_name || clientName(ev.client_details)}
                  </div>
                )}
                {(ev.start_date || ev.end_date) && (
                  <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] mb-4">
                    <Calendar className="w-3.5 h-3.5" />
                    {ev.start_date
                      ? new Date(ev.start_date).toLocaleDateString()
                      : "—"}{" "}
                    -{" "}
                    {ev.end_date
                      ? new Date(ev.end_date).toLocaleDateString()
                      : "—"}
                  </div>
                )}
                <div className="mb-4">
                  <TaskChip progress={ev.tasks} />
                </div>

                {!moneyHidden && (
                  <>
                    <div className="space-y-2 pt-4 border-t border-[var(--border-subtle)]">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-wider shrink-0">
                          Revenue
                        </span>
                        <span className="text-sm font-bold text-[var(--text-main)] text-right truncate flex items-center justify-end">
                          <RevenueDisplay
                            amount={`${defaultCurrencySymbol}${formatCurrency(
                              ev.revenue,
                            )}`}
                          />
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-wider shrink-0">
                          Expenses
                        </span>
                        <span className="text-sm font-bold text-[var(--text-main)] text-right truncate flex items-center justify-end">
                          <RevenueDisplay
                            amount={`${defaultCurrencySymbol}${formatCurrency(
                              ev.total_expenses,
                            )}`}
                          />
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-wider shrink-0">
                          {profit >= 0 ? "Profit" : "Loss"}
                        </span>
                        <span
                          className={cn(
                            "text-sm font-bold flex items-center justify-end gap-1 truncate",
                            profit >= 0 ? "text-emerald-500" : "text-rose-500",
                          )}
                        >
                          {profit >= 0 ? (
                            <TrendingUp className="w-3 h-3 shrink-0" />
                          ) : (
                            <TrendingDown className="w-3 h-3 shrink-0" />
                          )}
                          <RevenueDisplay
                            amount={`${defaultCurrencySymbol}${formatCurrency(
                              Math.abs(profit),
                            )}`}
                          />
                        </span>
                      </div>
                      {Number(ev.amount_unpaid) > 0 && (
                        <div className="flex items-center justify-end gap-1 text-[11px] font-bold text-amber-600">
                          <RevenueDisplay
                            hideToggle
                            className="inline-flex"
                            amount={`${defaultCurrencySymbol}${formatCurrency(
                              ev.amount_unpaid,
                            )}`}
                          />
                          still unpaid
                        </div>
                      )}
                    </div>
                  </>
                )}
                <div className="flex items-center justify-end mt-4">
                  <span className="flex items-center gap-1 text-xs font-bold text-brand-primary">
                    Open Project <ArrowUpRight className="w-3 h-3" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full min-w-[1040px] table-fixed text-left text-sm">
              <colgroup>
                <col className="w-[24%]" />
                <col className="w-[18%]" />
                <col className="w-[17%]" />
                <col className="w-[11%]" />
                <col className="w-[10%]" />
                <col className="w-[10%]" />
                <col className="w-[10%]" />
                <col className="w-14" />
              </colgroup>
              <thead className="bg-[var(--bg-app)]/60">
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-soft)]">
                  <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                    Project Name
                  </th>
                  <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                    Client
                  </th>
                  <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                    Dates
                  </th>
                  <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                    Status
                  </th>
                  <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                    Tasks
                  </th>
                  {!moneyHidden && (
                    <>
                      <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap text-right">
                        Revenue
                      </th>
                      <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap text-right">
                        Expenses
                      </th>
                      <th className="py-3.5 px-5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap text-right">
                        Profit / Loss
                      </th>
                    </>
                  )}
                  <th className="py-3.5 px-3 text-right">
                    {!moneyHidden && (
                      <button
                        onClick={toggleRevenueVisibility}
                        className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface)] transition-colors"
                        title={
                          isRevenueHidden ? "Show amounts" : "Hide amounts"
                        }
                      >
                        {isRevenueHidden ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {events.map((ev) => {
                  const profit = parseFloat(ev.profit) || 0;
                  const client =
                    ev.client_name || clientName(ev.client_details);
                  return (
                    <tr
                      key={ev.event_id}
                      onClick={() => navigate(`/events/${ev.event_id}`)}
                      className="hover:bg-[var(--bg-app)] transition-colors cursor-pointer group align-middle"
                    >
                      <td className="py-4 px-5">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="p-2 bg-brand-primary/10 rounded-lg text-brand-primary shrink-0">
                            <Briefcase size={16} />
                          </div>
                          <span
                            className="font-bold text-[var(--text-main)] line-clamp-2 break-words"
                            title={ev.name}
                          >
                            {ev.name}
                          </span>
                        </div>
                      </td>
                      <td className="py-4 px-5 text-[var(--text-muted)]">
                        <span
                          className="line-clamp-2 break-words"
                          title={client}
                        >
                          {client || "—"}
                        </span>
                      </td>
                      <td className="py-4 px-5 text-[var(--text-muted)] whitespace-nowrap tabular-nums">
                        {formatDateRange(ev.start_date, ev.end_date)}
                      </td>
                      <td className="py-4 px-5">
                        <span
                          className={cn(
                            "inline-block px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider whitespace-nowrap",
                            ev.status === "ongoing"
                              ? "bg-blue-500/10 text-blue-500"
                              : ev.status === "completed"
                                ? "bg-emerald-500/10 text-emerald-500"
                                : ev.status === "cancelled"
                                  ? "bg-rose-500/10 text-rose-500"
                                  : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                          )}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="py-4 px-5">
                        <TaskChip progress={ev.tasks} />
                      </td>
                      {!moneyHidden && (
                        <>
                          <td className="py-4 px-5 font-bold text-[var(--text-main)] whitespace-nowrap tabular-nums">
                            <RevenueDisplay
                              hideToggle
                              className="justify-end"
                              amount={`${defaultCurrencySymbol}${formatCurrency(
                                ev.revenue,
                              )}`}
                            />
                          </td>
                          <td className="py-4 px-5 font-bold text-[var(--text-main)] whitespace-nowrap tabular-nums">
                            <RevenueDisplay
                              hideToggle
                              className="justify-end"
                              amount={`${defaultCurrencySymbol}${formatCurrency(
                                ev.total_expenses,
                              )}`}
                            />
                          </td>
                          <td className="py-4 px-5 font-bold whitespace-nowrap tabular-nums">
                            <div
                              className={cn(
                                "flex items-center justify-end gap-1.5",
                                profit >= 0
                                  ? "text-emerald-500"
                                  : "text-rose-500",
                              )}
                            >
                              {profit >= 0 ? (
                                <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <TrendingDown className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <RevenueDisplay
                                hideToggle
                                amount={`${defaultCurrencySymbol}${formatCurrency(
                                  Math.abs(profit),
                                )}`}
                              />
                            </div>
                            {Number(ev.amount_unpaid) > 0 && (
                              <div className="mt-0.5 flex justify-end gap-1 text-[11px] font-bold text-amber-600">
                                <RevenueDisplay
                                  hideToggle
                                  amount={`${defaultCurrencySymbol}${formatCurrency(
                                    ev.amount_unpaid,
                                  )}`}
                                />
                                unpaid
                              </div>
                            )}
                          </td>
                        </>
                      )}
                      <td className="py-4 px-3 text-right">
                        <ActionMenu
                          label="Project actions"
                          items={[
                            {
                              label: "Open project",
                              icon: ArrowUpRight,
                              onClick: () => navigate(`/events/${ev.event_id}`),
                            },
                            {
                              label: "Delete",
                              icon: Trash2,
                              danger: true,
                              onClick: () => handleDelete(ev.event_id),
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-[var(--border-subtle)]">
            {events.map((ev) => {
              const profit = parseFloat(ev.profit) || 0;
              return (
                <div
                  key={ev.event_id}
                  onClick={() => navigate(`/events/${ev.event_id}`)}
                  className="p-4 hover:bg-[var(--bg-app)] transition-colors cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 bg-brand-primary/10 rounded-lg text-brand-primary shrink-0">
                        <Briefcase size={16} />
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-[var(--text-main)] text-sm truncate">
                          {ev.name}
                        </p>
                        <p className="text-xs text-[var(--text-muted)] truncate">
                          {ev.client_name ||
                            clientName(ev.client_details) ||
                            "—"}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={cn(
                          "px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider whitespace-nowrap",
                          ev.status === "ongoing"
                            ? "bg-blue-500/10 text-blue-500"
                            : ev.status === "completed"
                              ? "bg-emerald-500/10 text-emerald-500"
                              : ev.status === "cancelled"
                                ? "bg-rose-500/10 text-rose-500"
                                : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                        )}
                      >
                        {ev.status}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)] pl-11 mb-3">
                    <span>
                      {ev.start_date
                        ? new Date(ev.start_date).toLocaleDateString()
                        : "—"}{" "}
                      -{" "}
                      {ev.end_date
                        ? new Date(ev.end_date).toLocaleDateString()
                        : "—"}
                    </span>
                    <TaskChip progress={ev.tasks} />
                  </div>

                  {!moneyHidden && (
                    <>
                      <div className="grid grid-cols-3 gap-2 pl-11 pt-2 border-t border-[var(--border-subtle)]">
                        <div className="min-w-0">
                          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-wider">
                            Revenue
                          </p>
                          <p className="text-sm font-bold text-[var(--text-main)] truncate">
                            <RevenueDisplay
                              amount={`${defaultCurrencySymbol}${formatCurrency(
                                ev.revenue,
                              )}`}
                            />
                          </p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-wider">
                            Expenses
                          </p>
                          <p className="text-sm font-bold text-[var(--text-main)] truncate">
                            <RevenueDisplay
                              amount={`${defaultCurrencySymbol}${formatCurrency(
                                ev.total_expenses,
                              )}`}
                            />
                          </p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-wider">
                            {profit >= 0 ? "Profit" : "Loss"}
                          </p>
                          <p
                            className={cn(
                              "text-sm font-bold flex items-center gap-1 truncate",
                              profit >= 0
                                ? "text-emerald-500"
                                : "text-rose-500",
                            )}
                          >
                            {profit >= 0 ? (
                              <TrendingUp className="w-3 h-3 shrink-0" />
                            ) : (
                              <TrendingDown className="w-3 h-3 shrink-0" />
                            )}
                            <RevenueDisplay
                              amount={`${defaultCurrencySymbol}${formatCurrency(
                                Math.abs(profit),
                              )}`}
                            />
                          </p>
                        </div>
                      </div>
                    </>
                  )}
                  <div className="flex justify-end pl-11 pt-1">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(ev.event_id);
                      }}
                      className="p-2 text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!isLoading && totalCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mt-4">
          <div className="flex flex-wrap items-center gap-4">
            <p className="text-sm text-[var(--text-muted)]">
              Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
              {Math.min(currentPage * itemsPerPage, totalCount)} of {totalCount}{" "}
              results
            </p>
            <div className="flex items-center gap-2">
              <label className="text-sm text-[var(--text-muted)]">
                Rows per page:
              </label>
              <select
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="bg-[var(--bg-app)] border border-[var(--border-soft)] rounded px-2 py-1 text-sm text-[var(--text-main)] outline-none focus:border-brand-primary"
              >
                <option value={6}>6</option>
                <option value={9}>9</option>
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="p-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-lg text-[var(--text-main)] hover:bg-[var(--bg-app)] disabled:opacity-50"
              disabled={currentPage === 1}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() =>
                setCurrentPage((p) =>
                  Math.min(Math.ceil(totalCount / itemsPerPage), p + 1),
                )
              }
              className="p-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-lg text-[var(--text-main)] hover:bg-[var(--bg-app)] disabled:opacity-50"
              disabled={currentPage === Math.ceil(totalCount / itemsPerPage)}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                New Project
              </h2>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSubmit}
              className="flex-1 flex flex-col min-h-0 overflow-hidden"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Project / Event Name{" "}
                    <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={formData.name}
                    onChange={(e) =>
                      setFormData({ ...formData, name: e.target.value })
                    }
                    placeholder="e.g. Adebayo Wedding — Sept 2026"
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Description
                  </label>
                  <textarea
                    rows={2}
                    value={formData.description}
                    onChange={(e) =>
                      setFormData({ ...formData, description: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Start Date
                    </label>
                    <input
                      type="date"
                      value={formData.start_date}
                      onChange={(e) =>
                        setFormData({ ...formData, start_date: e.target.value })
                      }
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      End Date
                    </label>
                    <input
                      type="date"
                      value={formData.end_date}
                      min={formData.start_date || undefined}
                      onChange={(e) =>
                        setFormData({ ...formData, end_date: e.target.value })
                      }
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Status
                  </label>
                  <select
                    value={formData.status}
                    onChange={(e) =>
                      setFormData({ ...formData, status: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  >
                    <option value="planned">Planned</option>
                    <option value="ongoing">Ongoing</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>

                <ProjectClientField
                  value={formData.client}
                  onChange={(client) => setFormData({ ...formData, client })}
                />

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Revenue Invoices (optional)
                  </label>
                  <InvoiceMultiSelect
                    invoices={invoices}
                    clientId={formData.client}
                    value={(formData.invoices as any[]).map(String)}
                    onChange={(ids) =>
                      setFormData({
                        ...formData,
                        invoices: ids,
                        client:
                          formData.client ?? clientFromInvoices(invoices, ids),
                      })
                    }
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Feedback Template (optional)
                  </label>
                  <select
                    value={formData.feedback_template_id}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        feedback_template_id: e.target.value,
                      })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  >
                    <option value="">No feedback template selected</option>
                    {feedbackForms.map((form: any) => (
                      <option key={form.id} value={form.id}>
                        {form.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="p-6 border-t border-[var(--border-soft)] bg-[var(--bg-surface)] shrink-0 flex gap-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving || !formData.name.trim()}
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSaving ? "Creating..." : "Create Project"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
