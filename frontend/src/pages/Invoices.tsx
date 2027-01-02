import React, { useState, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { readListUrlState, useSyncListUrl } from "../utils/listUrlState";
import {
  Plus,
  Search,
  FileText,
  Download,
  Edit2,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Calendar,
  CheckCircle,
  Eye,
  Copy,
  CreditCard,
  X,
  Upload,
  ReceiptText,
  Share2,
  RotateCcw,
  Mail,
} from "lucide-react";
import { apiErrorMessage, cn } from "@/src/utils";
import { useNotification } from "../context/NotificationContext";
import { InvoiceService, AuthService, readIssueResult } from "../api";
import { RecordPaymentModal } from "../components/RecordPaymentModal";
import {
  ReceiptTarget,
  SendReceiptModal,
  latestReceiptTarget,
} from "../components/SendReceiptModal";
import { RevenueDisplay } from "../components/RevenueDisplay";
import { UploadInvoiceModal } from "../components/UploadInvoiceModal";
import { ActionMenu } from "../components/ActionMenu";
import { CreditNoteModal } from "../components/CreditNoteModal";
import { RefundModal } from "../components/RefundModal";
import {
  DateFilterBar,
  DEFAULT_DATE_FILTER,
  DateFilterValue,
  dateFilterParams,
} from "../components/DateFilterBar";

export function Invoices() {
  const navigate = useNavigate();
  const { showNotification, showConfirm } = useNotification();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // Tab/search/page/date filter live in the URL so returning from a record
  // restores the same view (e.g. Trash).
  const [searchParams] = useSearchParams();
  const [initialList] = useState(() => readListUrlState(searchParams));
  const [activeTab, setActiveTab] = useState(initialList.tab);
  const [currentUser, setCurrentUser] = useState<any>(null);

  // Payment Modal State
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [receiptFor, setReceiptFor] = useState<ReceiptTarget | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<any>(null);

  const [searchQuery, setSearchQuery] = useState(initialList.search);
  // Debounced copy of the search box, so we don't query on every keystroke.
  const [debouncedSearch, setDebouncedSearch] = useState(initialList.search);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 350);
    return () => clearTimeout(t);
  }, [searchQuery]);
  const [dateFilter, setDateFilter] = useState<DateFilterValue>(
    initialList.dateFilter,
  );
  const [currentPage, setCurrentPage] = useState(initialList.page);
  useSyncListUrl({
    tab: activeTab,
    search: searchQuery,
    page: currentPage,
    dateFilter,
  });
  const [totalCount, setTotalCount] = useState(0);
  const [itemsPerPage, setItemsPerPage] = useState(20);

  const defaultCurrencySymbol = localStorage.getItem("currencySymbol") || "$";
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [creditFor, setCreditFor] = useState<any | null>(null);
  const [refundFor, setRefundFor] = useState<any | null>(null);

  useEffect(() => {
    AuthService.getMe()
      .then((res) => setCurrentUser(res.data))
      .catch(console.error);
  }, []);

  const formatCurrency = (amount: number | string) => {
    const num = typeof amount === "string" ? parseFloat(amount) : amount;
    return (num || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // Only the latest request may fill the list: a slow answer for a tab
  // already left is ignored (fix list 13).
  const latestFetch = useRef(0);
  const fetchInvoices = async (page = 1) => {
    const mine = ++latestFetch.current;
    try {
      setIsLoading(true);
      const params: any = {
        page,
        page_size: itemsPerPage,
        ...dateFilterParams(dateFilter),
      };
      if (debouncedSearch) params.search = debouncedSearch;
      if (activeTab !== "All") {
        if (activeTab.toLowerCase() === "trash") {
          params.status = "cancelled";
        } else {
          params.status = activeTab.toLowerCase();
        }
      }
      const res = await InvoiceService.getAll(params);
      if (mine !== latestFetch.current) return;
      setInvoices(res.data.results || res.data);
      setTotalCount(res.data.count || (res.data.results || res.data).length);
    } catch (err) {
      if (mine === latestFetch.current)
        console.error("Failed to fetch invoices", err);
    } finally {
      if (mine === latestFetch.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchInvoices(currentPage);
  }, [currentPage, debouncedSearch, activeTab, dateFilter, itemsPerPage]);

  // After a payment: offer to email the client their receipt.
  const offerReceipt = (invoice: any, justRecorded = true) => {
    const sym = invoice?.currency_symbol || defaultCurrencySymbol;
    setReceiptFor(
      latestReceiptTarget(
        invoice,
        (v) => `${sym}${formatCurrency(v)}`,
        justRecorded,
      ),
    );
  };

  const handleCopyShareLink = async (invoice: any) => {
    if (!invoice?.share_token) {
      showNotification("Share link unavailable for this invoice.", "error");
      return;
    }
    const url = `${window.location.origin}/i/${invoice.share_token}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = url;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    showNotification("Invoice share link copied!", "success");
  };

  const handleDownload = async (invoice: any) => {
    try {
      const response = await InvoiceService.download(invoice.invoice_id, {
        issue: true,
      });
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", `invoice_${invoice.invoice_number}.pdf`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      const issued = readIssueResult(response);
      if (issued.status) {
        showNotification(
          `Invoice ${invoice.invoice_number} marked as issued.`,
          "success",
        );
        fetchInvoices(currentPage);
      } else if (issued.blocked) {
        showNotification(`Downloaded as a draft. ${issued.blocked}`, "warning");
      }
    } catch (err) {
      console.error("Failed to download invoice", err);
      showNotification("Failed to download invoice", "error");
    }
  };

  const handleMarkPaid = async (invoice: any) => {
    if (invoice.status === "paid") return;
    showConfirm({
      title: "Mark as Paid",
      message: `Mark invoice ${invoice.invoice_number} as paid? This will also update any linked booking status.`,
      confirmText: "Mark Paid",
      onConfirm: async () => {
        try {
          const res = await InvoiceService.recordPayment(invoice.invoice_id, {
            amount: invoice.amount_left,
          });
          showNotification("Invoice marked as paid!", "success");
          fetchInvoices();
          offerReceipt(res.data);
        } catch (err) {
          console.error("Failed to mark invoice as paid", err);
          showNotification("Failed to update invoice status.", "error");
        }
      },
    });
  };

  const handleRestore = async (invoice: any) => {
    try {
      const res = await InvoiceService.restore(invoice.invoice_id);
      showNotification(res.data?.message || "Invoice restored", "success");
      fetchInvoices();
    } catch (err: any) {
      showNotification(apiErrorMessage(err, "Couldn't restore it"), "error");
    }
  };

  const handleDelete = (invoice: any) => {
    const id = invoice.invoice_id;
    const isTrash = activeTab === "Trash";
    // Name the record and what it's linked to (issue 64).
    const who = invoice.client_name ? ` for ${invoice.client_name}` : "";
    const linked = invoice.booking
      ? ` It stays linked to booking #${invoice.booking}.`
      : "";
    showConfirm({
      title: isTrash
        ? `Delete ${invoice.invoice_number} for good?`
        : `Move ${invoice.invoice_number} to the trash?`,
      message: isTrash
        ? `${invoice.invoice_number}${who} will be deleted for good. This can't be undone.`
        : `${invoice.invoice_number}${who} goes to the trash. You can restore it from there.${linked}`,
      type: "danger",
      confirmText: isTrash ? "Permanently Delete" : "Move to Trash",
      onConfirm: async () => {
        try {
          await InvoiceService.delete(id);
          showNotification(
            isTrash ? "Invoice permanently deleted" : "Invoice moved to trash",
            "success",
          );
          fetchInvoices();
        } catch (err: any) {
          console.error("Failed to delete invoice", err);
          showNotification(
            apiErrorMessage(err, "Failed to delete invoice"),
            "error",
          );
        }
      },
    });
  };

  const handleEmptyTrash = () => {
    showConfirm({
      title: "Empty Trash",
      message:
        "Permanently delete the invoices in the trash? Invoices with payments recorded are kept. This can't be undone.",
      type: "danger",
      confirmText: "Empty Trash",
      onConfirm: async () => {
        try {
          const res = await InvoiceService.emptyTrash();
          showNotification(
            res?.data?.message || "Trash emptied successfully",
            "success",
          );
          fetchInvoices();
        } catch (err: any) {
          console.error("Failed to empty trash", err);
          showNotification(
            err.response?.data?.detail || "Failed to empty trash",
            "error",
          );
        }
      },
    });
  };

  // The server already sends just this page (page_size above), so it is
  // shown as it comes. Slicing it again emptied every page after the first.
  const displayedInvoices = invoices;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Invoices
          </h1>
          <p className="text-[var(--text-muted)]">
            Create, manage, and send branded invoices to your clients.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeTab === "Trash" && currentUser?.role === "admin" && (
            <button
              onClick={handleEmptyTrash}
              className="flex items-center justify-center gap-2 bg-rose-500/10 text-rose-600 px-4 py-2.5 rounded-xl font-bold hover:bg-rose-500/20 transition-colors shadow-sm"
            >
              <Trash2 className="w-5 h-5" />
              Empty Trash
            </button>
          )}
          <button
            onClick={() => setUploadModalOpen(true)}
            className="flex items-center justify-center gap-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] px-4 py-2.5 rounded-xl font-bold hover:bg-[var(--bg-app)] transition-colors shadow-sm"
          >
            <Upload className="w-5 h-5" />
            Upload Invoice
          </button>
          <button
            onClick={() => navigate("/invoices/new")}
            className="flex items-center justify-center gap-2 bg-brand-primary text-brand-accent px-4 py-2.5 rounded-xl font-bold hover:opacity-90 transition-colors shadow-sm shadow-brand-primary/20"
          >
            <Plus className="w-5 h-5" />
            New Invoice
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[var(--border-soft)] pb-px overflow-x-auto">
        {["All", "draft", "issued", "partially_paid", "paid", "Trash"].map(
          (tab) => (
            <button
              key={tab}
              onClick={() => {
                setActiveTab(tab);
                setCurrentPage(1);
              }}
              className={cn(
                "px-4 py-2 text-sm font-medium transition-all relative capitalize whitespace-nowrap",
                activeTab === tab
                  ? "text-[var(--text-link)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
              )}
            >
              {tab.replace("_", " ")}
              {activeTab === tab && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--text-link)] rounded-full" />
              )}
            </button>
          ),
        )}
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-muted)]" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setCurrentPage(1);
          }}
          placeholder="Search by invoice number, title, client, booking or item…"
          className="w-full pl-10 pr-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all shadow-sm"
        />
      </div>

      <DateFilterBar
        value={dateFilter}
        onChange={(v) => {
          setDateFilter(v);
          setCurrentPage(1);
        }}
      />

      {/* List */}
      <div className="grid grid-cols-1 gap-4">
        {isLoading ? (
          <div className="bg-[var(--bg-surface)] p-12 text-center text-[var(--text-muted)] rounded-2xl border border-[var(--border-soft)]">
            Loading invoices...
          </div>
        ) : displayedInvoices.length === 0 ? (
          <div className="bg-[var(--bg-surface)] p-12 text-center text-[var(--text-muted)] rounded-2xl border border-[var(--border-soft)]">
            No invoices found.
          </div>
        ) : (
          displayedInvoices.map((invoice) => (
            <div
              key={invoice.invoice_id}
              onClick={() =>
                navigate(`/invoices/${invoice.invoice_id}/preview`)
              }
              className="bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] hover:border-brand-primary/20 hover:shadow-md transition-all group cursor-pointer"
            >
              <div className="flex flex-col lg:flex-row lg:items-center gap-6">
                <div className="flex-1 flex items-start gap-4">
                  <div className="p-3 bg-[var(--bg-app)] rounded-xl text-[var(--text-muted)] group-hover:bg-brand-primary/10 group-hover:text-[var(--text-link)] transition-colors">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                        {invoice.invoice_number}
                      </span>
                      <span
                        className={cn(
                          "px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider shadow-sm border",
                          invoice.status === "issued"
                            ? "bg-blue-50 text-blue-700 border-blue-100"
                            : invoice.status === "partially_paid"
                              ? "bg-amber-50 text-amber-700 border-amber-100"
                              : invoice.status === "paid"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-100"
                                : invoice.status === "cancelled"
                                  ? "bg-rose-50 text-rose-700 border-rose-100"
                                  : "bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-soft)]",
                        )}
                      >
                        {invoice.status.replace("_", " ")}
                      </span>
                      {Number(invoice.credited) > 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-violet-50 text-violet-700 border border-violet-100">
                          {Number(invoice.refund_due) > 0
                            ? "Refund due"
                            : Number(invoice.refunded) > 0
                              ? "Refunded"
                              : "Credited"}
                        </span>
                      )}
                      {invoice.refund && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-50 text-amber-700 border border-amber-100">
                          Cancelled after pickup
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-bold text-[var(--text-main)] mt-0.5">
                      {invoice.client_name || "Client not set"}
                    </h3>
                    <div className="flex items-center gap-4 mt-2">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                        <Calendar className="w-3.5 h-3.5" />
                        Issued{" "}
                        {new Date(invoice.issue_date).toLocaleDateString()}
                      </div>
                      {invoice.due_date && (
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                          Due {new Date(invoice.due_date).toLocaleDateString()}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {(() => {
                  const sym = invoice.currency_symbol || defaultCurrencySymbol;
                  const total = Number(invoice.total_amount) || 0;
                  const paid = Number(invoice.amount_paid) || 0;
                  const balance = Math.max(total - paid, 0);
                  const partial =
                    paid > 0 && invoice.status !== "paid" && balance > 0;
                  const pct =
                    total > 0 ? Math.min(100, (paid / total) * 100) : 0;
                  return (
                    <div className="w-full lg:w-60 shrink-0">
                      <div className="flex items-baseline justify-between lg:justify-end gap-3">
                        <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest lg:hidden">
                          Total
                        </span>
                        <div className="text-right">
                          <p className="hidden lg:block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-0.5">
                            Total
                          </p>
                          <div className="text-xl font-black text-[var(--text-main)] tabular-nums flex justify-end">
                            <RevenueDisplay
                              amount={`${sym}${formatCurrency(total)}`}
                            />
                          </div>
                        </div>
                      </div>
                      {partial && (
                        <div className="mt-3">
                          <div
                            className="h-1.5 rounded-full bg-[var(--bg-app)] border border-[var(--border-soft)] overflow-hidden"
                            role="progressbar"
                            aria-valuenow={Math.round(pct)}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            title={`${Math.round(pct)}% paid`}
                          >
                            <div
                              className="h-full bg-emerald-500 rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
                            <div className="text-left">
                              <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Paid · {Math.round(pct)}%
                              </dt>
                              <dd className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                                <RevenueDisplay
                                  hideToggle
                                  amount={`${sym}${formatCurrency(paid)}`}
                                />
                              </dd>
                            </div>
                            <div className="text-right">
                              <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Balance due
                              </dt>
                              <dd className="font-bold text-amber-600 dark:text-amber-400 tabular-nums flex justify-end">
                                <RevenueDisplay
                                  hideToggle
                                  amount={`${sym}${formatCurrency(balance)}`}
                                />
                              </dd>
                            </div>
                          </dl>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div
                  className="flex items-center justify-end gap-2 border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] pt-4 lg:pt-0 lg:pl-6"
                  onClick={(e) => e.stopPropagation()}
                >
                  {invoice.status !== "paid" &&
                    invoice.status !== "cancelled" && (
                      <button
                        onClick={() => {
                          setSelectedInvoice(invoice);
                          setPaymentModalOpen(true);
                        }}
                        className="px-3.5 py-2.5 bg-brand-primary/10 text-brand-primary rounded-xl hover:bg-brand-primary/20 transition-colors whitespace-nowrap text-sm font-bold flex items-center gap-1.5"
                      >
                        <CreditCard className="w-4 h-4" /> Record Payment
                      </button>
                    )}
                  <ActionMenu
                    label="Invoice actions"
                    className="p-2.5 bg-[var(--bg-app)] rounded-xl"
                    items={[
                      {
                        label: "View invoice",
                        icon: Eye,
                        onClick: () =>
                          navigate(`/invoices/${invoice.invoice_id}/preview`),
                      },
                      {
                        label: "Edit",
                        icon: Edit2,
                        onClick: () =>
                          navigate(`/invoices/${invoice.invoice_id}/edit`),
                      },
                      {
                        label: "Duplicate",
                        icon: Copy,
                        onClick: () =>
                          navigate(
                            `/invoices/new?duplicate_from=${invoice.invoice_id}`,
                          ),
                      },
                      {
                        label: "Download PDF",
                        icon: Download,
                        onClick: () => handleDownload(invoice),
                      },
                      ...(invoice.share_token
                        ? [
                            {
                              label: "Copy share link",
                              icon: Share2,
                              onClick: () => handleCopyShareLink(invoice),
                            },
                          ]
                        : []),
                      ...(invoice.recorded_payments?.length
                        ? [
                            {
                              label: "Send receipt",
                              icon: Mail,
                              onClick: () => offerReceipt(invoice, false),
                            },
                          ]
                        : []),
                      ...(Number(invoice.amount_paid) > 0
                        ? [
                            {
                              label: "Payment receipts",
                              icon: ReceiptText,
                              onClick: () =>
                                navigate(
                                  `/invoices/${invoice.invoice_id}/preview`,
                                ),
                            },
                          ]
                        : []),
                      // A booking cancelled after pickup: give money back.
                      ...(invoice.refund?.allowed
                        ? [
                            {
                              label: "Process refund",
                              icon: RotateCcw,
                              onClick: () => setRefundFor(invoice),
                            },
                          ]
                        : []),
                      // Paid (in part): money is taken off with a credit
                      // note, not by editing the invoice.
                      ...(Number(invoice.amount_paid) > 0 &&
                      invoice.status !== "cancelled"
                        ? [
                            {
                              label: invoice.credit_notes?.length
                                ? `Credit notes (${invoice.credit_notes.length})`
                                : "Credit note",
                              icon: ReceiptText,
                              onClick: () => setCreditFor(invoice),
                            },
                          ]
                        : []),
                      ...(invoice.status !== "paid" &&
                      invoice.status !== "cancelled"
                        ? [
                            {
                              label: "Mark as paid",
                              icon: CheckCircle,
                              onClick: () => handleMarkPaid(invoice),
                            },
                          ]
                        : []),
                      // Only drafts can be deleted (to trash); admins can
                      // permanently delete what's in the trash.
                      ...(invoice.status === "cancelled"
                        ? [
                            {
                              label: "Restore",
                              icon: RotateCcw,
                              onClick: () => handleRestore(invoice),
                            },
                          ]
                        : []),
                      ...(invoice.status === "draft" ||
                      (invoice.status === "cancelled" &&
                        currentUser?.role === "admin")
                        ? [
                            {
                              label:
                                invoice.status === "cancelled"
                                  ? "Delete permanently"
                                  : "Delete",
                              icon: Trash2,
                              danger: true,
                              onClick: () => handleDelete(invoice),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {refundFor && (
        <RefundModal
          invoice={refundFor}
          onClose={() => setRefundFor(null)}
          onDone={() => fetchInvoices(currentPage)}
        />
      )}

      {creditFor && (
        <CreditNoteModal
          invoice={creditFor}
          onClose={() => setCreditFor(null)}
          onChanged={() => fetchInvoices(currentPage)}
        />
      )}

      {/* Pagination */}
      {!isLoading && totalCount > 0 && (
        <div className="flex items-center justify-between mt-4 border-t border-[var(--border-soft)] pt-4">
          <p className="text-sm text-[var(--text-muted)]">
            Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
            {Math.min(currentPage * itemsPerPage, totalCount)} of {totalCount}{" "}
            results
          </p>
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

      <RecordPaymentModal
        open={paymentModalOpen && !!selectedInvoice}
        onClose={() => setPaymentModalOpen(false)}
        title={
          selectedInvoice
            ? `Record payment · ${selectedInvoice.invoice_number}`
            : undefined
        }
        currencySymbol={
          selectedInvoice?.currency_symbol || defaultCurrencySymbol
        }
        balance={
          parseFloat(
            selectedInvoice?.amount_left ?? selectedInvoice?.total_amount,
          ) || 0
        }
        onSubmit={async (data, receipt) => {
          const res = await InvoiceService.recordPayment(
            selectedInvoice.invoice_id,
            data,
            receipt,
          );
          showNotification(
            receipt
              ? "Payment recorded with its receipt"
              : "Payment recorded successfully",
            "success",
          );
          fetchInvoices();
          offerReceipt(res.data);
        }}
      />

      {receiptFor && (
        <SendReceiptModal
          target={receiptFor}
          onClose={() => setReceiptFor(null)}
          onSent={() => fetchInvoices(currentPage)}
        />
      )}

      {/* Upload Invoice Modal */}
      <UploadInvoiceModal
        open={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
      />
    </div>
  );
}
