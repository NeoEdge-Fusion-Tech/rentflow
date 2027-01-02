import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  CheckCircle2,
  ChevronDown,
  Clock,
  MapPin,
  Phone,
  ScanLine,
  X,
} from "lucide-react";
import { BookingService, ProductService, ValidationService } from "../../api";
import { cn } from "@/src/utils";
import { useNotification } from "../../context/NotificationContext";
import {
  HandoverChecklist,
  type ChecklistAnswer,
  type ChecklistPrompt,
} from "../../components/HandoverChecklist";
import type { HandoverCheck } from "../../types";
import { bookingPhase, TONE, unitLink } from "./index";
import { ScanSheet } from "../../components/ScanSheet";

const fmt = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const ISSUE_LABEL: Record<string, string> = {
  missing: "missing",
  damaged: "damaged",
  consumed: "used up",
  not_sent: "not sent",
};

type Mode = "check_out" | "check_in";

/** The one thing that can be done with a unit now, if there's only one. */
const onlyMode = (unit: any): Mode | null =>
  unit.can_check_in && !unit.can_check_out
    ? "check_in"
    : unit.can_check_out && !unit.can_check_in
      ? "check_out"
      : null;

const allUnits = (booking: any) =>
  booking.items.flatMap((item: any) =>
    item.units.map((unit: any) => ({ item, unit })),
  );

