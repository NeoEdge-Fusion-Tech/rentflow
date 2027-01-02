import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Briefcase,
  Calendar,
  Check,
  ListChecks,
  User,
} from "lucide-react";
import { cn } from "@/src/utils";
import { ChecklistTaskService, EventService } from "../api";
import { useNotification } from "../context/NotificationContext";
import { shortWhen } from "../components/ProjectTaskProgress";

/**
 * Tasks across all projects (project and tasks redesign). Each task links
 * to its project's Tasks tab, where tasks are planned and arranged.
 */

type Filter = "open" | "late" | "week" | "done";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "open", label: "To do" },
  { key: "late", label: "Late" },
  { key: "week", label: "Due in 7 days" },
  { key: "done", label: "Done" },
];

const PHASE: Record<string, string> = {
  pre_event: "Before",
  during_event: "During",
  post_event: "After",
};

const startOfDay = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Which heading a to-do task sits under. */
function bucketOf(task: any): string {
  if (!task.due_date) return "No due date";
  const due = new Date(task.due_date).getTime();
  const today = startOfDay(new Date());
  if (due < Date.now()) return "Late";
  if (due < today + 86400000) return "Today";
  if (due < today + 7 * 86400000) return "This week";
  return "Later";
}
const BUCKETS = ["Late", "Today", "This week", "Later", "No due date"];

