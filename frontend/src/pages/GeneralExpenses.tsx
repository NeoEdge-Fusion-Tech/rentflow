import React, { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Plus,
  Search,
  Trash2,
  Edit2,
  ChevronLeft,
  ChevronRight,
  X,
  TrendingUp,
  TrendingDown,
  Calendar,
  Wallet,
  Paperclip,
  HandCoins,
} from "lucide-react";
import { GeneralExpenseService, PROOF_MAX_BYTES } from "@/src/api";
import { useNotification } from "../context/NotificationContext";
import { cn } from "@/src/utils";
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
import { RevenueDisplay } from "../components/RevenueDisplay";
import {
  FundingBadge,
  FundingPicker,
  apiError,
} from "../components/payables/FundingPicker";
import type { FundingSource } from "../types";

// Same list as GeneralExpense.CATEGORY_CHOICES on the server.
const EXPENSE_CATEGORIES = [
  { value: "rent", label: "Rent" },
  { value: "salaries", label: "Salaries and wages" },
  { value: "fuel", label: "Fuel and transport" },
  { value: "repairs", label: "Repairs and maintenance" },
  { value: "equipment", label: "New equipment" },
  { value: "utilities", label: "Power, internet and phone" },
  { value: "marketing", label: "Marketing" },
  { value: "fees", label: "Bank fees and taxes" },
  { value: "other", label: "Other" },
];