/** One booking: what was booked, unit by unit, with check out / check in. */
export function BookingValidation() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { showNotification } = useNotification();

  const [booking, setBooking] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [action, setAction] = useState<{
    unit: any;
    item: any;
    mode: Mode;
  } | null>(null);
  const [params, setParams] = useSearchParams();
  const [scanning, setScanning] = useState(false);
  const [assigningUnitId, setAssigningUnitId] = useState<number | null>(null);
  // Came here by scanning: after each check, go straight back to scanning.
  const [scanFlow, setScanFlow] = useState(params.get("scan") === "1");
  const [highlight, setHighlight] = useState<number | null>(null);
  const openedFromLink = useRef(false);

  const focusUnit = (buId: number) => {
    setHighlight(buId);
    setTimeout(
      () =>
        document
          .getElementById(`unit-${buId}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" }),
      50,
    );
  };

  // Arrived from a scan (?unit=…&mode=…): open that unit once.
  useEffect(() => {
    if (!booking || openedFromLink.current) return;
    const buId = Number(params.get("unit"));
    if (!buId) return;
    openedFromLink.current = true;
    const hit = allUnits(booking).find(
      (x: any) => x.unit.booking_item_unit_id === buId,
    );
    const mode = params.get("mode") as Mode | null;
    if (hit) {
      focusUnit(buId);
      const allowed =
        mode === "check_in" ? hit.unit.can_check_in : hit.unit.can_check_out;
      if (mode && allowed) setAction({ ...hit, mode });
    }
    // Don't reopen it on refresh.
    const next = new URLSearchParams(params);
    ["unit", "mode", "scan"].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  }, [booking]);

  /** Scan inside this booking: find the unit here, or say where it is. */
  const findInBooking = async (code: string) => {
    const c = code.trim().toLowerCase();
    let hit = allUnits(booking).find(
      (x: any) => (x.unit.serial_number || "").toLowerCase() === c,
    );
    if (!hit && c.length >= 2) {
      // Typed a name: match it within this booking only.
      const named = allUnits(booking).filter(
        (x: any) =>
          (x.unit.can_check_out || x.unit.can_check_in) &&
          [x.item.product_name, x.unit.unit_name, x.unit.serial_number].some(
            (v: string) => (v || "").toLowerCase().includes(c),
          ),
      );
      if (named.length === 1) hit = named[0];
      else if (named.length > 1)
        return `${named.length} items here match “${code}”. Tap the one you mean in the list below.`;
    }
    if (hit) {
      const mode = onlyMode(hit.unit);
      if (!hit.unit.can_check_out && !hit.unit.can_check_in)
        return `${hit.item.product_name} (${hit.unit.serial_number}) is already checked in.`;
      setScanning(false);
      focusUnit(hit.unit.booking_item_unit_id);
      if (mode) setAction({ ...hit, mode });
      return null;
    }
    try {
      const res = await ValidationService.lookup(code);
      if (!res.data.matches)
        return `Nothing on this booking matches “${code}”.`;
      const other = res.data.matches[0];
      if (other && res.data.matches.length === 1) {
        if (
          window.confirm(
            `${res.data.product_name} (${res.data.serial_number}) isn't on this booking. It's on #${other.booking_id} for ${other.client_name}. Open that booking?`,
          )
        ) {
          setScanning(false);
          openedFromLink.current = false;
          navigate(
            unitLink(other.booking_id, other.booking_item_unit_id, other.mode),
          );
        }
        return null;
      }
      return `${res.data.product_name} (${res.data.serial_number}) isn't on this booking.`;
    } catch (err: any) {
      return err.response?.data?.error || "Couldn't look up that code.";
    }
  };

  const load = async () => {
    try {
      const res = await ValidationService.getBooking(id as string);
      setBooking(res.data);
      return res.data;
    } catch (err: any) {
      if (err.response?.status !== 404)
        showNotification("Failed to load booking.", "error");
      setBooking(null);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    setIsLoading(true);
    openedFromLink.current = false;
    load();
  }, [id]);

  const handleAssignUnit = async (
    bookingItemId: number,
    productUnitId: number,
  ) => {
    if (!booking || assigningUnitId) return;
    setAssigningUnitId(productUnitId);
    try {
      const res = await ValidationService.assignUnit(booking.booking_id, {
        booking_item_id: bookingItemId,
        product_unit_id: productUnitId,
      });
      // Not green when stock is short (fix list 21).
      const short = Number(res?.data?.short || 0) > 0;
      const more = Number(res?.data?.still_needed || 0) > 0;
      showNotification(
        res?.data?.message || "Unit assigned to booking.",
        short ? "warning" : more ? "info" : "success",
      );
      await load();
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Could not assign unit.",
        "error",
      );
    } finally {
      setAssigningUnitId(null);
    }
  };

  const back = () =>
    window.history.length > 1 ? navigate(-1) : navigate("/validation");

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-16">
        <div className="w-10 h-10 border-4 border-brand-primary/20 border-t-brand-primary rounded-full animate-spin mb-4" />
        <p className="text-sm font-bold text-[var(--text-muted)]">
          Loading booking…
        </p>
      </div>
    );
  }

  if (!booking) {
    return (
      <div className="text-center py-16">
        <p className="text-[var(--text-main)] font-medium">
          Booking not found.
        </p>
        <button
          onClick={() => navigate("/validation")}
          className="mt-4 text-brand-primary font-bold"
        >
          Back to list
        </button>
      </div>
    );
  }

  const phase = bookingPhase(booking);
  const place = [booking.event_location, booking.address, booking.city]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="max-w-3xl mx-auto space-y-5 pb-10">
      {/* Header */}
      <div className="flex items-start gap-3 px-4 sm:px-0">
        <button
          onClick={back}
          className="p-2 -ml-2 mt-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] rounded-xl"
          aria-label="Back"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={cn(
                "px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider",
                TONE[phase.tone],
              )}
            >
              {phase.label}
            </span>
            <span className="text-xs font-bold text-[var(--text-muted)]">
              #{booking.booking_id}
            </span>
          </div>
          <h1 className="text-2xl font-bold text-[var(--text-main)] leading-tight mt-1">
            {booking.client_name}
          </h1>
          {booking.booking_title && (
            <p className="text-sm text-[var(--text-muted)]">
              {booking.booking_title}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setScanFlow(true);
            setScanning(true);
          }}
          className="shrink-0 h-11 px-4 flex items-center gap-2 rounded-xl bg-brand-primary text-brand-accent font-bold text-sm shadow-md shadow-brand-primary/20"
        >
          <ScanLine className="w-4 h-4" /> Scan
        </button>
      </div>

      {/* Booking details */}
      <section className="mx-4 sm:mx-0 p-5 bg-[var(--bg-surface)] rounded-3xl border border-[var(--border-soft)] grid grid-cols-2 gap-4 text-sm">
        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
            Check out
          </p>
          <p className="font-bold text-[var(--text-main)]">
            {fmt(booking.pickup_date)}
          </p>
        </div>
        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
            Check in
          </p>
          <p className="font-bold text-[var(--text-main)]">
            {fmt(booking.return_date)}
          </p>
        </div>
        {(booking.contact_name || booking.contact_phone) && (
          <div className="col-span-2 sm:col-span-1">
            <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
              Contact
            </p>
            <p className="font-bold text-[var(--text-main)]">
              {booking.contact_name}
            </p>
            {booking.contact_phone && (
              <a
                href={`tel:${booking.contact_phone}`}
                className="inline-flex items-center gap-1 text-brand-primary font-bold"
              >
                <Phone className="w-3.5 h-3.5" /> {booking.contact_phone}
              </a>
            )}
          </div>
        )}
        <div className="col-span-2 sm:col-span-1">
          <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
            {booking.delivery_mode === "delivery" ? "Delivery" : "Self pickup"}
          </p>
          {place ? (
            <p className="flex gap-1 text-[var(--text-main)]">
              <MapPin className="w-4 h-4 shrink-0 mt-0.5 text-[var(--text-muted)]" />
              {place}
            </p>
          ) : (
            <p className="text-[var(--text-muted)]">No address</p>
          )}
        </div>
        {booking.note_for_org && (
          <p className="col-span-2 p-3 rounded-xl bg-[var(--bg-app)] text-[var(--text-main)]">
            {booking.note_for_org}
          </p>
        )}
        <p className="col-span-2 text-xs text-[var(--text-muted)] tabular-nums">
          {booking.counts.checked_out} of {booking.counts.booked} checked out ·{" "}
          {booking.counts.checked_in} of {booking.counts.booked} checked in
        </p>
        {booking.counts.checked_out > 0 &&
          !["returned", "returned_incomplete"].includes(booking.status) &&
          (booking.not_checked_out || []).length > 0 && (
            <div className="col-span-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 text-sm">
              <p className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="w-4 h-4 shrink-0" /> Not checked out
                yet
              </p>
              <ul className="mt-1 space-y-0.5">
                {booking.not_checked_out.map((r: any) => (
                  <li key={r.booking_item_id}>
                    {r.missing > 1 ? `${r.missing} × ` : ""}
                    {r.product_name}
                    {r.accessory_for ? ` (goes with ${r.accessory_for})` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
      </section>

      <AllBackCard
        booking={booking}
        onDone={() => navigate(`/bookings?booking=${booking.booking_id}`)}
      />

      {/* Items */}
      <section className="mx-4 sm:mx-0 space-y-4">
        {booking.items.map((item: any) => {
          const unitNames = Array.from(
            new Set(
              (item.units || [])
                .map((u: any) => u.unit_name)
                .filter((n: any) => Boolean(n && String(n).trim())),
            ),
          ) as string[];
          const assignedQty = (item.units || []).reduce(
            (sum: number, u: any) => sum + (Number(u.quantity) || 0),
            0,
          );
          const remainingUnassigned = Math.max(
            0,
            (Number(item.quantity) || 0) - assignedQty,
          );
          const primaryHeading =
            unitNames.length === 1 ? unitNames[0] : item.product_name;
          const showProductContext =
            unitNames.length === 1 &&
            item.product_name &&
            unitNames[0].toLowerCase() !== item.product_name.toLowerCase();

          return (
            <div key={item.booking_item_id} className="space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-black text-[var(--text-main)] uppercase tracking-wider">
                  {primaryHeading}{" "}
                  <span className="text-[var(--text-muted)]">
                    ×{item.quantity}
                  </span>
                </h2>
                {showProductContext && (
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-[var(--bg-surface)] border border-[var(--border-soft)] text-[var(--text-muted)]">
                    {item.product_name}
                  </span>
                )}
                {item.accessory_for && (
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-brand-primary/10 text-brand-primary">
                    Goes with {item.accessory_for}
                  </span>
                )}
              </div>
              {remainingUnassigned > 0 && (
                <div className="p-4 bg-[var(--bg-surface)] rounded-2xl border border-dashed border-[var(--border-soft)] space-y-3">
                  <p className="text-xs font-bold text-[var(--text-muted)]">
                    {item.units.length === 0
                      ? "No unit assigned yet. Select a unit below to check out:"
                      : `${remainingUnassigned} more unit${
                          remainingUnassigned === 1 ? "" : "s"
                        } left to assign:`}
                  </p>
                  {item.available_units && item.available_units.length > 0 ? (
                    <div className="space-y-2">
                      {item.available_units.map((u: any) => (
                        <div
                          key={u.product_unit_id}
                          className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)]"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-[var(--text-main)] truncate">
                              {u.unit_name || u.serial_number || "Unit"}
                            </p>
                            <p className="text-xs text-[var(--text-muted)] flex items-center gap-2 flex-wrap">
                              {u.serial_number && (
                                <span className="font-mono uppercase">
                                  {u.unit_type === "bulk" ? "Code" : "SN"}:{" "}
                                  {u.serial_number}
                                </span>
                              )}
                              {u.stock_location && (
                                <span>· {u.stock_location}</span>
                              )}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={assigningUnitId === u.product_unit_id}
                            onClick={() =>
                              handleAssignUnit(
                                item.booking_item_id,
                                u.product_unit_id,
                              )
                            }
                            className="shrink-0 px-3.5 py-2 rounded-xl bg-brand-primary text-brand-accent text-xs font-bold hover:opacity-90 disabled:opacity-50"
                          >
                            {assigningUnitId === u.product_unit_id
                              ? "Assigning..."
                              : "Assign"}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)]">
                      No available units found for this item. Assign one from
                      Bookings before checking out.
                    </p>
                  )}
                </div>
              )}
              {item.units.map((unit: any) => (
                <UnitCard
                  key={unit.booking_item_unit_id}
                  unit={unit}
                  highlight={highlight === unit.booking_item_unit_id}
                  onAction={(mode) => {
                    setScanFlow(false);
                    setAction({ unit, item, mode });
                  }}
                />
              ))}
            </div>
          );
        })}
      </section>

      {action && (
        <HandoverSheet
          booking={booking}
          item={action.item}
          unit={action.unit}
          mode={action.mode}
          onClose={() => setAction(null)}
          onDone={async (message, warn) => {
            const done = action;
            setAction(null);
            showNotification(message, warn ? "warning" : "success");
            const fresh = await load();
            // Checked out a camera but not the lens that goes with it?
            if (done.mode === "check_out" && fresh) {
              const left = (fresh.not_checked_out || []).filter(
                (r: any) => r.accessory_for === done.item.product_name,
              );
              if (left.length) {
                showNotification(
                  `${left
                    .map((r: any) => r.product_name)
                    .join(", ")} on this booking ${
                    left.length > 1 ? "haven't" : "hasn't"
                  } been checked out yet.`,
                  "warning",
                );
              }
            }
            // Keep the scanning rhythm: next item.
            if (scanFlow && !warn) setScanning(true);
          }}
        />
      )}

      {scanning && (
        <ScanSheet
          title={`Booking #${booking.booking_id}`}
          hint={`Scan the next item for ${booking.client_name}. ${booking.counts.checked_out}/${booking.counts.booked} out · ${booking.counts.checked_in}/${booking.counts.booked} in.`}
          onCode={findInBooking}
          onClose={() => {
            setScanning(false);
            setScanFlow(false);
          }}
        />
      )}
    </div>
  );
}

function UnitCard({
  unit,
  highlight,
  onAction,
}: {
  unit: any;
  highlight?: boolean;
  onAction: (mode: Mode) => void;
  key?: number;
}) {
  const isBulk = unit.unit_type === "bulk";
  const checksIn = unit.checks.filter(
    (c: HandoverCheck) => c.stage === "check_in",
  );
  const fullyIn =
    unit.quantity_checked_out > 0 &&
    unit.quantity_checked_in >= unit.quantity_checked_out &&
    !unit.can_check_out;
  const lastIn = checksIn[checksIn.length - 1] as HandoverCheck | undefined;
  const damagedBack = checksIn.reduce(
    (n: number, c: HandoverCheck) => n + (c.quantity_damaged || 0),
    0,
  );
  const openFlag = unit.checks.some(
    (c: HandoverCheck) => c.is_incomplete && !c.resolved_at,
  );

  return (
    <div
      id={`unit-${unit.booking_item_unit_id}`}
      className={cn(
        "p-4 bg-[var(--bg-surface)] rounded-2xl border space-y-3 transition-shadow",
        highlight
          ? "border-brand-primary ring-4 ring-brand-primary/15"
          : "border-[var(--border-soft)]",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold text-[var(--text-main)]">
            {unit.unit_name || unit.serial_number || "Unit"}
            {isBulk && (
              <span className="text-[var(--text-muted)]">
                {" "}
                ×{unit.quantity}
              </span>
            )}
          </p>
          {unit.serial_number && (
            <p className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
              {isBulk ? "Code" : "SN"} {unit.serial_number}
            </p>
          )}
          {unit.stock_location && (
            <p className="flex items-center gap-1 text-xs text-[var(--text-muted)] mt-0.5">
              <MapPin className="w-3.5 h-3.5 shrink-0" /> {unit.stock_location}
            </p>
          )}
        </div>
        <p className="text-xs text-[var(--text-muted)] text-right tabular-nums shrink-0">
          Out {unit.quantity_checked_out}/{unit.quantity}
          <br />
          In {unit.quantity_checked_in}/
          {unit.quantity_checked_out || unit.quantity}
        </p>
      </div>

      {(["consumable", "accessory"] as const).map((kind) => {
        const kit = unit.accessories.filter((a: any) => a.kind === kind);
        if (kit.length === 0) return null;
        return (
          <div key={kind}>
            <p className="text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)] mb-1">
              {kind === "consumable" ? "Consumables" : "Accessories"}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {kit.map((a: any, idx: number) => (
                <span
                  key={idx}
                  title={a.description || undefined}
                  className={cn(
                    "px-2 py-1 rounded-md text-[11px] font-medium",
                    a.is_critical && kind === "accessory"
                      ? "bg-rose-500/10 text-rose-700 dark:text-rose-400"
                      : kind === "consumable"
                        ? "bg-amber-500/10 text-amber-800 dark:text-amber-300"
                        : "bg-[var(--bg-app)] text-[var(--text-main)]",
                  )}
                >
                  {a.quantity}× {a.name}
                  {isBulk && " each"}
                </span>
              ))}
            </div>
          </div>
        );
      })}

      {openFlag && (
        <p className="flex gap-1.5 text-xs font-bold text-rose-600">
          <AlertTriangle className="w-4 h-4 shrink-0" /> Return incomplete:
          resolve from Bookings once the part is found or replaced.
        </p>
      )}

      {fullyIn ? (
        <div
          className={cn(
            "flex items-center gap-2 p-3 rounded-xl text-sm",
            damagedBack > 0
              ? "bg-amber-500/10 text-amber-800 dark:text-amber-300"
              : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
          )}
        >
          {damagedBack > 0 ? (
            <AlertTriangle className="w-5 h-5 shrink-0" />
          ) : (
            <CheckCircle2 className="w-5 h-5 shrink-0" />
          )}
          <span>
            <span className="font-bold">
              {damagedBack > 0
                ? `Checked in · ${damagedBack} damaged`
                : "Checked in"}
            </span>
            {lastIn &&
              ` ${fmt(lastIn.performed_at)}${
                lastIn.performed_by_name
                  ? ` by ${lastIn.performed_by_name}`
                  : ""
              }`}
          </span>
        </div>
      ) : (
        <div className="space-y-2">
          {unit.check_out_blocked && (
            <p className="flex gap-1.5 text-xs font-bold text-rose-600">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {unit.check_out_blocked}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!unit.can_check_out}
              onClick={() => onAction("check_out")}
              className="h-12 flex items-center justify-center gap-2 rounded-xl font-bold text-sm bg-brand-primary text-brand-accent disabled:bg-[var(--bg-app)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed"
            >
              <ArrowUpFromLine className="w-4 h-4" /> Check out
            </button>
            <button
              type="button"
              disabled={!unit.can_check_in}
              onClick={() => onAction("check_in")}
              className="h-12 flex items-center justify-center gap-2 rounded-xl font-bold text-sm bg-indigo-600 text-white disabled:bg-[var(--bg-app)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed"
            >
              <ArrowDownToLine className="w-4 h-4" /> Check in
            </button>
          </div>
        </div>
      )}

      {unit.checks.length > 0 && (
        <ul className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
          {unit.checks.map((c: HandoverCheck) => (
            <HistoryRow key={c.check_id} check={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One check out / check in. Tap to see what was confirmed. */
function HistoryRow({ check }: { check: HandoverCheck; key?: number }) {
  const [open, setOpen] = useState(false);
  const isOut = check.stage === "check_out";
  const flagged = check.has_issues;

  return (
    <li className="rounded-xl bg-[var(--bg-app)]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 p-2.5 text-left text-xs"
      >
        {isOut ? (
          <ArrowUpFromLine className="w-4 h-4 shrink-0 text-brand-primary" />
        ) : (
          <ArrowDownToLine className="w-4 h-4 shrink-0 text-indigo-500" />
        )}
        <span className="flex-1 min-w-0">
          <span className="font-bold text-[var(--text-main)]">
            {isOut ? "Checked out" : "Checked in"}
            {check.quantity > 1 && ` ×${check.quantity}`}
          </span>
          {check.quantity_damaged > 0 && (
            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-500/10 text-[10px] font-black uppercase text-rose-600">
              {check.quantity > 1
                ? `${check.quantity_damaged} damaged`
                : "damaged"}
            </span>
          )}
          <span className="text-[var(--text-muted)]">
            {" "}
            · {fmt(check.performed_at)}
            {check.performed_by_name && ` · ${check.performed_by_name}`}
          </span>
        </span>
        {flagged && (
          <AlertCircle
            className={cn(
              "w-4 h-4 shrink-0",
              check.is_incomplete && !check.resolved_at
                ? "text-rose-500"
                : "text-amber-500",
            )}
          />
        )}
        <ChevronDown
          className={cn(
            "w-4 h-4 shrink-0 text-[var(--text-muted)] transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-1.5 text-xs">
          {check.quantity_damaged > 0 && (
            <p className="flex items-start gap-2 font-bold text-rose-600">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />
              {check.quantity_damaged} of {check.quantity} came back damaged
            </p>
          )}
          {check.lines.length === 0 ? (
            <p className="text-[var(--text-muted)]">
              No accessories on this unit.
            </p>
          ) : (
            check.lines.map((l) => (
              <p key={l.line_id} className="flex items-start gap-2">
                {l.issue ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px text-amber-500" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-px text-emerald-500" />
                )}
                <span className="text-[var(--text-main)]">
                  {l.confirmed_quantity}/{l.expected_quantity} × {l.name}
                  {l.is_critical && (
                    <span className="ml-1 text-[9px] font-black uppercase text-rose-600">
                      critical
                    </span>
                  )}
                  {l.issue && (
                    <span className="text-[var(--text-muted)]">
                      {" "}
                      — {l.shortfall} {ISSUE_LABEL[l.issue]}
                      {l.note && `: ${l.note}`}
                    </span>
                  )}
                </span>
              </p>
            ))
          )}
          {check.note && (
            <p className="italic text-[var(--text-muted)]">“{check.note}”</p>
          )}
          {check.resolved_at && (
            <p className="text-emerald-700 dark:text-emerald-400">
              Resolved {fmt(check.resolved_at)}
              {check.resolved_by_name && ` by ${check.resolved_by_name}`}:{" "}
              {check.resolution_note}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Check out / check in one unit: quantity (bulk) or condition (check in),
 * then the accessory checklist when the unit has a kit.
 */
function HandoverSheet({
  booking,
  item,
  unit,
  mode,
  onClose,
  onDone,
}: {
  booking: any;
  item: any;
  unit: any;
  mode: Mode;
  onClose: () => void;
  onDone: (message: string, warn: boolean) => void;
}) {
  const isBulk = unit.unit_type === "bulk";
  const isIn = mode === "check_in";
  // Linked items (a lens with a camera) on this booking that aren't out
  // yet: said here, before the camera leaves, not only afterwards.
  const goesWith = isIn
    ? []
    : (booking.items || []).filter((i: any) => {
        if (i.accessory_for !== item.product_name) return false;
        const out = (i.units || []).reduce(
          (n: number, u: any) => n + (u.quantity_checked_out || 0),
          0,
        );
        return out < i.quantity;
      });
  const remaining = isIn
    ? unit.quantity_checked_out - unit.quantity_checked_in
    : unit.quantity - unit.quantity_checked_out;

  const [qty, setQty] = useState(remaining);
  const [damaged, setDamaged] = useState(0);
  // Pieces that never came back: they leave the stock (issue 83).
  const [lost, setLost] = useState(0);
  const [condition, setCondition] = useState<"good" | "damaged" | "lost">(
    "good",
  );
  const [prompt, setPrompt] = useState<ChecklistPrompt | null>(null);
  const [payload, setPayload] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Free-text comment on a check in (condition, where it was left, ...).
  const [comment, setComment] = useState("");
  // Why it's back, asked on the booking's first check in only.
  const askWhy = isIn && !booking.return_reason;
  const [whyBack, setWhyBack] = useState<"" | "after_use" | "cancelled">("");
  const [cancelNote, setCancelNote] = useState("");
  const whyMissing =
    askWhy && (!whyBack || (whyBack === "cancelled" && !cancelNote.trim()));

  const send = async (body: any) => {
    setBusy(true);
    setError(null);
    try {
      const res = await ProductService.scan(body);
      if (res.data.requires_checklist) {
        setPayload(body);
        setPrompt(res.data);
        return;
      }
      if (res.data.requires_return_reason) {
        throw new Error("Choose why it's coming back.");
      }
      if (res.data.requires_quantity || res.data.requires_condition) {
        throw new Error(res.data.message || "More details needed.");
      }
      const c = res.data.checklist;
      onDone(
        c?.has_issues
          ? `${c.is_incomplete ? "Return incomplete" : "Flagged"}: ${
              c.flag_reason
            }`
          : `${item.product_name} ${isIn ? "checked in" : "checked out"}`,
        !!c?.has_issues,
      );
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const start = () => {
    // Units without a serial/code (often bulk stock) are found by their
    // booking line instead.
    const body: any = {
      action: isIn ? "return" : "pickup",
      booking_item_unit_id: unit.booking_item_unit_id,
    };
    if (unit.serial_number) body.serial_number = unit.serial_number;
    if (isIn && comment.trim()) body.checklist_note = comment.trim();
    if (askWhy) {
      body.return_reason = whyBack;
      if (whyBack === "cancelled") body.return_note = cancelNote.trim();
    }
    if (isBulk) {
      if (isIn) {
        body.qty_good = qty - damaged - lost;
        body.qty_damaged = damaged;
        body.qty_lost = lost;
      } else {
        body.quantity = qty;
      }
    } else if (isIn) {
      body.condition = condition;
      body.condition_submitted = true;
    }
    send(body);
  };

  // Keep the check-in comment alongside any note given on the kit checklist.
  const confirmChecklist = (answers: ChecklistAnswer[], note: string) =>
    send({
      ...payload,
      checklist: answers,
      checklist_note: [payload?.checklist_note, note.trim()]
        .filter(Boolean)
        .join("\n"),
    });

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-[var(--bg-surface)] rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 border border-[var(--border-soft)] shadow-2xl">
        {prompt ? (
          <HandoverChecklist
            key={prompt.checklist
              .map((l) => `${l.accessory_id}:${l.expected_quantity}`)
              .join(",")}
            prompt={prompt}
            onConfirm={confirmChecklist}
            onBack={() => setPrompt(null)}
          />
        ) : (
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-brand-primary">
                  {isIn ? "Check in" : "Check out"} · #{booking.booking_id}
                </p>
                <h3 className="text-lg font-bold text-[var(--text-main)]">
                  {item.product_name}
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  {[
                    unit.unit_name,
                    unit.serial_number && `SN ${unit.serial_number}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button
                onClick={onClose}
                className="p-2 -mr-2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {goesWith.length > 0 && (
              <div className="flex gap-2 p-3 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-300 text-sm">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  <span className="font-bold">Goes out with this: </span>
                  {goesWith
                    .map((i: any) => `${i.quantity} × ${i.product_name}`)
                    .join(", ")}
                  . Check {goesWith.length > 1 ? "them" : "it"} out too before
                  this leaves the store.
                </span>
              </div>
            )}

            {isBulk && (
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1.5">
                  <span className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest">
                    {isIn ? "Returning" : "Going out"}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={remaining}
                    value={qty}
                    onChange={(e) =>
                      setQty(
                        Math.min(
                          remaining,
                          Math.max(1, parseInt(e.target.value) || 1),
                        ),
                      )
                    }
                    className="w-full h-12 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm font-bold text-[var(--text-main)] outline-none focus:border-brand-primary"
                  />
                  <span className="block text-[11px] text-[var(--text-muted)]">
                    of {remaining} {isIn ? "out" : "left"}
                  </span>
                </label>
                {isIn && (
                  <label className="space-y-1.5">
                    <span className="block text-xs font-bold text-rose-500 uppercase tracking-widest">
                      Damaged
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={qty - lost}
                      value={damaged}
                      onChange={(e) =>
                        setDamaged(
                          Math.min(
                            qty - lost,
                            Math.max(0, parseInt(e.target.value) || 0),
                          ),
                        )
                      }
                      className="w-full h-12 px-3 bg-rose-500/5 border border-rose-500/20 rounded-xl text-sm font-bold text-rose-600 outline-none focus:border-rose-500"
                    />
                  </label>
                )}
                {isIn && (
                  <label className="space-y-1.5 col-span-2">
                    <span className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest">
                      Lost (not coming back)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={qty - damaged}
                      value={lost}
                      onChange={(e) =>
                        setLost(
                          Math.min(
                            qty - damaged,
                            Math.max(0, parseInt(e.target.value) || 0),
                          ),
                        )
                      }
                      className="w-full h-12 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm font-bold text-[var(--text-main)] outline-none focus:border-brand-primary"
                    />
                    {lost > 0 && (
                      <span className="block text-[11px] text-[var(--text-muted)]">
                        {lost} will come off your stock, and the booking will
                        show as incomplete with the replacement cost noted.
                      </span>
                    )}
                  </label>
                )}
              </div>
            )}

            {!isBulk && isIn && (
              <div className="grid grid-cols-3 gap-2">
                {(["good", "damaged", "lost"] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCondition(c)}
                    className={cn(
                      "h-12 rounded-xl border-2 text-sm font-bold capitalize transition-colors",
                      condition === c
                        ? c === "good"
                          ? "border-emerald-500 bg-emerald-500/10 text-emerald-600"
                          : c === "damaged"
                            ? "border-rose-500 bg-rose-500/10 text-rose-600"
                            : "border-slate-500 bg-slate-500/10 text-[var(--text-main)]"
                        : "border-[var(--border-soft)] text-[var(--text-muted)]",
                    )}
                  >
                    {c === "good"
                      ? "Good condition"
                      : c === "damaged"
                        ? "Damaged"
                        : "Lost"}
                  </button>
                ))}
              </div>
            )}
            {!isBulk && isIn && condition === "lost" && (
              <p className="text-xs text-[var(--text-muted)]">
                It comes off your stock, and the booking shows as incomplete
                with the replacement cost noted.
              </p>
            )}

            {askWhy && (
              <div className="space-y-2">
                <span className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest">
                  Why is it coming back?
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ["after_use", "Returned after use"],
                      ["cancelled", "Booking cancelled"],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setWhyBack(k)}
                      className={cn(
                        "h-12 rounded-xl border-2 text-sm font-bold transition-colors",
                        whyBack === k
                          ? k === "cancelled"
                            ? "border-amber-500 bg-amber-500/10 text-amber-700"
                            : "border-brand-primary bg-brand-primary/10 text-brand-primary"
                          : "border-[var(--border-soft)] text-[var(--text-muted)]",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {whyBack === "cancelled" && (
                  <label className="block space-y-1.5">
                    <span className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest">
                      Why was it cancelled? *
                    </span>
                    <textarea
                      value={cancelNote}
                      onChange={(e) => setCancelNote(e.target.value)}
                      rows={2}
                      maxLength={255}
                      placeholder="e.g. the client called off the event"
                      className="w-full px-3 py-2 bg-[var(--bg-app)] border border-amber-500/40 rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-amber-500 resize-none"
                    />
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      The booking is marked cancelled after pickup, and you can
                      refund the client from its invoice.
                    </span>
                  </label>
                )}
              </div>
            )}
            {isIn && booking.return_reason === "cancelled" && (
              <p className="text-xs font-bold text-amber-700 p-2 rounded-lg bg-amber-500/10">
                Booking cancelled after pickup
                {booking.cancel_reason && `: ${booking.cancel_reason}`}
              </p>
            )}

            {isIn && (
              <label className="block space-y-1.5">
                <span className="block text-xs font-bold text-[var(--text-muted)] uppercase tracking-widest">
                  Comment (optional)
                </span>
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={3}
                  maxLength={1000}
                  placeholder="e.g. scratch on the lens hood, returned without its case"
                  className="w-full px-3 py-2 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary resize-none"
                />
              </label>
            )}

            {unit.accessories.length > 0 && (
              <p className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <Clock className="w-3.5 h-3.5" /> Next: tick off the kit (
                {unit.accessories.length} item
                {unit.accessories.length === 1 ? "" : "s"}).
              </p>
            )}

            {error && (
              <p className="p-3 rounded-xl bg-rose-500/10 text-rose-600 text-sm font-bold">
                {error}
              </p>
            )}

            <button
              type="button"
              disabled={busy || remaining < 1 || whyMissing}
              onClick={start}
              className="w-full h-14 bg-brand-primary text-brand-accent rounded-xl font-black text-sm uppercase tracking-widest hover:opacity-90 disabled:opacity-50"
            >
              {busy
                ? "Working…"
                : unit.accessories.length > 0
                  ? "Continue"
                  : `Confirm ${isIn ? "check in" : "check out"}`}
            </button>
          </div>
        )}
        {prompt && error && (
          <p className="mt-3 p-3 rounded-xl bg-rose-500/10 text-rose-600 text-sm font-bold">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Everything out came back in good condition: one tap checks it all in
 * (fix list 1). Anything wrong goes through the item's own check in below.
 */
function AllBackCard({
  booking,
  onDone,
}: {
  booking: any;
  onDone: () => void;
}) {
  const { showNotification } = useNotification();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<"" | "after_use" | "cancelled">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const out = allUnits(booking).filter((x: any) => x.unit.can_check_in);
  const pieces = out.reduce(
    (n: number, x: any) =>
      n +
      Math.max(
        0,
        Number(x.unit.quantity_checked_out || 0) -
          Number(x.unit.quantity_checked_in || 0),
      ),
    0,
  );
  const allDone =
    booking.counts.checked_out > 0 &&
    booking.counts.checked_in >= booking.counts.checked_out;

  if (!out.length) {
    if (!allDone) return null;
    return (
      <section className="mx-4 sm:mx-0 p-4 rounded-3xl border border-emerald-500/30 bg-emerald-500/10 flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm font-bold text-emerald-700">
          <CheckCircle2 className="w-5 h-5" /> Everything is checked in.
        </p>
        <button
          type="button"
          onClick={onDone}
          className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold"
        >
          Back to the booking
        </button>
      </section>
    );
  }

  const askWhy = !booking.return_reason;
  const blocked = askWhy && (!why || (why === "cancelled" && !note.trim()));

  const save = async () => {
    setBusy(true);
    try {
      const res = await BookingService.checkInAll(
        booking.booking_id,
        askWhy ? why : undefined,
        why === "cancelled" ? note.trim() : undefined,
      );
      if (res.data.requires_return_reason) {
        setOpen(true);
        return;
      }
      showNotification(res.data.message || "All checked in.", "success");
      onDone();
    } catch (e: any) {
      showNotification(
        e?.response?.data?.error || "Couldn't check everything in.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-4 sm:mx-0 p-4 rounded-3xl border border-emerald-500/30 bg-emerald-500/5 space-y-3">
      {!open ? (
        <button
          type="button"
          onClick={() => (askWhy ? setOpen(true) : save())}
          disabled={busy}
          className="w-full h-14 flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-base shadow-md disabled:opacity-60"
        >
          <CheckCircle2 className="w-5 h-5" />
          Everything is back in good condition
        </button>
      ) : (
        <div className="space-y-3">
          <p className="text-sm font-bold text-[var(--text-main)]">
            Why is it coming back?
          </p>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["after_use", "Returned after use"],
                ["cancelled", "Booking cancelled"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setWhy(k)}
                className={cn(
                  "h-11 rounded-xl border text-sm font-bold",
                  why === k
                    ? "border-brand-primary bg-brand-primary/10 text-brand-primary"
                    : "border-[var(--border-soft)] text-[var(--text-main)]",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {why === "cancelled" && (
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why was it cancelled?"
              rows={2}
              className="w-full p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-soft)] text-sm text-[var(--text-main)]"
            />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-11 px-4 rounded-xl border border-[var(--border-soft)] text-sm font-bold text-[var(--text-muted)]"
            >
              Back
            </button>
            <button
              type="button"
              onClick={save}
              disabled={busy || blocked}
              className="flex-1 h-11 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50"
            >
              {busy ? "Checking in…" : `Check in all ${pieces || ""}`.trim()}
            </button>
          </div>
        </div>
      )}
      <p className="text-xs text-[var(--text-muted)] text-center">
        Something damaged, lost or missing? Check that item in on its own below.
      </p>
    </section>
  );
}
