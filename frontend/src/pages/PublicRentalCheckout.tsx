import React, { useState, useEffect } from "react";
import { useParams, useLocation, useNavigate } from "react-router-dom";
import { ShoppingBag, ArrowLeft, CheckCircle, Clock } from "lucide-react";
import axios from "axios";
import { formatPrice } from "../components/StoreFilters";
import {
  OpeningHours,
  openingStatus,
  checkBookingTime,
} from "../components/OpeningHours";
import { describePeriods, hirePeriods } from "../utils";
import { phoneProblem } from "../utils/phone";
import { copyText } from "../utils/shareLink";

// datetime-local values are wall-clock times in the customer's own zone.
const toInstant = (value: string) => (value ? new Date(value).getTime() : NaN);
const toISO = (value: string) => {
  const t = toInstant(value);
  return isNaN(t) ? value : new Date(t).toISOString();
};

// When the shop must reply by, worked out as the server does
// (backend/inventory/store_flow.py): 24 hours, or 4 if the hire starts
// within 3 days, never ending between 8pm and 8am (moved to 8am).
function replyBy(hireStart: number, tz?: string): string {
  const now = Date.now();
  const short = !isNaN(hireStart) && hireStart - now < 3 * 86400000;
  if (!short) return "";
  let end = now + 4 * 3600000;
  const hourIn = (t: number) =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "numeric",
        hourCycle: "h23",
        timeZone: tz || undefined,
      }).format(new Date(t)),
    );
  let guard = 0;
  while ((hourIn(end) >= 20 || hourIn(end) < 8) && guard++ < 13) {
    end += 3600000;
  }
  return new Date(end).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: tz || undefined,
  });
}

