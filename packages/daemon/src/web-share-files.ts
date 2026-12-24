/**
 * What of an artifact folder goes to the share service: the manifest of one revision (the protocol's `share.ts`).
 *
 * The folder as the export archive carries it (`archiveIncludes`, the protocol's mirror of the archive's own rule: no
 * `_agent/`, no temp files or junk), minus the version history (`history/`) and the comments (`comments.json`) and tasks (`_tasks.json`), and
 * the Dev panel's notes (`db/dev_notes/`, the owner's own) with the pictures only they use, and with no dot file at all (`.artifact.json`, `.gitignore` and a Doc's `doc/.sessions.json` included: the service
 * refuses a path step that starts with a dot, and writes what the viewer needs itself). Symbolic links are not
 * followed, as the archive does not follow them.
 *
 * Uploads (`_blobs/<id>.<ext>`, or a bare `_blobs/<id>` with its record `<id>.json`, as the type server finds them)
 * are listed at the address the page asks for them, `_blob/<id>`, with their folder path as `source` ({@link
 * sharedPathOf}); every other file of `_blobs/` at its own path. Each file's sha256 is cached by size and modification
 * time, as the Link sync caches its etags.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { BLOB_RECORD_MEDIA_TYPES, archiveIncludes, blobFileNames, devNotePhotoIds, isDevNotesPath, isTasksPath, mediaTypeOf, uploadIdOfPath, webSharePathKey, webSharePathProblem, type WebShareLeftOut, type WebShareManifestFile } from '@openartifactsai/protocol';

/** The most paths {@link WebShareLeftOut.unservable} names. */
const UNSERVABLE_KEEP = 50;

/** One file of a revision: the manifest's entry and where its bytes are. */
export interface SharedFile extends WebShareManifestFile {
  /** The file on this computer (absolute). */
  file: string;
}

/** What {@link listSharedFiles} found. */
export interface SharedListing {
  files: SharedFile[];
  bytes: number;
  leftOut: WebShareLeftOut;
}

/** The sha256 cache of one folder: path in the folder -> size, modification time and sha256. */
export type HashCache = Map<string, { size: number; mtimeMs: number; sha256: string }>;

/** The upload ids of an artifact's `_blobs/` folder and the file holding each (the type server's rule), or none. */
export function blobFilesOf(root: string): Map<string, string> {
  let entries: Dirent[];
  try {
    entries = readdirSync(join(root, '_blobs'), { withFileTypes: true });
  } catch {
    return new Map();
  }
  return blobFileNames(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
}

/** A media type as the manifest carries it: lowercase, no parameters. */
const bareType = (type: string): string => type.split(';')[0]!.trim().toLowerCase();

/**
 * Where a file of the folder is served on the content origin, and its content type when the path does not say it.
 * `rel` is the path in the folder (forward slashes), already one the archive carries. The one place the
 * folder-to-address mapping lives. An upload, found as the type server finds it (`blobFileNames`: `_blobs/<id>.<ext>`,
 * or a bare `_blobs/<id>` when its record `_blobs/<id>.json` is beside it), is at `_blob/<id>`: an `<id>.<ext>` with the
 * type its extension means, a bare one with its record's type when that is one the type server serves it as, else
 * `application/octet-stream`. Every other file, under `_blobs/` too (a bare upload's record, a second file of one id),
 * is at its own path, so a copy made from the share has the folder as it was. `blobs` is {@link blobFilesOf} of the
 * folder (read here when not given).
 */
export function sharedPathOf(rel: string, root: string, blobs?: Map<string, string>): { path: string; content_type?: string } {
  if (!rel.startsWith('_blobs/')) return { path: rel };
  const name = rel.slice('_blobs/'.length);
  if (name.includes('/')) return { path: rel };
  const id = /^([0-9a-f]{32})(?:\.[a-z0-9]+)?$/.exec(name)?.[1];
  if (!id || (blobs ?? blobFilesOf(root)).get(id) !== name) return { path: rel };
  if (name !== id) return { path: `_blob/${id}`, content_type: bareType(mediaTypeOf(name)) };
  let type = 'application/octet-stream';
  try {
    const record = JSON.parse(readFileSync(join(root, '_blobs', `${id}.json`), 'utf8')) as { contentType?: unknown } | null;
    if (typeof record?.contentType === 'string' && BLOB_RECORD_MEDIA_TYPES.has(record.contentType)) type = record.contentType;
  } catch {
    // An unreadable record: the bytes are still shared, as the type server still serves them.
  }
  return { path: `_blob/${id}`, content_type: type };
}

/**
 * The uploads that only the Dev panel's notes use: those `notes` name, minus any whose id a file that is shared holds
 * too (the page shows that picture itself). Reads the shared files only when a note has a picture.
 */
function noteOnlyUploads(notes: readonly string[], shared: readonly SharedFile[]): Set<string> {
  const ids = new Set<string>();
  for (const note of notes) {
    try {
      for (const id of devNotePhotoIds(readFileSync(note, 'utf8'))) ids.add(id);
    } catch {
      // gone meanwhile
    }
  }
  for (const f of shared) {
    if (!ids.size) break;
    if (uploadIdOfPath(f.source ?? f.path)) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(f.file);
    } catch {
      continue;
    }
    for (const id of ids) if (bytes.includes(id)) ids.delete(id);
  }
  return ids;
}

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The files of one revision of the folder at `root`, sorted by path, and what was left out. `cache` keeps each file's
 * sha256 between calls (a file is hashed again only when its size or time changed); paths no longer there are dropped
 * from it.
 */
