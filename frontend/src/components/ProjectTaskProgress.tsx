import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ListChecks,
} from "lucide-react";
import { cn } from "@/src/utils";

export type TaskProgress = {
  total: number;
  done: number;
  open?: number;
  late: number;
  next?: { task_id: number; name: string; due_date: string } | null;
};

/** Sum up a project's top-level tasks the way the server does. */
export function summarizeTasks(tasks: any[]): TaskProgress {
  const now = Date.now();
  const done = tasks.filter((t) => t.is_done).length;
  const open = tasks.filter((t) => !t.is_done);
  const late = open.filter(
    (t) => t.due_date && new Date(t.due_date).getTime() < now,
  ).length;
  const next =
    open
      .filter((t) => t.due_date)
      .sort(
        (a, b) =>
          new Date(a.due_date).getTime() - new Date(b.due_date).getTime(),
      )[0] || null;
  return {
    total: tasks.length,
    done,
    open: tasks.length - done,
    late,
    next: next
      ? { task_id: next.task_id, name: next.name, due_date: next.due_date }
      : null,
  };
}

export const shortWhen = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** A thin bar: done in green; a red tip when something is late. */
export function TaskBar({
  progress,
  className,
}: {
  progress: TaskProgress;
  className?: string;
}) {
  const pct = progress.total ? (progress.done / progress.total) * 100 : 0;
  return (
    <div
      className={cn(
        "h-1.5 w-full rounded-full bg-[var(--border-soft)] overflow-hidden",
        className,
      )}
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cn(
          "h-full rounded-full transition-all",
          progress.late ? "bg-amber-500" : "bg-emerald-500",
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/** Compact "3/5 tasks · 1 late" for project lists and cards. */
export function TaskChip({ progress }: { progress?: TaskProgress | null }) {
  if (!progress || !progress.total) {
    return (
      <span className="text-[11px] text-[var(--text-muted)]">No tasks yet</span>
    );
  }
  const allDone = progress.done === progress.total;
  return (
    <div className="min-w-[7rem] space-y-1">
      <div className="flex items-center gap-1.5 text-[11px] font-bold">
        {allDone ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
        ) : (
          <ListChecks className="w-3.5 h-3.5 text-[var(--text-muted)]" />
        )}
        <span className="text-[var(--text-main)]">
          {progress.done}/{progress.total} tasks
        </span>
        {progress.late > 0 && (
          <span className="text-rose-600">· {progress.late} late</span>
        )}
      </div>
      <TaskBar progress={progress} />
    </div>
  );
}

/** The strip under a project's title: progress, what's late, what's next. */
export function ProjectTaskStrip({
  progress,
  onOpen,
}: {
  progress?: TaskProgress | null;
  onOpen: () => void;
}) {
  if (!progress) return null;
  if (!progress.total) {
    return (
      <button
        onClick={onOpen}
        className="w-full flex items-center gap-3 p-4 rounded-2xl border border-dashed border-[var(--border-soft)] text-left hover:border-brand-primary/50 transition-colors"
      >
        <ListChecks className="w-5 h-5 text-[var(--text-muted)]" />
        <span className="text-sm text-[var(--text-muted)]">
          No tasks on this project yet.{" "}
          <span className="font-bold text-brand-primary">Plan the tasks</span>
        </span>
      </button>
    );
  }
  const pct = Math.round((progress.done / progress.total) * 100);
  return (
    <button
      onClick={onOpen}
      className="w-full grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] items-center gap-3 sm:gap-6 p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-soft)] text-left hover:border-brand-primary/50 transition-colors"
    >
      <div className="space-y-1.5 min-w-0">
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="font-bold text-[var(--text-main)]">
            {progress.done} of {progress.total} tasks done
          </span>
          <span className="text-xs text-[var(--text-muted)]">{pct}%</span>
        </div>
        <TaskBar progress={progress} className="h-2" />
      </div>
      {progress.late > 0 ? (
        <span className="flex items-center gap-1.5 text-sm font-bold text-rose-600">
          <AlertTriangle className="w-4 h-4" /> {progress.late} late
        </span>
      ) : (
        <span className="hidden sm:block" />
      )}
      {progress.next ? (
        <span className="flex items-center gap-1.5 text-sm text-[var(--text-muted)] min-w-0">
          <CalendarClock className="w-4 h-4 shrink-0" />
          <span className="truncate">
            Next:{" "}
            <span className="font-bold text-[var(--text-main)]">
              {progress.next.name}
            </span>{" "}
            · {shortWhen(progress.next.due_date)}
          </span>
        </span>
      ) : (
        <span className="text-sm text-[var(--text-muted)]">
          {progress.done === progress.total ? "All done" : "No due dates set"}
        </span>
      )}
    </button>
  );
}