export function PublicRentalCheckout() {
  const { org_id, identifier } = useParams();
  const storeIdentifier = identifier || org_id;
  const location = useLocation();
  const navigate = useNavigate();
  // From the store page, or saved there if this page was reloaded (S5).
  const cart =
    location.state?.cart ||
    (() => {
      try {
        return JSON.parse(
          sessionStorage.getItem(`neoops-cart-${storeIdentifier}`) || "[]",
        );
      } catch {
        return [];
      }
    })();

  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState<{
    booking_id: number;
    reply_by_text: string;
    emailed: boolean;
    link_token?: string;
  } | null>(null);
  const [settings, setSettings] = useState<any>(null);

  const [formData, setFormData] = useState({
    contact_name: "",
    email: "",
    contact_phone: "",
    event_name: "",
    event_type: "",
    country: "Nigeria",
    city: "",
    address: "",
    setup_date_part: "",
    setup_time_part: "",
    event_date_part: "",
    event_time_part: "",
    set_down_date_part: "",
    set_down_time_part: "",
    note_for_org: "",
  });

  useEffect(() => {
    if (cart.length === 0) {
      navigate(`/public/store/${storeIdentifier}`);
      return;
    }
    fetchSettings();
  }, []);

  const fetchSettings = async () => {
    try {
      const baseUrl =
        import.meta.env.VITE_API_URL || "http://localhost:8000/api";
      const res = await axios.get(
        `${baseUrl}/public/organizations/${storeIdentifier}/availability/`,
      );
      setSettings(res.data);
    } catch (e) {
      console.error(e);
    }
  };

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >,
  ) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const todayLocal = new Date(
    Date.now() - new Date().getTimezoneOffset() * 60000,
  )
    .toISOString()
    .slice(0, 10);

  const combineDateTime = (d: string, t: string) => (d && t ? `${d}T${t}` : "");
  const setupDateTime = combineDateTime(
    formData.setup_date_part,
    formData.setup_time_part,
  );
  // The event date is optional (not every hire is an event); a date with
  // no time means midday.
  const eventDateTime = formData.event_date_part
    ? combineDateTime(
        formData.event_date_part,
        formData.event_time_part || "12:00",
      )
    : "";
  const setDownDateTime = combineDateTime(
    formData.set_down_date_part,
    formData.set_down_time_part,
  );

  const dateErrors = {
    setup_date: checkBookingTime(settings, "Setup", toInstant(setupDateTime)),
    set_down_date:
      checkBookingTime(settings, "Set down", toInstant(setDownDateTime)) ||
      (setupDateTime && setDownDateTime && setDownDateTime <= setupDateTime
        ? "Set down must be after setup."
        : ""),
  };
  const eventError =
    eventDateTime &&
    setupDateTime &&
    setDownDateTime &&
    (eventDateTime < setupDateTime || eventDateTime > setDownDateTime)
      ? "The event date must be within the hire dates."
      : "";
  const notAccepting = settings && !settings.is_accepting_requests;
  // What's still needed, so a grey button always says why (S6).
  const missing = [
    !formData.contact_name.trim() && "your name",
    !formData.contact_phone.trim() && "a phone number",
    phoneProblem(formData.contact_phone) && "a real phone number",
    !setupDateTime && "when the hire starts",
    !setDownDateTime && "when it ends",
    (dateErrors.setup_date || dateErrors.set_down_date || eventError) &&
      "a fix to the dates (see the red note)",
  ].filter(Boolean) as string[];
  const isFormValid = missing.length === 0;
  const shopName =
    settings?.storefront_name || settings?.organization_name || "The business";
  const shortReply = replyBy(toInstant(setupDateTime), settings?.timezone);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFormValid || notAccepting || loading) return;
    setLoading(true);
    try {
      const baseUrl =
        import.meta.env.VITE_API_URL || "http://localhost:8000/api";

      const payload = {
        contact_name: formData.contact_name,
        email: formData.email,
        contact_phone: formData.contact_phone,
        event_name: formData.event_name,
        event_type: formData.event_type,
        country: formData.country,
        city: formData.city,
        address: formData.address,
        // Send real instants so the vendor reads them in its own time zone.
        setup_date: toISO(setupDateTime),
        set_down_date: toISO(setDownDateTime),
        event_date: eventDateTime ? toISO(eventDateTime) : null,
        note_for_org: formData.note_for_org.trim(),
        items: cart.map((item: any) => ({
          product_unit_id: item.unit.product_unit_id,
          quantity_booked: item.quantity,
        })),
      };

      const res = await axios.post(
        `${baseUrl}/public/organizations/${storeIdentifier}/booking-requests/`,
        payload,
      );
      sessionStorage.removeItem(`neoops-cart-${storeIdentifier}`);
      setSent(res.data);
    } catch (e: any) {
      console.error(e);
      const data = e.response?.data;
      const detail =
        data && typeof data === "object"
          ? Object.values(data).flat().filter(Boolean).join("\n")
          : "";
      alert(
        detail ||
          "Failed to submit booking request. Please check your details and try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  const currencySymbol: string | undefined = cart.find(
    (item: any) => item.product?.currency_symbol,
  )?.product?.currency_symbol;
  // Rate x quantity x hire length (setup to set down), as the server prices
  // the request (backend/inventory/pricing.py).
  const linePrice = (item: any) => {
    const unit = item.unit || item.product.units?.[0];
    const rate = Number(unit?.rental_price) || 0;
    const periods = hirePeriods(unit?.unit, setupDateTime, setDownDateTime);
    return {
      total: rate * item.quantity * periods,
      length: describePeriods(unit?.unit, periods),
    };
  };
  const totalAmount = cart.reduce(
    (acc: number, item: any) => acc + linePrice(item).total,
    0,
  );

  if (sent) {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-[var(--bg-surface)] rounded-2xl p-8 text-center shadow-xl border border-[var(--border-soft)]">
          <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6">
            <CheckCircle className="w-8 h-8 text-green-600" />
          </div>
          <h2 className="text-2xl font-bold text-[var(--text-main)] mb-2">
            Request sent
          </h2>
          <p className="text-[var(--text-muted)] mb-2">
            Your booking number is{" "}
            <strong className="text-[var(--text-main)]">
              #{sent.booking_id}
            </strong>
            .
          </p>
          <p className="text-[var(--text-muted)] mb-6">
            {shopName} will reply by {sent.reply_by_text}. You won't pay
            anything until they accept.{" "}
            {sent.emailed
              ? "We've emailed you a private link to follow your booking."
              : `${shopName} will contact you by phone or WhatsApp.`}
          </p>
          {sent.link_token && (
            <BookingLinkBox
              link={`${window.location.origin}/b/${sent.link_token}`}
            />
          )}
          <button
            onClick={() => navigate(`/public/store/${storeIdentifier}`)}
            className="w-full py-3 bg-brand-primary text-[var(--text-on-brand)] rounded-xl font-bold hover:opacity-90 transition-opacity"
          >
            Back to the store
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-app)] pb-12">
      <div className="sticky top-0 z-30 bg-[var(--bg-app)]/90 backdrop-blur-md border-b border-[var(--border-soft)]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <button
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-2 text-[var(--text-muted)] hover:text-[var(--text-main)] font-medium transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to rentals
          </button>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8">
        <div className="flex flex-col lg:flex-row gap-8">
          <div className="flex-1">
            <div className="bg-[var(--bg-surface)] rounded-2xl shadow-sm border border-[var(--border-soft)] p-6 sm:p-8">
              <h2 className="text-2xl font-bold text-[var(--text-main)] mb-6">
                Booking Details
              </h2>

              <form onSubmit={handleSubmit} className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      Full Name *
                    </label>
                    <input
                      required
                      type="text"
                      name="contact_name"
                      value={formData.contact_name}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)]"
                      placeholder="Ada Obi"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      Email{" "}
                      <span className="text-[var(--text-muted)] font-normal">
                        (optional, for updates)
                      </span>
                    </label>
                    <input
                      type="email"
                      name="email"
                      value={formData.email}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)]"
                      placeholder="ada@example.com"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      Phone Number *
                    </label>
                    <input
                      required
                      type="tel"
                      name="contact_phone"
                      value={formData.contact_phone}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)]"
                      placeholder="0801 234 5678"
                    />
                    {phoneProblem(formData.contact_phone) && (
                      <p className="mt-1 text-xs font-medium text-rose-600">
                        {phoneProblem(formData.contact_phone)}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      Event name{" "}
                      <span className="text-[var(--text-muted)] font-normal">
                        (optional)
                      </span>
                    </label>
                    <input
                      type="text"
                      name="event_name"
                      value={formData.event_name}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)]"
                      placeholder="e.g. Ada's wedding"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      What is it for?{" "}
                      <span className="text-[var(--text-muted)] font-normal">
                        (optional)
                      </span>
                    </label>
                    <select
                      name="event_type"
                      value={formData.event_type}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] appearance-none"
                    >
                      <option value="">Not an event / other hire</option>
                      <option value="corporate">Corporate Event</option>
                      <option value="wedding">Wedding</option>
                      <option value="party">Party / Social Gathering</option>
                      <option value="festival">Festival / Concert</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      Country *
                    </label>
                    <select
                      required
                      name="country"
                      value={formData.country}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] appearance-none"
                    >
                      <option value="Nigeria">Nigeria</option>
                      <option value="Ghana">Ghana</option>
                      <option value="Kenya">Kenya</option>
                      <option value="South Africa">South Africa</option>
                      <option value="Rwanda">Rwanda</option>
                      <option value="Uganda">Uganda</option>
                      <option value="Tanzania">Tanzania</option>
                      <option value="Cameroon">Cameroon</option>
                      <option value="Côte d'Ivoire">Côte d'Ivoire</option>
                      <option value="Senegal">Senegal</option>
                      <option value="Egypt">Egypt</option>
                      <option value="Morocco">Morocco</option>
                      <option value="Ethiopia">Ethiopia</option>
                      <option value="Zambia">Zambia</option>
                      <option value="Botswana">Botswana</option>
                      <option value="United Kingdom">United Kingdom</option>
                      <option value="Ireland">Ireland</option>
                      <option value="United States">United States</option>
                      <option value="Canada">Canada</option>
                      <option value="United Arab Emirates">
                        United Arab Emirates
                      </option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                      City{" "}
                      <span className="text-[var(--text-muted)] font-normal">
                        (optional)
                      </span>
                    </label>
                    <input
                      type="text"
                      name="city"
                      value={formData.city}
                      onChange={handleChange}
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)]"
                      placeholder="Lagos"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-[var(--text-main)] mb-1">
                    Delivery or event address (optional)
                  </label>
                  <input
                    type="text"
                    name="address"
                    value={formData.address}
                    onChange={handleChange}
                    className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)]"
                    placeholder="123 Main St..."
                  />
                </div>

                <div>
                  <OpeningHours availability={settings} />
                  {settings && openingStatus(settings) && (
                    <p className="text-xs text-[var(--text-muted)] mt-2 px-1">
                      Pick times in your own time zone (
                      {Intl.DateTimeFormat()
                        .resolvedOptions()
                        .timeZone.replace(/_/g, " ")}
                      ). Setup and set-down must fall within the opening hours
                      above.
                    </p>
                  )}
                </div>

                <div className="pt-5 border-t border-[var(--border-soft)] space-y-5">
                  <h3 className="text-base font-bold text-[var(--text-main)]">
                    Hire dates
                  </h3>

                  {/* Setup Date & Time */}
                  <div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[var(--text-main)] mb-1.5">
                          Hire starts (setup) date *
                        </label>
                        <input
                          required
                          type="date"
                          name="setup_date_part"
                          min={todayLocal}
                          value={formData.setup_date_part}
                          onChange={handleChange}
                          className={`w-full border rounded-xl p-3 outline-none text-[var(--text-main)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] text-sm ${
                            dateErrors.setup_date
                              ? "border-rose-400"
                              : "border-[var(--border-soft)]"
                          }`}
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[var(--text-main)] mb-1.5">
                          Start time *
                        </label>
                        <input
                          required
                          type="time"
                          name="setup_time_part"
                          value={formData.setup_time_part}
                          onChange={handleChange}
                          className={`w-full border rounded-xl p-3 outline-none text-[var(--text-main)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] text-sm ${
                            dateErrors.setup_date
                              ? "border-rose-400"
                              : "border-[var(--border-soft)]"
                          }`}
                        />
                      </div>
                    </div>
                    {dateErrors.setup_date && (
                      <p className="text-xs text-rose-600 mt-1.5">
                        {dateErrors.setup_date}
                      </p>
                    )}
                  </div>

                  {/* Event Date & Time */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-[var(--text-main)] mb-1.5">
                        Event date (optional)
                      </label>
                      <input
                        type="date"
                        name="event_date_part"
                        min={formData.setup_date_part || todayLocal}
                        value={formData.event_date_part}
                        onChange={handleChange}
                        className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-[var(--text-main)] mb-1.5">
                        Event time (optional)
                      </label>
                      <input
                        type="time"
                        name="event_time_part"
                        value={formData.event_time_part}
                        onChange={handleChange}
                        className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] text-sm"
                      />
                    </div>
                  </div>

                  {eventError && (
                    <p className="text-xs text-rose-600 -mt-3">{eventError}</p>
                  )}

                  {/* Set Down Date & Time */}
                  <div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[var(--text-main)] mb-1.5">
                          Hire ends (set down) date *
                        </label>
                        <input
                          required
                          type="date"
                          name="set_down_date_part"
                          min={formData.setup_date_part || todayLocal}
                          value={formData.set_down_date_part}
                          onChange={handleChange}
                          className={`w-full border rounded-xl p-3 outline-none text-[var(--text-main)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] text-sm ${
                            dateErrors.set_down_date
                              ? "border-rose-400"
                              : "border-[var(--border-soft)]"
                          }`}
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[var(--text-main)] mb-1.5">
                          End time *
                        </label>
                        <input
                          required
                          type="time"
                          name="set_down_time_part"
                          value={formData.set_down_time_part}
                          onChange={handleChange}
                          className={`w-full border rounded-xl p-3 outline-none text-[var(--text-main)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] text-sm ${
                            dateErrors.set_down_date
                              ? "border-rose-400"
                              : "border-[var(--border-soft)]"
                          }`}
                        />
                      </div>
                    </div>
                    {dateErrors.set_down_date && (
                      <p className="text-xs text-rose-600 mt-1.5">
                        {dateErrors.set_down_date}
                      </p>
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="note_for_org"
                    className="block text-sm font-medium text-[var(--text-main)] mb-1"
                  >
                    Note to the vendor{" "}
                    <span className="text-[var(--text-muted)] font-normal">
                      (optional)
                    </span>
                  </label>
                  <textarea
                    id="note_for_org"
                    name="note_for_org"
                    value={formData.note_for_org}
                    onChange={handleChange}
                    maxLength={1000}
                    rows={4}
                    className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-brand-primary focus:ring-1 focus:ring-brand-primary transition-all bg-[var(--bg-app)] resize-none"
                    placeholder="E.g. delivery instructions, venue access, colour preferences, or questions for the vendor…"
                  ></textarea>
                  <div className="flex justify-between mt-1 text-xs text-[var(--text-muted)]">
                    <span>The vendor sees this with your request.</span>
                    <span className="tabular-nums">
                      {formData.note_for_org.length}/1000
                    </span>
                  </div>
                </div>

                <div className="pt-6 border-t border-[var(--border-soft)] space-y-3">
                  {notAccepting ? (
                    <button
                      type="button"
                      disabled
                      className="w-full py-4 bg-brand-primary text-[var(--text-on-brand)] rounded-xl font-bold text-lg opacity-50 cursor-not-allowed"
                    >
                      Currently Not Accepting Requests
                    </button>
                  ) : (
                    <>
                      <p className="text-sm text-[var(--text-main)] bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl p-3">
                        {shopName} will reply{" "}
                        {shortReply ? `by ${shortReply}` : "within 24 hours"}.
                        You won't pay anything until they accept.
                      </p>
                      <button
                        type="submit"
                        disabled={loading || !isFormValid}
                        className="w-full py-4 bg-brand-primary text-[var(--text-on-brand)] rounded-xl font-bold text-lg hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed shadow-md hover:shadow-lg"
                      >
                        {loading ? "Sending request…" : "Send request"}
                      </button>
                      {!isFormValid && (
                        <p className="text-xs text-[var(--text-muted)] text-center">
                          Still needed: {missing.join(", ")}.
                        </p>
                      )}
                    </>
                  )}
                </div>
              </form>
            </div>
          </div>

          <div className="w-full lg:w-96">
            <div className="bg-[var(--bg-surface)] rounded-2xl shadow-sm border border-[var(--border-soft)] p-6 sticky top-24">
              <h3 className="text-lg font-bold text-[var(--text-main)] mb-4 flex items-center gap-2">
                <ShoppingBag className="w-5 h-5 text-brand-primary" />
                Order Summary
              </h3>

              <div className="space-y-4 mb-6">
                {cart.map((item: any) => {
                  const { total, length } = linePrice(item);
                  return (
                    <div
                      key={item.product.product_id}
                      className="flex justify-between items-start gap-4 pb-4 border-b border-[var(--border-soft)] last:border-0 last:pb-0"
                    >
                      <div>
                        <p className="font-medium text-[var(--text-main)] leading-snug">
                          {item.product.name}
                        </p>
                        <p className="text-sm text-[var(--text-muted)] mt-0.5">
                          Qty: {item.quantity}
                          {length && ` · ${length}`}
                        </p>
                      </div>
                      <p className="font-bold text-[var(--text-main)]">
                        {formatPrice(item.product, total)}
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="pt-4 border-t border-[var(--border-soft)]">
                <div className="flex justify-between items-center mb-2">
                  <span className="text-[var(--text-muted)]">Subtotal</span>
                  <span className="font-medium text-[var(--text-main)]">
                    {formatPrice(
                      { currency_symbol: currencySymbol },
                      totalAmount,
                    )}
                  </span>
                </div>
                <div className="flex justify-between items-center mb-4">
                  <span className="text-[var(--text-muted)]">
                    Estimated Tax (0%)
                  </span>
                  <span className="font-medium text-[var(--text-main)]">
                    {currencySymbol || ""}0
                  </span>
                </div>
                <div className="flex justify-between items-center pt-4 border-t border-[var(--border-soft)]">
                  <span className="font-bold text-[var(--text-main)]">
                    Total
                  </span>
                  <span className="font-black text-2xl text-[var(--text-link)]">
                    {formatPrice(
                      { currency_symbol: currencySymbol },
                      totalAmount,
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The customer's private booking link, to keep (fix list 10). */
function BookingLinkBox({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mb-6 text-left">
      <p className="text-sm font-bold text-[var(--text-main)] mb-1">
        Your booking link
      </p>
      <p className="text-xs text-[var(--text-muted)] mb-2">
        Keep it to follow, agree to or cancel your booking. Anyone with the link
        can see it, so don't share it.
      </p>
      <div className="flex gap-2">
        <input
          readOnly
          value={link}
          onFocus={(e) => e.target.select()}
          className="flex-1 min-w-0 border border-[var(--border-soft)] rounded-xl px-3 py-2 text-xs bg-[var(--bg-app)] text-[var(--text-main)]"
        />
        <button
          type="button"
          onClick={async () => {
            await copyText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          className="px-4 py-2 rounded-xl border border-[var(--border-soft)] text-sm font-bold text-[var(--text-main)] hover:border-brand-primary"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
