import React, { useState } from "react";
import { Plus, X } from "lucide-react";
import { ClientService } from "../api";

interface ClientPickerProps {
  clients: any[];
  value: number | string | null;
  onChange: (clientId: number) => void;
  onClientCreated?: (client: any) => void;
}

export function ClientPicker({
  clients,
  value,
  onChange,
  onClientCreated,
}: ClientPickerProps) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");
  // Same phone or email as an existing client: offer to use that one.
  const [duplicateId, setDuplicateId] = useState<number | null>(null);
  const [formData, setFormData] = useState({
    client_type: "business",
    first_name: "",
    last_name: "",
    business_name: "",
    email: "",
    phone_number: "",
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setDuplicateId(null);
    try {
      setIsSaving(true);
      const res = await ClientService.create(formData);
      onClientCreated?.(res.data);
      onChange(res.data.client_id);
      setIsModalOpen(false);
      setFormData({
        client_type: "business",
        first_name: "",
        last_name: "",
        business_name: "",
        email: "",
        phone_number: "",
      });
    } catch (err: any) {
      const data = err.response?.data || {};
      if (data.duplicate) {
        setError(String(data.duplicate));
        setDuplicateId(Number(data.duplicate_client_id) || null);
      } else {
        setError(
          data.phone_number?.[0] ||
            data.email?.[0] ||
            "Failed to create client.",
        );
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <select
          value={value ?? ""}
          onChange={(e) =>
            onChange(
              e.target.value ? parseInt(e.target.value, 10) : ("" as any),
            )
          }
          className="flex-1 h-12 px-4 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-2xl outline-none focus:ring-4 focus:ring-brand-primary/5 focus:border-brand-primary text-sm font-medium text-[var(--text-main)] transition-all"
        >
          <option value="">Choose a client...</option>
          {clients
            .filter(
              (c) =>
                // Inactive clients aren't offered, unless already chosen
                // (issue 48).
                (c.status !== "inactive" ||
                  String(c.client_id) === String(value ?? "")) &&
                (c.email || "").toLowerCase() !== "sunnexajayi@gmail.com" &&
                (c.contact_email || "").toLowerCase() !==
                  "sunnexajayi@gmail.com",
            )
            .map((c) => {
              const isInd = c.client_type === "individual";
              const fullName = `${c.first_name || ""} ${
                c.last_name || ""
              }`.trim();
              const displayName = isInd
                ? fullName ||
                  c.business_name ||
                  c.email ||
                  `Client #${c.client_id}`
                : c.business_name ||
                  fullName ||
                  c.email ||
                  `Client #${c.client_id}`;
              return (
                <option key={c.client_id} value={String(c.client_id)}>
                  {displayName}
                </option>
              );
            })}
        </select>
        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          className="h-12 px-4 flex items-center gap-1.5 bg-brand-primary/10 text-brand-primary border border-brand-primary/20 rounded-2xl font-bold text-sm hover:bg-brand-primary/20 transition-colors whitespace-nowrap"
        >
          <Plus className="w-4 h-4" /> New
        </button>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--bg-app)]/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden border border-[var(--border-soft)] shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Add New Client
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-2 text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleCreate}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-6 overflow-y-auto flex-1 min-h-0">
                {error && (
                  <div className="px-4 py-3 bg-rose-500/10 text-rose-500 border border-rose-500/20 rounded-xl text-sm font-medium">
                    {error}
                    {duplicateId && (
                      <button
                        type="button"
                        onClick={() => {
                          onChange(duplicateId);
                          setIsModalOpen(false);
                          setDuplicateId(null);
                          setError("");
                        }}
                        className="block mt-2 font-bold underline"
                      >
                        Use that client
                      </button>
                    )}
                  </div>
                )}

                <div className="flex gap-4 p-1 bg-[var(--bg-app)] rounded-xl border border-[var(--border-soft)] w-fit mb-4">
                  <button
                    type="button"
                    onClick={() =>
                      setFormData({ ...formData, client_type: "business" })
                    }
                    className={`px-4 py-2 rounded-lg text-sm font-bold transition-all ${
                      formData.client_type === "business"
                        ? "bg-[var(--bg-surface)] shadow-sm text-[var(--text-main)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    Business
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setFormData({ ...formData, client_type: "individual" })
                    }
                    className={`px-4 py-2 rounded-lg text-sm font-bold transition-all ${
                      formData.client_type === "individual"
                        ? "bg-[var(--bg-surface)] shadow-sm text-[var(--text-main)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    Individual
                  </button>
                </div>

                {formData.client_type === "business" ? (
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-[var(--text-muted)]">
                      Business Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      required
                      type="text"
                      value={formData.business_name}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          business_name: e.target.value,
                        })
                      }
                      placeholder="Business Name"
                      className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-[var(--text-muted)]">
                        First Name <span className="text-rose-500">*</span>
                      </label>
                      <input
                        required
                        type="text"
                        value={formData.first_name}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            first_name: e.target.value,
                          })
                        }
                        placeholder="First Name"
                        className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-[var(--text-muted)]">
                        Last Name <span className="text-rose-500">*</span>
                      </label>
                      <input
                        required
                        type="text"
                        value={formData.last_name}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            last_name: e.target.value,
                          })
                        }
                        placeholder="Last Name"
                        className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) =>
                      setFormData({ ...formData, email: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-[var(--text-muted)]">
                    Phone
                  </label>
                  <input
                    type="tel"
                    value={formData.phone_number}
                    onChange={(e) =>
                      setFormData({ ...formData, phone_number: e.target.value })
                    }
                    className="w-full px-4 py-3 bg-[var(--bg-app)] border border-[var(--border-soft)] text-[var(--text-main)] rounded-xl outline-none focus:bg-[var(--bg-surface)] focus:ring-2 focus:ring-brand-primary/10 focus:border-brand-primary transition-all"
                  />
                </div>
              </div>

              <div className="p-6 border-t border-[var(--border-soft)] flex gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 px-6 py-3 font-bold text-[var(--text-muted)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSaving ||
                    (formData.client_type === "business"
                      ? !formData.business_name?.trim()
                      : !formData.first_name?.trim() ||
                        !formData.last_name?.trim())
                  }
                  className="flex-1 px-6 py-3 font-bold text-brand-accent bg-brand-primary hover:opacity-90 rounded-xl transition-all shadow-lg shadow-brand-primary/20 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSaving ? "Saving..." : "Create Client"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
