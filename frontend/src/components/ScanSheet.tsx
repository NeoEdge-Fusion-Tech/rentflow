import React, { useEffect, useRef, useState } from "react";
import { Html5QrcodeScanner } from "html5-qrcode";
import { Keyboard, QrCode, ScanLine, X } from "lucide-react";

interface Props {
  title: string;
  hint?: string;
  /** Handle a scanned or typed code. Resolve to an error message to show it. */
  onCode: (code: string) => Promise<string | null | void>;
  onClose: () => void;
  /** Extra content under the scanner, e.g. a list of matching bookings. */
  children?: React.ReactNode;
}

const READER_ID = "validator-scan-reader";

/**
 * Bottom sheet with the camera QR/barcode reader and a manual code field.
 * Used by the Validator to find an item by its serial or bulk code.
 */
export function ScanSheet({ title, hint, onCode, onClose, children }: Props) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState(true);
  const busyRef = useRef(false);
  const lastRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  // Latest handler without restarting the camera on every render.
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  const submit = async (raw: string) => {
    const value = raw.trim();
    if (!value || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const message = await onCodeRef.current(value);
      if (message) setError(message);
      else setCode("");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!camera) return;
    const scanner = new Html5QrcodeScanner(
      READER_ID,
      {
        fps: 10,
        qrbox: { width: 240, height: 240 },
        rememberLastUsedCamera: true,
      },
      false,
    );
    scanner.render(
      (text) => {
        // The camera reports the same code many times a second.
        const now = Date.now();
        if (text === lastRef.current.code && now - lastRef.current.at < 2500)
          return;
        lastRef.current = { code: text, at: now };
        setCode(text);
        submit(text);
      },
      () => {},
    );
    return () => {
      scanner.clear().catch(() => {});
    };
  }, [camera]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-[var(--bg-surface)] rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 border border-[var(--border-soft)] shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-brand-primary flex items-center gap-1">
              <ScanLine className="w-3.5 h-3.5" /> Scan item
            </p>
            <h3 className="text-lg font-bold text-[var(--text-main)]">
              {title}
            </h3>
            {hint && (
              <p className="text-xs text-[var(--text-muted)] mt-0.5">{hint}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-2 -mr-2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {camera ? (
          <div
            id={READER_ID}
            className="w-full overflow-hidden rounded-2xl border-2 border-[var(--border-soft)] min-h-[260px]"
          />
        ) : null}
        <button
          type="button"
          onClick={() => setCamera(!camera)}
          className="text-xs font-bold text-brand-primary flex items-center gap-1"
        >
          <Keyboard className="w-3.5 h-3.5" />
          {camera ? "Type the code instead" : "Use the camera"}
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(code);
          }}
          className="flex gap-2"
        >
          <div className="relative flex-1">
            <QrCode className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-muted)]" />
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Serial number or bulk code"
              autoFocus={!camera}
              autoCapitalize="characters"
              className="w-full h-12 pl-10 pr-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl outline-none focus:border-brand-primary text-sm font-bold uppercase text-[var(--text-main)]"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !code.trim()}
            className="h-12 px-5 rounded-xl bg-brand-primary text-brand-accent font-bold text-sm disabled:opacity-50"
          >
            {busy ? "…" : "Find"}
          </button>
        </form>

        {error && (
          <p className="p-3 rounded-xl bg-rose-500/10 text-rose-600 text-sm font-bold">
            {error}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}
