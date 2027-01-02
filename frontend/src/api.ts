import axios from "axios";
import { localToISO } from "./utils";

const API_URL = import.meta.env.VITE_API_URL as string;

// ---- Session tokens ------------------------------------------------------
// "Remember me" keeps tokens in localStorage (survives browser restarts);
// otherwise sessionStorage (ends when the browser closes).
const storeFor = (): Storage =>
  localStorage.getItem("token") ? localStorage : sessionStorage;

export const saveSession = (
  access: string,
  refresh: string | undefined,
  remember: boolean,
) => {
  clearSession();
  const store = remember ? localStorage : sessionStorage;
  store.setItem("token", access);
  if (refresh) store.setItem("refresh_token", refresh);
};

export function clearSession() {
  for (const s of [localStorage, sessionStorage]) {
    s.removeItem("token");
    s.removeItem("refresh_token");
  }
  // Lists saved for "coming back" belong to the person signing out.
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const key = sessionStorage.key(i);
    if (key && (key.startsWith("neoops-page:") || key === "neoops-org")) {
      sessionStorage.removeItem(key);
    }
  }
}

let refreshing: Promise<string | null> | null = null;

/** Swap the refresh token for a new access token (one request at a time). */
const refreshAccessToken = (): Promise<string | null> => {
  if (refreshing) return refreshing;
  const store = storeFor();
  const refresh = store.getItem("refresh_token");
  if (!refresh) return Promise.resolve(null);
  refreshing = axios
    .post(`${API_URL}/users/token/refresh/`, { refresh })
    .then((res) => {
      store.setItem("token", res.data.access);
      if (res.data.refresh) store.setItem("refresh_token", res.data.refresh);
      return res.data.access as string;
    })
    .catch(() => null)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
};

export const api = axios.create({
  baseURL: API_URL,
  headers: {
    "Content-Type": "application/json",
  },
});

