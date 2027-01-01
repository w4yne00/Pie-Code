import { describe, expect, it, vi } from "vitest";
import { DelegationScheduler } from "./delegation-scheduler.js";

describe("DelegationScheduler", () => {
  it("reports a failed worker and admits the next queued worker", async () => {
    const scheduler = new DelegationScheduler(1);
    const signal = new AbortController().signal;
    const failure = new Error("fixture failure");
    const fail = vi.fn();
    let rejectWorker: (error: Error) => void = () => {};
    const first = new Promise<void>((_, reject) => { rejectWorker = reject; });
    const second = vi.fn(async () => {});
    expect(scheduler.submit(() => first, () => {}, signal, fail)).toBe(false);
    expect(scheduler.submit(second, () => {}, signal, fail)).toBe(true);
    rejectWorker(failure);
    await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
    expect(fail).toHaveBeenCalledWith(failure);
  });
});
