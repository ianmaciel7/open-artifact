/**
 * What the Tasks tab's Display panel holds, and the order it puts the tasks in. The browser keeps the choice under
 * {@link TASK_DISPLAY_KEY}.
 */
import type { SiteTask } from '@openartifactsai/protocol';

/** What the Display panel holds. */
export type TaskView = 'list' | 'board';
export type TaskOrder = 'recent' | 'priority' | 'due' | 'title';
export const TASK_MARKS = ['priority', 'status', 'folder', 'due', 'when', 'holder'] as const;
export type TaskMark = (typeof TASK_MARKS)[number];
export interface TaskDisplay { view: TaskView; order: TaskOrder; done: boolean; empty: boolean; hide: TaskMark[] }
export const TASK_DISPLAY_KEY = 'oa.tasks.display';
export const TASK_DISPLAY: TaskDisplay = { view: 'list', order: 'recent', done: false, empty: true, hide: [] };
export const TASK_VIEWS: readonly TaskView[] = ['list', 'board'];
export const TASK_ORDERS: readonly TaskOrder[] = ['recent', 'priority', 'due', 'title'];

/** The kept choice, or the defaults: a browser without storage, or a value this version does not know, gives those. */
export function readTaskDisplay(raw: string | null): TaskDisplay {
  try {
    const kept = JSON.parse(raw ?? 'null') as Partial<TaskDisplay> | null;
    if (!kept || typeof kept !== 'object') return TASK_DISPLAY;
    return {
      view: TASK_VIEWS.includes(kept.view as TaskView) ? (kept.view as TaskView) : TASK_DISPLAY.view,
      order: TASK_ORDERS.includes(kept.order as TaskOrder) ? (kept.order as TaskOrder) : TASK_DISPLAY.order,
      done: kept.done === true,
      empty: kept.empty !== false,
      hide: Array.isArray(kept.hide) ? TASK_MARKS.filter((mark) => (kept.hide as unknown[]).includes(mark)) : [],
    };
  } catch {
    return TASK_DISPLAY;
  }
}

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/** The tasks in the order the person chose. The site sends them most recently changed first. */
export function orderTasks(tasks: readonly SiteTask[], order: TaskOrder, locale: string): SiteTask[] {
  const list = [...tasks];
  if (order === 'priority') list.sort((a, b) => (PRIORITY_RANK[a.priority ?? ''] ?? 9) - (PRIORITY_RANK[b.priority ?? ''] ?? 9));
  else if (order === 'due') list.sort((a, b) => (a.due_on ?? '9999').localeCompare(b.due_on ?? '9999'));
  else if (order === 'title') list.sort((a, b) => a.title.localeCompare(b.title, locale));
  else list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return list;
}
