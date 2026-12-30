import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

export const MIN_PASSWORD = 8;

/** Plain-language check matching the server's rule (issue 90). */
export function passwordProblem(value: string): string | null {
  if (value.length < MIN_PASSWORD)
    return `Use at least ${MIN_PASSWORD} characters.`;
  if (/^\d+$/.test(value)) return "Use letters as well as numbers.";
  return null;
}

/** Password input with a show/hide button and the rule underneath. */
export function PasswordField({
  value,
  onChange,
  label = "New password",
  autoComplete = "new-password",
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  autoComplete?: string;
}) {
  const [show, setShow] = useState(false);
  const problem = value ? passwordProblem(value) : null;
  return (
    <div>
      <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
        {label}
      </label>
      <div className="relative">
        <input
          type={show ? "text" : "password"}
          required
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="appearance-none block w-full pl-3 pr-11 py-2.5 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl shadow-sm focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-sm"
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[var(--text-muted)] hover:text-[var(--text-main)]"
          aria-label={show ? "Hide password" : "Show password"}
        >
          {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
      <p
        className={`mt-1 text-xs ${
          problem ? "text-rose-500" : "text-[var(--text-muted)]"
        }`}
      >
        {problem || `At least ${MIN_PASSWORD} characters, not only numbers.`}
      </p>
    </div>
  );
}

/** First field error from a DRF response, in plain words. */
export function firstError(data: any, fallback: string): string {
  if (!data) return fallback;
  if (typeof data.error === "string") return data.error;
  for (const key of ["new_password", "password", "code", "token", "email"]) {
    const v = data[key];
    if (Array.isArray(v) && v[0]) return String(v[0]);
    if (typeof v === "string") return v;
  }
  return fallback;
}
