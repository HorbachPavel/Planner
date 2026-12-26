import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimMs, createReceiptSender, undoMs } from "./receipts";

const start = new Date("2026-12-28T10:00:00Z");
const done = { id: "a", status: "done" as const, completedAt: start.toISOString(), receipt: "https://bot.example/done#ticket" };
const open = { ...done, status: "planned" as const, completedAt: null };

function setup() {
  const store = { claim: vi.fn(async () => true), clear: vi.fn(async () => undefined) };
  const send = vi.fn(async () => undefined);
  return { store, send, sender: createReceiptSender(store, send) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("receipts", () => {
  it("sends one message after the undo time and removes the receipt", async () => {
    const { store, send, sender } = setup();
    sender.update([done]);
    await vi.advanceTimersByTimeAsync(undoMs - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(done.receipt);
    expect(store.clear).toHaveBeenCalledWith("a");
    sender.update([{ ...done, receipt: "" }]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing if the task was reopened, deleted, or has no receipt", async () => {
    const { send, sender } = setup();
    sender.update([done]);
    await vi.advanceTimersByTimeAsync(undoMs / 2);
    sender.update([open, { ...done, id: "b", receipt: undefined }]);
    await vi.advanceTimersByTimeAsync(600_000);
    sender.update([done]);
    sender.update([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send when another device has claimed the task", async () => {
    const { store, send, sender } = setup();
    store.claim.mockResolvedValue(false);
    sender.update([done]);
    await vi.advanceTimersByTimeAsync(undoMs);
    expect(store.claim).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    sender.stop();
  });

  it("waits until a claim is too old", async () => {
    const { send, sender } = setup();
    sender.update([{ ...done, receiptClaimedAt: start.toISOString() }]);
    await vi.advanceTimersByTimeAsync(claimMs - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    sender.stop();
  });

  it("tries again after a failure and keeps the receipt until then", async () => {
    const { store, send, sender } = setup();
    send.mockRejectedValueOnce(new Error("offline"));
    sender.update([done]);
    await vi.advanceTimersByTimeAsync(undoMs);
    expect(store.clear).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.clear).toHaveBeenCalledTimes(1);
    sender.stop();
  });

  it("sends at once when the app is being closed", async () => {
    const { send, sender } = setup();
    sender.update([done]);
    sender.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    sender.stop();
  });
});
