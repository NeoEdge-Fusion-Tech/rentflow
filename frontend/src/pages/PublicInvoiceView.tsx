import React, { useEffect, useState } from "react";
import { eventTypeLabel } from "../utils";
import { useParams } from "react-router-dom";
import axios from "axios";
import {
  Download,
  FileText,
  Printer,
  AlertCircle,
  Loader2,
  Landmark,
  Calendar,
  ExternalLink,
} from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8000/api";

const STATUS_BADGE: Record<string, string> = {
  paid: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
  partially_paid:
    "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/20",
  issued: "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/20",
  draft:
    "bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/20",
  cancelled:
    "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/20",
  // Quotations
  sent: "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/20",
  accepted:
    "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
  converted:
    "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
  expired: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/20",
};

const formatCurrency = (val: number | string | null | undefined) => {
  const num = Number(val) || 0;
  return num.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const formatDate = (val?: string | null) => {
  if (!val) return null;
  const d = new Date(val);
  if (isNaN(d.getTime())) return val;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

/** The client's page for a shared invoice (/i/<token>) or quotation
 * (/q/<token>). */
export function PublicInvoiceView({
  kind = "invoice",
}: {
  kind?: "invoice" | "quotation";
}) {
  const { token } = useParams<{ token: string }>();
  const isQuote = kind === "quotation";
  const noun = isQuote ? "quotation" : "invoice";
  const Noun = isQuote ? "Quotation" : "Invoice";
  const base = `${API_URL}/payment/public/${
    isQuote ? "quotations" : "invoices"
  }/${token}`;
  const [invoice, setInvoice] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pdfEndpoint = `${base}/pdf/`;

  useEffect(() => {
    (async () => {
      if (!token) {
        setError(`Invalid ${noun} link.`);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const metaRes = await axios.get(`${base}/`);
        setInvoice(metaRes.data);
      } catch (err: any) {
        if (err?.response?.status === 404) {
          setError(`This ${noun} link is invalid or no longer available.`);
        } else {
          setError(`Unable to load the ${noun}. Please try again shortly.`);
        }
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, kind]);

  const handleDownload = async () => {
    if (!token || downloading) return;
    setDownloading(true);
    try {
      const res = await axios.get(`${pdfEndpoint}?download=1`, {
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(
        new Blob([res.data], { type: "application/pdf" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute(
        "download",
        `${noun}_${
          (isQuote ? invoice?.quotation_number : invoice?.invoice_number) ||
          "document"
        }.pdf`,
      );
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 5000);
    } catch {
      window.open(`${pdfEndpoint}?download=1`, "_blank", "noopener,noreferrer");
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] flex flex-col items-center justify-center p-6 text-center">
        <Loader2 className="w-10 h-10 text-brand-primary animate-spin mb-4" />
        <p className="text-sm font-medium text-[var(--text-muted)]">
          Loading {noun}...
        </p>
      </div>
    );
  }

  if (error || !invoice) {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl p-8 text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto mb-4">
            <AlertCircle className="w-7 h-7" />
          </div>
          <h1 className="text-xl font-bold text-[var(--text-main)] mb-2">
            {Noun} Unavailable
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            {error || `This ${noun} could not be found.`}
          </p>
        </div>
      </div>
    );
  }

  const sym = invoice.currency_symbol || "$";
  const number = isQuote ? invoice.quotation_number : invoice.invoice_number;
  const primaryColor = invoice.organization_primary_color || "#07294C";
  const statusCls =
    STATUS_BADGE[invoice.status] ||
    "bg-slate-500/15 text-slate-600 border-slate-500/20";
  const statusLabel = (invoice.status || "issued").replace(/_/g, " ");
  const bank = invoice.show_bank_details ? invoice.bank_account_details : null;
  const total = Number(invoice.total_amount) || 0;
  // A quotation has nothing paid on it.
  const paid = isQuote ? 0 : Number(invoice.amount_paid) || 0;
  const balance = Math.max(total - paid, 0);

  return (
    <div className="min-h-screen bg-[var(--bg-app)] pb-12">
      {/* Sticky Header */}
      <header className="sticky top-0 z-30 bg-[var(--bg-surface)]/95 backdrop-blur-md border-b border-[var(--border-soft)] print:hidden">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {invoice.organization_logo ? (
              <img
                src={invoice.organization_logo}
                alt={invoice.organization_name || "Organization"}
                className="w-10 h-10 rounded-xl object-contain bg-white border border-[var(--border-soft)] p-1 shrink-0"
              />
            ) : (
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-bold shrink-0"
                style={{ backgroundColor: primaryColor }}
              >
                <FileText className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-sm sm:text-base font-bold text-[var(--text-main)] truncate">
                  {invoice.organization_name || Noun}
                </h1>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${statusCls}`}
                >
                  {statusLabel}
                </span>
              </div>
              <p className="text-xs text-[var(--text-muted)] truncate">
                {number}
                {invoice.title ? ` · ${invoice.title}` : ""}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => window.print()}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-bold bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl hover:bg-[var(--border-subtle)] transition-colors"
            >
              <Printer className="w-4 h-4" />
              Print
            </button>

            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white rounded-xl hover:opacity-90 active:scale-95 transition-all shadow-sm disabled:opacity-60"
              style={{ backgroundColor: primaryColor }}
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
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {/* Responsive document card */}
        <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
          {/* Header Banner */}
          <div className="p-6 sm:p-8 border-b border-[var(--border-soft)] flex flex-col sm:flex-row sm:items-start justify-between gap-6">
            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                From
              </p>
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                {invoice.organization_name}
              </h2>
              {invoice.organization_address && (
                <p className="text-xs text-[var(--text-muted)]">
                  {invoice.organization_address}
                </p>
              )}
              {(invoice.organization_phone || invoice.organization_email) && (
                <p className="text-xs text-[var(--text-muted)]">
                  {[invoice.organization_phone, invoice.organization_email]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
            </div>

            <div className="sm:text-right space-y-1">
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {Noun}
              </p>
              <p className="text-xl font-black text-[var(--text-main)]">
                {number}
              </p>
              <div className="flex sm:justify-end flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-muted)] pt-1">
                {formatDate(invoice.issue_date) && (
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" /> Issued{" "}
                    {formatDate(invoice.issue_date)}
                  </span>
                )}
                {formatDate(invoice.due_date) && (
                  <span>Due {formatDate(invoice.due_date)}</span>
                )}
                {formatDate(invoice.expiry_date) && (
                  <span>Valid until {formatDate(invoice.expiry_date)}</span>
                )}
                {formatDate(invoice.event_date) && (
                  <span>Event {formatDate(invoice.event_date)}</span>
                )}
                {invoice.event_type && (
                  <span>For: {eventTypeLabel(invoice.event_type)}</span>
                )}
              </div>
            </div>
          </div>

          {/* Bill To */}
          {invoice.client_name && (
            <div className="px-6 sm:px-8 py-4 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                Bill To
              </p>
              <p className="font-bold text-sm text-[var(--text-main)]">
                {invoice.client_name}
              </p>
              {invoice.client_details?.email && (
                <p className="text-xs text-[var(--text-muted)]">
                  {invoice.client_details.email}
                </p>
              )}
              {invoice.client_details?.phone_number && (
                <p className="text-xs text-[var(--text-muted)]">
                  {invoice.client_details.phone_number}
                </p>
              )}
            </div>
          )}

          {/* Line Items */}
          <div className="p-6 sm:p-8">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">
              Items
            </h3>
            <div className="divide-y divide-[var(--border-soft)] border border-[var(--border-soft)] rounded-xl overflow-hidden">
              {(invoice.line_items || []).map((item: any, idx: number) => (
                <div
                  key={item.line_item_id || idx}
                  className="p-4 flex items-start justify-between gap-4 bg-[var(--bg-surface)]"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-[var(--text-main)]">
                      {item.name}
                    </p>
                    {item.description && (
                      <p className="text-xs text-[var(--text-muted)] mt-0.5 whitespace-pre-line">
                        {item.description}
                      </p>
                    )}
                    <p className="text-xs text-[var(--text-muted)] mt-1 tabular-nums">
                      Qty {Number(item.quantity)} × {sym}
                      {formatCurrency(item.unit_price)}
                    </p>
                  </div>
                  <p className="font-bold text-sm text-[var(--text-main)] tabular-nums shrink-0">
                    {sym}
                    {formatCurrency(
                      item.total ??
                        (Number(item.quantity) || 0) *
                          (Number(item.unit_price) || 0),
                    )}
                  </p>
                </div>
              ))}
            </div>

            {/* Totals */}
            <div className="mt-6 flex flex-col sm:flex-row justify-between gap-6">
              {bank ? (
                <div className="flex-1 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-4 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-main)] mb-2">
                    <Landmark className="w-3.5 h-3.5 text-brand-primary" />
                    Payment Details
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    Bank:{" "}
                    <span className="font-semibold text-[var(--text-main)]">
                      {bank.bank_name}
                    </span>
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Account Name:{" "}
                    <span className="font-semibold text-[var(--text-main)]">
                      {bank.account_name}
                    </span>
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Account Number:{" "}
                    <span className="font-semibold text-[var(--text-main)] tabular-nums">
                      {bank.account_number}
                    </span>
                  </p>
                  {bank.swift_code && (
                    <p className="text-xs text-[var(--text-muted)]">
                      SWIFT:{" "}
                      <span className="font-semibold text-[var(--text-main)]">
                        {bank.swift_code}
                      </span>
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex-1" />
              )}

              <div className="w-full sm:w-72 space-y-2 text-sm">
                <div className="flex justify-between text-[var(--text-muted)]">
                  <span>Subtotal</span>
                  <span className="font-semibold text-[var(--text-main)] tabular-nums">
                    {sym}
                    {formatCurrency(invoice.subtotal)}
                  </span>
                </div>
                {Number(invoice.discount_amount) > 0 && (
                  <div className="flex justify-between text-[var(--text-muted)]">
                    <span>Discount</span>
                    <span className="font-semibold text-emerald-600 tabular-nums">
                      -{sym}
                      {formatCurrency(invoice.discount_amount)}
                    </span>
                  </div>
                )}
                {Number(invoice.tax_amount) > 0 && (
                  <div className="flex justify-between text-[var(--text-muted)]">
                    <span>Tax ({Number(invoice.tax_percentage)}%)</span>
                    <span className="font-semibold text-[var(--text-main)] tabular-nums">
                      {sym}
                      {formatCurrency(invoice.tax_amount)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between pt-2 border-t border-[var(--border-soft)] text-base font-black text-[var(--text-main)]">
                  <span>Total</span>
                  <span className="tabular-nums">
                    {sym}
                    {formatCurrency(total)}
                  </span>
                </div>
                {paid > 0 && (
                  <>
                    <div className="flex justify-between text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
                      <span>Amount Paid</span>
                      <span className="tabular-nums">
                        {sym}
                        {formatCurrency(paid)}
                      </span>
                    </div>
                    {balance > 0 && (
                      <div className="flex justify-between text-sm font-bold text-amber-600 dark:text-amber-400 pt-1">
                        <span>Balance Due</span>
                        <span className="tabular-nums">
                          {sym}
                          {formatCurrency(balance)}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {invoice.notes && (
              <div className="mt-6 pt-5 border-t border-[var(--border-soft)]">
                <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                  Notes / Terms
                </p>
                <p className="text-sm text-[var(--text-muted)] whitespace-pre-line">
                  {invoice.notes}
                </p>
              </div>
            )}

            {/* Mobile PDF open link */}
            <div className="mt-6 pt-5 border-t border-[var(--border-soft)] flex flex-wrap gap-3 md:hidden print:hidden">
              <button
                type="button"
                onClick={handleDownload}
                disabled={downloading}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold text-white rounded-xl hover:opacity-90 transition-opacity"
                style={{ backgroundColor: primaryColor }}
              >
                <Download className="w-4 h-4" />
                Download PDF
              </button>
              <a
                href={pdfEndpoint}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl"
              >
                <ExternalLink className="w-4 h-4" />
                Open PDF
              </a>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
