import { useEffect, useState } from "react";
import { Building2, Clock, UserRound, UserPlus } from "lucide-react";
import { PayablesService, VendorService } from "../../api";
import { cn } from "@/src/utils";
import type { Creditor, FundingSource } from "../../types";

/** Turn an API error into one readable line. */
export function apiError(err: any, fallback = "Something went wrong") {
  const data = err?.response?.data;
  if (!data) return err?.message || fallback;
  if (typeof data === "string") return data;
  if (data.error) return String(data.error);
  if (data.detail) return String(data.detail);
  const first = Object.values(data)[0];
  if (Array.isArray(first)) return String(first[0]);
  if (first) return String(first);
  return fallback;
}

export interface FundingValue {
  funding_source: FundingSource;
  creditor: number | null;
}

interface Props {
  value: FundingValue;
  onChange: (next: FundingValue) => void;
  /** The expense's own vendor, if it has one: on credit, it is the one owed. */
  vendorId?: number | null;
  vendorName?: string | null;
  /** Repaid in part: who is owed can no longer change. */
  locked?: boolean;
}

const OPTIONS: {
  key: FundingSource;
  label: string;
  hint: string;
  icon: any;
}[] = [
  {
    key: "company",
    label: "Company funds",
    hint: "Paid from company money. Nothing is owed.",
    icon: Building2,
  },
  {
    key: "paid_by_other",
    label: "Someone else paid",
    hint: "A team member or outside person paid. The company owes them.",
    icon: UserRound,
  },
  {
    key: "on_credit",
    label: "Not yet paid",
    hint: "Bought on credit. The company owes the vendor.",
    icon: Clock,
  },
];

/**
 * "Paid with" for an expense: company money, someone else's money (who?),
 * or on credit from a vendor. Members and vendors become creditors on the
 * fly; a new outside person can be added inline.
 */
