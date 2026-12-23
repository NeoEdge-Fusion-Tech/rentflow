import { useEffect, useState } from "react";
import { Link2, Plus, Trash2 } from "lucide-react";
import { ProductService } from "../api";
import type { LinkedAccessory } from "../types";

interface Props {
  /** The product being edited (left out of the choices). */
  productId?: number | null;
  value: LinkedAccessory[];
  onChange: (next: LinkedAccessory[]) => void;
}

/**
 * Stock products that go out with this one (a tripod with a camera).
 * Booking this product adds a line for each, held for the same dates and
 * scanned out and back in like any other item. Free unless "Charge" is on.
 */
export function LinkedAccessoriesEditor({ productId, value, onChange }: Props) {
  const [products, setProducts] = useState<{ id: number; name: string }[]>([]);

  useEffect(() => {
    ProductService.getAll()
      .then((res) => {
        const list = res.data.results || res.data;
        setProducts(list.map((p: any) => ({ id: p.product_id, name: p.name })));
      })
      .catch(() => {});
  }, []);

  const taken = new Set(value.map((v) => v.accessory));
  const choices = products.filter(
    (p) => p.id !== productId && !taken.has(p.id),
  );

  const update = (i: number, patch: Partial<LinkedAccessory>) =>
    onChange(value.map((v, idx) => (idx === i ? { ...v, ...patch } : v)));

  return (
    <div className="mt-6 pt-4 border-t border-[var(--border-subtle)]">
      <div className="flex items-center gap-2 mb-1">
        <Link2 className="w-5 h-5 text-brand-primary" />
        <h3 className="font-bold text-[var(--text-main)]">
          Accessory products
        </h3>
      </div>
      <p className="text-xs text-[var(--text-muted)] mb-3">
        Other products from your stock that go out with this one, like a tripod
        with a camera. Booking this product holds them for the same dates, and
        they are checked out and in on their own. Small parts with no stock of
        their own (bolts, batteries) go on each unit's kit list instead.
      </p>

      <div className="space-y-2">
        {value.map((link, i) => (
          <div
            key={link.accessory}
            className="flex flex-wrap items-center gap-2 p-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl"
          >
            <span className="flex-1 min-w-[140px] text-sm font-bold text-[var(--text-main)]">
              {link.accessory_name ||
                products.find((p) => p.id === link.accessory)?.name ||
                "Product"}
            </span>
            <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              Qty each
              <input
                type="number"
                min={1}
                value={link.quantity}
                onChange={(e) =>
                  update(i, {
                    quantity: Math.max(1, parseInt(e.target.value) || 1),
                  })
                }
                className="w-16 h-9 px-2 bg-[var(--bg-surface)] border border-[var(--border-soft)] rounded-lg text-sm font-bold text-center text-[var(--text-main)] outline-none focus:border-brand-primary"
              />
            </label>
            {/* An explicit choice, defaulting to Charge, so nobody gives a
                lens away by missing a checkbox. */}
            <div
              role="radiogroup"
              aria-label="Price"
              className="flex rounded-lg border border-[var(--border-soft)] overflow-hidden text-[11px] font-bold"
            >
              {(
                [
                  [true, "Charge", "Add its own rental price to the booking"],
                  [false, "Included free", "Goes out at no extra cost"],
                ] as const
              ).map(([charged, label, title]) => (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={link.is_charged === charged}
                  title={title}
                  onClick={() => update(i, { is_charged: charged })}
                  className={
                    link.is_charged === charged
                      ? charged
                        ? "px-2.5 py-2 bg-brand-primary text-brand-accent"
                        : "px-2.5 py-2 bg-emerald-500/15 text-emerald-700"
                      : "px-2.5 py-2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => onChange(value.filter((_, idx) => idx !== i))}
              className="p-2 text-[var(--text-muted)] hover:text-rose-500"
              aria-label="Remove accessory product"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>

      {choices.length > 0 && (
        <label className="mt-2 flex items-center gap-2">
          <Plus className="w-4 h-4 text-brand-primary shrink-0" />
          <select
            value=""
            onChange={(e) => {
              const id = parseInt(e.target.value);
              const p = products.find((x) => x.id === id);
              if (!p) return;
              onChange([
                ...value,
                {
                  accessory: p.id,
                  accessory_name: p.name,
                  quantity: 1,
                  is_charged: true,
                },
              ]);
            }}
            className="flex-1 h-10 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary cursor-pointer"
          >
            <option value="">Add a product that goes with this one…</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
