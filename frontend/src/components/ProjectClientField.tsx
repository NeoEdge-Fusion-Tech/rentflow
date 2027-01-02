import { useEffect, useState } from "react";
import { ClientService } from "../api";
import { ClientPicker } from "./ClientPicker";

/** "Client (optional)" on New/Edit Project, with "+ New" (fix list 6). */
export function ProjectClientField({
  value,
  onChange,
}: {
  value: number | string | null;
  onChange: (clientId: number | null) => void;
}) {
  const [clients, setClients] = useState<any[]>([]);
  useEffect(() => {
    ClientService.getAll({ page_size: 1000 })
      .then((r) => setClients(r.data.results || r.data))
      .catch(() => {});
  }, []);
  return (
    <div className="space-y-2">
      <label className="text-sm font-bold text-[var(--text-muted)]">
        Client (optional)
      </label>
      <ClientPicker
        clients={clients}
        value={value ?? ""}
        onChange={(id) => onChange(id ? Number(id) : null)}
        onClientCreated={(c) => setClients((prev) => [...prev, c])}
      />
    </div>
  );
}

/** No client chosen yet: take the first linked invoice's client. */
export function clientFromInvoices(
  invoices: any[],
  ids: (string | number)[],
): number | null {
  for (const id of ids) {
    const inv = invoices.find((i) => String(i.invoice_id) === String(id));
    const c = inv?.client ?? inv?.client_details?.client_id;
    if (c) return Number(c);
  }
  return null;
}
