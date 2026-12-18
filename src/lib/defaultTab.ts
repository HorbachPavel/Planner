import type { TaskList } from "./plannerDocument";

/** After being away this long, the app picks the tab again as if it was just opened. */
export const tabResetAfterMs = 30 * 60 * 1000;

/** Personal on Saturday and Sunday and in the evening (19:00 to 02:00), Work the rest of the time. */
export function defaultTab(now = new Date()): TaskList {
  const day = now.getDay(); // 0 = Sunday, 6 = Saturday
  const hour = now.getHours();
  return day === 0 || day === 6 || hour >= 19 || hour < 2 ? "personal" : "work";
}
