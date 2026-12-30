// A slow operation can still answer a liveness probe. Never retire a host
// solely because one command ran past its deadline.
export function watchPluginHost(send: (id: number) => void, stalled: () => void) {
  let serial = 0;
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;

  function arm() {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = setTimeout(stalled, 5_000);
      timer.unref?.();
      try {
        send(++serial);
      } catch {
        // The exit event may already be queued. Keep the same grace period.
      }
    }, 20_000);
    timer.unref?.();
  }

  arm();
  return {
    heartbeat: arm,
    pong(id: unknown) {
      if (id === serial) arm();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
