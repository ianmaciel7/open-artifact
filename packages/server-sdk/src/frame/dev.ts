/**
 * The Dev panel's read side (step 1 of 4): the open questions an agent left for the people who own an artifact, kept
 * in its document store as `duvidas/<id>` (`{order, q, why, options[], rec, conf, answer, …}`), as the inner shell
 * lists them (`GET /api/frame/dev/duvidas`). Pure functions, so every rule is tested without a core:
 *
 * - who may use it ({@link mayUseDev}): the owner and editors (`admin` and above) with an account. Never a guest (a
 *   share link's or an anonymous visit, whatever its level) and never the page's read-only token. The core also keeps
 *   each document to what the declaration's db rules let that viewer read, so this route never shows more than the
 *   db capability would;
 * - which questions are open ({@link openDuvidas}): a question (`q`) and no answer yet, in `order` (a document
 *   without a number sorts as 0), then by id, so the order is the same on every read;
 * - pages ({@link pageOfDuvidas}): the cursor names the last question of the page before (its order and id), not a
 *   position, so a question answered or added between two reads neither repeats nor hides another.
 *
 * Reading only: nothing here writes, and the route that answers with it writes nothing either.
 */

import { meets } from './access.ts';
import type { FrameLevel } from './env.ts';
import { FrameError } from './files.ts';
import type { DevDuvida, DevDuvidasPage } from './wire.ts';

/** The collection the questions are kept in. */
export const DEV_DUVIDAS = 'duvidas';
/** Questions in a page when the request names no limit, and the most it may ask for. */
export const DEV_PAGE_DEFAULT = 50;
export const DEV_PAGE_MAX = 200;

/** Whether a viewer may use the Dev panel at all (see the file's note). */
export function mayUseDev(viewer: { level: FrameLevel; guest: boolean; readOnly?: boolean | undefined }): boolean {
  return meets(viewer.level, 'admin') && !viewer.guest && !viewer.readOnly;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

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
