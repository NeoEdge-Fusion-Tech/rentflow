import React, { useState, useEffect } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  ArrowLeft,
  TrendingUp,
  TrendingDown,
  Plus,
  Trash2,
  Edit2,
  X,
  ListChecks,
  LayoutDashboard,
  Wallet,
  MessageSquare,
  Building2,
  Mail,
  Phone,
  User,
  Copy,
  Paperclip,
  Link2,
  CreditCard,
  HandCoins,
} from "lucide-react";
import { cn } from "@/src/utils";
import { useNotification } from "../context/NotificationContext";
import {
  AuthService,
  EventService,
  ExpenseService,
  VendorService,
  InvoiceService,
  ProjectFeedbackService,
  FeedbackService,
  PROOF_MAX_BYTES,
} from "../api";
import {
  ExpenseFields,
  type ExpenseFormValues,
  emptyExpenseForm,
  expenseFormFrom,
  expensePayload,
  expenseProblem,
  defaultExpenseDate,
} from "../components/ExpenseFields";
import { Linkify } from "../components/Linkify";
import { UndatedNote } from "../components/UndatedNote";
import { ActionMenu } from "../components/ActionMenu";
import { AttachmentsModal } from "../components/AttachmentsPanel";
import {
  ExpenseProof,
  PendingProof,
  uploadPendingProof,
} from "../components/ExpenseProof";
import {
  PayDebtModal,
  isPayableExpense,
  useCanPayBack,
} from "../components/payables/PayDebtModal";
import { FeedbackQrSheet } from "../components/FeedbackQrSheet";
import { ProjectFeedbackPanel } from "../components/ProjectFeedbackPanel";
import { ProjectVendorReviews } from "../components/VendorReviews";
import { RevenueDisplay } from "../components/RevenueDisplay";
import {
  FundingBadge,
  FundingPicker,
  apiError,
} from "../components/payables/FundingPicker";
import type { FundingSource } from "../types";
import { InvoiceMultiSelect } from "../components/InvoiceMultiSelect";
import { ViewProof } from "../components/ViewProof";
import {
  ProjectClientField,
  clientFromInvoices,
} from "../components/ProjectClientField";
import { clientName } from "../utils/clientName";
import { TaskChecklistPanel } from "../components/TaskChecklistPanel";
import {
  ProjectTaskStrip,
  summarizeTasks,
} from "../components/ProjectTaskProgress";
import { canSeeProjectExpenses } from "../context/usePermissions";

type ProjectTab = "overview" | "tasks" | "money" | "feedback";
const PROJECT_TABS: { key: ProjectTab; label: string; icon: any }[] = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "tasks", label: "Tasks", icon: ListChecks },
  { key: "money", label: "Expenses & P&L", icon: Wallet },
  { key: "feedback", label: "Feedback & reviews", icon: MessageSquare },
];

const formatProjectDates = (start: string, end?: string | null) => {
  const f = (d: string) =>
    new Date(d + "T00:00:00").toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  return end && end !== start ? `${f(start)} – ${f(end)}` : f(start);
};

