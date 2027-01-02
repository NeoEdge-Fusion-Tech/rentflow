import { ExternalLink } from "lucide-react";

/** "View proof": the expense's proof of payment, in a new tab (fix list 3). */
export function ViewProof({ url }: { url?: string | null }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center gap-1 ml-2 text-[11px] font-bold text-brand-primary hover:underline"
    >
      <ExternalLink className="w-3 h-3" /> View proof
    </a>
  );
}
