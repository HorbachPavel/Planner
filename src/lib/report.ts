import { fromBase64, seal } from "./keys";
import { viewTasks, type Horizon, type PlannerDocument } from "./plannerDocument";

// The report: a short list of the tasks from the Telegram bot, so the bot can answer "what is with my tasks?".
//
// - It has only the tasks the bot itself has sent. The bot can't read the rest of the list.
// - It is locked with a key made by the bot. The key comes with every task from the bot (`reportKey`).
// - The bot has its own copy of the unlocking code (telegram-bot/worker.js): the format must stay the same.

/** Done tasks are in the report for two weeks. The bot checks this again, because a report may be old. */
export const reportDays = 14;

export type Report = {
  version: 1;
  updatedAt: string;
  tasks: Array<{ title: string; horizon: Horizon; completedAt: string | null }>;
};

/** Returns null if no task has brought a key yet. */
export function createReport(doc: PlannerDocument, now = new Date()): { key: string; report: Report } | null {
  const family = viewTasks(doc).filter((task) => task.origin === "family");
  // The newest one: the key changes if the bot gets a new token.
  const [latest] = family.filter((task) => task.reportKey).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!latest) return null;
  const oldest = now.getTime() - reportDays * 24 * 60 * 60 * 1000;
  const tasks = family
    .filter((task) => task.status !== "done" || Date.parse(task.completedAt ?? "") >= oldest)
    .map((task) => ({ title: task.title, horizon: task.horizon, completedAt: task.status === "done" ? task.completedAt : null }));
  return { key: latest.reportKey!, report: { version: 1, updatedAt: now.toISOString(), tasks } };
}

export async function sealReport(uid: string, key: string, report: Report): Promise<string> {
  const reportKey = await crypto.subtle.importKey("raw", fromBase64(key), "AES-GCM", false, ["encrypt"]);
  return seal(reportKey, new TextEncoder().encode(JSON.stringify(report)), `${uid}/report`);
}

/** Saves the report when something in it has changed. `write` gets null when there is nothing to report any more. */
export function createReportSender(uid: string, write: (sealed: string | null) => Promise<void>) {
  let last: string | null = null;
  let queue: Promise<void> = Promise.resolve();

  return {
    update(doc: PlannerDocument) {
      const next = createReport(doc);
      const content = next && JSON.stringify([next.key, next.report.tasks]);
      if (content === last) return;
      last = content;
      const failed = () => {
        // For example, the Firestore rules are not updated yet: tried again with the next change.
        if (last === content) last = null;
      };
      // Sealing takes a moment; the queue keeps the order. Writing is not awaited: without a connection it takes long.
      queue = queue.then(async () => {
        const sealed = next && await sealReport(uid, next.key, next.report);
        write(sealed).catch(failed);
      }).catch(failed);
    },
  };
}
