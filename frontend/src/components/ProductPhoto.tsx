import { useState } from "react";
import { Package } from "lucide-react";

/**
 * The owner's own photo, or a plain placeholder when there isn't one (or it
 * fails to load). Never a stock photo: customers would think it's the item.
 */
export function ProductPhoto({
  src,
  alt,
  className = "",
}: {
  src?: string | null;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={alt}
        className={className}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div
      role="img"
      aria-label={`${alt}: no photo yet`}
      className="w-full h-full flex flex-col items-center justify-center gap-2 bg-[var(--bg-app)] text-[var(--text-muted)]"
    >
      <Package className="w-10 h-10 opacity-40" />
      <span className="text-xs font-medium opacity-70">No photo yet</span>
    </div>
  );
}
