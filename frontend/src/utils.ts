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
