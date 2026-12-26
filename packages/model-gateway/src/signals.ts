/** Timers that abort a signal with a reason the caller can tell apart. */

/** Why a {@link Deadline} aborted. */
export type DeadlineReason = 'timeout' | 'idle';

/**
 * A signal that aborts when `parent` does or when a timer runs out. `reason()` says which (`null`: the parent, or not
 * aborted). `touch()` restarts the idle timer; `dispose()` clears the timers, and a
 * `touch()` after it does nothing.
 */
export interface Deadline {
  signal: AbortSignal;
  reason(): DeadlineReason | null;
  touch(): void;
  dispose(): void;
}

export function deadline(parent: AbortSignal, options: { timeoutMs?: number; idleMs?: number }): Deadline {
  const controller = new AbortController();
  let why: DeadlineReason | null = null;
  let disposed = false;
  let total: ReturnType<typeof setTimeout> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const clearTimers = (): void => {
    if (total) clearTimeout(total);
    if (idle) clearTimeout(idle);
    total = undefined;
    idle = undefined;
  };
  const fire = (reason: DeadlineReason): void => {
    if (controller.signal.aborted) return;
    clearTimers();
    why = reason;
    controller.abort(new Error(reason === 'idle' ? 'The model source went silent.' : 'The round ran out of time.'));
  };
  const onParent = (): void => {
    clearTimers();
    if (!controller.signal.aborted) controller.abort(parent.reason);
  };
  if (parent.aborted) onParent();
  else parent.addEventListener('abort', onParent, { once: true });
  if (options.timeoutMs && !controller.signal.aborted) total = setTimeout(() => fire('timeout'), options.timeoutMs);
  const touch = (): void => {
    if (!options.idleMs || disposed || controller.signal.aborted) return;
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => fire('idle'), options.idleMs);
  };
  touch();
  return {
    signal: controller.signal,
    reason: () => why,
    touch,
    dispose: () => {
      disposed = true;
      clearTimers();
      parent.removeEventListener('abort', onParent);
    },
  };
}