export function GeneralExpenses() {
  const { showNotification, showConfirm } = useNotification();
  const [expenses, setExpenses] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [itemsPerPage, setItemsPerPage] = useState(20);

  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [category, setCategory] = useState("");
  const [byCategory, setByCategory] = useState<
    { category: string; label: string; total: string }[]
  >([]);

  const [stats, setStats] = useState<any>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);

  const [formData, setFormData] = useState({
    expense_type: "item",
    vendor: "" as number | string,
    name: "",
    amount: 0 as number | string,
    description: "",
    date: "",
    funding_source: "company" as FundingSource,
    creditor: null as number | null,
    pay_by: "" as string | null,
    category: "other",
  });
  // Part repaid: who is owed can't change any more.
  const [fundingLocked, setFundingLocked] = useState(false);
  // Proof added before a new expense is saved; uploaded right after.
  const [pendingProof, setPendingProof] = useState<PendingProof[]>([]);

  const defaultCurrencySymbol = localStorage.getItem("currencySymbol") || "$";

  const fetchExpenses = async (page = 1) => {
    try {
      setIsLoading(true);
      const params: any = { page, page_size: itemsPerPage };
      if (searchQuery) params.search = searchQuery;
      if (startDate) params.date__gte = startDate;
      if (endDate) params.date__lte = endDate;
      if (category) params.category = category;
      const res = await GeneralExpenseService.getAll(params);
      setExpenses(res.data.results || res.data);
      setTotalCount(res.data.count || (res.data.results || res.data).length);
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchStats = async () => {
    try {
      const res = await GeneralExpenseService.getStats();
      setStats(res.data);
    } catch (e) {
      console.error("Failed to fetch stats", e);
    }
  };

  // ?expense=ID (from Payables) opens that expense, whatever page it's on.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const wanted = searchParams.get("expense");
    if (!wanted) return;
    GeneralExpenseService.get(wanted)
      .then((res) => openEditModal(res.data))
      .catch(() => showNotification("That expense wasn't found.", "error"))
      .finally(() => {
        searchParams.delete("expense");
        setSearchParams(searchParams, { replace: true });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetchExpenses(currentPage);
  }, [currentPage, searchQuery, startDate, endDate, category, itemsPerPage]);

  // Totals per category for the dates picked (issue 74).
  useEffect(() => {
    const params: any = {};
    if (startDate) params.date__gte = startDate;
    if (endDate) params.date__lte = endDate;
    GeneralExpenseService.byCategory(params)
      .then((res) => setByCategory(res.data || []))
      .catch(() => setByCategory([]));
  }, [startDate, endDate, expenses.length]);

  useEffect(() => {
    fetchStats();
  }, []);

  const openAddModal = () => {
    setEditingId(null);
    setFormData({
      expense_type: "item",
      vendor: "",
      name: "",
      amount: 0 as number | string,
      description: "",
      date: "",
      funding_source: "company",
      creditor: null,
      pay_by: "",
      category: "other",
    });
    setFundingLocked(false);
    setPendingProof([]);
    setIsModalOpen(true);
  };

  const [receiptsFor, setReceiptsFor] = useState<any | null>(null);
  const [payFor, setPayFor] = useState<any | null>(null);
  const canPayBack = useCanPayBack();
  const payBack = (exp: any) =>
    canPayBack && isPayableExpense(exp) ? () => setPayFor(exp) : undefined;

  const expenseActions = (exp: any) => [
    { label: "Edit", icon: Edit2, onClick: () => openEditModal(exp) },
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
      onClick: () => handleDelete(exp.general_expense_id),
    },
  ];

  const openEditModal = (expense: any) => {
    setEditingId(expense.general_expense_id);
    setFormData({
      expense_type: expense.expense_type,
      vendor: expense.vendor || "",
      name: expense.name,
      amount: parseFloat(expense.amount),
      description: expense.description || "",
      date: expense.date || "",
      funding_source: expense.funding_source || "company",
      creditor: expense.creditor ?? null,
      pay_by: expense.pay_by || "",
      category: expense.category || "other",
    });
    setFundingLocked(Number(expense.amount_repaid) > 0);
    setPendingProof([]);
    setIsModalOpen(true);
  };

  const handleDelete = (id: number) => {
    showConfirm({
      title: "Delete Expense",
      message: "Are you sure you want to delete this general expense?",
      type: "danger",
      confirmText: "Delete",
      onConfirm: async () => {
        try {
          await GeneralExpenseService.delete(id);
          showNotification("Expense deleted", "success");
          fetchExpenses(currentPage);
          fetchStats();
        } catch (err) {
          console.error(err);
          showNotification(apiError(err, "Failed to delete expense"), "error");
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
        vendor:
          formData.expense_type === "vendor"
            ? parseInt(String(formData.vendor))
            : null,
        date: formData.date || null,
        pay_by:
          formData.funding_source === "company"
            ? null
            : formData.pay_by || null,
      };

      let saved: any;
      if (editingId) {
        saved = (await GeneralExpenseService.update(editingId, payload)).data;
        showNotification("Expense updated", "success");
      } else {
        saved = (await GeneralExpenseService.create(payload)).data;
        showNotification("Expense created", "success");
        if (pendingProof.length && saved?.general_expense_id) {
          const failed = await uploadPendingProof(
            "general_expense",
            saved.general_expense_id,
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
      }
      if (saved?.claim_status === "pending") {
        showNotification(
          "Saved. An admin needs to approve this claim before it counts as owed.",
          "info",
        );
      }
      setIsModalOpen(false);
      fetchExpenses(currentPage);
      fetchStats();
    } catch (err) {
      console.error(err);
      showNotification(apiError(err, "Failed to save expense"), "error");
    } finally {
      setIsSaving(false);
    }
  };

  const formatCurrency = (amount: number | string) => {
    const num = typeof amount === "string" ? parseFloat(amount) : amount;
    return (num || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // The server already sends just this page (page_size above).
  const displayedExpenses = expenses;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            General Expenses
          </h1>
          <p className="text-[var(--text-muted)]">
            Track organization-wide expenses not linked to specific projects.
          </p>
        </div>
        <button
          onClick={openAddModal}
          className="flex items-center justify-center gap-2 bg-brand-primary text-brand-accent px-4 py-2.5 rounded-xl font-bold hover:opacity-90 transition-colors shadow-sm shadow-brand-primary/20"
        >
          <Plus className="w-5 h-5" />
          Add Expense
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <div className="p-2 bg-brand-primary/10 rounded-xl">
              <Wallet className="w-5 h-5 text-brand-primary" />
            </div>
          </div>
          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
            Total General Expenses
          </p>
          <p className="text-2xl font-bold text-[var(--text-main)] flex items-center">
            {stats ? (
              <RevenueDisplay
                amount={`${defaultCurrencySymbol}${formatCurrency(
                  stats.total_amount,
                )}`}
              />
            ) : (
              "…"
            )}
          </p>
        </div>

        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <div className="p-2 bg-amber-500/10 rounded-xl">
              <Calendar className="w-5 h-5 text-amber-500" />
            </div>
          </div>
          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
            This Month
          </p>
          <p className="text-2xl font-bold text-[var(--text-main)] flex items-center">
            {stats ? (
              <RevenueDisplay
                amount={`${defaultCurrencySymbol}${formatCurrency(
                  stats.current_month_amount,
                )}`}
              />
            ) : (
              "…"
            )}
          </p>
        </div>

        <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <div className="p-2 bg-emerald-500/10 rounded-xl">
              <TrendingUp className="w-5 h-5 text-emerald-500" />
            </div>
          </div>
          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
            Total Transactions
          </p>
          <p className="text-2xl font-bold text-[var(--text-main)]">
            {stats ? stats.total_count : "…"}
          </p>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Search expenses..."
            className="w-full pl-10 pr-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all shadow-sm"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              setCurrentPage(1);
            }}
            className="flex-1 min-w-[140px] px-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none focus:ring-2 focus:ring-brand-primary/10 transition-all shadow-sm text-sm"
            placeholder="Start Date"
          />
          <span className="text-[var(--text-muted)]">to</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => {
              setEndDate(e.target.value);
              setCurrentPage(1);
            }}
            className="flex-1 min-w-[140px] px-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none focus:ring-2 focus:ring-brand-primary/10 transition-all shadow-sm text-sm"
            placeholder="End Date"
          />
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setCurrentPage(1);
            }}
            className="min-w-[150px] px-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none text-sm cursor-pointer shadow-sm"
          >
            <option value="">All categories</option>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {byCategory.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-4">
          {byCategory.map((c) => (
            <button
              key={c.category}
              type="button"
              onClick={() => {
                setCategory(category === c.category ? "" : c.category);
                setCurrentPage(1);
              }}
              className={cn(
                "shrink-0 px-3 py-2 rounded-xl border text-left transition-colors",
                category === c.category
                  ? "border-brand-primary bg-brand-primary/10"
                  : "border-[var(--border-soft)] bg-[var(--bg-surface)]",
              )}
            >
              <p className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
                {c.label}
              </p>
              <p className="text-sm font-bold text-[var(--text-main)]">
                {defaultCurrencySymbol}
                {Number(c.total).toLocaleString()}
              </p>
            </button>
          ))}
        </div>
      )}

      <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] overflow-hidden">
        {isLoading ? (
          <div className="p-12 text-center text-[var(--text-muted)]">
            Loading expenses...
          </div>
        ) : expenses.length === 0 ? (
          <div className="p-12 text-center text-[var(--text-muted)]">
            No expenses found.
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="text-[var(--text-muted)] text-xs uppercase tracking-wider border-b border-[var(--border-soft)]">
                    <th className="py-3 px-4 font-bold">Name</th>
                    <th className="py-3 px-4 font-bold">Type</th>
                    <th className="py-3 px-4 font-bold">Date</th>
                    <th className="py-3 px-4 font-bold text-right">Amount</th>
                    <th className="py-3 px-4 font-bold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {displayedExpenses.map((exp: any) => (
                    <tr
                      key={exp.general_expense_id}
                      onClick={() => openEditModal(exp)}
                      className="cursor-pointer hover:bg-[var(--bg-app)] transition-colors group"
                    >
                      <td className="py-3 px-4 font-bold text-[var(--text-main)] group-hover:text-brand-primary transition-colors">
                        {exp.expense_type === "vendor"
                          ? exp.vendor_name
                          : exp.name}
                        {exp.description && (
                          <p className="text-xs text-[var(--text-muted)] mt-0.5 font-normal line-clamp-1">
                            {exp.description}
                          </p>
                        )}
                        <div className="mt-1">
                          <FundingBadge
                            expense={exp}
                            currencySymbol={defaultCurrencySymbol}
                            onPay={payBack(exp)}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded-full text-[10px] font-bold uppercase",
                            exp.expense_type === "vendor"
                              ? "bg-blue-500/10 text-blue-500"
                              : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                          )}
                        >
                          {exp.expense_type}
                        </span>
                        {exp.category_label && (
                          <p className="text-[11px] text-[var(--text-muted)] mt-1">
                            {exp.category_label}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-[var(--text-muted)]">
                        {exp.date
                          ? new Date(exp.date).toLocaleDateString()
                          : "—"}
                      </td>
                      <td className="py-3 px-4 text-right font-bold text-[var(--text-main)] flex items-center justify-end">
                        <RevenueDisplay
                          amount={`${defaultCurrencySymbol}${formatCurrency(
                            exp.amount,
                          )}`}
                        />
                      </td>
                      <td
                        className="py-3 px-4 text-right"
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
              {displayedExpenses.map((exp: any) => (
                <div
                  key={exp.general_expense_id}
                  onClick={() => openEditModal(exp)}
                  className="p-4 cursor-pointer hover:bg-[var(--bg-app)] transition-colors group"
                >
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 bg-[var(--bg-app)] rounded-lg text-[var(--text-muted)] border border-[var(--border-soft)] shrink-0">
                        <Wallet className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-[var(--text-main)] text-sm truncate group-hover:text-brand-primary transition-colors">
                          {exp.expense_type === "vendor"
                            ? exp.vendor_name
                            : exp.name}
                        </p>
                        {exp.description && (
                          <p className="text-xs text-[var(--text-muted)] mt-0.5 line-clamp-1">
                            {exp.description}
                          </p>
                        )}
                        <div className="mt-1">
                          <FundingBadge
                            expense={exp}
                            currencySymbol={defaultCurrencySymbol}
                            onPay={payBack(exp)}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-bold text-[var(--text-main)] flex items-center justify-end">
                        <RevenueDisplay
                          amount={`${defaultCurrencySymbol}${formatCurrency(
                            exp.amount,
                          )}`}
                        />
                      </p>
                      <span
                        className={cn(
                          "inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase mt-1",
                          exp.expense_type === "vendor"
                            ? "bg-blue-500/10 text-blue-500"
                            : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                        )}
                      >
                        {exp.expense_type}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-4 pl-11">
                    <span className="text-xs text-[var(--text-muted)]">
                      {exp.date ? new Date(exp.date).toLocaleDateString() : "—"}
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

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                {editingId ? "Edit Expense" : "Add Expense"}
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
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setFormData({ ...formData, expense_type: "item" })
                    }
                    className={cn(
                      "py-2.5 rounded-xl border font-bold text-sm transition-colors",
                      formData.expense_type === "item"
                        ? "bg-brand-primary text-white border-brand-primary"
                        : "bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-soft)]",
                    )}
                  >
                    Item
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setFormData({ ...formData, expense_type: "vendor" })
                    }
                    className={cn(
                      "py-2.5 rounded-xl border font-bold text-sm transition-colors",
                      formData.expense_type === "vendor"
                        ? "bg-brand-primary text-white border-brand-primary"
                        : "bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-soft)]",
                    )}
                  >
                    Vendor
                  </button>
                </div>

                {formData.expense_type === "vendor" ? (
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Vendor ID <span className="text-rose-500">*</span>
                    </label>
                    <input
                      required
                      type="number"
                      step="any"
                      value={formData.vendor}
                      onChange={(e) =>
                        setFormData({ ...formData, vendor: e.target.value })
                      }
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Item Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      required
                      type="text"
                      value={formData.name}
                      onChange={(e) =>
                        setFormData({ ...formData, name: e.target.value })
                      }
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                    />
                  </div>
                )}

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Category
                  </label>
                  <select
                    value={formData.category}
                    onChange={(e) =>
                      setFormData({ ...formData, category: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all cursor-pointer"
                  >
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Amount <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={formData.amount || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        amount: e.target.value,
                      })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
                  />
                </div>

                <FundingPicker
                  value={{
                    funding_source: formData.funding_source,
                    creditor: formData.creditor,
                    pay_by: formData.pay_by,
                  }}
                  onChange={(f) => setFormData({ ...formData, ...f })}
                  locked={fundingLocked}
                  vendorName={
                    formData.expense_type === "vendor" && formData.vendor
                      ? ""
                      : null
                  }
                />

                <ExpenseProof
                  target="general_expense"
                  objectId={editingId}
                  pending={pendingProof}
                  onPendingChange={setPendingProof}
                />

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Date (Optional)
                  </label>
                  <input
                    type="date"
                    value={formData.date || ""}
                    onChange={(e) =>
                      setFormData({ ...formData, date: e.target.value })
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
                    value={formData.description}
                    onChange={(e) =>
                      setFormData({ ...formData, description: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all resize-none"
                  />
                </div>
              </div>

              <div className="p-6 border-t border-[var(--border-soft)] flex gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSaving ||
                    !String(formData.amount ?? "").trim() ||
                    (formData.expense_type === "vendor"
                      ? !String(formData.vendor ?? "").trim()
                      : !formData.name?.trim()) ||
                    (formData.funding_source !== "company" &&
                      !formData.creditor &&
                      !(
                        formData.funding_source === "on_credit" &&
                        formData.expense_type === "vendor" &&
                        formData.vendor
                      ))
                  }
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSaving ? "Saving..." : "Save Expense"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {payFor && (
        <PayDebtModal
          creditorId={payFor.creditor}
          kind="general"
          expenseId={payFor.general_expense_id}
          currencySymbol={defaultCurrencySymbol}
          onClose={() => setPayFor(null)}
          onChanged={() => fetchExpenses(currentPage)}
        />
      )}
      {receiptsFor && (
        <AttachmentsModal
          title="Receipts & invoices"
          subtitle={receiptsFor.name}
          target="general_expense"
          maxBytes={PROOF_MAX_BYTES}
          objectId={receiptsFor.general_expense_id}
          kinds={[
            { value: "payment_receipt", label: "Payment receipt" },
            { value: "client_invoice", label: "Invoice" },
          ]}
          onClose={() => setReceiptsFor(null)}
        />
      )}
    </div>
  );
}
