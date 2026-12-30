import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

/**
 * Loading screens (developer pack, 3-loading-screens):
 *   0s     grey placeholders shaped like the page (never "0" or "No bookings")
 *   1.5s   a small brand spinner: "Getting your bookings…"
 *   8s     "Still loading your bookings. Nothing is lost…"
 *   20s    "This is slower than usual" + Try again
 *   failed say so + Try again (the spinner stops)
 * Coming back to a page shows the last list at once, with its age.
 */

export type LoadPhase = "placeholder" | "spinner" | "slow" | "very_slow";

export function useLoadPhase(loading: boolean): LoadPhase {
  const [phase, setPhase] = useState<LoadPhase>("placeholder");
  useEffect(() => {
    if (!loading) {
      setPhase("placeholder");
      return;
    }
    setPhase("placeholder");
    const timers = [
      setTimeout(() => setPhase("spinner"), 1500),
      setTimeout(() => setPhase("slow"), 8000),
      setTimeout(() => setPhase("very_slow"), 20000),
    ];
    return () => timers.forEach(clearTimeout);
  }, [loading]);
  return phase;
}

const TIPS = [
  "Tip: search by client, product or invoice number.",
  "Tip: the Today row on the Dashboard shows what goes out and comes back.",
  "Tip: tap a booking to record a payment or check items out.",
  "Tip: store requests wait in the Requests tab until you accept them.",
];

export function Spinner({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block rounded-full border-2 border-[var(--border-soft)] border-t-brand-primary animate-spin motion-reduce:animate-none ${className}`}
    />
  );
}

/** Placeholders, then the spinner and messages, for a list that is loading. */
export function ListLoading({
  what,
  rows = 4,
  onRetry,
  rowClassName = "h-24",
}: {
  what: string;
  rows?: number;
  onRetry?: () => void;
  rowClassName?: string;
}) {
  const phase = useLoadPhase(true);
  const [tip, setTip] = useState(0);
  useEffect(() => {
    if (phase === "placeholder") return;
    const t = setInterval(() => setTip((i) => (i + 1) % TIPS.length), 6000);
    return () => clearInterval(t);
  }, [phase]);
  return (
    <div aria-busy="true">
      {/* Announced once to screen readers. */}
      <p className="sr-only" role="status">
        Loading your {what}
      </p>
      {phase !== "placeholder" && (
        <div className="mb-4 flex items-start gap-3 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl p-4">
          <Spinner className="w-5 h-5 mt-0.5 shrink-0" />
          <div className="text-sm">
            {phase === "spinner" && (
              <p className="font-semibold text-[var(--text-main)]">
                Getting your {what}. This can take a few seconds.
              </p>
            )}
            {phase === "slow" && (
              <p className="font-semibold text-[var(--text-main)]">
                Still loading your {what}. Nothing is lost. This list is just
                taking longer to arrive.
              </p>
            )}
            {phase === "very_slow" && (
              <p className="font-semibold text-[var(--text-main)]">
                This is slower than usual.
              </p>
            )}
            {phase !== "very_slow" && (
              <p className="text-[var(--text-muted)] mt-0.5">{TIPS[tip]}</p>
            )}
            {phase === "very_slow" && onRetry && (
              <button
                onClick={onRetry}
                className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-primary text-[var(--text-on-brand)] text-xs font-bold"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Try again
              </button>
            )}
          </div>
        </div>
      )}
      <div className="space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className={`rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)] p-5 ${rowClassName}`}
          >
            <div className="h-3 w-1/4 rounded bg-[var(--bg-app)] animate-pulse motion-reduce:animate-none" />
            <div className="h-4 w-1/2 rounded bg-[var(--bg-app)] mt-3 animate-pulse motion-reduce:animate-none" />
            <div className="h-3 w-1/3 rounded bg-[var(--bg-app)] mt-3 animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function LoadFailed({
  what,
  onRetry,
}: {
  what: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="bg-[var(--bg-surface)] p-8 text-center rounded-2xl border border-[var(--border-soft)]"
    >
      <p className="font-semibold text-[var(--text-main)]">
        We couldn't load your {what}.
      </p>
      <p className="text-sm text-[var(--text-muted)] mt-1">
        Nothing is lost. Check your connection and try again.
      </p>
      <button
        onClick={onRetry}
        className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-primary text-[var(--text-on-brand)] text-sm font-bold"
      >
        <RefreshCw className="w-4 h-4" /> Try again
      </button>
    </div>
  );
}

/** "Updated 3 min ago · updating…" for a list shown from the cache. */
export function CacheAge({
  savedAt,
  refreshing,
}: {
  savedAt: number | null;
  refreshing: boolean;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);
  if (!savedAt) return null;
  const mins = Math.round((Date.now() - savedAt) / 60000);
  const age =
    mins < 1 ? "just now" : mins === 1 ? "1 min ago" : `${mins} min ago`;
  return (
    <p
      className="text-xs text-[var(--text-muted)] flex items-center gap-1.5"
      role="status"
    >
      {refreshing && <Spinner className="w-3 h-3" />}
      Updated {age}
      {refreshing ? " · updating…" : ""}
    </p>
  );
}

// ---- "Coming back" cache ---------------------------------------------------
// sessionStorage, one per user and company, cleared on sign-out.

const PREFIX = "neoops-page:";

function who(): string {
  const token =
    localStorage.getItem("token") || sessionStorage.getItem("token");
  if (!token) return "";
  try {
    const payload = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    const org = sessionStorage.getItem("neoops-org") || "";
    return `${payload.user_id || ""}:${org}`;
  } catch {
    return "";
  }
}

export function readPageCache<T>(
  name: string,
): { data: T; savedAt: number } | null {
  const id = who();
  if (!id) return null;
  try {
    const raw = sessionStorage.getItem(`${PREFIX}${id}:${name}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writePageCache(name: string, data: unknown) {
  const id = who();
  if (!id) return;
  try {
    sessionStorage.setItem(
      `${PREFIX}${id}:${name}`,
      JSON.stringify({ data, savedAt: Date.now() }),
    );
  } catch {
    // Full storage: the page just loads normally next time.
  }
}

export function clearPageCache() {
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const key = sessionStorage.key(i);
    if (key && key.startsWith(PREFIX)) sessionStorage.removeItem(key);
  }
}

/** Remember which company the cache belongs to (set after getMe). */
export function setCacheOrg(orgId: number | string | null | undefined) {
  const next = String(orgId ?? "");
  if (sessionStorage.getItem("neoops-org") !== next) {
    clearPageCache();
    sessionStorage.setItem("neoops-org", next);
  }
}

/** Keeps only the newest reply when requests overlap (tabs, filters). */
export function useLatestRequest() {
  const ref = useRef<AbortController | null>(null);
  return () => {
    ref.current?.abort();
    const controller = new AbortController();
    ref.current = controller;
    return controller;
  };
}
