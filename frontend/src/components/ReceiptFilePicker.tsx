import { useRef, useState } from "react";
import {
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  X,
} from "lucide-react";
import { compressImage } from "../utils/compressImage";
import { cn } from "../utils";

const ACCEPT =
  "image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf";
const ALLOWED = ACCEPT.split(",");
// Matches the server's ATTACHMENT_MAX_BYTES default (kept under Vercel's limit).
const MAX_BYTES = 4 * 1024 * 1024;

const formatSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

interface Props {
  file: File | null;
  onChange: (file: File | null) => void;
  label?: string;
  hint?: string;
}

/**
 * Optional single-file picker for a payment receipt (photo or PDF).
 * Photos are shrunk before upload; type and size are checked up front.
 */
export function ReceiptFilePicker({
  file,
  onChange,
  label = "Payment receipt",
  hint = "Optional. A photo or PDF of the transfer slip or receipt.",
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const pick = async (raw?: File | null) => {
    setError(null);
    if (!raw) return;
    if (raw.type && !ALLOWED.includes(raw.type)) {
      setError("Only images (JPG, PNG, WebP, HEIC) and PDF files are allowed.");
      return;
    }
    setBusy(true);
    try {
      const f = raw.type.startsWith("image/") ? await compressImage(raw) : raw;
      if (f.size > MAX_BYTES) {
        setError(
          `File is too large (${formatSize(f.size)}). Maximum is ${formatSize(
            MAX_BYTES,
          )}.`,
        );
        return;
      }
      onChange(f);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const isPdf = file?.type === "application/pdf" || file?.name.endsWith(".pdf");

  return (
    <div>
      <label className="block text-sm font-bold text-[var(--text-main)] mb-2">
        {label}
      </label>
      {file ? (
        <div className="flex items-center gap-3 p-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)]">
          <div className="w-9 h-9 shrink-0 rounded-lg bg-brand-primary/10 text-brand-primary flex items-center justify-center">
            {isPdf ? (
              <FileText className="w-5 h-5" />
            ) : (
              <ImageIcon className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-[var(--text-main)] truncate">
              {file.name}
            </p>
            <p className="text-xs text-[var(--text-muted)]">
              {formatSize(file.size)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChange(null)}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10"
            aria-label="Remove receipt"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            pick(e.dataTransfer.files?.[0]);
          }}
          disabled={busy}
          className={cn(
            "w-full flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl border-2 border-dashed text-sm font-bold transition-colors",
            dragging
              ? "border-brand-primary bg-brand-primary/5 text-brand-primary"
              : "border-[var(--border-soft)] text-[var(--text-muted)] hover:border-brand-primary/50 hover:text-[var(--text-main)]",
          )}
        >
          {busy ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Paperclip className="w-4 h-4" />
          )}
          {busy ? "Preparing…" : "Attach receipt"}
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => pick(e.target.files?.[0])}
      />
      {error ? (
        <p className="text-xs font-bold text-rose-500 mt-1.5">{error}</p>
      ) : (
        !file && (
          <p className="text-xs text-[var(--text-muted)] mt-1.5">{hint}</p>
        )
      )}
    </div>
  );
}
