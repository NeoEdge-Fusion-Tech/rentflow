import React, { useState, useEffect } from "react";
import { ClientPicker } from "../components/ClientPicker";
import { ActionMenu } from "../components/ActionMenu";
import {
  DateFilterBar,
  DEFAULT_DATE_FILTER,
  DateFilterValue,
  dateFilterParams,
  isDateFilterActive,
} from "../components/DateFilterBar";
import { RevenueDisplay } from "../components/RevenueDisplay";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { BookingHandoverPanel } from "../components/BookingHandoverPanel";
import { motion, AnimatePresence } from "framer-motion";
import { useNotification } from "../context/NotificationContext";
import {
  User,
  Plus,
  Trash2,
  Search,
  DollarSign,
  Truck,
  Calendar,
  Clock,
  Package,
  Filter,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  FileText,
  Receipt,
  Edit2,
  Edit3,
  Save,
  X,
  Download,
  Eye,
  ReceiptText,
  Printer,
  Settings2,
  MessageSquare,
} from "lucide-react";
import {
  apiErrorMessage,
  cn,
  describePeriods,
  hirePeriods,
  localToISO,
  EVENT_TYPE_OPTIONS,
  eventTypeLabel,
} from "@/src/utils";
import { PdfViewerModal } from "../components/PdfViewerModal";
import {
  CacheAge,
  ListLoading,
  LoadFailed,
  readPageCache,
  useLatestRequest,
  writePageCache,
} from "../components/Loading";
import {
  StoreRequestPanel,
  STATUS_LABELS,
} from "../components/StoreRequestPanel";
import { BookingAccessoryChecks } from "../components/BookingAccessoryChecks";
import {
  PAYMENT_METHODS,
  RecordPaymentModal,
} from "../components/RecordPaymentModal";

import {
  BookingService,
  ProductService,
  ClientService,
  StatsService,
  InvoiceService,
  ReceiptService,
  PaymentService,
  AuthService,
  readIssueResult,
} from "../api";

const extractErrorMessage = (e: any, defaultMsg = "An error occurred") =>
  apiErrorMessage(e, defaultMsg);

// Set only by checking items out and in (fix list 1).
const HANDOVER_LABELS: Record<string, string> = {
  picked_up: "Picked Up",
  returned: "Returned",
  returned_incomplete: "Return Incomplete",
};

// Anything on the booking has been picked up (even if back since).
const wentOut = (b: any) =>
  ["picked_up", "returned", "returned_incomplete"].includes(b?.status) ||
  (b?.items || []).some((i: any) => Number(i.total_picked_up) > 0);

