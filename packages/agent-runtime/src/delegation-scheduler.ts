/** Limits concurrent delegates in one session while admitting excess work FIFO. */
export class DelegationScheduler {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  submit(start: () => Promise<void>, cancel: () => void, signal: AbortSignal): boolean {
    let queued = false;
    const onAbort = () => {
      const index = this.queue.indexOf(run);
      if (index < 0) return;
      this.queue.splice(index, 1);
      cancel();
    };
    const run = () => {
      signal.removeEventListener("abort", onAbort);
      this.active += 1;
      void start().catch(() => {
        process.stderr.write("[agent-runtime] delegation scheduler failed to settle a task\n");
      }).finally(() => {
        this.active -= 1;
        this.queue.shift()?.();
      });
    };
    if (signal.aborted) {
      cancel();
      return true;
    }
    if (this.active < this.limit) run();
    else {
      queued = true;
      this.queue.push(run);
      signal.addEventListener("abort", onAbort, { once: true });
    }
    return queued;
  }
}
