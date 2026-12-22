import { FileSpreadsheet } from "lucide-react";
import { QuotationService } from "../../api";
import {
  GlobalList,
  OrgCell,
  StatusPill,
  money,
  shortDate,
} from "./GlobalList";

/** Every quotation on the platform, with server-side filters. */
export function Quotations() {
  return (
    <GlobalList
      title="Global Quotations"
      subtitle="All quotations across organizations"
      fetch={(params) => QuotationService.getAll(params)}
      rowKey={(r) => r.quotation_id}
      searchPlaceholder="Quotation no., title, client, organization or item…"
      hidesCancelled
      statusOptions={[
        { value: "draft", label: "Draft" },
        { value: "sent", label: "Sent" },
        { value: "accepted", label: "Accepted" },
        { value: "converted", label: "Converted to invoice" },
        { value: "rejected", label: "Rejected" },
        { value: "expired", label: "Expired" },
        { value: "cancelled", label: "Cancelled (trash)" },
      ]}
      dateFields={[
        { value: "created", label: "Date created" },
        { value: "updated", label: "Last updated" },
      ]}
      columns={[
        {
          label: "Quotation",
          render: (r) => (
            <span className="flex items-center gap-2 font-bold text-[var(--text-main)] whitespace-nowrap">
              <FileSpreadsheet className="w-4 h-4 text-[var(--text-muted)]" />
              {r.quotation_number}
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
          label: "Expires",
          className: "whitespace-nowrap",
          render: (r) => (
            <span className="text-[var(--text-muted)]">
              {shortDate(r.expiry_date)}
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
        { label: "Status", render: (r) => <StatusPill status={r.status} /> },
      ]}
    />
  );
}
