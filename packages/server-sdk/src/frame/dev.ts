/**
 * The Dev panel's rules: the open questions an agent left for the person who owns an artifact, kept in its document
 * store as `duvidas/<id>` (`{order, q, why, options[], rec, conf, answer, answeredAt, …}`), as the inner shell lists
 * them (`GET /api/frame/dev/duvidas`) and as its owner answers one (`POST /api/frame/dev/duvidas/answer`). Pure
 * functions, so every rule is tested without a core:
 *
 * - where it is on ({@link devDeclared}): a page artifact that declares `dev` among its capabilities (`Artifact`
 *   publish's `capabilities`, kept in `.artifact.json`). Off everywhere else, so nothing changes for an artifact
 *   nobody turned it on for. The page itself gets nothing from the name: it only switches the shell's panel;
 * - who may use it ({@link mayUseDev}): the artifact's owner, and nobody else: not an editor, never a guest (a share
 *   link's or an anonymous visit, whatever its level), never the page's read-only token, never a snapshot's view.
 *   The environment must also say so for that request ({@link FrameViewer.canDev}): it alone knows whether the viewer
 *   is the artifact's own owner and whether a link or public access reaches the artifact (this computer's own view is
 *   its owner's), and without its word the answer is no. The core
 *   also keeps each document to what the declaration's db rules let that viewer read, so this route never shows more
 *   than the db capability would;
 * - which questions are open ({@link openDuvidas}): a question (`q`) and no answer yet, in `order` (a document
 *   without a number sorts as 0), then by id, so the order is the same on every read. A question is answered when
 *   its `answer` holds one ({@link isAnswer}): text that is not blank, `true` or `false`, or a finite number (`0`
 *   included). Anything else (none, `null`, `''`, spaces only, an object, a list) leaves it open: a question is never
 *   hidden on an answer that cannot be read as one;
 *   One whose `kind` is `recado` is a message that asks for no more than an acknowledgement: it is listed, answered
 *   and closed as a question is, and the panel draws it with three quick answers;
 * - pages ({@link pageOfDuvidas}): the cursor names the last question of the page before (its order and id) and the
 *   revision of the open list it was cut from (a digest of what the viewer is shown). A read whose list is no longer
 *   that revision (a question answered, added, edited or moved between two reads) is refused with `stale_cursor`
 *   (409) instead of a page that could repeat a question or pass one over, and the reader starts again from the top;
 * - an answer ({@link answerAsk}): `{id, answer, if_match, photos?}` and no other field. `answer` is text that is not
 *   blank, at most {@link DEV_ANSWER_MAX} characters; `photos` the ids of pictures uploaded to the artifact, as a note's
 *   (dev-notes.ts), written as `answerPhotos` when there are any; `if_match` is the sha256 the question was read with (never `"*"`), so
 *   an answer never lands on a question that changed since. The core writes `answer` and `answeredAt` (its own clock,
 *   milliseconds) into the document and nothing else, for the same viewer {@link mayUseDev} names, and only where the
 *   declaration's `db` capability would let that viewer write the document.
 *
 * - the agent's work ({@link cardsOf}): the `andamento` documents that are a card (a `title` and one of the four
 *   `status` words), by status (with the owner first, done last), then `order`, then id, each with the fields the
 *   panel shows and no other, its texts cut to a fair length; and when an agent last read what the owner wrote
 *   ({@link lastRead}, from `meta/leitura`). The panel only reads them (`GET /api/frame/dev/andamento`), for the same
 *   viewer and under the same db rules as the questions.
 *
 * - the plan ({@link planOf}): those cards and questions as one path, for the Plano tab (`GET /api/frame/dev/plano`,
 *   read only, same viewer, same db rules).
 *
 * Nothing here reads or writes a store: the core's routes do, and only the answer writes.
 */

import { createHash } from 'node:crypto';
import { DEV_TEXT_MAX, FRAME_DEV_CAPABILITY } from '@openartifactsai/protocol';
import { photosAsk } from './dev-notes.ts';
import type { FrameViewer } from './env.ts';
import { FrameError } from './files.ts';
import type { DevAndamento, DevCard, DevCardStatus, DevDecided, DevDuvida, DevDuvidasPage, DevPlanNode, DevPlano, DevPlanState } from './wire.ts';

