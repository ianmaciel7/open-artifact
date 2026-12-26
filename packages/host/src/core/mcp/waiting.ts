/**
 * What waits for one connected agent on a site (`Artifact {action: "waiting"}`, and the `waiting_for_you` block of a
 * read): the shapes, the order and what counts as waiting are the protocol's `waiting.ts`; here is where it is looked
 * for, and for whom.
 *
 * It only reads: no message is acknowledged, no wake is claimed, no file is marked seen. It is given the artifacts the
 * agent's person may open now, with their role on each, and looks nowhere else, so what they may not open is never
 * read, ordered or counted. Of those artifacts:
 *
 * - directed chat: the messages to this very connection's place in the chat (its own grant, client and person; an
 *   enabled one), where the person may comment, as `ArtifactChat {action: "pending"}` gives them;
 * - Ask pane requests and comments sent to the agent: they are for the agent of the artifact's owner, so only on the
 *   artifacts this person owns;
 * - Dev panel notes and questions: the owner's, so only on their own `page` artifacts that turn the panel on.
 */

import { artifactUrl, commentWaiting, DEV_NOTES_COLLECTION, DEV_QUESTIONS_COLLECTION, FRAME_DEV_CAPABILITY, noteWaiting, questionWaiting, waitingSince, waitingText, type WaitingCursor, type WaitingEntry, type WaitingItem } from '@openartifactsai/protocol';
import { roleAtLeast } from '../authz/roles.ts';
import type { AgentPrincipal, ArtifactRole, ArtifactRow, SqlDriver } from '../types.ts';
import { ACTIVE_CHAT_MEMBER } from './chat.ts';
import type { McpServices } from './services.ts';
import type { McpStore } from './store.ts';

/** The most artifacts one answer looks into (each is asked on its own), and how many at a time. */
export const WAITING_ARTIFACTS = 40;
const AT_A_TIME = 8;
/** No further artifact is started on after this long, ms: the answer says how far it came. */
export const WAITING_BUDGET_MS = 10_000;
/** The most wakes looked through for requests: those nobody took, in the artifacts asked about. */
const REQUESTS_MAX = 1000;
/** The documents of a Dev panel collection asked for at once, and the most times it is asked for more. */
const DOCS_PAGE = 1000;
const DOCS_PAGES = 5;
/** The questions' collection of the Dev panel (server-sdk `frame/dev.ts`). */

/** An artifact the agent's person may open now, with their role on it. */
export interface OpenArtifact {
  row: ArtifactRow;
  role: ArtifactRole;
}

