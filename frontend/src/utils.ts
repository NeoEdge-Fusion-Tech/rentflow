import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * A datetime-local value ("2026-12-23T10:00") is wall-clock time in the
 * user's own zone. Send it as an instant ("2026-12-23T09:00:00.000Z" in
 * Lagos) so the server, which runs on UTC, doesn't read 10:00 as 10:00 UTC
 * and show it back an hour later.
 */
export function localToISO(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return isNaN(t) ? value : new Date(t).toISOString();
}

/* ---- Hire length pricing (mirrors backend/inventory/pricing.py) ---- */

const PERIOD_HOURS: Record<string, number> = {
  per_hour: 1,
  per_day: 24,
  per_week: 24 * 7,
  per_year: 24 * 365,
};
const PERIOD_NAMES: Record<string, [string, string]> = {
  per_hour: ["hour", "hours"],
  per_day: ["day", "days"],
  per_week: ["week", "weeks"],
  per_year: ["year", "years"],
};

/** Whole pricing periods from start to end, rounded up, at least 1.
 * 24 hours is 1 day; 24 hours 30 minutes is 2 days. "pcs" (or no unit) is a
 * flat price: 1. Dates are datetime-local strings or ISO instants. */
export function hirePeriods(
  priceUnit: string | null | undefined,
  start: string | null | undefined,
  end: string | null | undefined,
): number {
  const hours = PERIOD_HOURS[priceUnit || ""];
  if (!hours || !start || !end) return 1;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!(ms > 0)) return 1;
  const seconds = Math.max(0, ms / 1000 - 60); // a minute's grace
  return Math.max(1, Math.ceil(seconds / (hours * 3600)));
}

/** "7 days", "1 week"; "" for a flat price. */
export function describePeriods(
  priceUnit: string | null | undefined,
  periods: number,
): string {
  const names = PERIOD_NAMES[priceUnit || ""];
  if (!names) return "";
  return `${periods} ${periods === 1 ? names[0] : names[1]}`;
}

/** The message to show for a failed API call: the server's own reason when
 * it gave one ({ error }, { detail }, or the first field error). */
export function apiErrorMessage(e: any, fallback = "Something went wrong.") {
  const data = e?.response?.data;
  if (!data) return fallback;
  if (typeof data === "string") return data.length < 300 ? data : fallback;
  const first = (v: any): string | undefined =>
    Array.isArray(v) ? first(v[0]) : typeof v === "string" ? v : undefined;
  const direct =
    first(data.error) || first(data.detail) || first(data.non_field_errors);
  if (direct) return direct;
  for (const [key, value] of Object.entries(data)) {
    const text = first(value);
    if (text) return `${key.replace(/_/g, " ")}: ${text}`;
  }
  return fallback;
}

/** Event types, the same on the store form and in the app (issue 28). */
export const EVENT_TYPE_OPTIONS: [string, string][] = [
  ["", "Not an event / other hire"],
  ["corporate", "Corporate event"],
  ["wedding", "Wedding"],
  ["party", "Party / social gathering"],
  ["festival", "Festival / concert"],
  ["other", "Other"],
];

export const eventTypeLabel = (value?: string | null) =>
  EVENT_TYPE_OPTIONS.find(([v]) => v === (value || ""))?.[1] ||
  value ||
  "Not set";