export function listSharedFiles(root: string, cache: HashCache = new Map()): SharedListing {
  const leftOut: WebShareLeftOut = { history: 0, comments: false, agent: false, hidden: 0, unservable: [] };
  let found: SharedFile[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const count = (dir: string): number => {
    let n = 0;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) n += entry.isDirectory() ? count(join(dir, entry.name)) : entry.isFile() ? 1 : 0;
    return n;
  };
  const blobs = blobFilesOf(root);
  const walk = (dir: string, rel: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (!rel && entry.name === '_agent') {
        leftOut.agent = true;
        continue;
      }
      if (!rel && entry.name === 'history' && entry.isDirectory()) {
        leftOut.history += count(full);
        continue;
      }
      if (!rel && (entry.name === 'comments.json' || isTasksPath(entry.name))) {
        // The tasks are words about the work, as the comments are: no share carries them.
        leftOut.comments ||= entry.isFile();
        continue;
      }
      // What no export carries, and every dot file (the service refuses a step that starts with a dot).
      if (!archiveIncludes(path) || entry.name.startsWith('.')) {
        leftOut.hidden += entry.isDirectory() ? count(full) : entry.isFile() ? 1 : 0;
        continue;
      }
      if (isDevNotesPath(path) && !entry.isDirectory()) {
        if (entry.isFile()) notes.push(full);
        continue;
      }
      if (entry.isDirectory()) {
        walk(full, path);
        continue;
      }
      if (!entry.isFile()) continue;
      const served = sharedPathOf(path, root, blobs);
      const problem = webSharePathProblem(served.path);
      const key = webSharePathKey(served.path);
      if (problem || seen.has(key)) {
        if (leftOut.unservable.length < UNSERVABLE_KEEP) leftOut.unservable.push(path);
        continue;
      }
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue; // gone meanwhile
      }
      let sha256: string;
      const known = cache.get(path);
      if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) sha256 = known.sha256;
      else {
        let bytes: Buffer;
        try {
          bytes = readFileSync(full);
        } catch {
          continue;
        }
        sha256 = sha256Of(bytes);
        cache.set(path, { size: bytes.length, mtimeMs: stat.mtimeMs, sha256 });
      }
      seen.add(key);
      found.push({
        path: served.path,
        ...(served.path !== path ? { source: path } : {}),
        size: cache.get(path)?.size ?? stat.size,
        sha256,
        ...(served.content_type ? { content_type: served.content_type } : {}),
        file: full,
      });
    }
  };
  walk(root, '');
  if (notes.length) {
    leftOut.notes = notes.length;
    const theirs = noteOnlyUploads(notes, found);
    found = found.filter((f) => !theirs.has(uploadIdOfPath(f.source ?? f.path) ?? ''));
  }
  const kept = new Set(found.map((f) => f.source ?? f.path));
  for (const path of [...cache.keys()]) if (!kept.has(path)) cache.delete(path);
  return { files: found, bytes: found.reduce((sum, f) => sum + f.size, 0), leftOut };
}

/** The manifest entries of a listing (without where the bytes are). */
export function manifestFiles(files: readonly SharedFile[]): WebShareManifestFile[] {
  return files.map(({ file: _file, ...entry }) => entry);
}

/** One digest of a listing's paths and sha256s: equal digests are the same revision. */
export function listingDigest(files: readonly WebShareManifestFile[]): string {
  const hash = createHash('sha256');
  for (const f of files) hash.update(`${f.path}\u0000${f.sha256}\u0000${f.content_type ?? ''}\n`);
  return hash.digest('hex');
}

/** A file's bytes now, and their sha256 (to check they are still what the manifest said). */
export function readShared(file: SharedFile): { bytes: Uint8Array; sha256: string } {
  const bytes = readFileSync(file.file);
  return { bytes, sha256: sha256Of(bytes) };
}
