/**
 * The Dev panel's notes: what the owner of an artifact found wrong with it, written on the page or in the panel (the "Comentários" tab),
 * and what an agent made of each. Kept in the artifact's document store as `dev_notes/<id>`:
 *
 * - written by the panel, once ({@link newNote}): `text`, `photos` (asset ids, `_blobs/<id>`), `place` (where on the
 *   page: the comments' own element anchor `{path, x, y}` with its `label` and `detail`), `status: "new"` and
 *   `createdAt` (the server's clock, milliseconds);
 * - written by the agent, with the data tools it already has: `status` (`seen`, `fixing`, `fixed`), `understood` (its
 *   short reading of the note), `done` (what was done) and `statusAt` (milliseconds). The panel never writes these.
 *
 * Who reads and writes through the panel is its own rule (dev.ts, `mayUseDev`) and then the db rules, both in the core.
 * The page's own db calls reach the collection too, so the db rules keep it to the owner's level whatever the
 * declaration says (access.ts). That does not stop a script of the page the owner has open, which acts as the owner,
 * nor a site admin, who holds the owner's level. Pure functions, as dev.ts: nothing here reads or writes a store.
 */

import { DEV_NOTES_COLLECTION, DEV_TEXT_MAX } from '@openartifactsai/protocol';
import { FrameError } from './files.ts';
import type { DevNote, DevNotePlace, DevNotes, DevNoteStatus } from './wire.ts';

/** The collection the notes are kept in. */
export const DEV_NOTES = DEV_NOTES_COLLECTION;
/** The longest note, in characters, and the most pictures one holds. */
export const DEV_NOTE_MAX = DEV_TEXT_MAX;
export const DEV_NOTE_PHOTOS_MAX = 10;
/** The largest body of a note's request, in bytes: a note at every limit fits, whatever its characters are. */
export const DEV_NOTE_BODY_MAX = 6 * DEV_TEXT_MAX + 24 * 1024;
/** The most notes one read gives of each list (the totals still count them all). */
export const DEV_NOTES_MAX = 200;
/** The kinds of picture a note takes: what a browser draws, and nothing that can hold a script. */
export const DEV_NOTE_PHOTO_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** The longest of each of a place's texts. */
export const DEV_PLACE_PATH_MAX = 1000;
export const DEV_PLACE_LABEL_MAX = 200;
export const DEV_PLACE_DETAIL_MAX = 1500;
/** The longest of the agent's texts, as shown. */
export const DEV_NOTE_REPLY_MAX = 4000;

