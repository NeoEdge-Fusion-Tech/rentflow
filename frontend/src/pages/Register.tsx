import React, { useState, useEffect } from "react";
import { signupSourceFields } from "../utils/signupSource";
import { firstError, passwordProblem } from "../components/PasswordField";
import { useNavigate } from "react-router-dom";
import { Eye, EyeOff } from "lucide-react";
import { AuthService, CurrencyService } from "../api";
import { ThemeToggle } from "../components/ThemeToggle";

export function Register() {
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    company_name: "",
    full_name: "",
    email: "",
    password: "",
    currency_id: "",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [currencies, setCurrencies] = useState<any[]>([]);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    const fetchCurrencies = async () => {
      try {
        const res = await CurrencyService.getAll();
        setCurrencies(res.data.results || res.data);
      } catch (err) {
        console.error("Failed to fetch currencies", err);
      }
    };
    fetchCurrencies();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(formData.password);
    if (problem) return setError(problem);
    setLoading(true);
    setError("");
    try {
      const res = await AuthService.register({
        ...formData,
        ...signupSourceFields(),
      });
      const failed = res?.data?.code_sent === false;
      navigate(
        `/verify-email?email=${encodeURIComponent(formData.email)}${
          failed ? "&sent=0" : ""
        }`,
      );
    } catch (err: any) {
      setError(
        firstError(
          err.response?.data,
          "Registration failed. Please try again.",
        ),
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex bg-[var(--bg-app)] relative">
      <div className="absolute top-6 left-6 z-50">
        <ThemeToggle />
      </div>

      <div className="flex-1 flex flex-col justify-center px-4 sm:px-6 lg:px-20 xl:px-24">
        <div className="mx-auto w-full max-w-sm">
          <h2 className="mt-6 text-3xl font-extrabold text-[var(--text-main)]">
            Create an account
          </h2>
          <p className="mt-2 text-sm text-[var(--text-muted)] flex items-center gap-1.5">
            Or
            <button
              onClick={() => navigate("/login")}
              className="font-bold text-[var(--text-link)] hover:text-[var(--text-link-hover)] transition-colors underline underline-offset-4 decoration-2 decoration-[var(--text-link)]/40 hover:decoration-[var(--text-link)]"
            >
              sign in to your account
            </button>
          </p>

          <div className="mt-8">
            <form className="space-y-5" onSubmit={handleSubmit}>
              {error && (
                <div className="mb-4 bg-rose-500/10 border border-rose-500/20 text-rose-500 px-4 py-3 rounded-xl text-sm font-medium">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)]">
                  Company Name
                </label>
                <input
                  type="text"
                  value={formData.company_name}
                  onChange={(e) =>
                    setFormData({ ...formData, company_name: e.target.value })
                  }
                  required
                  className="mt-1 appearance-none block w-full px-3 py-2.5 border border-[var(--border-soft)] bg-[var(--bg-surface)] text-[var(--text-main)] rounded-xl shadow-sm placeholder-[var(--text-muted)] focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-sm"
                  placeholder="Acme Rentals"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)]">
                  Full Name
                </label>
                <input
                  type="text"
                  value={formData.full_name}
                  onChange={(e) =>
                    setFormData({ ...formData, full_name: e.target.value })
                  }
                  required
                  className="mt-1 appearance-none block w-full px-3 py-2.5 border border-[var(--border-soft)] bg-[var(--bg-surface)] text-[var(--text-main)] rounded-xl shadow-sm placeholder-[var(--text-muted)] focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-sm"
                  placeholder="John Doe"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)]">
                  Email address
                </label>
                <input
                  type="email"
                  value={formData.email}
                  onChange={(e) =>
                    setFormData({ ...formData, email: e.target.value })
                  }
                  required
                  className="mt-1 appearance-none block w-full px-3 py-2.5 border border-[var(--border-soft)] bg-[var(--bg-surface)] text-[var(--text-main)] rounded-xl shadow-sm placeholder-[var(--text-muted)] focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-sm"
                  placeholder="you@example.com"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)]">
                  Currency
                </label>
                <select
                  value={formData.currency_id}
                  onChange={(e) =>
                    setFormData({ ...formData, currency_id: e.target.value })
                  }
                  className="mt-1 appearance-none block w-full px-3 py-2.5 border border-[var(--border-soft)] rounded-xl shadow-sm bg-[var(--bg-surface)] text-[var(--text-main)] focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-sm"
                >
                  <option
                    value=""
                    className="bg-[var(--bg-surface)] text-[var(--text-main)]"
                  >
                    Select a currency
                  </option>
                  {currencies.map((c) => (
                    <option
                      key={c.id}
                      value={c.id}
                      className="bg-[var(--bg-surface)] text-[var(--text-main)]"
                    >
                      {c.name} ({c.symbol})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)]">
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={formData.password}
                    onChange={(e) =>
                      setFormData({ ...formData, password: e.target.value })
                    }
                    required
                    className="mt-1 appearance-none block w-full px-3 py-2.5 border border-[var(--border-soft)] bg-[var(--bg-surface)] text-[var(--text-main)] rounded-xl shadow-sm placeholder-[var(--text-muted)] focus:outline-none focus:ring-brand-primary focus:border-brand-primary sm:text-sm pr-10"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-[var(--text-muted)] hover:text-[var(--text-main)] focus:outline-none"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
                <p
                  className={`mt-1 text-xs ${
                    formData.password && passwordProblem(formData.password)
                      ? "text-rose-500"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {(formData.password && passwordProblem(formData.password)) ||
                    "At least 8 characters, not only numbers."}
                </p>
              </div>

              <div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full flex justify-center py-2.5 px-4 rounded-xl shadow-lg text-sm font-bold transition-all active:scale-[0.98] disabled:opacity-50 bg-brand-primary text-brand-accent hover:opacity-90 border border-transparent"
                >
                  {loading ? "Processing..." : "Continue"}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
      <div className="flex-1 hidden lg:flex items-center justify-center bg-brand-primary p-12 overflow-hidden relative">
        <div className="absolute inset-0 bg-gradient-to-tr from-brand-primary via-brand-primary to-brand-primary/90 z-0"></div>
        <div className="z-10 max-w-lg text-right ml-auto">
          <h1 className="text-5xl font-bold text-brand-accent mb-6 leading-tight">
            Join thousands of rental businesses
          </h1>
          <p className="text-lg text-[var(--text-on-brand)] opacity-80">
            Start scaling your operations today.
          </p>
        </div>
      </div>
    </div>
  );
}
