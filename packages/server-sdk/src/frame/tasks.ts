/**
 * An artifact's tasks, in `_tasks.json` at the top of its folder (version 1): `{version, next, tasks: [{id: 'T-1',
 * title, state, createdBy, declared?, createdAt, updatedAt, history: [{at, by, declared?, type, text?, before,
 * after}]}]}`. The shapes an agent or a page is given are the protocol's `tasks.ts`.
 *
 * - The history is written here, in the same replacement of the file as the change it tells of, with what was before
 *   and after. There is no way to change or remove an entry, and a caller that sends one is not read.
 * - `by` is the server's word on who acted ({@link TaskActor}), given by the code that checked the caller; the name a
 *   caller gives itself is `declared`, apart.
 * - A new task is `aberta`. An agent's first comment on one makes it `fazendo`; finishing makes it `feita`; reopening
 *   makes it `aberta` again. Finishing one that is done, or reopening one that is not, writes nothing (but a text that
 *   came with it, as a comment).
 * - A number is given once (`next` only grows). A file that is there and cannot be read is never written over: the
 *   history in it would be gone.
 * - Writes are kept apart as `comments.json`'s are ({@link lockedWrite}).
 */

import { TASKS_ACTION_PREFIX, TASKS_FILE, type Task, type TaskActor, type TaskChange, type TaskEvent, type TaskList, type TaskState, type TaskSummary, type TaskWho } from '@openartifactsai/protocol';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FrameError, LINK_GUARD, type PathGuard } from './files.ts';
import { lockedWrite, replaceFile, type FileLock } from './locked-file.ts';

export const TASK_TITLE_MAX = 200;
export const TASK_TEXT_MAX = 4000;
export const TASK_NAME_MAX = 100;
/** Tasks an artifact may have, comments a task may have, and tasks one list gives. */
export const TASKS_MAX = 1000;
export const TASK_COMMENTS_MAX = 500;
export const TASK_LIST_MAX = 200;

const STATES: readonly TaskState[] = ['aberta', 'fazendo', 'feita'];
const KINDS: readonly TaskActor['kind'][] = ['owner', 'agent', 'viewer'];
const VIAS: readonly TaskActor['via'][] = ['site', 'link', 'computer'];

interface StoredEvent {
  at: string;
  by: TaskActor;
  declared?: string;
  type: TaskEvent['type'];
  text?: string;
  before: TaskEvent['before'];
  after: TaskEvent['after'];
}

interface StoredTask {
  id: string;
  title: string;
  state: TaskState;
  createdBy: TaskActor;
  declared?: string;
  createdAt: string;
  updatedAt: string;
  history: StoredEvent[];
}

interface TasksDoc {
  version: 1;
  next: number;
  tasks: StoredTask[];
}

/** Who acts: what the server checked, and the name the caller gave itself. */
export interface TaskBy {
  by: TaskActor;
  declared?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isState = (v: unknown): v is TaskState => STATES.includes(v as TaskState);
const isActor = (v: unknown): v is TaskActor =>
  isObject(v) && KINDS.includes(v.kind as TaskActor['kind']) && VIAS.includes(v.via as TaskActor['via']) && typeof v.id === 'string' && typeof v.name === 'string' && (v.user === undefined || typeof v.user === 'string');
const numberOf = (id: unknown): number => (typeof id === 'string' && /^T-[1-9]\d{0,8}$/.test(id) ? Number(id.slice(2)) : 0);

function isEvent(v: unknown): v is StoredEvent {
  const side = (s: unknown): boolean => s === null || (isObject(s) && isState(s.state));
  return isObject(v) && typeof v.at === 'string' && isActor(v.by) && ['created', 'comment', 'state'].includes(v.type as string) && side(v.before) && side(v.after) && (v.text === undefined || typeof v.text === 'string');
}

function isTask(v: unknown): v is StoredTask {
  return isObject(v) && numberOf(v.id) > 0 && typeof v.title === 'string' && isState(v.state) && isActor(v.createdBy) && typeof v.createdAt === 'string' && typeof v.updatedAt === 'string' && Array.isArray(v.history) && v.history.every(isEvent);
}

export class TaskStore {
  readonly root: string;
  readonly file: string;
  private readonly lock: FileLock;
  private readonly guard: PathGuard;

  /** `lock` and `guard`: as {@link CommentStore}'s. */
  constructor(root: string, options: { lock?: FileLock; guard?: PathGuard } = {}) {
    this.root = root;
    this.file = join(root, TASKS_FILE);
    this.lock = options.lock ?? 'file';
    this.guard = options.guard ?? LINK_GUARD;
  }

