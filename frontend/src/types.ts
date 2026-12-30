import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface Product {
  id: string;
  categoryId: string;
  name: string;
  slug: string;
  description: string;
  totalQuantity: number;
  goodCondition: number;
  damagedCondition: number;
  isActive: boolean;
  serialNumber?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductCategory {
  id: string;
  name: string;
  slug: string;
  description: string;
  isActive: boolean;
}

export interface Client {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  companyName?: string;
  address: string;
  country: string;
  state: string;
  status: "active" | "inactive";
}

export interface Booking {
  id: string;
  clientId: string;
  bookingDate: string;
  status: "booked" | "picked_up" | "returned";
  paymentStatus: "pending" | "partially_paid" | "fully_paid";
  createdAt: string;
  organization_name?: string;
}

export interface BookingItem {
  id: string;
  bookingId: string;
  productId: string;
  quantityBooked: number;
  totalPickedUp: number;
  totalReturned: number;
}

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  is_superuser?: boolean;
}

export interface Vendor {
  id?: string;
  vendor_id?: number;
  business_name: string;
  contact_name?: string;
  contact_email?: string;
  contact_phone?: string;
  service: string;
  description?: string;
  status: "active" | "inactive";
  logo?: string | null;
  before_event_payment_percentage?: number | string | null;
  after_event_payment_percentage?: number | string | null;
  effective_before_event_payment_percentage?: number | null;
  effective_after_event_payment_percentage?: number | null;
}

export interface EventProject {
  event_id: number;
  name: string;
  description?: string;
  status: "planned" | "ongoing" | "completed" | "cancelled";
  start_date?: string;
  end_date?: string;
  invoice?: number | null;
  invoice_number?: string;
  client_details?: {
    client_id: number;
    business_name: string;
    email?: string;
    phone_number?: string;
    contact_name?: string;
    contact_email?: string;
    contact_phone?: string;
  } | null;
  revenue: number;
  total_expenses: number;
  profit: number;
}

export interface ExpenseLineItem {
  expense_id: number;
  event: number;
  expense_type: "vendor" | "item";
  vendor?: number | null;
  vendor_details?: any;
  name: string;
  amount: number;
  before_event_amount?: number | null;
  after_event_amount?: number | null;
  before_event_payment_percentage?: number | null;
  after_event_payment_percentage?: number | null;
  description?: string;
  date?: string | null;
  pay_by?: string | null;
}

export interface GeneralExpense {
  general_expense_id: number;
  organization: number;
  expense_type: "vendor" | "item";
  vendor?: number | null;
  vendor_name?: string;
  name: string;
  amount: number;
  description?: string;
  date?: string | null;
  pay_by?: string | null;
  category?: string;
  category_label?: string;
}

export interface ChecklistTask {
  task_id: number;
  event: number;
  checklist_type: "pre_event" | "during_event" | "post_event";
  parent_task?: number | null;
  name: string;
  description?: string;
  due_date?: string;
  is_done: boolean;
  position: number;
  assigned_to?: number | null;
  assigned_to_name?: string | null;
  is_late?: boolean;
  subtasks?: ChecklistTask[];
}

export interface Invoice {
  id: string;
  invoice_number: string;
  total_amount: number;
  status: string;
  issue_date: string;
  organization_name?: string;
}

export interface FeedbackQuestion {
  id?: number;
  question_text: string;
  question_type: "TEXT" | "RATING" | "BOOLEAN" | "RADIO" | "CHECKBOX";
  options?: string[];
  is_required?: boolean;
  position: number;
}

export interface FeedbackForm {
  id: number;
  title: string;
  description?: string;
  questions?: FeedbackQuestion[];
  created_at?: string;
  updated_at?: string;
  // Usage stats (from the forms list)
  project_count?: number | null;
  response_count?: number | null;
  last_response_at?: string | null;
  average_rating?: number | null;
}

export interface ProjectFeedback {
  id: number;
  event_id: number;
  form: FeedbackForm;
  public_id: string;
  is_active: boolean;
  created_at: string;
  event_details?: {
    name: string;
    start_date?: string;
    end_date?: string;
    organization_logo?: string;
    organization_name: string;
  };
}

export interface FeedbackAnswer {
  question: number;
  answer_text?: string;
  answer_rating?: number;
  answer_boolean?: boolean;
}

export interface FeedbackResponse {
  id?: number;
  project_feedback: number;
  client_name?: string;
  client_email?: string;
  submitted_at?: string;
  answers: FeedbackAnswer[];
}

/** A part that travels with a product unit (bolts, batteries, cables...). */
export type KitItemKind = "accessory" | "consumable";