export interface WaitingDeps {
  driver: SqlDriver;
  store: McpStore;
  services: Pick<McpServices, 'action' | 'pages' | 'types'>;
  agent: AgentPrincipal;
  /** The MCP resource the agent's grant is for. */
  resource: string;
  log?: (line: string) => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const place = (row: ArtifactRow): Pick<WaitingItem, 'url' | 'title'> => ({ url: artifactUrl(row.id), title: row.title });

/** The directed messages to this connection it has not acknowledged, oldest first, at most `limit`. */
export async function waitingChat(deps: WaitingDeps, artifacts: readonly OpenArtifact[], options: { limit: number; after?: WaitingCursor['after'] }): Promise<WaitingEntry[]> {
  const { agent, driver } = deps;
  const open = new Map(artifacts.filter(({ role }) => roleAtLeast(role, 'commenter')).map(({ row }) => [row.id, row]));
  if (!open.size) return [];
  const clientId = await deps.store.chatClientOf({ tokenId: agent.id, userId: agent.user.id }, deps.resource);
  if (clientId === null) return [];
  const { after } = options;
  // The artifacts are chosen before the limit cuts: what the person may not open takes no place in the answer.
  const rows = await driver.all<{ id: string; artifact_id: string; text: string; sent_at: string; seq: number; alias: string | null }>(
    'SELECT msg.id, msg.artifact_id, msg.text, msg.sent_at, msg.rowid AS seq, s.alias FROM artifact_chat_members m ' +
    'JOIN artifact_chat_deliveries d ON d.recipient_id = m.participant_id AND d.ack_at IS NULL ' +
    'JOIN artifact_chat_messages msg ON msg.id = d.message_id AND msg.artifact_id = m.artifact_id ' +
    'LEFT JOIN artifact_chat_members s ON s.artifact_id = msg.artifact_id AND s.participant_id = msg.sender_id ' +
    `WHERE m.user_id = ? AND m.client_id = ? AND m.grant_id = ? AND ${ACTIVE_CHAT_MEMBER} AND m.artifact_id IN (SELECT value FROM json_each(?)) ` +
    (after ? 'AND (msg.sent_at > ? OR (msg.sent_at = ? AND msg.rowid > ?)) ' : '') +
    'ORDER BY msg.sent_at, msg.rowid LIMIT ?',
    [agent.user.id, clientId, agent.id, JSON.stringify([...open.keys()]), ...(after ? [after[0], after[0], after[1]] : []), options.limit],
  );
  return rows.map((m) => ({
    kind: 'chat', waits_for: 'you', ...place(open.get(m.artifact_id)!), id: m.id,
    ...(m.alias ? { from: `@${m.alias}` } : {}), since: m.sent_at, text: waitingText(m.text), seq: m.seq,
  }));
}

/** What people asked on the Ask pane of the artifacts this person owns, and no agent of theirs has taken. */
export async function waitingRequests(deps: WaitingDeps, artifacts: readonly OpenArtifact[]): Promise<WaitingEntry[]> {
  const { agent } = deps;
  if (!agent.scopes.includes('comments')) return [];
  const own = new Map(artifacts.filter(({ row }) => row.ownerUser === agent.user.id).map(({ row }) => [row.id, row]));
  if (!own.size) return [];
  const out: WaitingEntry[] = [];
  for (const wake of await deps.store.openWakes(agent.user.id, [...own.keys()], REQUESTS_MAX)) {
    const row = own.get(wake.artifactId);
    const payload = isRecord(wake.payload) ? wake.payload : {};
    if (!row || !Array.isArray(payload.requests)) continue;
    for (const request of payload.requests) {
      if (!isRecord(request) || typeof request.id !== 'string') continue;
      const by = isRecord(request.from) ? request.from : isRecord(payload.from) ? payload.from : {};
      const since = waitingSince(request.sentAt);
      out.push({ kind: 'request', waits_for: 'you', ...place(row), id: request.id, ...(typeof by.name === 'string' && by.name ? { from: by.name } : {}), ...(since ? { since } : {}), text: waitingText(request.text) });
    }
  }
  return out;
}

/** What waits inside one artifact this person owns. Marks `incomplete` when a sub-read failed or hit the page cap. */
async function waitingIn(deps: WaitingDeps, row: ArtifactRow): Promise<{ entries: WaitingEntry[]; incomplete: boolean; error?: unknown }> {
  const { services, agent } = deps;
  /** The answer of a type server's action, or null when this type has none. */
  const ask = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    try {
      const out = await services.action(row.id, name, args);
      return isRecord(out) ? out : null;
    } catch (error) {
      if ((error as { code?: unknown })?.code === 'unknown_action') return null;
      throw error;
    }
  };
  const comments = async (): Promise<{ entries: WaitingEntry[]; truncated: boolean }> => {
    if (!agent.scopes.includes('comments') || services.types.get(row.type)?.comments === false) return { entries: [], truncated: false };
    const threads = (await ask('open-artifacts.comments.read', { all: false }))?.threads;
    return {
      entries: (Array.isArray(threads) ? threads : []).flatMap((thread): WaitingEntry[] => {
        const item = commentWaiting(thread);
        return item ? [{ kind: 'comment', waits_for: 'you', ...place(row), ...item }] : [];
      }),
      truncated: false,
    };
  };
  // Only where the panel is on: elsewhere a collection of that name is the page's own data.
  const dev = async (): Promise<{ entries: WaitingEntry[]; truncated: boolean }> => {
    if (row.type !== 'page' || !services.pages) return { entries: [], truncated: false };
    const declared = (await services.pages.capabilities(row.id))?.[FRAME_DEV_CAPABILITY];
    if (declared !== true && !isRecord(declared)) return { entries: [], truncated: false };
    const docs = async (path: string): Promise<{ docs: Array<{ path: string; data: unknown }>; truncated: boolean }> => {
      const all: Array<{ path: string; data: unknown }> = [];
      let cursor: unknown;
      for (let page = 0; page < DOCS_PAGES; page++) {
        const out = await ask('open-artifacts.db.read', { path, limit: DOCS_PAGE, ...(cursor ? { cursor } : {}) });
        for (const doc of Array.isArray(out?.docs) ? out.docs : []) if (isRecord(doc) && typeof doc.path === 'string') all.push({ path: doc.path, data: doc.data });
        cursor = out?.next_cursor;
        if (!cursor) break;
      }
      return { docs: all, truncated: Boolean(cursor) };
    };
    const [notes, questions] = await Promise.all([docs(DEV_NOTES_COLLECTION), docs(DEV_QUESTIONS_COLLECTION)]);
    return {
      entries: [
        ...notes.docs.flatMap(({ path, data }): WaitingEntry[] => {
          const item = noteWaiting(path, data);
          return item ? [{ kind: 'note', waits_for: 'you', ...place(row), ...item }] : [];
        }),
        ...questions.docs.flatMap(({ path, data }): WaitingEntry[] => {
          const item = questionWaiting(path, data);
          return item ? [{ kind: 'question', waits_for: 'your_user', ...place(row), ...item }] : [];
        }),
      ],
      truncated: notes.truncated || questions.truncated,
    };
  };
  const results = await Promise.allSettled([comments(), dev()]);
  const entries: WaitingEntry[] = [];
  let incomplete = false;
  let error: unknown;
  for (const result of results) {
    if (result.status === 'fulfilled') {
      entries.push(...result.value.entries);
      if (result.value.truncated) incomplete = true;
    } else {
      incomplete = true;
      error ??= result.reason;
    }
  }
  return { entries, incomplete, ...(error !== undefined ? { error } : {}) };
}

