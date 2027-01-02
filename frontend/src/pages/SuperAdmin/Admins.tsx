import React, { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Loader2,
  Mail,
  PauseCircle,
  PlayCircle,
  Shield,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { AuthService, SuperAdminService } from "../../api";
import { useNotification } from "../../context/NotificationContext";

interface Admin {
  id: number;
  email: string;
  name: string;
  first_name: string;
  last_name: string;
  is_active: boolean;
  last_login: string | null;
  date_joined: string;
  invite_pending: boolean;
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString() : "Never";

/** Platform admins: invite by email (with a link to share), pause, remove. */
export function Admins() {
  const { showNotification, showConfirm } = useNotification();
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [meId, setMeId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [inviting, setInviting] = useState(false);
  const [form, setForm] = useState({
    email: "",
    first_name: "",
    last_name: "",
  });
  const [saving, setSaving] = useState(false);
  // The last invite link made, to copy and send another way (e.g. WhatsApp).
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () =>
    SuperAdminService.getAdmins()
      .then((res) => setAdmins(res.data.results || res.data))
      .catch(() => showNotification("Couldn't load the admins.", "error"))
      .finally(() => setLoading(false));

  useEffect(() => {
    load();
    AuthService.getMe()
      .then((res) => setMeId(res.data.id))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const err = (e: any, fallback: string) =>
    showNotification(e.response?.data?.error || fallback, "error");

  const onInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await SuperAdminService.inviteAdmin(form);
      setLink({ email: form.email, url: res.data.invite_link });
      showNotification(
        res.data.invite_sent
          ? `Invite sent to ${form.email}.`
          : "Admin added, but the email didn't go out. Copy the link below and send it to them.",
        res.data.invite_sent ? "success" : "error",
      );
      setForm({ email: "", first_name: "", last_name: "" });
      setInviting(false);
      load();
    } catch (e: any) {
      const d = e.response?.data;
      showNotification(
        d?.error || d?.email?.[0] || d?.first_name?.[0] || "Couldn't invite.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const onResend = async (a: Admin) => {
    setBusy(a.id);
    try {
      const res = await SuperAdminService.resendAdminInvite(a.id);
      setLink({ email: a.email, url: res.data.invite_link });
      showNotification(
        res.data.invite_sent
          ? `New invite sent to ${a.email}.`
          : "The email didn't go out. Copy the link below instead.",
        res.data.invite_sent ? "success" : "error",
      );
    } catch (e) {
      err(e, "Couldn't resend the invite.");
    } finally {
      setBusy(null);
    }
  };

  const onPause = async (a: Admin) => {
    setBusy(a.id);
    try {
      await SuperAdminService.pauseAdmin(a.id);
      showNotification(
        a.is_active ? `${a.name} can't sign in now.` : `${a.name} is back on.`,
        "success",
      );
      load();
    } catch (e) {
      err(e, "Couldn't change their access.");
    } finally {
      setBusy(null);
    }
  };

  const onRemove = (a: Admin) =>
    showConfirm({
      title: `Remove ${a.name} as admin?`,
      message:
        "They lose access to the admin area straight away. You can invite them again later.",
      confirmText: "Remove admin",
      type: "danger",
      onConfirm: async () => {
        setBusy(a.id);
        try {
          await SuperAdminService.removeAdmin(a.id);
          showNotification(`${a.name} is no longer an admin.`, "success");
          load();
        } catch (e) {
          err(e, "Couldn't remove them.");
        } finally {
          setBusy(null);
        }
      },
    });

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the link is shown to copy by hand */
    }
  };

  const input =
    "h-10 px-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-app)] text-sm text-[var(--text-main)] outline-none focus:border-brand-primary";
  const iconBtn =
    "p-2 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-app)] hover:text-[var(--text-main)] disabled:opacity-40";

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Admins</h1>
          <p className="text-[var(--text-muted)]">
            People who can run the NeoOps platform. They see every business.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setInviting(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl bg-brand-primary text-white hover:bg-brand-accent"
        >
          <UserPlus className="w-4 h-4" /> Invite admin
        </button>
      </div>

      {inviting && (
        <form
          onSubmit={onInvite}
          className="bg-[var(--bg-surface)] p-5 rounded-2xl border border-[var(--border-soft)] shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-[var(--text-main)]">
              Invite an admin
            </p>
            <button
              type="button"
              onClick={() => setInviting(false)}
              className={iconBtn}
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              required
              placeholder="First name"
              value={form.first_name}
              onChange={(e) => setForm({ ...form, first_name: e.target.value })}
              className={input}
            />
            <input
              placeholder="Last name"
              value={form.last_name}
              onChange={(e) => setForm({ ...form, last_name: e.target.value })}
              className={input}
            />
            <input
              required
              type="email"
              placeholder="Email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className={input}
            />
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            They get an email with a link to choose their password (it works for
            3 days). Use an email that isn't already a business account.
          </p>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-bold rounded-xl bg-brand-primary text-white disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Mail className="w-4 h-4" />
            )}
            Send invite
          </button>
        </form>
      )}

      {link && (
        <div className="bg-[var(--bg-surface)] p-4 rounded-2xl border border-brand-primary/30 flex flex-col md:flex-row md:items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-[var(--text-main)]">
              Invite link for {link.email}
            </p>
            <p className="text-xs text-[var(--text-muted)] truncate">
              {link.url}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={copy}
              className="inline-flex items-center gap-1.5 px-3 h-9 rounded-xl border border-[var(--border-soft)] text-xs font-bold text-[var(--text-main)]"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copied ? "Copied" : "Copy link"}
            </button>
            <button
              type="button"
              onClick={() => setLink(null)}
              className={iconBtn}
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-16">
            <Loader2 className="w-6 h-6 animate-spin text-brand-primary" />
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {admins.map((a) => {
              const me = a.id === meId;
              return (
                <div
                  key={a.id}
                  className="flex flex-col md:flex-row md:items-center gap-3 px-5 py-4"
                >
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-purple-500/10 flex items-center justify-center shrink-0">
                      <Shield className="w-5 h-5 text-purple-500" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-[var(--text-main)] truncate">
                        {a.name}
                        {me && (
                          <span className="ml-2 text-xs font-medium text-[var(--text-muted)]">
                            (you)
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-[var(--text-muted)] truncate">
                        {a.email}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {a.invite_pending ? (
                      <span className="px-2 py-1 rounded-full text-[10px] font-bold uppercase bg-amber-500/10 text-amber-600">
                        Invite pending
                      </span>
                    ) : a.is_active ? (
                      <span className="px-2 py-1 rounded-full text-[10px] font-bold uppercase bg-emerald-500/10 text-emerald-600">
                        Active
                      </span>
                    ) : (
                      <span className="px-2 py-1 rounded-full text-[10px] font-bold uppercase bg-rose-500/10 text-rose-600">
                        Paused
                      </span>
                    )}
                    <span className="text-xs text-[var(--text-muted)] w-36">
                      Last sign-in: {when(a.last_login)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {busy === a.id && (
                      <Loader2 className="w-4 h-4 animate-spin text-brand-primary" />
                    )}
                    {a.invite_pending && (
                      <button
                        type="button"
                        onClick={() => onResend(a)}
                        disabled={busy === a.id}
                        className={iconBtn}
                        title="Send a new invite link"
                      >
                        <Mail className="w-4 h-4" />
                      </button>
                    )}
                    {!me && (
                      <>
                        <button
                          type="button"
                          onClick={() => onPause(a)}
                          disabled={busy === a.id}
                          className={iconBtn}
                          title={
                            a.is_active ? "Pause access" : "Turn access back on"
                          }
                        >
                          {a.is_active ? (
                            <PauseCircle className="w-4 h-4" />
                          ) : (
                            <PlayCircle className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemove(a)}
                          disabled={busy === a.id}
                          className={`${iconBtn} hover:text-rose-600`}
                          title="Remove as admin"
                        >
                          <UserMinus className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