/** The name a page artifact declares among its capabilities to turn its Dev panel on. */
export const DEV_CAPABILITY = FRAME_DEV_CAPABILITY;
/** The collection the questions are kept in. */
export const DEV_DUVIDAS = 'duvidas';
/** The collection the agent's work is kept in, and the document that says when an agent last read the owner's words. */
export const DEV_ANDAMENTO = 'andamento';
export const DEV_LEITURA = 'meta/leitura';
/** The most cards one read gives (`total` still counts them all), and the longest of each of a card's texts. */
export const DEV_CARDS_MAX = 200;
export const DEV_CARD_TITLE_MAX = 300;
export const DEV_CARD_DETAIL_MAX = 2000;
export const DEV_CARD_WHO_MAX = 100;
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
export function mayUseDev(viewer: Pick<FrameViewer, 'level' | 'guest' | 'readOnly' | 'canDev' | 'snapshot'>): boolean {
  return viewer.canDev === true && viewer.level === 'owner' && !viewer.guest && !viewer.readOnly && !viewer.snapshot;
}

/** A document's `order`: its number, or 0. */
const orderOf = (data: Record<string, unknown>): number => (typeof data.order === 'number' && Number.isFinite(data.order) ? data.order : 0);

/**
 * Whether a document's `answer` is one (see the file's note): text that is not blank, a boolean, or a finite number.
 * `false` and `0` are answers; `''`, spaces only, `null`, an object or a list are not.
 */
export function isAnswer(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'boolean') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

/** Whether a question still waits: it asks something and holds no answer. */
export function isOpen(data: Record<string, unknown>): boolean {
  return typeof data.q === 'string' && data.q.trim() !== '' && !isAnswer(data.answer);
}

/** The longest answer the panel records, in characters. */
export const DEV_ANSWER_MAX = DEV_TEXT_MAX;
/** The largest body of an answer's request, in bytes: an answer of {@link DEV_ANSWER_MAX} characters fits, whatever they are. */
export const DEV_ANSWER_BODY_MAX = 6 * DEV_TEXT_MAX + 24 * 1024;
/** A document id, as the db capability's grammar has one segment. */
const DOC_ID = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ANSWER_FIELDS: readonly string[] = ['id', 'answer', 'if_match', 'photos'];

/** An answer as the panel sends it, checked. */
export interface DevAnswerAsk {
  /** The question's document id in `duvidas`. */
  id: string;
  /** The answer, trimmed: never blank. */
  answer: string;
  /** The sha256 the question was read with. */
  ifMatch: string;
  /** The pictures that go with it: asset ids. */
  photos: string[];
}

/**
 * The body of `POST /api/frame/dev/duvidas/answer`, checked (see the file's note): `{id, answer, if_match, photos?}` and no
 * other field, each of its kind. Throws `invalid_argument` (400) for anything else; it never repeats what the body held.
 */
