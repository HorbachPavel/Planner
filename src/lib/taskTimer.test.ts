import { describe, expect, it } from "vitest";
import { decodeStored, diffDocuments, importDocument } from "./plannerChanges";
import { addTask, emptyDocument, patchTask, reorderTasks, type PlannerDocument } from "./plannerDocument";
import { extendEstimate, hasTimer, isRunning, pauseTimer, resetTimer, spentSecondsAt, startTimer, timerView } from "./taskTimer";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 26, 10, minutes));

function list(): { doc: PlannerDocument; a: string; b: string; home: string } {
  let doc = addTask(emptyDocument(), { title: "A", horizon: "today", list: "work", estimateMinutes: 30 }, at(0));
  doc = addTask(doc, { title: "B", horizon: "today", list: "work" }, at(0));
  doc = addTask(doc, { title: "Home", horizon: "today", list: "personal" }, at(0));
  const [a, b, home] = doc.tasks.map((task) => task.id);
  return { doc, a, b, home };
}
const get = (doc: PlannerDocument, id: string) => doc.tasks.find((task) => task.id === id)!;

describe("task timer", () => {
  it("adds up the time over a pause", () => {
    const { doc, a } = list();
    let next = pauseTimer(startTimer(doc, a, at(0)), a, at(10));
    expect(spentSecondsAt(get(next, a), at(50).getTime())).toBe(600);
    expect(get(next, a).status).toBe("in_progress");
    next = startTimer(next, a, at(50));
    expect(timerView(get(next, a), at(55).getTime())).toEqual({ text: "15 min left", progress: 0.5, over: false });
  });

  it("starting again does not restart a running timer", () => {
    const { doc, a } = list();
    const running = startTimer(doc, a, at(0));
    expect(startTimer(running, a, at(5))).toBe(running);
  });

  it("runs one timer at a time, also across the lists", () => {
    const { doc, a, b, home } = list();
    let next = startTimer(startTimer(doc, a, at(0)), b, at(5));
    expect(get(next, a)).toMatchObject({ status: "planned", spentSeconds: 300, timerStartedAt: null });
    next = startTimer(next, home, at(8));
    expect(get(next, b)).toMatchObject({ status: "in_progress", spentSeconds: 180, timerStartedAt: null });
    expect(isRunning(get(next, home))).toBe(true);
  });

  it("shows the time over the estimate and extends it from now", () => {
    const { doc, a } = list();
    const next = startTimer(doc, a, at(0));
    expect(timerView(get(next, a), at(30).getTime()).text).toBe("Time is up");
    expect(timerView(get(next, a), at(55).getTime())).toEqual({ text: "+25 min", progress: 1, over: true });
    expect(timerView(get(extendEstimate(next, a, at(55)), a), at(55).getTime()).text).toBe("10 min left");
  });

  it("counts up without an estimate", () => {
    const { doc, b } = list();
    expect(timerView(get(startTimer(doc, b, at(0)), b), at(12).getTime())).toEqual({ text: "12 min", progress: null, over: false });
  });

  it("stops when the task is done or moved to another day", () => {
    const { doc, a, b } = list();
    const running = startTimer(doc, a, at(0));
    expect(get(patchTask(running, a, { status: "done" }, at(7)), a)).toMatchObject({ spentSeconds: 420, timerStartedAt: null });
    expect(get(patchTask(running, a, { horizon: "tomorrow" }, at(7)), a)).toMatchObject({ status: "planned", spentSeconds: 420, timerStartedAt: null });
    const dragged = reorderTasks(running, [a, b], { movedId: a, horizon: "later" }, at(7));
    expect(get(dragged, a)).toMatchObject({ status: "planned", spentSeconds: 420, timerStartedAt: null });
    expect(isRunning(get(patchTask(running, a, { title: "New" }, at(7)), a))).toBe(true);
  });

  it("reset forgets the time but keeps the estimate", () => {
    const { doc, a } = list();
    const next = get(resetTimer(startTimer(doc, a, at(0)), a, at(5)), a);
    expect(hasTimer(next)).toBe(false);
    expect(next).toMatchObject({ status: "planned", estimateMinutes: 30 });
  });

  it("writes the removal of an estimate, and reads tasks saved before estimates existed", () => {
    const { doc, a } = list();
    const cleared = patchTask(doc, a, { estimateMinutes: null }, at(1));
    expect(diffDocuments(doc, cleared).tasks?.[a]).toMatchObject({ estimateMinutes: null });
    const old = decodeStored({ version: 1, tasks: { x: { id: "x", title: "Old" } } });
    expect(old.tasks[0]).toMatchObject({ estimateMinutes: null, spentSeconds: 0, timerStartedAt: null });
  });

  it("does not import a running timer", () => {
    const { doc, a } = list();
    const imported = importDocument(emptyDocument(), startTimer(doc, a, at(0)), at(5)).document;
    expect(isRunning(get(imported, a))).toBe(false);
  });
});