export function Bookings() {
  const navigate = useNavigate();
  const { showNotification, showConfirm } = useNotification();
  const [activeTab, setActiveTab] = useState("All");
  const [isAddingBooking, setIsAddingBooking] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState<any | null>(null);
  // The booking a payment is being recorded for (RecordPaymentModal).
  const [paymentBooking, setPaymentBooking] = useState<any | null>(null);
  const [showReceiptPreview, setShowReceiptPreview] = useState(false);
  const [pdfViewer, setPdfViewer] = useState<{
    title: string;
    filename: string;
    blob: Blob | null;
  } | null>(null);
  const [editingReceipt, setEditingReceipt] = useState<any>(null);
  const [isGeneratingPaymentLink, setIsGeneratingPaymentLink] = useState<
    any | null
  >(null);
  const [paymentLinkAmount, setPaymentLinkAmount] = useState<number>(0);

  const [activeDropdown, setActiveDropdown] = useState<number | null>(null);
  const [activeEditDropdown, setActiveEditDropdown] = useState<number | null>(
    null,
  );
  const [searchQueries, setSearchQueries] = useState<Record<number, string>>(
    {},
  );
  const [editSearchQueries, setEditSearchQueries] = useState<
    Record<number, string>
  >({});

  useEffect(() => {
    const handleClickOutside = () => {
      setActiveDropdown(null);
      setActiveEditDropdown(null);
    };
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, []);

  useEffect(() => {
    if (selectedBooking) {
      fetchBillingDocs(selectedBooking.booking_id);
    }
  }, [selectedBooking]);

  const fetchBillingDocs = async (bookingId: any) => {
    try {
      const invRes = await InvoiceService.getAll({ booking: bookingId });
      setBookingInvoices(invRes.data.results || invRes.data);

      const recRes = await ReceiptService.getAll({
        payment__booking: bookingId,
      });
      setBookingReceipts(recRes.data.results || recRes.data);
    } catch (err) {
      console.error("Failed to fetch billing docs", err);
    }
  };

  const handleGenerateReceipt = async () => {
    try {
      setIsLoading(true);
      if (editingReceipt) {
        await ReceiptService.update(editingReceipt.receipt_id, {
          notes: editingReceipt.notes,
          status: editingReceipt.status,
        });
        showNotification("Receipt updated successfully.", "success");
      }
      fetchBookings();
      setShowReceiptPreview(false);
      setEditingReceipt(null);
    } catch (e) {
      showNotification("Failed to process receipt.", "error");
    } finally {
      setIsLoading(false);
    }
  };

  const handleUpdateDocument = async (
    docType: "invoice" | "receipt",
    id: any,
    data: any,
  ) => {
    setIsLoading(true);
    try {
      if (docType === "invoice") {
        await InvoiceService.update(id, data);
      } else {
        await ReceiptService.update(id, data);
      }
      setEditingDoc(null);
      await fetchBillingDocs(selectedBooking?.booking_id);
    } catch (err) {
      console.error("Failed to update document", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreatePayment = async (bookingId: number, amount: number) => {
    setIsLoading(true);
    try {
      await PaymentService.create({
        booking: bookingId,
        amount: amount,
        status: "completed",
      });
      // Refresh booking data to get updated payments and total_paid
      const res = await BookingService.get(bookingId);
      setSelectedBooking(res.data);
      await fetchBillingDocs(bookingId);
      fetchBookings();
    } catch (err) {
      console.error("Failed to create payment", err);
      showNotification("Failed to record payment", "error");
    } finally {
      setIsLoading(false);
    }
  };

  const handleDownloadDocument = async (
    docType: "invoice" | "receipt",
    id: any,
    fileName: string,
    action: "view" | "download" = "view",
  ) => {
    if (action === "view") {
      setPdfViewer({
        title: `${
          docType === "invoice" ? "Invoice" : "Receipt"
        } ${fileName.replace(/^(invoice|receipt)_/, "")}`,
        filename: fileName,
        blob: null,
      });
    }

    try {
      const response =
        docType === "invoice"
          ? await InvoiceService.download(id, { issue: action === "download" })
          : await ReceiptService.download(id);

      const blob = new Blob([response.data], { type: "application/pdf" });

      if (action === "view") {
        setPdfViewer((v) => v && { ...v, blob });
      } else {
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.setAttribute(
          "download",
          fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`,
        );
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => window.URL.revokeObjectURL(url), 10_000);
        const issued = readIssueResult(response);
        if (issued.status) {
          showNotification("Invoice marked as issued.", "success");
          if (selectedBooking) fetchBillingDocs(selectedBooking.booking_id);
        } else if (issued.blocked) {
          showNotification(
            `Downloaded as a draft. ${issued.blocked}`,
            "warning",
          );
        }
      }
    } catch (err) {
      console.error(`Failed to ${action} document`, err);
      showNotification(`Failed to load document`, "error");
      setPdfViewer(null);
    }
  };
  const [isManagingBooking, setIsManagingBooking] = useState(false);
  const [activeManagerTab, setActiveManagerTab] = useState<"items" | "billing">(
    "items",
  );
  const [bookingInvoices, setBookingInvoices] = useState<any[]>([]);
  const [bookingReceipts, setBookingReceipts] = useState<any[]>([]);
  const [editingDoc, setEditingDoc] = useState<{
    type: "invoice" | "receipt";
    data: any;
  } | null>(null);
  const [isViewingDetails, setIsViewingDetails] = useState(false);
  // /bookings?booking=ID opens that booking (links from a client's profile).
  const [linkParams, setLinkParams] = useSearchParams();
  useEffect(() => {
    const id = linkParams.get("booking");
    if (!id) return;
    BookingService.get(id)
      .then((res) => {
        setSelectedBooking(res.data);
        setIsViewingDetails(true);
      })
      .catch(() =>
        showNotification("That booking couldn't be opened.", "error"),
      )
      .finally(() => {
        const next = new URLSearchParams(linkParams);
        next.delete("booking");
        setLinkParams(next, { replace: true });
      });
  }, []);
  const [activeMenuId, setActiveMenuId] = useState<number | null>(null);
  const [editFormData, setEditFormData] = useState<any>(null);
  const [availableUnitsMap, setAvailableUnitsMap] = useState<
    Record<string, any[]>
  >({});
  const [expandedItemId, setExpandedItemId] = useState<number | null>(null);
  const [lastCreatedBooking, setLastCreatedBooking] = useState<any | null>(
    null,
  );
  const [showSuccessOverlay, setShowSuccessOverlay] = useState(false);
  const [paymentLink, setPaymentLink] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [dateFilter, setDateFilter] =
    useState<DateFilterValue>(DEFAULT_DATE_FILTER);
  const [isFilterOpen, setIsFilterOpen] = useState(false);

  const formatDateForInput = (dateString: string) => {
    if (!dateString) return "";
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return "";
      // Correct for timezone offset to get local time in ISO format
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
    } catch (e) {
      return "";
    }
  };

  // Refactored Booking Form State
  const [formData, setFormData] = useState({
    client_id: "",
    delivery_mode: "pickup",
    pickup_date: "",
    return_date: "",
    event_location: "",
    contact_name: "",
    contact_phone: "",
    booking_title: "",
    event_type: "",
    status: "request",
    amount_paid: 0,
    payment_method: "transfer",
    discount_amount: 0,
    discount_percentage: 0,
  });

  const [bookingItems, setBookingItems] = useState<any[]>([
    {
      product_id: "",
      quantity_booked: 1,
      unit_price: 0,
      available_qty: 0,
      available_units: [],
      selected_unit_ids: [],
    },
  ]);

  const [bookings, setBookings] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // The list's own loading state (saving uses isLoading).
  const [listLoading, setListLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  const [listSavedAt, setListSavedAt] = useState<number | null>(null);
  const newRequest = useLatestRequest();
  const isValidDate = (dateString: string) => {
    if (!dateString) return false;
    const d = new Date(dateString);
    return d instanceof Date && !isNaN(d.getTime()) && d.getFullYear() > 2000;
  };

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(6);

  const [clients, setClients] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const currencySymbol = localStorage.getItem("currencySymbol") || "$";
  const [currentUser, setCurrentUser] = useState<any>(null);

  const formatCurrency = (amount: number | string) => {
    const num = typeof amount === "string" ? parseFloat(amount) : amount;
    return (num || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // Clients, products and the user don't change with the tab: load once.
  React.useEffect(() => {
    fetchClients();
    fetchProducts();
    fetchCurrentUser();
  }, []);

  React.useEffect(() => {
    fetchBookings();
    fetchStats();
  }, [activeTab, startDate, endDate, dateFilter]);

  const fetchCurrentUser = async () => {
    try {
      const res = await AuthService.getMe();
      setCurrentUser(res.data);
    } catch (e) {
      console.error("Failed to fetch current user", e);
    }
  };

  // Debounced search. Not on first open: the effect above already loads
  // the list (it used to load twice, issue 82).
  const searchStarted = React.useRef(false);
  React.useEffect(() => {
    if (!searchStarted.current) {
      searchStarted.current = true;
      return;
    }
    const handler = setTimeout(() => {
      fetchBookings();
    }, 500);
    return () => clearTimeout(handler);
  }, [searchQuery]);

  const fetchStats = async () => {
    try {
      const res = await StatsService.getTenantStats();
      setStats(res.data);
    } catch (e) {
      console.error("Failed to fetch stats", e);
    }
  };

  const fetchClients = async () => {
    try {
      const res = await ClientService.getAll();
      setClients(res.data.results || res.data);
    } catch (e) {}
  };

  const fetchProducts = async () => {
    try {
      const res = await ProductService.getAll();
      setProducts(res.data.results || res.data);
    } catch (e) {}
  };

  const fetchAvailability = async (index: number, productId: string) => {
    if (!productId || !formData.pickup_date || !formData.return_date) return;
    try {
      const res = await ProductService.getAvailability(
        productId,
        formData.pickup_date,
        formData.return_date,
      );
      setBookingItems((prev) => {
        const newItems = [...prev];
        if (newItems[index]) {
          newItems[index] = {
            ...newItems[index],
            available_qty: res.data.available_quantity,
            available_units: res.data.available_units,
            unavailable_units: res.data.unavailable_units || [],
            // Which product (and dates) the figures above are for.
            availability_for: `${productId}|${formData.pickup_date}|${formData.return_date}`,
          };
        }
        return newItems;
      });
    } catch (e) {
      console.error("Failed to fetch availability", e);
    }
  };

  /** Why a unit picked on this line can't be booked, or null. Uses the
   * same reasons the server gives when it refuses the booking. */
  const unitProblem = (item: any): string | null => {
    if (!item.product_id || !formData.pickup_date || !formData.return_date)
      return null;
    const loadedFor = `${item.product_id}|${formData.pickup_date}|${formData.return_date}`;
    if (item.availability_for !== loadedFor) return null;
    const free = new Set(
      (item.available_units || []).map((u: any) => Number(u.product_unit_id)),
    );
    for (const id of (item.selected_unit_ids || []).map(Number)) {
      if (free.has(id)) continue;
      const u = (item.unavailable_units || []).find(
        (x: any) => Number(x.product_unit_id) === id,
      );
      const label = u?.serial_number || u?.name || "This unit";
      return `${label} can't be booked: ${
        u?.reason || "not available for these dates"
      }`;
    }
    return null;
  };

  // Re-fetch availability for all items when dates change
  React.useEffect(() => {
    bookingItems.forEach((item, index) => {
      if (item.product_id) fetchAvailability(index, item.product_id);
    });
  }, [formData.pickup_date, formData.return_date]);

  const validateForm = () => {
    if (!formData.client_id) {
      showNotification("Please select a client.", "warning");
      return false;
    }
    if (!formData.pickup_date || !formData.return_date) {
      showNotification(
        "Please select both pickup and return dates.",
        "warning",
      );
      return false;
    }
    if (new Date(formData.pickup_date) >= new Date(formData.return_date)) {
      showNotification("Return date must be after pickup date.", "warning");
      return false;
    }
    if (bookingItems.length === 0) {
      showNotification("Please add at least one product.", "warning");
      return false;
    }
    const blocked = bookingItems.map(unitProblem).find(Boolean);
    if (blocked) {
      showNotification(blocked, "warning");
      return false;
    }
    if (Number(formData.amount_paid) > grandTotal) {
      showNotification(
        "The amount paid is more than the booking total.",
        "warning",
      );
      return false;
    }
    if (bookingItems.some((i) => !i.product_id)) {
      showNotification(
        "One or more items have no product selected.",
        "warning",
      );
      return false;
    }

    // Overbooked check
    const overbookedItem = bookingItems.find(
      (i) => i.quantity_booked > i.available_qty,
    );
    if (overbookedItem) {
      const prod = products.find(
        (p) => p.product_id === parseInt(overbookedItem.product_id),
      );
      showNotification(
        `Overbooked: Only ${overbookedItem.available_qty} of "${
          prod?.name || "product"
        }" available.`,
        "error",
      );
      return false;
    }

    return true;
  };

  const openManageBooking = (booking: any) => {
    setSelectedBooking(booking);
    setIsManagingBooking(true);
    // Accessory lines follow their parent line on the server; they are not
    // edited directly.
    const initialItems = booking.items
      .filter((item: any) => !item.parent_item)
      .map((item: any) => ({
        ...item,
        selected_unit_ids: item.units.map(
          (u: any) => u.product_unit_id || u.product_unit,
        ),
      }));
    setEditFormData({
      pickup_date: formatDateForInput(booking.pickup_date),
      return_date: formatDateForInput(booking.return_date),
      event_location: booking.event_location || "",
      contact_name: booking.contact_name || "",
      contact_phone: booking.contact_phone || "",
      booking_title: booking.booking_title || "",
      event_type: booking.event_type || "",
      delivery_mode: booking.delivery_mode || "pickup",
      items: initialItems,
    });
    // Fetch available units for each product
    initialItems.forEach((item: any) => {
      fetchAvailableUnitsForManage(
        item.product,
        booking.booking_id,
        booking.pickup_date,
        booking.return_date,
      );
    });
  };

  // Why the booking can't be saved yet ("" when it can). The button is
  // disabled for exactly these reasons, and says which one.
  const returnBeforePickup = Boolean(
    formData.pickup_date &&
      formData.return_date &&
      new Date(formData.pickup_date) >= new Date(formData.return_date),
  );
  const bookingFormProblem = !formData.client_id
    ? "Choose a client."
    : !formData.pickup_date || !formData.return_date
      ? "Set the pickup and return dates."
      : returnBeforePickup
        ? "The return date must be after the pickup date."
        : bookingItems.length === 0 || !bookingItems.every((i) => i.product_id)
          ? "Add a product to every line."
          : "";
  const isBookingFormValid = !bookingFormProblem;

  const buildUnitsPayload = (item: any) => {
    const productId = item.product_id || item.product;
    const productObj = products.find(
      (p) => String(p.product_id) === String(productId),
    );
    const existingByUnitId = new Map<number, any>(
      (item.units || []).map((u: any) => [
        Number(u.product_unit_id || u.product_unit),
        u,
      ]),
    );
    const selectedIds: number[] = Array.isArray(item.selected_unit_ids)
      ? item.selected_unit_ids.map((id: any) => Number(id))
      : Array.from(existingByUnitId.keys());

    return selectedIds.map((unitId) => {
      const existing = existingByUnitId.get(unitId);
      const unitObj =
        productObj?.units?.find(
          (u: any) => Number(u.product_unit_id) === unitId,
        ) ||
        availableUnitsMap[productId]?.find(
          (u: any) => Number(u.product_unit_id) === unitId,
        );
      const isBulk = (unitObj?.unit_type || existing?.unit_type) === "bulk";
      const qty =
        selectedIds.length === 1 && isBulk
          ? Math.max(1, Number(item.quantity_booked) || 1)
          : existing?.quantity || 1;
      return {
        ...(existing?.booking_item_unit_id
          ? { booking_item_unit_id: existing.booking_item_unit_id }
          : {}),
        product_unit: unitId,
        quantity: qty,
        quantity_picked_up: existing?.quantity_picked_up || 0,
        quantity_returned_good: existing?.quantity_returned_good || 0,
        quantity_returned_damaged: existing?.quantity_returned_damaged || 0,
      };
    });
  };

  const handleCreateBooking = async () => {
    if (!validateForm()) return;

    try {
      setIsLoading(true);

      const payload = {
        client: parseInt(formData.client_id),
        delivery_mode: formData.delivery_mode,
        pickup_date: localToISO(formData.pickup_date),
        return_date: localToISO(formData.return_date),
        event_location: formData.event_location,
        contact_name: formData.contact_name,
        contact_phone: formData.contact_phone,
        booking_title: formData.booking_title,
        event_type: formData.event_type || null,
        status: formData.status,
        // Recorded as a payment with its receipt, not typed onto the booking.
        initial_payment: Number(formData.amount_paid) || 0,
        initial_payment_method: formData.payment_method,
        discount_amount: formData.discount_amount,
        discount_percentage: formData.discount_percentage,
        items: bookingItems.map((item) => ({
          product: parseInt(item.product_id),
          quantity_booked: item.quantity_booked,
          unit_price: item.unit_price,
          units: buildUnitsPayload(item),
        })),
      };

      const res = await BookingService.create(payload);
      setLastCreatedBooking(res.data);
      setShowSuccessOverlay(true);
      setPaymentLink(null);
      fetchBookings();
    } catch (e: any) {
      console.error(e);
      showNotification(
        extractErrorMessage(e, "Failed to create booking."),
        "error",
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleGeneratePaymentLink = async (booking: any, amount: number) => {
    if (!booking || !amount) return;
    try {
      setIsLoading(true);
      const res = await PaymentService.createLink(booking.booking_id, amount);
      setPaymentLink(res.data.payment_link);
    } catch (e) {
      showNotification("Failed to generate payment link", "error");
    } finally {
      setIsLoading(false);
    }
  };

  const resetForm = () => {
    setFormData({
      client_id: "",
      delivery_mode: "pickup",
      pickup_date: "",
      return_date: "",
      event_location: "",
      contact_name: "",
      contact_phone: "",
      booking_title: "",
      event_type: "",
      status: "request",
      discount_amount: 0,
      discount_percentage: 0,
    });
    setBookingItems([
      {
        product_id: "",
        quantity_booked: 1,
        unit_price: 0,
        available_qty: 0,
        available_units: [],
        selected_unit_ids: [],
      },
    ]);
  };

  // The booking and its invoice share one discount: saving it here also
  // updates the invoice (and a discount set on the invoice shows up here).
  const handleUpdateDiscount = async (
    bookingId: number,
    discountAmount: number,
    discountPercentage: number,
  ) => {
    try {
      setIsLoading(true);
      const res = await BookingService.patch(bookingId, {
        discount_amount: discountPercentage > 0 ? 0 : discountAmount,
        discount_percentage: discountPercentage,
      });
      setSelectedBooking(res.data);
      fetchBookings();
      showNotification("Discount saved to booking and invoice", "success");
    } catch (e) {
      showNotification("Failed to update discount", "error");
    } finally {
      setIsLoading(false);
    }
  };

  const fetchBookings = async () => {
    let params: any = { ...dateFilterParams(dateFilter) };
    if (activeTab === "missed") {
      params.status = "expired";
    } else if (activeTab === "overdue") {
      params.overdue = true;
    } else if (activeTab !== "All") params.status = activeTab;
    if (searchQuery) params.search = searchQuery;
    if (startDate) params.pickup_after = startDate;
    if (endDate) params.pickup_before = endDate;
    const cacheName = `bookings:${JSON.stringify(params)}`;
    // Coming back: show the last list at once, then update it.
    const cached = readPageCache<any[]>(cacheName);
    if (cached) {
      setBookings(cached.data);
      setListSavedAt(cached.savedAt);
    } else {
      setListSavedAt(null);
    }
    // Only the newest request may fill the list: an older, slower reply
    // for another tab is dropped (issue 56).
    const controller = newRequest();
    setListLoading(true);
    setListFailed(false);
    try {
      const response = await BookingService.getAll(params, controller.signal);
      if (controller.signal.aborted) return;
      const rows = response.data.results || response.data;
      setBookings(rows);
      writePageCache(cacheName, rows);
      setListSavedAt(null);
      setCurrentPage(1);
    } catch (error: any) {
      if (controller.signal.aborted || error?.code === "ERR_CANCELED") return;
      console.error("Error fetching bookings:", error);
      setListFailed(true);
    } finally {
      if (!controller.signal.aborted) {
        setListLoading(false);
        setIsLoading(false);
      }
    }
  };

  const handleSaveBookingEdits = async () => {
    if (!selectedBooking || !editFormData) return;

    if (!editFormData.pickup_date || !editFormData.return_date) {
      showNotification("Pickup and return dates are required.", "warning");
      return;
    }
    if (
      new Date(editFormData.pickup_date) >= new Date(editFormData.return_date)
    ) {
      showNotification("Return date must be after pickup date.", "warning");
      return;
    }
    if (editFormData.items.length === 0) {
      showNotification("At least one item is required.", "warning");
      return;
    }

    try {
      setIsLoading(true);

      // Overbooking check
      const overbookedItem = editFormData.items.find(
        (i: any) => i.quantity_booked > (i.available_qty ?? Infinity),
      );
      if (overbookedItem) {
        showNotification(
          `Overbooked: Only ${overbookedItem.available_qty} of "${overbookedItem.product_name}" available.`,
          "error",
        );
        return;
      }

      // Construct items for update
      const itemsUpdate = editFormData.items.map((item: any) => ({
        booking_item_id: item.booking_item_id,
        product: item.product_id || item.product,
        quantity_booked: item.quantity_booked,
        unit_price: item.unit_price,
        units: buildUnitsPayload(item),
      }));

      const { amount_paid: _paid, ...editable } = editFormData;
      const payload = {
        ...editable,
        pickup_date: localToISO(editFormData.pickup_date),
        return_date: localToISO(editFormData.return_date),
        items: itemsUpdate,
      };

      await BookingService.patch(selectedBooking.booking_id, payload);
      fetchBookings();
      setIsManagingBooking(false);
      setSelectedBooking(null);
      setEditFormData(null);
    } catch (e) {
      showNotification(
        extractErrorMessage(e, "Failed to save changes"),
        "error",
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleManageAddItem = () => {
    if (!editFormData) return;
    const newItem = {
      product: "",
      product_name: "Select Product",
      quantity_booked: 1,
      unit_price: 0,
      units: [],
      selected_unit_ids: [],
      is_new: true,
    };
    setEditFormData({
      ...editFormData,
      items: [...editFormData.items, newItem],
    });
  };

  const handleManageRemoveItem = (index: number) => {
    if (!editFormData) return;
    const newItems = editFormData.items.filter(
      (_: any, i: number) => i !== index,
    );
    setEditFormData({
      ...editFormData,
      items: newItems,
    });
  };

  const updateUnitTracking = (
    itemIndex: number,
    unitIndex: number,
    field: string,
    value: number,
  ) => {
    if (!editFormData) return;
    const newItems = [...editFormData.items];
    const newUnits = [...(newItems[itemIndex].units || [])];
    newUnits[unitIndex] = { ...newUnits[unitIndex], [field]: value };
    newItems[itemIndex] = { ...newItems[itemIndex], units: newUnits };
    setEditFormData({ ...editFormData, items: newItems });
  };

  // Linked lines (a lens that goes with a camera) aren't edited here, but
  // they are charged: they follow their main line's quantity and the dates,
  // as the server does (issue 20).
  const accessoryTotal = () => {
    const lines = (selectedBooking?.items || []).filter(
      (i: any) => i.parent_item,
    );
    return lines.reduce((acc: number, line: any) => {
      const parentNow = editFormData?.items?.find(
        (i: any) => i.booking_item_id === line.parent_item,
      );
      if (!parentNow) return acc; // main line removed: it goes too
      const parentBefore = (selectedBooking?.items || []).find(
        (i: any) => i.booking_item_id === line.parent_item,
      );
      const perMain =
        (line.quantity_booked || 0) / (parentBefore?.quantity_booked || 1);
      const qty = perMain * (parentNow.quantity_booked || 0);
      const periods = hirePeriods(
        line.price_unit || "",
        editFormData.pickup_date,
        editFormData.return_date,
      );
      return acc + (parseFloat(line.unit_price) || 0) * qty * periods;
    }, 0);
  };

  const calculateEditTotal = () => {
    if (!editFormData?.items) return 0;
    const itemsTotal =
      editFormData.items.reduce((acc: number, item: any) => {
        // Saved lines keep their pricing unit ("" = an old flat-priced line);
        // new lines use the product's, as the server does.
        const product = products.find(
          (p) =>
            String(p.product_id) === String(item.product_id || item.product),
        );
        const priceUnit =
          item.price_unit !== undefined && item.booking_item_id
            ? item.price_unit
            : firstUnitOf(product)?.unit || "";
        const periods = hirePeriods(
          priceUnit,
          editFormData.pickup_date,
          editFormData.return_date,
        );
        return (
          acc +
          (parseFloat(item.unit_price) || 0) * item.quantity_booked * periods
        );
      }, 0) + accessoryTotal();
    const discPercentage = selectedBooking?.discount_percentage || 0;
    const discAmount = parseFloat(selectedBooking?.discount_amount || 0);

    const discountVal =
      discPercentage > 0 ? itemsTotal * (discPercentage / 100) : discAmount;

    return Math.max(0, itemsTotal - discountVal);
  };

  const fetchAvailableUnitsForManage = async (
    productId: string,
    bookingId: number,
    start: string,
    end: string,
  ) => {
    if (!productId || !start || !end) return;
    try {
      const res = await ProductService.getAvailability(
        productId,
        start,
        end,
        bookingId,
      );
      const availQty = res.data.available_quantity;
      setAvailableUnitsMap((prev) => ({
        ...prev,
        [productId]: res.data.available_units,
      }));
      setEditFormData((prev) => {
        if (!prev) return prev;
        const newItems = prev.items.map((item: any) => {
          if ((item.product_id || item.product) === parseInt(productId)) {
            return { ...item, available_qty: availQty };
          }
          return item;
        });
        return { ...prev, items: newItems };
      });
    } catch (e) {
      console.error("Failed to fetch units for manage", e);
    }
  };

  const handleUpdateStatus = async (bookingId: number, newStatus: string) => {
    try {
      setIsLoading(true);
      await BookingService.patch(bookingId, { status: newStatus });
      fetchBookings();
      setIsManagingBooking(false);
      setSelectedBooking(null);
      setShowSuccessOverlay(false);
      setLastCreatedBooking(null);
      if (setIsAddingBooking) setIsAddingBooking(false);
      resetForm();
    } catch (e) {
      showNotification(
        extractErrorMessage(e, "Failed to update status"),
        "error",
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = async (id: number) => {
    const b =
      bookings.find((x: any) => x.booking_id === id) ||
      (selectedBooking?.booking_id === id ? selectedBooking : null);
    const label = `#${id}${b?.client_name ? ` for ${b.client_name}` : ""}`;
    // The server says whether it may go (not picked up, not paid) and what
    // goes with it; a booking that can't be deleted gets a warning only.
    let check: { allowed: boolean; problem?: string; warnings: string[] };
    try {
      check = (await BookingService.deleteCheck(id)).data;
    } catch (e) {
      showNotification(
        extractErrorMessage(e, "Couldn't check this booking"),
        "error",
      );
      return;
    }
    if (!check.allowed) {
      showConfirm({
        title: `Booking ${label} can't be deleted`,
        message: check.problem || "This booking can't be deleted.",
        notice: true,
        onConfirm: () => {},
      });
      return;
    }
    showConfirm({
      title: `Delete booking ${label}?`,
      message: [
        `Booking ${label} will be deleted for good.`,
        ...check.warnings.map((w) => `• ${w}`),
        "This can't be undone.",
      ].join("\n"),
      type: "danger",
      confirmText: "Delete anyway",
      onConfirm: async () => {
        try {
          setIsLoading(true);
          await BookingService.delete(id);
          showNotification("Booking deleted successfully", "success");
          fetchBookings();
        } catch (e) {
          console.error(e);
          showNotification(
            extractErrorMessage(e, "Failed to delete booking"),
            "error",
          );
        } finally {
          setIsLoading(false);
        }
      },
    });
  };

  // Products linked to a booked product go out with it (a lens with a
  // camera). The server adds them as their own lines on save; show them now,
  // priced the same way: a charged link costs the accessory's first unit's
  // rental price per piece, otherwise it's included free.
  const firstUnitOf = (product: any) =>
    [...(product?.units || [])].sort(
      (a: any, b: any) => a.product_unit_id - b.product_unit_id,
    )[0];

  /** A line's price for the hire: rate x quantity x periods, as the server
   * works it out (backend/inventory/pricing.py). */
  const linePricing = (item: any) => {
    const product = products.find(
      (p) => String(p.product_id) === String(item.product_id),
    );
    const chosen = (product?.units || []).find((u: any) =>
      (item.selected_unit_ids || [])
        .map(Number)
        .includes(Number(u.product_unit_id)),
    );
    const priceUnit = (chosen || firstUnitOf(product))?.unit || "";
    const periods = hirePeriods(
      priceUnit,
      formData.pickup_date,
      formData.return_date,
    );
    const rate = Number(item.unit_price) || 0;
    const qty = Number(item.quantity_booked) || 0;
    return {
      priceUnit,
      periods,
      length: describePeriods(priceUnit, periods),
      rate,
      total: rate * qty * periods,
    };
  };

  const accessoryLines = (item: any) => {
    const product = products.find(
      (p) => String(p.product_id) === String(item.product_id),
    );
    const qty = Number(item.quantity_booked) || 0;
    return (product?.linked_accessories || []).map((link: any) => {
      const acc = products.find((p) => p.product_id === link.accessory);
      const firstUnit = firstUnitOf(acc);
      const price = link.is_charged ? Number(firstUnit?.rental_price) || 0 : 0;
      const quantity = qty * (link.quantity || 1);
      // Hired for as long as the item it goes with, at its own pricing unit.
      const periods = hirePeriods(
        firstUnit?.unit || "",
        formData.pickup_date,
        formData.return_date,
      );
      return {
        name: link.accessory_name || acc?.name || "Accessory",
        quantity,
        is_charged: link.is_charged,
        price,
        length: describePeriods(firstUnit?.unit || "", periods),
        total: price * quantity * periods,
      };
    });
  };

  const totalBeforeDiscount = bookingItems.reduce(
    (acc, item) =>
      acc +
      linePricing(item).total +
      accessoryLines(item).reduce((t: number, a: any) => t + a.total, 0),
    0,
  );
  const discountVal =
    formData.discount_percentage > 0
      ? totalBeforeDiscount * (formData.discount_percentage / 100)
      : formData.discount_amount;
  const grandTotal = Math.max(0, totalBeforeDiscount - discountVal);

  return (
    // Nothing may push the page sideways on a phone (fix list 23).
    <div className="space-y-6 min-w-0 max-w-full overflow-x-clip">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[var(--text-main)]">
            Booking Management
          </h1>
          <p className="text-[var(--text-muted)]">
            Track rentals, schedules, and fulfillment status.
          </p>
        </div>
        <button
          onClick={() => setIsAddingBooking(true)}
          className="flex items-center justify-center gap-2 bg-brand-primary text-brand-accent px-4 py-2.5 rounded-xl font-bold hover:opacity-90 transition-colors shadow-sm shadow-brand-primary/20"
        >
          <Plus className="w-5 h-5" />
          New Booking
        </button>
      </div>

      {/* Module Stats */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mt-4 mb-2">
        {[
          {
            label: "Total",
            value: stats?.booking_stats?.total,
            color: "slate",
          },
          {
            label: "Request",
            value: stats?.booking_stats?.request,
            color: "amber",
          },
          {
            label: "Reserved",
            value: stats?.booking_stats?.reserved,
            color: "violet",
          },
          {
            label: "Booked",
            value: stats?.booking_stats?.confirmed,
            color: "blue",
          },
          {
            label: "Picked Up",
            value: stats?.booking_stats?.picked_up,
            color: "indigo",
          },
          {
            label: "Returned",
            value: stats?.booking_stats?.returned,
            color: "emerald",
          },
          {
            label: "Return Incomplete",
            value: stats?.booking_stats?.returned_incomplete,
            color: "rose",
          },
          {
            label: "Cancelled",
            value: stats?.booking_stats?.cancelled,
            color: "rose",
          },
        ].map((s, idx) => (
          <div
            key={idx}
            className="bg-[var(--bg-surface)] p-4 rounded-2xl border border-[var(--border-soft)] shadow-sm hover:shadow-md transition-all"
          >
            <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
              {s.label}
            </p>
            <p
              className={`text-xl font-black ${
                (
                  {
                    amber: "text-amber-600 dark:text-amber-400",
                    blue: "text-blue-600 dark:text-blue-400",
                    indigo: "text-indigo-600 dark:text-indigo-400",
                    emerald: "text-emerald-600 dark:text-emerald-400",
                    rose: "text-rose-600 dark:text-rose-400",
                    violet: "text-violet-600 dark:text-violet-400",
                  } as Record<string, string>
                )[s.color] || "text-[var(--text-link)]"
              }`}
            >
              {stats ? (
                s.value ?? 0
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-block h-6 w-10 rounded bg-[var(--bg-app)] animate-pulse motion-reduce:animate-none"
                />
              )}
            </p>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[var(--border-soft)] pb-px overflow-x-auto">
        {[
          "All",
          "request",
          "accepted",
          "reserved",
          "confirmed",
          "picked_up",
          "overdue",
          "returned",
          "returned_incomplete",
          "missed",
          "declined",
          "cancelled",
        ].map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={cn(
              "px-4 py-2 text-sm font-medium transition-all relative capitalize whitespace-nowrap",
              activeTab === tab
                ? "text-[var(--text-link)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
            )}
          >
            {tab === "All"
              ? "All"
              : tab === "missed"
                ? "Missed"
                : tab === "overdue"
                  ? "Overdue"
                  : STATUS_LABELS[tab] || tab}
            {activeTab === tab && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--text-link)] rounded-full" />
            )}
          </button>
        ))}
      </div>

      {/* Search & Filter */}
      <div className="flex flex-col md:flex-row gap-4 items-start md:items-center">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-muted)]" />
          <input
            type="text"
            placeholder="Search by booking ID, title, client, contact, venue, product or invoice…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-11 pl-10 pr-4 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl outline-none focus:ring-4 focus:ring-brand-primary/5 focus:border-brand-primary transition-all text-sm font-medium text-[var(--text-main)]"
          />
        </div>

        {/* Wraps and shrinks on phones: the fixed row used to push the
            whole page wider than the screen. */}
        <div className="flex flex-wrap items-center bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl p-1 gap-1 w-full md:w-auto min-w-0">
          <div className="flex items-center gap-2 px-3 sm:border-r border-[var(--border-subtle)] sm:mr-1">
            <Calendar className="w-4 h-4 text-[var(--text-muted)]" />
            <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest whitespace-nowrap">
              Pickup Window
            </span>
          </div>
          <div className="flex items-center gap-1 flex-1 min-w-0">
            <input
              type="date"
              aria-label="Pickup from"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="h-9 px-2 sm:px-3 flex-1 min-w-0 bg-[var(--bg-app)] border-none rounded-lg text-xs font-bold text-[var(--text-main)] focus:ring-2 focus:ring-brand-primary/20 outline-none"
            />
            <span className="text-[var(--border-soft)] font-bold">-</span>
            <input
              type="date"
              aria-label="Pickup to"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-9 px-2 sm:px-3 flex-1 min-w-0 bg-[var(--bg-app)] border-none rounded-lg text-xs font-bold text-[var(--text-main)] focus:ring-2 focus:ring-brand-primary/20 outline-none"
            />
          </div>
        </div>

        {(searchQuery ||
          startDate ||
          endDate ||
          isDateFilterActive(dateFilter)) && (
          <button
            onClick={() => {
              setSearchQuery("");
              setStartDate("");
              setEndDate("");
              setDateFilter(DEFAULT_DATE_FILTER);
            }}
            className="h-11 px-4 text-rose-500 font-bold rounded-xl hover:bg-rose-50 transition-all text-xs flex items-center gap-2 whitespace-nowrap"
          >
            Clear Filters
          </button>
        )}
      </div>

      <DateFilterBar value={dateFilter} onChange={setDateFilter} />

      {/* Booking Cards */}
      <div className="grid grid-cols-1 gap-4">
        {(listLoading || listSavedAt) && listSavedAt && (
          <CacheAge savedAt={listSavedAt} refreshing={listLoading} />
        )}
        {listFailed && !listSavedAt ? (
          <LoadFailed what="bookings" onRetry={fetchBookings} />
        ) : listLoading && !listSavedAt ? (
          <ListLoading what="bookings" onRetry={fetchBookings} />
        ) : bookings.length === 0 ? (
          <div className="bg-[var(--bg-surface)] p-12 text-center text-[var(--text-muted)] rounded-2xl border border-[var(--border-soft)]">
            No bookings found.
          </div>
        ) : (
          bookings
            .slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage)
            .map((booking) => (
              <div
                key={booking.booking_id}
                onClick={() => {
                  setSelectedBooking(booking);
                  setIsViewingDetails(true);
                }}
                className="bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] hover:border-brand-primary/20 hover:shadow-md transition-all group cursor-pointer"
              >
                <div className="flex flex-col xl:flex-row gap-6 justify-between items-start xl:items-center">
                  <div className="flex-1 flex items-start gap-4 min-w-0">
                    <div className="p-3 bg-[var(--bg-app)] rounded-2xl text-[var(--text-muted)] group-hover:bg-brand-primary/10 group-hover:text-brand-primary transition-colors shrink-0">
                      <Calendar className="w-6 h-6" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span
                          className={cn(
                            "px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider shadow-sm border",
                            booking.status === "reserved" ||
                              booking.status === "accepted"
                              ? "bg-violet-50 text-violet-700 border-violet-100"
                              : booking.status === "confirmed"
                                ? "bg-blue-50 text-blue-700 border-blue-100"
                                : booking.status === "picked_up"
                                  ? "bg-amber-50 text-amber-700 border-amber-100"
                                  : booking.status === "returned"
                                    ? "bg-emerald-50 text-emerald-700 border-emerald-100"
                                    : booking.status === "returned_incomplete"
                                      ? "bg-rose-50 text-rose-700 border-rose-200"
                                      : booking.status === "cancelled"
                                        ? "bg-rose-50 text-rose-700 border-rose-100"
                                        : "bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-soft)]",
                          )}
                        >
                          {STATUS_LABELS[booking.status] || booking.status}
                        </span>
                        {booking.source === "store" && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border bg-sky-50 text-sky-700 border-sky-100">
                            Store
                          </span>
                        )}
                        {booking.days_late > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border bg-rose-50 text-rose-700 border-rose-200">
                            {booking.days_late} day
                            {booking.days_late === 1 ? "" : "s"} late
                          </span>
                        )}
                        {booking.flow?.deposit_overdue && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border bg-rose-50 text-rose-700 border-rose-200">
                            Deposit overdue
                          </span>
                        )}
                        {/* Out with the client and only part came back. */}
                        {booking.status === "picked_up" &&
                          booking.handover?.back > 0 &&
                          booking.handover?.not_returned > 0 && (
                            <span
                              className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border bg-rose-50 text-rose-700 border-rose-200"
                              title={`${booking.handover.back} of ${booking.handover.out} back`}
                            >
                              {booking.handover.not_returned} not back
                            </span>
                          )}
                      </div>
                      <h3
                        className="text-lg font-bold text-[var(--text-main)] truncate"
                        title={
                          booking.booking_title ||
                          (booking.contact_name
                            ? `${booking.contact_name} Event`
                            : booking.client_name || "Generic Event")
                        }
                      >
                        {booking.booking_title ||
                          (booking.contact_name
                            ? `${booking.contact_name} Event`
                            : booking.client_name || "Generic Event")}
                      </h3>
                      {booking.note_for_org && (
                        <p
                          className="mt-1.5 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2 py-1 max-w-xl"
                          title={booking.note_for_org}
                        >
                          <MessageSquare className="w-3.5 h-3.5 shrink-0 mt-px" />
                          <span className="line-clamp-1">
                            <strong>Guest note:</strong> {booking.note_for_org}
                          </span>
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-2">
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] font-medium">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            {isValidDate(booking.pickup_date)
                              ? new Date(
                                  booking.pickup_date,
                                ).toLocaleDateString()
                              : "TBD"}{" "}
                            -{" "}
                            {isValidDate(booking.return_date)
                              ? new Date(
                                  booking.return_date,
                                ).toLocaleDateString()
                              : "TBD"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] font-medium">
                          <Package className="w-3.5 h-3.5 shrink-0" />
                          <span>{booking.items?.length || 0} items</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-6 xl:border-l border-[var(--border-subtle)] xl:pl-6 shrink-0 w-full xl:w-auto overflow-x-auto custom-scrollbar pb-2 xl:pb-0">
                    <div className="text-right">
                      <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        Total
                      </p>
                      <p className="text-lg font-black text-[var(--text-main)] whitespace-nowrap">
                        <RevenueDisplay
                          amount={`${currencySymbol}${formatCurrency(
                            booking.total_amount,
                          )}`}
                        />
                      </p>
                    </div>
                    <div className="text-right border-l border-[var(--border-subtle)] pl-6">
                      <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        Paid
                      </p>
                      <div className="flex items-center justify-end gap-2">
                        <p className="text-lg font-black text-[var(--text-main)] whitespace-nowrap">
                          <RevenueDisplay
                            amount={`${currencySymbol}${formatCurrency(
                              booking.amount_paid,
                            )}`}
                          />
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 pt-3">
                      <span
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider shadow-sm border",
                          booking.payment_status === "paid"
                            ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                            : booking.payment_status === "partial"
                              ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                              : "bg-rose-500/10 text-rose-500 border-rose-500/20",
                        )}
                      >
                        {booking.payment_status === "partial"
                          ? "partially paid"
                          : booking.payment_status || "unpaid"}
                      </span>
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-2 shrink-0 xl:border-l border-[var(--border-subtle)] xl:pl-6 flex-wrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => {
                        setSelectedBooking(booking);
                        setIsViewingDetails(true);
                      }}
                      className="px-5 py-2.5 bg-[var(--bg-app)] text-[var(--text-main)] font-bold rounded-xl hover:bg-[var(--border-soft)] transition-colors text-sm"
                    >
                      Details
                    </button>
                    {booking.has_invoice ? (
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          setIsLoading(true);
                          try {
                            const res = await InvoiceService.getAll({
                              booking: booking.booking_id,
                            });
                            const inv = res.data.results?.[0] || res.data[0];
                            if (inv)
                              navigate(`/invoices/${inv.invoice_id}/edit`);
                          } finally {
                            setIsLoading(false);
                          }
                        }}
                        className="px-5 py-2.5 bg-blue-500/10 text-blue-600 border border-blue-500/20 font-bold rounded-xl hover:bg-blue-500/20 transition-colors text-sm flex items-center gap-2"
                      >
                        <FileText className="w-4 h-4" />
                        Invoice
                      </button>
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(
                            `/invoices/new?booking_id=${booking.booking_id}`,
                          );
                        }}
                        className="px-5 py-2.5 bg-amber-500/10 text-amber-600 border border-amber-500/20 font-bold rounded-xl hover:bg-amber-500/20 transition-colors text-sm flex items-center gap-2"
                      >
                        <FileText className="w-4 h-4" />
                        Generate
                      </button>
                    )}
                    <ActionMenu
                      label="Booking actions"
                      className="p-2.5 bg-[var(--bg-app)] rounded-xl"
                      items={[
                        {
                          label: "Manage booking",
                          icon: Settings2,
                          onClick: () => openManageBooking(booking),
                        },
                        {
                          label: "Delete",
                          icon: Trash2,
                          danger: true,
                          onClick: () => handleDelete(booking.booking_id),
                        },
                      ]}
                    />
                  </div>
                </div>

                {(booking.invoices_summary?.length > 0 ||
                  booking.receipts_summary?.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2 mt-4 pt-4 border-t border-[var(--border-subtle)]">
                    <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mr-2 shrink-0">
                      Documents:
                    </span>
                    {booking.invoices_summary &&
                      booking.invoices_summary.map((inv: any) => (
                        <button
                          key={inv.invoice_id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDownloadDocument(
                              "invoice",
                              inv.invoice_id,
                              `invoice_${inv.invoice_number}`,
                            );
                          }}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-500/5 hover:bg-blue-500/10 text-blue-600 rounded-lg text-xs font-bold border border-blue-500/10 transition-all"
                          title={`View Invoice ${inv.invoice_number}`}
                        >
                          <FileText className="w-3.5 h-3.5 shrink-0" />
                          {inv.invoice_number}
                        </button>
                      ))}
                    {booking.receipts_summary &&
                      booking.receipts_summary.map((r: any) => (
                        <button
                          key={r.receipt_id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDownloadDocument(
                              "receipt",
                              r.receipt_id,
                              `receipt_${r.receipt_number}`,
                            );
                          }}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/5 hover:bg-emerald-500/10 text-emerald-600 rounded-lg text-xs font-bold border border-emerald-500/10 transition-all"
                          title={`View Receipt ${r.receipt_number}`}
                        >
                          <Receipt className="w-3.5 h-3.5 shrink-0" />
                          {r.receipt_number}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            ))
        )}
      </div>

      {/* Pagination */}
      {bookings.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-4 border-t border-[var(--border-soft)] pt-4">
          <div className="flex flex-wrap items-center gap-4">
            <p className="text-sm text-[var(--text-muted)]">
              Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
              {Math.min(currentPage * itemsPerPage, bookings.length)} of{" "}
              {bookings.length}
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
                  Math.min(Math.ceil(bookings.length / itemsPerPage), p + 1),
                )
              }
              className="p-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-lg text-[var(--text-main)] hover:bg-[var(--bg-app)] disabled:opacity-50"
              disabled={
                currentPage === Math.ceil(bookings.length / itemsPerPage)
              }
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Add Booking Modal */}
      {isAddingBooking && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--bg-surface)] rounded-[2rem] w-full max-w-7xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200 border border-[var(--border-soft)]">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-8 py-6 border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/50 shrink-0">
              <div>
                <h2 className="text-xl font-bold text-[var(--text-main)]">
                  New Booking
                </h2>
                <p className="text-xs text-[var(--text-muted)] font-medium mt-0.5">
                  Fill in the details to create a new rental reservation.
                </p>
              </div>
              <button
                onClick={() => setIsAddingBooking(false)}
                className="p-2.5 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface)] rounded-xl transition-all border border-transparent hover:border-[var(--border-soft)] shadow-sm hover:shadow-md"
              >
                <Plus className="w-5 h-5 rotate-45" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-8">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
                {/* Left Column: Form Sections */}
                <div className="lg:col-span-8 space-y-10">
                  {/* Section 1: Client & Schedule */}
                  <section className="space-y-6">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-brand-primary/10 flex items-center justify-center text-[var(--text-link)]">
                        <User className="w-4 h-4" />
                      </div>
                      <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                        Customer & Schedule
                      </h3>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:pl-11">
                      <div className="col-span-full">
                        <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-2 ml-1">
                          Booking Title
                        </label>
                        <input
                          required
                          type="text"
                          placeholder="e.g. Wedding Reception"
                          value={formData.booking_title}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              booking_title: e.target.value,
                            })
                          }
                          className="w-full h-12 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:ring-4 focus:ring-brand-primary/5 focus:border-brand-primary text-sm font-medium text-[var(--text-main)] transition-all"
                        />
                      </div>

                      {/* Same list as the store form, so Analytics can sort
                          bookings you enter yourself (issue 28). */}
                      <div className="col-span-full">
                        <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-2 ml-1">
                          What is it for? (optional)
                        </label>
                        <select
                          value={formData.event_type}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              event_type: e.target.value,
                            })
                          }
                          className="w-full h-12 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:border-brand-primary text-sm font-medium text-[var(--text-main)]"
                        >
                          {EVENT_TYPE_OPTIONS.map(([v, label]) => (
                            <option key={v} value={v}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="col-span-full">
                        <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-2 ml-1">
                          Client Selection
                        </label>
                        <ClientPicker
                          clients={clients}
                          value={formData.client_id}
                          onChange={(clientId) =>
                            setFormData({
                              ...formData,
                              client_id: clientId ? String(clientId) : "",
                            })
                          }
                          onClientCreated={(client) =>
                            setClients((prev) => [...prev, client])
                          }
                        />
                      </div>

                      <div className="space-y-2">
                        <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-1 ml-1">
                          Pickup Date & Time
                        </label>
                        <div className="relative">
                          <Clock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)] pointer-events-none" />
                          <input
                            type="datetime-local"
                            value={formData.pickup_date}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                pickup_date: e.target.value,
                              })
                            }
                            className="w-full h-12 pl-11 pr-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:border-brand-primary text-sm font-medium text-[var(--text-main)] transition-all"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-1 ml-1">
                          Return Date & Time
                        </label>
                        <div className="relative">
                          <Clock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)] pointer-events-none" />
                          <input
                            type="datetime-local"
                            value={formData.return_date}
                            min={formData.pickup_date || undefined}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                return_date: e.target.value,
                              })
                            }
                            className={cn(
                              "w-full h-12 pl-11 pr-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:border-brand-primary text-sm font-medium text-[var(--text-main)] transition-all",
                              returnBeforePickup && "border-rose-500",
                            )}
                          />
                        </div>
                        {returnBeforePickup && (
                          <p className="text-xs font-bold text-rose-600 ml-1">
                            The return date must be after the pickup date.
                          </p>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* Section 2: Items Selection */}
                  <section className="space-y-6">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-600">
                          <Package className="w-4 h-4" />
                        </div>
                        <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                          Inventory Items
                        </h3>
                      </div>
                      <button
                        onClick={() =>
                          setBookingItems([
                            ...bookingItems,
                            {
                              product_id: "",
                              quantity_booked: 1,
                              unit_price: 0,
                              available_qty: 0,
                              available_units: [],
                              selected_unit_ids: [],
                            },
                          ])
                        }
                        className="flex items-center gap-2 px-3 py-1.5 text-xs font-black bg-brand-primary text-brand-accent rounded-xl hover:bg-brand-primary/90 transition-colors shadow-sm"
                      >
                        <Plus className="w-3 h-3" /> ADD ITEM
                      </button>
                    </div>

                    <div className="space-y-4 sm:pl-11">
                      {bookingItems.length === 0 && (
                        <div className="text-center py-10 bg-[var(--bg-app)] rounded-2xl border-2 border-dashed border-[var(--border-soft)]">
                          <p className="text-sm text-[var(--text-muted)] font-medium italic">
                            No items added yet. Click "Add Item" to start.
                          </p>
                        </div>
                      )}

                      {bookingItems.map((item, i) => (
                        <div
                          key={i}
                          className="group relative min-w-0 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-[1.25rem] p-4 sm:p-5 hover:border-brand-primary transition-all hover:shadow-xl hover:shadow-brand-primary/5"
                        >
                          <div className="grid grid-cols-12 gap-5 items-start">
                            <div className="col-span-12 md:col-span-5 space-y-2">
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest pl-1">
                                Product
                              </label>
                              <div
                                className="relative"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="text"
                                  value={
                                    searchQueries[i] !== undefined
                                      ? searchQueries[i]
                                      : products.find(
                                          (p) =>
                                            p.product_id.toString() ===
                                            item.product_id,
                                        )?.name || ""
                                  }
                                  placeholder="Search Products..."
                                  onChange={(e) => {
                                    setSearchQueries((prev) => ({
                                      ...prev,
                                      [i]: e.target.value,
                                    }));
                                    setActiveDropdown(i);
                                  }}
                                  onFocus={() => setActiveDropdown(i)}
                                  className="w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl outline-none focus:border-brand-primary text-sm font-bold text-[var(--text-main)] transition-all"
                                />
                                {activeDropdown === i && (
                                  <div className="absolute z-50 left-0 right-0 md:right-auto top-full mt-1 w-auto md:min-w-[32rem] max-w-[calc(100vw-3rem)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl shadow-xl max-h-64 overflow-y-auto">
                                    {products
                                      .flatMap((p) =>
                                        (p.units || []).map((u: any) => ({
                                          ...u,
                                          product: p,
                                        })),
                                      )
                                      .filter((u) => {
                                        const query = (
                                          searchQueries[i] || ""
                                        ).toLowerCase();
                                        return (
                                          (u.name || "")
                                            .toLowerCase()
                                            .includes(query) ||
                                          (u.product.name || "")
                                            .toLowerCase()
                                            .includes(query) ||
                                          (u.product.category_name || "")
                                            .toLowerCase()
                                            .includes(query) ||
                                          (u.serial_number || "")
                                            .toLowerCase()
                                            .includes(query)
                                        );
                                      })
                                      .map((u) => {
                                        const unitPrice =
                                          u.rental_price ||
                                          u.product?.rental_price ||
                                          0;
                                        return (
                                          <div
                                            key={u.product_unit_id}
                                            className="px-4 py-3 hover:bg-[var(--bg-surface)] cursor-pointer flex justify-between items-center border-b border-[var(--border-subtle)] last:border-0"
                                            onClick={() => {
                                              const prodId = String(
                                                u.product.product_id,
                                              );
                                              setSearchQueries((prev) => ({
                                                ...prev,
                                                [i]: u.name || u.product.name,
                                              }));
                                              setBookingItems((prev) => {
                                                const newItems = [...prev];
                                                newItems[i] = {
                                                  ...newItems[i],
                                                  product_id: prodId,
                                                  unit_price: parseFloat(
                                                    unitPrice as string,
                                                  ),
                                                  selected_unit_ids: [
                                                    u.product_unit_id,
                                                  ],
                                                };
                                                return newItems;
                                              });
                                              fetchAvailability(i, prodId);
                                              setActiveDropdown(null);
                                            }}
                                          >
                                            <div>
                                              <div className="font-bold text-sm text-[var(--text-main)]">
                                                {u.name || u.product.name}
                                                {u.serial_number
                                                  ? ` (${u.serial_number})`
                                                  : ""}
                                              </div>
                                              <div className="mt-1 inline-block px-2 py-0.5 border border-[var(--border-soft)] rounded text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-wider">
                                                {u.product.name}
                                              </div>
                                            </div>
                                            <div className="font-black text-sm text-[var(--text-main)]">
                                              {currencySymbol}{" "}
                                              {parseFloat(
                                                unitPrice as string,
                                              ).toLocaleString()}
                                            </div>
                                          </div>
                                        );
                                      })}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="col-span-6 md:col-span-2 space-y-2">
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest text-center">
                                Qty
                              </label>
                              <input
                                type="number"
                                value={item.quantity_booked}
                                min="1"
                                onChange={(e) => {
                                  const q =
                                    e.target.value === ""
                                      ? ("" as any)
                                      : parseInt(e.target.value) || 1;
                                  setBookingItems((prev) => {
                                    const next = [...prev];
                                    next[i].quantity_booked = q;
                                    return next;
                                  });
                                }}
                                className="w-full h-11 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl outline-none focus:border-brand-primary text-sm font-black text-[var(--text-main)] text-center"
                              />
                            </div>

                            <div className="col-span-6 md:col-span-3 space-y-2 text-right">
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest pr-1">
                                Unit Price
                              </label>
                              <div className="relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] font-bold text-sm">
                                  {currencySymbol}
                                </span>
                                <input
                                  type="number"
                                  value={item.unit_price}
                                  onChange={(e) => {
                                    const p =
                                      e.target.value === ""
                                        ? ("" as any)
                                        : parseFloat(e.target.value) || 0;
                                    setBookingItems((prev) => {
                                      const next = [...prev];
                                      next[i].unit_price = p;
                                      return next;
                                    });
                                  }}
                                  className="w-full h-11 pl-8 pr-3 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-xl outline-none focus:border-brand-primary text-sm font-bold text-[var(--text-main)] text-right"
                                />
                              </div>
                            </div>

                            <div className="col-span-12 md:col-span-2 pt-6 flex justify-end">
                              <button
                                onClick={() =>
                                  setBookingItems(
                                    bookingItems.filter((_, idx) => idx !== i),
                                  )
                                }
                                className="p-2.5 text-slate-300 hover:text-rose-500 hover:bg-rose-50 rounded-xl transition-all"
                              >
                                <Plus className="w-5 h-5 rotate-45" />
                              </button>
                            </div>
                          </div>

                          {item.product_id && (
                            <div className="mt-4 pt-4 border-t border-[var(--border-soft)] flex flex-col md:flex-row md:items-center justify-between gap-3">
                              {unitProblem(item) ? (
                                <div className="flex items-start gap-2">
                                  <div className="w-2 h-2 mt-1 rounded-full bg-rose-500 shrink-0" />
                                  <span className="text-[11px] font-black text-rose-600">
                                    {unitProblem(item)}
                                  </span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <div
                                    className={cn(
                                      "w-2 h-2 rounded-full",
                                      item.selected_unit_ids?.length > 0 &&
                                        !(
                                          item.available_qty <
                                          item.quantity_booked
                                        )
                                        ? "bg-emerald-500"
                                        : item.available_qty <
                                            item.quantity_booked
                                          ? "bg-rose-500 animate-pulse"
                                          : "bg-emerald-500",
                                    )}
                                  />
                                  <span
                                    className={cn(
                                      "text-[11px] font-black uppercase tracking-tight",
                                      item.selected_unit_ids?.length > 0 &&
                                        !(
                                          item.available_qty <
                                          item.quantity_booked
                                        )
                                        ? "text-emerald-600"
                                        : item.available_qty <
                                            item.quantity_booked
                                          ? "text-rose-600"
                                          : "text-emerald-600",
                                    )}
                                  >
                                    {formData.pickup_date &&
                                    formData.return_date
                                      ? item.selected_unit_ids?.length > 0 &&
                                        !(
                                          item.available_qty <
                                          item.quantity_booked
                                        )
                                        ? "UNIT ASSIGNED"
                                        : item.available_qty <
                                            item.quantity_booked
                                          ? `OVERBOOKED: Only ${item.available_qty} left`
                                          : `${item.available_qty} Units Available`
                                      : "Set dates to check stock"}
                                  </span>
                                </div>
                              )}
                              <div className="text-xs font-bold text-[var(--text-muted)] flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                                <span className="uppercase tracking-widest text-[9px]">
                                  Subtotal
                                </span>
                                {linePricing(item).length && (
                                  <span className="text-[11px] font-medium">
                                    {currencySymbol}
                                    {formatCurrency(linePricing(item).rate)}/
                                    {linePricing(item).priceUnit.replace(
                                      "per_",
                                      "",
                                    )}{" "}
                                    × {linePricing(item).length}
                                  </span>
                                )}
                                <span className="text-[var(--text-main)] text-sm font-black">
                                  <RevenueDisplay
                                    amount={`${currencySymbol}${formatCurrency(
                                      linePricing(item).total,
                                    )}`}
                                  />
                                </span>
                              </div>
                            </div>
                          )}

                          {item.product_id &&
                            accessoryLines(item).length > 0 && (
                              <div className="mt-3 space-y-1.5">
                                {accessoryLines(item).map((a: any) => (
                                  <div
                                    key={a.name}
                                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-brand-primary/5 border border-brand-primary/15 text-sm"
                                  >
                                    <span className="flex items-center gap-2 min-w-0">
                                      <Plus className="w-3.5 h-3.5 text-brand-primary shrink-0" />
                                      <span className="font-bold text-[var(--text-main)] truncate">
                                        {a.quantity} × {a.name}
                                      </span>
                                      <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                                        goes with this
                                        {a.is_charged &&
                                          a.length &&
                                          ` · ${a.length}`}
                                      </span>
                                    </span>
                                    <span
                                      className={cn(
                                        "font-black shrink-0",
                                        a.is_charged
                                          ? "text-[var(--text-main)]"
                                          : "text-emerald-600",
                                      )}
                                    >
                                      {a.is_charged ? (
                                        <RevenueDisplay
                                          amount={`+${currencySymbol}${formatCurrency(
                                            a.total,
                                          )}`}
                                        />
                                      ) : (
                                        "Included"
                                      )}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                        </div>
                      ))}
                    </div>
                  </section>

                  {/* Section 3: Logistics */}
                  <section className="space-y-6">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                        <ExternalLink className="w-4 h-4" />
                      </div>
                      <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                        Logistics & Address
                      </h3>
                    </div>

                    <div className="space-y-4 sm:pl-11">
                      <div className="grid grid-cols-2 gap-2 p-1 bg-[var(--bg-app)] rounded-[1.25rem] w-full md:w-64 border border-[var(--border-soft)]">
                        <button
                          onClick={() =>
                            setFormData({
                              ...formData,
                              delivery_mode: "pickup",
                            })
                          }
                          className={cn(
                            "py-2.5 text-[10px] font-black rounded-xl transition-all uppercase tracking-widest",
                            formData.delivery_mode === "pickup"
                              ? "bg-brand-primary text-brand-accent shadow-sm"
                              : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                          )}
                        >
                          Self Pickup
                        </button>
                        <button
                          onClick={() =>
                            setFormData({
                              ...formData,
                              delivery_mode: "delivery",
                            })
                          }
                          className={cn(
                            "py-2.5 text-[10px] font-black rounded-xl transition-all uppercase tracking-widest",
                            formData.delivery_mode === "delivery"
                              ? "bg-brand-primary text-brand-accent shadow-sm"
                              : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                          )}
                        >
                          Delivery
                        </button>
                      </div>

                      <AnimatePresence>
                        {formData.delivery_mode === "delivery" && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            className="overflow-hidden space-y-4"
                          >
                            <div className="relative pt-2">
                              <Search className="absolute left-4 top-6 w-4 h-4 text-[var(--text-muted)]" />
                              <textarea
                                required
                                placeholder="Delivery address (needed for delivery)"
                                value={formData.event_location}
                                onChange={(e) =>
                                  setFormData({
                                    ...formData,
                                    event_location: e.target.value,
                                  })
                                }
                                className="w-full h-24 pl-11 pr-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:border-brand-primary text-sm font-medium resize-none transition-all text-[var(--text-main)]"
                              />
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pb-2">
                              <input
                                type="text"
                                placeholder="Point of Contact Name"
                                value={formData.contact_name}
                                onChange={(e) =>
                                  setFormData({
                                    ...formData,
                                    contact_name: e.target.value,
                                  })
                                }
                                className="w-full h-12 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:border-brand-primary text-sm font-medium text-[var(--text-main)]"
                              />
                              <input
                                type="tel"
                                placeholder="Contact Phone Number"
                                value={formData.contact_phone}
                                onChange={(e) =>
                                  setFormData({
                                    ...formData,
                                    contact_phone: e.target.value,
                                  })
                                }
                                className="w-full h-12 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:border-brand-primary text-sm font-medium text-[var(--text-main)]"
                              />
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </section>
                </div>

                {/* Right Column: Order Summary */}
                <div className="lg:col-span-4">
                  <div className="sticky top-0 space-y-6">
                    <div className="bg-[var(--bg-surface)] rounded-[2.5rem] p-8 text-[var(--text-main)] shadow-2xl border border-[var(--border-soft)] transition-colors">
                      <h3 className="text-lg font-black uppercase tracking-[0.2em] mb-10 text-[var(--text-muted)] opacity-60">
                        Order Summary
                      </h3>

                      <div className="space-y-6">
                        <div className="flex justify-between items-baseline mb-2 gap-2 flex-wrap">
                          <span className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest">
                            Base Amount
                          </span>
                          <span className="text-lg font-black break-all text-right">
                            <RevenueDisplay
                              amount={`${currencySymbol}${formatCurrency(
                                totalBeforeDiscount,
                              )}`}
                            />
                          </span>
                        </div>

                        <div className="space-y-4 pt-6 border-t border-[var(--border-soft)]">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase mb-2">
                                Discount ({currencySymbol})
                              </label>
                              <input
                                type="number"
                                value={formData.discount_amount}
                                onChange={(e) =>
                                  setFormData({
                                    ...formData,
                                    discount_amount:
                                      e.target.value === ""
                                        ? ("" as any)
                                        : parseFloat(e.target.value) || 0,
                                    discount_percentage: 0,
                                  })
                                }
                                className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3 text-sm outline-none focus:ring-2 focus:ring-brand-accent/30 focus:border-brand-accent transition-all font-black text-[var(--text-main)]"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase mb-2">
                                Discount (%)
                              </label>
                              <input
                                type="number"
                                value={formData.discount_percentage}
                                onChange={(e) =>
                                  setFormData({
                                    ...formData,
                                    discount_percentage:
                                      e.target.value === ""
                                        ? ("" as any)
                                        : parseFloat(e.target.value) || 0,
                                    discount_amount: 0,
                                  })
                                }
                                className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3 text-sm outline-none focus:ring-2 focus:ring-brand-accent/30 focus:border-brand-accent transition-all font-black text-[var(--text-main)]"
                              />
                            </div>
                          </div>
                          {discountVal > 0 && (
                            <div className="flex justify-between text-brand-accent font-bold text-xs uppercase tracking-widest px-1 gap-2 flex-wrap">
                              <span>Saved</span>
                              <span className="break-all text-right">
                                -{" "}
                                <RevenueDisplay
                                  amount={`${currencySymbol}${formatCurrency(
                                    discountVal,
                                  )}`}
                                />
                              </span>
                            </div>
                          )}

                          <div className="pt-4 mt-4 border-t border-[var(--border-soft)]">
                            <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase mb-2">
                              Amount Paid Now ({currencySymbol})
                            </label>
                            <input
                              type="number"
                              min="0"
                              value={formData.amount_paid}
                              onChange={(e) =>
                                setFormData({
                                  ...formData,
                                  amount_paid:
                                    e.target.value === ""
                                      ? ("" as any)
                                      : parseFloat(e.target.value) || 0,
                                })
                              }
                              className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3 text-sm outline-none focus:ring-2 focus:ring-brand-accent/30 focus:border-brand-accent transition-all font-black text-[var(--text-main)]"
                            />
                            {Number(formData.amount_paid) > 0 && (
                              <select
                                value={formData.payment_method}
                                onChange={(e) =>
                                  setFormData({
                                    ...formData,
                                    payment_method: e.target.value,
                                  })
                                }
                                aria-label="Payment method"
                                className="mt-2 w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3 text-sm outline-none focus:border-brand-accent text-[var(--text-main)]"
                              >
                                {PAYMENT_METHODS.map((m) => (
                                  <option key={m.value} value={m.value}>
                                    {m.label}
                                  </option>
                                ))}
                              </select>
                            )}
                            {Number(formData.amount_paid) > grandTotal && (
                              <p className="mt-2 text-xs font-bold text-rose-600">
                                That's more than the booking total.
                              </p>
                            )}
                            {Number(formData.amount_paid) > 0 &&
                              Number(formData.amount_paid) <= grandTotal && (
                                <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                                  Saved as a payment, with a receipt.
                                </p>
                              )}
                          </div>
                        </div>

                        <div className="pt-10 space-y-4">
                          <div className="flex justify-between items-baseline gap-2 flex-wrap min-h-[3rem]">
                            <span className="text-sm font-black uppercase tracking-[0.1em] text-[var(--text-muted)]">
                              Total Amount
                            </span>
                            <span className="text-2xl sm:text-3xl lg:text-4xl font-black text-[var(--text-main)] tracking-tighter break-all text-right">
                              <RevenueDisplay
                                amount={`${currencySymbol}${formatCurrency(
                                  grandTotal,
                                )}`}
                              />
                            </span>
                          </div>

                          <div className="flex justify-between items-baseline border-t border-[var(--border-subtle)] pt-4 gap-2 flex-wrap min-h-[2.5rem]">
                            <span className="text-sm font-black uppercase tracking-[0.1em] text-[var(--text-muted)]">
                              Remaining Balance
                            </span>
                            <span className="text-xl sm:text-2xl font-black text-brand-accent tracking-tighter break-all text-right">
                              <RevenueDisplay
                                amount={`${currencySymbol}${formatCurrency(
                                  Math.max(
                                    0,
                                    grandTotal - formData.amount_paid,
                                  ),
                                )}`}
                              />
                            </span>
                          </div>
                        </div>

                        {/* Booking Status Selector */}
                        <div className="pt-6 border-t border-[var(--border-soft)] space-y-2">
                          <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                            Initial Booking Status
                          </label>
                          <select
                            value={formData.status}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                status: e.target.value,
                              })
                            }
                            className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3 text-sm outline-none focus:ring-2 focus:ring-brand-accent/30 focus:border-brand-accent transition-all font-bold text-[var(--text-main)] cursor-pointer"
                          >
                            <option
                              value="request"
                              className="bg-[var(--bg-surface)] text-[var(--text-main)]"
                            >
                              Request
                            </option>
                            <option
                              value="confirmed"
                              className="bg-[var(--bg-surface)] text-[var(--text-main)]"
                            >
                              Booked
                            </option>
                            <option
                              value="cancelled"
                              className="bg-[var(--bg-surface)] text-[var(--text-main)]"
                            >
                              Cancelled
                            </option>
                          </select>
                        </div>

                        <button
                          onClick={handleCreateBooking}
                          disabled={isLoading || !isBookingFormValid}
                          className="hidden lg:flex w-full mt-6 h-16 bg-brand-primary text-brand-accent rounded-2xl font-black text-sm uppercase tracking-[0.3em] hover:opacity-90 active:scale-95 transition-all shadow-xl shadow-brand-primary/20 disabled:opacity-50 disabled:cursor-not-allowed items-center justify-center gap-3"
                        >
                          {isLoading ? (
                            <>
                              {/* In the text colour: the old spinner matched
                                  the button and the button looked blank. */}
                              <div className="w-5 h-5 border-2 border-brand-accent/30 border-t-brand-accent rounded-full animate-spin" />
                              SAVING…
                            </>
                          ) : (
                            <>PROCEED BOOKING</>
                          )}
                        </button>
                        {bookingFormProblem && (
                          <p className="hidden lg:block mt-3 text-xs font-bold text-center text-rose-600">
                            {bookingFormProblem}
                          </p>
                        )}

                        <p className="text-[10px] text-center text-slate-500 font-bold uppercase tracking-widest mt-4">
                          Authorized by{" "}
                          {localStorage.getItem("username") || "Agent"}
                        </p>
                      </div>
                    </div>

                    <div className="p-6 bg-[var(--bg-app)] rounded-3xl border border-[var(--border-soft)] italic">
                      <p className="text-[10px] text-[var(--text-muted)] font-bold leading-relaxed tracking-wider uppercase">
                        By proceeding, you verify all items are in good
                        condition and the rental dates are locked. All
                        availability checks are final for the selected window.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* On small screens the summary column scrolls away, so keep the
                primary action pinned to the bottom of the modal. */}
            {bookingFormProblem && (
              <p className="lg:hidden px-6 pt-3 text-xs font-bold text-center text-rose-600 bg-[var(--bg-surface)] border-t border-[var(--border-subtle)]">
                {bookingFormProblem}
              </p>
            )}
            <div className="lg:hidden flex gap-3 px-6 py-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
              <button
                onClick={() => setIsAddingBooking(false)}
                className="flex-1 py-3 text-[var(--text-muted)] font-bold text-sm rounded-xl border border-[var(--border-soft)] hover:bg-[var(--bg-app)] transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateBooking}
                disabled={isLoading || !isBookingFormValid}
                className="flex-[2] py-3 bg-brand-primary text-brand-accent rounded-xl font-black text-xs uppercase tracking-[0.2em] hover:opacity-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {isLoading ? (
                  <>
                    <div className="w-4 h-4 border-2 border-brand-accent/30 border-t-brand-accent rounded-full animate-spin" />
                    Saving…
                  </>
                ) : (
                  "Proceed Booking"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Booking Manager Modal (View/Manage) */}
      {(isViewingDetails || isManagingBooking) && selectedBooking && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-[4px] z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--bg-surface)] rounded-[2.5rem] w-full max-w-7xl max-h-[95vh] flex flex-col shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-300 border border-[var(--border-soft)]">
            <div className="px-4 sm:px-8 py-6 border-b border-[var(--border-soft)] flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div>
                <h2 className="text-xl font-bold text-[var(--text-main)]">
                  Booking #{selectedBooking.booking_id}
                </h2>
                <p className="text-xs text-[var(--text-muted)] font-medium">
                  {isViewingDetails
                    ? "Viewing details"
                    : "Manage booking status"}
                </p>
              </div>
              <div className="flex items-center gap-4 print:hidden">
                <button
                  onClick={() => window.print()}
                  className="flex items-center gap-2 px-4 py-2 bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-main)] rounded-xl font-bold text-sm hover:border-brand-primary transition-all shadow-sm whitespace-nowrap"
                >
                  <Printer className="w-4 h-4 text-brand-primary" /> Print
                  Waybill
                </button>
                {isManagingBooking && (
                  <button
                    onClick={handleSaveBookingEdits}
                    disabled={isLoading}
                    className="flex items-center gap-2 px-5 py-2 bg-brand-primary text-brand-accent rounded-xl font-black text-sm hover:bg-brand-primary/90 transition-all shadow-sm whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isLoading ? (
                      <div className="w-4 h-4 border-2 border-brand-accent/30 border-t-brand-accent rounded-full animate-spin" />
                    ) : (
                      <>
                        <Save className="w-4 h-4" /> Save Changes
                      </>
                    )}
                  </button>
                )}
                <button
                  onClick={() => {
                    setIsViewingDetails(false);
                    setIsManagingBooking(false);
                    setSelectedBooking(null);
                  }}
                  className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] rounded-xl hover:bg-[var(--bg-app)] transition-all"
                >
                  <Plus className="w-5 h-5 rotate-45" />
                </button>
              </div>
            </div>

            {/* PRINT WAYBILL UI PORTAL */}
            {createPortal(
              <div className="hidden print:block w-full max-w-4xl mx-auto p-12 bg-white text-black min-h-screen">
                <style type="text/css">
                  {`
                    @media print {
                      #root { display: none !important; }
                      body { background: white !important; -webkit-print-color-adjust: exact; }
                    }
                  `}
                </style>
                <div className="flex justify-between items-start border-b-2 border-black pb-8 mb-12">
                  <div>
                    <h1 className="text-4xl font-black uppercase tracking-widest text-black">
                      Booking Waybill
                    </h1>
                    <p className="text-xl font-bold text-gray-500 mt-2">
                      #{selectedBooking.booking_id}
                    </p>
                    {selectedBooking.booking_title && (
                      <p className="text-sm font-bold mt-4 text-gray-800 uppercase tracking-widest">
                        {selectedBooking.booking_title}
                      </p>
                    )}
                  </div>
                  <div className="text-right text-sm space-y-2 pt-2">
                    <p>
                      <span className="font-bold uppercase text-xs text-gray-500 tracking-wider mr-3">
                        Pickup:
                      </span>{" "}
                      <span className="font-medium text-black">
                        {new Date(
                          selectedBooking.pickup_date,
                        ).toLocaleDateString()}
                      </span>
                    </p>
                    <p>
                      <span className="font-bold uppercase text-xs text-gray-500 tracking-wider mr-3">
                        Return:
                      </span>{" "}
                      <span className="font-medium text-black">
                        {new Date(
                          selectedBooking.return_date,
                        ).toLocaleDateString()}
                      </span>
                    </p>
                    <p>
                      <span className="font-bold uppercase text-xs text-gray-500 tracking-wider mr-3">
                        Status:
                      </span>{" "}
                      <span className="font-black text-black uppercase tracking-widest">
                        {STATUS_LABELS[selectedBooking.status] ||
                          selectedBooking.status}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="mb-16 bg-gray-50 p-6 rounded-xl border border-gray-200">
                  <h3 className="font-bold uppercase tracking-widest text-xs text-gray-500 mb-4 border-b border-gray-200 pb-3">
                    Client Details
                  </h3>
                  <div className="space-y-1">
                    {/* client is an id here: the name and contact come
                        with the booking (issue 54). */}
                    <p className="font-black text-lg text-black">
                      {selectedBooking.client_name &&
                      selectedBooking.client_name !== "Unknown Client"
                        ? selectedBooking.client_name
                        : selectedBooking.contact_name || "Walk-in Client"}
                    </p>
                    {(selectedBooking.contact_phone ||
                      selectedBooking.client_phone) && (
                      <p className="text-gray-600 text-sm font-medium">
                        {selectedBooking.contact_phone ||
                          selectedBooking.client_phone}
                      </p>
                    )}
                    {selectedBooking.client_email && (
                      <p className="text-gray-600 text-sm font-medium">
                        {selectedBooking.client_email}
                      </p>
                    )}
                    {selectedBooking.delivery_mode === "delivery" &&
                      selectedBooking.event_location && (
                        <p className="text-gray-600 text-sm font-medium">
                          Deliver to: {selectedBooking.event_location}
                        </p>
                      )}
                  </div>
                </div>

                <div className="mb-20">
                  <h3 className="font-bold uppercase tracking-widest text-xs text-gray-500 mb-6 border-b border-gray-200 pb-3">
                    Items Booked
                  </h3>
                  <div className="overflow-x-auto w-full">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b-2 border-black">
                          <th className="py-3 font-bold uppercase tracking-widest text-xs text-black w-12 text-center">
                            #
                          </th>
                          <th className="py-3 font-bold uppercase tracking-widest text-xs text-black">
                            Product Details
                          </th>
                          <th className="py-3 font-bold uppercase tracking-widest text-xs text-black text-center w-32">
                            Qty
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {selectedBooking.items.map((item: any, idx: number) => (
                          <tr
                            key={item.booking_item_id || idx}
                            className="hover:bg-gray-50 transition-colors"
                          >
                            <td className="py-5 text-center text-gray-400 font-bold text-sm">
                              {idx + 1}
                            </td>
                            <td className="py-5 pr-4">
                              <p className="font-bold text-base text-black">
                                {item.product_name}
                              </p>
                              {item.accessory_for && (
                                <p className="text-xs text-gray-500 font-medium">
                                  Goes with {item.accessory_for}
                                </p>
                              )}
                              {item.units && item.units.length > 0 && (
                                <div className="mt-2.5 flex flex-wrap gap-2">
                                  {item.units.map((u: any) => (
                                    <span
                                      key={u.product_unit_id || u.product_unit}
                                      className="text-[11px] font-bold font-mono tracking-tight bg-gray-100 px-2.5 py-1 rounded-md text-gray-700 border border-gray-200"
                                    >
                                      {u.serial_number ||
                                        u.unit_name ||
                                        "Bulk Unit"}
                                      {u.unit_type === "bulk" &&
                                        u.quantity > 0 &&
                                        ` × ${u.quantity}`}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="py-5 text-center font-black text-lg text-black">
                              {item.quantity_booked ?? item.quantity}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="mt-24 pt-12 border-t-2 border-gray-200 break-inside-avoid">
                  <h3 className="font-black uppercase tracking-widest text-sm mb-6 text-center text-black">
                    Client Confirmation
                  </h3>
                  <p className="text-sm font-medium text-gray-600 mb-16 text-center max-w-2xl mx-auto leading-relaxed">
                    I confirm that I have received the above listed items in
                    good working condition. I agree to the terms of rental and
                    understand my responsibility for any loss or damage during
                    the rental period.
                  </p>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-20 px-8">
                    <div>
                      <div className="border-b-2 border-gray-400 h-10 mb-3"></div>
                      <p className="text-xs font-bold text-gray-500 uppercase tracking-widest text-center">
                        Client Signature
                      </p>
                    </div>
                    <div>
                      <div className="border-b-2 border-gray-400 h-10 mb-3 flex items-end justify-center pb-1 text-sm font-bold text-gray-800">
                        {new Date().toLocaleDateString()}
                      </div>
                      <p className="text-xs font-bold text-gray-500 uppercase tracking-widest text-center">
                        Date
                      </p>
                    </div>
                  </div>
                </div>
              </div>,
              document.body,
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0 overflow-y-auto lg:overflow-hidden">
              {/* Left Column: Details & Logistics (42%) */}
              <div className="lg:col-span-5 p-5 sm:p-8 space-y-8 lg:border-r border-b lg:border-b-0 border-[var(--border-soft)] lg:overflow-y-auto custom-scrollbar lg:max-h-[70vh]">
                {(selectedBooking.note_for_org ||
                  selectedBooking.setup_date ||
                  selectedBooking.set_down_date ||
                  selectedBooking.event_type ||
                  selectedBooking.address) && (
                  <section className="space-y-3 p-5 rounded-2xl border border-amber-500/30 bg-amber-500/5">
                    <div className="flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-amber-600" />
                      <h3 className="text-sm font-black text-[var(--text-main)] uppercase tracking-widest">
                        Guest request
                      </h3>
                    </div>
                    {selectedBooking.note_for_org && (
                      <div>
                        <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                          Note to you
                        </p>
                        <p className="text-sm text-[var(--text-main)] whitespace-pre-wrap break-words">
                          {selectedBooking.note_for_org}
                        </p>
                      </div>
                    )}
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 text-sm">
                      {[
                        ["Setup", selectedBooking.setup_date],
                        ["Set down", selectedBooking.set_down_date],
                      ]
                        .filter(([, v]) => v && isValidDate(v as string))
                        .map(([label, v]) => (
                          <div key={label as string}>
                            <dt className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                              {label}
                            </dt>
                            <dd className="text-[var(--text-main)] font-medium">
                              {new Date(v as string).toLocaleString(undefined, {
                                weekday: "short",
                                day: "numeric",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </dd>
                          </div>
                        ))}
                      {selectedBooking.event_type && (
                        <div>
                          <dt className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                            Event type
                          </dt>
                          <dd className="text-[var(--text-main)] font-medium capitalize">
                            {selectedBooking.event_type}
                          </dd>
                        </div>
                      )}
                      {(selectedBooking.address || selectedBooking.city) && (
                        <div className="sm:col-span-2">
                          <dt className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                            Venue
                          </dt>
                          <dd className="text-[var(--text-main)] font-medium break-words">
                            {[
                              selectedBooking.address,
                              selectedBooking.city,
                              selectedBooking.country,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </section>
                )}
                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-brand-primary/10 flex items-center justify-center text-[var(--text-link)]">
                      <User className="w-4 h-4" />
                    </div>
                    <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                      Client Details
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pl-11">
                    <div className="col-span-full">
                      <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        Booking Title
                      </label>
                      {isManagingBooking ? (
                        <input
                          type="text"
                          value={editFormData?.booking_title || ""}
                          onChange={(e) =>
                            setEditFormData({
                              ...editFormData,
                              booking_title: e.target.value,
                            })
                          }
                          className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl px-4 py-2 text-sm font-bold text-[var(--text-main)] outline-none focus:border-brand-primary"
                          placeholder="e.g. Wedding Reception"
                        />
                      ) : (
                        <p className="text-sm font-bold text-[var(--text-main)]">
                          {selectedBooking.booking_title || "N/A"}
                        </p>
                      )}
                    </div>
                    <div className="col-span-full">
                      <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        What is it for?
                      </label>
                      {isManagingBooking ? (
                        <select
                          value={editFormData?.event_type || ""}
                          onChange={(e) =>
                            setEditFormData({
                              ...editFormData,
                              event_type: e.target.value,
                            })
                          }
                          className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl px-4 py-2 text-sm font-bold text-[var(--text-main)] outline-none focus:border-brand-primary"
                        >
                          {EVENT_TYPE_OPTIONS.map(([v, label]) => (
                            <option key={v} value={v}>
                              {label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p className="text-sm font-bold text-[var(--text-main)]">
                          {eventTypeLabel(selectedBooking.event_type)}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        Company / Name
                      </label>
                      <p className="text-sm font-bold text-[var(--text-main)]">
                        {selectedBooking.client_name}
                      </p>
                      {/* The customer's phone and email (fix list 14). */}
                      {(selectedBooking.client_phone ||
                        selectedBooking.contact_phone) && (
                        <a
                          href={`tel:${
                            selectedBooking.client_phone ||
                            selectedBooking.contact_phone
                          }`}
                          className="block text-xs font-semibold text-brand-primary hover:underline"
                        >
                          {selectedBooking.client_phone ||
                            selectedBooking.contact_phone}
                        </a>
                      )}
                      {selectedBooking.client_email && (
                        <a
                          href={`mailto:${selectedBooking.client_email}`}
                          className="block text-xs font-semibold text-brand-primary hover:underline break-all"
                        >
                          {selectedBooking.client_email}
                        </a>
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap gap-2">
                        <span
                          className={cn(
                            "px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider border",
                            ["accepted", "reserved"].includes(
                              selectedBooking.status,
                            )
                              ? "bg-violet-500/10 text-violet-500 border-violet-500/20"
                              : selectedBooking.status === "confirmed"
                                ? "bg-blue-500/10 text-blue-500 border-blue-500/20"
                                : selectedBooking.status === "picked_up"
                                  ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                                  : selectedBooking.status === "returned"
                                    ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                                    : selectedBooking.status ===
                                        "returned_incomplete"
                                      ? "bg-rose-500/10 text-rose-500 border-rose-500/20"
                                      : selectedBooking.status === "cancelled"
                                        ? "bg-rose-500/10 text-rose-500 border-rose-500/20"
                                        : "bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-soft)]",
                          )}
                        >
                          {STATUS_LABELS[selectedBooking.status] ||
                            selectedBooking.status}
                        </span>
                        {/* Payment Status Badge */}
                        <span
                          className={cn(
                            "px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider border",
                            parseFloat(selectedBooking.amount_paid) >=
                              parseFloat(selectedBooking.total_amount)
                              ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                              : parseFloat(selectedBooking.amount_paid) > 0
                                ? "bg-indigo-500/10 text-indigo-500 border-indigo-500/20"
                                : "bg-rose-500/10 text-rose-500 border-rose-500/20",
                          )}
                        >
                          {parseFloat(selectedBooking.amount_paid) >=
                          parseFloat(selectedBooking.total_amount)
                            ? "Fully Paid"
                            : parseFloat(selectedBooking.amount_paid) > 0
                              ? `Partially Paid (${currencySymbol}${formatCurrency(
                                  selectedBooking.amount_paid,
                                )})`
                              : "Unpaid"}
                        </span>
                      </div>
                    </div>
                  </div>
                </section>

                {selectedBooking.source === "store" && (
                  <StoreRequestPanel
                    booking={selectedBooking}
                    currencySymbol={currencySymbol}
                    onChanged={(b) => {
                      setSelectedBooking(b);
                      fetchBookings();
                      fetchStats();
                    }}
                    notify={showNotification}
                  />
                )}

                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                      <Calendar className="w-4 h-4" />
                    </div>
                    <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                      Rental Window
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 gap-5 pl-11">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                          Pickup Date/Time
                        </label>
                        {isManagingBooking ? (
                          <input
                            type="datetime-local"
                            value={editFormData?.pickup_date || ""}
                            onChange={(e) => {
                              const newDate = e.target.value;
                              setEditFormData({
                                ...editFormData,
                                pickup_date: newDate,
                              });
                              editFormData.items.forEach((item: any) => {
                                fetchAvailableUnitsForManage(
                                  item.product_id || item.product,
                                  selectedBooking.booking_id,
                                  newDate,
                                  editFormData.return_date,
                                );
                              });
                            }}
                            className="w-full text-[13px] font-medium text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg p-2 focus:ring-2 focus:ring-brand-primary/20 outline-none"
                          />
                        ) : (
                          <p className="text-sm font-medium text-[var(--text-main)]">
                            {new Date(
                              selectedBooking.pickup_date,
                            ).toLocaleString()}
                          </p>
                        )}
                      </div>
                      <div>
                        <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                          Return Date/Time
                        </label>
                        {isManagingBooking ? (
                          <input
                            type="datetime-local"
                            value={editFormData?.return_date || ""}
                            onChange={(e) => {
                              const newDate = e.target.value;
                              setEditFormData({
                                ...editFormData,
                                return_date: newDate,
                              });
                              editFormData.items.forEach((item: any) => {
                                fetchAvailableUnitsForManage(
                                  item.product_id || item.product,
                                  selectedBooking.booking_id,
                                  editFormData.pickup_date,
                                  newDate,
                                );
                              });
                            }}
                            className="w-full text-[13px] font-medium text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg p-2 focus:ring-2 focus:ring-brand-primary/20 outline-none"
                          />
                        ) : (
                          <p className="text-sm font-medium text-[var(--text-main)]">
                            {new Date(
                              selectedBooking.return_date,
                            ).toLocaleString()}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="pt-6 border-t border-[var(--border-soft)] space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                      <DollarSign className="w-4 h-4" />
                    </div>
                    <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                      Financial Overview
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pl-11">
                    <div>
                      <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        Amount Paid ({currencySymbol})
                      </label>
                      <div className="flex items-center gap-3 flex-wrap">
                        <p className="text-xl font-black text-emerald-500 tracking-tight">
                          <RevenueDisplay
                            amount={`${currencySymbol}${formatCurrency(
                              selectedBooking.amount_paid,
                            )}`}
                          />
                        </p>
                        {parseFloat(selectedBooking.total_amount) -
                          parseFloat(selectedBooking.amount_paid) >
                          0 && (
                          <button
                            type="button"
                            onClick={() => setPaymentBooking(selectedBooking)}
                            className="px-3 py-1.5 text-[10px] font-black uppercase rounded-lg bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 hover:bg-emerald-500/20"
                          >
                            Record payment
                          </button>
                        )}
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                        Balance Due
                      </label>
                      <p
                        className={cn(
                          "text-xl font-black tracking-tight",
                          parseFloat(selectedBooking.total_amount) -
                            parseFloat(selectedBooking.amount_paid) <=
                            0
                            ? "text-[var(--text-muted)]"
                            : "text-rose-500",
                        )}
                      >
                        <RevenueDisplay
                          amount={`${currencySymbol}${formatCurrency(
                            Math.max(
                              0,
                              parseFloat(selectedBooking.total_amount) -
                                parseFloat(selectedBooking.amount_paid),
                            ),
                          )}`}
                        />
                      </p>
                    </div>
                  </div>
                </section>

                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-[var(--bg-app)] flex items-center justify-center text-[var(--text-muted)] border border-[var(--border-soft)]">
                      <Truck className="w-4 h-4" />
                    </div>
                    <h3 className="font-bold text-[var(--text-main)] text-sm uppercase tracking-wider">
                      Logistics
                    </h3>
                  </div>

                  <div className="space-y-4 pl-11">
                    {isManagingBooking && (
                      <div className="grid grid-cols-2 gap-2 p-1 bg-[var(--bg-app)] rounded-xl w-full md:w-48 border border-[var(--border-soft)] mb-2">
                        <button
                          onClick={() =>
                            setEditFormData({
                              ...editFormData,
                              delivery_mode: "pickup",
                            })
                          }
                          className={cn(
                            "py-1.5 text-[9px] font-black rounded-lg transition-all uppercase tracking-widest",
                            editFormData.delivery_mode === "pickup"
                              ? "bg-brand-primary text-brand-accent shadow-sm"
                              : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                          )}
                        >
                          Self Pickup
                        </button>
                        <button
                          onClick={() =>
                            setEditFormData({
                              ...editFormData,
                              delivery_mode: "delivery",
                            })
                          }
                          className={cn(
                            "py-1.5 text-[9px] font-black rounded-lg transition-all uppercase tracking-widest",
                            editFormData.delivery_mode === "delivery"
                              ? "bg-brand-primary text-brand-accent shadow-sm"
                              : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                          )}
                        >
                          Delivery
                        </button>
                      </div>
                    )}

                    <AnimatePresence>
                      {(isManagingBooking
                        ? editFormData?.delivery_mode
                        : selectedBooking.delivery_mode) === "delivery" && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          className="overflow-hidden space-y-4"
                        >
                          <div>
                            <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                              Delivery address
                            </label>
                            {isManagingBooking ? (
                              <textarea
                                required
                                placeholder="Where should it be delivered?"
                                value={editFormData?.event_location || ""}
                                onChange={(e) =>
                                  setEditFormData({
                                    ...editFormData,
                                    event_location: e.target.value,
                                  })
                                }
                                className="w-full text-sm font-medium text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3 focus:ring-2 focus:ring-brand-primary/20 outline-none resize-none"
                                rows={2}
                              />
                            ) : (
                              <p className="text-sm font-medium text-[var(--text-main)]">
                                {selectedBooking.event_location ||
                                  "Not specified"}
                              </p>
                            )}
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-1">
                            <div>
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                                Point of Contact
                              </label>
                              {isManagingBooking ? (
                                <input
                                  type="text"
                                  value={editFormData?.contact_name || ""}
                                  onChange={(e) =>
                                    setEditFormData({
                                      ...editFormData,
                                      contact_name: e.target.value,
                                    })
                                  }
                                  className="w-full text-sm font-medium text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg p-1.5 focus:ring-2 focus:ring-brand-primary/20 outline-none"
                                />
                              ) : (
                                <p className="text-sm font-medium text-[var(--text-main)]">
                                  {selectedBooking.contact_name || "N/A"}
                                </p>
                              )}
                            </div>
                            <div>
                              <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                                Phone Number
                              </label>
                              {isManagingBooking ? (
                                <input
                                  type="text"
                                  value={editFormData?.contact_phone || ""}
                                  onChange={(e) =>
                                    setEditFormData({
                                      ...editFormData,
                                      contact_phone: e.target.value,
                                    })
                                  }
                                  className="w-full text-sm font-medium text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg p-1.5 focus:ring-2 focus:ring-brand-primary/20 outline-none"
                                />
                              ) : (
                                <p className="text-sm font-medium text-[var(--text-main)]">
                                  {selectedBooking.contact_phone || "N/A"}
                                </p>
                              )}
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {!isManagingBooking &&
                      selectedBooking.delivery_mode === "pickup" && (
                        <div className="flex items-center gap-2 py-2 px-4 bg-indigo-500/5 rounded-xl border border-indigo-500/10 w-fit">
                          <div className="w-2 h-2 rounded-full bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.5)]" />
                          <span className="text-[10px] font-black text-indigo-600 uppercase tracking-widest">
                            Self Pickup Arranged
                          </span>
                        </div>
                      )}
                  </div>
                </section>
              </div>

              {/* Right Column: Items & Actions (58%) */}
              <div className="lg:col-span-7 bg-[var(--bg-app)]/50 p-5 sm:p-8 flex flex-col lg:h-[70vh]">
                <div className="flex-1 lg:overflow-y-auto custom-scrollbar lg:pr-2 mb-6 space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex bg-[var(--bg-app)] p-1 rounded-xl border border-[var(--border-soft)] w-fit">
                      <button
                        onClick={() => setActiveManagerTab("items")}
                        className={cn(
                          "px-4 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all",
                          activeManagerTab === "items"
                            ? "bg-[var(--bg-surface)] text-brand-primary shadow-sm"
                            : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                        )}
                      >
                        Line Items
                      </button>
                      {(currentUser?.role === "Admin" ||
                        currentUser?.is_superuser) && (
                        <button
                          onClick={() => setActiveManagerTab("billing")}
                          className={cn(
                            "px-4 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all",
                            activeManagerTab === "billing"
                              ? "bg-[var(--bg-surface)] text-brand-primary shadow-sm"
                              : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                          )}
                        >
                          Billing & Documents
                        </button>
                      )}
                    </div>
                    {activeManagerTab === "items" && (
                      <div className="flex items-center gap-3">
                        <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                          {isManagingBooking
                            ? editFormData?.items?.length
                            : selectedBooking.items?.length}{" "}
                          Objects
                        </span>
                        {!selectedBooking.has_invoice && !isManagingBooking && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(
                                `/invoices/new?booking_id=${selectedBooking.booking_id}`,
                              );
                            }}
                            className="flex items-center gap-2 px-3 py-1.5 text-[10px] font-black bg-amber-500 text-white rounded-xl hover:bg-amber-600 transition-colors shadow-sm"
                          >
                            <FileText className="w-3 h-3" /> GENERATE INVOICE
                          </button>
                        )}
                        {isManagingBooking && (
                          <button
                            onClick={handleManageAddItem}
                            className="flex items-center gap-2 px-3 py-1.5 text-[10px] font-black bg-brand-primary text-brand-accent rounded-xl hover:bg-brand-primary/90 transition-colors shadow-sm"
                          >
                            <Plus className="w-3 h-3" /> ADD ITEM
                          </button>
                        )}
                      </div>
                    )}
                    {activeManagerTab === "billing" && (
                      <div className="flex items-center gap-3">
                        {!selectedBooking.has_invoice && !isManagingBooking && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(
                                `/invoices/new?booking_id=${selectedBooking.booking_id}`,
                              );
                            }}
                            className="flex items-center gap-2 px-3 py-1.5 text-[10px] font-black bg-amber-500 text-white rounded-xl hover:bg-amber-600 transition-colors shadow-sm"
                          >
                            <FileText className="w-3 h-3" /> GENERATE INVOICE
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Documents Quick Bar (Always visible in Details mode) */}
                  {!isManagingBooking && (
                    <div className="flex flex-wrap gap-2 pb-4 border-b border-[var(--border-subtle)]">
                      {selectedBooking.invoices_summary?.map((inv: any) => (
                        <div
                          key={inv.invoice_id}
                          className="flex items-center bg-blue-500/5 rounded-xl border border-blue-500/10 shadow-sm overflow-hidden group"
                        >
                          <button
                            onClick={() =>
                              handleDownloadDocument(
                                "invoice",
                                inv.invoice_id,
                                `invoice_${inv.invoice_number}`,
                              )
                            }
                            className="flex items-center gap-1.5 px-3 py-2 hover:bg-blue-500/10 text-blue-600 text-[10px] font-black transition-all"
                          >
                            <FileText className="w-3.5 h-3.5" /> INV:{" "}
                            {inv.invoice_number}
                          </button>
                          <button
                            onClick={() =>
                              navigate(`/invoices/${inv.invoice_id}/edit`)
                            }
                            className="p-2 border-l border-blue-500/10 hover:bg-blue-500/10 text-blue-400 hover:text-blue-600 transition-all opacity-0 group-hover:opacity-100"
                            title="Edit Invoice"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                      {selectedBooking.receipts_summary?.map((r: any) => (
                        <div
                          key={r.receipt_id}
                          className="flex items-center bg-emerald-500/5 rounded-xl border border-emerald-500/10 shadow-sm overflow-hidden group"
                        >
                          <button
                            onClick={() =>
                              handleDownloadDocument(
                                "receipt",
                                r.receipt_id,
                                `receipt_${r.receipt_number}`,
                              )
                            }
                            className="flex items-center gap-1.5 px-3 py-2 hover:bg-emerald-500/10 text-emerald-600 text-[10px] font-black transition-all"
                          >
                            <Receipt className="w-3.5 h-3.5" /> REC:{" "}
                            {r.receipt_number}
                          </button>
                          <button
                            onClick={() => {
                              setEditingReceipt(r);
                              setShowReceiptPreview(true);
                              // Load the full receipt with its payment breakdown.
                              ReceiptService.get(r.receipt_id)
                                .then((res) =>
                                  setEditingReceipt((prev: any) =>
                                    prev && prev.receipt_id === r.receipt_id
                                      ? { ...prev, ...res.data }
                                      : prev,
                                  ),
                                )
                                .catch(() => {});
                            }}
                            className="p-2 border-l border-emerald-500/10 hover:bg-emerald-500/10 text-emerald-400 hover:text-emerald-600 transition-all opacity-0 group-hover:opacity-100"
                            title="Edit Receipt"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeManagerTab === "items" ? (
                    <>
                      {!isManagingBooking && (
                        <BookingAccessoryChecks
                          booking={selectedBooking}
                          onResolved={async () => {
                            const res = await BookingService.get(
                              selectedBooking.booking_id,
                            );
                            setSelectedBooking(res.data);
                            fetchBookings();
                          }}
                        />
                      )}
                      <div className="space-y-4">
                        {(isManagingBooking
                          ? editFormData?.items
                          : selectedBooking.items
                        )?.map((item: any, i: number) => (
                          <div
                            key={i}
                            onClick={() =>
                              !isManagingBooking &&
                              setExpandedItemId(expandedItemId === i ? null : i)
                            }
                            className={cn(
                              "p-5 bg-[var(--bg-surface)] rounded-[1.5rem] border border-[var(--border-soft)] transition-all shadow-sm relative group",
                              !isManagingBooking &&
                                "cursor-pointer hover:border-brand-primary/30 hover:shadow-md",
                            )}
                          >
                            {isManagingBooking && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleManageRemoveItem(i);
                                }}
                                className="absolute -top-2 -right-2 w-8 h-8 bg-[var(--bg-surface)] border border-[var(--border-soft)] text-rose-500 rounded-full flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:bg-rose-500/10"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                            <div className="flex items-center justify-between">
                              <div className="flex-1 flex items-center gap-4">
                                <div className="w-10 h-10 bg-[var(--bg-app)] rounded-xl flex items-center justify-center border border-[var(--border-soft)]">
                                  <Package className="w-5 h-5 text-[var(--text-link)]" />
                                </div>
                                <div className="flex-1">
                                  {item.is_new ? (
                                    <div
                                      className="relative"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="text"
                                        value={
                                          editSearchQueries[i] !== undefined
                                            ? editSearchQueries[i]
                                            : products.find(
                                                (p) =>
                                                  p.product_id.toString() ===
                                                  (
                                                    item.product_id ||
                                                    item.product
                                                  )?.toString(),
                                              )?.name || ""
                                        }
                                        placeholder="Search Products..."
                                        onChange={(e) => {
                                          setEditSearchQueries((prev) => ({
                                            ...prev,
                                            [i]: e.target.value,
                                          }));
                                          setActiveEditDropdown(i);
                                        }}
                                        onFocus={() => setActiveEditDropdown(i)}
                                        className="w-full h-10 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl outline-none focus:border-brand-primary text-sm font-bold transition-all text-[var(--text-main)]"
                                      />
                                      {activeEditDropdown === i && (
                                        <div className="absolute z-50 left-0 right-0 sm:right-auto top-full mt-1 w-auto sm:min-w-[32rem] max-w-[calc(100vw-3rem)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl shadow-xl max-h-64 overflow-y-auto">
                                          {products
                                            .flatMap((p) =>
                                              (p.units || []).map((u: any) => ({
                                                ...u,
                                                product: p,
                                              })),
                                            )
                                            .filter((u) => {
                                              const query = (
                                                editSearchQueries[i] || ""
                                              ).toLowerCase();
                                              return (
                                                (u.name || "")
                                                  .toLowerCase()
                                                  .includes(query) ||
                                                (u.product.name || "")
                                                  .toLowerCase()
                                                  .includes(query) ||
                                                (u.product.category_name || "")
                                                  .toLowerCase()
                                                  .includes(query) ||
                                                (u.serial_number || "")
                                                  .toLowerCase()
                                                  .includes(query)
                                              );
                                            })
                                            .map((u) => {
                                              const unitPrice =
                                                u.rental_price ||
                                                u.product?.rental_price ||
                                                0;
                                              return (
                                                <div
                                                  key={u.product_unit_id}
                                                  className="px-4 py-3 hover:bg-[var(--bg-surface)] cursor-pointer flex justify-between items-center border-b border-[var(--border-subtle)] last:border-0"
                                                  onClick={() => {
                                                    const prodId = String(
                                                      u.product.product_id,
                                                    );
                                                    setEditSearchQueries(
                                                      (prev) => ({
                                                        ...prev,
                                                        [i]:
                                                          u.name ||
                                                          u.product.name,
                                                      }),
                                                    );
                                                    const newItems = [
                                                      ...editFormData.items,
                                                    ];
                                                    newItems[i] = {
                                                      ...item,
                                                      product: parseInt(prodId),
                                                      product_id:
                                                        parseInt(prodId),
                                                      product_name:
                                                        u.product.name,
                                                      unit_price: parseFloat(
                                                        unitPrice as string,
                                                      ),
                                                      selected_unit_ids: [
                                                        u.product_unit_id,
                                                      ],
                                                    };
                                                    setEditFormData({
                                                      ...editFormData,
                                                      items: newItems,
                                                    });
                                                    fetchAvailableUnitsForManage(
                                                      prodId,
                                                      selectedBooking.booking_id,
                                                      editFormData.pickup_date,
                                                      editFormData.return_date,
                                                    );
                                                    setActiveEditDropdown(null);
                                                  }}
                                                >
                                                  <div>
                                                    <div className="font-bold text-sm text-[var(--text-main)]">
                                                      {u.name || u.product.name}
                                                      {u.serial_number
                                                        ? ` (${u.serial_number})`
                                                        : ""}
                                                    </div>
                                                    <div className="mt-1 inline-block px-2 py-0.5 border border-[var(--border-soft)] rounded text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-wider">
                                                      {u.product.name}
                                                    </div>
                                                  </div>
                                                  <div className="font-black text-sm text-[var(--text-main)]">
                                                    {currencySymbol}{" "}
                                                    {parseFloat(
                                                      unitPrice as string,
                                                    ).toLocaleString()}
                                                  </div>
                                                </div>
                                              );
                                            })}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-sm font-bold text-[var(--text-main)] block">
                                      {item.units?.length === 1 &&
                                      item.units[0].unit_name
                                        ? item.units[0].unit_name
                                        : item.product_name}
                                    </span>
                                  )}
                                  <div className="flex gap-3 mt-1">
                                    {isManagingBooking ? (
                                      <div className="flex items-center gap-2">
                                        <span className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                                          Quantity:
                                        </span>
                                        <input
                                          type="number"
                                          min="1"
                                          value={item.quantity_booked}
                                          onChange={(e) => {
                                            const val =
                                              e.target.value === ""
                                                ? ("" as any)
                                                : parseInt(e.target.value) || 1;
                                            const newItems = [
                                              ...editFormData.items,
                                            ];
                                            newItems[i] = {
                                              ...item,
                                              quantity_booked: val,
                                            };
                                            setEditFormData({
                                              ...editFormData,
                                              items: newItems,
                                            });
                                          }}
                                          className="w-16 h-7 px-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg text-xs font-bold outline-none focus:border-brand-primary text-[var(--text-main)]"
                                        />
                                      </div>
                                    ) : (
                                      <span className="text-[10px] text-[var(--text-muted)] font-bold uppercase tracking-widest flex items-center gap-1">
                                        {item.quantity_booked} Units
                                      </span>
                                    )}
                                    {item.accessory_for && (
                                      <span className="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider bg-brand-primary/10 text-brand-primary">
                                        Goes with {item.accessory_for}
                                      </span>
                                    )}
                                    {isManagingBooking &&
                                      item.available_qty !== undefined && (
                                        <div className="flex items-center gap-1.5 ml-1">
                                          <div
                                            className={cn(
                                              "w-1.5 h-1.5 rounded-full",
                                              item.selected_unit_ids?.length >
                                                0 &&
                                                !(
                                                  item.available_qty <
                                                  item.quantity_booked
                                                )
                                                ? "bg-emerald-500"
                                                : item.available_qty <
                                                    item.quantity_booked
                                                  ? "bg-rose-500 animate-pulse"
                                                  : "bg-emerald-500",
                                            )}
                                          />
                                          <span
                                            className={cn(
                                              "text-[9px] font-black uppercase tracking-tight",
                                              item.selected_unit_ids?.length >
                                                0 &&
                                                !(
                                                  item.available_qty <
                                                  item.quantity_booked
                                                )
                                                ? "text-emerald-600"
                                                : item.available_qty <
                                                    item.quantity_booked
                                                  ? "text-rose-600"
                                                  : "text-emerald-600",
                                            )}
                                          >
                                            {item.selected_unit_ids?.length >
                                              0 &&
                                            !(
                                              item.available_qty <
                                              item.quantity_booked
                                            )
                                              ? "UNIT ASSIGNED"
                                              : item.available_qty <
                                                  item.quantity_booked
                                                ? `Overbooked (Max: ${item.available_qty})`
                                                : "In Stock"}
                                          </span>
                                        </div>
                                      )}
                                    {!isManagingBooking && (
                                      <span className="text-[10px] text-[var(--text-link)] font-bold uppercase tracking-widest flex items-center gap-1">
                                        {expandedItemId === i
                                          ? "Hide details"
                                          : "Show units"}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <div className="text-right ml-4">
                                {isManagingBooking ? (
                                  <div className="relative inline-block w-24">
                                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] font-bold text-xs">
                                      {currencySymbol}
                                    </span>
                                    <input
                                      type="number"
                                      value={item.unit_price}
                                      onChange={(e) => {
                                        const p =
                                          e.target.value === ""
                                            ? ("" as any)
                                            : parseFloat(e.target.value) || 0;
                                        const newItems = [
                                          ...editFormData.items,
                                        ];
                                        newItems[i] = {
                                          ...item,
                                          unit_price: p,
                                        };
                                        setEditFormData({
                                          ...editFormData,
                                          items: newItems,
                                        });
                                      }}
                                      className="w-full h-8 pl-5 pr-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-lg text-xs font-black outline-none focus:border-brand-primary text-right text-[var(--text-main)]"
                                    />
                                  </div>
                                ) : (
                                  <span className="text-sm font-black text-[var(--text-main)] block">
                                    {item.accessory_for &&
                                    !parseFloat(item.unit_price) ? (
                                      "Included"
                                    ) : (
                                      <RevenueDisplay
                                        amount={`${currencySymbol}${formatCurrency(
                                          item.unit_price,
                                        )}`}
                                      />
                                    )}
                                  </span>
                                )}
                                {!(
                                  item.accessory_for &&
                                  !parseFloat(item.unit_price)
                                ) && (
                                  <span className="text-[10px] text-[var(--text-muted)] font-bold uppercase tracking-widest block">
                                    Per unit
                                  </span>
                                )}
                              </div>
                            </div>

                            {(isManagingBooking || expandedItemId === i) && (
                              <div className="pt-4 mt-4 border-t border-[var(--border-subtle)] animate-in slide-in-from-top-1 duration-200">
                                {isManagingBooking ? (
                                  <div className="space-y-4">
                                    <div className="flex justify-between items-center">
                                      <div className="flex items-center gap-2">
                                        <Clock className="w-3 h-3 text-[var(--text-link)]" />
                                        <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                                          Assign Identifiers (SN)
                                        </p>
                                      </div>
                                      <span
                                        className={cn(
                                          "text-[10px] font-black px-2 py-0.5 rounded-full transition-all",
                                          item.selected_unit_ids?.length ===
                                            item.quantity_booked
                                            ? "bg-emerald-100 text-emerald-600"
                                            : "bg-brand-primary/10 text-[var(--text-link)]",
                                        )}
                                      >
                                        {item.selected_unit_ids?.length || 0} /{" "}
                                        {item.quantity_booked}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                      {availableUnitsMap[
                                        item.product_id || item.product
                                      ]?.map((unit: any) => (
                                        <button
                                          key={unit.product_unit_id}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const currentIds =
                                              item.selected_unit_ids || [];
                                            const newIds = currentIds.includes(
                                              unit.product_unit_id,
                                            )
                                              ? currentIds.filter(
                                                  (id: number) =>
                                                    id !== unit.product_unit_id,
                                                )
                                              : [
                                                  ...currentIds,
                                                  unit.product_unit_id,
                                                ].slice(
                                                  0,
                                                  Number(item.quantity_booked),
                                                );

                                            const newItems = [
                                              ...editFormData.items,
                                            ];
                                            newItems[i] = {
                                              ...item,
                                              selected_unit_ids: newIds,
                                            };
                                            setEditFormData({
                                              ...editFormData,
                                              items: newItems,
                                            });
                                          }}
                                          className={cn(
                                            "px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all",
                                            (
                                              item.selected_unit_ids || []
                                            ).includes(unit.product_unit_id)
                                              ? "bg-brand-primary text-brand-accent border-brand-primary shadow-sm ring-2 ring-brand-primary/20"
                                              : "bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border-soft)] hover:border-brand-primary/50",
                                          )}
                                        >
                                          <div className="flex flex-col items-center gap-1">
                                            <span>
                                              {unit.name ||
                                                unit.serial_number ||
                                                "Unit"}
                                            </span>
                                            {unit.name &&
                                              unit.serial_number &&
                                              unit.name !==
                                                unit.serial_number && (
                                                <span className="text-[9px] opacity-75 font-mono">
                                                  {unit.serial_number}
                                                </span>
                                              )}
                                            {(unit.quantity_picked_up > 0 ||
                                              unit.quantity_returned_good > 0 ||
                                              unit.quantity_returned_damaged >
                                                0) && (
                                              <div className="flex gap-1.5 text-[8px] opacity-80 font-black tracking-tighter uppercase">
                                                <span className="text-blue-200">
                                                  P:{unit.quantity_picked_up}
                                                </span>
                                                <span className="text-emerald-200">
                                                  G:
                                                  {unit.quantity_returned_good}
                                                </span>
                                                <span className="text-rose-200">
                                                  D:
                                                  {
                                                    unit.quantity_returned_damaged
                                                  }
                                                </span>
                                              </div>
                                            )}
                                          </div>
                                        </button>
                                      ))}
                                      {(!availableUnitsMap[
                                        item.product_id || item.product
                                      ] ||
                                        availableUnitsMap[
                                          item.product_id || item.product
                                        ].length === 0) && (
                                        <div className="w-full p-3 bg-amber-500/10 rounded-xl border border-amber-500/20">
                                          <p className="text-[10px] text-amber-500 font-bold italic">
                                            No physical units available for
                                            these dates.
                                          </p>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {item.units?.map(
                                      (unit: any, ui: number) => (
                                        <div
                                          key={ui}
                                          className="p-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl shadow-sm flex flex-col gap-2"
                                        >
                                          <div className="flex items-center justify-between">
                                            <span className="text-[11px] font-black text-[var(--text-main)] flex items-center gap-2">
                                              <div className="w-1.5 h-1.5 bg-brand-primary rounded-full" />
                                              {unit.unit_name ||
                                                (unit.unit_type === "bulk"
                                                  ? "Bulk Pool"
                                                  : unit.serial_number ||
                                                    "Single Unit")}
                                            </span>
                                            <span className="text-[10px] font-bold text-[var(--text-muted)] uppercase bg-[var(--bg-surface)] px-2 py-0.5 rounded border border-[var(--border-soft)]">
                                              {unit.unit_type}
                                            </span>
                                          </div>
                                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 mt-1">
                                            <div className="text-center p-1.5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg">
                                              <p className="text-[7px] font-black text-[var(--text-muted)] uppercase leading-tight">
                                                Booked
                                              </p>
                                              <p className="text-[11px] font-bold text-[var(--text-main)]">
                                                {unit.quantity}
                                              </p>
                                            </div>

                                            {/* Picked Up Control */}
                                            <div className="text-center p-1.5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg">
                                              <p className="text-[7px] font-black text-[var(--text-muted)] uppercase leading-tight">
                                                Picked
                                              </p>
                                              {isManagingBooking ? (
                                                unit.unit_type === "single" ? (
                                                  <button
                                                    onClick={() =>
                                                      updateUnitTracking(
                                                        i,
                                                        ui,
                                                        "quantity_picked_up",
                                                        unit.quantity_picked_up
                                                          ? 0
                                                          : 1,
                                                      )
                                                    }
                                                    className={cn(
                                                      "mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded uppercase leading-none",
                                                      unit.quantity_picked_up
                                                        ? "bg-emerald-500 text-brand-accent"
                                                        : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                                                    )}
                                                  >
                                                    {unit.quantity_picked_up
                                                      ? "YES"
                                                      : "NO"}
                                                  </button>
                                                ) : (
                                                  <input
                                                    type="number"
                                                    min="0"
                                                    max={unit.quantity}
                                                    value={
                                                      unit.quantity_picked_up ||
                                                      0
                                                    }
                                                    onChange={(e) =>
                                                      updateUnitTracking(
                                                        i,
                                                        ui,
                                                        "quantity_picked_up",
                                                        parseInt(
                                                          e.target.value,
                                                        ) || 0,
                                                      )
                                                    }
                                                    className="w-full mt-1 text-center text-[11px] font-bold text-emerald-500 bg-[var(--bg-app)] rounded outline-none"
                                                  />
                                                )
                                              ) : (
                                                <p className="text-[11px] font-bold text-emerald-500">
                                                  {unit.quantity_picked_up || 0}
                                                </p>
                                              )}
                                            </div>

                                            {/* Returned Good Control */}
                                            <div className="text-center p-1.5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg">
                                              <p className="text-[7px] font-black text-[var(--text-muted)] uppercase leading-tight">
                                                Ret. Good
                                              </p>
                                              {isManagingBooking ? (
                                                unit.unit_type === "single" ? (
                                                  <button
                                                    onClick={() => {
                                                      updateUnitTracking(
                                                        i,
                                                        ui,
                                                        "quantity_returned_good",
                                                        unit.quantity_returned_good
                                                          ? 0
                                                          : 1,
                                                      );
                                                      if (
                                                        !unit.quantity_returned_good
                                                      )
                                                        updateUnitTracking(
                                                          i,
                                                          ui,
                                                          "quantity_returned_damaged",
                                                          0,
                                                        );
                                                    }}
                                                    className={cn(
                                                      "mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded uppercase leading-none",
                                                      unit.quantity_returned_good
                                                        ? "bg-brand-primary text-brand-accent"
                                                        : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                                                    )}
                                                  >
                                                    {unit.quantity_returned_good
                                                      ? "YES"
                                                      : "NO"}
                                                  </button>
                                                ) : (
                                                  <input
                                                    type="number"
                                                    min="0"
                                                    max={
                                                      unit.quantity_picked_up ||
                                                      unit.quantity
                                                    }
                                                    value={
                                                      unit.quantity_returned_good ||
                                                      0
                                                    }
                                                    onChange={(e) =>
                                                      updateUnitTracking(
                                                        i,
                                                        ui,
                                                        "quantity_returned_good",
                                                        parseInt(
                                                          e.target.value,
                                                        ) || 0,
                                                      )
                                                    }
                                                    className="w-full mt-1 text-center text-[11px] font-bold text-[var(--text-main)] bg-[var(--bg-app)] rounded outline-none"
                                                  />
                                                )
                                              ) : (
                                                <p className="text-[11px] font-bold text-[var(--text-main)]">
                                                  {unit.quantity_returned_good ||
                                                    0}
                                                </p>
                                              )}
                                            </div>

                                            {/* Returned Damaged Control */}
                                            <div className="text-center p-1.5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg">
                                              <p className="text-[7px] font-black text-[var(--text-muted)] uppercase leading-tight">
                                                Ret. Dmg
                                              </p>
                                              {isManagingBooking ? (
                                                unit.unit_type === "single" ? (
                                                  <button
                                                    onClick={() => {
                                                      updateUnitTracking(
                                                        i,
                                                        ui,
                                                        "quantity_returned_damaged",
                                                        unit.quantity_returned_damaged
                                                          ? 0
                                                          : 1,
                                                      );
                                                      if (
                                                        !unit.quantity_returned_damaged
                                                      )
                                                        updateUnitTracking(
                                                          i,
                                                          ui,
                                                          "quantity_returned_good",
                                                          0,
                                                        );
                                                    }}
                                                    className={cn(
                                                      "mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded uppercase leading-none",
                                                      unit.quantity_returned_damaged
                                                        ? "bg-rose-500 text-brand-accent"
                                                        : "bg-[var(--bg-app)] text-[var(--text-muted)]",
                                                    )}
                                                  >
                                                    {unit.quantity_returned_damaged
                                                      ? "YES"
                                                      : "NO"}
                                                  </button>
                                                ) : (
                                                  <input
                                                    type="number"
                                                    min="0"
                                                    max={
                                                      (unit.quantity_picked_up ||
                                                        unit.quantity) -
                                                      (unit.quantity_returned_good ||
                                                        0)
                                                    }
                                                    value={
                                                      unit.quantity_returned_damaged ||
                                                      0
                                                    }
                                                    onChange={(e) =>
                                                      updateUnitTracking(
                                                        i,
                                                        ui,
                                                        "quantity_returned_damaged",
                                                        parseInt(
                                                          e.target.value,
                                                        ) || 0,
                                                      )
                                                    }
                                                    className="w-full mt-1 text-center text-[11px] font-bold text-rose-500 bg-[var(--bg-app)] rounded outline-none"
                                                  />
                                                )
                                              ) : (
                                                <p className="text-[11px] font-bold text-rose-500">
                                                  {unit.quantity_returned_damaged ||
                                                    0}
                                                </p>
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                      ),
                                    )}
                                    {(!item.units ||
                                      item.units.length === 0) && (
                                      <span className="text-[10px] text-[var(--text-muted)] italic font-medium">
                                        No units assigned to this booking yet.
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Final Actions & Total */}
                      <div className="pt-6 border-t border-[var(--border-subtle)] p-2 space-y-4">
                        <div className="flex justify-between items-end">
                          <div>
                            <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1">
                              Grand Total
                            </p>
                            <p className="text-xl sm:text-2xl lg:text-3xl font-black text-[var(--text-main)] tracking-tight break-all">
                              <RevenueDisplay
                                amount={`${currencySymbol}${formatCurrency(
                                  isManagingBooking
                                    ? calculateEditTotal()
                                    : selectedBooking.total_amount,
                                )}`}
                              />
                            </p>
                          </div>
                          {/* Payment Status Badge */}
                          <div className="text-right">
                            <span
                              className={cn(
                                "px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider block mb-2",
                                selectedBooking.payment_status === "paid"
                                  ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                                  : selectedBooking.payment_status === "partial"
                                    ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                                    : "bg-rose-500/10 text-rose-500 border-rose-500/20",
                              )}
                            >
                              {selectedBooking.payment_status === "partial"
                                ? "partially paid"
                                : selectedBooking.payment_status || "unpaid"}
                            </span>
                            <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase">
                              Paid:{" "}
                              <RevenueDisplay
                                amount={`${currencySymbol}${formatCurrency(
                                  selectedBooking.amount_paid,
                                )}`}
                              />
                            </p>
                          </div>
                        </div>

                        {(() => {
                          const discPct = parseFloat(
                            selectedBooking.discount_percentage || 0,
                          );
                          const discAmt = parseFloat(
                            selectedBooking.discount_amount || 0,
                          );
                          const itemsTotal = (
                            selectedBooking.items || []
                          ).reduce(
                            (acc: number, item: any) =>
                              acc + parseFloat(item.total_price || 0),
                            0,
                          );
                          const discVal =
                            discPct > 0
                              ? itemsTotal * (discPct / 100)
                              : discAmt;
                          if (discVal <= 0) return null;
                          return (
                            <div className="flex justify-between text-xs font-bold text-[var(--text-muted)] px-1">
                              <span>
                                Subtotal{" "}
                                <RevenueDisplay
                                  amount={`${currencySymbol}${formatCurrency(
                                    itemsTotal,
                                  )}`}
                                />
                              </span>
                              <span className="text-rose-500">
                                Discount{discPct > 0 ? ` (${discPct}%)` : ""} −
                                <RevenueDisplay
                                  amount={`${currencySymbol}${formatCurrency(
                                    discVal,
                                  )}`}
                                />
                              </span>
                            </div>
                          );
                        })()}

                        {/* Discount Update Row (shared with the invoice) */}
                        <div
                          key={`discount-${selectedBooking.booking_id}-${selectedBooking.discount_amount}-${selectedBooking.discount_percentage}`}
                          className="flex flex-wrap items-end gap-2 p-3 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)]"
                        >
                          <div className="flex-1 min-w-[120px] space-y-1">
                            <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                              Discount ({currencySymbol})
                            </label>
                            <input
                              id="discountAmountInput"
                              type="number"
                              step="0.01"
                              min="0"
                              defaultValue={
                                parseFloat(
                                  selectedBooking.discount_amount || 0,
                                ) || ""
                              }
                              onChange={() => {
                                const pct = document.getElementById(
                                  "discountPercentInput",
                                ) as HTMLInputElement;
                                if (pct) pct.value = "";
                              }}
                              placeholder="0"
                              className="w-full text-xs font-bold bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl px-3 py-2 outline-none focus:border-brand-primary transition-all text-[var(--text-main)]"
                            />
                          </div>
                          <div className="flex-1 min-w-[100px] space-y-1">
                            <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                              Or %
                            </label>
                            <input
                              id="discountPercentInput"
                              type="number"
                              step="0.01"
                              min="0"
                              max="100"
                              defaultValue={
                                parseFloat(
                                  selectedBooking.discount_percentage || 0,
                                ) || ""
                              }
                              onChange={() => {
                                const amt = document.getElementById(
                                  "discountAmountInput",
                                ) as HTMLInputElement;
                                if (amt) amt.value = "";
                              }}
                              placeholder="0"
                              className="w-full text-xs font-bold bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl px-3 py-2 outline-none focus:border-brand-primary transition-all text-[var(--text-main)]"
                            />
                          </div>
                          <button
                            onClick={() => {
                              const amt = document.getElementById(
                                "discountAmountInput",
                              ) as HTMLInputElement;
                              const pct = document.getElementById(
                                "discountPercentInput",
                              ) as HTMLInputElement;
                              handleUpdateDiscount(
                                selectedBooking.booking_id,
                                parseFloat(amt?.value) || 0,
                                parseFloat(pct?.value) || 0,
                              );
                            }}
                            disabled={isLoading}
                            className="px-3 py-2 bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 font-black text-[10px] uppercase rounded-xl hover:bg-emerald-500/20 transition-all disabled:opacity-50 whitespace-nowrap"
                          >
                            Save
                          </button>
                        </div>

                        <BookingHandoverPanel
                          booking={selectedBooking}
                          onChanged={(b) => {
                            setSelectedBooking(b);
                            fetchBookings();
                          }}
                        />

                        {/* Amount Paid Update Row */}
                        <div className="flex flex-wrap gap-2 p-3 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)]">
                          <div className="flex-1 min-w-[140px] space-y-1">
                            <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                              Payment
                            </label>
                            <button
                              type="button"
                              onClick={() => setPaymentBooking(selectedBooking)}
                              disabled={
                                parseFloat(selectedBooking.total_amount) -
                                  parseFloat(selectedBooking.amount_paid) <=
                                0
                              }
                              className="w-full px-3 py-2 bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 font-black text-[10px] uppercase rounded-xl hover:bg-emerald-500/20 transition-all disabled:opacity-50 whitespace-nowrap"
                            >
                              Record payment
                            </button>
                          </div>
                          <div className="flex-1 min-w-[140px] space-y-1">
                            <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                              Update Status
                            </label>
                            <div className="flex gap-2">
                              <select
                                id="bookingStatusSelect"
                                defaultValue={selectedBooking.status}
                                className="flex-1 text-xs font-bold bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl px-3 py-2 outline-none focus:border-brand-primary transition-all text-[var(--text-main)] cursor-pointer"
                              >
                                <option
                                  value="request"
                                  className="bg-[var(--bg-surface)]"
                                >
                                  Request
                                </option>
                                <option
                                  value="confirmed"
                                  className="bg-[var(--bg-surface)]"
                                >
                                  Booked
                                </option>
                                {/* Picked up / returned follow the check
                                    out and check in (fix list 1). */}
                                {HANDOVER_LABELS[selectedBooking.status] && (
                                  <option
                                    value={selectedBooking.status}
                                    disabled
                                    className="bg-[var(--bg-surface)]"
                                  >
                                    {HANDOVER_LABELS[selectedBooking.status]}{" "}
                                    (set by check out / check in)
                                  </option>
                                )}
                                {/* Once items have gone out, it ends
                                    with a check in ("Booking cancelled"),
                                    never by cancelling. */}
                                <option
                                  value="cancelled"
                                  className="bg-[var(--bg-surface)]"
                                  disabled={wentOut(selectedBooking)}
                                >
                                  {wentOut(selectedBooking)
                                    ? "Cancelled (items went out: check them in instead)"
                                    : "Cancelled"}
                                </option>
                              </select>
                              <button
                                onClick={() => {
                                  const sel = document.getElementById(
                                    "bookingStatusSelect",
                                  ) as HTMLSelectElement;
                                  handleUpdateStatus(
                                    selectedBooking.booking_id,
                                    sel.value,
                                  );
                                }}
                                disabled={isLoading}
                                className="px-3 py-2 bg-brand-primary text-brand-accent font-black text-[10px] uppercase rounded-xl hover:bg-brand-primary/90 transition-all disabled:opacity-50 whitespace-nowrap"
                              >
                                {isLoading ? (
                                  <div className="w-3 h-3 border-2 border-brand-accent/30 border-t-brand-accent rounded-full animate-spin" />
                                ) : (
                                  "Save"
                                )}
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Danger Zone */}
                        <div className="pt-6 border-t border-rose-100 mt-6">
                          <p className="text-[10px] font-black text-rose-400 uppercase tracking-widest mb-3">
                            Danger Zone
                          </p>
                          <button
                            onClick={() => {
                              setIsViewingDetails(false);
                              setIsManagingBooking(false);
                              handleDelete(selectedBooking.booking_id);
                            }}
                            className="w-full py-3 bg-rose-50 text-rose-600 border border-rose-100 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-rose-600 hover:text-white transition-all flex items-center justify-center gap-2"
                          >
                            <Trash2 className="w-4 h-4" />
                            Delete Entire Booking
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-300">
                      {/* Invoice Section */}
                      <div className="bg-[var(--bg-surface)] p-6 rounded-[2rem] border border-[var(--border-soft)] shadow-sm">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-3">
                            <div className="p-2 bg-blue-500/10 rounded-xl text-blue-500">
                              <FileText className="w-5 h-5" />
                            </div>
                            <div>
                              <h4 className="text-sm font-bold text-[var(--text-main)] uppercase tracking-wide">
                                Sales Invoice
                              </h4>
                              <p className="text-[10px] text-[var(--text-muted)] font-medium">
                                Standard billing document
                              </p>
                            </div>
                          </div>
                          {bookingInvoices.length > 0 && (
                            <span className="px-3 py-1 bg-emerald-500/10 text-emerald-500 text-[10px] font-black rounded-lg uppercase tracking-widest border border-emerald-500/20">
                              DOCUMENT ISSUED
                            </span>
                          )}
                        </div>

                        {bookingInvoices.map((inv: any) => (
                          <div
                            key={inv.invoice_id}
                            className="mt-4 p-4 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)] group relative overflow-hidden"
                          >
                            <div className="flex items-start justify-between relative z-10">
                              <div className="space-y-1">
                                <p className="text-xs font-black text-[var(--text-main)]">
                                  Invoice #{inv.invoice_number}
                                </p>
                                <p className="text-[10px] text-[var(--text-muted)] font-medium">
                                  Issued:{" "}
                                  {new Date(
                                    inv.issue_date,
                                  ).toLocaleDateString()}
                                </p>
                                {inv.due_date && (
                                  <p className="text-[10px] text-rose-500 font-bold">
                                    Due:{" "}
                                    {new Date(
                                      inv.due_date,
                                    ).toLocaleDateString()}
                                  </p>
                                )}
                                {inv.notes && (
                                  <div className="mt-2 text-[11px] text-[var(--text-main)] bg-[var(--bg-surface)] p-2 rounded-lg italic border border-[var(--border-soft)]">
                                    "{inv.notes}"
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() =>
                                    handleDownloadDocument(
                                      "invoice",
                                      inv.invoice_id,
                                      `invoice_${inv.invoice_number}`,
                                    )
                                  }
                                  className="p-2 text-[var(--text-muted)] hover:text-brand-primary hover:bg-[var(--bg-surface)] rounded-lg transition-all"
                                  title="Download PDF"
                                >
                                  <Download className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() =>
                                    setEditingDoc({
                                      type: "invoice",
                                      data: inv,
                                    })
                                  }
                                  className="p-2 text-[var(--text-muted)] hover:text-brand-primary hover:bg-[var(--bg-surface)] rounded-lg transition-all"
                                  title="Edit"
                                >
                                  <Edit2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                            <div className="mt-4 pt-4 border-t border-[var(--border-soft)] flex justify-between items-center relative z-10">
                              <p className="text-[10px] text-[var(--text-muted)] font-black uppercase tracking-widest text-left">
                                Status: {inv.status}
                              </p>
                              <p className="text-lg font-black text-[var(--text-main)]">
                                <RevenueDisplay
                                  amount={`${currencySymbol}${formatCurrency(
                                    inv.total_amount,
                                  )}`}
                                />
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Receipt Section */}
                      <div className="bg-[var(--bg-surface)] p-6 rounded-[2rem] border border-[var(--border-soft)] shadow-sm">
                        <div className="flex items-center justify-between mb-6">
                          <div className="flex items-center gap-3">
                            <div className="p-2 bg-emerald-500/10 rounded-xl text-emerald-500">
                              <Receipt className="w-5 h-5" />
                            </div>
                            <div>
                              <h4 className="text-sm font-bold text-[var(--text-main)] uppercase tracking-wide">
                                Payment Receipts
                              </h4>
                              <p className="text-[10px] text-[var(--text-muted)] font-medium">
                                Funds received confirmation
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {/* Payment link hidden for now */}
                            {/* <button
                              onClick={() => {
                                setIsGeneratingPaymentLink(selectedBooking);
                                setPaymentLinkAmount(
                                  selectedBooking.total_amount -
                                    (selectedBooking.amount_paid || 0),
                                );
                              }}
                              className="px-4 py-2 bg-blue-500 text-white text-[10px] font-black rounded-xl hover:bg-blue-600 transition-all shadow-md active:scale-95 flex items-center gap-2"
                            >
                              <ExternalLink className="w-3 h-3" />
                              PAY LINK
                            </button> */}
                            <button
                              onClick={() => {
                                const amount = prompt("Enter payment amount:");
                                if (amount)
                                  handleCreatePayment(
                                    selectedBooking.booking_id,
                                    parseFloat(amount),
                                  );
                              }}
                              className="px-4 py-2 bg-emerald-500 text-white text-[10px] font-black rounded-xl hover:bg-emerald-600 transition-all shadow-md active:scale-95"
                            >
                              RECORD PAYMENT
                            </button>
                          </div>
                        </div>

                        {/* Active payment link hidden for now */}
                        {/* {paymentLink && (
                          <div className="mb-6 p-4 bg-blue-500/10 border border-blue-500/20 rounded-2xl animate-in slide-in-from-top-2">
                            <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-2">
                              Active Payment Link
                            </p>
                            <div className="flex items-center gap-2">
                              <input
                                readOnly
                                value={paymentLink}
                                className="flex-1 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl px-3 py-2 text-xs font-mono text-[var(--text-main)] outline-none"
                              />
                              <button
                                onClick={() => {
                                  navigator.clipboard.writeText(paymentLink);
                                  showNotification(
                                    "Copied to clipboard!",
                                    "success",
                                  );
                                }}
                                className="p-2 bg-blue-500 text-white rounded-xl hover:bg-blue-600"
                              >
                                <ExternalLink className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => setPaymentLink(null)}
                                className="p-2 text-[var(--text-muted)] hover:text-rose-500"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )} */}

                        <div className="space-y-4">
                          {(selectedBooking.payments || []).map(
                            (payment: any) => {
                              const receipt = bookingReceipts.find(
                                (r) => r.payment === payment.payment_id,
                              );
                              return (
                                <div
                                  key={payment.payment_id}
                                  className="p-4 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)] flex items-center justify-between group"
                                >
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                      <p className="text-xs font-black text-[var(--text-main)]">
                                        <RevenueDisplay
                                          amount={`${currencySymbol}${formatCurrency(
                                            payment.amount,
                                          )}`}
                                        />
                                      </p>
                                      <span
                                        className={cn(
                                          "text-[9px] px-2 py-0.5 rounded-full font-black uppercase tracking-widest",
                                          payment.status === "completed"
                                            ? "bg-emerald-500/10 text-emerald-500"
                                            : "bg-amber-500/10 text-amber-500",
                                        )}
                                      >
                                        {payment.status}
                                      </span>
                                    </div>
                                    <p className="text-[10px] text-[var(--text-muted)] font-medium">
                                      {new Date(
                                        payment.payment_date,
                                      ).toLocaleDateString()}
                                    </p>
                                    {receipt && (
                                      <div className="mt-2 flex items-center gap-2">
                                        <p className="text-[11px] font-bold text-emerald-500 tracking-tight">
                                          Receipt #{receipt.receipt_number}
                                        </p>
                                        {receipt.notes && (
                                          <span className="text-[10px] text-[var(--text-muted)] italic leading-none border-l border-emerald-500/20 pl-2 ml-1">
                                            {receipt.notes}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    {receipt ? (
                                      <div className="flex items-center gap-1">
                                        <button
                                          onClick={() =>
                                            handleDownloadDocument(
                                              "receipt",
                                              receipt.receipt_id,
                                              `receipt_${receipt.receipt_number}`,
                                            )
                                          }
                                          className="p-2 text-[var(--text-muted)] hover:text-brand-primary hover:bg-[var(--bg-surface)] rounded-lg transition-all"
                                          title="Download PDF"
                                        >
                                          <Download className="w-4 h-4" />
                                        </button>
                                        <button
                                          onClick={() =>
                                            setEditingDoc({
                                              type: "receipt",
                                              data: receipt,
                                            })
                                          }
                                          className="p-2 text-[var(--text-muted)] hover:text-brand-primary hover:bg-[var(--bg-surface)] rounded-lg transition-all"
                                          title="Edit"
                                        >
                                          <Edit2 className="w-4 h-4" />
                                        </button>
                                      </div>
                                    ) : (
                                      payment.status === "completed" && (
                                        <button
                                          onClick={() =>
                                            handleGenerateReceipt()
                                          }
                                          disabled={isLoading}
                                          className="px-3 py-1.5 bg-[var(--bg-surface)] border border-emerald-500/30 text-emerald-500 text-[10px] font-black rounded-lg hover:bg-emerald-500/5 transition-all shadow-sm active:scale-95 disabled:opacity-50"
                                        >
                                          GENERATE RECEIPT
                                        </button>
                                      )
                                    )}
                                  </div>
                                </div>
                              );
                            },
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Success Overlay for Booking Creation */}
      {showSuccessOverlay && lastCreatedBooking && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[60] flex items-center justify-center p-4">
          <div className="relative bg-[var(--bg-surface)] rounded-[2.5rem] w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl animate-in fade-in zoom-in-95 duration-300 border border-[var(--border-soft)] p-10 text-center space-y-8">
            <button
              onClick={() => {
                setShowSuccessOverlay(false);
                setLastCreatedBooking(null);
                setIsAddingBooking(false);
                resetForm();
              }}
              className="absolute top-5 right-5 p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="w-24 h-24 bg-emerald-500/10 text-emerald-500 rounded-full flex items-center justify-center mx-auto text-4xl animate-bounce">
              <CheckCircle2 className="w-12 h-12" />
            </div>

            <div className="space-y-2">
              <h2 className="text-2xl font-black text-[var(--text-main)]">
                Booking Created!
              </h2>
              <p className="text-[var(--text-muted)] font-medium">
                The booking has been created successfully.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4">
              {/* Payment Link hidden for now */}
              {/* {paymentLink ? (
                <div className="p-4 bg-[var(--bg-app)] rounded-2xl border border-[var(--border-soft)] animate-in slide-in-from-bottom-2">
                  <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-2 text-left">
                    Payment Link Generated
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      readOnly
                      value={paymentLink}
                      className="flex-1 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl px-3 py-2 text-xs font-mono text-[var(--text-main)] outline-none"
                    />
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(paymentLink);
                        showNotification("Copied to clipboard!", "success");
                      }}
                      className="p-2 bg-brand-primary text-brand-accent rounded-xl hover:bg-brand-primary/90"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => {
                    setIsGeneratingPaymentLink(lastCreatedBooking);
                    setPaymentLinkAmount(
                      lastCreatedBooking.total_amount -
                        (lastCreatedBooking.amount_paid || 0),
                    );
                  }}
                  disabled={isLoading}
                  className="w-full py-4 bg-brand-primary text-brand-accent font-black text-sm uppercase tracking-[0.2em] rounded-2xl hover:shadow-xl hover:shadow-brand-primary/20 transition-all flex items-center justify-center gap-3"
                >
                  {isLoading ? (
                    <div className="w-4 h-4 border-2 border-brand-accent/30 border-t-brand-accent rounded-full animate-spin" />
                  ) : (
                    <ExternalLink className="w-4 h-4" />
                  )}
                  Generate Payment Link
                </button>
              )} */}

              {/* Only a booking still waiting to be confirmed can be. */}
              {["request", "reserved"].includes(lastCreatedBooking.status) && (
                <button
                  onClick={() =>
                    handleUpdateStatus(
                      lastCreatedBooking.booking_id,
                      "confirmed",
                    )
                  }
                  className="w-full py-4 bg-brand-primary text-brand-accent font-black text-sm uppercase tracking-[0.2em] rounded-2xl hover:bg-brand-primary/90 transition-all flex items-center justify-center gap-3"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Confirm Order
                </button>
              )}

              <button
                onClick={() => {
                  setShowSuccessOverlay(false);
                  setLastCreatedBooking(null);
                  setIsAddingBooking(false);
                  resetForm();
                }}
                className="w-full py-4 text-[var(--text-muted)] font-bold text-sm hover:text-[var(--text-main)] transition-all"
              >
                Close & Continue
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Document Editor Modal */}
      {editingDoc && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <div className="bg-[var(--bg-surface)] rounded-[2rem] w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-[var(--border-soft)] animate-in zoom-in-95 duration-200">
            <div className="px-8 py-6 border-b border-[var(--border-soft)] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    "p-2 rounded-xl",
                    editingDoc.type === "invoice"
                      ? "bg-blue-500/10 text-blue-500"
                      : "bg-emerald-500/10 text-emerald-500",
                  )}
                >
                  {editingDoc.type === "invoice" ? (
                    <FileText className="w-5 h-5" />
                  ) : (
                    <Receipt className="w-5 h-5" />
                  )}
                </div>
                <h3 className="font-black text-[var(--text-main)] uppercase tracking-widest">
                  Edit {editingDoc.type}
                </h3>
              </div>
              <button
                onClick={() => setEditingDoc(null)}
                className="p-1.5 text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-8 space-y-6 overflow-y-auto flex-1 min-h-0">
              {editingDoc.type === "invoice" && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1.5 pl-1">
                      Due Date
                    </label>
                    <input
                      type="date"
                      value={
                        editingDoc.data.due_date
                          ? editingDoc.data.due_date.split("T")[0]
                          : ""
                      }
                      onChange={(e) =>
                        setEditingDoc({
                          ...editingDoc,
                          data: {
                            ...editingDoc.data,
                            due_date: e.target.value,
                          },
                        })
                      }
                      className="w-full h-11 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl outline-none focus:border-brand-primary text-sm font-bold text-[var(--text-main)]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1.5 pl-1">
                      Total Amount ({currencySymbol})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={editingDoc.data.total_amount || 0}
                      onChange={(e) =>
                        setEditingDoc({
                          ...editingDoc,
                          data: {
                            ...editingDoc.data,
                            total_amount:
                              e.target.value === ""
                                ? ("" as any)
                                : parseFloat(e.target.value) || 0,
                          },
                        })
                      }
                      className="w-full h-11 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl outline-none focus:border-brand-primary text-sm font-bold text-[var(--text-main)]"
                    />
                  </div>
                </div>
              )}

              {editingDoc.type === "receipt" && (
                <div>
                  <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1.5 pl-1">
                    Amount Paid ({currencySymbol})
                  </label>
                  {/* Fixed by its payment; a wrong payment is deleted and
                      recorded again. */}
                  <p className="h-11 px-4 flex items-center bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm font-bold text-[var(--text-muted)]">
                    {currencySymbol}
                    {formatCurrency(editingDoc.data.amount || 0)}
                  </p>
                </div>
              )}

              <div>
                <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-1.5 pl-1">
                  Notes
                </label>
                <textarea
                  value={editingDoc.data.notes || ""}
                  onChange={(e) =>
                    setEditingDoc({
                      ...editingDoc,
                      data: { ...editingDoc.data, notes: e.target.value },
                    })
                  }
                  className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl p-4 text-sm font-medium text-[var(--text-main)] outline-none focus:border-brand-primary resize-none h-32"
                  placeholder={`Add any specific details for this ${editingDoc.type}...`}
                />
              </div>
            </div>

            <div className="px-8 py-6 border-t border-[var(--border-soft)] shrink-0">
              <button
                onClick={() =>
                  handleUpdateDocument(
                    editingDoc.type,
                    editingDoc.type === "invoice"
                      ? editingDoc.data.invoice_id
                      : editingDoc.data.receipt_id,
                    editingDoc.data,
                  )
                }
                disabled={
                  isLoading ||
                  (editingDoc.type === "invoice"
                    ? editingDoc.data.total_amount === ("" as any) ||
                      !editingDoc.data.due_date
                    : editingDoc.data.amount === ("" as any))
                }
                className="w-full flex items-center justify-center gap-2 py-4 bg-brand-primary text-brand-accent rounded-2xl text-[10px] font-black uppercase tracking-[0.2em] hover:opacity-95 transition-all shadow-xl shadow-brand-primary/20 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? (
                  <div className="w-4 h-4 border-2 border-brand-accent/30 border-t-brand-accent rounded-full animate-spin" />
                ) : (
                  <>
                    <Save className="w-4 h-4" /> SAVE CHANGES
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {showReceiptPreview && editingReceipt && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[70] flex items-center justify-center p-4">
          <div className="bg-[var(--bg-surface)] rounded-[2.5rem] w-full max-w-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300 border border-[var(--border-soft)]">
            <div className="p-8 border-b border-[var(--border-soft)] flex justify-between items-center">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-emerald-500/10 rounded-xl text-emerald-500">
                  <ReceiptText className="w-5 h-5" />
                </div>
                <h3 className="text-xl font-black text-[var(--text-main)] uppercase tracking-widest">
                  Receipt View
                </h3>
              </div>
              <button
                onClick={() => {
                  setShowReceiptPreview(false);
                  setEditingReceipt(null);
                }}
                className="p-2 hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-8 max-h-[60vh] overflow-y-auto space-y-8">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pb-8 border-b border-[var(--border-soft)]">
                <div>
                  <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-2">
                    Received From
                  </p>
                  <p className="text-sm font-bold text-[var(--text-main)]">
                    {selectedBooking.client_name}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-2">
                    Receipt Details
                  </p>
                  <p className="text-sm font-bold text-[var(--text-main)]">
                    No: {editingReceipt.receipt_number}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {new Date(editingReceipt.issue_date).toLocaleDateString()}
                  </p>
                </div>
              </div>

              <div className="bg-emerald-50 rounded-2xl p-6 border border-emerald-100">
                <div className="flex justify-between items-center">
                  <span className="text-xs font-bold text-emerald-700 uppercase tracking-widest">
                    Amount Received
                  </span>
                  <span className="text-2xl font-black text-emerald-800">
                    <RevenueDisplay
                      amount={`${currencySymbol}${formatCurrency(
                        editingReceipt.amount,
                      )}`}
                    />
                  </span>
                </div>
              </div>

              {editingReceipt.breakdown &&
                (() => {
                  const b = editingReceipt.breakdown;
                  const sym = b.currency_symbol || currencySymbol;
                  const fmt = (v: string) => `${sym}${formatCurrency(v)}`;
                  const pct =
                    Number(b.total) > 0
                      ? Math.min(
                          100,
                          (Number(b.paid_to_date) / Number(b.total)) * 100,
                        )
                      : 100;
                  return (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest">
                          Payment breakdown
                        </p>
                        <span
                          className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider ${
                            b.is_full
                              ? "bg-emerald-500/10 text-emerald-600"
                              : "bg-amber-500/10 text-amber-600"
                          }`}
                        >
                          {b.is_full ? "Paid in full" : "Partially paid"}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--bg-app)] border border-[var(--border-soft)] overflow-hidden">
                        <div
                          className="h-full bg-emerald-500"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <dl className="divide-y divide-[var(--border-soft)] rounded-2xl border border-[var(--border-soft)] overflow-hidden text-sm">
                        {[
                          b.invoice_number && ["Invoice", b.invoice_number, ""],
                          ["Invoice total", fmt(b.total), "font-bold"],
                          ["Previously paid", fmt(b.previously_paid), ""],
                          [
                            "This payment",
                            fmt(b.this_payment),
                            "font-bold text-emerald-600",
                          ],
                          [
                            "Total paid to date",
                            fmt(b.paid_to_date),
                            "font-bold",
                          ],
                          [
                            "Balance remaining",
                            fmt(b.balance),
                            b.is_full
                              ? "font-bold"
                              : "font-black text-amber-600",
                          ],
                        ]
                          .filter(Boolean)
                          .map((row: any) => (
                            <div
                              key={row[0]}
                              className="flex items-center justify-between gap-4 px-4 py-2.5 bg-[var(--bg-surface)]"
                            >
                              <dt className="text-[var(--text-muted)]">
                                {row[0]}
                              </dt>
                              <dd
                                className={`tabular-nums text-[var(--text-main)] ${row[2]}`}
                              >
                                {row[1]}
                              </dd>
                            </div>
                          ))}
                      </dl>
                      {b.history?.length > 1 && (
                        <div>
                          <p className="text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-2">
                            Payment history
                          </p>
                          <ul className="space-y-1.5 text-sm">
                            {b.history.map((h: any, i: number) => (
                              <li
                                key={i}
                                className={`flex justify-between gap-4 px-3 py-2 rounded-xl ${
                                  h.is_this
                                    ? "bg-emerald-500/10 font-bold"
                                    : "bg-[var(--bg-app)]"
                                }`}
                              >
                                <span className="text-[var(--text-main)]">
                                  {new Date(h.date).toLocaleDateString()}
                                  {h.is_this && (
                                    <span className="ml-2 text-[10px] uppercase tracking-wider text-emerald-600">
                                      This receipt
                                    </span>
                                  )}
                                </span>
                                <span className="tabular-nums text-[var(--text-main)]">
                                  {fmt(h.amount)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })()}

              <div>
                <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase mb-2">
                  Notes
                </label>
                <textarea
                  value={editingReceipt.notes || ""}
                  onChange={(e) =>
                    setEditingReceipt((prev) => ({
                      ...prev,
                      notes: e.target.value,
                    }))
                  }
                  className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-4 text-sm font-bold outline-none focus:border-brand-primary min-h-[100px]"
                />
              </div>

              <div className="flex items-center gap-4 pt-8">
                <div className="w-12 h-12 rounded-full border-4 border-emerald-100 border-t-emerald-500 animate-pulse flex items-center justify-center">
                  <span className="text-[10px] font-black text-emerald-500">
                    NEO
                  </span>
                </div>
                <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-widest italic">
                  Official Receipt • Branded by Neo Event
                </p>
              </div>
            </div>

            <div className="p-8 bg-[var(--bg-app)] flex gap-4">
              <button
                onClick={() => {
                  setShowReceiptPreview(false);
                  setEditingReceipt(null);
                }}
                className="flex-1 py-4 text-[var(--text-muted)] font-bold text-sm"
              >
                Close
              </button>
              <button
                onClick={handleGenerateReceipt}
                disabled={isLoading}
                className="flex-[2] py-4 bg-emerald-500 text-white font-black text-sm uppercase tracking-[0.2em] rounded-2xl hover:bg-emerald-600 transition-all flex items-center justify-center gap-3 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? (
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    <Save className="w-4 h-4" /> Save Changes
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Payment Link Amount Modal */}
      {isGeneratingPaymentLink && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[80] flex items-center justify-center p-4">
          <div className="bg-[var(--bg-surface)] rounded-[2rem] w-full max-w-sm max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300 border border-[var(--border-soft)]">
            <div className="p-6 border-b border-[var(--border-soft)] flex justify-between items-center bg-[var(--bg-app)] shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-500/10 rounded-xl text-blue-500">
                  <ExternalLink className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-black text-[var(--text-main)] uppercase tracking-widest">
                  Payment Link
                </h3>
              </div>
              <button
                onClick={() => setIsGeneratingPaymentLink(null)}
                className="p-2 hover:bg-[var(--bg-surface)] rounded-full transition-colors text-[var(--text-muted)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-8 space-y-6 overflow-y-auto flex-1 min-h-0">
              <div>
                <label className="block text-[10px] font-black text-[var(--text-muted)] uppercase tracking-widest mb-2">
                  Amount to Charge ({currencySymbol})
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-[var(--text-muted)]">
                    {currencySymbol}
                  </span>
                  <input
                    type="number"
                    value={paymentLinkAmount}
                    onChange={(e) =>
                      setPaymentLinkAmount(parseFloat(e.target.value))
                    }
                    className="w-full bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl py-4 pl-8 pr-4 text-xl font-black text-[var(--text-main)] focus:ring-2 focus:ring-blue-500/20 outline-none transition-all"
                    autoFocus
                  />
                </div>
                <p className="mt-2 text-[10px] text-[var(--text-muted)] font-medium italic">
                  Balance remaining:{" "}
                  <RevenueDisplay
                    amount={`${currencySymbol}${formatCurrency(
                      isGeneratingPaymentLink.total_amount -
                        (isGeneratingPaymentLink.amount_paid || 0),
                    )}`}
                  />
                </p>
              </div>
            </div>

            <div className="flex gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
              <button
                onClick={() => setIsGeneratingPaymentLink(null)}
                className="flex-1 py-3.5 text-[var(--text-muted)] font-bold text-xs uppercase tracking-widest hover:text-[var(--text-main)] transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  handleGeneratePaymentLink(
                    isGeneratingPaymentLink,
                    paymentLinkAmount,
                  );
                  setIsGeneratingPaymentLink(null);
                }}
                disabled={isLoading || !(paymentLinkAmount > 0)}
                className="flex-[2] py-3.5 bg-blue-600 text-white font-black text-[10px] uppercase tracking-widest rounded-xl hover:bg-blue-700 transition-all shadow-lg active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Generate Link
              </button>
            </div>
          </div>
        </div>
      )}

      {pdfViewer && (
        <PdfViewerModal
          title={pdfViewer.title}
          blob={pdfViewer.blob}
          filename={pdfViewer.filename}
          onClose={() => setPdfViewer(null)}
        />
      )}

      <RecordPaymentModal
        open={!!paymentBooking}
        onClose={() => setPaymentBooking(null)}
        title={
          paymentBooking
            ? `Record payment · Booking #${paymentBooking.booking_id}`
            : undefined
        }
        currencySymbol={currencySymbol}
        balance={
          paymentBooking
            ? Math.max(
                0,
                parseFloat(paymentBooking.total_amount) -
                  parseFloat(paymentBooking.amount_paid || 0),
              )
            : 0
        }
        onSubmit={async (data, receipt) => {
          const res = await BookingService.recordPayment(
            paymentBooking.booking_id,
            data,
            receipt,
          );
          if (selectedBooking?.booking_id === paymentBooking.booking_id) {
            setSelectedBooking(res.data);
          }
          showNotification("Payment recorded, with its receipt", "success");
          fetchBookings();
        }}
      />
    </div>
  );
}
