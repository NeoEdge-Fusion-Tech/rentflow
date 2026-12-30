import React, { useState } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { AuthService } from "../api";
import { ThemeToggle } from "../components/ThemeToggle";
import {
  PasswordField,
  passwordProblem,
  firstError,
} from "../components/PasswordField";

/** A new team member chooses their password from the invite email (issue 87). */
export function SetPassword() {
  const navigate = useNavigate();
  const params = new URLSearchParams(useLocation().search);
  const uid = params.get("uid") || "";
  const token = params.get("token") || "";
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(password);
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    try {
      const res = await AuthService.acceptInvite({
        uid,
        token,
        new_password: password,
      });
      setDone("Password set. Taking you to sign in...");
      const email = res.data?.email || "";
      setTimeout(
        () =>
          navigate(
            `/login${email ? `?email=${encodeURIComponent(email)}` : ""}`,
          ),
        1500,
      );
    } catch (err: any) {
      setError(firstError(err.response?.data, "Couldn't set the password."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex bg-[var(--bg-app)] items-center justify-center py-12 px-4 relative">
      <div className="absolute top-6 right-6 z-50">
        <ThemeToggle />
      </div>
      <div className="max-w-md w-full space-y-6 bg-[var(--bg-surface)] p-6 sm:p-10 rounded-2xl shadow-sm border border-[var(--border-soft)]">
        <div className="text-center">
          <h2 className="mt-4 text-3xl font-extrabold text-[var(--text-main)]">
            Welcome to NeoOps
          </h2>
          <p className="mt-2 text-sm text-[var(--text-muted)]">
            Choose a password to finish setting up your account.
          </p>
        </div>
        {!uid || !token ? (
          <p className="text-sm text-center text-rose-500">
            This link is incomplete. Open it again from your invite email, or{" "}
            <Link to="/forgot-password" className="font-bold underline">
              reset your password
            </Link>
            .
          </p>
        ) : (
          <form className="space-y-5" onSubmit={submit}>
            {error && (
              <div className="text-rose-500 text-sm font-medium text-center bg-rose-500/10 py-2 px-3 rounded">
                {error}
              </div>
            )}
            {done && (
              <div className="text-emerald-500 text-sm font-medium text-center bg-emerald-500/10 py-2 px-3 rounded">
                {done}
              </div>
            )}
            <PasswordField value={password} onChange={setPassword} />
            <button
              type="submit"
              disabled={busy || !!passwordProblem(password)}
              className="w-full py-2.5 px-4 text-sm font-bold rounded-xl disabled:opacity-50 shadow-lg bg-brand-primary text-brand-accent hover:opacity-90"
            >
              {busy ? "Saving..." : "Set password"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
