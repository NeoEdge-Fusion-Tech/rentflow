import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import axios from "axios";
import { Phone, MessageCircle, FileText } from "lucide-react";

/**
 * The customer's private booking page, opened from their link. No account,
 * no password. Shows where the booking is, who acts next and by when, and
 * the buttons for the customer's next step. (backend/public_api/customer_booking.py)
 */

const API = import.meta.env.VITE_API_URL || "http://localhost:8000/api";

type Page = {
  booking_number: number;
  status: string;
  status_label: string;
  next_step: string;
  waiting_on: string;
  respond_by_text: string;
  title: string;
  pickup_text: string;
  return_text: string;
  address: string;
  items: {
    name: string;
    quantity: number;
    unit_price: string;
    periods: number;
    price_unit: string;
    total: string;
  }[];
  currency_symbol: string;
  total: string;
  deposit_due: string | null;
  deposit_due_by_text: string;
  paid: string;
  balance: string;
  owner_note: string;
  cancellation: null | {
    by: string;
    reason: string;
    at: string;
    refund_state: string;
    refund_due: string | null;
    costs: { label: string; amount: string }[];
    settle_by: string;
  };
  shop: {
    name: string;
    phone: string;
    whatsapp: string;
    email: string;
    store: string;
    logo: string | null;
  };
  bank: null | {
    bank_name: string;
    account_name: string;
    account_number: string;
  };
  has_invoice: boolean;
  agreement_enabled: boolean;
  terms?: {
    deposit_percent: number;
    deposit: string;
    deposit_hours: number;
    free_cancel_days: number;
  };
  agreement: null | {
    parties: string;
    summary: [string, string][];
    money_rules: [string, string][];
    promises: Record<string, string[]>;
    footer: string;
    ticks: { rules: string; agree: string };
  };
  agreed: boolean;
  can_agree: boolean;
  can_say_no: boolean;
  can_no_longer_need: boolean;
  can_cancel: boolean;
  can_pay_online: boolean;
  cancel_reasons: string[];
  free_cancel_days: number;
};

// "Booked" lights up once the deposit is in (fix list 17).
const STEP_OF: Record<string, number> = {
  request: 1,
  accepted: 2,
  reserved: 2,
  confirmed: 3,
  picked_up: 3,
  returned: 3,
  returned_incomplete: 3,
};

const TONE: Record<string, string> = {
  request: "bg-amber-50 border-amber-200 text-amber-900",
  accepted: "bg-amber-50 border-amber-200 text-amber-900",
  reserved: "bg-sky-50 border-sky-200 text-sky-900",
  confirmed: "bg-emerald-50 border-emerald-200 text-emerald-900",
  picked_up: "bg-emerald-50 border-emerald-200 text-emerald-900",
  returned: "bg-slate-50 border-slate-200 text-slate-800",
  returned_incomplete: "bg-slate-50 border-slate-200 text-slate-800",
  declined: "bg-slate-50 border-slate-200 text-slate-800",
  expired: "bg-slate-50 border-slate-200 text-slate-800",
  cancelled: "bg-slate-50 border-slate-200 text-slate-800",
};

