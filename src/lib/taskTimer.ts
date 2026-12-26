import type { PlannerDocument, StoredTask } from "./plannerDocument";

// The timer is not a running counter: the task keeps the moment of the start and the time spent before it.
// So it goes on while the phone is locked, and other devices show the same time.

type Timed = Pick<StoredTask, "status" | "estimateMinutes" | "spentSeconds" | "timerStartedAt">;

export const extraMinutes = 10;

export function isRunning(task: Timed): boolean {
  return Boolean(task.timerStartedAt) && task.status !== "done" && task.status !== "archived";
}

export function hasTimer(task: Timed): boolean {
  return isRunning(task) || Boolean(task.spentSeconds);
}

export function spentSecondsAt(task: Timed, now: number): number {
  const before = task.spentSeconds ?? 0;
  if (!task.timerStartedAt) return before;
  // Clocks of two devices may differ a little: never count backwards.
  return before + Math.max(0, Math.round((now - Date.parse(task.timerStartedAt)) / 1000));
}

/** The task with its timer stopped and the time added up. */
export function paused(task: StoredTask, now: Date): StoredTask {
  if (!task.timerStartedAt) return task;
  return { ...task, spentSeconds: spentSecondsAt(task, now.getTime()), timerStartedAt: null };
}

/** Starts the timer and makes the task the current one. Only one timer runs at a time. */
export function startTimer(doc: PlannerDocument, id: string, now = new Date()): PlannerDocument {
  const started = find(doc, id);
  if (isRunning(started)) return doc;
  const stamp = now.toISOString();
  const tasks = doc.tasks.map((task): StoredTask => {
    if (task.id === id) return { ...task, status: "in_progress", timerStartedAt: stamp, updatedAt: stamp };
    const wasCurrent = task.list === started.list && task.status === "in_progress";
    if (!wasCurrent && !task.timerStartedAt) return task;
    return { ...paused(task, now), status: wasCurrent ? "planned" : task.status, updatedAt: stamp };
  });
  return { ...doc, tasks };
}

export function pauseTimer(doc: PlannerDocument, id: string, now = new Date()): PlannerDocument {
  return replace(doc, id, now, (task) => paused(task, now));
}

/** Forgets the time spent; the task is no longer the current one. */
export function resetTimer(doc: PlannerDocument, id: string, now = new Date()): PlannerDocument {
  return replace(doc, id, now, (task) => ({
    ...task,
    status: task.status === "in_progress" ? "planned" : task.status,
    spentSeconds: 0,
    timerStartedAt: null,
  }));
}

/** Adds time to the estimate. If the time is already over, the extra time counts from now. */
export function extendEstimate(doc: PlannerDocument, id: string, now = new Date()): PlannerDocument {
  return replace(doc, id, now, (task) => {
    const spentMinutes = Math.ceil(spentSecondsAt(task, now.getTime()) / 60);
    return { ...task, estimateMinutes: Math.max(task.estimateMinutes ?? 0, spentMinutes) + extraMinutes };
  });
}

/** For lists from a backup or a file: a timer that was running then must not count the days since. */
export function withoutRunningTimers(doc: PlannerDocument): PlannerDocument {
  return { ...doc, tasks: doc.tasks.map((task) => (task.timerStartedAt ? { ...task, timerStartedAt: null } : task)) };
}

/** What the timer shows. `progress` is from 0 to 1, or null without an estimate. */
export function timerView(task: Timed, now: number): { text: string; progress: number | null; over: boolean } {
  const spent = spentSecondsAt(task, now);
  if (!task.estimateMinutes) return { text: `${Math.floor(spent / 60)} min`, progress: null, over: false };
  const left = task.estimateMinutes * 60 - spent;
  if (left > 0) return { text: `${Math.ceil(left / 60)} min left`, progress: spent / (task.estimateMinutes * 60), over: false };
  const overMinutes = Math.floor(-left / 60);
  return { text: overMinutes ? `+${overMinutes} min` : "Time is up", progress: 1, over: true };
}

function find(doc: PlannerDocument, id: string): StoredTask {
  const task = doc.tasks.find((item) => item.id === id);
  if (!task) throw new Error("Task not found.");
  return task;
}

function replace(doc: PlannerDocument, id: string, now: Date, change: (task: StoredTask) => StoredTask): PlannerDocument {
  const next = { ...change(find(doc, id)), updatedAt: now.toISOString() };
  return { ...doc, tasks: doc.tasks.map((task) => (task.id === id ? next : task)) };
}