/** A stock product that goes out with another product (see ProductAccessory). */
export interface LinkedAccessory {
  accessory: number;
  accessory_name?: string;
  /** Per piece of the parent product. */
  quantity: number;
  /** Charge the accessory's own rental price; otherwise included free. */
  is_charged: boolean;
}

export interface UnitAccessory {
  accessory_id?: number;
  /** Consumables (batteries, tape...) are expected to be used up. */
  kind: KitItemKind;
  name: string;
  /** Per item for bulk units. */
  quantity: number;
  description?: string | null;
  /** The unit can't work without it: missing at check-in = return incomplete. */
  is_critical: boolean;
}

export type HandoverStage = "check_out" | "check_in";
export type HandoverIssue =
  | ""
  | "missing"
  | "damaged"
  | "consumed"
  | "not_sent";

/** A line the scanner asks staff to confirm. */
export interface ChecklistPromptLine {
  accessory_id: number;
  kind: KitItemKind;
  name: string;
  description: string;
  is_critical: boolean;
  expected_quantity: number;
}

export interface HandoverCheckLine {
  line_id: number;
  kind: KitItemKind;
  name: string;
  is_critical: boolean;
  expected_quantity: number;
  confirmed_quantity: number;
  shortfall: number;
  issue: HandoverIssue;
  note: string | null;
}

export interface HandoverCheck {
  check_id: number;
  booking_item_unit: number;
  booking_id: number;
  product_name: string;
  serial_number: string | null;
  stage: HandoverStage;
  quantity: number;
  /** Of quantity, how many came back damaged (check in only). */
  quantity_damaged: number;
  note: string | null;
  has_issues: boolean;
  is_incomplete: boolean;
  flag_reason: string | null;
  performed_by_name: string | null;
  performed_at: string;
  resolved_at: string | null;
  resolved_by_name: string | null;
  resolution_note: string | null;
  lines: HandoverCheckLine[];
}

// --- Payables: what the company owes -------------------------------------

export type FundingSource = "company" | "paid_by_other" | "on_credit";
export type ClaimStatus = "approved" | "pending" | "rejected";

export interface Creditor {
  creditor_id: number;
  kind: "member" | "vendor" | "other";
  user: number | null;
  vendor: number | null;
  name: string;
  phone: string | null;
  email: string | null;
  display_name: string;
}

export interface CreditorBalance extends Creditor {
  owed: string;
  repaid: string;
  outstanding: string;
  pending: string;
  /** Everything owed has been paid back. */
  settled?: boolean;
}

/** general/event = an expense; received = money lent or advanced to the company. */
export type DebtKind = "general" | "event" | "received";
export type DebtStatus =
  | "open"
  | "part_paid"
  | "closed"
  | "pending"
  | "rejected";

export interface DebtRow {
  kind: DebtKind;
  expense_id: number;
  name: string;
  date: string;
  amount: string;
  repaid: string;
  outstanding: string | null;
  funding_source: FundingSource | "received";
  claim_status: ClaimStatus;
  review_note: string | null;
  creditor: number;
  creditor_name: string;
  status: DebtStatus;
  closed_on: string | null;
  reference?: string | null;
  event_id?: number;
  event_name?: string | null;
  can_review?: boolean;
  allocate?: string;
  /** When the company means to pay it back, and how late that is. */
  pay_by?: string | null;
  days_late?: number;
  /** A vendor's before/after-event split. */
  schedule?:
    | {
        label: string;
        amount: string;
        outstanding: string;
        due: string | null;
      }[]
    | null;
}

export interface RepaymentRecord {
  repayment_id: number;
  creditor: number;
  creditor_name: string;
  amount: string;
  date: string;
  bank_account: number | null;
  bank_account_name: string | null;
  reference: string | null;
  note: string | null;
  recorded_by_name: string | null;
  created_at: string;
  allocations: {
    allocation_id: number;
    kind: DebtKind;
    expense_id: number;
    expense_name: string;
    amount: string;
  }[];
}

export interface MoneyReceivedRecord {
  money_received_id: number;
  creditor: number;
  creditor_name: string;
  creditor_kind: string;
  amount: string;
  date: string;
  purpose: string;
  bank_account: number | null;
  bank_account_name: string | null;
  reference: string | null;
  note: string | null;
  recorded_by_name: string | null;
  created_at: string;
  amount_repaid: string;
  amount_outstanding: string;
  status: DebtStatus;
}

export interface CreditorLedger extends CreditorBalance {
  debts: DebtRow[];
  repayments: RepaymentRecord[];
}