export function TaskChecklist() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { showNotification } = useNotification();
  const legacyEvent = searchParams.get("event");

  const filter = (searchParams.get("show") as Filter) || "open";
  const mine = searchParams.get("mine") === "1";
  const project = searchParams.get("project") || "";
  const withFinished = searchParams.get("finished") === "1";

  const [tasks, setTasks] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const latest = useRef(0);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    EventService.getAll({ page_size: 1000 })
      .then((r) => setProjects(r.data.results || r.data))
      .catch(console.error);
  }, []);

  const load = async () => {
    const call = ++latest.current;
    const params: Record<string, string> = {};
    if (filter === "done") params.is_done = "true";
    else params.is_done = "false";
    if (filter === "late") params.late = "1";
    if (filter === "week") params.due_within = "7";
    if (mine) params.mine = "1";
    if (project) params.event = project;
    else if (!withFinished) params.active = "1";
    try {
      const res = await ChecklistTaskService.getAll(params);
      if (call !== latest.current) return;
      let list = res.data.results || res.data;
      if (project) {
        // One project's list comes back in checklist order: sort by due date.
        list = [...list].sort(
          (a: any, b: any) =>
            (a.due_date ? new Date(a.due_date).getTime() : Infinity) -
            (b.due_date ? new Date(b.due_date).getTime() : Infinity),
        );
      }
      setTasks(list);
    } catch (e) {
      console.error(e);
      if (call === latest.current)
        showNotification("Couldn't load the tasks.", "error");
    } finally {
      if (call === latest.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    setIsLoading(true);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, mine, project, withFinished]);

  const toggleDone = async (task: any) => {
    if (busy.has(task.task_id)) return;
    setBusy((b) => new Set(b).add(task.task_id));
    try {
      await ChecklistTaskService.update(task.task_id, {
        is_done: !task.is_done,
      });
      // It leaves this list (to do ↔ done); say so, with a way back.
      setTasks((prev) => prev.filter((t) => t.task_id !== task.task_id));
      showNotification(
        task.is_done
          ? `"${task.name}" is back on the to-do list.`
          : `"${task.name}" done.`,
        "success",
      );
    } catch (e) {
      console.error(e);
      showNotification("Couldn't update that task.", "error");
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(task.task_id);
        return n;
      });
    }
  };

  const groups = useMemo(() => {
    if (filter === "done") return [{ title: "", tasks }];
    const by: Record<string, any[]> = {};
    tasks.forEach((t) => (by[bucketOf(t)] ||= []).push(t));
    return BUCKETS.filter((b) => by[b]?.length).map((b) => ({
      title: b,
      tasks: by[b],
    }));
  }, [tasks, filter]);

  // Old links (/task-checklist?event=ID) open the project's Tasks tab.
  if (legacyEvent) {
    return <Navigate to={`/events/${legacyEvent}?tab=tasks`} replace />;
  }

  const lateCount = tasks.filter((t) => t.is_late).length;
  const selectedProject = projects.find(
    (p) => String(p.event_id) === String(project),
  );

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Tasks</h1>
          <p className="text-[var(--text-muted)]">
            What needs doing across your projects. Plan a project's tasks from
            its Tasks tab.
          </p>
        </div>
        {selectedProject && (
          <Link
            to={`/events/${selectedProject.event_id}?tab=tasks`}
            className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-brand-primary text-white font-bold rounded-xl text-sm whitespace-nowrap hover:opacity-90"
          >
            Plan {selectedProject.name}'s tasks
            <ArrowUpRight className="w-4 h-4" />
          </Link>
        )}
      </div>

      {/* Filters */}
      <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            className="flex gap-1 p-1 bg-[var(--bg-app)] rounded-xl overflow-x-auto"
          >
            {FILTERS.map((f) => (
              <button
                key={f.key}
                role="tab"
                aria-selected={filter === f.key}
                onClick={() =>
                  setParam("show", f.key === "open" ? null : f.key)
                }
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors",
                  filter === f.key
                    ? "bg-[var(--bg-surface)] text-[var(--text-main)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-main)]",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => setParam("mine", mine ? null : "1")}
            aria-pressed={mine}
            className={cn(
              "flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-colors",
              mine
                ? "bg-brand-primary/10 border-brand-primary/40 text-brand-primary"
                : "border-[var(--border-soft)] text-[var(--text-muted)] hover:text-[var(--text-main)]",
            )}
          >
            <User className="w-3.5 h-3.5" /> Given to me
          </button>
          <select
            value={project}
            onChange={(e) => setParam("project", e.target.value || null)}
            className="h-9 px-3 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl outline-none focus:border-brand-primary text-xs font-bold text-[var(--text-main)] max-w-full sm:max-w-[16rem]"
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.event_id} value={p.event_id}>
                {p.name}
              </option>
            ))}
          </select>
          {!project && (
            <label className="flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer ml-auto">
              <input
                type="checkbox"
                checked={withFinished}
                onChange={(e) =>
                  setParam("finished", e.target.checked ? "1" : null)
                }
                className="accent-brand-primary"
              />
              Include finished projects
            </label>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="bg-[var(--bg-surface)] p-12 text-center text-[var(--text-muted)] rounded-2xl border border-[var(--border-soft)]">
          Loading tasks...
        </div>
      ) : tasks.length === 0 ? (
        <EmptyState filter={filter} hasProjects={projects.length > 0} />
      ) : (
        <div className="space-y-6">
          {filter === "open" && lateCount > 0 && (
            <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-rose-500/10 text-rose-600 text-sm font-bold">
              <AlertTriangle className="w-4 h-4" />
              {lateCount} task{lateCount === 1 ? " is" : "s are"} late.
            </div>
          )}
          {groups.map((g) => (
            <section key={g.title || "all"} className="space-y-2">
              {g.title && (
                <h2
                  className={cn(
                    "text-xs font-black uppercase tracking-widest",
                    g.title === "Late"
                      ? "text-rose-600"
                      : "text-[var(--text-muted)]",
                  )}
                >
                  {g.title}{" "}
                  <span className="font-bold opacity-70">
                    · {g.tasks.length}
                  </span>
                </h2>
              )}
              <ul className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] divide-y divide-[var(--border-subtle)] overflow-hidden">
                {g.tasks.map((t: any) => (
                  <TaskRow
                    key={t.task_id}
                    task={t}
                    busy={busy.has(t.task_id)}
                    showProject={!project}
                    onToggle={() => toggleDone(t)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function TaskRow({
  task,
  busy,
  showProject,
  onToggle,
}: {
  key?: number;
  task: any;
  busy: boolean;
  showProject: boolean;
  onToggle: () => void;
}) {
  const subs = task.subtasks || [];
  const subsDone = subs.filter((s: any) => s.is_done).length;
  return (
    <li className="flex items-start gap-3 px-4 py-3 hover:bg-[var(--bg-app)]/60 transition-colors">
      <button
        onClick={onToggle}
        disabled={busy}
        aria-label={task.is_done ? "Mark as not done" : "Mark as done"}
        className={cn(
          "mt-0.5 w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 transition-colors disabled:opacity-50",
          task.is_done
            ? "bg-emerald-500 border-emerald-500"
            : "border-[var(--border-soft)] hover:border-emerald-500",
        )}
      >
        {task.is_done && <Check className="w-3.5 h-3.5 text-white" />}
      </button>
      <div className="flex-1 min-w-0">
        <Link
          to={`/events/${task.event}?tab=tasks`}
          className={cn(
            "text-sm font-bold text-[var(--text-main)] hover:text-brand-primary break-words",
            task.is_done && "line-through text-[var(--text-muted)]",
          )}
        >
          {task.name}
        </Link>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-[11px] text-[var(--text-muted)]">
          {showProject && (
            <Link
              to={`/events/${task.event}?tab=tasks`}
              className="flex items-center gap-1 font-bold hover:text-brand-primary min-w-0"
            >
              <Briefcase className="w-3 h-3 shrink-0" />
              <span className="truncate max-w-[14rem]">{task.event_name}</span>
            </Link>
          )}
          <span>{PHASE[task.checklist_type] || ""} the project</span>
          {subs.length > 0 && (
            <span className="flex items-center gap-1">
              <ListChecks className="w-3 h-3" /> {subsDone}/{subs.length}
            </span>
          )}
          {task.assigned_to_name && (
            <span className="flex items-center gap-1">
              <User className="w-3 h-3" /> {task.assigned_to_name}
            </span>
          )}
        </div>
      </div>
      {task.due_date && (
        <span
          className={cn(
            "flex items-center gap-1 text-[11px] font-bold whitespace-nowrap shrink-0",
            task.is_late ? "text-rose-600" : "text-[var(--text-muted)]",
          )}
        >
          <Calendar className="w-3 h-3" />
          {shortWhen(task.due_date)}
        </span>
      )}
    </li>
  );
}

function EmptyState({
  filter,
  hasProjects,
}: {
  filter: Filter;
  hasProjects: boolean;
}) {
  const text = !hasProjects
    ? "No projects yet. Create a project, then plan its tasks from its Tasks tab."
    : filter === "late"
      ? "Nothing is late."
      : filter === "week"
        ? "Nothing is due in the next 7 days."
        : filter === "done"
          ? "No finished tasks here yet."
          : "Nothing to do here. Open a project and plan its tasks from its Tasks tab.";
  return (
    <div className="bg-[var(--bg-app)] rounded-2xl border border-dashed border-[var(--border-soft)] p-12 text-center text-[var(--text-muted)] flex flex-col items-center gap-3">
      <ListChecks className="w-8 h-8" />
      <p className="text-sm max-w-sm">{text}</p>
      {!hasProjects && (
        <Link
          to="/events"
          className="text-sm font-bold text-brand-primary hover:underline"
        >
          Go to Projects
        </Link>
      )}
    </div>
  );
}
