/**
 * The Dev panel's notes, as every place that must keep them the owner's knows them: the documents of the `dev_notes`
 * collection of an artifact's store (`db/dev_notes/<id>.json`; the panel and the shape of a note are server-sdk's
 * `frame/dev-notes.ts`). An agent takes a note as the owner's own word, so only the owner writes one (server-sdk
 * `frame/access.ts`, the hosted agent tools), and no copy made for others carries one (a web share, a hosted copy).
 */

/** The collection the notes are kept in. */
export const DEV_NOTES_COLLECTION = 'dev_notes';

/**
 * The longest text the owner sends from the Dev panel, an answer or a note, in characters (UTF-16 units): about fifteen
 * pages. A document of the store is at most 256 KiB of JSON (server-sdk `frame/db.ts`), where one character takes six
 * bytes at the worst, so a text of this length always fits, whatever it is made of, with room for the rest of its
 * document. The panel's script imports types only: it repeats the number under this constant's type (`client/shell.ts`),
 * so the two cannot differ and still compile.
 */
export const DEV_TEXT_MAX = 40_000;

/**
 * Whether the first step of a db path names the notes' collection, as a disk may read it: a folder on macOS or Windows
 * ignores case, and Windows drops dots at the end of a name and may give it a short one (`DEV_NO~1`).
 */
export function isDevNotesCollection(step: string | undefined): boolean {
  if (step === undefined) return false;
  const name = step.toLowerCase().replace(/\.+$/, '');
  return name === DEV_NOTES_COLLECTION || /^dev_no~\d+$/.test(name);
}

/** Whether a path of the artifact's folder (forward slashes) is the notes' collection or in it. */
export function isDevNotesPath(path: string): boolean {
  const [top, collection] = path.split('/');
  return top?.toLowerCase() === 'db' && isDevNotesCollection(collection);
}

/** The ids of the pictures a stored note names (the text of its document); none when it cannot be read. */
export function devNotePhotoIds(text: string): string[] {
  let note: unknown;
  try {
    note = JSON.parse(text);
  } catch {
    return [];
  }
  const photos = typeof note === 'object' && note !== null ? (note as { photos?: unknown }).photos : undefined;
  return Array.isArray(photos) ? photos.filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) : [];
}

/** The upload a path of the artifact's folder belongs to (`_blobs/<id>`, `<id>.<ext>`, its record `<id>.json`), or null. */
export function uploadIdOfPath(path: string): string | null {
  return /^_blobs\/([0-9a-f]{32})(?:\.[a-z0-9]+)?$/i.exec(path)?.[1]?.toLowerCase() ?? null;
}
