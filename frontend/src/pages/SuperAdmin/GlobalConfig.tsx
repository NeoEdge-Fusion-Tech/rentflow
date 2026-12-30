import { useState, useEffect, type FormEvent } from "react";
import { ReportService, UserService } from "../../api";
import { useNotification } from "../../context/NotificationContext";
import { FileBarChart2, Mail, Play, Save, Settings } from "lucide-react";

export function GlobalConfig() {
  const [config, setConfig] = useState({
    free_tier_monthly_quota: 10,
    max_organizations_per_user: 5,
    annual_report_emails_enabled: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const { showNotification } = useNotification();

  useEffect(() => {
    const fetchConfig = async () => {
      try {
        const res = await UserService.getGlobalConfig();
        if (res.data) {
          setConfig(res.data);
        }
      } catch (err: any) {
        showNotification(
          err.response?.data?.error || "Failed to load global config.",
          "error",
        );
      } finally {
        setLoading(false);
      }
    };
    fetchConfig();
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await UserService.updateGlobalConfig(config);
      if (res.data) {
        setConfig(res.data);
        showNotification("Global config updated successfully.", "success");
      }
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Failed to update global config.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  // Toggling email delivery saves immediately: it's a switch, not a form field.
  const toggleReportEmails = async () => {
    const next = !config.annual_report_emails_enabled;
    setConfig({ ...config, annual_report_emails_enabled: next });
    try {
      const res = await UserService.updateGlobalConfig({
        annual_report_emails_enabled: next,
      });
      setConfig(res.data);
      showNotification(
        next
          ? "Annual reports will be emailed to organizations."
          : "Annual report emails turned off. Reports still appear in the app.",
        "success",
      );
    } catch (err: any) {
      setConfig({ ...config, annual_report_emails_enabled: !next });
      showNotification(
        err.response?.data?.error || "Failed to update the setting.",
        "error",
      );
    }
  };

  const lastYear = new Date().getFullYear() - 1;
  const [gen, setGen] = useState({
    year: lastYear,
    organization: "",
    force: false,
    notify: true,
  });
  const [generating, setGenerating] = useState(false);
  const runGenerate = async () => {
    setGenerating(true);
    try {
      const res = await ReportService.generate({
        year: gen.year,
        organization: gen.organization || undefined,
        force: gen.force,
        notify: gen.notify,
      });
      const { generated, organizations, errors } = res.data;
      showNotification(
        `Generated ${generated} report(s) for ${organizations} organization(s)` +
          (errors?.length ? `; ${errors.length} failed.` : "."),
        errors?.length ? "error" : "success",
      );
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Failed to generate reports.",
        "error",
      );
    } finally {
      setGenerating(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="w-8 h-8 border-4 border-brand-primary border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)] flex items-center gap-3">
            <Settings className="w-8 h-8 text-brand-primary p-1.5 bg-brand-primary/10 rounded-xl" />
            Global Configuration
          </h1>
          <p className="text-[var(--text-muted)] mt-1">
            Manage system-wide defaults and quotas for all users.
          </p>
        </div>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl overflow-hidden shadow-sm">
        <form onSubmit={handleSave} className="p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="block text-sm font-medium text-[var(--text-main)]">
                Free Tier Monthly Quota (Invoices/Bookings)
              </label>
              <input
                type="number"
                min="0"
                value={config.free_tier_monthly_quota}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    free_tier_monthly_quota: parseInt(e.target.value) || 0,
                  })
                }
                className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none focus:border-brand-primary focus:ring-1 focus:ring-brand-primary/50 transition-all bg-[var(--bg-app)] text-[var(--text-main)]"
                required
              />
              <p className="text-xs text-[var(--text-muted)]">
                The number of free transactions a standard user is allowed per
                month.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium text-[var(--text-main)]">
                Max Organizations Per User
              </label>
              <input
                type="number"
                min="1"
                value={config.max_organizations_per_user}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    max_organizations_per_user: parseInt(e.target.value) || 1,
                  })
                }
                className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none focus:border-brand-primary focus:ring-1 focus:ring-brand-primary/50 transition-all bg-[var(--bg-app)] text-[var(--text-main)]"
                required
              />
              <p className="text-xs text-[var(--text-muted)]">
                The maximum number of businesses a single user can create or
                own.
              </p>
            </div>
          </div>

          <div className="pt-6 border-t border-[var(--border-soft)] flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-2 bg-brand-primary hover:bg-brand-primary/90 text-brand-accent px-6 py-2.5 rounded-xl font-semibold transition-all shadow-md shadow-brand-primary/20 disabled:opacity-50"
            >
              {saving ? (
                <div className="w-5 h-5 border-2 border-brand-accent border-t-transparent rounded-full animate-spin"></div>
              ) : (
                <Save className="w-5 h-5" />
              )}
              {saving ? "Saving..." : "Save Configuration"}
            </button>
          </div>
        </form>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-2xl overflow-hidden shadow-sm">
        <div className="p-6 border-b border-[var(--border-soft)]">
          <h2 className="text-lg font-bold text-[var(--text-main)] flex items-center gap-2">
            <FileBarChart2 className="w-5 h-5 text-brand-primary" />
            Annual Reports
          </h2>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Each organization's financial and inventory reports for the past
            year are generated on 1 January and announced on their dashboard.
          </p>
        </div>

        <div className="p-6 flex items-start justify-between gap-6">
          <div className="flex gap-3">
            <Mail className="w-5 h-5 mt-0.5 text-[var(--text-muted)] shrink-0" />
            <div>
              <p className="text-sm font-medium text-[var(--text-main)]">
                Email reports to organizations
              </p>
              <p className="text-xs text-[var(--text-muted)] mt-1">
                Sends the reports as PDF attachments to everyone with access to
                Reports. When off, reports are still generated and shown in the
                app.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.annual_report_emails_enabled}
            aria-label="Email annual reports"
            onClick={toggleReportEmails}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              config.annual_report_emails_enabled
                ? "bg-brand-primary"
                : "bg-[var(--border-soft)]"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                config.annual_report_emails_enabled
                  ? "translate-x-5"
                  : "translate-x-0.5"
              }`}
            />
          </button>
        </div>

        <div className="p-6 border-t border-[var(--border-soft)] space-y-4">
          <div>
            <p className="text-sm font-medium text-[var(--text-main)]">
              Generate reports now
            </p>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              Backfill a past year or re-run one. Existing reports are skipped
              unless you choose to rebuild them; rebuilt reports aren't
              announced again.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="space-y-1">
              <span className="block text-xs font-medium text-[var(--text-muted)]">
                Year
              </span>
              <input
                type="number"
                max={lastYear}
                value={gen.year}
                onChange={(e) =>
                  setGen({ ...gen, year: parseInt(e.target.value) || lastYear })
                }
                className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-medium text-[var(--text-muted)]">
                Organization ID (blank for all)
              </span>
              <input
                type="number"
                min="1"
                value={gen.organization}
                onChange={(e) =>
                  setGen({ ...gen, organization: e.target.value })
                }
                placeholder="All organizations"
                className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm text-[var(--text-main)]">
              <input
                type="checkbox"
                checked={gen.force}
                onChange={(e) => setGen({ ...gen, force: e.target.checked })}
              />
              Rebuild existing reports
            </label>
            <label className="flex items-center gap-2 text-sm text-[var(--text-main)]">
              <input
                type="checkbox"
                checked={gen.notify}
                onChange={(e) => setGen({ ...gen, notify: e.target.checked })}
              />
              Notify organizations about new reports
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={runGenerate}
              disabled={generating}
              className="flex items-center gap-2 border border-[var(--border-soft)] hover:bg-[var(--bg-app)] text-[var(--text-main)] px-5 py-2.5 rounded-xl font-semibold transition-all disabled:opacity-50"
            >
              {generating ? (
                <div className="w-4 h-4 border-2 border-brand-primary border-t-transparent rounded-full animate-spin"></div>
              ) : (
                <Play className="w-4 h-4" />
              )}
              {generating ? "Generating..." : "Generate"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
