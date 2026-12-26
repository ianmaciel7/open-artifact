/**
 * Tasks kept by a hosted site (#510): what a person asked for, who is on it, and what waits for that person. They are
 * the person's own, across all their artifacts; a library folder can stand for a project. The tasks of one artifact
 * that its Dev panel lists (`_tasks.json`, #365) are another thing.
 *
 * - A task is in one of four states, in the Dev panel's words ({@link SITE_TASK_STATUSES}). While it waits for the
 *   person, {@link SiteTaskReason} says for what; once closed, {@link SiteTaskOutcome} says how.
 * - A task its owner wrote is queued, already allowed. One an agent opened waits for the owner first: no agent allows
 *   its own work.
 * - Only the owner closes a task as done. An agent's `finish` hands it back to be checked.
 * - The site writes the history, in the same transaction as each change. Nothing edits or deletes an entry. Who did it
 *   is who the site verified (the signed-in person, or the connection's name); the name an agent gives itself is kept
 *   apart (`says`).
 * - A task grants nothing: it never adds access to an artifact or a folder.
 *
 * Platform neutral: no Node or DOM APIs.
 */

/** The states, in the order the owner's page lists them: what waits for them comes first. */
export const SITE_TASK_STATUSES = ['voce', 'fazendo', 'fila', 'feito'] as const;
export type SiteTaskStatus = (typeof SITE_TASK_STATUSES)[number];

/** What a task in `voce` waits for: the owner's go-ahead (an agent opened it), or their check of a finished one. */
export type SiteTaskReason = 'aprovar' | 'conferir';

/** How a task in `feito` was closed: checked by its owner, refused before it started, or stopped. */
export type SiteTaskOutcome = 'feita' | 'recusada' | 'parada';

/** What the owner does to a task from their page. */
export const SITE_TASK_OWNER_ACTIONS = ['approve', 'refuse', 'stop', 'check', 'send_back', 'reopen', 'comment', 'set'] as const;
export type SiteTaskOwnerAction = (typeof SITE_TASK_OWNER_ACTIONS)[number];

/** What an agent does through `ArtifactTasks`. */
export const SITE_TASK_AGENT_ACTIONS = ['list', 'read', 'start', 'take', 'comment', 'edit', 'finish', 'release'] as const;
export type SiteTaskAgentAction = (typeof SITE_TASK_AGENT_ACTIONS)[number];

/** How much a task matters to its owner, the most first. A task has one or none. */
export const SITE_TASK_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export type SiteTaskPriority = (typeof SITE_TASK_PRIORITIES)[number];

/** A day as a task keeps it (`2026-12-30`): a real calendar day, no time and no zone. */
export function siteTaskDay(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const at = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== raw ? null : raw;
}

/** The kinds of history entry. `changed` is the owner's `set`; its text is `priority=high` or `due_on=2026-12-30` (an empty value for none), or `title` or `detail`. */
export type SiteTaskEventType = 'changed' | 'created' | 'approved' | 'refused' | 'taken' | 'comment' | 'finished' | 'released' | 'checked' | 'sent_back' | 'stopped' | 'reopened';

/** The most code points of a title. */
export const SITE_TASK_TITLE_MAX = 200;
/** The most code points of a detail, a comment, a result or another free text. */
export const SITE_TASK_TEXT_MAX = 4000;
/** The most code points of the name an agent gives itself. */
export const SITE_TASK_SAYS_MAX = 80;
/** The most tasks a person has that are not closed; a new one past it is refused. */
export const SITE_TASK_OPEN_MAX = 200;
/** The most history entries of one task; a comment past it is refused (state changes still go through). */
export const SITE_TASK_EVENTS_MAX = 300;
/** How many closed tasks a list gives, the newest first. */
export const SITE_TASK_CLOSED_LISTED = 50;

/** Who made a history entry, as the site verified it. */
export interface SiteTaskActor {
  /** The task's owner in their browser, or a connected agent of theirs. */
  kind: 'owner' | 'agent';
  /** The person's name, or the connection's name (what the owner allowed it as). */
  name: string;
  /** The name the agent gave itself: its own word, never checked. */
  says?: string;
}