const STATUS: readonly DevNoteStatus[] = ['new', 'seen', 'fixing', 'fixed'];
const PHOTO_ID = /^[0-9a-f]{32}$/;
const NOTE_KEY = /^[0-9a-z]{16,64}$/;
const FIELDS: readonly string[] = ['key', 'text', 'photos', 'place'];
const PLACE_FIELDS: readonly string[] = ['path', 'x', 'y', 'label', 'detail'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isShare = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
const textOf = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const timeOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** The pictures of a note or of an answer, as sent: asset ids, each once. `bad` makes the refusal. */
export function photosAsk(photos: unknown, bad: (what: string) => FrameError): string[] {
  if (!Array.isArray(photos) || photos.length > DEV_NOTE_PHOTOS_MAX) throw bad(`photos is a list of at most ${DEV_NOTE_PHOTOS_MAX}`);
  if (photos.some((id) => typeof id !== 'string' || !PHOTO_ID.test(id))) throw bad('each photo is an asset’s id');
  return [...new Set(photos as string[])];
}

/** A note as the panel sends it, checked. */
export interface DevNoteAsk {
  /** The panel's name for this note, the same when it is sent again: the document's id, so it is written once. */
  key: string | null;
  text: string;
  photos: string[];
  place: DevNotePlace | null;
}

function placeAsk(raw: unknown, bad: (what: string) => FrameError): DevNotePlace {
  if (!isObject(raw) || Object.keys(raw).some((key) => !PLACE_FIELDS.includes(key))) throw bad('place is {path, x, y, label, detail}');
  const { path, x, y, label, detail = '' } = raw;
  if (typeof path !== 'string' || path.length > DEV_PLACE_PATH_MAX) throw bad(`place.path is text of at most ${DEV_PLACE_PATH_MAX} characters`);
  if (!isShare(x) || !isShare(y)) throw bad('place.x and place.y are from 0 to 1');
  if (typeof label !== 'string' || !label.trim() || label.length > DEV_PLACE_LABEL_MAX) throw bad(`place.label is text of 1 to ${DEV_PLACE_LABEL_MAX} characters`);
  if (typeof detail !== 'string' || detail.length > DEV_PLACE_DETAIL_MAX) throw bad(`place.detail is text of at most ${DEV_PLACE_DETAIL_MAX} characters`);
  return { path, x, y, label: label.trim(), detail: detail.trim() };
}

/**
 * The body of `POST /api/frame/dev/notes`, checked: `{key?, text, photos?, place?}` and no other field. Throws
 * `invalid_argument` (400) for anything else; it never repeats what the body held.
 */
export function noteAsk(body: unknown): DevNoteAsk {
  const bad = (what: string): FrameError => new FrameError('invalid_argument', `A note is {key?, text, photos?, place?}: ${what}.`);
  if (!isObject(body)) throw bad('the body is a JSON object');
  if (Object.keys(body).some((key) => !FIELDS.includes(key))) throw bad('no other field is taken');
  const { key = null, text, photos = [], place } = body;
  if (key !== null && (typeof key !== 'string' || !NOTE_KEY.test(key))) throw bad('key is 16 to 64 lowercase letters and digits');
  if (typeof text !== 'string') throw bad('text is text');
  const said = text.trim();
  if (!said) throw bad('text is not blank');
  if (said.length > DEV_NOTE_MAX) throw bad(`text is at most ${DEV_NOTE_MAX} characters`);
  return { key, text: said, photos: photosAsk(photos, bad), place: place === undefined || place === null ? null : placeAsk(place, bad) };
}

/** The document of a new note: only what the owner wrote, and the server's time. */
export function newNote(ask: DevNoteAsk, createdAt: number): Record<string, unknown> {
  return { text: ask.text, photos: ask.photos, ...(ask.place ? { place: { ...ask.place } } : {}), status: 'new', createdAt };
}

function placeOf(raw: unknown): DevNotePlace | null {
  if (!isObject(raw)) return null;
  const label = textOf(raw.label, DEV_PLACE_LABEL_MAX);
  if (!label) return null;
  // A selector cut short would name another element: one too long names none.
  const path = typeof raw.path === 'string' && raw.path.length <= DEV_PLACE_PATH_MAX ? raw.path : '';
  return { path, x: isShare(raw.x) ? raw.x : 0.5, y: isShare(raw.y) ? raw.y : 0.5, label, detail: textOf(raw.detail, DEV_PLACE_DETAIL_MAX) };
}

/**
 * The notes among a collection's documents (those with a `text`), newest first, each with the fields the panel shows
 * and no other: the open ones, and the history (`fixed`). A `status` that is none of the four words is `new`: a note
 * is never called handled on a word that cannot be read. Each list holds at most {@link DEV_NOTES_MAX}.
 */
export function notesOf(docs: readonly { id: string; data: unknown }[]): Pick<DevNotes, 'open' | 'history' | 'total'> {
  const all: DevNote[] = [];
  for (const { id, data } of docs) {
    if (!isObject(data)) continue;
    const text = textOf(data.text, DEV_NOTE_MAX);
    if (!text) continue;
    all.push({
      id,
      text,
      photos: Array.isArray(data.photos) ? data.photos.filter((p): p is string => typeof p === 'string' && PHOTO_ID.test(p)).slice(0, DEV_NOTE_PHOTOS_MAX) : [],
      place: placeOf(data.place),
      status: STATUS.find((word) => word === data.status) ?? 'new',
      understood: textOf(data.understood, DEV_NOTE_REPLY_MAX),
      done: textOf(data.done, DEV_NOTE_REPLY_MAX),
      createdAt: timeOf(data.createdAt),
      statusAt: timeOf(data.statusAt),
    });
  }
  all.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (a.id < b.id ? -1 : 1));
  const open = all.filter((note) => note.status !== 'fixed');
  const history = all.filter((note) => note.status === 'fixed');
  return { open: open.slice(0, DEV_NOTES_MAX), history: history.slice(0, DEV_NOTES_MAX), total: { open: open.length, history: history.length } };
}
