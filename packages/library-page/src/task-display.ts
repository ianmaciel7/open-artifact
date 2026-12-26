/**
 * What the Tasks tab's Display panel holds, and the order it puts the tasks in. The browser keeps the choice under
 * {@link TASK_DISPLAY_KEY}.
 */
import { SITE_TASK_PRIORITIES, type SiteTask } from '@openartifactsai/protocol';
import { holderName } from './tasks-view.ts';

/** What the Display panel holds. */
export type TaskView = 'list' | 'board';
export type TaskOrder = 'recent' | 'priority' | 'due' | 'title';
export const TASK_MARKS = ['priority', 'status', 'folder', 'due', 'when', 'holder'] as const;
export type TaskMark = (typeof TASK_MARKS)[number];
export const TASK_FILTER_FIELDS = ['priority', 'holder', 'folder'] as const;
export type TaskFilterField = (typeof TASK_FILTER_FIELDS)[number];
/** One filter: the tasks whose `field` is `value` (or is not, with `not`). An empty value is "none": no priority, no agent, no folder. */
export interface TaskFilter { field: TaskFilterField; not: boolean; value: string }
export interface TaskDisplay { view: TaskView; order: TaskOrder; done: boolean; empty: boolean; hide: TaskMark[]; filters: TaskFilter[] }
export const TASK_DISPLAY_KEY = 'oa.tasks.display';
export const TASK_DISPLAY: TaskDisplay = { view: 'list', order: 'recent', done: false, empty: true, hide: [], filters: [] };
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
      filters: readFilters(kept.filters),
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

/** The kept filters this version knows: one a field at most, the first one said. */
function readFilters(kept: unknown): TaskFilter[] {
  if (!Array.isArray(kept)) return [];
  const filters: TaskFilter[] = [];
  for (const one of kept as Partial<TaskFilter>[]) {
    if (!one || typeof one !== 'object' || typeof one.value !== 'string') continue;
    if (!TASK_FILTER_FIELDS.includes(one.field as TaskFilterField) || filters.some((filter) => filter.field === one.field)) continue;
    if (one.field === 'priority' && one.value !== '' && !(SITE_TASK_PRIORITIES as readonly string[]).includes(one.value)) continue;
    filters.push({ field: one.field as TaskFilterField, not: one.not === true, value: one.value.slice(0, 200) });
  }
  return filters;
}

/** What a task has in `field`, as a filter's value: the folder's id, the agent's name as the row says it. */
export function taskFilterValue(task: SiteTask, field: TaskFilterField): string {
  if (field === 'priority') return task.priority ?? '';
  if (field === 'folder') return task.folder?.id ?? '';
  return holderName(task);
}

/** The tasks every filter keeps. */
export function filterTasks(tasks: readonly SiteTask[], filters: readonly TaskFilter[]): SiteTask[] {
  return tasks.filter((task) => filters.every((filter) => (taskFilterValue(task, filter.field) === filter.value) !== filter.not));
}

/** The values `field` has among `tasks`, each with how many tasks have it, most first; "none" comes last. */
export function taskFilterValues(tasks: readonly SiteTask[], field: TaskFilterField): { value: string; label: string; count: number }[] {
  const found = new Map<string, { value: string; label: string; count: number }>();
  for (const task of tasks) {
    const value = taskFilterValue(task, field);
    const entry = found.get(value) ?? { value, label: field === 'folder' ? (task.folder?.name ?? '') : value, count: 0 };
    entry.count += 1;
    found.set(value, entry);
  }
  return [...found.values()].sort((a, b) => Number(a.value === '') - Number(b.value === '') || b.count - a.count || a.label.localeCompare(b.label));
}