/** One history entry. */
export interface SiteTaskEvent {
  seq: number;
  at: string;
  by: SiteTaskActor;
  type: SiteTaskEventType;
  text?: string;
  from?: SiteTaskStatus;
  to?: SiteTaskStatus;
}

/** A task as an answer holds it. */
export interface SiteTask {
  id: string;
  title: string;
  detail?: string;
  /** The folder it was filed under, while it exists; null for none. */
  folder: { id: string; name: string } | null;
  status: SiteTaskStatus;
  /** The owner's word on how much it matters; absent for none. */
  priority?: SiteTaskPriority;
  /** The day the owner wants it by; absent for none. It is a wish: nothing happens when it passes. */
  due_on?: string;
  /** While `voce`. */
  reason?: SiteTaskReason;
  /** While `feito`. */
  outcome?: SiteTaskOutcome;
  opened_by: SiteTaskActor;
  /** Who has it, while `fazendo`, and who finished it, while it waits to be checked. */
  holder?: SiteTaskActor;
  /** To an agent: whether the holder is the connection that asks. */
  held_by_you?: boolean;
  result?: string;
  where_to_see?: string;
  not_checked?: string;
  /** One more on every change: what a write's `etag` is checked against. */
  etag: number;
  created_at: string;
  updated_at: string;
  closed_at?: string;
  /** With a read of one task, and on the owner's page: every entry, oldest first. */
  history?: SiteTaskEvent[];
}

/** How many tasks a person has in each open state, and how many were closed as done since their day began. */
export interface SiteTaskCounts {
  voce: number;
  fazendo: number;
  fila: number;
  feito_today: number;
}

/** The owner's list (`GET /api/open-artifacts.tasks`). */
export interface SiteTaskList {
  tasks: SiteTask[];
  counts: SiteTaskCounts;
}

/** The app origin's task routes: the signed-in browser's only. */
export const SITE_TASK_ROUTES = {
  list: '/api/open-artifacts.tasks',
  read: '/api/open-artifacts.tasks.read',
  create: '/api/open-artifacts.tasks.create',
  act: '/api/open-artifacts.tasks.act',
} as const;

/** `POST tasks.create`. */
export interface SiteTaskCreateRequest {
  title: string;
  detail?: string;
  folder_id?: string | null;
  priority?: SiteTaskPriority | null;
  due_on?: string | null;
}

/** `POST tasks.act`. */
export interface SiteTaskActRequest {
  id: string;
  action: SiteTaskOwnerAction;
  text?: string;
  /** With `set`: a new title or detail. Left out, it stays. */
  title?: string;
  detail?: string | null;
  /** With `set`: the new priority, null for none. Left out, it stays. */
  priority?: SiteTaskPriority | null;
  /** With `set`: the new day, null for none. Left out, it stays. */
  due_on?: string | null;
  /** The task's `etag` as the page showed it: a change made meanwhile refuses the write (`conflict`, with the task as it is now). */
  etag?: number;
}

/** A task text as it is kept (trimmed, line ends as `\n`), or what is wrong with it. */
export function siteTaskText(raw: unknown, max: number): { text: string } | { problem: 'type' | 'characters' | 'too_long' } {
  if (typeof raw !== 'string') return { problem: 'type' };
  const text = raw.replace(/\r\n?/g, '\n').trim();
  // Control characters other than a line break and a tab have no place in plain text.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { problem: 'characters' };
  let length = 0;
  for (const _ of text) if (++length > max) return { problem: 'too_long' };
  return { text };
}

/** Whether `action` fits a task in this state, for the owner: the page offers only these, and the site takes only these. */
export function siteTaskOwnerMay(task: Pick<SiteTask, 'status' | 'reason'>, action: SiteTaskOwnerAction): boolean {
  switch (action) {
    case 'approve':
    case 'refuse':
      return task.status === 'voce' && task.reason === 'aprovar';
    case 'check':
    case 'send_back':
      return task.status === 'voce' && task.reason === 'conferir';
    case 'stop':
    case 'comment':
    case 'set':
      return task.status !== 'feito';
    case 'reopen':
      return task.status === 'feito';
  }
}
