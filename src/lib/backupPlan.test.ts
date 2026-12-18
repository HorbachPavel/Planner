import { describe, expect, it } from "vitest";
import { compareWithBackup, expiredBackups } from "./backupPlan";
import { addPerson, addTask, emptyDocument, patchTask } from "./plannerDocument";

describe("backups", () => {
  it("keeps the newest copies and removes the rest", () => {
    const ids = ["2026-12-01", "2026-12-03", "2026-12-02", "2026-12-03-before-restore"];
    expect(expiredBackups(ids, 2)).toEqual(["2026-12-02", "2026-12-01"]);
    expect(expiredBackups(ids.slice(0, 1), 2)).toEqual([]);
  });

  it("finds tasks that are done in the copy but open now", () => {
    let backup = addTask(emptyDocument(), { title: "Done before", horizon: "today", list: "work" });
    backup = addTask(backup, { title: "Still open", horizon: "today", list: "work" });
    const [doneBefore] = backup.tasks;
    backup = patchTask(backup, doneBefore.id, { status: "done" });
    let current = patchTask(backup, doneBefore.id, { status: "planned" });
    current = addPerson({ ...current, tasks: current.tasks.slice(0, 1) }, "New card");
    expect(compareWithBackup(current, backup)).toEqual({ reopened: ["Done before"], missingNow: 1, addedSince: 1 });
  });
});
