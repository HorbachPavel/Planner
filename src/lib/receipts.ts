import type { StoredTask } from "./plannerDocument";

// Tells the bot that a task it sent is done; the bot then answers the original message in Telegram.
//
// - Such a task has a `receipt`: the address of the bot and a ticket for one message. It has no text of the task.
// - The receipt is removed after the message was sent, so every task gets at most one message.
// - A device first marks the task on the server ("claim"), so two open devices don't both send it.
//   If that device then disappears, another one may try again when the claim is too old.

/** Time to undo a task that was marked done by mistake. */
export const undoMs = 10_000;
export const claimMs = 60_000;
const retryMs = 15_000;

type ReceiptTask = Pick<StoredTask, "id" | "status" | "completedAt" | "receipt" | "receiptClaimedAt">;

export type ReceiptStore = {
  /** Returns false if the task is not done on the server, or another device is sending the message. */
  claim: (id: string) => Promise<boolean>;
  clear: (id: string) => Promise<void>;
};

export function hasWaitingReceipt(task: Partial<ReceiptTask>): boolean {
  return task.status === "done" && Boolean(task.receipt && task.completedAt);
}

export function isClaimed(task: Partial<ReceiptTask>, now: number): boolean {
  return now < claimEnd(task);
}

function claimEnd(task: Partial<ReceiptTask>): number {
  return task.receiptClaimedAt ? Date.parse(task.receiptClaimedAt) + claimMs : 0;
}

export function createReceiptSender(store: ReceiptStore, send: (receipt: string) => Promise<void> = sendReceipt) {
  let tasks: ReceiptTask[] = [];
  /** After every attempt: when this device may try the task again. */
  const notBefore = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;

  function readyAt(task: ReceiptTask, skipUndo: boolean): number {
    const undoEnd = skipUndo ? 0 : Date.parse(task.completedAt!) + undoMs;
    return Math.max(undoEnd, claimEnd(task), notBefore.get(task.id) ?? 0);
  }

  function plan() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const times = tasks.filter(hasWaitingReceipt).map((task) => readyAt(task, false));
    if (stopped || running || !times.length) return;
    timer = setTimeout(() => void run(false), Math.max(0, Math.min(...times) - Date.now()));
  }

  async function run(skipUndo: boolean) {
    if (running || stopped) return;
    running = true;
    for (const task of tasks.filter(hasWaitingReceipt)) {
      if (readyAt(task, skipUndo) > Date.now()) continue;
      notBefore.set(task.id, Date.now() + retryMs);
      try {
        if (!await store.claim(task.id)) continue;
        await send(task.receipt!);
        await store.clear(task.id);
      } catch {
        // No connection, or the bot does not answer: tried again later.
      }
    }
    running = false;
    plan();
  }

  return {
    update(next: ReceiptTask[]) {
      tasks = next;
      plan();
    },
    /** The app is being closed: don't wait for the undo time, the page may not run any more. */
    flush: () => void run(true),
    start() {
      stopped = false;
      plan();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/** Throws if it makes sense to try again later. */
export async function sendReceipt(receipt: string): Promise<void> {
  const [address, ticket] = receipt.split("#");
  if (!address.startsWith("https://") || !ticket) return;
  const response = await fetch(address, { method: "POST", body: ticket, keepalive: true });
  // 403: the ticket is no longer valid. 410: the message was deleted or the bot was blocked.
  if (!response.ok && response.status !== 403 && response.status !== 410) throw new Error(`The bot answered ${response.status}.`);
}
