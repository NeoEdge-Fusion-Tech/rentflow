import React, { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Check, Copy, Link2, UserPlus } from "lucide-react";

// Names for the sign-up sources the backend stores (users/signup_source.py).
export const SOURCE_LABELS: Record<string, string> = {
  instagram: "Instagram",
  x: "X (Twitter)",
  whatsapp: "WhatsApp",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  youtube: "YouTube",
  telegram: "Telegram",
  google: "Google",
  email: "Email",
  direct: "Direct",
};
export const sourceLabel = (s?: string) =>
  !s ? "Not recorded" : SOURCE_LABELS[s] || s;

const LINK_SOURCES = [
  "instagram",
  "x",
  "whatsapp",
  "facebook",
  "linkedin",
  "tiktok",
];

const DAY = 864e5;
const startOfDay = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate());

type Org = { created_at: string; signup_source?: string };

/** New sign-ups: counts, a weekly chart and where they came from. */
export function SignupInsights({ orgs, shown }: { orgs: Org[]; shown: Org[] }) {
  const today = startOfDay(new Date()).getTime();
  const joined = (o: Org) => new Date(o.created_at).getTime();
  const count = (from: number, to = Infinity) =>
    orgs.filter((o) => joined(o) >= from && joined(o) < to).length;

  const last30 = count(today - 29 * DAY);
  const prev30 = count(today - 59 * DAY, today - 29 * DAY);
  const change =
    prev30 > 0 ? Math.round(((last30 - prev30) / prev30) * 100) : null;

  // Sign-ups per week, the last 12 weeks (weeks start on Monday).
  const weeks = useMemo(() => {
    const now = new Date(today);
    const monday = today - ((now.getDay() + 6) % 7) * DAY;
    return Array.from({ length: 12 }, (_, i) => {
      const start = monday - (11 - i) * 7 * DAY;
      const d = new Date(start);
      return {
        label: d.toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
        }),
        signups: orgs.filter(
          (o) => joined(o) >= start && joined(o) < start + 7 * DAY,
        ).length,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgs, today]);

  // Where the businesses on the list (as filtered) came from.
  const sources = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of shown)
      m.set(o.signup_source || "", (m.get(o.signup_source || "") || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [shown]);
  const maxSource = Math.max(1, ...sources.map((s) => s[1]));

  const [copied, setCopied] = useState("");
  const link = (s: string) => `${window.location.origin}/register?ref=${s}`;
  const copy = async (s: string) => {
    try {
      await navigator.clipboard.writeText(link(s));
      setCopied(s);
      setTimeout(() => setCopied(""), 1500);
    } catch {
      /* clipboard blocked: the link is shown to copy by hand */
    }
  };

  const card =
    "bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] shadow-sm";
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          ["Joined today", count(today)],
          ["Last 7 days", count(today - 6 * DAY)],
          ["Last 30 days", last30],
          [
            "This year",
            count(new Date(new Date().getFullYear(), 0, 1).getTime()),
          ],
        ].map(([label, value]) => (
          <div key={label as string} className={card}>
            <p className="text-xs font-medium text-[var(--text-muted)] flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5 text-brand-primary" />
              {label}
            </p>
            <p className="text-2xl font-bold text-[var(--text-main)] mt-1">
              {value}
            </p>
            {label === "Last 30 days" && (
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                {change == null
                  ? `${prev30} the 30 days before`
                  : `${
                      change >= 0 ? "+" : ""
                    }${change}% vs the 30 days before (${prev30})`}
              </p>
            )}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className={`${card} lg:col-span-2`}>
          <p className="text-sm font-bold text-[var(--text-main)] mb-3">
            New sign-ups per week
          </p>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={weeks}>
                <CartesianGrid vertical={false} stroke="var(--border-soft)" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: "var(--text-muted)" }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  width={28}
                  tick={{ fontSize: 11, fill: "var(--text-muted)" }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: "var(--bg-app)" }}
                  contentStyle={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-soft)",
                    borderRadius: 12,
                    fontSize: 12,
                  }}
                  formatter={(v) => [v, "Sign-ups"]}
                  labelFormatter={(l) => `Week of ${l}`}
                />
                <Bar
                  dataKey="signups"
                  fill="var(--brand-primary, #6366f1)"
                  radius={[6, 6, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className={card}>
          <p className="text-sm font-bold text-[var(--text-main)]">
            Where they came from
          </p>
          <p className="text-xs text-[var(--text-muted)] mb-3">
            The {shown.length} businesses listed below
          </p>
          <div className="space-y-2">
            {sources.map(([s, n]) => (
              <div key={s || "none"}>
                <div className="flex justify-between text-xs">
                  <span className="text-[var(--text-main)] font-medium">
                    {sourceLabel(s)}
                  </span>
                  <span className="text-[var(--text-muted)]">{n}</span>
                </div>
                <div className="h-1.5 rounded-full bg-[var(--bg-app)] mt-1">
                  <div
                    className="h-1.5 rounded-full bg-brand-primary"
                    style={{ width: `${(n / maxSource) * 100}%` }}
                  />
                </div>
              </div>
            ))}
            {sources.length === 0 && (
              <p className="text-xs text-[var(--text-muted)]">No businesses.</p>
            )}
          </div>
          <p className="text-[11px] text-[var(--text-muted)] mt-3">
            "Not recorded" are businesses that joined before sources were
            tracked.
          </p>
        </div>
      </div>

      <div className={card}>
        <p className="text-sm font-bold text-[var(--text-main)] flex items-center gap-1.5">
          <Link2 className="w-4 h-4 text-brand-primary" /> Sign-up links
        </p>
        <p className="text-xs text-[var(--text-muted)] mb-3">
          Share these so each sign-up is counted against where it came from. Any
          tag works: add <code>?ref=name</code> to any page link, e.g.{" "}
          <code>?ref=partner-fair</code>.
        </p>
        <div className="flex flex-wrap gap-2">
          {LINK_SOURCES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => copy(s)}
              title={link(s)}
              className="flex items-center gap-1.5 px-3 h-9 rounded-xl border border-[var(--border-soft)] text-xs font-bold text-[var(--text-main)] hover:bg-[var(--bg-app)]"
            >
              {copied === s ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              )}
              {copied === s ? "Copied" : SOURCE_LABELS[s]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
