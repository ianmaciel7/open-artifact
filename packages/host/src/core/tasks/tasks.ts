/**
 * Tasks kept by the site (#510, `site-tasks.ts` in the protocol; migration 30): the rows, and every rule of who may
 * do what to a task, the same for the owner's page (`app/tasks.ts`) and the agents' tool (`ArtifactTasks`,
 * `mcp/tools.ts`).
 *
 * - A task is its owner's. Their browser and the agents connected for them reach it; nobody else learns it exists.
 * - Each change is one transaction: the task's row, moved only from the state the caller saw, and its history entry,
 *   written only if the row moved. So two takes at once give one winner, and a change that did not happen leaves no
 *   entry. Nothing here edits or deletes an entry.
 * - Who did it comes from the request's session or token, never from its body. The name an agent gives itself (`as`)
 *   is kept apart, as `says`.
 * - A task grants nothing: no check of a role on an artifact or a folder reads this table.
 *
 * Plain SQL over the catalog's {@link SqlDriver}, in the SQLite/Postgres common subset. Pure: no Node APIs.
 */

import {
  SITE_TASK_CLOSED_LISTED,
  SITE_TASK_EVENTS_MAX,
  SITE_TASK_OPEN_MAX,
  SITE_TASK_SAYS_MAX,
  SITE_TASK_PRIORITIES,
  SITE_TASK_TEXT_MAX,
  SITE_TASK_TITLE_MAX,
  siteTaskDay,
  siteTaskOwnerMay,
  siteTaskText,
  type SiteTask,
  type SiteTaskActor,
  type SiteTaskCounts,
  type SiteTaskEvent,
  type SiteTaskEventType,
  type SiteTaskList,
  type SiteTaskOutcome,
  type SiteTaskOwnerAction,
  type SiteTaskPriority,
  type SiteTaskReason,
  type SiteTaskStatus,
} from '@openartifactsai/protocol';
import { randomId } from '../crypto.ts';
import { httpError, type BaseCtx } from '../http.ts';
import type { AgentPrincipal, SqlDriver, SqlStatement, SqlValue, UserPrincipal } from '../types.ts';

interface TaskDbRow {
  id: string;
  owner_user: string;
  folder_id: string | null;
  title: string;
  detail: string | null;
  status: string;
  priority: string | null;
  due_on: string | null;
  reason: string | null;
  outcome: string | null;
  opened_kind: string;
  opened_label: string;
  opened_says: string | null;
  request_key: string | null;
  holder_token: string | null;
  holder_label: string | null;
  holder_says: string | null;
  result: string | null;
  where_to_see: string | null;
  not_checked: string | null;
  etag: number;
  write_id: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

interface EventDbRow {
  task_id: string;
  seq: number;
  at: string;
  actor_kind: string;
  actor_id: string;
  actor_label: string;
  says: string | null;
  type: string;
  text: string | null;
  from_status: string | null;
  to_status: string | null;
}

/** Who makes a change: the owner in their browser, or one of their agents. */
type Actor = { kind: 'owner'; person: UserPrincipal } | { kind: 'agent'; agent: AgentPrincipal; says: string | null };

const ownerOf = (actor: Actor): string => (actor.kind === 'owner' ? actor.person.id : actor.agent.user.id);
const actorId = (actor: Actor): string => (actor.kind === 'owner' ? actor.person.id : actor.agent.id);
const actorLabel = (actor: Actor): string => (actor.kind === 'owner' ? actor.person.name : actor.agent.label);
const actorSays = (actor: Actor): string | null => (actor.kind === 'agent' ? actor.says : null);

const noTask = (): Error => httpError('not_found', 'No such task.', { status: 404 });
const invalid = (message: string, fix?: string): Error => httpError('invalid_argument', message, { status: 400, ...(fix ? { fix } : {}) });

const actorView = (kind: string, name: string, says: string | null): SiteTaskActor => ({ kind: kind === 'agent' ? 'agent' : 'owner', name, ...(says ? { says } : {}) });

function eventView(row: EventDbRow): SiteTaskEvent {
  return {
    seq: Number(row.seq),
    at: row.at,
    by: actorView(row.actor_kind, row.actor_label, row.says),
    type: row.type as SiteTaskEventType,
    ...(row.text !== null ? { text: row.text } : {}),
    ...(row.from_status ? { from: row.from_status as SiteTaskStatus } : {}),
    ...(row.to_status ? { to: row.to_status as SiteTaskStatus } : {}),
  };
}

/** A required text of a request, as it is kept; `what` names it in the refusal. */
function textOf(raw: unknown, what: string, max: number = SITE_TASK_TEXT_MAX): string {
  const checked = siteTaskText(raw, max);
  if ('problem' in checked) {
    throw invalid(checked.problem === 'too_long' ? `${what} is too long: at most ${max} characters.` : checked.problem === 'type' ? `${what} is text.` : `${what} holds a character plain text cannot.`);
  }
  if (!checked.text) throw invalid(`${what} is empty.`);
  return checked.text;
}

/** An optional text: null when left out or empty. */
function optionalText(raw: unknown, what: string, max: number = SITE_TASK_TEXT_MAX): string | null {
  if (raw === undefined || raw === null) return null;
  const checked = siteTaskText(raw, max);
  if ('problem' in checked) return textOf(raw, what, max);
  return checked.text || null;
}

/** A priority of a request: one of the four, or null for none. */
function priorityOf(raw: unknown): SiteTaskPriority | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (!(SITE_TASK_PRIORITIES as readonly unknown[]).includes(raw)) throw invalid(`priority is one of ${SITE_TASK_PRIORITIES.join(', ')}, or null for none.`);
  return raw as SiteTaskPriority;
}