// JWT Authorization Interceptor
api.interceptors.request.use((config) => {
  const token =
    localStorage.getItem("token") || sessionStorage.getItem("token");
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

// Super admins used to pick one organization to view; that is gone, so
// forget any choice left in the browser.
localStorage.removeItem("selectedOrganizationId");

// Simple In-Memory Cache for GET requests
const cache = new Map<string, { data: any; timestamp: number }>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

const getCacheKey = (url: string, config?: any) => {
  return url + JSON.stringify(config?.params || {});
};

const originalGet = api.get.bind(api);
api.get = async (url: string, config?: any) => {
  // Skip caching for blob requests (like downloads)
  if (config?.responseType === "blob") {
    return originalGet(url, config);
  }

  const key = getCacheKey(url, config);
  const cached = cache.get(key);

  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return Promise.resolve({
      data: cached.data,
      status: 200,
      statusText: "OK",
      headers: {} as any,
      config: config as any,
    });
  }

  const response = await originalGet(url, config);
  cache.set(key, { data: response.data, timestamp: Date.now() });
  return response;
};

const humanize = (key: string) => {
  const s = key.replace(/_/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * Turns DRF validation errors (possibly nested, e.g.
 * {units: [{serial_number: ["…"]}]}) into one readable line such as
 * "Unit 1 – Serial number: … already used". Shows the first few problems.
 */
export function formatDrfErrors(data: any, max = 3): string {
  const messages: string[] = [];
  const walk = (value: any, path: string[]) => {
    if (messages.length >= max || value == null) return;
    if (typeof value === "string") {
      const label = path.filter(Boolean).join(" – ");
      messages.push(
        label && label !== "Non field errors" ? `${label}: ${value}` : value,
      );
      return;
    }
    if (Array.isArray(value)) {
      const parentKey = path[path.length - 1] || "";
      value.forEach((item, i) => {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          // A list of objects is a list of nested records (e.g. units).
          if (Object.keys(item).length === 0) return;
          const singular = parentKey.replace(/s$/, "") || "Item";
          walk(item, [...path.slice(0, -1), `${singular} ${i + 1}`]);
        } else {
          walk(item, path);
        }
      });
      return;
    }
    if (typeof value === "object") {
      Object.entries(value).forEach(([k, v]) =>
        walk(v, [...path, humanize(k)]),
      );
    }
  };
  walk(data, []);
  return messages.join(" · ");
}

// Clear cache on any mutation to ensure data consistency
api.interceptors.response.use(
  (response) => {
    const method = response.config.method?.toLowerCase();
    if (method && ["post", "put", "patch", "delete"].includes(method)) {
      cache.clear();
    }
    // Downloading a draft invoice/quotation issues it (a GET with a side
    // effect), so cached lists and details are stale too.
    if (response.headers?.["x-document-status"]) cache.clear();
    return response;
  },
  async (error) => {
    const original = error.config;
    const isAuthCall = /\/users\/token\//.test(original?.url || "");
    if (error.response?.status === 401 && original && !isAuthCall) {
      // Access token expired: renew it silently and retry once.
      if (!original._retried) {
        original._retried = true;
        const access = await refreshAccessToken();
        if (access) {
          original.headers = original.headers || {};
          original.headers.Authorization = `Bearer ${access}`;
          return api.request(original);
        }
      }
      clearSession();
      if (window.location.pathname !== "/login") {
        window.location.href = "/login";
      }
    }

    // Globally format DRF field validation errors into error.response.data.error
    if (error.response?.data && typeof error.response.data === "object") {
      const data = error.response.data;
      if (!data.error && !data.detail) {
        const message = formatDrfErrors(data);
        if (message) data.error = message;
      }
    }

    return Promise.reject(error);
  },
);

export const CategoryService = {
  getAll: (params?: any) => api.get("/inventory/categories/", { params }),
  create: (data: any) => api.post("/inventory/categories/", data),
  update: (id: number, data: any) =>
    api.put(`/inventory/categories/${id}/`, data),
  delete: (id: number) => api.delete(`/inventory/categories/${id}/`),
};

export type AttachmentTarget =
  | "product_unit"
  | "expense"
  | "general_expense"
  | "payment"
  | "repayment"
  | "money_received";

export const AttachmentService = {
  list: (target: AttachmentTarget, objectId: number) =>
    api.get("/attachments/", { params: { target, object_id: objectId } }),
  upload: (
    target: AttachmentTarget,
    objectId: number,
    kind: string,
    file: File,
    onProgress?: (percent: number) => void,
  ) => {
    const form = new FormData();
    form.append("target", target);
    form.append("object_id", String(objectId));
    form.append("kind", kind);
    form.append("file", file);
    return api.post("/attachments/", form, {
      headers: { "Content-Type": "multipart/form-data" },
      onUploadProgress: (e) =>
        onProgress &&
        e.total &&
        onProgress(Math.round((e.loaded / e.total) * 100)),
    });
  },
  /** A link to the document instead of a file. */
  addLink: (
    target: AttachmentTarget,
    objectId: number,
    kind: string,
    link: string,
    name?: string,
  ) => {
    const form = new FormData();
    form.append("target", target);
    form.append("object_id", String(objectId));
    form.append("kind", kind);
    form.append("link", link);
    if (name) form.append("name", name);
    return api.post("/attachments/", form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
  delete: (id: number) => api.delete(`/attachments/${id}/`),
};

/** Proof on expenses and debts: 500 KB a file (photos are shrunk to fit). */
export const PROOF_MAX_BYTES = 500 * 1024;

export const VendorReviewService = {
  getAll: (params?: any) => api.get("/events/vendor-reviews/", { params }),
  // Uses api.request to bypass the GET cache: the to-do list must be live.
  pending: (params?: any) =>
    api.request({
      method: "get",
      url: "/events/vendor-reviews/pending/",
      params,
    }),
  summary: (params?: any) =>
    api.request({
      method: "get",
      url: "/events/vendor-reviews/summary/",
      params,
    }),
  create: (data: any) => api.post("/events/vendor-reviews/", data),
  update: (id: number, data: any) =>
    api.patch(`/events/vendor-reviews/${id}/`, data),
  delete: (id: number) => api.delete(`/events/vendor-reviews/${id}/`),
};

export const MarketplaceTagService = {
  getAll: (params?: any) => api.get("/inventory/marketplace-tags/", { params }),
  create: (data: any) => api.post("/inventory/marketplace-tags/", data),
  update: (id: number, data: any) =>
    api.patch(`/inventory/marketplace-tags/${id}/`, data),
  delete: (id: number) => api.delete(`/inventory/marketplace-tags/${id}/`),
};

export const UserService = {
  getAll: (params?: any) => api.get("/users/team/", { params }),
  create: (data: any) => api.post("/users/team/", data),
  update: (id: number | string, data: any) =>
    api.put(`/users/team/${id}/`, data),
  delete: (id: number | string) => api.delete(`/users/team/${id}/`),
  getSubscriptionPlans: () => api.get("/users/subscription-plans/"),
  adminChangePassword: (id: number | string, data: any) =>
    api.post(`/users/team/${id}/admin_change_password/`, data),
  adminTriggerReset: (id: number | string) =>
    api.post(`/users/team/${id}/admin_trigger_reset/`),
  getGlobalConfig: () => api.get("/users/global-config/"),
  updateGlobalConfig: (data: any) => api.put("/users/global-config/", data),
  deactivate: (id: number | string) =>
    api.post(`/users/team/${id}/deactivate/`),
};

export const ProductService = {
  getAll: (params?: any) => api.get("/inventory/products/", { params }),
  create: (data: any) => api.post("/inventory/products/", data),
  update: (id: number, data: any) =>
    api.put(`/inventory/products/${id}/`, data),
  patch: (id: number, data: any) =>
    api.patch(`/inventory/products/${id}/`, data),
  // Uses api.request to bypass the GET cache: availability must be live.
  checkSerial: (
    serial: string,
    excludeUnitId?: number,
    reserved: string[] = [],
  ) =>
    api.request({
      method: "get",
      url: "/inventory/units/check-serial/",
      params: {
        serial,
        ...(excludeUnitId ? { exclude: excludeUnitId } : {}),
        ...(reserved.length ? { reserved: reserved.join(",") } : {}),
      },
    }),
  delete: (id: number) => api.delete(`/inventory/products/${id}/`),
  getStockLocations: () =>
    api.request({ method: "get", url: "/inventory/units/locations/" }),
  getAvailability: (
    id: string | number,
    start_date: string,
    end_date: string,
    exclude_booking_id?: number | string,
  ) =>
    api.get(`/inventory/products/${id}/availability/`, {
      // Form values are local wall-clock times; send instants.
      params: {
        start_date: localToISO(start_date),
        end_date: localToISO(end_date),
        exclude_booking_id,
      },
    }),
  scan: (data: {
    serial_number: string;
    action: "pickup" | "return" | "verify";
    quantity?: number;
    qty_good?: number;
    qty_damaged?: number;
    condition?: string;
    condition_submitted?: boolean;
  }) => api.post("/inventory/scan/", data),
  uploadImage: (id: number | string, formData: FormData) =>
    api.post(`/inventory/products/${id}/upload_image/`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
};

export const ProductUnitService = {
  create: (data: any) => api.post("/inventory/units/", data),
  uploadImage: (id: number | string, formData: FormData) =>
    api.post(`/inventory/units/${id}/upload_image/`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
};

export const BookingService = {
  /** Take money on a booking: recorded on its invoice, with a receipt. */
  recordPayment: (
    id: number | string,
    data: PaymentFields,
    receipt?: File | null,
  ) => postPayment(`/inventory/bookings/${id}/record_payment/`, data, receipt),
  getAll: (params?: any, signal?: AbortSignal) =>
    api.get("/inventory/bookings/", { params, signal }),
  get: (id: number | string) => api.get(`/inventory/bookings/${id}/`),
  // Store request steps (backend/inventory/store_flow.py).
  accept: (id: number, note = "") =>
    api.post(`/inventory/bookings/${id}/accept/`, { note }),
  decline: (id: number, reason: string) =>
    api.post(`/inventory/bookings/${id}/decline/`, { reason }),
  /** Everything out is back in good condition (fix list 1). */
  checkInAll: (
    id: number | string,
    returnReason?: string,
    returnNote?: string,
  ) =>
    api.post(`/inventory/bookings/${id}/check-in-all/`, {
      return_reason: returnReason,
      return_note: returnNote,
    }),
  undoHandover: (id: number | string) =>
    api.post(`/inventory/bookings/${id}/undo-handover/`, {}),
  deleteCheck: (id: number) =>
    api.request({
      method: "get",
      url: `/inventory/bookings/${id}/delete-check/`,
    }),
  cancelBooking: (id: number, reason: string) =>
    api.post(`/inventory/bookings/${id}/cancel-booking/`, { reason }),
  moreTime: (id: number) => api.post(`/inventory/bookings/${id}/more-time/`),
  release: (id: number) => api.post(`/inventory/bookings/${id}/release/`),
  settle: (id: number, costs: { label: string; amount: string }[]) =>
    api.post(`/inventory/bookings/${id}/settle/`, { costs }),
  refundPaid: (id: number) =>
    api.post(`/inventory/bookings/${id}/refund-paid/`),
  whatsapp: (id: number) => api.get(`/inventory/bookings/${id}/whatsapp/`),
  create: (data: any) => api.post("/inventory/bookings/", data),
  update: (id: number | string, data: any) =>
    api.put(`/inventory/bookings/${id}/`, data),
  patch: (id: number | string, data: any) =>
    api.patch(`/inventory/bookings/${id}/`, data),
  delete: (id: number | string) => api.delete(`/inventory/bookings/${id}/`),
};

/** Validator app. Uses api.request to bypass the GET cache: must be live. */
export const ValidationService = {
  getBookings: (params: {
    date?: string;
    from?: string;
    to?: string;
    search?: string;
    phase?: string;
  }) =>
    api.request({
      method: "get",
      url: "/inventory/validation/bookings/",
      params,
    }),
  getBooking: (id: number | string) =>
    api.request({
      method: "get",
      url: `/inventory/validation/bookings/${id}/`,
    }),
  /** Open bookings a scanned serial / bulk code belongs to. */
  lookup: (code: string, booking?: number | string) =>
    api.request({
      method: "get",
      url: "/inventory/validation/lookup/",
      params: { code, booking },
    }),
  assignUnit: (
    bookingId: number | string,
    data: {
      booking_item_id: number;
      product_unit_id: number;
      quantity?: number;
    },
  ) =>
    api.request({
      method: "post",
      url: `/inventory/validation/bookings/${bookingId}/assign-unit/`,
      data,
    }),
};

/** Accessory checklists completed at check out / check in. */
export const HandoverCheckService = {
  getAll: (params?: {
    booking?: number | string;
    product_unit?: number | string;
    open?: boolean;
    has_issues?: boolean;
  }) => api.get("/inventory/handover-checks/", { params }),
  resolve: (id: number, note: string) =>
    api.post(`/inventory/handover-checks/${id}/resolve/`, { note }),
};

export const ClientService = {
  getAll: (params?: any) => api.get("/users/clients/", { params }),
  get: (id: number | string) => api.get(`/users/clients/${id}/`),
  history: (id: number | string) => api.get(`/users/clients/${id}/history/`),
  /** allowDuplicate: add even if a client has the same phone or email. */
  create: (data: any, allowDuplicate = false) =>
    api.post("/users/clients/", data, {
      headers: { "Content-Type": "multipart/form-data" },
      params: allowDuplicate ? { allow_duplicate: 1 } : undefined,
    }),
  update: (id: number | string, data: any) =>
    api.patch(`/users/clients/${id}/`, data, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  delete: (id: number | string) => api.delete(`/users/clients/${id}/`),
};

export const VendorService = {
  getAll: (params?: any) => api.get("/users/vendors/", { params }),
  create: (data: any) =>
    api.post("/users/vendors/", data, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  update: (id: number | string, data: any) =>
    api.patch(`/users/vendors/${id}/`, data, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  delete: (id: number | string) => api.delete(`/users/vendors/${id}/`),
  history: (id: number | string, params?: { start?: string; end?: string }) =>
    api.get(`/users/vendors/${id}/history/`, { params }),
};

export const AuthService = {
  login: (data: {
    username: string;
    password: string;
    remember_me?: boolean;
  }) => api.post("/users/token/", data),
  register: (data: any) => api.post("/users/register/", data),
  verifyEmail: (data: { email: string; code: string }) =>
    api.post("/users/verify-email/", data),
  resendVerifyEmail: (data: { email: string }) =>
    api.post("/users/resend-verification-email/", data),
  triggerPasswordReset: (data: { email: string }) =>
    api.post("/users/password-reset/trigger/", data),
  setPasswordReset: (data: any) => api.post("/users/password-reset/set/", data),
  acceptInvite: (data: { uid: string; token: string; new_password: string }) =>
    api.post("/users/accept-invite/", data),
  getMe: () => api.get("/users/me/"),
  updateMe: (data: any) => api.patch("/users/me/", data),
  deleteMe: () => api.delete("/users/me/"),
  changePassword: (data: any) => api.post("/users/change-password/", data),
  switchOrganization: (data: { organization_id: string | number }) =>
    api.post("/users/switch-organization/", data),
};

/** A payment taken on a booking or invoice (see RecordPaymentModal). */
export interface PaymentFields {
  amount: number;
  method?: string;
  payment_date?: string;
  note?: string;
}

const postPayment = (
  url: string,
  data: PaymentFields,
  receipt?: File | null,
) => {
  if (!receipt) return api.post(url, data);
  const form = new FormData();
  Object.entries(data).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") form.append(k, String(v));
  });
  form.append("receipt", receipt);
  return api.post(url, form, {
    headers: { "Content-Type": "multipart/form-data" },
  });
};

export const PaymentService = {
  getAll: (params?: any) => api.get("/payment/payments/", { params }),
  create: (data: any) => api.post("/payment/payments/", data),
  createLink: (bookingId: number, amount: number) =>
    api.post("/payment/payments/create_payment_link/", {
      booking_id: bookingId,
      amount,
    }),
  createSubscriptionLink: (plan_name: string) =>
    api.post("/payment/payments/create_subscription_link/", { plan_name }),
  getOrganizationSubscription: () =>
    api.get("/payment/organization/subscription/"),
  getSubscriptionPayments: () => api.get("/payment/subscription-payments/"),
};

/**
 * What a download did to the document's status: `status` is the new one
 * ("issued" / "sent") when a draft was issued, `blocked` explains why a
 * draft couldn't be (e.g. zero total). Both null otherwise.
 */
export const readIssueResult = (response: any) => ({
  status: (response?.headers?.["x-document-status"] as string) || null,
  blocked: (response?.headers?.["x-issue-blocked"] as string) || null,
});

export const InvoiceService = {
  get: (id: number | string) => api.get(`/payment/invoices/${id}/`),
  getAll: (params?: any) => api.get("/payment/invoices/", { params }),
  prefillFromBooking: (bookingId: number | string) =>
    api.get("/payment/invoices/prefill/", {
      params: { booking_id: bookingId },
    }),
  getNextNumber: () => api.get("/payment/invoices/next_number/"),
  create: (data: any) => api.post("/payment/invoices/", data),
  update: (id: number | string, data: any) =>
    api.put(`/payment/invoices/${id}/`, data),
  patch: (id: number | string, data: any) =>
    api.patch(`/payment/invoices/${id}/`, data),
  delete: (id: number | string) => api.delete(`/payment/invoices/${id}/`),
  /** `receipt`: optional proof of payment (image or PDF), saved with it. */
  recordPayment: (
    id: number | string,
    data: PaymentFields,
    receipt?: File | null,
  ) => postPayment(`/payment/invoices/${id}/record_payment/`, data, receipt),
  /** `issue`: a real download, which issues a draft. Leave it off for previews. */
  download: (id: number | string, opts?: { issue?: boolean }) =>
    api.get(`/payment/invoices/${id}/download/`, {
      responseType: "blob",
      params: opts?.issue ? { issue: 1 } : undefined,
    }),
  generatePaymentLink: (id: number | string) =>
    api.post(`/payment/invoices/${id}/generate_payment_link/`),
  emptyTrash: () => api.delete("/payment/invoices/empty_trash/"),
  restore: (id: number) => api.post(`/payment/invoices/${id}/restore/`),
  creditNote: (id: number, data: { amount: string; reason: string }) =>
    api.post(`/payment/invoices/${id}/credit_note/`, data),
  refund: (id: number, data: { amount: string; reason: string }) =>
    api.post(`/payment/invoices/${id}/refund/`, data),
  creditNoteRefunded: (id: number, noteId: number) =>
    api.post(`/payment/invoices/${id}/credit_note/${noteId}/refunded/`),
  parseUpload: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/payment/invoices/upload_and_extract/", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
};

export const QuotationService = {
  get: (id: number | string) => api.get(`/payment/quotations/${id}/`),
  getAll: (params?: any) => api.get("/payment/quotations/", { params }),
  counts: () => api.get("/payment/quotations/counts/"),
  mark: (id: number, status: string) =>
    api.post(`/payment/quotations/${id}/mark/`, { status }),
  getNextNumber: () => api.get("/payment/quotations/next_number/"),
  create: (data: any) => api.post("/payment/quotations/", data),
  update: (id: number | string, data: any) =>
    api.put(`/payment/quotations/${id}/`, data),
  patch: (id: number | string, data: any) =>
    api.patch(`/payment/quotations/${id}/`, data),
  delete: (id: number | string) => api.delete(`/payment/quotations/${id}/`),
  /** `issue`: a real download, which marks a draft as sent. Leave it off for previews. */
  download: (id: number | string, opts?: { issue?: boolean }) =>
    api.get(`/payment/quotations/${id}/download/`, {
      responseType: "blob",
      params: opts?.issue ? { issue: 1 } : undefined,
    }),
  convertToInvoice: (id: number | string) =>
    api.post(`/payment/quotations/${id}/convert_to_invoice/`),
  emptyTrash: () => api.delete("/payment/quotations/empty_trash/"),
};

export const ReceiptService = {
  get: (id: number | string) => api.get(`/payment/receipts/${id}/`),
  getAll: (params?: any) => api.get("/payment/receipts/", { params }),
  generate: (paymentId: number | string) =>
    api.post("/payment/receipts/generate/", { payment_id: paymentId }),
  // Email the client the receipt for a payment (made first if needed).
  send: (paymentId: number | string, email?: string) =>
    api.post("/payment/receipts/send/", { payment_id: paymentId, email }),
  update: (id: number | string, data: any) =>
    api.patch(`/payment/receipts/${id}/`, data),
  download: (id: number | string) =>
    api.get(`/payment/receipts/${id}/download/`, { responseType: "blob" }),
};

export const EventService = {
  getAll: (params?: any) => api.get("/events/events/", { params }),
  get: (id: number | string) => api.get(`/events/events/${id}/`),
  create: (data: any) => api.post("/events/events/", data),
  update: (id: number | string, data: any) =>
    api.put(`/events/events/${id}/`, data),
  patch: (id: number | string, data: any) =>
    api.patch(`/events/events/${id}/`, data),
  delete: (id: number | string) => api.delete(`/events/events/${id}/`),
  getDashboardStats: (params?: any) =>
    api.get("/events/dashboard-stats/", { params }),
  getMonthlyBreakdown: (params?: any) =>
    api.get("/events/monthly-breakdown/", { params }),
};

export const ExpenseService = {
  getAll: (params?: any) => api.get("/events/expenses/", { params }),
  create: (data: any) => api.post("/events/expenses/", data),
  update: (id: number | string, data: any) =>
    api.patch(`/events/expenses/${id}/`, data),
  delete: (id: number | string) => api.delete(`/events/expenses/${id}/`),
  duplicate: (data: {
    target_event: number | string;
    source_event?: number | string;
    source_expense?: number | string;
  }) => api.post("/events/expenses/duplicate/", data),
  // A planned (copied) cost becomes a real one (issue 85).
  confirm: (
    id: number | string,
    data: { amount?: string; date?: string } = {},
  ) => api.post(`/events/expenses/${id}/confirm/`, data),
};

/** What the company owes: creditors, claims and repayments. */
export const PayablesService = {
  members: () => api.request({ method: "get", url: "/payables/members/" }),
  creditorChoices: (params?: { kind?: string }) =>
    api.request({ method: "get", url: "/payables/creditors/choices/", params }),
  /** Returns the existing record for a member or vendor. */
  ensureCreditor: (data: {
    user?: number;
    vendor?: number;
    name?: string;
    phone?: string;
    email?: string;
  }) => api.post("/payables/creditors/choices/", data),
  creditors: (params?: { owing?: boolean }) =>
    api.request({ method: "get", url: "/payables/creditors/", params }),
  creditor: (id: number | string) =>
    api.request({ method: "get", url: `/payables/creditors/${id}/` }),
  updateCreditor: (id: number | string, data: any) =>
    api.patch(`/payables/creditors/${id}/`, data),
  summary: () => api.request({ method: "get", url: "/payables/summary/" }),
  claims: (status = "pending") =>
    api.request({
      method: "get",
      url: "/payables/claims/",
      params: { status },
    }),
  reviewClaim: (
    kind: "general" | "event",
    id: number,
    decision: "approve" | "reject",
    note?: string,
  ) => api.post(`/payables/claims/${kind}/${id}/${decision}/`, { note }),
  previewRepayment: (creditor: number, amount: string | number) =>
    api.request({
      method: "get",
      url: "/payables/repayments/preview/",
      params: { creditor, amount },
    }),
  recordRepayment: (data: any) => api.post("/payables/repayments/", data),
  deleteRepayment: (id: number) => api.delete(`/payables/repayments/${id}/`),
  /** Money someone lent or advanced the company, owed back until repaid. */
  moneyReceived: (params?: { creditor?: number; status?: string }) =>
    api.request({ method: "get", url: "/payables/received/", params }),
  recordMoneyReceived: (data: any) => api.post("/payables/received/", data),
  updateMoneyReceived: (id: number, data: any) =>
    api.patch(`/payables/received/${id}/`, data),
  deleteMoneyReceived: (id: number) => api.delete(`/payables/received/${id}/`),
  me: () => api.request({ method: "get", url: "/payables/me/" }),
};

export const GeneralExpenseService = {
  getAll: (params?: any) => api.get("/payment/general-expenses/", { params }),
  get: (id: string | number) => api.get(`/payment/general-expenses/${id}/`),
  create: (data: any) => api.post("/payment/general-expenses/", data),
  update: (id: string | number, data: any) =>
    api.patch(`/payment/general-expenses/${id}/`, data),
  delete: (id: string | number) =>
    api.delete(`/payment/general-expenses/${id}/`),
  getStats: (params?: any) =>
    api.get("/payment/general-expenses/stats/", { params }),
  byCategory: (params?: any) =>
    api.get("/payment/general-expenses/by_category/", { params }),
};

export const ChecklistTaskService = {
  getAll: (params?: any) => api.get("/events/checklist-tasks/", { params }),
  create: (data: any) => api.post("/events/checklist-tasks/", data),
  update: (id: number | string, data: any) =>
    api.patch(`/events/checklist-tasks/${id}/`, data),
  delete: (id: number | string) => api.delete(`/events/checklist-tasks/${id}/`),
  duplicate: (sourceEvent: number | string, targetEvent: number | string) =>
    api.post("/events/checklist-tasks/duplicate/", {
      source_event: sourceEvent,
      target_event: targetEvent,
    }),
  download: (eventId: number | string) =>
    api.get("/events/checklist-tasks/download/", {
      params: { event_id: eventId },
      responseType: "blob",
    }),
};

export const StatsService = {
  getTenantStats: (params?: any) => api.get("/inventory/stats/", { params }),
  getSuperAdminStats: () => api.get("/users/superadmin/stats/"),
};

export const NotificationService = {
  getAll: () => api.get("/notification/notifications/"),
  markRead: (id: number) =>
    api.post(`/notification/notifications/${id}/mark_read/`),
  markAllRead: () => api.post("/notification/notifications/mark_all_read/"),
};

export const CurrencyService = {
  getAll: (params?: any) => api.get("/users/currencies/", { params }),
  create: (data: any) => api.post("/users/currencies/", data),
  update: (id: number | string, data: any) =>
    api.patch(`/users/currencies/${id}/`, data),
  delete: (id: number | string) => api.delete(`/users/currencies/${id}/`),
};

export const BankAccountService = {
  getAll: (params?: any) => api.get("/users/bank-accounts/", { params }),
  create: (data: any) => api.post("/users/bank-accounts/", data),
  update: (id: number | string, data: any) =>
    api.patch(`/users/bank-accounts/${id}/`, data),
  delete: (id: number | string) => api.delete(`/users/bank-accounts/${id}/`),
};

export const OrganizationService = {
  get: (id: number | string) => api.get(`/users/organizations/${id}/`),
  create: (data: any) => api.post(`/users/organizations/`, data),
  update: (id: number | string, data: any) =>
    api.put(`/users/organizations/${id}/`, data),
  patch: (id: number | string, data: any) =>
    api.patch(`/users/organizations/${id}/`, data),
  uploadLogo: (id: number | string, file: File) => {
    const formData = new FormData();
    formData.append("company_logo_upload", file);
    return api.patch(`/users/organizations/${id}/`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
};

export const RoleService = {
  getAll: (params?: any) => api.get("/users/roles/", { params }),
  get: (id: number | string) => api.get(`/users/roles/${id}/`),
  create: (data: any) => api.post("/users/roles/", data),
  update: (id: number | string, data: any) =>
    api.put(`/users/roles/${id}/`, data),
  patch: (id: number | string, data: any) =>
    api.patch(`/users/roles/${id}/`, data),
  delete: (id: number | string) => api.delete(`/users/roles/${id}/`),
};

export const OrganizationMembershipService = {
  getAll: (params?: any) =>
    api.get("/users/organization-memberships/", { params }),
  get: (id: number | string) =>
    api.get(`/users/organization-memberships/${id}/`),
  create: (data: any) => api.post("/users/organization-memberships/", data),
  update: (id: number | string, data: any) =>
    api.patch(`/users/organization-memberships/${id}/`, data),
  delete: (id: number | string) =>
    api.delete(`/users/organization-memberships/${id}/`),
};

export const SuperAdminService = {
  // Stats
  getStats: () => api.get("/users/superadmin/stats/"),
  /** Platform counts for a date range: { start, end } (inclusive) or
   * { all: "true" }; organization limits them to one organization. */
  getAnalytics: (params: {
    start?: string;
    end?: string;
    all?: string;
    organization?: string;
  }) =>
    api.request({
      method: "get",
      url: "/users/superadmin/analytics/",
      params,
    }),

  // Organizations
  getOrganizations: (params?: any) =>
    api.get("/users/superadmin/organizations/", { params }),
  getOrganization: (id: number | string) =>
    api.get(`/users/superadmin/organizations/${id}/`),
  createOrganization: (data: any) =>
    api.post("/users/superadmin/organizations/", data),
  updateOrganization: (id: number | string, data: any) =>
    api.patch(`/users/superadmin/organizations/${id}/`, data),
  deleteOrganization: (id: number | string) =>
    api.delete(`/users/superadmin/organizations/${id}/`),

  // Users
  getUsers: (params?: any) => api.get("/users/superadmin/users/", { params }),
  // Platform admins
  setOrganizationPlan: (
    id: number | string,
    data: { plan: string; until?: string },
  ) => api.post(`/users/superadmin/organizations/${id}/set_plan/`, data),
  getAdmins: () => api.get("/users/superadmin/admins/"),
  inviteAdmin: (data: {
    email: string;
    first_name: string;
    last_name?: string;
  }) => api.post("/users/superadmin/admins/invite/", data),
  resendAdminInvite: (id: number) =>
    api.post(`/users/superadmin/admins/${id}/resend/`),
  pauseAdmin: (id: number) => api.post(`/users/superadmin/admins/${id}/pause/`),
  removeAdmin: (id: number) =>
    api.post(`/users/superadmin/admins/${id}/remove/`),
  getUser: (id: number | string) => api.get(`/users/superadmin/users/${id}/`),
  createUser: (data: any) => api.post("/users/superadmin/users/", data),
  updateUser: (id: number | string, data: any) =>
    api.patch(`/users/superadmin/users/${id}/`, data),
  deleteUser: (id: number | string) =>
    api.delete(`/users/superadmin/users/${id}/`),
  setPassword: (id: number | string, data: { new_password: string }) =>
    api.post(`/users/superadmin/users/${id}/set_password/`, data),
  deactivateUser: (id: number | string) =>
    api.post(`/users/superadmin/users/${id}/deactivate/`),
};

export const SupportService = {
  submitFeedback: (data: {
    type: "feedback" | "contact" | "rating";
    rating?: number;
    subject?: string;
    message: string;
  }) => api.post("/users/feedback/", data),
};

export const FeedbackService = {
  getForms: (params?: any) => api.get("/feedback/forms/", { params }),
  getForm: (id: number | string) => api.get(`/feedback/forms/${id}/`),
  createForm: (data: any) => api.post("/feedback/forms/", data),
  updateForm: (id: number | string, data: any) =>
    api.put(`/feedback/forms/${id}/`, data),
  deleteForm: (id: number | string) => api.delete(`/feedback/forms/${id}/`),
  // Results across every project using the form; pass { event } for one.
  getFormSummary: (id: number | string, params?: { event?: number | string }) =>
    api.request({
      method: "get",
      url: `/feedback/forms/${id}/summary/`,
      params,
    }),
  getFormResponses: (
    id: number | string,
    params?: { event?: number | string },
  ) =>
    api.request({
      method: "get",
      url: `/feedback/forms/${id}/responses/`,
      params,
    }),
};

export const ProjectFeedbackService = {
  getAll: (params?: any) => api.get("/feedback/project-feedbacks/", { params }),
  get: (id: number | string) => api.get(`/feedback/project-feedbacks/${id}/`),
  create: (data: any) => api.post("/feedback/project-feedbacks/", data),
  delete: (id: number | string) =>
    api.delete(`/feedback/project-feedbacks/${id}/`),
  getResponses: (id: number | string) =>
    api.request({
      method: "get",
      url: `/feedback/project-feedbacks/${id}/responses/`,
    }),
  getSummary: (id: number | string) =>
    api.request({
      method: "get",
      url: `/feedback/project-feedbacks/${id}/summary/`,
    }),
};

export const AnalyticsService = {
  getOverview: (params?: { start?: string; end?: string }) =>
    api.request({ method: "get", url: "/analytics/overview/", params }),
};

// Annual reports. Uses api.request (not api.get) to skip the GET cache:
// opening a report changes the "unseen" list.
export type AnnualReportType = "financial" | "inventory";

export const ReportService = {
  list: (params?: { year?: number | string; report_type?: string }) =>
    api.request({ method: "get", url: "/reports/annual/", params }),
  years: () => api.request({ method: "get", url: "/reports/annual/years/" }),
  get: (id: number | string) =>
    api.request({ method: "get", url: `/reports/annual/${id}/` }),
  unseen: () => api.request({ method: "get", url: "/reports/annual/unseen/" }),
  refresh: (id: number) => api.post(`/reports/annual/${id}/refresh/`),
  markViewed: (body: { ids?: number[]; year?: number }) =>
    api.post("/reports/annual/mark_viewed/", body),
  pdf: (id: number | string) =>
    api.get(`/reports/annual/${id}/pdf/`, { responseType: "blob" }),
  /** A report built from today's data, without waiting for 1 January. */
  now: (params: {
    year?: number;
    start?: string;
    end?: string;
    report_type: "financial" | "inventory";
  }) => api.get("/reports/annual/now/", { params, responseType: "blob" }),
  /** The same report as data, to view in the app. */
  nowData: (params: {
    year?: number;
    start?: string;
    end?: string;
    report_type: "financial" | "inventory";
  }) => api.get("/reports/annual/now/", { params: { ...params, as: "json" } }),
  generate: (body: {
    year: number;
    organization?: number | string;
    force?: boolean;
    notify?: boolean;
  }) => api.post("/reports/annual/generate/", body),
};

export const PublicFeedbackService = {
  getForm: (uuid: string) => api.get(`/feedback/public/${uuid}/`),
  submitResponse: (data: any) => api.post("/feedback/public/", data),
};

export const WaitlistService = {
  create: (data: {
    first_name: string;
    last_name: string;
    company: string;
    email: string;
    referral_type?: "event_budget" | "waitlist" | "event_market_space" | string;
  }) => api.post("/users/waitlist/", data),
};

export const BudgetCalculatorService = {
  exportReport: (data: {
    format: "pdf" | "excel" | "csv";
    client_price: number;
    currency_code: string;
    currency_symbol: string;
    costs: Array<{ name: string; amount: number }>;
    contingency_percent?: number;
    target_margin_percent?: number;
    user_info?: {
      first_name?: string;
      last_name?: string;
      company?: string;
      email?: string;
    };
  }) =>
    api.post("/users/budget-calculator/export/", data, {
      responseType: "blob",
    }),
};
