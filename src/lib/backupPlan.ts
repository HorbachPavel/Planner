import type { PlannerDocument } from "./plannerDocument";

/** How many copies are kept; older ones are removed. */
export const keptBackups = 14;

/** Short facts about a copy, kept next to the list so the copies can be listed without reading them. */
export type BackupInfo = { createdAt: string; tasks: number; people: number };

/** The copies to remove: everything but the newest ones. Names start with the date, so newer sorts later. */
export function expiredBackups(ids: string[], keep = keptBackups): string[] {
  return [...ids].sort().reverse().slice(keep);
}

export type BackupComparison = {
  /** Titles of tasks that are done in the copy but not done now. */
  reopened: string[];
  /** Tasks and notes that are in the copy but not in the list now. */
  missingNow: number;
  /** Tasks and notes that were added after the copy was made. */
  addedSince: number;
};

export function compareWithBackup(current: PlannerDocument, backup: PlannerDocument): BackupComparison {
  const now = new Map(current.tasks.map((task) => [task.id, task]));
  const reopened = backup.tasks
    .filter((task) => task.status === "done" && now.has(task.id) && now.get(task.id)!.status !== "done")
    .map((task) => task.title);
  const currentIds = new Set([...current.tasks, ...current.people].map((item) => item.id));
  const backupIds = new Set([...backup.tasks, ...backup.people].map((item) => item.id));
  return {
    reopened,
    missingNow: [...backupIds].filter((id) => !currentIds.has(id)).length,
    addedSince: [...currentIds].filter((id) => !backupIds.has(id)).length,
  };
}
