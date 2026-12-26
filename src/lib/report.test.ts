import { describe, expect, it, vi } from "vitest";
import { addTask, emptyDocument, patchTask, type PlannerDocument } from "./plannerDocument";
import { createReport, createReportSender } from "./report";

const key = btoa("k".repeat(32));
const now = new Date("2026-12-27T12:00:00Z");

/** Own task, and two from the bot: the first one is from before the reports and has no key. */
function sample(): PlannerDocument {
  let doc = addTask(emptyDocument(), { title: "Own secret", horizon: "today", list: "personal" }, now);
  doc = addTask(doc, { title: "Old", horizon: "later", list: "personal" }, now);
  doc = addTask(doc, { title: "Vase", horizon: "print", list: "personal" }, now);
  const [own, old, vase] = doc.tasks;
  return { ...doc, tasks: [own, { ...old, origin: "family" }, { ...vase, origin: "family", reportKey: key }] };
}

describe("report for the bot", () => {
  it("has only the tasks from the bot", () => {
    expect(createReport(sample(), now)).toEqual({ key, report: { version: 1, updatedAt: now.toISOString(), tasks: [
      { title: "Old", horizon: "later", completedAt: null },
      { title: "Vase", horizon: "print", completedAt: null },
    ] } });
  });

  it("keeps done tasks for two weeks", () => {
    const doc = sample();
    const doneAt = (day: string) => createReport(patchTask(doc, doc.tasks[1].id, { status: "done" }, new Date(day)), now)!.report.tasks.length;
    expect(doneAt("2026-12-14T12:00:00Z")).toBe(2);
    expect(doneAt("2026-12-12T12:00:00Z")).toBe(1);
  });

  it("is not made without a key", () => {
    const doc = sample();
    expect(createReport({ ...doc, tasks: doc.tasks.slice(0, 2) }, now)).toBeNull();
  });

  it("is saved only when it changes, and again after a failure", async () => {
    const write = vi.fn(async () => undefined as void);
    const sender = createReportSender("pavel", write);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    const doc = sample();
    write.mockRejectedValueOnce(new Error("denied"));
    sender.update(doc);
    await settle();
    sender.update(doc);
    await settle();
    expect(write).toHaveBeenCalledTimes(2);
    sender.update(patchTask(doc, doc.tasks[0].id, { title: "Other" }));
    await settle();
    expect(write).toHaveBeenCalledTimes(2);
    sender.update(patchTask(doc, doc.tasks[2].id, { status: "done" }));
    await settle();
    expect(write).toHaveBeenCalledTimes(3);
    sender.update(emptyDocument());
    await settle();
    expect(write).toHaveBeenLastCalledWith(null);
  });
});
