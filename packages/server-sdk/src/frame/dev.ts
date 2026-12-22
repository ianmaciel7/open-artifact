/**
 * The Dev panel's read side (step 1 of 4): the open questions an agent left for the person who owns an artifact, kept
 * in its document store as `duvidas/<id>` (`{order, q, why, options[], rec, conf, answer, …}`), as the inner shell
 * lists them (`GET /api/frame/dev/duvidas`). Pure functions, so every rule is tested without a core:
 *
 * - where it is on ({@link devDeclared}): a page artifact that declares `dev` among its capabilities (`Artifact`
 *   publish's `capabilities`, kept in `.artifact.json`). Off everywhere else, so nothing changes for an artifact
 *   nobody turned it on for. The page itself gets nothing from the name: it only switches the shell's panel;
 * - who may use it ({@link mayUseDev}): the artifact's owner, and nobody else: not an editor, never a guest (a share
 *   link's or an anonymous visit, whatever its level), never the page's read-only token. The environment must also
 *   say so for that request ({@link FrameViewer.canDev}): it alone knows whether the viewer is the artifact's own
 *   owner and whether a link or public access reaches the artifact, and without its word the answer is no. The core
 *   also keeps each document to what the declaration's db rules let that viewer read, so this route never shows more
 *   than the db capability would;
 * - which questions are open ({@link openDuvidas}): a question (`q`) and no answer yet, in `order` (a document
 *   without a number sorts as 0), then by id, so the order is the same on every read;
 * - pages ({@link pageOfDuvidas}): the cursor names the last question of the page before (its order and id), not a
 *   position, so a question answered or added between two reads shifts no page. A question whose `order` is changed
 *   between two reads can still show twice or be passed over across them: the panel reads the whole list again on
 *   every change to the collection, which puts that right.
 *
 * Reading only: nothing here writes, and the route that answers with it writes nothing either.
 */

import { FRAME_DEV_CAPABILITY } from '@openartifactsai/protocol';
import type { FrameViewer } from './env.ts';
import { FrameError } from './files.ts';
import type { DevDuvida, DevDuvidasPage } from './wire.ts';

/** The name a page artifact declares among its capabilities to turn its Dev panel on. */
export const DEV_CAPABILITY = FRAME_DEV_CAPABILITY;
/** The collection the questions are kept in. */
export const DEV_DUVIDAS = 'duvidas';
/** Questions in a page when the request names no limit, and the most it may ask for. */
export const DEV_PAGE_DEFAULT = 50;
export const DEV_PAGE_MAX = 200;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a declaration's capabilities turn the Dev panel on (see the file's note): `dev`, not `false`. */
export function devDeclared(capabilities: Readonly<Record<string, unknown>> | null | undefined): boolean {
  const value = capabilities?.[DEV_CAPABILITY];
  return value === true || isObject(value);
}

/**
 * Whether a viewer may use the Dev panel of an artifact that has it on (see the file's note): the owner, on the
 * environment's word, and nobody else.
 */
export function mayUseDev(viewer: Pick<FrameViewer, 'level' | 'guest' | 'readOnly' | 'canDev'>): boolean {
  return viewer.canDev === true && viewer.level === 'owner' && !viewer.guest && !viewer.readOnly;
}

/** A document's `order`: its number, or 0. */
const orderOf = (data: Record<string, unknown>): number => (typeof data.order === 'number' && Number.isFinite(data.order) ? data.order : 0);

/** Whether a question still waits: it asks something and holds no answer. */
function isOpen(data: Record<string, unknown>): boolean {
  return typeof data.q === 'string' && data.q.trim() !== '' && !data.answer;
}

/** `(order, id)` of a before `(order, id)` of b. */
const before = (a: { order: number; id: string }, b: { order: number; id: string }): number => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The open questions among a collection's documents, in order, each with the fields the panel shows and no other
 * (never `answer`, `mentions` or anything else a document holds). `rec` is the recommended option's index when it
 * names one of `options`; `conf` the agent's confidence word, as written.
 */
export function openDuvidas(docs: readonly { id: string; data: unknown }[]): DevDuvida[] {
  const out: DevDuvida[] = [];
  for (const doc of docs) {
    const data = doc.data;
    if (!isObject(data) || !isOpen(data)) continue;
    const options = Array.isArray(data.options) ? data.options.filter((o): o is string => typeof o === 'string') : [];
    // The index counts the options as written: one dropped for not being text would shift it.
    const kept = Array.isArray(data.options) && options.length === data.options.length;
    const rec = kept && typeof data.rec === 'number' && Number.isInteger(data.rec) && data.rec >= 0 && data.rec < options.length ? data.rec : null;
    out.push({
      id: doc.id,
      order: orderOf(data),
      q: data.q as string,
      why: typeof data.why === 'string' ? data.why : '',
      options,
      rec,
      conf: typeof data.conf === 'string' && data.conf ? data.conf : null,
    });
  }
  return out.sort(before);
}

function limitOf(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEV_PAGE_DEFAULT;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,4}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > DEV_PAGE_MAX) throw new FrameError('invalid_argument', `limit is 1 to ${DEV_PAGE_MAX}.`);
  return n;
}

const cursorOf = (item: { order: number; id: string }): string => Buffer.from(JSON.stringify([item.order, item.id]), 'utf8').toString('base64url');

function afterOf(raw: unknown): { order: number; id: string } | null {
  if (raw === undefined || raw === null || raw === '') return null;
  try {
    const parsed: unknown = typeof raw === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(raw) ? JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) : null;
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'number' && Number.isFinite(parsed[0]) && typeof parsed[1] === 'string') {
      return { order: parsed[0], id: parsed[1] };
    }
  } catch {
    // not one of ours: refused below
  }
  throw new FrameError('invalid_argument', 'cursor is the next_cursor of an earlier read.');
}

/**
 * One page of open questions (already in order): `limit` of them (1 to {@link DEV_PAGE_MAX}, default
 * {@link DEV_PAGE_DEFAULT}) after `cursor` (the `next_cursor` of the page before; none: from the start). `total`
 * counts every open question, whatever the page. Throws `invalid_argument` (400) for a limit or a cursor that is not
 * one.
 */
export function pageOfDuvidas(open: readonly DevDuvida[], opts: { limit?: unknown; cursor?: unknown } = {}): Omit<DevDuvidasPage, 'documents'> {
  const limit = limitOf(opts.limit);
  const after = afterOf(opts.cursor);
  const rest = after ? open.filter((item) => before(item, after) > 0) : open;
  const items = rest.slice(0, limit);
  const last = items.at(-1);
  return { items, total: open.length, ...(last && rest.length > items.length ? { next_cursor: cursorOf(last) } : {}) };
}
