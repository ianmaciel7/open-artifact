/**
 * Pure helpers for `TasksView` (`components/TasksView.tsx`): verified actor naming,
 * monotonic stale-response guarding for `list()`, and closed-task history merging.
 */
import type { SiteTask, SiteTaskActor } from '@openartifactsai/protocol';

/** The verified connection or owner name, with the agent's self-asserted `says` beside it when distinct. */
export function actorName(actor: Pick<SiteTaskActor, 'name' | 'says'>): string {
  const says = actor.says?.trim();
  return says && says !== actor.name ? `${actor.name} (${says})` : actor.name;
}

/** Who has a task, as the row says it: always the verified connection name, with `says` beside it when distinct. */
export const holderName = (task: SiteTask): string => (task.holder ? actorName(task.holder) : '');

/** Guards async list loads so stale responses or errors never overwrite a newer load or an unmounted view. */
export function createTaskListGuard() {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: (seq: number) => seq === current,
    invalidate: () => { current += 1; },
  };
}

/**
 * Merges a refreshed task copy into the dialog's current view without letting a history-less background poll
 * overwrite fetched history for the same task version (`id` + `etag`).
 */
export function mergeTaskView(current: SiteTask, incoming: SiteTask): SiteTask {
  if (current.id !== incoming.id) return incoming;
  if (incoming.etag < current.etag) return current;
  if (incoming.etag > current.etag) return incoming;
  if (incoming.history === undefined && current.history !== undefined) {
    return { ...incoming, history: current.history };
  }
  return incoming;
}

/**
 * Inserts a new task at the front or merges into the matching row by `id` via {@link mergeTaskView},
 * so a stale lower-`etag` mutation response never regresses a newer row already on screen and equal-`etag`
 * updates keep already-fetched history.
 */
export function mergeTaskList(tasks: readonly SiteTask[], incoming: SiteTask): SiteTask[] {
  return tasks.some((one) => one.id === incoming.id)
    ? tasks.map((one) => (one.id === incoming.id ? mergeTaskView(one, incoming) : one))
    : [incoming, ...tasks];
}