export function EventDetail() {
  const { id } = useParams();
  // ?expense=ID (from Payables) opens that cost once the costs load.
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { showNotification, showConfirm } = useNotification();

  const [event, setEvent] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const defaultCurrencySymbol = localStorage.getItem("currencySymbol") || "$";

  // Edit event modal
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isEditSaving, setIsEditSaving] = useState(false);
  const [linkIds, setLinkIds] = useState<string[] | null>(null);
  const [isLinkSaving, setIsLinkSaving] = useState(false);
  const [editForm, setEditForm] = useState<any>(null);
  const [invoices, setInvoices] = useState<any[]>([]);

  // Expenses
  const [expenses, setExpenses] = useState<any[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);
  const [isAddExpenseOpen, setIsAddExpenseOpen] = useState(false);
  const [isExpenseSaving, setIsExpenseSaving] = useState(false);
  const [editingExpense, setEditingExpense] = useState<any>(null);
  const [pendingProof, setPendingProof] = useState<PendingProof[]>([]);

  const [isCloneExpenseOpen, setIsCloneExpenseOpen] = useState(false);
  const [availableEvents, setAvailableEvents] = useState<any[]>([]);
  const [selectedSourceEvent, setSelectedSourceEvent] = useState<string>("");
  const [isCloningExpense, setIsCloningExpense] = useState(false);

  const [expenseForm, setExpenseForm] =
    useState<ExpenseFormValues>(emptyExpenseForm());

  // Feedback
  const [projectFeedbacks, setProjectFeedbacks] = useState<any[]>([]);
  const [availableForms, setAvailableForms] = useState<any[]>([]);
  const [isAttachFeedbackOpen, setIsAttachFeedbackOpen] = useState(false);
  const [selectedForm, setSelectedForm] = useState<string>("");

  const fetchEvent = async () => {
    if (!id) return;
    try {
      const res = await EventService.get(id);
      setEvent(res.data);
      setEditForm({
        name: res.data.name || "",
        description: res.data.description || "",
        status: res.data.status || "planned",
        start_date: res.data.start_date || "",
        end_date: res.data.end_date || "",
        invoices: (res.data.invoices || []).map(String),
        client: res.data.client ?? null,
      });
    } catch (e) {
      console.error("Failed to fetch event", e);
    }
  };

  const fetchExpenses = async () => {
    if (!id) return;
    try {
      const res = await ExpenseService.getAll({ event: id, page_size: 1000 });
      const list = res.data.results || res.data;
      setExpenses(list);
      const wanted = searchParams.get("expense");
      if (wanted) {
        const exp = list.find((e: any) => String(e.expense_id) === wanted);
        if (exp) openEditExpense(exp);
        searchParams.delete("expense");
        searchParams.set("tab", "money");
        setSearchParams(searchParams, { replace: true });
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchProjectFeedbacks = async () => {
    if (!id) return;
    try {
      const res = await ProjectFeedbackService.getAll({ event: id });
      setProjectFeedbacks(res.data.results || res.data);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    (async () => {
      setIsLoading(true);
      await Promise.all([
        fetchEvent(),
        fetchExpenses(),
        fetchProjectFeedbacks(),
        VendorService.getAll()
          .then((res) => setVendors(res.data.results || res.data))
          .catch(console.error),
        InvoiceService.getAll({ page_size: 500 })
          .then((res) => setInvoices(res.data.results || res.data))
          .catch(console.error),
        FeedbackService.getForms()
          .then((res) => setAvailableForms(res.data.results || res.data))
          .catch(console.error),
      ]);
      setIsLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const formatCurrency = (amount: number | string) => {
    const num = typeof amount === "string" ? parseFloat(amount) : amount;
    return (num || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // --- Event edit ---
  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || isEditSaving) return;
    try {
      setIsEditSaving(true);
      await EventService.patch(id, {
        ...editForm,
        start_date: editForm.start_date || null,
        end_date: editForm.end_date || null,
        invoices: editForm.invoices.map((inv: any) => parseInt(String(inv))),
      });
      setIsEditOpen(false);
      showNotification("Project updated!", "success");
      fetchEvent();
    } catch (err) {
      console.error("Failed to update project", err);
      showNotification("Failed to update project", "error");
    } finally {
      setIsEditSaving(false);
    }
  };

  // --- Invoices linked from the detail page ---
  const saveLinkedInvoices = async () => {
    if (!id || !linkIds || isLinkSaving) return;
    try {
      setIsLinkSaving(true);
      await EventService.patch(id, { invoices: linkIds.map(Number) });
      setLinkIds(null);
      showNotification("Invoices updated", "success");
      fetchEvent();
    } catch (err) {
      console.error("Failed to link invoices", err);
      showNotification("Failed to update invoices", "error");
    } finally {
      setIsLinkSaving(false);
    }
  };

  // --- Expenses ---
  const openAddExpense = () => {
    setEditingExpense(null);
    setExpenseForm(emptyExpenseForm(event));
    setPendingProof([]);
    setIsAddExpenseOpen(true);
  };

  const [receiptsFor, setReceiptsFor] = useState<any | null>(null);
  const [payFor, setPayFor] = useState<any | null>(null);
  const canPayBack = useCanPayBack();
  const payBack = (exp: any) =>
    canPayBack && isPayableExpense(exp) ? () => setPayFor(exp) : undefined;

  const confirmPlanned = async (exp: any) => {
    try {
      await ExpenseService.confirm(exp.expense_id);
      showNotification("Cost confirmed: it now counts as spent.", "success");
      fetchExpenses();
      fetchEvent();
    } catch (e: any) {
      showNotification(
        e?.response?.data?.error || "Couldn't confirm this cost.",
        "error",
      );
    }
  };

  const expenseActions = (exp: any) => [
    ...(exp.planned_amount != null
      ? [
          {
            label: "Confirm cost (spent)",
            icon: Edit2,
            onClick: () => confirmPlanned(exp),
          },
        ]
      : []),
    { label: "Edit", icon: Edit2, onClick: () => openEditExpense(exp) },
    {
      label: "Duplicate",
      icon: Copy,
      onClick: () => handleDuplicateExpense(exp.expense_id),
    },
    {
      label: "Receipts & invoices",
      icon: Paperclip,
      onClick: () => setReceiptsFor(exp),
    },
    ...(payBack(exp)
      ? [
          {
            label:
              Number(exp.amount_outstanding) > 0
                ? `Pay back ${exp.creditor_name}`
                : "Payments to " + exp.creditor_name,
            icon: HandCoins,
            onClick: () => setPayFor(exp),
          },
        ]
      : []),
    {
      label: "Delete",
      icon: Trash2,
      danger: true,
      onClick: () => handleDeleteExpense(exp.expense_id),
    },
  ];

  const openEditExpense = (expense: any) => {
    setEditingExpense(expense);
    setExpenseForm({
      ...expenseFormFrom(expense),
      date: expense.date || defaultExpenseDate(event),
    });
    setPendingProof([]);
    setIsAddExpenseOpen(true);
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || isExpenseSaving) return;
    try {
      setIsExpenseSaving(true);
      const payload = {
        event: parseInt(id),
        ...expensePayload(expenseForm, true),
      };
      const saved = editingExpense
        ? (await ExpenseService.update(editingExpense.expense_id, payload)).data
        : (await ExpenseService.create(payload)).data;
      if (!editingExpense && pendingProof.length && saved?.expense_id) {
        const failed = await uploadPendingProof(
          "expense",
          saved.expense_id,
          pendingProof,
        );
        if (failed.length)
          showNotification(
            `Saved, but these didn't upload: ${failed.join(
              ", ",
            )}. Add them from Receipts.`,
            "warning",
          );
        setPendingProof([]);
      }
      if (saved?.claim_status === "pending") {
        showNotification(
          "Saved. An admin needs to approve this claim before it counts as owed.",
          "info",
        );
      }
      setIsAddExpenseOpen(false);
      setEditingExpense(null);
      showNotification(
        editingExpense ? "Expense updated!" : "Expense added!",
        "success",
      );
      fetchExpenses();
      fetchEvent();
    } catch (err: any) {
      console.error("Failed to save expense", err);
      showNotification(apiError(err, "Failed to save expense"), "error");
    } finally {
      setIsExpenseSaving(false);
    }
  };

  const handleDeleteExpense = (expenseId: number) => {
    showConfirm({
      title: "Delete Expense",
      message: "Remove this expense from the project?",
      type: "danger",
      confirmText: "Delete",
      onConfirm: async () => {
        try {
          await ExpenseService.delete(expenseId);
          showNotification("Expense removed", "success");
          fetchExpenses();
          fetchEvent();
        } catch (err) {
          console.error("Failed to delete expense", err);
          showNotification(apiError(err, "Failed to delete expense"), "error");
        }
      },
    });
  };

  const handleDuplicateExpense = async (expenseId: number) => {
    if (!id || isExpenseSaving) return;
    try {
      setIsExpenseSaving(true);
      await ExpenseService.duplicate({
        target_event: parseInt(id),
        source_expense: expenseId,
      });
      showNotification("Expense duplicated!", "success");
      fetchExpenses();
      fetchEvent();
    } catch (err) {
      console.error("Failed to duplicate expense", err);
      showNotification("Failed to duplicate expense", "error");
    } finally {
      setIsExpenseSaving(false);
    }
  };

  const openCloneExpenseModal = async () => {
    setIsCloneExpenseOpen(true);
    try {
      const res = await EventService.getAll({ page_size: 1000 });
      setAvailableEvents(res.data.results || res.data);
    } catch (e) {
      console.error(e);
      showNotification("Failed to load previous projects", "error");
    }
  };

  const handleCloneExpenses = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !selectedSourceEvent) return;
    try {
      setIsCloningExpense(true);
      await ExpenseService.duplicate({
        target_event: parseInt(id),
        source_event: parseInt(selectedSourceEvent),
      });
      showNotification(
        "Costs copied as Planned. Confirm each one when it is spent.",
        "success",
      );
      setIsCloneExpenseOpen(false);
      fetchExpenses();
      fetchEvent();
    } catch (err) {
      console.error(err);
      showNotification("Failed to clone expenses", "error");
    } finally {
      setIsCloningExpense(false);
    }
  };

  // --- Feedback ---
  const handleAttachFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !selectedForm) return;
    try {
      const res = await ProjectFeedbackService.create({
        event_id: parseInt(id),
        form_id: parseInt(selectedForm),
      });
      setProjectFeedbacks((prev) => [...prev, res.data]);
      setIsAttachFeedbackOpen(false);
      showNotification("Feedback form attached", "success");
      fetchProjectFeedbacks();
    } catch (err) {
      console.error(err);
      showNotification("Failed to attach feedback form", "error");
    }
  };

  const handleRemoveFeedback = async (pfId: number) => {
    if (
      !window.confirm(
        "Are you sure you want to remove this feedback form from the project?",
      )
    )
      return;
    try {
      await ProjectFeedbackService.delete(pfId);
      setProjectFeedbacks((prev) => prev.filter((pf) => pf.id !== pfId));
      showNotification("Feedback form removed.", "success");
    } catch (err) {
      console.error(err);
      showNotification("Failed to remove feedback form.", "error");
    }
  };

  const [qrSheetFor, setQrSheetFor] = useState<any | null>(null);
  // Expenses & P&L: roles with Expenses or Reports (not Operations).
  const [seesExpenses, setSeesExpenses] = useState(true);
  useEffect(() => {
    AuthService.getMe()
      .then((r) => setSeesExpenses(canSeeProjectExpenses(r.data)))
      .catch(() => {});
  }, []);
  const tab = (
    PROJECT_TABS.some((t) => t.key === searchParams.get("tab"))
      ? searchParams.get("tab")
      : "overview"
  ) as ProjectTab;
  const setTab = (t: ProjectTab) => {
    const next = new URLSearchParams(searchParams);
    if (t === "overview") next.delete("tab");
    else next.set("tab", t);
    setSearchParams(next, { replace: true });
  };

  const copyPublicLink = (publicId: string) => {
    const url = `${window.location.origin}/f/${publicId}`;
    navigator.clipboard.writeText(url);
    showNotification("Public link copied to clipboard", "success");
  };

  if (isLoading || !event) {
    return (
      <div className="bg-[var(--bg-surface)] p-12 text-center text-[var(--text-muted)] rounded-2xl border border-[var(--border-soft)]">
        Loading project...
      </div>
    );
  }

  const profit = parseFloat(event.profit) || 0;
  const isProfit = profit >= 0;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate("/events")}
            className="p-2.5 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl text-[var(--text-main)] hover:bg-[var(--bg-app)] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-2xl font-bold text-[var(--text-main)]">
              {event.name}
            </h1>
            <p className="text-[var(--text-muted)] text-sm">
              <span className="capitalize">{event.status}</span>
              {event.start_date &&
                ` · ${formatProjectDates(event.start_date, event.end_date)}`}
              {event.invoices_data && event.invoices_data.length > 0
                ? ` · Linked to ${event.invoices_data.length} invoice${
                    event.invoices_data.length === 1 ? "" : "s"
                  }`
                : ""}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setIsEditOpen(true)}
            className="flex items-center gap-2 px-4 py-2.5 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] font-bold rounded-xl hover:bg-[var(--bg-app)] transition-colors text-sm"
          >
            <Edit2 className="w-4 h-4" /> Edit Project
          </button>
        </div>
      </div>

      <ProjectTaskStrip progress={event.tasks} onOpen={() => setTab("tasks")} />

      {/* Tabs: the project's overview, its tasks, its money, its feedback. */}
      <div
        role="tablist"
        className="flex gap-1 p-1 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl overflow-x-auto"
      >
        {PROJECT_TABS.filter((t) => t.key !== "money" || seesExpenses).map(
          (t) => {
            const count =
              t.key === "tasks"
                ? event.tasks?.open
                : t.key === "money"
                  ? expenses.length
                  : t.key === "feedback"
                    ? projectFeedbacks.length
                    : 0;
            return (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={cn(
                  "flex-1 min-w-fit flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold whitespace-nowrap transition-colors",
                  tab === t.key
                    ? "bg-brand-primary text-white shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)]",
                )}
              >
                <t.icon className="w-4 h-4" />
                {t.label}
                {!!count && (
                  <span
                    className={cn(
                      "px-1.5 py-0.5 rounded-md text-[10px]",
                      tab === t.key
                        ? "bg-white/20"
                        : t.key === "tasks" && event.tasks?.late
                          ? "bg-rose-500/15 text-rose-600"
                          : "bg-[var(--bg-app)]",
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          },
        )}
      </div>

      {tab === "overview" && (
        <>
          {/* The project's client (or the linked invoice's): opens the client. */}
          {event.client_details && (
            <Link
              to={`/clients?client=${event.client_details.client_id}`}
              className="block bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] p-5 hover:border-brand-primary/50 transition-colors"
            >
              <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-3">
                Client
              </p>
              <div className="flex flex-col sm:flex-row sm:items-center gap-x-6 gap-y-2">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="font-bold text-[var(--text-main)]">
                    {event.client_name || clientName(event.client_details)}
                  </span>
                </div>
                {event.client_details.contact_name && (
                  <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
                    <User className="w-4 h-4" />
                    {event.client_details.contact_name}
                  </div>
                )}
                {(event.client_details.email ||
                  event.client_details.contact_email) && (
                  <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
                    <Mail className="w-4 h-4" />
                    {event.client_details.email ||
                      event.client_details.contact_email}
                  </div>
                )}
                {(event.client_details.phone_number ||
                  event.client_details.contact_phone) && (
                  <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
                    <Phone className="w-4 h-4" />
                    {event.client_details.phone_number ||
                      event.client_details.contact_phone}
                  </div>
                )}
              </div>
            </Link>
          )}

          {/* Summary cards: money, for roles that may see it. */}
          {!event.money_hidden && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] shadow-sm">
                <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                  Revenue
                </p>
                <p className="text-xl font-black text-[var(--text-main)]">
                  <RevenueDisplay
                    amount={`${defaultCurrencySymbol}${formatCurrency(
                      event.revenue,
                    )}`}
                  />
                </p>
              </div>
              <div className="bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] shadow-sm">
                <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                  Total Expenses
                </p>
                <p className="text-xl font-black text-[var(--text-main)]">
                  <RevenueDisplay
                    amount={`${defaultCurrencySymbol}${formatCurrency(
                      event.total_expenses,
                    )}`}
                  />
                </p>
              </div>
              <div className="bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] shadow-sm">
                <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                  {isProfit ? "Profit" : "Loss"}
                </p>
                <p
                  className={cn(
                    "text-xl font-black flex items-center gap-1.5",
                    isProfit ? "text-emerald-500" : "text-rose-500",
                  )}
                >
                  {isProfit ? (
                    <TrendingUp className="w-4 h-4 shrink-0" />
                  ) : (
                    <TrendingDown className="w-4 h-4 shrink-0" />
                  )}
                  <RevenueDisplay
                    amount={`${defaultCurrencySymbol}${formatCurrency(
                      Math.abs(profit),
                    )}`}
                  />
                </p>
                {/* Profit counts what was invoiced, paid or not. */}
                {Number(event.amount_unpaid) > 0 && (
                  <div className="mt-1 flex items-center gap-1 text-xs font-bold text-amber-600">
                    <RevenueDisplay
                      hideToggle
                      className="inline-flex"
                      amount={`${defaultCurrencySymbol}${formatCurrency(
                        event.amount_unpaid,
                      )}`}
                    />
                    still unpaid
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Invoices */}
          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] p-6 mt-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                Invoices
              </h3>
              {linkIds === null && (
                <button
                  onClick={() =>
                    setLinkIds(
                      (event.invoices || []).map((v: any) => String(v)),
                    )
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-black text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl hover:bg-[var(--bg-surface)] transition-colors shadow-sm"
                >
                  <Link2 className="w-3 h-3" />
                  {event.invoices_data?.length
                    ? "Manage invoices"
                    : "Link invoices"}
                </button>
              )}
            </div>
            {linkIds !== null && (
              <div className="mb-4 space-y-3">
                <InvoiceMultiSelect
                  invoices={invoices}
                  value={linkIds}
                  onChange={setLinkIds}
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setLinkIds(null)}
                    disabled={isLinkSaving}
                    className="px-4 py-2 text-sm font-bold text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={saveLinkedInvoices}
                    disabled={isLinkSaving}
                    className="px-4 py-2 text-sm font-bold rounded-xl bg-brand-primary text-[var(--text-on-brand)] hover:opacity-90 transition-opacity disabled:opacity-60"
                  >
                    {isLinkSaving ? "Saving…" : "Save invoices"}
                  </button>
                </div>
              </div>
            )}
            {linkIds !== null ? null : !event.invoices_data ||
              event.invoices_data.length === 0 ? (
              <div className="text-center py-10 text-[var(--text-muted)] bg-[var(--bg-app)] rounded-xl border border-dashed border-[var(--border-soft)]">
                No invoices linked.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {event.invoices_data.map((inv: any) => (
                  <div
                    key={inv.invoice_id}
                    onClick={() => navigate(`/invoices/${inv.invoice_id}`)}
                    className="p-4 border border-[var(--border-soft)] rounded-xl bg-[var(--bg-app)] shadow-sm cursor-pointer hover:border-brand-primary/50 transition-colors"
                  >
                    <div className="flex justify-between items-center mb-1">
                      <h4 className="font-bold text-[var(--text-main)] truncate">
                        {inv.invoice_number}
                      </h4>
                      {inv.total_amount != null && (
                        <span className="text-sm font-bold text-[var(--text-main)]">
                          <RevenueDisplay
                            amount={`${defaultCurrencySymbol}${formatCurrency(
                              inv.total_amount,
                            )}`}
                          />
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {tab === "tasks" && (
        <TaskChecklistPanel
          eventId={event.event_id}
          eventName={event.name}
          startDate={event.start_date}
          endDate={event.end_date}
          onTasksChange={(tasks) =>
            setEvent((prev: any) =>
              prev ? { ...prev, tasks: summarizeTasks(tasks) } : prev,
            )
          }
        />
      )}

      {tab === "money" && seesExpenses && (
        <>
          {/* Profit & Loss */}
          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                Expenses
              </h3>
              <div className="flex gap-2">
                <button
                  onClick={openCloneExpenseModal}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-black text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl hover:bg-[var(--bg-surface)] transition-colors shadow-sm"
                >
                  <Plus className="w-3 h-3" /> Clone from Project
                </button>
                <button
                  onClick={openAddExpense}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-black text-white rounded-xl hover:opacity-90 transition-opacity shadow-sm bg-brand-primary"
                >
                  <Plus className="w-3 h-3" /> Add Expense
                </button>
              </div>
            </div>

            {expenses.length === 0 ? (
              <div className="text-center py-10 text-[var(--text-muted)] bg-[var(--bg-app)] rounded-xl border border-dashed border-[var(--border-soft)]">
                No expenses logged yet.
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="text-[var(--text-muted)] text-xs uppercase tracking-wider border-b border-[var(--border-soft)]">
                        <th className="py-2 pr-4 font-bold">Expense</th>
                        <th className="py-2 pr-4 font-bold">Paid to</th>
                        <th className="py-2 pr-4 font-bold">Date</th>
                        <th className="py-2 pr-4 font-bold">Description</th>
                        <th className="py-2 pr-4 font-bold text-right">
                          Amount
                        </th>
                        <th className="py-2 pr-0 font-bold text-right">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {expenses.map((exp: any) => (
                        <tr
                          key={exp.expense_id}
                          onClick={() => openEditExpense(exp)}
                          className="cursor-pointer hover:bg-[var(--bg-app)]/50 transition-colors group"
                        >
                          <td className="py-3 pr-4 font-bold text-[var(--text-main)] group-hover:text-brand-primary transition-colors">
                            <div>
                              <span>{exp.name}</span>
                              <div className="mt-0.5">
                                <FundingBadge
                                  expense={exp}
                                  currencySymbol={defaultCurrencySymbol}
                                  onPay={payBack(exp)}
                                />
                                <ViewProof url={exp.proof_url} />
                              </div>
                              {exp.expense_type === "vendor" &&
                                (() => {
                                  const bPct =
                                    exp.before_event_payment_percentage ??
                                    exp.vendor_details
                                      ?.effective_before_event_payment_percentage ??
                                    exp.vendor_details
                                      ?.before_event_payment_percentage ??
                                    70;
                                  const aPct =
                                    exp.after_event_payment_percentage ??
                                    exp.vendor_details
                                      ?.effective_after_event_payment_percentage ??
                                    exp.vendor_details
                                      ?.after_event_payment_percentage ??
                                    30;
                                  const bAmt =
                                    exp.before_event_amount ??
                                    (Number(exp.amount) * bPct) / 100;
                                  const aAmt =
                                    exp.after_event_amount ??
                                    (Number(exp.amount) * aPct) / 100;

                                  return (
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-[11px] font-normal text-[var(--text-muted)]">
                                      <span>
                                        Before:{" "}
                                        <span className="font-semibold text-[var(--text-main)]">
                                          {defaultCurrencySymbol}
                                          {formatCurrency(bAmt)}
                                        </span>{" "}
                                        ({bPct}%)
                                      </span>
                                      <span>•</span>
                                      <span>
                                        After:{" "}
                                        <span className="font-semibold text-[var(--text-main)]">
                                          {defaultCurrencySymbol}
                                          {formatCurrency(aAmt)}
                                        </span>{" "}
                                        ({aPct}%)
                                      </span>
                                    </div>
                                  );
                                })()}
                            </div>
                          </td>
                          <td className="py-3 pr-4">
                            <span className="text-sm text-[var(--text-main)]">
                              {exp.vendor_details?.business_name || "—"}
                            </span>
                          </td>
                          <td className="py-3 pr-4 text-[var(--text-muted)]">
                            {exp.date ? (
                              new Date(exp.date).toLocaleDateString()
                            ) : (
                              <UndatedNote
                                createdAt={exp.created_at}
                                onFix={() => openEditExpense(exp)}
                              />
                            )}
                          </td>
                          <td className="py-3 pr-4 text-[var(--text-muted)] max-w-xs truncate">
                            <Linkify text={exp.description} />
                          </td>
                          <td className="py-3 pr-4 text-right font-bold text-[var(--text-main)] flex items-center justify-end">
                            {exp.planned_amount != null ? (
                              <span
                                className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5"
                                title="Copied from another project. Not counted until you confirm it."
                              >
                                Planned · last time {defaultCurrencySymbol}
                                {formatCurrency(exp.planned_amount)}
                              </span>
                            ) : (
                              <RevenueDisplay
                                amount={`${defaultCurrencySymbol}${formatCurrency(
                                  exp.amount,
                                )}`}
                              />
                            )}
                          </td>
                          <td
                            className="py-3 pr-0 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ActionMenu items={expenseActions(exp)} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="md:hidden divide-y divide-[var(--border-subtle)]">
                  {expenses.map((exp: any) => (
                    <div
                      key={exp.expense_id}
                      onClick={() => openEditExpense(exp)}
                      className="p-4 cursor-pointer hover:bg-[var(--bg-app)] transition-colors group"
                    >
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div>
                          <p className="font-bold text-[var(--text-main)] text-sm group-hover:text-brand-primary transition-colors">
                            {exp.name}
                          </p>
                          <FundingBadge
                            expense={exp}
                            currencySymbol={defaultCurrencySymbol}
                            onPay={payBack(exp)}
                          />
                          <ViewProof url={exp.proof_url} />
                          {exp.vendor_details?.business_name && (
                            <p className="mt-1 text-xs text-[var(--text-muted)]">
                              Paid to {exp.vendor_details.business_name}
                            </p>
                          )}
                          {exp.expense_type === "vendor" &&
                            (() => {
                              const bPct =
                                exp.before_event_payment_percentage ??
                                exp.vendor_details
                                  ?.effective_before_event_payment_percentage ??
                                exp.vendor_details
                                  ?.before_event_payment_percentage ??
                                70;
                              const aPct =
                                exp.after_event_payment_percentage ??
                                exp.vendor_details
                                  ?.effective_after_event_payment_percentage ??
                                exp.vendor_details
                                  ?.after_event_payment_percentage ??
                                30;
                              const bAmt =
                                exp.before_event_amount ??
                                (Number(exp.amount) * bPct) / 100;
                              const aAmt =
                                exp.after_event_amount ??
                                (Number(exp.amount) * aPct) / 100;

                              return (
                                <div className="mt-1.5 text-xs text-[var(--text-muted)] space-y-0.5">
                                  <p>
                                    Before ({bPct}%):{" "}
                                    <span className="font-semibold text-[var(--text-main)]">
                                      {defaultCurrencySymbol}
                                      {formatCurrency(bAmt)}
                                    </span>
                                  </p>
                                  <p>
                                    After ({aPct}%):{" "}
                                    <span className="font-semibold text-[var(--text-main)]">
                                      {defaultCurrencySymbol}
                                      {formatCurrency(aAmt)}
                                    </span>
                                  </p>
                                </div>
                              );
                            })()}
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-bold text-[var(--text-main)] flex items-center justify-end">
                            {exp.planned_amount != null ? (
                              <span
                                className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5"
                                title="Copied from another project. Not counted until you confirm it."
                              >
                                Planned · last time {defaultCurrencySymbol}
                                {formatCurrency(exp.planned_amount)}
                              </span>
                            ) : (
                              <RevenueDisplay
                                amount={`${defaultCurrencySymbol}${formatCurrency(
                                  exp.amount,
                                )}`}
                              />
                            )}
                          </p>
                        </div>
                      </div>
                      <p className="text-xs text-[var(--text-muted)] mb-2">
                        <Linkify text={exp.description} />
                      </p>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-[var(--text-muted)]">
                          {exp.date ? (
                            new Date(exp.date).toLocaleDateString()
                          ) : (
                            <UndatedNote
                              createdAt={exp.created_at}
                              onFix={() => openEditExpense(exp)}
                            />
                          )}
                        </span>
                        <div onClick={(e) => e.stopPropagation()}>
                          <ActionMenu items={expenseActions(exp)} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {tab === "feedback" && (
        <>
          {/* Vendor reviews (punctuality, rating, comment) */}
          {event && <ProjectVendorReviews event={event} expenses={expenses} />}

          {/* Feedback: forms on this project, stats and responses */}
          <ProjectFeedbackPanel
            projectFeedbacks={projectFeedbacks}
            eventName={event?.name}
            onAttach={() => setIsAttachFeedbackOpen(true)}
            onCopyLink={copyPublicLink}
            onPrintQr={setQrSheetFor}
            onRemove={handleRemoveFeedback}
          />
        </>
      )}

      {/* Edit Project Modal */}
      {isEditOpen && editForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Edit Project
              </h2>
              <button
                onClick={() => setIsEditOpen(false)}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form
              onSubmit={handleEditSubmit}
              className="flex-1 flex flex-col min-h-0 overflow-hidden"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Project / Event Name
                  </label>
                  <input
                    required
                    type="text"
                    value={editForm.name}
                    onChange={(e) =>
                      setEditForm({ ...editForm, name: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Description
                  </label>
                  <textarea
                    rows={2}
                    value={editForm.description}
                    onChange={(e) =>
                      setEditForm({ ...editForm, description: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all resize-none"
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Start Date
                    </label>
                    <input
                      type="date"
                      value={editForm.start_date}
                      onChange={(e) =>
                        setEditForm({ ...editForm, start_date: e.target.value })
                      }
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      End Date
                    </label>
                    <input
                      type="date"
                      value={editForm.end_date}
                      min={editForm.start_date || undefined}
                      onChange={(e) =>
                        setEditForm({ ...editForm, end_date: e.target.value })
                      }
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Status
                  </label>
                  <select
                    value={editForm.status}
                    onChange={(e) =>
                      setEditForm({ ...editForm, status: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                  >
                    <option value="planned">Planned</option>
                    <option value="ongoing">Ongoing</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
                <ProjectClientField
                  value={editForm.client}
                  onChange={(client) => setEditForm({ ...editForm, client })}
                />
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Revenue Invoices
                  </label>
                  <InvoiceMultiSelect
                    invoices={invoices}
                    clientId={editForm.client}
                    value={(editForm.invoices as any[]).map(String)}
                    onChange={(ids) =>
                      setEditForm({
                        ...editForm,
                        invoices: ids,
                        client:
                          editForm.client ?? clientFromInvoices(invoices, ids),
                      })
                    }
                  />
                </div>
              </div>

              <div className="p-6 border-t border-[var(--border-soft)] bg-[var(--bg-surface)] shrink-0 flex gap-3">
                <button
                  type="button"
                  onClick={() => setIsEditOpen(false)}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isEditSaving || !editForm.name.trim()}
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isEditSaving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Expense Modal */}
      {isAddExpenseOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                {editingExpense ? "Edit Expense" : "Add Expense"}
              </h2>
              <button
                onClick={() => {
                  setIsAddExpenseOpen(false);
                  setEditingExpense(null);
                }}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form
              onSubmit={handleAddExpense}
              className="flex-1 flex flex-col min-h-0 overflow-hidden"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <ExpenseFields
                  value={expenseForm}
                  onChange={setExpenseForm}
                  vendors={vendors}
                  onVendorCreated={(v) => setVendors((prev) => [...prev, v])}
                  project={event}
                  locked={Number(editingExpense?.amount_repaid) > 0}
                  money={(n) => `${defaultCurrencySymbol}${formatCurrency(n)}`}
                  proof={{
                    target: "expense",
                    objectId: editingExpense?.expense_id ?? null,
                    pending: pendingProof,
                    onPendingChange: setPendingProof,
                  }}
                />
              </div>

              <div className="p-6 border-t border-[var(--border-soft)] bg-[var(--bg-surface)] shrink-0 flex gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setIsAddExpenseOpen(false);
                    setEditingExpense(null);
                  }}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isExpenseSaving || !!expenseProblem(expenseForm)}
                  title={expenseProblem(expenseForm) || undefined}
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isExpenseSaving
                    ? "Saving..."
                    : editingExpense
                      ? "Save Changes"
                      : "Add Expense"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Clone Expense Modal */}
      {isCloneExpenseOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-md border border-[var(--border-soft)] shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Clone Expenses
              </h2>
              <button
                onClick={() => setIsCloneExpenseOpen(false)}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form
              onSubmit={handleCloneExpenses}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Select Source Project{" "}
                    <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={selectedSourceEvent}
                    onChange={(e) => setSelectedSourceEvent(e.target.value)}
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                  >
                    <option value="">Select a previous project...</option>
                    {availableEvents
                      .filter((ev: any) => ev.event_id !== parseInt(id!))
                      .map((ev: any) => (
                        <option key={ev.event_id} value={ev.event_id}>
                          {ev.name}
                        </option>
                      ))}
                  </select>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    This will copy all expenses from the selected project to
                    this one.
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => setIsCloneExpenseOpen(false)}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!selectedSourceEvent || isCloningExpense}
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isCloningExpense ? "Cloning..." : "Clone Expenses"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Attach Feedback Modal */}
      {isAttachFeedbackOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-md border border-[var(--border-soft)] shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Attach Feedback Form
              </h2>
              <button
                onClick={() => setIsAttachFeedbackOpen(false)}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form
              onSubmit={handleAttachFeedback}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Select Template <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={selectedForm}
                    onChange={(e) => setSelectedForm(e.target.value)}
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                  >
                    <option value="">Select a form...</option>
                    {availableForms.map((f: any) => (
                      <option key={f.id} value={f.id}>
                        {f.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAttachFeedbackOpen(false)}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!selectedForm}
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Attach
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payFor && (
        <PayDebtModal
          creditorId={payFor.creditor}
          kind="event"
          expenseId={payFor.expense_id}
          currencySymbol={defaultCurrencySymbol}
          onClose={() => setPayFor(null)}
          onChanged={() => fetchExpenses()}
        />
      )}
      {receiptsFor && (
        <AttachmentsModal
          title="Receipts & invoices"
          subtitle={receiptsFor.name}
          target="expense"
          maxBytes={PROOF_MAX_BYTES}
          objectId={receiptsFor.expense_id}
          kinds={[
            { value: "payment_receipt", label: "Payment receipt" },
            { value: "client_invoice", label: "Invoice" },
          ]}
          onClose={() => setReceiptsFor(null)}
        />
      )}
      {qrSheetFor && event && (
        <FeedbackQrSheet
          url={`${window.location.origin}/f/${qrSheetFor.public_id}`}
          formTitle={qrSheetFor.form?.title || ""}
          eventName={event.name}
          startDate={event.start_date}
          endDate={event.end_date}
          onClose={() => setQrSheetFor(null)}
        />
      )}
    </div>
  );
}
