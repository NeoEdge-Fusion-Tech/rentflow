/** An expense saved before dates were required (fix list 5): it counts in
 * the month it was added until someone gives it a date. */
export function UndatedNote({
  createdAt,
  onFix,
}: {
  createdAt?: string;
  onFix: () => void;
}) {
  const month = createdAt
    ? new Date(createdAt).toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      })
    : "the month it was added";
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-amber-700">
      No date. Counted in {month}.
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onFix();
        }}
        className="px-2 py-0.5 rounded-md bg-amber-500/15 font-bold hover:bg-amber-500/25"
      >
        Fix
      </button>
    </span>
  );
}