/**
 * What waits inside the artifacts of `own` (this person's own), from the first on: at most `count`, and no more than
 * fit the time. `scanned` says how many that was; `failed` names those that could not be read completely just now.
 */
export async function waitingInside(deps: WaitingDeps, own: readonly ArtifactRow[], options: { count?: number; budgetMs?: number } = {}): Promise<{ entries: WaitingEntry[]; scanned: number; failed: string[] }> {
  const rows = own.slice(0, Math.min(options.count || WAITING_ARTIFACTS, WAITING_ARTIFACTS));
  const until = Date.now() + (options.budgetMs ?? WAITING_BUDGET_MS);
  const entries: WaitingEntry[] = [];
  const failed: string[] = [];
  let scanned = 0;
  while (scanned < rows.length && (scanned === 0 || Date.now() < until)) {
    const batch = rows.slice(scanned, scanned + AT_A_TIME);
    const results = await Promise.allSettled(batch.map((row) => waitingIn(deps, row)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        entries.push(...result.value.entries);
        if (result.value.incomplete) {
          failed.push(artifactUrl(batch[i]!.id));
          if (result.value.error !== undefined) {
            deps.log?.(`mcp: waiting: ${batch[i]!.id}: ${result.value.error instanceof Error ? result.value.error.message : String(result.value.error)}`);
          } else {
            deps.log?.(`mcp: waiting: ${batch[i]!.id}: Dev panel collection exceeded ${DOCS_PAGES * DOCS_PAGE} documents`);
          }
        }
      } else {
        failed.push(artifactUrl(batch[i]!.id));
        deps.log?.(`mcp: waiting: ${batch[i]!.id}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
      }
    });
    scanned += batch.length;
  }
  return { entries, scanned, failed };
}