/** A day of a request, or null for none. */
function dayOf(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const day = siteTaskDay(raw);
  if (!day) throw invalid('due_on is a day as 2026-12-30, or null for none.');
  return day;
}

/** The start of the day (UTC offset `minutes` east) that `now` is in, as an instant. */
function dayStart(now: Date, minutes: number): string {
  const local = new Date(now.getTime() + minutes * 60_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - minutes * 60_000).toISOString();
}

/** The site's tasks of one request: {@link BaseCtx}'s database and clock. */
export class SiteTasks {
  readonly #ctx: BaseCtx;
  readonly #db: SqlDriver;

  constructor(ctx: BaseCtx) {
    this.#ctx = ctx;
    this.#db = ctx.catalog.driver;
  }

  // ---- Reading ------------------------------------------------------------------------------------------------------

  async #row(owner: string, id: unknown): Promise<TaskDbRow> {
    if (typeof id !== 'string' || !id) throw invalid('Name the task: its id.');
    const row = await this.#db.get<TaskDbRow>('SELECT * FROM tasks WHERE id = ? AND owner_user = ?', [id, owner]);
    if (!row) throw noTask();
    return row;
  }

  /** The names of the folders the rows are filed under, among those that still exist and are the owner's. */
  async #folders(owner: string, rows: readonly TaskDbRow[]): Promise<Map<string, string>> {
    const needed = new Set(rows.map((row) => row.folder_id).filter((id): id is string => !!id));
    const names = new Map<string, string>();
    if (needed.size === 0) return names;
    if (needed.size === 1) {
      const [id] = needed;
      const folder = await this.#ctx.catalog.getFolder(id!);
      if (folder && folder.ownerUser === owner) names.set(folder.id, folder.name);
      return names;
    }
    for (const folder of await this.#ctx.catalog.listFoldersOf(owner)) {
      if (needed.has(folder.id)) names.set(folder.id, folder.name);
    }
    return names;
  }

  #view(row: TaskDbRow, folders: Map<string, string>, asker: Actor, history?: readonly EventDbRow[]): SiteTask {
    const folderName = row.folder_id ? folders.get(row.folder_id) : undefined;
    return {
      id: row.id,
      title: row.title,
      ...(row.detail !== null ? { detail: row.detail } : {}),
      folder: row.folder_id && folderName !== undefined ? { id: row.folder_id, name: folderName } : null,
      status: row.status as SiteTaskStatus,
      ...(row.priority ? { priority: row.priority as SiteTaskPriority } : {}),
      ...(row.due_on ? { due_on: row.due_on } : {}),
      ...(row.status === 'voce' && row.reason ? { reason: row.reason as SiteTaskReason } : {}),
      ...(row.status === 'feito' && row.outcome ? { outcome: row.outcome as SiteTaskOutcome } : {}),
      opened_by: actorView(row.opened_kind, row.opened_label, row.opened_says),
      ...(row.holder_token && row.holder_label !== null ? { holder: actorView('agent', row.holder_label, row.holder_says) } : {}),
      ...(asker.kind === 'agent' && row.holder_token ? { held_by_you: row.holder_token === asker.agent.id } : {}),
      ...(row.result !== null ? { result: row.result } : {}),
      ...(row.where_to_see !== null ? { where_to_see: row.where_to_see } : {}),
      ...(row.not_checked !== null ? { not_checked: row.not_checked } : {}),
      etag: Number(row.etag),
      created_at: row.created_at,
      updated_at: row.updated_at,
      ...(row.closed_at ? { closed_at: row.closed_at } : {}),
      ...(history ? { history: history.map(eventView) } : {}),
    };
  }

  async #events(id: string): Promise<EventDbRow[]> {
    return this.#db.all<EventDbRow>('SELECT * FROM task_events WHERE task_id = ? ORDER BY seq', [id]);
  }

  async #one(row: TaskDbRow, asker: Actor): Promise<SiteTask> {
    return this.#view(row, await this.#folders(row.owner_user, [row]), asker, await this.#events(row.id));
  }

  /** One task with its history. */
  async read(asker: Actor, id: unknown): Promise<SiteTask> {
    return this.#one(await this.#row(ownerOf(asker), id), asker);
  }

  /**
   * A person's tasks: every one that is not closed, what waits for them first, then the newest closed ones. Without
   * histories unless `includeOpenHistory` asks for open tasks' histories in a single query. `filter` narrows it (the
   * agents' list). `utcOffsetMinutes`: where the person's day begins, for `feito_today`.
   */
  async list(asker: Actor, filter: { status?: SiteTaskStatus; folderId?: string; utcOffsetMinutes?: number; includeOpenHistory?: boolean } = {}): Promise<SiteTaskList> {
    const owner = ownerOf(asker);
    const open = await this.#db.all<TaskDbRow>("SELECT * FROM tasks WHERE owner_user = ? AND status <> 'feito' ORDER BY updated_at DESC, id", [owner]);
    const closed = await this.#db.all<TaskDbRow>("SELECT * FROM tasks WHERE owner_user = ? AND status = 'feito' ORDER BY closed_at DESC, id LIMIT ?", [owner, SITE_TASK_CLOSED_LISTED]);
    const since = dayStart(this.#ctx.now(), filter.utcOffsetMinutes ?? 0);
    const today = await this.#db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tasks WHERE owner_user = ? AND status = 'feito' AND outcome = 'feita' AND closed_at >= ?", [owner, since]);
    const counts: SiteTaskCounts = { voce: 0, fazendo: 0, fila: 0, feito_today: Number(today?.n ?? 0) };
    for (const row of open) if (row.status === 'voce' || row.status === 'fazendo' || row.status === 'fila') counts[row.status]++;
    const order: Record<string, number> = { voce: 0, fazendo: 1, fila: 2, feito: 3 };
    const rows = [...open, ...closed]
      .filter((row) => (filter.status === undefined || row.status === filter.status) && (filter.folderId === undefined || row.folder_id === filter.folderId))
      .sort((a, b) => order[a.status]! - order[b.status]!);
    const folders = await this.#folders(owner, rows);
    const historyByTask = new Map<string, EventDbRow[]>();
    if (filter.includeOpenHistory && rows.some((row) => row.status !== 'feito')) {
      const events = await this.#db.all<EventDbRow>(
        `SELECT e.* FROM task_events e
         INNER JOIN tasks t ON t.id = e.task_id
         WHERE t.owner_user = ? AND t.status <> 'feito'
         ORDER BY e.task_id, e.seq`,
        [owner],
      );
      for (const event of events) {
        const bucket = historyByTask.get(event.task_id);
        if (bucket) bucket.push(event);
        else historyByTask.set(event.task_id, [event]);
      }
    }
    return {
      tasks: rows.map((row) => this.#view(row, folders, asker, filter.includeOpenHistory && row.status !== 'feito' ? (historyByTask.get(row.id) ?? []) : undefined)),
      counts,
    };
  }

  // ---- Writing ------------------------------------------------------------------------------------------------------

  #event(taskId: string, writeId: string, actor: Actor, at: string, type: SiteTaskEventType, text: string | null, from: SiteTaskStatus | null, to: SiteTaskStatus | null): SqlStatement {
    // Written only if the task's row carries this write's mark: an update that matched nothing leaves no entry.
    return {
      sql: `INSERT INTO task_events (task_id, seq, at, actor_kind, actor_id, actor_label, says, type, text, from_status, to_status)
        SELECT t.id, COALESCE((SELECT MAX(e.seq) FROM task_events e WHERE e.task_id = t.id), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM tasks t WHERE t.id = ? AND t.write_id = ?`,
      params: [at, actor.kind, actorId(actor), actorLabel(actor), actorSays(actor), type, text, from, to, taskId, writeId],
    };
  }

  /** A folder a task may be filed under: one of the owner's own. */
  async #folder(owner: string, raw: unknown): Promise<string | null> {
    if (raw === undefined || raw === null || raw === '' || raw === 'top') return null;
    if (typeof raw !== 'string') throw invalid('folder_id is a folder id.');
    const folder = await this.#ctx.catalog.getFolder(raw);
    if (!folder || folder.ownerUser !== owner) throw httpError('not_found', 'No such folder among your own.', { status: 404 });
    return folder.id;
  }

  /**
   * A new task. The owner's is queued (`fila`); an agent's waits for the owner (`voce`, `aprovar`). An agent's
   * `requestKey` makes a retry answer with the task the first call made.
   */
  async create(actor: Actor, input: { title: unknown; detail?: unknown; folderId?: unknown; requestKey?: unknown; priority?: unknown; dueOn?: unknown }): Promise<{ task: SiteTask; created: boolean }> {
    const owner = ownerOf(actor);
    const title = textOf(input.title, 'title', SITE_TASK_TITLE_MAX).replace(/\s*\n\s*/g, ' ');
    const detail = optionalText(input.detail, 'detail');
    const folderId = await this.#folder(owner, input.folderId);
    const priority = priorityOf(input.priority);
    const dueOn = dayOf(input.dueOn);
    let requestKey: string | null = null;
    if (input.requestKey !== undefined && input.requestKey !== null) {
      if (typeof input.requestKey !== 'string' || !/^[\w.:-]{8,128}$/.test(input.requestKey)) throw invalid('request_key is 8 to 128 letters, digits, or . _ : -');
      requestKey = input.requestKey;
    }
    const again = async (): Promise<TaskDbRow | undefined> => (requestKey ? this.#db.get<TaskDbRow>('SELECT * FROM tasks WHERE owner_user = ? AND request_key = ?', [owner, requestKey]) : undefined);
    const before = await again();
    if (before) return { task: await this.#one(before, actor), created: false };
    const open = await this.#db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tasks WHERE owner_user = ? AND status <> 'feito'", [owner]);
    const tooMany = () => httpError('too_large', `There are already ${SITE_TASK_OPEN_MAX} tasks that are not closed: nothing was added.`, { status: 409, fix: 'Close some first: the owner checks or stops them on the Tarefas tab.' });
    if (Number(open?.n ?? 0) >= SITE_TASK_OPEN_MAX) throw tooMany();
    const id = randomId('tsk', 12);
    const writeId = randomId('w', 9);
    const at = this.#ctx.now().toISOString();
    const status: SiteTaskStatus = actor.kind === 'owner' ? 'fila' : 'voce';
    try {
      await this.#db.batch([
        {
          sql: `INSERT INTO tasks (id, owner_user, folder_id, title, detail, status, priority, due_on, reason, opened_kind, opened_label, opened_says, request_key, etag, write_id, created_at, updated_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?
            WHERE (SELECT COUNT(*) FROM tasks WHERE owner_user = ? AND status <> 'feito') < ?`,
          params: [id, owner, folderId, title, detail, status, priority, dueOn, actor.kind === 'owner' ? null : 'aprovar', actor.kind, actorLabel(actor), actorSays(actor), requestKey, writeId, at, at, owner, SITE_TASK_OPEN_MAX],
        },
        this.#event(id, writeId, actor, at, 'created', null, null, status),
      ]);
    } catch (error) {
      // The same key at the same moment: the other call made it.
      const raced = await again();
      if (raced) return { task: await this.#one(raced, actor), created: false };
      throw error;
    }
    const created = await this.#db.get<TaskDbRow>('SELECT * FROM tasks WHERE id = ? AND owner_user = ?', [id, owner]);
    if (!created) {
      const raced = await again();
      if (raced) return { task: await this.#one(raced, actor), created: false };
      throw tooMany();
    }
    return { task: await this.#one(created, actor), created: true };
  }

  /**
   * Moves a task the caller saw as `row` and writes the entry, or refuses with the task as it is now. `set` are the
   * columns that change besides the bookkeeping; `where` narrows the row further (the holder's token).
   */
  async #move(row: TaskDbRow, actor: Actor, type: SiteTaskEventType, to: SiteTaskStatus, set: Record<string, SqlValue>, text: string | null = null, where: Record<string, SqlValue> = {}, inPlace = false): Promise<SiteTask> {
    const writeId = randomId('w', 9);
    const at = this.#ctx.now().toISOString();
    const columns = { ...set, status: to, updated_at: at, write_id: writeId, ...(inPlace ? {} : { closed_at: to === 'feito' ? at : null }) };
    const guards = { id: row.id, owner_user: row.owner_user, status: row.status, etag: Number(row.etag), ...where };
    await this.#db.batch([
      {
        sql: `UPDATE tasks SET ${Object.keys(columns).map((name) => `${name} = ?`).join(', ')}, etag = etag + 1 WHERE ${Object.keys(guards).map((name) => `${name} = ?`).join(' AND ')}`,
        params: [...Object.values(columns), ...Object.values(guards)],
      },
      this.#event(row.id, writeId, actor, at, type, text, inPlace ? null : (row.status as SiteTaskStatus), inPlace ? null : to),
    ]);
    const after = await this.#row(row.owner_user, row.id);
    if (after.write_id !== writeId) {
      throw httpError('conflict', 'The task changed meanwhile: nothing was written.', { status: 409, current: await this.#one(after, actor), fix: 'Read the task in current, and act on it as it is now.' });
    }
    return this.#one(after, actor);
  }

  /** A comment: an entry, and the task's `updated_at`. Refused on a closed task, on a stale `etag`, and past {@link SITE_TASK_EVENTS_MAX}. */
  async comment(actor: Actor, id: unknown, raw: unknown, expectedEtag?: unknown): Promise<SiteTask> {
    const row = await this.#row(ownerOf(actor), id);
    const text = textOf(raw, 'text');
    if (row.status === 'feito') throw httpError('conflict', 'The task is closed: it takes no comment.', { status: 409, current: await this.#one(row, actor) });
    if (expectedEtag !== undefined && Number(expectedEtag) !== Number(row.etag)) {
      throw httpError('conflict', 'The task changed since the page read it: nothing was written.', { status: 409, current: await this.#one(row, actor) });
    }
    const tooMany = () => httpError('too_large', `The task already has ${SITE_TASK_EVENTS_MAX} history entries: it takes no more comments.`, { status: 409 });
    const count = await this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', [row.id]);
    if (Number(count?.n ?? 0) >= SITE_TASK_EVENTS_MAX) throw tooMany();
    const writeId = randomId('w', 9);
    const at = this.#ctx.now().toISOString();
    const hasEtag = expectedEtag !== undefined;
    const etagSql = hasEtag ? ' AND etag = ?' : '';
    const etagValue = Number(expectedEtag);
    const guardParams: SqlValue[] = hasEtag ? [row.id, row.owner_user, Number.isInteger(etagValue) ? etagValue : -1] : [row.id, row.owner_user];
    await this.#db.batch([
      {
        sql: `UPDATE tasks SET updated_at = ?, write_id = ?, etag = etag + 1 WHERE id = ? AND owner_user = ? AND status <> 'feito'${etagSql} AND (SELECT COUNT(*) FROM task_events WHERE task_id = ?) < ?`,
        params: [at, writeId, ...guardParams, row.id, SITE_TASK_EVENTS_MAX],
      },
      this.#event(row.id, writeId, actor, at, 'comment', text, null, null),
    ]);
    const after = await this.#row(row.owner_user, row.id);
    if (after.write_id !== writeId) {
      const afterCount = await this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', [row.id]);
      if (Number(afterCount?.n ?? 0) >= SITE_TASK_EVENTS_MAX) throw tooMany();
      throw httpError('conflict', 'The task changed meanwhile: the comment was not written.', { status: 409, current: await this.#one(after, actor) });
    }
    return this.#one(after, actor);
  }

  /**
   * Changes what a task says about itself (title, detail, priority, day) atomically in one transaction: the state stays,
   * and each mark that changes gets its own `changed` entry, so the history shows who rewrote what. A field left out
   * stays. The owner and their agents have the same hand here; a closed task or one past {@link SITE_TASK_EVENTS_MAX}
   * takes none.
   */
  async edit(actor: Actor, seen: TaskDbRow | unknown, input: { title?: unknown; detail?: unknown; priority?: unknown; dueOn?: unknown }): Promise<SiteTask> {
    const row = typeof seen === 'object' && seen !== null ? (seen as TaskDbRow) : await this.#row(ownerOf(actor), seen);
    if (row.status === 'feito') throw httpError('conflict', 'The task is closed: it takes no change.', { status: 409, current: await this.#one(row, actor) });
    const changes: [column: string, value: string | null][] = [];
    if (input.title !== undefined) changes.push(['title', textOf(input.title, 'title', SITE_TASK_TITLE_MAX).replace(/\s*\n\s*/g, ' ')]);
    if (input.detail !== undefined) changes.push(['detail', optionalText(input.detail, 'detail')]);
    if (input.priority !== undefined) changes.push(['priority', priorityOf(input.priority)]);
    if (input.dueOn !== undefined) changes.push(['due_on', dayOf(input.dueOn)]);
    const actual = changes.filter(([column, value]) => (row as unknown as Record<string, unknown>)[column] !== value);
    if (actual.length === 0) return this.#one(row, actor);
    const tooMany = () => httpError('too_large', `The task already has ${SITE_TASK_EVENTS_MAX} history entries: it takes no more changes.`, { status: 409 });
    const count = await this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', [row.id]);
    if (Number(count?.n ?? 0) + actual.length > SITE_TASK_EVENTS_MAX) throw tooMany();
    const writeId = randomId('w', 9);
    const at = this.#ctx.now().toISOString();
    const sets: Record<string, SqlValue> = { updated_at: at, write_id: writeId };
    for (const [column, value] of actual) sets[column] = value;
    const guards: Record<string, SqlValue> = { id: row.id, owner_user: row.owner_user, status: row.status, etag: Number(row.etag) };
    await this.#db.batch([
      {
        sql: `UPDATE tasks SET ${Object.keys(sets).map((name) => `${name} = ?`).join(', ')}, etag = etag + 1 WHERE ${Object.keys(guards).map((name) => `${name} = ?`).join(' AND ')} AND (SELECT COUNT(*) FROM task_events WHERE task_id = ?) + ? <= ?`,
        params: [...Object.values(sets), ...Object.values(guards), row.id, actual.length, SITE_TASK_EVENTS_MAX],
      },
      ...actual.map(([column, value]) => {
        // The old text of a title or a detail is not copied into the history: the entry says which one changed.
        const text = column === 'title' || column === 'detail' ? column : `${column}=${value ?? ''}`;
        return this.#event(row.id, writeId, actor, at, 'changed', text, null, null);
      }),
    ]);
    const after = await this.#row(row.owner_user, row.id);
    if (after.write_id !== writeId) {
      const afterCount = await this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', [row.id]);
      if (Number(afterCount?.n ?? 0) + actual.length > SITE_TASK_EVENTS_MAX) throw tooMany();
      throw httpError('conflict', 'The task changed meanwhile: nothing was written.', { status: 409, current: await this.#one(after, actor), fix: 'Read the task in current, and act on it as it is now.' });
    }
    return this.#one(after, actor);
  }

  /** What the owner does from their page ({@link siteTaskOwnerMay} says which action fits which state). */
  async ownerAct(person: UserPrincipal, input: { id: unknown; action: unknown; text?: unknown; etag?: unknown; title?: unknown; detail?: unknown; priority?: unknown; dueOn?: unknown }): Promise<SiteTask> {
    const actor: Actor = { kind: 'owner', person };
    const action = input.action as SiteTaskOwnerAction;
    if (action === 'comment') return this.comment(actor, input.id, input.text, input.etag);
    const row = await this.#row(person.id, input.id);
    const now = { status: row.status as SiteTaskStatus, ...(row.reason ? { reason: row.reason as SiteTaskReason } : {}) };
    const stale = input.etag !== undefined && Number(input.etag) !== Number(row.etag);
    if (stale || !siteTaskOwnerMay(now, action)) {
      throw httpError('conflict', stale ? 'The task changed since the page read it: nothing was written.' : 'The task is not in a state that takes this.', { status: 409, current: await this.#one(row, actor) });
    }
    const text = optionalText(input.text, 'text');
    const free = { holder_token: null, holder_label: null, holder_says: null };
    const noResult = { result: null, where_to_see: null, not_checked: null };
    switch (action) {
      case 'set':
        return this.edit(actor, row, input);
      case 'approve':
        return this.#move(row, actor, 'approved', 'fila', { reason: null }, text);
      case 'refuse':
        return this.#move(row, actor, 'refused', 'feito', { reason: null, outcome: 'recusada', ...free }, text);
      case 'stop':
        return this.#move(row, actor, 'stopped', 'feito', { reason: null, outcome: 'parada', ...free }, text);
      case 'check':
        return this.#move(row, actor, 'checked', 'feito', { reason: null, outcome: 'feita' }, text);
      case 'send_back':
        return this.#move(row, actor, 'sent_back', 'fila', { reason: null, ...free, ...noResult }, text);
      case 'reopen':
        return this.#move(row, actor, 'reopened', 'fila', { reason: null, outcome: null, ...free, ...noResult }, text);
      default:
        throw invalid('action is one of approve, refuse, stop, check, send_back, reopen, comment, set.');
    }
  }

  /** The name an agent gives itself (`as`), as it is kept. */
  static says(raw: unknown): string | null {
    const says = optionalText(raw, 'as', SITE_TASK_SAYS_MAX);
    return says ? says.replace(/\s*\n\s*/g, ' ') : null;
  }

  /** An agent takes a queued task: it is `fazendo`, and theirs. Two at once: one wins, the other is refused with the task. */
  async take(agent: AgentPrincipal, says: string | null, id: unknown): Promise<SiteTask> {
    const actor: Actor = { kind: 'agent', agent, says };
    const row = await this.#row(agent.user.id, id);
    if (row.status !== 'fila') {
      const why = row.status === 'voce' ? 'It waits for your user, on the Tarefas tab of the site.' : row.status === 'fazendo' ? 'Another connection has it.' : 'It is closed.';
      throw httpError('conflict', `Only a queued task (fila) is taken. ${why}`, { status: 409, current: await this.#one(row, actor) });
    }
    return this.#move(row, actor, 'taken', 'fazendo', { holder_token: agent.id, holder_label: agent.label, holder_says: says });
  }

  async #held(agent: AgentPrincipal, says: string | null, id: unknown, what: string): Promise<{ row: TaskDbRow; actor: Actor }> {
    const actor: Actor = { kind: 'agent', agent, says };
    const row = await this.#row(agent.user.id, id);
    if (row.status !== 'fazendo' || row.holder_token !== agent.id) {
      throw httpError('conflict', `Only the connection that took a task may ${what} it, while it is fazendo.`, { status: 409, current: await this.#one(row, actor), fix: 'Take it first (take), if it is queued.' });
    }
    return { row, actor };
  }

  /** The holder hands the task back to be checked: `voce`, `conferir`. Only the owner makes it `feito`. */
  async finish(agent: AgentPrincipal, says: string | null, id: unknown, input: { result: unknown; whereToSee?: unknown; notChecked?: unknown }): Promise<SiteTask> {
    const { row, actor } = await this.#held(agent, says, id, 'finish');
    const result = textOf(input.result, 'result');
    return this.#move(row, actor, 'finished', 'voce', { reason: 'conferir', result, where_to_see: optionalText(input.whereToSee, 'where_to_see'), not_checked: optionalText(input.notChecked, 'not_checked') }, result, { holder_token: agent.id });
  }

  /** The holder gives the task up: back to the queue, with why. */
  async release(agent: AgentPrincipal, says: string | null, id: unknown, reason: unknown): Promise<SiteTask> {
    const { row, actor } = await this.#held(agent, says, id, 'release');
    return this.#move(row, actor, 'released', 'fila', { holder_token: null, holder_label: null, holder_says: null }, textOf(reason, 'reason'), { holder_token: agent.id });
  }
}

export type { Actor as SiteTaskActorInput };
