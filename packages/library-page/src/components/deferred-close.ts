export interface DeferredCloseHandle {
  schedule(fn: () => void): void;
  cancel(): void;
}

/** Schedules a deferred menu close/focus action and cancels any prior or unmounted callback. */
export function createDeferredClose(
  setTimer: (fn: () => void) => ReturnType<typeof setTimeout> = (fn) => setTimeout(fn),
  clearTimer: (id: ReturnType<typeof setTimeout>) => void = (id) => clearTimeout(id),
): DeferredCloseHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let token = 0;
  const cancel = (): void => {
    token++;
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };
  return {
    schedule(fn) {
      cancel();
      const current = token;
      let settled = false;
      const id = setTimer(() => {
        settled = true;
        if (current !== token) return;
        timer = null;
        fn();
      });
      if (!settled) timer = id;
    },
    cancel,
  };
}
