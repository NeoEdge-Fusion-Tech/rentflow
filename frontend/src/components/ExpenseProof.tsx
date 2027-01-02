import { useRef, useState } from "react";
import { FileText, Link2, Paperclip, Trash2 } from "lucide-react";
import { AttachmentService, AttachmentTarget, PROOF_MAX_BYTES } from "../api";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { shrinkToFit } from "../utils/compressImage";
import { cn } from "../utils";

export interface PendingProof {
  key: string;
  kind: string;
  file?: File;
  link?: string;
}

const KINDS = [
  { value: "client_invoice", label: "Invoice" },
  { value: "payment_receipt", label: "Payment receipt" },
  { value: "other", label: "Other" },
];

const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

/** Upload what was added before the expense existed. Returns what failed. */
export async function uploadPendingProof(
  target: AttachmentTarget,
  objectId: number,
  pending: PendingProof[],
): Promise<string[]> {
  const failed: string[] = [];
  for (const p of pending) {
    try {
      if (p.file) {
        await AttachmentService.upload(target, objectId, p.kind, p.file);
      } else if (p.link) {
        await AttachmentService.addLink(target, objectId, p.kind, p.link);
      }
    } catch {
      failed.push(p.file?.name || p.link || "file");
    }
  }
  return failed;
}

/**
 * The invoice or payment slip behind an expense, so it can be checked:
 * files up to 500 KB (photos are shrunk to fit) or a link. On a saved
 * expense it uploads at once; on a new one it waits for Save.
 */
export function ExpenseProof({
  target,
  objectId,
  pending,
  onPendingChange,
}: {
  target: AttachmentTarget;
  objectId: number | null;
  pending: PendingProof[];
  onPendingChange: (next: PendingProof[]) => void;
}) {
  const [kind, setKind] = useState("client_invoice");
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const heading = (
    <div>
      <p className="text-sm font-bold text-[var(--text-muted)] flex items-center gap-1.5">
        <Paperclip className="w-4 h-4" /> Proof (optional)
      </p>
      <p className="text-xs text-[var(--text-muted)]">
        The invoice or payment slip, so it can be checked. Up to 500 KB a file,
        or a link.
      </p>
    </div>
  );

  if (objectId) {
    return (
      <div className="space-y-2">
        {heading}
        <AttachmentsPanel
          target={target}
          objectId={objectId}
          kinds={KINDS}
          maxBytes={PROOF_MAX_BYTES}
        />
      </div>
    );
  }

  const addFiles = async (files: FileList) => {
    setError(null);
    setBusy(true);
    const next = [...pending];
    for (const original of Array.from(files)) {
      const file = await shrinkToFit(original, PROOF_MAX_BYTES);
      if (file.size > PROOF_MAX_BYTES) {
        setError(
          `${original.name} is ${kb(
            file.size,
          )}; the most is 500 KB a file. Add a link to it instead.`,
        );
        continue;
      }
      next.push({ key: `${Date.now()}-${file.name}`, kind, file });
    }
    onPendingChange(next);
    setBusy(false);
  };

  const addLink = () => {
    const value = link.trim();
    if (!/^https?:\/\/\S+\.\S+/.test(value)) {
      setError("Enter a full link, starting https://");
      return;
    }
    setError(null);
    onPendingChange([
      ...pending,
      { key: `${Date.now()}-link`, kind, link: value },
    ]);
    setLink("");
  };

  return (
    <div className="space-y-2">
      {heading}
      <div className="flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            onClick={() => setKind(k.value)}
            className={cn(
              "px-3 py-1.5 rounded-full border text-xs font-semibold",
              kind === k.value
                ? "bg-brand-primary border-brand-primary text-white"
                : "bg-[var(--bg-app)] border-[var(--border-soft)] text-[var(--text-muted)]",
            )}
          >
            {k.label}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          className="px-3 h-10 rounded-xl border border-dashed border-[var(--border-soft)] text-xs font-bold text-brand-primary shrink-0 disabled:opacity-50"
        >
          {busy ? "Preparing…" : "+ Add file"}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          type="url"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addLink();
            }
          }}
          placeholder="or paste a link"
          className="flex-1 min-w-0 h-10 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl text-sm text-[var(--text-main)] outline-none focus:border-brand-primary"
        />
        <button
          type="button"
          onClick={addLink}
          disabled={!link.trim()}
          className="px-3 h-10 rounded-xl border border-[var(--border-soft)] text-xs font-bold text-brand-primary shrink-0 disabled:opacity-50"
        >
          Add
        </button>
      </div>
      {error && <p className="text-xs font-bold text-rose-500">{error}</p>}
      {pending.length > 0 && (
        <ul className="space-y-1.5">
          {pending.map((p) => (
            <li
              key={p.key}
              className="flex items-center gap-2 p-2 rounded-lg border border-[var(--border-soft)] bg-[var(--bg-app)] text-sm"
            >
              {p.link ? (
                <Link2 className="w-4 h-4 text-brand-primary shrink-0" />
              ) : (
                <FileText className="w-4 h-4 text-rose-500 shrink-0" />
              )}
              <span className="flex-1 min-w-0 truncate text-[var(--text-main)]">
                {p.file ? `${p.file.name} · ${kb(p.file.size)}` : p.link}
              </span>
              <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                {KINDS.find((k) => k.value === p.kind)?.label}
              </span>
              <button
                type="button"
                onClick={() =>
                  onPendingChange(pending.filter((x) => x.key !== p.key))
                }
                className="p-1 text-[var(--text-muted)] hover:text-rose-500"
                title="Remove"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
          <li className="text-[11px] text-[var(--text-muted)]">
            Uploaded when you save the expense.
          </li>
        </ul>
      )}
    </div>
  );
}
