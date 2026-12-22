import { CalendarCheck } from "lucide-react";
import { BookingService } from "../../api";
import {
  GlobalList,
  OrgCell,
  StatusPill,
  money,
  shortDate,
} from "./GlobalList";

/** Every booking on the platform, with server-side filters. */
export function Bookings() {
  const fallbackSym = localStorage.getItem("currencySymbol") || "";
  return (
    <GlobalList
      title="Global Bookings"
      subtitle="All bookings across organizations"
      fetch={(params) => BookingService.getAll(params)}
      rowKey={(r) => r.booking_id}
      searchPlaceholder="Booking ID, title, client, venue, product or organization…"
      statusOptions={[
        { value: "request", label: "Request" },
        { value: "processed", label: "Processed" },
        { value: "booked", label: "Booked" },
        { value: "confirmed", label: "Confirmed" },
        { value: "picked_up", label: "Picked up" },
        { value: "returned", label: "Returned" },
        { value: "returned_incomplete", label: "Returned incomplete" },
        { value: "cancelled", label: "Cancelled" },
      ]}
      extraFilters={[
        {
          param: "payment_status",
          label: "Payment",
          options: [
            { value: "pending", label: "Unpaid" },
            { value: "partial", label: "Part paid" },
            { value: "paid", label: "Paid" },
          ],
        },
        {
          param: "delivery_mode",
          label: "Delivery",
          options: [
            { value: "pickup", label: "Client pickup" },
            { value: "delivery", label: "Delivery" },
          ],
        },
      ]}
      dateFields={[
        { value: "created", label: "Date created" },
        { value: "updated", label: "Last updated" },
        { value: "paid", label: "Date paid" },
      ]}
      columns={[
        {
          label: "Booking",
          render: (r) => (
            <span className="flex items-center gap-2 whitespace-nowrap">
              <CalendarCheck className="w-4 h-4 text-[var(--text-muted)]" />
              <span>
                <span className="font-bold text-[var(--text-main)]">
                  #{r.booking_id}
                </span>
                <span className="block text-xs text-[var(--text-muted)] max-w-[14rem] truncate">
                  {r.booking_title || "Untitled"}
                </span>
              </span>
            </span>
          ),
        },
        { label: "Organization", render: (r) => <OrgCell row={r} /> },
        {
          label: "Client",
          render: (r) => (
            <span className="text-[var(--text-muted)]">
              {r.client_name || r.contact_name || "—"}
            </span>
          ),
        },
        {
          label: "Pickup – return",
          className: "whitespace-nowrap",
          render: (r) => (
            <span className="text-[var(--text-muted)]">
              {shortDate(r.pickup_date)} – {shortDate(r.return_date)}
            </span>
          ),
        },
        {
          label: "Amount",
          className: "text-right whitespace-nowrap",
          render: (r) => (
            <span className="font-bold text-[var(--text-main)]">
              {money(r.currency_symbol || fallbackSym, r.total_amount)}
            </span>
          ),
        },
        {
          label: "Payment",
          render: (r) => <StatusPill status={r.payment_status} />,
        },
        { label: "Status", render: (r) => <StatusPill status={r.status} /> },
      ]}
    />
  );
}