export function answerAsk(body: unknown): DevAnswerAsk {
  const bad = (what: string): FrameError => new FrameError('invalid_argument', `An answer is {id, answer, if_match, photos?}: ${what}.`);
  if (!isObject(body)) throw bad('the body is a JSON object');
  if (Object.keys(body).some((key) => !ANSWER_FIELDS.includes(key))) throw bad('no other field is taken');
  const { id, answer, if_match: ifMatch, photos = [] } = body;
  if (typeof id !== 'string' || !DOC_ID.test(id) || id === '.' || id === '..') throw bad('id is the question’s id');
  if (typeof answer !== 'string') throw bad('answer is text');
  const text = answer.trim();
  if (!text) throw bad('answer is not blank');
  if (text.length > DEV_ANSWER_MAX) throw bad(`answer is at most ${DEV_ANSWER_MAX} characters`);
  if (typeof ifMatch !== 'string' || !SHA256.test(ifMatch)) throw bad('if_match is the sha256 the question was read with');
  return { id, answer: text, ifMatch, photos: photosAsk(photos, bad) };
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
      ...(data.kind === 'recado' ? { kind: 'recado' as const } : {}),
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

/**
 * The revision of an open list: a digest of exactly what the viewer is shown, in its order. Two reads of the same
 * revision cut the same pages; any change a viewer could see (a question answered, added, edited, moved) changes it.
 */
export function revisionOf(open: readonly DevDuvida[]): string {
  return createHash('sha256').update(JSON.stringify(open)).digest('base64url').slice(0, 22);
}

interface Cursor {
  order: number;
  id: string;
  rev: string;
}

const cursorOf = (item: { order: number; id: string }, rev: string): string => Buffer.from(JSON.stringify([item.order, item.id, rev]), 'utf8').toString('base64url');

function afterOf(raw: unknown): Cursor | null {
  if (raw === undefined || raw === null || raw === '') return null;
  try {
    const parsed: unknown = typeof raw === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(raw) ? JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) : null;
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      typeof parsed[0] === 'number' &&
      Number.isFinite(parsed[0]) &&
      typeof parsed[1] === 'string' &&
      typeof parsed[2] === 'string' &&
      /^[A-Za-z0-9_-]{1,64}$/.test(parsed[2])
    ) {
      return { order: parsed[0], id: parsed[1], rev: parsed[2] };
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
 * one, and `stale_cursor` (409) for a cursor cut from another revision of the list: read again from the start.
 */
export function pageOfDuvidas(open: readonly DevDuvida[], opts: { limit?: unknown; cursor?: unknown } = {}): Omit<DevDuvidasPage, 'documents'> {
  const limit = limitOf(opts.limit);
  const after = afterOf(opts.cursor);
  const rev = revisionOf(open);
  if (after && after.rev !== rev) throw new FrameError('stale_cursor', 'The open questions changed since that page: read them again from the start.', 409);
  const rest = after ? open.filter((item) => before(item, after) > 0) : open;
  const items = rest.slice(0, limit);
  const last = items.at(-1);
  return { items, total: open.length, ...(last && rest.length > items.length ? { next_cursor: cursorOf(last, rev) } : {}) };
}

/** The four status words, in the order the panel shows them: what waits for the owner first, what is done last. */
const CARD_STATUS: readonly DevCardStatus[] = ['voce', 'fazendo', 'fila', 'feito'];

/** A text field of a card: text or '', cut to `max` characters. */
const textOf = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
/** A time in milliseconds, or null for anything that is not one. */
const timeOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

/**
 * The agent's work among a collection's documents (see the file's note): the documents with a `title` that is not
 * blank and a `status` of the four, in order, each with the fields the panel shows and no other (never `mark`,
 * `seenAt`, `result` or anything else a document holds). `items` holds at most {@link DEV_CARDS_MAX}; `total` counts
 * every card, and `counts` those of each status.
 */
export function cardsOf(docs: readonly { id: string; data: unknown }[]): Pick<DevAndamento, 'items' | 'total' | 'counts'> {
  const { items, total, counts } = allCardsOf(docs);
  return { items: items.slice(0, DEV_CARDS_MAX), total, counts };
}

/** Every card among a collection's documents, in the board's order, uncut (see {@link cardsOf}). */
function allCardsOf(docs: readonly { id: string; data: unknown }[]): Pick<DevAndamento, 'items' | 'total' | 'counts'> {
  const out: DevCard[] = [];
  const counts: DevAndamento['counts'] = { voce: 0, fazendo: 0, fila: 0, feito: 0 };
  for (const doc of docs) {
    const data = doc.data;
    if (!isObject(data)) continue;
    const title = textOf(data.title, DEV_CARD_TITLE_MAX);
    const status = CARD_STATUS.find((word) => word === data.status);
    if (!title || !status) continue;
    counts[status]++;
    out.push({
      id: doc.id,
      order: orderOf(data),
      status,
      title,
      detail: textOf(data.detail, DEV_CARD_DETAIL_MAX),
      who: textOf(data.who, DEV_CARD_WHO_MAX),
      updatedAt: timeOf(data.updatedAt),
    });
  }
  out.sort((a, b) => CARD_STATUS.indexOf(a.status) - CARD_STATUS.indexOf(b.status) || before(a, b));
  return { items: out, total: out.length, counts };
}

/** The path of the Plano, from what is done to what is not started: a card's status, and the state it is shown in. */
const PLAN_ORDER: readonly (readonly [DevCardStatus, DevPlanState])[] = [
  ['feito', 'confirmado'],
  ['voce', 'duvida'],
  ['fazendo', 'execucao'],
  ['fila', 'planejado'],
];
/** The point that holds the questions: a card's key has a prefix, so none can be this one. */
export const DEV_PLAN_ASKS = 'perguntas';
/** The most answered questions a point lists (`answered` still counts them all). */
export const DEV_DECIDED_MAX = 50;

/** The answered questions among a collection's documents, the last answered first. */
function decidedOf(docs: readonly { id: string; data: unknown }[]): DevDecided[] {
  const out: (DevDecided & { order: number })[] = [];
  for (const { id, data } of docs) {
    if (!isObject(data) || typeof data.q !== 'string' || !data.q.trim() || !isAnswer(data.answer)) continue;
    const answer = typeof data.answer === 'boolean' ? (data.answer ? 'Sim' : 'Não') : String(data.answer).trim().slice(0, DEV_ANSWER_MAX);
    out.push({ id, order: orderOf(data), q: data.q, answer, answeredAt: timeOf(data.answeredAt) });
  }
  out.sort((a, b) => (b.answeredAt ?? 0) - (a.answeredAt ?? 0) || before(a, b));
  return out.map(({ order: _, ...item }) => item);
}

/**
 * The cards a plan shows, at most {@link DEV_CARDS_MAX}. Past the limit, what waits for the owner and what is done stay,
 * and what is in progress or planned is cut first (the board's own cut, {@link cardsOf}, would drop what is done). When
 * what waits for the owner alone fills the plan, one place is still kept for the newest finished card, so the path never
 * loses what is done; with more finished cards than places, the newest stay.
 */
function planCardsOf(all: readonly DevCard[]): DevCard[] {
  if (all.length <= DEV_CARDS_MAX) return [...all];
  const waiting = all.filter((card) => card.status === 'voce');
  const finished = all.filter((card) => card.status === 'feito').sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const rest = all.filter((card) => card.status === 'fazendo' || card.status === 'fila');
  return [...waiting.slice(0, finished.length ? DEV_CARDS_MAX - 1 : DEV_CARDS_MAX), ...finished, ...rest].slice(0, DEV_CARDS_MAX);
}

/**
 * The plan, from the documents of `andamento` and `duvidas` and nothing else. Every card is one point, in the state its
 * `status` says, in the board's own order (what is done last comes first among what is done). No document says which
 * card a question is about, so the questions are not put under one: they are all in a point of their own, `perguntas`,
 * between what is done and what is not, there while there is any question (`duvida` while one is open, then
 * `confirmado`). `openCount` is the number the panel says beside "Para você".
 */
export function planOf(cardDocs: readonly { id: string; data: unknown }[], askDocs: readonly { id: string; data: unknown }[]): DevPlano {
  const { items: all, total, counts } = allCardsOf(cardDocs);
  const items = planCardsOf(all);
  const open = openDuvidas(askDocs);
  const decided = decidedOf(askDocs);
  const none = { questions: [], asked: 0, decided: [], answered: 0 };
  const nodes: DevPlanNode[] = [];
  for (const [status, state] of PLAN_ORDER) {
    const cards = items.filter((card) => card.status === status);
    if (status === 'feito') cards.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    for (const { id, title, detail, who, updatedAt } of cards) nodes.push({ key: `trabalho:${id}`, state, title, draft: detail, who, updatedAt, ...none });
    if (status !== 'feito' || !(open.length || decided.length)) continue;
    nodes.push({
      key: DEV_PLAN_ASKS,
      state: open.length ? 'duvida' : 'confirmado',
      title: 'Perguntas',
      draft: '',
      who: '',
      updatedAt: null,
      questions: open.slice(0, DEV_PAGE_MAX),
      asked: open.length,
      decided: decided.slice(0, DEV_DECIDED_MAX),
      answered: decided.length,
    });
  }
  return { nodes, openCount: open.length + counts.voce, left: total - items.length };
}

/** When an agent last read what the owner wrote, from the `meta/leitura` document: `{at, by}`, or null when it holds no time. */
export function lastRead(data: unknown): DevAndamento['read'] {
  if (!isObject(data)) return null;
  const at = timeOf(data.at);
  return at === null ? null : { at, by: textOf(data.by, DEV_CARD_WHO_MAX) };
}
