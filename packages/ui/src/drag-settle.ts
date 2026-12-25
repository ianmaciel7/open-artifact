/**
 * The delayed cleanup after a drag ends. Only the last one stands: a new drag cancels the pending timer, so that an
 * older one cannot clear the state of the drag in progress.
 */
export function createDragSettle() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    /** A new drag starts: the pending cleanup goes first, then `apply` sets the new drag's state. */
    begin(apply: () => void) {
      cancel();
      apply();
    },
    schedule(fn: () => void, ms: number) {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        fn();
      }, ms);
    },
    cancel,
  };
}

/** Only the pointer that owns the drag may cancel it; leaving the window cancels any active drag. */
export function isDragCancellation(pointer: number, event: { type: string; pointerId?: number }): boolean {
  return event.type === 'blur' || (event.type === 'pointercancel' && event.pointerId === pointer);
}