export function CustomerBooking() {
  const { token } = useParams();
  const [page, setPage] = useState<Page | null>(null);
  const [failed, setFailed] = useState<"" | "missing" | "error">("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [ticks, setTicks] = useState({ rules: false, agree: false });
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [last4, setLast4] = useState("");

  const load = () =>
    axios
      .get(`${API}/public/b/${token}/`)
      .then((r) => {
        setPage(r.data);
        setFailed("");
      })
      .catch((e) =>
        setFailed(e?.response?.status === 404 ? "missing" : "error"),
      );

  useEffect(() => {
    load();
    // Keep this page out of search results, even if the link leaks.
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, [token]);

  const act = async (action: string, body: object = {}) => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      const r = await axios.post(`${API}/public/b/${token}/${action}/`, body);
      if (r.data.authorization_url) {
        window.location.href = r.data.authorization_url;
        return;
      }
      setPage(r.data);
      setCancelOpen(false);
    } catch (e: any) {
      setError(
        e?.response?.data?.error || "That didn't work. Please try again.",
      );
    } finally {
      setBusy("");
    }
  };

  if (failed === "missing") {
    return (
      <Shell>
        <h1 className="text-2xl font-bold mb-2">Booking not found</h1>
        <p className="text-slate-600">
          This link doesn't match a booking. Check the link in your email, or
          ask the business to send it again.
        </p>
      </Shell>
    );
  }
  if (failed === "error") {
    return (
      <Shell>
        <h1 className="text-2xl font-bold mb-2">
          We couldn't load your booking
        </h1>
        <p className="text-slate-600 mb-4">
          Nothing is lost. Please try again.
        </p>
        <button
          onClick={load}
          className="px-4 py-2 rounded-lg bg-slate-900 text-white font-bold"
        >
          Try again
        </button>
      </Shell>
    );
  }
  if (!page) {
    return (
      <Shell>
        <div aria-busy="true" aria-live="polite" className="space-y-3">
          <span className="sr-only">Loading your booking</span>
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-16 rounded-xl bg-slate-100 animate-pulse"
            />
          ))}
        </div>
      </Shell>
    );
  }

  const money = (v: string | null) =>
    `${page.currency_symbol}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const step = STEP_OF[page.status] || 0;
  const storeUrl = `/public/store/${page.shop.store}`;
  const needTicks = page.agreement_enabled
    ? ticks.rules && ticks.agree
    : ticks.agree;

  return (
    <Shell shop={page.shop}>
      <div
        className={`rounded-2xl border p-5 ${
          TONE[page.status] || TONE.request
        }`}
      >
        <p className="text-xs font-bold uppercase tracking-wider opacity-70">
          {page.waiting_on === "customer"
            ? "Your turn"
            : page.waiting_on === "owner"
              ? `Waiting for ${page.shop.name}`
              : `Booking #${page.booking_number}`}
        </p>
        <h1 className="text-xl font-bold mt-1">{page.status_label}</h1>
        <p className="mt-1 text-sm">{page.next_step}</p>
      </div>

      {step > 0 && (
        <ol className="flex gap-2 mt-4 text-xs font-bold" aria-label="Steps">
          {["Requested", "Accepted", "Booked"].map((label, i) => (
            <li
              key={label}
              aria-current={step === i + 1 ? "step" : undefined}
              className={`flex-1 text-center py-2 rounded-lg ${
                step > i
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              {i + 1}. {label}
            </li>
          ))}
        </ol>
      )}

      {page.owner_note && (
        <p className="mt-4 text-sm bg-white border border-slate-200 rounded-xl p-3">
          <strong>Note from {page.shop.name}:</strong> {page.owner_note}
        </p>
      )}

      <section className="mt-5 bg-white border border-slate-200 rounded-2xl p-5">
        <h2 className="font-bold mb-3">
          {page.title} · #{page.booking_number}
        </h2>
        <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
          <dt className="text-slate-500">Pick up</dt>
          <dd>{page.pickup_text || "Not set"}</dd>
          <dt className="text-slate-500">Return</dt>
          <dd>{page.return_text || "Not set"}</dd>
          {page.address && (
            <>
              <dt className="text-slate-500">Address</dt>
              <dd>{page.address}</dd>
            </>
          )}
        </dl>
        <ul className="mt-4 divide-y divide-slate-100 text-sm">
          {page.items.map((item, i) => (
            <li key={i} className="py-2 flex justify-between gap-3">
              <span>
                {item.quantity} × {item.name}
                {item.periods > 1 && (
                  <span className="text-slate-500">
                    {" "}
                    · {money(item.unit_price)} × {item.periods}{" "}
                    {item.price_unit.replace("per_", "")}s
                  </span>
                )}
              </span>
              <span className="font-semibold tabular-nums">
                {money(item.total)}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-3 pt-3 border-t border-slate-200 text-sm space-y-1">
          <Row label="Total" value={money(page.total)} strong />
          {page.deposit_due && (
            <Row
              label={`Deposit${
                page.deposit_due_by_text
                  ? `, by ${page.deposit_due_by_text}`
                  : ""
              }`}
              value={money(page.deposit_due)}
            />
          )}
          {Number(page.paid) > 0 && (
            <Row label="Paid" value={money(page.paid)} />
          )}
          {Number(page.paid) > 0 && (
            <Row label="Still to pay" value={money(page.balance)} />
          )}
        </div>
      </section>

      {page.cancellation && (
        <section className="mt-5 bg-white border border-slate-200 rounded-2xl p-5 text-sm">
          <h2 className="font-bold mb-2">Cancellation</h2>
          <p>
            Cancelled by{" "}
            {page.cancellation.by === "customer" ? "you" : page.shop.name} on{" "}
            {page.cancellation.at}
            {page.cancellation.reason && `: ${page.cancellation.reason}`}.
          </p>
          {page.cancellation.costs.length > 0 && (
            <ul className="mt-2 list-disc pl-5">
              {page.cancellation.costs.map((c, i) => (
                <li key={i}>
                  {c.label}: {money(c.amount)}
                </li>
              ))}
            </ul>
          )}
          {page.cancellation.refund_state === "settling" && (
            <p className="mt-2">
              {page.shop.name} has until {page.cancellation.settle_by} to show
              any costs it keeps (never more than your deposit). After that,
              everything you paid is refunded.
            </p>
          )}
          {page.cancellation.refund_state !== "settling" &&
            page.cancellation.costs.length > 0 && (
              <p className="mt-2">
                Kept by {page.shop.name}:{" "}
                <span className="font-bold">
                  {money(
                    String(
                      Math.max(
                        0,
                        Number(page.paid) -
                          Number(page.cancellation.refund_due || 0),
                      ),
                    ),
                  )}
                </span>
                {page.deposit_due
                  ? ` (never more than your deposit of ${money(
                      page.deposit_due,
                    )})`
                  : " (never more than your deposit)"}
                .
              </p>
            )}
          {page.cancellation.refund_due && (
            <p className="mt-2 font-bold">
              Refund{" "}
              {page.cancellation.refund_state === "paid" ? "paid" : "due"} to
              you: {money(page.cancellation.refund_due)}
            </p>
          )}
          <p className="mt-2 text-xs text-slate-500">
            NeoOps shows the refund; the business pays it to you.
          </p>
        </section>
      )}

      {page.can_agree && (
        <section className="mt-5 bg-white border border-slate-200 rounded-2xl p-5">
          {page.agreement ? (
            <Agreement doc={page.agreement} />
          ) : (
            <p className="text-sm">
              Please check the items, dates and price above. Agreeing reserves
              them for you.
            </p>
          )}
          {page.terms && (
            <div className="mt-4 rounded-xl bg-slate-50 border border-slate-200 p-4 text-sm space-y-1.5">
              <p className="font-bold">Before you agree</p>
              <p>
                Deposit:{" "}
                <span className="font-bold">{money(page.terms.deposit)}</span>
                {page.terms.deposit_percent < 100
                  ? ` (${page.terms.deposit_percent}% of the total)`
                  : " (the full amount)"}
                , due within {page.terms.deposit_hours} hours of agreeing. It's
                booked once the deposit is received.
              </p>
              <p>
                Cancel at least {page.terms.free_cancel_days} days before the
                hire starts for a full refund. Later than that, {page.shop.name}{" "}
                may keep what the cancellation really costs them, never more
                than the deposit.
              </p>
            </div>
          )}
          <div className="mt-4 space-y-2 text-sm">
            {page.agreement && (
              <label className="flex gap-2 items-start">
                <input
                  type="checkbox"
                  checked={ticks.rules}
                  onChange={(e) =>
                    setTicks({ ...ticks, rules: e.target.checked })
                  }
                  className="mt-1"
                />
                {page.agreement.ticks.rules}
              </label>
            )}
            <label className="flex gap-2 items-start">
              <input
                type="checkbox"
                checked={ticks.agree}
                onChange={(e) =>
                  setTicks({ ...ticks, agree: e.target.checked })
                }
                className="mt-1"
              />
              {page.agreement
                ? page.agreement.ticks.agree
                : "I want this booking at this price."}
            </label>
            <label className="block">
              <span className="block text-slate-600 mb-1">Your full name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                className="w-full border border-slate-300 rounded-lg p-2.5"
              />
            </label>
          </div>
          <div className="mt-4 flex flex-col sm:flex-row gap-2">
            <button
              disabled={!needTicks || name.trim().length < 2 || !!busy}
              onClick={() =>
                act("agree", {
                  name,
                  agree: ticks.agree,
                  read_rules: ticks.rules,
                })
              }
              className="flex-1 py-3 rounded-xl bg-slate-900 text-white font-bold disabled:opacity-40"
            >
              {busy === "agree" ? "Saving…" : "I agree"}
            </button>
            {page.can_say_no && (
              <button
                disabled={!!busy}
                onClick={() => act("no-thanks")}
                className="flex-1 py-3 rounded-xl border border-slate-300 font-bold"
              >
                No, thanks
              </button>
            )}
          </div>
        </section>
      )}

      {page.bank &&
        (page.status === "reserved" || Number(page.balance) > 0) && (
          <section className="mt-5 bg-white border border-slate-200 rounded-2xl p-5 text-sm">
            <h2 className="font-bold mb-2">How to pay {page.shop.name}</h2>
            <p>
              {page.bank.bank_name} · {page.bank.account_name} ·{" "}
              <strong className="tabular-nums">
                {page.bank.account_number}
              </strong>
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Use booking #{page.booking_number} as the reference.
            </p>
            {page.can_pay_online && (
              <button
                disabled={!!busy}
                onClick={() =>
                  act("pay", {
                    return_url: `${window.location.origin}/public/store/${page.shop.store}/payment/complete`,
                  })
                }
                className="mt-3 w-full py-3 rounded-xl bg-slate-900 text-white font-bold"
              >
                {busy === "pay" ? "Opening payment…" : "Pay the deposit online"}
              </button>
            )}
          </section>
        )}

      {page.has_invoice && (
        <a
          href={`${API}/public/b/${token}/file/invoice/`}
          target="_blank"
          rel="noreferrer"
          className="mt-4 flex items-center gap-2 text-sm font-bold text-slate-900 underline"
        >
          <FileText className="w-4 h-4" /> Your invoice (PDF)
        </a>
      )}
      {page.agreed && page.agreement_enabled && (
        <a
          href={`${API}/public/b/${token}/file/agreement/`}
          target="_blank"
          rel="noreferrer"
          className="mt-2 flex items-center gap-2 text-sm font-bold text-slate-900 underline"
        >
          <FileText className="w-4 h-4" /> Your signed agreement (PDF)
        </a>
      )}

      {error && (
        <p
          role="alert"
          className="mt-4 text-sm text-rose-700 bg-rose-50 rounded-lg p-3"
        >
          {error}
        </p>
      )}

      <section className="mt-5 flex flex-wrap gap-2 text-sm">
        {page.shop.phone && (
          <a
            href={`tel:${page.shop.phone}`}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 font-bold"
          >
            <Phone className="w-4 h-4" /> Call
          </a>
        )}
        {page.shop.whatsapp && (
          <a
            href={page.shop.whatsapp}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 font-bold"
          >
            <MessageCircle className="w-4 h-4" /> WhatsApp
          </a>
        )}
        {["declined", "expired", "cancelled"].includes(page.status) && (
          <a
            href={storeUrl}
            className="inline-flex items-center px-3 py-2 rounded-lg bg-slate-900 text-white font-bold"
          >
            Pick another date
          </a>
        )}
      </section>

      {page.can_no_longer_need && (
        <button
          disabled={!!busy}
          onClick={() => act("no-longer-needed")}
          className="mt-4 text-sm font-bold text-slate-600 underline"
        >
          {page.status === "request"
            ? "Cancel request"
            : "I no longer need this"}
        </button>
      )}

      {page.can_cancel && !cancelOpen && (
        <button
          onClick={() => setCancelOpen(true)}
          className="mt-4 text-sm font-bold text-slate-600 underline"
        >
          Cancel this booking
        </button>
      )}
      {page.can_cancel && cancelOpen && (
        <section className="mt-4 bg-white border border-slate-200 rounded-2xl p-5 text-sm space-y-3">
          <h2 className="font-bold">Cancel this booking</h2>
          <p className="text-slate-600">
            Cancel at least {page.free_cancel_days} days before pick-up and you
            get everything back. After that, {page.shop.name} may keep what it
            really cost them, never more than your deposit.
          </p>
          <label className="block">
            <span className="block text-slate-600 mb-1">
              Why are you cancelling?
            </span>
            <select
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="w-full border border-slate-300 rounded-lg p-2.5"
            >
              <option value="">Choose a reason</option>
              {page.cancel_reasons.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="block text-slate-600 mb-1">
              Last 4 digits of the phone number on this booking
            </span>
            <input
              inputMode="numeric"
              maxLength={4}
              value={last4}
              onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))}
              className="w-32 border border-slate-300 rounded-lg p-2.5 tabular-nums"
            />
          </label>
          <div className="flex gap-2">
            <button
              disabled={!cancelReason || last4.length !== 4 || !!busy}
              onClick={() =>
                act("cancel", { reason: cancelReason, phone_last4: last4 })
              }
              className="px-4 py-2.5 rounded-xl bg-rose-600 text-white font-bold disabled:opacity-40"
            >
              {busy === "cancel" ? "Cancelling…" : "Cancel booking"}
            </button>
            <button
              onClick={() => setCancelOpen(false)}
              className="px-4 py-2.5 rounded-xl border border-slate-300 font-bold"
            >
              Keep it
            </button>
          </div>
        </section>
      )}
    </Shell>
  );
}

function Row({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className={`flex justify-between ${strong ? "font-bold" : ""}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function Agreement({ doc }: { doc: NonNullable<Page["agreement"]> }) {
  let n = 0;
  return (
    <div className="text-sm space-y-3">
      <h2 className="font-bold text-base">Booking agreement</h2>
      <p>{doc.parties}</p>
      <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4">
        <h3 className="font-bold mb-2">Money rules: please read these first</h3>
        <dl className="space-y-2">
          {doc.money_rules.map(([label, text]) => (
            <div key={label}>
              <dt className="font-semibold">{label}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </div>
      {Object.entries(doc.promises).map(([heading, lines]) => (
        <div key={heading}>
          <h3 className="font-bold">{heading}</h3>
          <ol className="list-none space-y-1">
            {lines.map((line) => (
              <li key={line}>
                {++n}. {line}
              </li>
            ))}
          </ol>
        </div>
      ))}
      <p className="text-xs text-slate-500">{doc.footer}</p>
    </div>
  );
}

function Shell({
  children,
  shop,
}: {
  children: ReactNode;
  shop?: Page["shop"];
}) {
  return (
    <div className="light-surface min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-xl mx-auto px-4 py-4 flex items-center gap-3">
          {shop?.logo ? (
            <img
              src={shop.logo}
              alt=""
              className="w-9 h-9 rounded-lg object-cover"
            />
          ) : (
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center font-bold text-sm">
              {(shop?.name || "N").slice(0, 2).toUpperCase()}
            </div>
          )}
          <div>
            <p className="font-bold leading-tight">
              {shop?.name || "Your booking"}
            </p>
            <p className="text-xs text-slate-500">
              This is your private link. Please don't share it.
            </p>
          </div>
        </div>
      </header>
      <main className="max-w-xl mx-auto px-4 py-6">{children}</main>
      <footer className="max-w-xl mx-auto px-4 pb-8 text-xs text-slate-400 flex items-center gap-1">
        Powered by NeoOps
      </footer>
    </div>
  );
}
