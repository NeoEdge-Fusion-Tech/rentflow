import React, { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { VendorService } from "../api";
import { phoneProblem } from "../utils/phone";

/**
 * Choose who was paid (a vendor, driver, loader...), or add a new one
 * without leaving the form (fix list 2). Inactive names are hidden, but an
 * expense that already has one keeps showing it.
 */
export function VendorPicker({
  vendors,
  value,
  onChange,
  onVendorCreated,
  required,
  placeholder = "Select a vendor...",
}: {
  vendors: any[];
  value: number | string | null;
  onChange: (vendorId: string) => void;
  onVendorCreated?: (vendor: any) => void;
  required?: boolean;
  placeholder?: string;
}) {
  const empty = {
    business_name: "",
    service: "",
    contact_phone: "",
  };
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const shown = vendors.filter(
    (v: any) =>
      v.status !== "inactive" || String(v.vendor_id) === String(value ?? ""),
  );
  const typed = form.business_name.trim().toLowerCase();
  const duplicate = typed
    ? vendors.find(
        (v: any) => (v.business_name || "").trim().toLowerCase() === typed,
      )
    : null;
  const phoneError = phoneProblem(form.contact_phone);

  const useExisting = (v: any) => {
    onChange(String(v.vendor_id));
    setForm(empty);
    setOpen(false);
  };

  const create = async (e: React.FormEvent) => {
    // The picker often sits inside another form: don't submit that one.
    e.preventDefault();
    e.stopPropagation();
    setError("");
    const payload = new FormData();
    Object.entries(form).forEach(([k, v]) => {
      const text = String(v).trim();
      if (text) payload.append(k, text);
    });
    try {
      setSaving(true);
      const res = await VendorService.create(payload);
      onVendorCreated?.(res.data);
      onChange(String(res.data.vendor_id));
      setForm(empty);
      setOpen(false);
    } catch (err: any) {
      const d = err.response?.data || {};
      setError(
        d.business_name?.[0] ||
          d.service?.[0] ||
          d.contact_email?.[0] ||
          d.contact_phone?.[0] ||
          d.error ||
          "Couldn't add the vendor.",
      );
    } finally {
      setSaving(false);
    }
  };

  const input =
    "w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl outline-none focus:border-brand-primary text-sm text-[var(--text-main)]";
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <select
          required={required}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 min-w-0 px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:border-brand-primary transition-all"
        >
          <option value="">{placeholder}</option>
          {shown.map((v: any) => (
            <option key={v.vendor_id} value={v.vendor_id}>
              {v.business_name}
              {v.service ? ` — ${v.service}` : ""}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="h-12 px-4 flex items-center gap-1.5 bg-brand-primary/10 text-brand-primary border border-brand-primary/20 rounded-xl font-bold text-sm hover:bg-brand-primary/20 transition-colors whitespace-nowrap"
        >
          <Plus className="w-4 h-4" /> New
        </button>
      </div>

      {open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          {/* A div, not a form: a form can't sit inside the page's form. */}
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-lg border border-[var(--border-soft)] shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Add someone you pay
              </h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-2 text-[var(--text-muted)] hover:bg-[var(--bg-app)] rounded-full"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3">
              <div>
                <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-1.5">
                  Name *
                </label>
                <input
                  autoFocus
                  value={form.business_name}
                  onChange={(e) =>
                    setForm({ ...form, business_name: e.target.value })
                  }
                  className={input}
                  placeholder="e.g. Bright Lights Ltd, or Musa (driver)"
                />
                {duplicate && (
                  <div className="mt-2 flex items-center justify-between gap-2 p-2 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700">
                    <span>
                      “{duplicate.business_name}” is already saved
                      {duplicate.status === "inactive" ? " (inactive)" : ""}.
                    </span>
                    <button
                      type="button"
                      onClick={() => useExisting(duplicate)}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold shrink-0"
                    >
                      Use this one
                    </button>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-1.5">
                  What they do (optional)
                </label>
                <input
                  value={form.service}
                  onChange={(e) =>
                    setForm({ ...form, service: e.target.value })
                  }
                  className={input}
                  placeholder="e.g. Lighting, Driver, Loader"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-1.5">
                  Phone (optional)
                </label>
                <input
                  type="tel"
                  value={form.contact_phone}
                  onChange={(e) =>
                    setForm({ ...form, contact_phone: e.target.value })
                  }
                  className={input}
                  placeholder="0801 234 5678"
                />
                {phoneError && (
                  <p className="mt-1 text-xs text-rose-600">{phoneError}</p>
                )}
              </div>
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              Saved under Vendors, where you can add more details later.
            </p>
            {error && (
              <p className="text-sm text-rose-600 dark:text-rose-400">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-4 py-2 text-sm font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={create}
                disabled={saving || !form.business_name.trim() || !!phoneError}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-bold rounded-xl bg-brand-primary text-white disabled:opacity-50"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                Add
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
