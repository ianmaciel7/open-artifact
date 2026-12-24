/**
 * An artifact's tasks, as everyone who handles them names them: the file they are kept in, the reserved actions that
 * reach them, and what an action answers. The rules and the store are server-sdk's `frame/tasks.ts`; the agent's side
 * is `ArtifactComments` (`task_list`, `task_create`, `task_comment`, `task_finish`, `task_reopen`).
 *
 * The history of a task is written by the server that holds the artifact, in the same write as the change it tells of.
 * So nobody else writes the file: a sync, a publish of files and a page are refused ({@link isTasksPath}).
 */

/** The file, at the top of the artifact's folder. A name that starts with `_` is never a page's own. */
export const TASKS_FILE = '_tasks.json';

/**
 * Whether a path of the artifact's folder (forward slashes) is the tasks' file, one of its temp or lock files, or
 * under its name, as a disk may read it: a folder on macOS or Windows ignores case, and Windows drops dots and spaces
 * at the end of a name and may give it a short one (`_TASKS~1.JSO`).
 */
export function isTasksPath(path: string): boolean {
  const name = (path.split('/')[0] ?? '').toLowerCase().replace(/[. ]+$/, '');
  return name === TASKS_FILE || name.startsWith(`${TASKS_FILE}.`) || name.startsWith(`${TASKS_FILE}:`) || name.startsWith(`.${TASKS_FILE}.`) || /^_tasks~\d+(\.jso)?$/.test(name);
}

/** The start of the reserved actions that reach the tasks. */
export const TASKS_ACTION_PREFIX = 'open-artifacts.tasks.';

/** Open, being worked on, done. */
export type TaskState = 'aberta' | 'fazendo' | 'feita';

/**
 * Who acted, as the server knows it, never as the caller says it: the artifact's owner, an agent's session, or anyone
 * else let in (`viewer`). `via`: what the server knows it by: `site` (a signed-in person, or the token of an agent's
 * connection), `link` (the token of the owner's linked computer) or `computer` (this computer's own program, which
 * takes its harnesses' word for which session calls).
 */
export interface TaskActor {
  kind: 'owner' | 'agent' | 'viewer';
  /** The person's, the connection's or the session's id. Kept in the file, never shown. */
  id: string;
  name: string;
  via: 'site' | 'link' | 'computer';
  /** An agent's: the person whose connection it is. */
  user?: string;
}

/** {@link TaskActor} as it is shown: without its id. `declared` is the name the caller gave itself, a label only. */
export interface TaskWho {
  kind: TaskActor['kind'];
  name: string;
  via: TaskActor['via'];
  user?: string;
  declared?: string;
}

/** One entry of a task's history: what was, and what is. Never changed or removed. */
export interface TaskEvent {
  at: string;
  who: TaskWho;
  type: 'created' | 'comment' | 'state';
  /** A comment's text, or what was said on finishing or reopening. */
  text?: string;
  before: { state: TaskState } | null;
  after: { title?: string; state: TaskState } | null;
}

/** A task in a list. */
export interface TaskSummary {
  /** `T-1`, `T-2`…: a number of this artifact's own, never given twice. */
  id: string;
  title: string;
  state: TaskState;
  created_by: TaskWho;
  created_at: string;
  updated_at: string;
  comments: number;
}

/** A task with its whole history, oldest first. */
export interface Task extends TaskSummary {
  history: TaskEvent[];
}

/** What a list answers: the tasks asked for, newest first, and how many there are in each state. */
export interface TaskList {
  tasks: TaskSummary[];
  counts: Record<TaskState, number>;
  /** More match than are listed here. */
  more?: true;
}

/** What a change answers. `changed: false`: the task was so already, and nothing was written. */
export interface TaskChange {
  task: Task;
  changed: boolean;
}
