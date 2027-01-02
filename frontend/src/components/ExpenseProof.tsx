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
 * "Proof of payment (optional)" (fix list 3): paste a link first, or upload
 * a file (up to 500 KB; photos are shrunk to fit). Several of each. On a
 * saved record it adds at once; on a new one it waits for Save.
 */
export function ExpenseProof({
  target,
  objectId,
  pending,
  onPendingChange,
  title = "Proof of payment (optional)",
  kind = "payment_receipt",
  savedNote = "Added when you save.",
}: {
  target: AttachmentTarget;
  objectId: number | null;
  pending: PendingProof[];
  onPendingChange: (next: PendingProof[]) => void;
  title?: string;
  kind?: string;
  savedNote?: string;
}) {
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const heading = (
    <p className="text-sm font-bold text-[var(--text-muted)] flex items-center gap-1.5">
      <Paperclip className="w-4 h-4" /> {title}
    </p>
  );
  const linkNote = (
    <p className="text-xs text-[var(--text-muted)]">
      Make sure the people who need it can open the link.
    </p>
  );

  if (objectId) {
    return (
      <div className="space-y-2">
        {heading}
        <AttachmentsPanel
          target={target}
          objectId={objectId}
          kinds={KINDS.filter((k) =>
            target !== "repayment" && target !== "money_received"
              ? true
              : k.value !== "client_invoice",
          )}
          maxBytes={PROOF_MAX_BYTES}
        />
        {linkNote}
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
      <div className="flex gap-2">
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
          placeholder="Paste a link (https://…)"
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
        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          className="px-3 h-10 rounded-xl border border-dashed border-[var(--border-soft)] text-xs font-bold text-brand-primary shrink-0 disabled:opacity-50"
        >
          {busy ? "Preparing…" : "or upload a file"}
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
      </div>
      {linkNote}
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
          <li className="text-[11px] text-[var(--text-muted)]">{savedNote}</li>
        </ul>
      )}
    </div>
  );
}
