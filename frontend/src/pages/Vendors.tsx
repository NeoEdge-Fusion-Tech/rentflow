import React, { useState, useEffect } from "react";
import {
  Truck,
  Search,
  Plus,
  Mail,
  Phone,
  Briefcase,
  ExternalLink,
  ShieldCheck,
  X,
  Edit2,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Upload,
  Building2,
  LayoutGrid,
  List,
  User,
  CreditCard,
} from "lucide-react";
import { cn } from "@/src/utils";
import { ActionMenu } from "../components/ActionMenu";
import { VendorReviewsList, Stars } from "../components/VendorReviews";
import {
  VendorReviewService,
  VendorService,
  AuthService,
  OrganizationService,
} from "@/src/api";
import { useNotification } from "../context/NotificationContext";
import { VendorHistory } from "../components/VendorHistory";

export function Vendors() {
  const { showNotification, showConfirm } = useNotification();
  const [vendors, setVendors] = useState<any[]>([]);
  const [tab, setTab] = useState<"vendors" | "reviews">("vendors");
  // Average rating per vendor id, from their reviews.
  const [ratings, setRatings] = useState<Record<string, any>>({});
  useEffect(() => {
    VendorReviewService.summary()
      .then((res) => setRatings(res.data || {}))
      .catch(() => {});
  }, [tab]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(9);

  const [viewType, setViewType] = useState<"card" | "list">(
    (localStorage.getItem("vendorsViewType") as "card" | "list") || "card",
  );

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingVendor, setEditingVendor] = useState<any>(null);
  const [viewingVendor, setViewingVendor] = useState<any>(null);
  const [orgConfig, setOrgConfig] = useState<{ before: number; after: number }>(
    {
      before: 70,
      after: 30,
    },
  );

  const [formData, setFormData] = useState({
    business_name: "",
    contact_name: "",
    contact_email: "",
    contact_phone: "",
    service: "",
    description: "",
    status: "active",
    logo: null as File | string | null,
    before_event_payment_percentage: "" as string | number,
    after_event_payment_percentage: "" as string | number,
  });

  const fetchOrgConfig = async () => {
    try {
      const me = await AuthService.getMe();
      if (me.data?.organization_id) {
        const orgRes = await OrganizationService.get(me.data.organization_id);
        if (orgRes?.data) {
          setOrgConfig({
            before:
              orgRes.data.vendor_payment_before_event_percentage !== null &&
              orgRes.data.vendor_payment_before_event_percentage !== undefined
                ? Number(orgRes.data.vendor_payment_before_event_percentage)
                : 70,
            after:
              orgRes.data.vendor_payment_after_event_percentage !== null &&
              orgRes.data.vendor_payment_after_event_percentage !== undefined
                ? Number(orgRes.data.vendor_payment_after_event_percentage)
                : 30,
          });
        }
      }
    } catch (e) {
      console.error("Failed to load org vendor payment config", e);
    }
  };

  const fetchVendors = async () => {
    setIsLoading(true);
    try {
      const response = await VendorService.getAll();
      setVendors(response.data.results || response.data);
    } catch (e) {
      console.error("Failed to fetch vendors", e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchVendors();
    fetchOrgConfig();
  }, []);

  const vendorActions = (vendor: any) => [
    {
      label: "View profile",
      icon: ExternalLink,
      onClick: () => setViewingVendor(vendor),
    },
    { label: "Edit", icon: Edit2, onClick: () => openEditModal(vendor) },
    {
      label: "Delete",
      icon: Trash2,
      danger: true,
      onClick: () => handleDelete(vendor.vendor_id),
    },
  ];

  const openAddModal = () => {
    setEditingVendor(null);
    setFormData({
      business_name: "",
      contact_name: "",
      contact_email: "",
      contact_phone: "",
      service: "",
      description: "",
      status: "active",
      logo: null,
      before_event_payment_percentage: "",
      after_event_payment_percentage: "",
    });
    setIsModalOpen(true);
  };

  const openEditModal = (vendor: any) => {
    setEditingVendor(vendor);
    setFormData({
      business_name: vendor.business_name || "",
      contact_name: vendor.contact_name || "",
      contact_email: vendor.contact_email || "",
      contact_phone: vendor.contact_phone || "",
      service: vendor.service || "",
      description: vendor.description || "",
      status: vendor.status || "active",
      logo: vendor.logo || null,
      before_event_payment_percentage:
        vendor.before_event_payment_percentage !== null &&
        vendor.before_event_payment_percentage !== undefined
          ? vendor.before_event_payment_percentage
          : "",
      after_event_payment_percentage:
        vendor.after_event_payment_percentage !== null &&
        vendor.after_event_payment_percentage !== undefined
          ? vendor.after_event_payment_percentage
          : "",
    });
    setIsModalOpen(true);
  };

  const handleDelete = async (id: number) => {
    showConfirm({
      title: "Delete Vendor",
      message:
        "Are you sure you want to delete this vendor? This cannot be undone.",
      type: "danger",
      confirmText: "Delete",
      onConfirm: async () => {
        try {
          await VendorService.delete(id);
          showNotification("Vendor deleted successfully", "success");
          fetchVendors();
        } catch (e) {
          console.error("Failed to delete vendor", e);
          showNotification("Failed to delete vendor", "error");
        }
      },
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    const payload = new FormData();
    Object.entries(formData).forEach(([key, value]) => {
      if (key === "logo") {
        if (value instanceof File) {
          payload.append("logo", value);
        }
      } else if (
        key === "before_event_payment_percentage" ||
        key === "after_event_payment_percentage"
      ) {
        if (value !== "" && value !== null && value !== undefined) {
          payload.append(key, String(value));
        } else if (editingVendor) {
          payload.append(key, "");
        }
      } else if (value !== null && value !== "") {
        payload.append(key, value as string);
      }
    });

    try {
      setIsSaving(true);
      if (editingVendor) {
        await VendorService.update(editingVendor.vendor_id, payload);
      } else {
        await VendorService.create(payload);
      }
      setIsModalOpen(false);
      showNotification(
        editingVendor ? "Vendor updated!" : "Vendor created!",
        "success",
      );
      fetchVendors();
    } catch (error) {
      console.error("Failed to save vendor", error);
      showNotification("Failed to save vendor", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const filteredVendors = vendors.filter((v) => {
    const searchString =
      `${v.business_name} ${v.contact_name} ${v.service}`.toLowerCase();
    return searchString.includes(searchTerm.toLowerCase());
  });

  const displayedVendors = filteredVendors.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage,
  );
  const activeVendors = vendors.filter((v) => v.status === "active").length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Vendor Directory
          </h1>
          <p className="text-[var(--text-muted)]">
            Manage service providers used across your projects.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl p-1 shadow-sm mr-2">
            <button
              onClick={() => {
                setViewType("card");
                localStorage.setItem("vendorsViewType", "card");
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
                localStorage.setItem("vendorsViewType", "list");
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
            Add Vendor
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 border-b border-[var(--border-soft)]">
        {(["vendors", "reviews"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              "px-4 py-2.5 text-sm font-bold border-b-2 -mb-px transition-colors",
              tab === t
                ? "border-brand-primary text-[var(--text-main)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-main)]",
            )}
          >
            {t === "vendors" ? "Vendors" : "Reviews"}
          </button>
        ))}
      </div>

      {tab === "reviews" ? (
        <VendorReviewsList />
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-2 mt-4">
            <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-[var(--text-muted)]">
                  Total Vendors
                </p>
                <p className="text-2xl font-bold text-[var(--text-main)]">
                  {vendors.length}
                </p>
              </div>
              <div className="p-3 bg-brand-primary/10 rounded-xl text-brand-primary">
                <Truck size={24} />
              </div>
            </div>
            <div className="bg-[var(--bg-surface)] p-6 rounded-2xl border border-[var(--border-soft)] shadow-sm flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-[var(--text-muted)]">
                  Active Vendors
                </p>
                <p className="text-2xl font-bold text-[var(--text-main)]">
                  {activeVendors}
                </p>
              </div>
              <div className="p-3 bg-emerald-500/10 rounded-xl text-emerald-500">
                <ShieldCheck size={24} />
              </div>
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
              placeholder="Search by name, contact, or service..."
              className="w-full pl-10 pr-4 py-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-2xl outline-none focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all shadow-sm"
            />
          </div>

          {isLoading ? (
            <div className="flex justify-center p-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-primary"></div>
            </div>
          ) : displayedVendors.length === 0 ? (
            <div className="text-center py-12 text-[var(--text-muted)] bg-[var(--bg-app)] rounded-2xl border border-dashed border-[var(--border-soft)]">
              No vendors found.
            </div>
          ) : viewType === "card" ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {displayedVendors.map((vendor) => {
                const beforePct =
                  vendor.effective_before_event_payment_percentage ??
                  vendor.before_event_payment_percentage ??
                  orgConfig.before;
                const afterPct =
                  vendor.effective_after_event_payment_percentage ??
                  vendor.after_event_payment_percentage ??
                  orgConfig.after;
                const isCustomTerms =
                  vendor.before_event_payment_percentage !== null &&
                  vendor.before_event_payment_percentage !== undefined &&
                  vendor.before_event_payment_percentage !== "";

                return (
                  <div
                    key={vendor.vendor_id}
                    onClick={() => setViewingVendor(vendor)}
                    className="bg-[var(--bg-surface)] rounded-3xl border border-[var(--border-soft)] p-6 hover:shadow-xl hover:border-brand-primary/20 transition-all group cursor-pointer flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-start justify-between mb-6">
                        <div className="w-14 h-14 bg-[var(--bg-app)] rounded-2xl flex items-center justify-center text-xl font-bold text-[var(--text-muted)] group-hover:bg-brand-primary/10 group-hover:text-brand-primary border border-[var(--border-soft)] transition-colors overflow-hidden">
                          {vendor.logo ? (
                            <img
                              src={vendor.logo}
                              alt={vendor.business_name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            (vendor.business_name?.[0] || "V").toUpperCase()
                          )}
                        </div>
                        <div
                          className="flex gap-2 items-center"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            className={cn(
                              "px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider",
                              vendor.status === "active"
                                ? "bg-emerald-500/10 text-emerald-500"
                                : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                            )}
                          >
                            {vendor.status}
                          </span>
                          <ActionMenu items={vendorActions(vendor)} />
                        </div>
                      </div>

                      <div className="space-y-1 mb-4">
                        <h3 className="text-lg font-bold text-[var(--text-main)] group-hover:text-brand-primary transition-colors">
                          {vendor.business_name}
                        </h3>
                        {ratings[vendor.vendor_id] && (
                          <div
                            className="flex items-center gap-1.5"
                            title={`${
                              ratings[vendor.vendor_id].reviews
                            } review(s) · ${
                              ratings[vendor.vendor_id].late +
                              ratings[vendor.vendor_id].no_show
                            } late/no-show`}
                          >
                            <Stars
                              value={ratings[vendor.vendor_id].avg_rating}
                              size="w-3.5 h-3.5"
                            />
                            <span className="text-xs font-semibold text-[var(--text-muted)]">
                              {ratings[vendor.vendor_id].avg_rating} (
                              {ratings[vendor.vendor_id].reviews})
                            </span>
                          </div>
                        )}
                        <p className="text-sm text-[var(--text-muted)] font-medium">
                          {vendor.contact_name || "No Contact Person"}
                        </p>
                      </div>

                      <div className="space-y-2.5 mb-6">
                        <div className="flex items-center gap-3 text-sm text-[var(--text-muted)]">
                          <Briefcase className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          <span className="truncate">{vendor.service}</span>
                        </div>
                        <div className="flex items-center gap-3 text-sm text-[var(--text-muted)]">
                          <Mail className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          <span className="truncate">
                            {vendor.contact_email || "N/A"}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-sm text-[var(--text-muted)]">
                          <Phone className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          <span className="truncate">
                            {vendor.contact_phone || "N/A"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[var(--text-muted)] flex items-center gap-1.5 font-medium">
                          <CreditCard className="w-3.5 h-3.5 text-brand-primary" />
                          <span>Terms:</span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-[var(--text-main)]">
                            {beforePct}% / {afterPct}%
                          </span>
                          {isCustomTerms ? (
                            <span className="text-[9px] px-1.5 py-0.5 rounded font-bold bg-brand-primary/10 text-brand-primary uppercase">
                              Custom
                            </span>
                          ) : (
                            <span className="text-[9px] px-1.5 py-0.5 rounded font-medium text-[var(--text-muted)] bg-[var(--bg-app)] border border-[var(--border-soft)]">
                              Default
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-end">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setViewingVendor(vendor);
                          }}
                          className="flex items-center gap-1.5 text-xs font-bold text-brand-primary hover:underline"
                        >
                          View Profile
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="text-[var(--text-muted)] text-xs uppercase tracking-wider border-b border-[var(--border-soft)]">
                      <th className="py-4 px-6 font-bold">Vendor Name</th>
                      <th className="py-4 px-6 font-bold">Contact Info</th>
                      <th className="py-4 px-6 font-bold">Service</th>
                      <th className="py-4 px-6 font-bold">Payment Terms</th>
                      <th className="py-4 px-6 font-bold text-center">
                        Projects
                      </th>
                      <th className="py-4 px-6 font-bold text-right">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {displayedVendors.map((vendor) => {
                      const beforePct =
                        vendor.effective_before_event_payment_percentage ??
                        vendor.before_event_payment_percentage ??
                        orgConfig.before;
                      const afterPct =
                        vendor.effective_after_event_payment_percentage ??
                        vendor.after_event_payment_percentage ??
                        orgConfig.after;
                      const isCustomTerms =
                        vendor.before_event_payment_percentage !== null &&
                        vendor.before_event_payment_percentage !== undefined &&
                        vendor.before_event_payment_percentage !== "";

                      return (
                        <tr
                          key={vendor.vendor_id}
                          onClick={() => setViewingVendor(vendor)}
                          className="hover:bg-[var(--bg-app)] transition-colors group cursor-pointer"
                        >
                          <td className="py-4 px-6 font-bold text-[var(--text-main)]">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 bg-[var(--bg-app)] rounded-xl flex items-center justify-center text-sm font-bold text-[var(--text-muted)] group-hover:bg-brand-primary/10 group-hover:text-brand-primary border border-[var(--border-soft)] transition-colors overflow-hidden shrink-0">
                                {vendor.logo ? (
                                  <img
                                    src={vendor.logo}
                                    alt={vendor.business_name}
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  (
                                    vendor.business_name?.[0] || "V"
                                  ).toUpperCase()
                                )}
                              </div>
                              <div className="flex flex-col">
                                <span className="group-hover:text-brand-primary transition-colors">
                                  {vendor.business_name}
                                </span>
                                <div className="flex gap-2 items-center mt-0.5">
                                  <span
                                    className={cn(
                                      "px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider",
                                      vendor.status === "active"
                                        ? "bg-emerald-500/10 text-emerald-500"
                                        : "bg-rose-500/10 text-rose-500",
                                    )}
                                  >
                                    {vendor.status}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-4 px-6">
                            <div className="flex flex-col gap-1 text-[var(--text-muted)]">
                              {vendor.contact_name && (
                                <div className="flex items-center gap-1.5 whitespace-nowrap">
                                  <User className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate max-w-[150px]">
                                    {vendor.contact_name}
                                  </span>
                                </div>
                              )}
                              {vendor.contact_email && (
                                <div className="flex items-center gap-1.5 whitespace-nowrap">
                                  <Mail className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate max-w-[150px]">
                                    {vendor.contact_email}
                                  </span>
                                </div>
                              )}
                              {vendor.contact_phone && (
                                <div className="flex items-center gap-1.5 whitespace-nowrap">
                                  <Phone className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate max-w-[150px]">
                                    {vendor.contact_phone}
                                  </span>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="py-4 px-6">
                            <span className="bg-brand-primary/10 text-brand-primary px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider">
                              {vendor.service || "General"}
                            </span>
                          </td>
                          <td className="py-4 px-6">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-[var(--text-main)] text-xs">
                                {beforePct}% / {afterPct}%
                              </span>
                              {isCustomTerms ? (
                                <span className="text-[9px] px-1.5 py-0.5 rounded font-bold bg-brand-primary/10 text-brand-primary uppercase">
                                  Custom
                                </span>
                              ) : (
                                <span className="text-[9px] px-1.5 py-0.5 rounded font-medium text-[var(--text-muted)] bg-[var(--bg-app)] border border-[var(--border-soft)]">
                                  Default
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-4 px-6 text-center font-bold text-[var(--text-main)]">
                            {vendor.projects_count || 0}
                          </td>
                          <td
                            className="py-4 px-6 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ActionMenu items={vendorActions(vendor)} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="md:hidden divide-y divide-[var(--border-subtle)]">
                {displayedVendors.map((vendor) => {
                  const beforePct =
                    vendor.effective_before_event_payment_percentage ??
                    vendor.before_event_payment_percentage ??
                    orgConfig.before;
                  const afterPct =
                    vendor.effective_after_event_payment_percentage ??
                    vendor.after_event_payment_percentage ??
                    orgConfig.after;
                  const isCustomTerms =
                    vendor.before_event_payment_percentage !== null &&
                    vendor.before_event_payment_percentage !== undefined &&
                    vendor.before_event_payment_percentage !== "";

                  return (
                    <div
                      key={vendor.vendor_id}
                      onClick={() => setViewingVendor(vendor)}
                      className="p-4 hover:bg-[var(--bg-app)] transition-colors cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-[var(--bg-app)] rounded-xl flex items-center justify-center text-sm font-bold text-[var(--text-muted)] border border-[var(--border-soft)] overflow-hidden shrink-0">
                            {vendor.logo ? (
                              <img
                                src={vendor.logo}
                                alt={vendor.business_name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              (vendor.business_name?.[0] || "V").toUpperCase()
                            )}
                          </div>
                          <div>
                            <p className="font-bold text-[var(--text-main)] text-sm">
                              {vendor.business_name}
                            </p>
                            <span
                              className={cn(
                                "inline-block mt-0.5 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider",
                                vendor.status === "active"
                                  ? "bg-emerald-500/10 text-emerald-500"
                                  : "bg-rose-500/10 text-rose-500",
                              )}
                            >
                              {vendor.status}
                            </span>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="bg-brand-primary/10 text-brand-primary px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider">
                            {vendor.service || "General"}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)] pl-12">
                        {vendor.contact_name && (
                          <div className="flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {vendor.contact_name}
                            </span>
                          </div>
                        )}
                        {vendor.contact_email && (
                          <div className="flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {vendor.contact_email}
                            </span>
                          </div>
                        )}
                        {vendor.contact_phone && (
                          <div className="flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {vendor.contact_phone}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between mt-1 pt-1 border-t border-[var(--border-subtle)] text-[11px]">
                          <span className="flex items-center gap-1">
                            <CreditCard className="w-3 h-3 text-brand-primary" />
                            Terms:{" "}
                            <strong>
                              {beforePct}% / {afterPct}%
                            </strong>
                            {isCustomTerms ? (
                              <span className="text-[8px] px-1 rounded bg-brand-primary/10 text-brand-primary">
                                Custom
                              </span>
                            ) : null}
                          </span>
                          <span>{vendor.projects_count || 0} projects</span>
                        </div>
                      </div>

                      <div
                        className="flex justify-end mt-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ActionMenu items={vendorActions(vendor)} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!isLoading && filteredVendors.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className="text-sm text-[var(--text-muted)]">
                  Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
                  {Math.min(currentPage * itemsPerPage, filteredVendors.length)}{" "}
                  of {filteredVendors.length} results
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
                      Math.min(
                        Math.ceil(filteredVendors.length / itemsPerPage),
                        p + 1,
                      ),
                    )
                  }
                  className="p-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-lg text-[var(--text-main)] hover:bg-[var(--bg-app)] disabled:opacity-50"
                  disabled={
                    currentPage ===
                    Math.ceil(filteredVendors.length / itemsPerPage)
                  }
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                {editingVendor ? "Edit Vendor" : "Add New Vendor"}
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
              <div className="p-6 space-y-6 overflow-y-auto flex-1">
                <div className="flex flex-col items-center justify-center space-y-3">
                  <div className="relative group">
                    <div className="w-24 h-24 rounded-full bg-[var(--bg-app)] border border-[var(--border-soft)] flex items-center justify-center overflow-hidden">
                      {formData.logo ? (
                        <img
                          src={
                            formData.logo instanceof File
                              ? URL.createObjectURL(formData.logo)
                              : formData.logo
                          }
                          alt="Logo Preview"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Building2 className="w-10 h-10 text-[var(--text-muted)]" />
                      )}
                    </div>
                    <label className="absolute bottom-0 right-0 p-1.5 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-full shadow-sm cursor-pointer hover:bg-[var(--bg-app)] transition-colors">
                      <Upload className="w-4 h-4 text-[var(--text-main)]" />
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          if (e.target.files && e.target.files[0]) {
                            setFormData({
                              ...formData,
                              logo: e.target.files[0],
                            });
                          }
                        }}
                      />
                    </label>
                  </div>
                  <span className="text-xs font-bold text-[var(--text-muted)]">
                    Vendor Logo (Optional)
                  </span>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Vendor Business Name{" "}
                    <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={formData.business_name}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        business_name: e.target.value,
                      })
                    }
                    placeholder="e.g. Bright Sound & Lighting"
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Vendor Service <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={formData.service}
                    onChange={(e) =>
                      setFormData({ ...formData, service: e.target.value })
                    }
                    placeholder="e.g. Sound & Lighting Rental"
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Contact Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={formData.contact_name}
                    onChange={(e) =>
                      setFormData({ ...formData, contact_name: e.target.value })
                    }
                    placeholder="Contact Person"
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Contact Email
                    </label>
                    <input
                      type="email"
                      value={formData.contact_email}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          contact_email: e.target.value,
                        })
                      }
                      placeholder="Optional"
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Contact Phone
                    </label>
                    <input
                      type="tel"
                      value={formData.contact_phone}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          contact_phone: e.target.value,
                        })
                      }
                      placeholder="Optional"
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Description
                  </label>
                  <textarea
                    rows={3}
                    value={formData.description}
                    onChange={(e) =>
                      setFormData({ ...formData, description: e.target.value })
                    }
                    placeholder="What this vendor provides..."
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all resize-none"
                  />
                </div>

                <div className="space-y-3 pt-3 border-t border-[var(--border-soft)]">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-bold text-[var(--text-main)] flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-brand-primary" />{" "}
                      Vendor Payment Terms
                    </label>
                    <span className="text-[10px] font-bold text-[var(--text-muted)] bg-[var(--bg-surface)] px-2 py-0.5 rounded-full border border-[var(--border-soft)]">
                      {formData.before_event_payment_percentage !== ""
                        ? "Custom Override"
                        : `Default: ${orgConfig.before}% / ${orgConfig.after}%`}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    Percentage split for payments. Leave blank to inherit the
                    workspace default ({orgConfig.before}% before /{" "}
                    {orgConfig.after}% after event).
                  </p>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-[var(--text-muted)]">
                        Before Event (%)
                      </label>
                      <div className="relative">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          placeholder={String(orgConfig.before)}
                          value={formData.before_event_payment_percentage}
                          onChange={(e) => {
                            const val =
                              e.target.value === ""
                                ? ""
                                : Math.min(
                                    100,
                                    Math.max(0, Number(e.target.value)),
                                  );
                            const afterVal =
                              val === "" ? "" : 100 - Number(val);
                            setFormData({
                              ...formData,
                              before_event_payment_percentage: val,
                              after_event_payment_percentage: afterVal,
                            });
                          }}
                          className="w-full px-4 py-2.5 pr-8 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all font-bold text-sm"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)] font-bold">
                          %
                        </span>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-[var(--text-muted)]">
                        After Event (%)
                      </label>
                      <div className="relative">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          placeholder={String(orgConfig.after)}
                          value={formData.after_event_payment_percentage}
                          onChange={(e) => {
                            const val =
                              e.target.value === ""
                                ? ""
                                : Math.min(
                                    100,
                                    Math.max(0, Number(e.target.value)),
                                  );
                            const beforeVal =
                              val === "" ? "" : 100 - Number(val);
                            setFormData({
                              ...formData,
                              after_event_payment_percentage: val,
                              before_event_payment_percentage: beforeVal,
                            });
                          }}
                          className="w-full px-4 py-2.5 pr-8 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all font-bold text-sm"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)] font-bold">
                          %
                        </span>
                      </div>
                    </div>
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
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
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
                  disabled={
                    isSaving ||
                    !formData.business_name.trim() ||
                    !formData.service.trim() ||
                    !formData.contact_name.trim()
                  }
                  className="px-6 py-2.5 bg-brand-primary text-white font-bold rounded-xl hover:bg-brand-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSaving
                    ? "Saving..."
                    : editingVendor
                      ? "Save Changes"
                      : "Create Vendor"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Profile Modal */}
      {viewingVendor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Vendor Profile
              </h2>
              <button
                onClick={() => setViewingVendor(null)}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 overflow-y-auto">
              <div className="flex items-center space-x-4 mb-6">
                <div className="w-16 h-16 rounded-full bg-[var(--bg-app)] border border-[var(--border-soft)] flex items-center justify-center overflow-hidden shrink-0">
                  {viewingVendor.logo ? (
                    <img
                      src={viewingVendor.logo}
                      alt="Logo"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Building2 className="w-8 h-8 text-[var(--text-muted)]" />
                  )}
                </div>
                <div>
                  <h3 className="text-xl font-bold text-[var(--text-main)]">
                    {viewingVendor.business_name}
                  </h3>
                  <div className="flex items-center text-sm text-[var(--text-muted)] mt-1">
                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-brand-primary/10 text-brand-primary uppercase">
                      {viewingVendor.status}
                    </span>
                    {viewingVendor.service && (
                      <span className="ml-3">{viewingVendor.service}</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
                    Contact Person
                  </span>
                  <p className="text-sm font-medium text-[var(--text-main)]">
                    {viewingVendor.contact_name || "N/A"}
                  </p>
                </div>
                <div className="space-y-1">
                  <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
                    Contact Email
                  </span>
                  <p className="text-sm font-medium text-[var(--text-main)]">
                    {viewingVendor.contact_email || "N/A"}
                  </p>
                </div>
                <div className="space-y-1">
                  <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
                    Contact Phone
                  </span>
                  <p className="text-sm font-medium text-[var(--text-main)]">
                    {viewingVendor.contact_phone || "N/A"}
                  </p>
                </div>
              </div>

              <div className="p-4 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5 text-brand-primary" />{" "}
                    Payment Terms
                  </span>
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider",
                      viewingVendor.before_event_payment_percentage !== null &&
                        viewingVendor.before_event_payment_percentage !==
                          undefined &&
                        viewingVendor.before_event_payment_percentage !== ""
                        ? "bg-brand-primary/10 text-brand-primary"
                        : "bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-soft)]",
                    )}
                  >
                    {viewingVendor.before_event_payment_percentage !== null &&
                    viewingVendor.before_event_payment_percentage !==
                      undefined &&
                    viewingVendor.before_event_payment_percentage !== ""
                      ? "Custom Override"
                      : "Inherited Default"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="p-3 bg-[var(--bg-surface)] rounded-xl border border-[var(--border-soft)]">
                    <span className="text-[11px] text-[var(--text-muted)] font-medium">
                      Before Event
                    </span>
                    <p className="text-base font-bold text-[var(--text-main)] mt-0.5">
                      {viewingVendor.effective_before_event_payment_percentage ??
                        viewingVendor.before_event_payment_percentage ??
                        orgConfig.before}
                      %
                    </p>
                  </div>
                  <div className="p-3 bg-[var(--bg-surface)] rounded-xl border border-[var(--border-soft)]">
                    <span className="text-[11px] text-[var(--text-muted)] font-medium">
                      After Event
                    </span>
                    <p className="text-base font-bold text-[var(--text-main)] mt-0.5">
                      {viewingVendor.effective_after_event_payment_percentage ??
                        viewingVendor.after_event_payment_percentage ??
                        orgConfig.after}
                      %
                    </p>
                  </div>
                </div>
              </div>

              {viewingVendor.description && (
                <div className="space-y-1 pt-4 border-t border-[var(--border-soft)]">
                  <span className="text-xs font-bold text-[var(--text-muted)] uppercase">
                    Description
                  </span>
                  <p className="text-sm font-medium text-[var(--text-main)] whitespace-pre-wrap">
                    {viewingVendor.description}
                  </p>
                </div>
              )}

              <VendorHistory vendorId={viewingVendor.vendor_id} />
            </div>

            <div className="flex items-center justify-end p-6 border-t border-[var(--border-soft)] bg-[var(--bg-surface)] shrink-0">
              <button
                onClick={() => {
                  setViewingVendor(null);
                  openEditModal(viewingVendor);
                }}
                className="px-6 py-2.5 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] font-bold rounded-xl hover:bg-[var(--bg-surface)] transition-colors flex items-center gap-2"
              >
                <Edit2 className="w-4 h-4" /> Edit Vendor
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