export function FundingPicker({
  value,
  onChange,
  vendorId,
  vendorName,
  locked,
}: Props) {
  const [members, setMembers] = useState<{ id: number; name: string }[]>([]);
  const [creditors, setCreditors] = useState<Creditor[]>([]);
  const [vendors, setVendors] = useState<{ id: number; name: string }[]>([]);
  const [adding, setAdding] = useState(false);
  // "Someone else paid": a team member, or a person not on the team.
  const [who, setWho] = useState<"team" | "outside">("team");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (value.funding_source === "company") return;
    PayablesService.members()
      .then((r) => setMembers(r.data))
      .catch(() => {});
    PayablesService.creditorChoices()
      .then((r) => setCreditors(r.data))
      .catch(() => {});
    if (value.funding_source === "on_credit" && !vendorId) {
      VendorService.getAll()
        .then((r) =>
          setVendors(
            (r.data.results || r.data).map((v: any) => ({
              id: v.vendor_id,
              name: v.business_name,
            })),
          ),
        )
        .catch(() => {});
    }
  }, [value.funding_source, vendorId]);

  const memberCreditor = (userId: number) =>
    creditors.find((c) => c.kind === "member" && c.user === userId);
  const others = creditors.filter((c) => c.kind === "other");

  const ensure = async (data: any) => {
    setBusy(true);
    setError(null);
    try {
      const res = await PayablesService.ensureCreditor(data);
      const c: Creditor = res.data;
      setCreditors((prev) =>
        prev.some((p) => p.creditor_id === c.creditor_id) ? prev : [...prev, c],
      );
      onChange({ ...value, creditor: c.creditor_id });
      return c;
    } catch (err) {
      setError(apiError(err, "Couldn't save that person"));
      return null;
    } finally {
      setBusy(false);
    }
  };

  // The select's value: "m:<user id>" for members, "c:<creditor id>" for others.
  const selected = (() => {
    const c = creditors.find((x) => x.creditor_id === value.creditor);
    if (!c) return "";
    return c.kind === "member" && c.user ? `m:${c.user}` : `c:${c.creditor_id}`;
  })();

  const currentWho: "team" | "outside" = selected.startsWith("c:")
    ? "outside"
    : "team";
  useEffect(() => {
    if (value.creditor && selected) setWho(currentWho);
  }, [value.creditor, selected]);

  const pickPerson = async (key: string) => {
    if (key === "add") {
      setAdding(true);
      return;
    }
    if (!key) return onChange({ ...value, creditor: null });
    const [type, raw] = key.split(":");
    const id = parseInt(raw);
    if (type === "c") return onChange({ ...value, creditor: id });
    const existing = memberCreditor(id);
    if (existing) return onChange({ ...value, creditor: existing.creditor_id });
    await ensure({ user: id });
  };

  const addPerson = async () => {
    if (!newName.trim()) return;
    const c = await ensure({ name: newName.trim(), phone: newPhone.trim() });
    if (c) {
      setAdding(false);
      setNewName("");
      setNewPhone("");
    }
  };

  const field =
    "w-full h-11 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";

  return (
    <div className="space-y-3">
      <label className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
        Paid with
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {OPTIONS.map((o) => {
          const Icon = o.icon;
          const active = value.funding_source === o.key;
          return (
            <button
              key={o.key}
              type="button"
              disabled={locked && !active}
              title={o.hint}
              onClick={() =>
                onChange({
                  funding_source: o.key,
                  creditor:
                    o.key === value.funding_source ? value.creditor : null,
                })
              }
              className={cn(
                "flex items-center gap-2 px-3 py-2.5 rounded-xl border-2 text-left text-sm font-bold transition-colors disabled:opacity-40",
                active
                  ? "border-brand-primary bg-brand-primary/5 text-[var(--text-main)]"
                  : "border-[var(--border-soft)] text-[var(--text-muted)] hover:border-brand-primary/40",
              )}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {o.label}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        {OPTIONS.find((o) => o.key === value.funding_source)?.hint}
        {locked &&
          " Part of this has been repaid, so who is owed can't change."}
      </p>

      {value.funding_source === "paid_by_other" && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]">
            {(
              [
                ["team", "Team member", UserRound],
                ["outside", "Not on the team", UserPlus],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                disabled={locked}
                onClick={() => {
                  setWho(key);
                  setAdding(key === "outside" && others.length === 0);
                  if (key !== currentWho)
                    onChange({ ...value, creditor: null });
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 h-9 rounded-lg text-xs font-bold transition-colors disabled:opacity-50",
                  who === key
                    ? "bg-[var(--bg-surface)] text-[var(--text-main)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                )}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}
          </div>

          {who === "team" && (
            <select
              value={selected.startsWith("m:") ? selected : ""}
              disabled={busy || locked}
              onChange={(e) => pickPerson(e.target.value)}
              className={cn(field, "cursor-pointer")}
            >
              <option value="">Which team member paid?</option>
              {members.map((m) => (
                <option key={m.id} value={`m:${m.id}`}>
                  {m.name}
                </option>
              ))}
            </select>
          )}

          {who === "outside" && !adding && (
            <div className="flex gap-2">
              <select
                value={selected.startsWith("c:") ? selected : ""}
                disabled={busy || locked}
                onChange={(e) => pickPerson(e.target.value)}
                className={cn(field, "cursor-pointer flex-1")}
              >
                <option value="">Choose someone added before</option>
                {others.map((c) => (
                  <option key={c.creditor_id} value={`c:${c.creditor_id}`}>
                    {c.display_name}
                  </option>
                ))}
              </select>
              {!locked && (
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="px-3 h-11 rounded-xl border border-[var(--border-soft)] text-xs font-bold text-brand-primary shrink-0"
                >
                  + New name
                </button>
              )}
            </div>
          )}

          {who === "outside" && adding && (
            <div className="p-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] space-y-2">
              <p className="text-xs text-[var(--text-muted)]">
                Just their name. They won't be added to your team or get a
                login.
              </p>
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addPerson();
                  }
                }}
                placeholder="Name of the person who paid"
                className={field}
              />
              <input
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="Phone (optional)"
                className={field}
              />
              <div className="flex gap-2 justify-end">
                {others.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAdding(false)}
                    className="px-3 py-2 text-xs font-bold text-[var(--text-muted)]"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !newName.trim()}
                  onClick={addPerson}
                  className="px-3 py-2 text-xs font-black uppercase rounded-lg bg-brand-primary text-brand-accent disabled:opacity-50"
                >
                  Use this name
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {value.funding_source === "on_credit" &&
        (vendorId ? (
          <p className="text-sm text-[var(--text-main)]">
            Owed to{" "}
            <span className="font-bold">{vendorName || "the vendor"}</span>
          </p>
        ) : (
          <select
            value={
              creditors.find((c) => c.creditor_id === value.creditor)?.vendor ??
              ""
            }
            disabled={busy || locked}
            onChange={(e) =>
              e.target.value
                ? ensure({ vendor: parseInt(e.target.value) })
                : onChange({ ...value, creditor: null })
            }
            className={cn(field, "cursor-pointer")}
          >
            <option value="">Which vendor is owed?</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        ))}

      {error && <p className="text-xs font-bold text-rose-500">{error}</p>}
    </div>
  );
}

/** Small status chip for an expense row. */
export function FundingBadge({
  expense,
  currencySymbol,
  onPay,
}: {
  expense: any;
  currencySymbol: string;
  /** Makes an approved debt clickable: opens its payments. */
  onPay?: () => void;
}) {
  if (!expense?.funding_source || expense.funding_source === "company")
    return null;
  const status = expense.claim_status;
  const money = (v: string | number) =>
    `${currencySymbol}${Number(v || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  let text: string;
  let tone: string;
  if (status === "pending") {
    text = `Claim by ${expense.creditor_name}: awaiting approval`;
    tone = "bg-amber-500/10 text-amber-700";
  } else if (status === "rejected") {
    text = `Claim rejected${
      expense.review_note ? `: ${expense.review_note}` : ""
    }`;
    tone = "bg-rose-500/10 text-rose-600";
  } else if (Number(expense.amount_outstanding) > 0) {
    text = `Owed to ${expense.creditor_name}: ${money(
      expense.amount_outstanding,
    )}`;
    tone = "bg-brand-primary/10 text-brand-primary";
  } else {
    text = `Repaid to ${expense.creditor_name}`;
    tone = "bg-emerald-500/10 text-emerald-600";
  }
  const cls = cn(
    "inline-block px-2 py-0.5 rounded-md text-[10px] font-bold tracking-wide",
    tone,
  );
  if (onPay && status === "approved") {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onPay();
        }}
        className={cn(cls, "hover:ring-1 hover:ring-current")}
        title="See payments and pay back"
      >
        {text}
        {Number(expense.amount_outstanding) > 0 ? " · Pay back" : " · View"}
      </button>
    );
  }
  return <span className={cls}>{text}</span>;
}
