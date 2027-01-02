import React, { useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { SuperAdminService, UserService } from "../../api";
import { useNotification } from "../../context/NotificationContext";

/** Put a business on a plan by hand (a deal, a trial), without a payment. */
export function ManageTierModal({
  orgId,
  orgName,
  current,
  currentEnd,
  onClose,
  onSaved,
}: {
  orgId: number | string;
  orgName: string;
  current?: string;
  currentEnd?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { showNotification } = useNotification();
  const [plans, setPlans] = useState<any[]>([]);
  const [plan, setPlan] = useState(current || "");
  const [until, setUntil] = useState(currentEnd ? currentEnd.slice(0, 10) : "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    UserService.getSubscriptionPlans()
      .then((res) => {
        const list = (res.data.results || res.data).filter(
          (p: any) => p.is_active !== false,
        );
        setPlans(list);
        if (!current && list[0]) setPlan(list[0].name);
      })
      .catch(() => showNotification("Couldn't load the plans.", "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chosen = plans.find((p) => p.name.toLowerCase() === plan.toLowerCase());
  const save = async () => {
    setSaving(true);
    try {
      await SuperAdminService.setOrganizationPlan(orgId, {
        plan,
        until: chosen?.is_free ? "" : until,
      });
      showNotification(`${orgName} is now on ${plan}.`, "success");
      onSaved();
      onClose();
    } catch (e: any) {
      showNotification(
        e.response?.data?.error || "Couldn't change the plan.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const field =
    "w-full h-11 px-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div className="w-full max-w-md bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[var(--text-main)]">
            Change plan
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-app)]"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-sm text-[var(--text-muted)]">
          {orgName} is on <b>{current || "Free"}</b>. The change takes effect
          straight away, with no payment taken.
        </p>
        <div>
          <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-2">
            Plan
          </label>
          <select
            value={plan}
            onChange={(e) => setPlan(e.target.value)}
            className={field}
          >
            {plans.map((p) => (
              <option key={p.id ?? p.name} value={p.name}>
                {p.name}
                {p.is_free ? " (free)" : ` · ${p.price}/${p.billing_cycle}`}
              </option>
            ))}
          </select>
        </div>
        {!chosen?.is_free && (
          <div>
            <label className="block text-xs font-bold text-[var(--text-muted)] uppercase mb-2">
              Ends on (optional)
            </label>
            <input
              type="date"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
              className={field}
            />
            <p className="text-xs text-[var(--text-muted)] mt-1">
              Leave empty for no end date.
            </p>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-bold rounded-xl border border-[var(--border-soft)] text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !plan}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-bold rounded-xl bg-brand-primary text-white disabled:opacity-50"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Save plan
          </button>
        </div>
      </div>
    </div>
  );
}
