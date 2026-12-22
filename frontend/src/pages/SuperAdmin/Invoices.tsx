import { FileText } from "lucide-react";
import { InvoiceService } from "../../api";
import {
  GlobalList,
  OrgCell,
  StatusPill,
  money,
  shortDate,
} from "./GlobalList";

/** Every invoice on the platform, with server-side filters. */
export function Invoices() {
  return (
    <GlobalList
      title="Global Invoices"
      subtitle="All invoices across organizations"
      fetch={(params) => InvoiceService.getAll(params)}
      rowKey={(r) => r.invoice_id}
      searchPlaceholder="Invoice no., title, client, organization or item…"
      hidesCancelled
      statusOptions={[
        { value: "draft", label: "Draft" },
        { value: "issued", label: "Issued" },
        { value: "partially_paid", label: "Partially paid" },
        { value: "paid", label: "Paid" },
        { value: "cancelled", label: "Cancelled (trash)" },
      ]}
      dateFields={[
        { value: "created", label: "Date created" },
        { value: "updated", label: "Last updated" },
        { value: "paid", label: "Date paid" },
      ]}
      columns={[
        {
          label: "Invoice",
          render: (r) => (
            <span className="flex items-center gap-2 font-bold text-[var(--text-main)] whitespace-nowrap">
              <FileText className="w-4 h-4 text-[var(--text-muted)]" />
              {r.invoice_number}
            </span>
          ),
        },
        { label: "Organization", render: (r) => <OrgCell row={r} /> },
        {
          label: "Client",
          render: (r) => (
            <span className="text-[var(--text-muted)]">
              {r.client_name || "—"}
            </span>
          ),
        },
        {
          label: "Issued",
          className: "whitespace-nowrap",
          render: (r) => (
            <span className="text-[var(--text-muted)]">
              {shortDate(r.issue_date)}
            </span>
          ),
        },
        {
          label: "Due",
          className: "whitespace-nowrap",
          render: (r) => (
            <span className="text-[var(--text-muted)]">
              {shortDate(r.due_date)}
            </span>
          ),
        },
        {
          label: "Amount",
          className: "text-right whitespace-nowrap",
          render: (r) => (
            <span className="font-bold text-[var(--text-main)]">
              {money(r.currency_symbol, r.total_amount)}
            </span>
          ),
        },
        {
          label: "Paid",
          className: "text-right whitespace-nowrap",
          render: (r) => (
            <span className="text-emerald-600 font-semibold">
              {money(r.currency_symbol, r.amount_paid)}
            </span>
          ),
        },
        { label: "Status", render: (r) => <StatusPill status={r.status} /> },
      ]}
    />
  );
}
