export interface OtherCurrencyRow {
  code: string;
  symbol: string;
  invoice_count: number;
  revenue: number;
  collected: number;
  outstanding: number;
}

/**
 * Invoices in currencies other than the business's own, each in its own
 * currency. They are never converted or added into the main totals.
 */
export function OtherCurrencies({
  rows,
  hidden = false,
}: {
  rows?: OtherCurrencyRow[] | null;
  hidden?: boolean;
}) {
  if (!rows?.length) return null;
  const fmt = (r: OtherCurrencyRow, v: number) =>
    hidden
      ? "••••"
      : `${r.symbol}${Number(v || 0).toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;
  return (
    <section className="bg-[var(--bg-surface)] border border-amber-500/30 rounded-2xl p-5 min-w-0">
      <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
        Invoiced in other currencies
      </h3>
      <p className="text-xs text-[var(--text-muted)] mt-1 mb-3">
        Not included in the totals above: these are in another currency and
        aren't converted.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] border-b border-[var(--border-soft)]">
              <th className="py-2 pr-2 text-left font-bold">Currency</th>
              <th className="py-2 px-2 text-right font-bold">Invoices</th>
              <th className="py-2 px-2 text-right font-bold">Invoiced</th>
              <th className="py-2 px-2 text-right font-bold">Collected</th>
              <th className="py-2 pl-2 text-right font-bold">
                Clients still owe
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.code}
                className="border-b border-[var(--border-subtle)] last:border-0"
              >
                <td className="py-2 pr-2 font-bold text-[var(--text-main)]">
                  {r.code}
                </td>
                <td className="py-2 px-2 text-right tabular-nums">
                  {r.invoice_count}
                </td>
                <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">
                  {fmt(r, r.revenue)}
                </td>
                <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">
                  {fmt(r, r.collected)}
                </td>
                <td className="py-2 pl-2 text-right tabular-nums whitespace-nowrap">
                  {fmt(r, r.outstanding)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