  /** The tasks not done yet, newest first; `all`: the done ones too, after them. */
  list({ all = false }: { all?: boolean } = {}): TaskList {
    const { tasks } = this.load();
    const counts: TaskList['counts'] = { aberta: 0, fazendo: 0, feita: 0 };
    for (const task of tasks) counts[task.state]++;
    const done = (task: StoredTask): number => (task.state === 'feita' ? 1 : 0);
    const wanted = tasks.filter((task) => all || !done(task)).sort((a, b) => done(a) - done(b) || numberOf(b.id) - numberOf(a.id));
    return { tasks: wanted.slice(0, TASK_LIST_MAX).map(summaryOf), counts, ...(wanted.length > TASK_LIST_MAX ? { more: true as const } : {}) };
  }

  get(id: unknown): Task {
    return viewOf(find(this.load(), id));
  }

  create(input: { title: unknown; text?: unknown } & TaskBy): TaskChange {
    const title = checkTitle(input.title);
    const text = checkText(input.text);
    const who = checkBy(input);
    return this.mutate((doc) => {
      if (doc.tasks.length >= TASKS_MAX) throw new FrameError('too_large', `An artifact has at most ${TASKS_MAX} tasks.`, 409);
      const id = `T-${doc.next}`;
      if (numberOf(id) === 0) throw new FrameError('too_large', 'No more task numbers are available for this artifact.', 409);
      const at = new Date().toISOString();
      const task: StoredTask = {
        id,
        title,
        state: 'aberta',
        createdBy: who.by,
        ...(who.declared ? { declared: who.declared } : {}),
        createdAt: at,
        updatedAt: at,
        history: [{ at, ...who, type: 'created', ...(text ? { text } : {}), before: null, after: { title, state: 'aberta' } }],
      };
      doc.next += 1;
      doc.tasks.push(task);
      return { task, changed: true };
    });
  }

  comment(id: unknown, input: { text: unknown } & TaskBy): TaskChange {
    const text = checkText(input.text);
    if (!text) throw new FrameError('invalid_argument', 'A comment needs text.');
    const who = checkBy(input);
    return this.mutate((doc) => {
      const task = find(doc, id);
      const at = say(task, text, who);
      if (who.by.kind === 'agent' && task.state === 'aberta') move(task, 'fazendo', who, at);
      return { task, changed: true };
    });
  }

  finish(id: unknown, input: { text?: unknown } & TaskBy): TaskChange {
    return this.turn(id, 'feita', (state) => state !== 'feita', input);
  }

  reopen(id: unknown, input: { text?: unknown } & TaskBy): TaskChange {
    return this.turn(id, 'aberta', (state) => state === 'feita', input);
  }

  /** Moves a task to `to` when `needed` says so. One that is so already keeps what was said, as a comment. */
  private turn(id: unknown, to: TaskState, needed: (state: TaskState) => boolean, input: { text?: unknown } & TaskBy): TaskChange {
    const text = checkText(input.text);
    const who = checkBy(input);
    return this.mutate((doc) => {
      const task = find(doc, id);
      if (needed(task.state)) move(task, to, who, new Date().toISOString(), text);
      else if (text) say(task, text, who);
      else return { task, changed: false };
      return { task, changed: true };
    });
  }

  /** The file as it is; none yet: no tasks. One that is there and is not whole is refused, for reading and for writing. */
  private load(): TasksDoc {
    const refuse = (): FrameError => new FrameError('unavailable', `${TASKS_FILE} is there and cannot be read as this artifact's tasks. Nothing was changed.`, 409);
    if (!this.guard.inside(this.root, this.file)) throw new FrameError('read_only_path', `${TASKS_FILE} leads out of the artifact folder (a link).`, 403);
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, next: 1, tasks: [] };
      throw refuse();
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      throw refuse();
    }
    if (!isObject(doc) || doc.version !== 1 || !Array.isArray(doc.tasks) || !doc.tasks.every(isTask)) throw refuse();
    const numbers = doc.tasks.map((task) => numberOf(task.id));
    if (new Set(numbers).size !== numbers.length) throw refuse();
    const next = typeof doc.next === 'number' && Number.isSafeInteger(doc.next) ? doc.next : 1;
    return { version: 1, next: numbers.reduce((most, n) => Math.max(most, n + 1), Math.max(1, next)), tasks: doc.tasks };
  }

  /** Reads, applies `fn` and replaces the file, all under the lock. */
  private mutate(fn: (doc: TasksDoc) => { task: StoredTask; changed: boolean }): TaskChange {
    return lockedWrite(this.file, this.lock, () => {
      const doc = this.load();
      const { task, changed } = fn(doc);
      if (changed) replaceFile(this.root, TASKS_FILE, `${JSON.stringify(doc, null, 2)}\n`);
      return { task: viewOf(task), changed };
    });
  }
}

