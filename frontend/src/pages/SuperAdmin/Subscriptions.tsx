import React, { useState, useEffect } from "react";
import { CreditCard, Search, ArrowUpRight, ArrowDownRight } from "lucide-react";
import { api } from "@/src/api";
import { useNotification } from "@/src/context/NotificationContext";
import {
  GlobalList,
  OrgCell,
  StatusPill,
  money,
  shortDate,
} from "./GlobalList";

export function Subscriptions() {
  const [subscriptions, setSubscriptions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const { showNotification } = useNotification();
  const [searchTerm, setSearchTerm] = useState("");

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      // Fetch organizations to see their plans
      const orgRes = await api.get("/users/organizations/");
      setSubscriptions(orgRes.data.results || orgRes.data);
    } catch (e: any) {
      showNotification("Failed to load subscriptions", "error");
    } finally {
      setLoading(false);
    }
  };

  const filteredOrgs = subscriptions.filter((org) =>
    org.name.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  return (
    <div className="p-8">
      <div className="flex justify-between items-center mb-8">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)] flex items-center gap-2">
            <CreditCard className="w-6 h-6 text-brand-primary" />
            Platform Subscriptions
          </h1>
          <p className="text-[var(--text-muted)] mt-1">
            Manage tenant subscriptions and plans
          </p>
        </div>
      </div>

      <div className="mb-6 relative">
        <Search className="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          type="text"
          placeholder="Search organizations..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="w-full max-w-md pl-10 pr-4 py-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-lg text-[var(--text-main)] focus:outline-none focus:border-brand-primary"
        />
      </div>

      <div className="grid grid-cols-1 gap-8">
        <div className="bg-[var(--bg-surface)] rounded-xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
          <div className="p-4 border-b border-[var(--border-soft)]">
            <h2 className="font-bold text-[var(--text-main)]">
              Organizations & Plans
            </h2>
          </div>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[var(--bg-app)] text-[var(--text-muted)] uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Organization</th>
                  <th className="px-4 py-3 font-medium">Plan</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-soft)]">
                {filteredOrgs.map((org) => (
                  <tr key={org.id} className="hover:bg-[var(--bg-app)]">
                    <td className="px-4 py-3 font-medium text-[var(--text-main)]">
                      {org.name}
                    </td>
                    <td className="px-4 py-3 capitalize">
                      {org.subscription?.plan_name ||
                        org.subscription_plan ||
                        "Free"}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-1 rounded-full text-xs font-medium ${
                          org.subscription_plan !== "free"
                            ? "bg-emerald-500/10 text-emerald-500"
                            : "bg-gray-500/10 text-gray-500"
                        }`}
                      >
                        {org.subscription_plan !== "free" ? "Active" : "Free"}
                      </span>
                    </td>
                  </tr>
                ))}
                {filteredOrgs.length === 0 && (
                  <tr>
                    <td
                      colSpan={3}
                      className="px-4 py-8 text-center text-[var(--text-muted)]"
                    >
                      No organizations found
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile card list */}
          <div className="md:hidden divide-y divide-[var(--border-subtle)]">
            {filteredOrgs.length === 0 ? (
              <div className="p-8 text-center text-[var(--text-muted)]">
                No organizations found
              </div>
            ) : (
              filteredOrgs.map((org) => (
                <div
                  key={org.id}
                  className="p-4 hover:bg-[var(--bg-app)] transition-colors flex items-center justify-between gap-3"
                >
                  <div>
                    <p className="font-medium text-[var(--text-main)] text-sm">
                      {org.name}
                    </p>
                    <p className="text-xs text-[var(--text-muted)] capitalize mt-0.5">
                      {org.subscription?.plan_name ||
                        org.subscription_plan ||
                        "Free"}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-1 rounded-full text-xs font-medium shrink-0 ${
                      org.subscription_plan !== "free"
                        ? "bg-emerald-500/10 text-emerald-500"
                        : "bg-gray-500/10 text-gray-500"
                    }`}
                  >
                    {org.subscription_plan !== "free" ? "Active" : "Free"}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="mt-10">
        <GlobalList
          title="Subscription payments"
          subtitle="What organizations have paid for their plans"
          fetch={(params) =>
            api.request({
              method: "get",
              url: "/payment/subscription-payments/",
              params,
            })
          }
          rowKey={(r) => r.subscription_payment_id}
          searchPlaceholder="Organization, reference or note…"
          statusOptions={[
            { value: "successful", label: "Successful" },
            { value: "pending", label: "Pending" },
            { value: "failed", label: "Failed" },
          ]}
          dateFields={[
            { value: "created", label: "Payment date" },
            { value: "updated", label: "Last updated" },
          ]}
          columns={[
            {
              label: "Date",
              className: "whitespace-nowrap",
              render: (r) => (
                <span className="text-[var(--text-muted)]">
                  {shortDate(r.payment_date || r.created_at)}
                </span>
              ),
            },
            { label: "Organization", render: (r) => <OrgCell row={r} /> },
            {
              label: "Plan",
              render: (r) => (
                <span className="capitalize text-[var(--text-main)]">
                  {r.plan_name || "—"}
                </span>
              ),
            },
            {
              label: "Reference",
              render: (r) => (
                <span className="font-mono text-xs text-[var(--text-muted)]">
                  {r.reference || "—"}
                </span>
              ),
            },
            {
              label: "Amount",
              className: "text-right whitespace-nowrap",
              render: (r) => (
                <span className="font-bold text-[var(--text-main)]">
                  {r.currency} {money("", r.amount)}
                </span>
              ),
            },
            {
              label: "Status",
              render: (r) => <StatusPill status={r.status} />,
            },
          ]}
        />
      </div>
    </div>
  );
}
