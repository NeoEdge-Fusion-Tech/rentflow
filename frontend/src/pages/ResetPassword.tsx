import React, { useState } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { AuthService } from "../api";
import { ThemeToggle } from "../components/ThemeToggle";
import {
  PasswordField,
  passwordProblem,
  firstError,
} from "../components/PasswordField";

export function ResetPassword() {
  const navigate = useNavigate();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const email = searchParams.get("email") || "";

  // The email's button fills the code in (issue 89).
  const [code, setCode] = useState(
    (searchParams.get("code") || "").replace(/\D/g, "").slice(0, 6),
  );
  const [newPassword, setNewPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(newPassword);
    if (problem) return setError(problem);
    setLoading(true);
    setError("");
    try {
      await AuthService.setPasswordReset({
        email,
        code,
        new_password: newPassword,
      });
      setSuccess("Password updated. Taking you to sign in...");
      setTimeout(
        () => navigate(`/login?email=${encodeURIComponent(email)}`),
        1500,
      );
    } catch (err: any) {
      setError(
        firstError(
          err.response?.data,
          "Couldn't reset the password. Check the code.",
        ),
      );
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setError("");
    try {
      await AuthService.triggerPasswordReset({ email });
      setCode("");
      setSuccess("We sent a new code. Check your email.");
    } catch (err: any) {
      setError(
        err.response?.status === 429
          ? "Too many tries. Wait a little and try again."
          : "Couldn't send a new code. Try again.",
      );
    } finally {
      setResending(false);
    }
  };

  if (!email) {
    return (
      <div className="min-h-screen flex bg-[var(--bg-app)] items-center justify-center p-6">
        <div className="max-w-md w-full bg-[var(--bg-surface)] p-8 rounded-2xl border border-[var(--border-soft)] text-center space-y-4">
          <h2 className="text-xl font-bold text-[var(--text-main)]">
            This reset link is missing your email
          </h2>
          <Link
            to="/forgot-password"
            className="inline-block font-bold text-brand-primary"
          >
            Start the reset again
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-[var(--bg-app)] items-center justify-center py-12 px-4 sm:px-6 lg:px-8 relative">
      <div className="absolute top-6 right-6 z-50">
        <ThemeToggle />
      </div>
      <div className="max-w-md w-full space-y-8 bg-[var(--bg-surface)] p-6 sm:p-10 rounded-2xl shadow-sm border border-[var(--border-soft)]">
        <div>
          <h2 className="mt-6 text-center text-3xl font-extrabold text-[var(--text-main)]">
            Choose a new password
          </h2>
          <p className="mt-2 text-center text-sm text-[var(--text-muted)]">
            {code.length === 6 ? "For " : "Enter the 6-digit code we sent to "}
            <span className="font-semibold text-[var(--text-main)] break-all">
              {email}
            </span>
          </p>
        </div>
        <form className="mt-8 space-y-6" onSubmit={handleSubmit}>
          {error && (
            <div className="text-rose-500 text-sm font-medium text-center bg-rose-500/10 py-2 px-3 rounded">
              {error}
            </div>
          )}
          {success && (
            <div className="text-emerald-500 text-sm font-medium text-center bg-emerald-500/10 py-2 px-3 rounded">
              {success}
            </div>
          )}

          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                Code from the email
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                className="appearance-none block w-full px-3 py-2.5 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl shadow-sm focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-lg text-center font-mono tracking-widest"
                placeholder="000000"
              />
              <button
                type="button"
                onClick={resend}
                disabled={resending}
                className="mt-2 text-xs font-bold text-brand-primary disabled:opacity-50"
              >
                {resending ? "Sending..." : "Send me a new code"}
              </button>
            </div>

            <PasswordField value={newPassword} onChange={setNewPassword} />
          </div>

          <button
            type="submit"
            disabled={
              loading || code.length !== 6 || !!passwordProblem(newPassword)
            }
            className="w-full flex justify-center py-2.5 px-4 text-sm font-bold rounded-xl transition-all disabled:opacity-50 shadow-lg bg-brand-primary text-brand-accent hover:opacity-90 active:scale-[0.98]"
          >
            {loading ? "Updating..." : "Set new password"}
          </button>
        </form>
      </div>
    </div>
  );
}