/** Adds what was said to a task's history; answers when. */
function say(task: StoredTask, text: string, who: { by: TaskActor; declared?: string }): string {
  if (task.history.filter((e) => e.type === 'comment').length >= TASK_COMMENTS_MAX) {
    throw new FrameError('too_large', `A task has at most ${TASK_COMMENTS_MAX} comments. Open another one.`, 409);
  }
  const at = new Date().toISOString();
  task.history.push({ at, ...who, type: 'comment', text, before: null, after: null });
  task.updatedAt = at;
  return at;
}

function move(task: StoredTask, to: TaskState, who: { by: TaskActor; declared?: string }, at: string, text = ''): void {
  task.history.push({ at, ...who, type: 'state', ...(text ? { text } : {}), before: { state: task.state }, after: { state: to } });
  task.state = to;
  task.updatedAt = at;
}

function find(doc: TasksDoc, id: unknown): StoredTask {
  const wanted = String(id ?? '').trim().toUpperCase();
  const task = doc.tasks.find((t) => t.id === wanted);
  if (!task) throw new FrameError('not_found', `No task ${JSON.stringify(String(id ?? '').slice(0, 40))} here: a task is named as in the list, such as T-1.`, 404);
  return task;
}

function checkTitle(title: unknown): string {
  const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
  if (!text) throw new FrameError('invalid_argument', 'A task needs a title.');
  if (text.length > TASK_TITLE_MAX) throw new FrameError('invalid_argument', `A task's title is at most ${TASK_TITLE_MAX} characters.`);
  return text;
}

function checkText(text: unknown): string {
  if (text === undefined || text === null) return '';
  if (typeof text !== 'string') throw new FrameError('invalid_argument', 'text is text.');
  if (text.length > TASK_TEXT_MAX) throw new FrameError('invalid_argument', `A task's text is at most ${TASK_TEXT_MAX} characters.`);
  return text.trim();
}

const nameOf = (value: string): string => value.replace(/\s+/g, ' ').trim().slice(0, TASK_NAME_MAX);

/** The server's word on who acts, as it is kept. Without one nothing is written: a change is always someone's. */
function checkBy(input: TaskBy): { by: TaskActor; declared?: string } {
  if (!isActor(input.by)) throw new FrameError('invalid_argument', 'A task changes only for someone the server knows.');
  const { kind, id, name, via, user } = input.by;
  const declared = typeof input.declared === 'string' ? nameOf(input.declared) : '';
  return { by: { kind, id: id.slice(0, 200), name: nameOf(name), via, ...(user ? { user: nameOf(user) } : {}) }, ...(declared ? { declared } : {}) };
}

function whoOf(by: TaskActor, declared?: string): TaskWho {
  return { kind: by.kind, name: by.name, via: by.via, ...(by.user ? { user: by.user } : {}), ...(declared ? { declared } : {}) };
}

function summaryOf(task: StoredTask): TaskSummary {
  return {
    id: task.id,
    title: task.title,
    state: task.state,
    created_by: whoOf(task.createdBy, task.declared),
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    comments: task.history.filter((e) => e.type === 'comment').length,
  };
}

function viewOf(task: StoredTask): Task {
  return {
    ...summaryOf(task),
    history: task.history.map((e) => ({ at: e.at, who: whoOf(e.by, e.declared), type: e.type, ...(e.text ? { text: e.text } : {}), before: e.before, after: e.after })),
  };
}

/**
 * Runs one of the reserved actions `open-artifacts.tasks.list|create|comment|finish|reopen` (what `ArtifactComments`
 * calls) on an artifact's store. `args.by` is the actor as the caller's code checked it: the agent tools and a site's
 * Link route put it there themselves, over whatever came. Null: no such action.
 */
export function runTaskAction(store: TaskStore, name: string, args: Record<string, unknown>): TaskList | { task: Task } | TaskChange | null {
  const by = { by: args.by as TaskActor, declared: args.declared };
  switch (name.startsWith(TASKS_ACTION_PREFIX) ? name.slice(TASKS_ACTION_PREFIX.length) : '') {
    case 'list':
      return args.task === undefined ? store.list({ all: args.all === true }) : { task: store.get(args.task) };
    case 'create':
      return store.create({ title: args.title, text: args.text, ...by });
    case 'comment':
      return store.comment(args.task, { text: args.text, ...by });
    case 'finish':
      return store.finish(args.task, { text: args.text, ...by });
    case 'reopen':
      return store.reopen(args.task, { text: args.text, ...by });
    default:
      return null;
  }
}
