/**
 * A page artifact's version history, on this computer: the page's own files as each publish left them, kept in
 * `<root>/history/` by the same store an editor's versions use (`@openartifactsai/server-sdk/history`), so a page an
 * agent rewrote can be listed and brought back (`open-artifacts history <root>`).
 *
 * Tracked: `index.html` and every file beside it, but never what Open Artifacts keeps for itself (the paths a page
 * may not write, as `reservedPath` in server-sdk's frame/files.ts: names starting with `.` or `_`, `db/`, `history/`,
 * `node_modules/`, `comments.json`, `*.lock`). So the page's database, what people wrote through it, is never rewound
 * by a restore, and comments stay as they are.
 *
 * Recorded: before each `Artifact publish` to a page, whatever changed on disk since the last version (the agent's
 * own edits, or the files as they were when the history began, as its first version), then what the publish wrote.
 * Each record is a version of its own, however close together: one publish, one version. What the page itself
 * publishes in the browser, and a hosted site's pages, are not recorded here.
 */

import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { WorkspaceDirectory } from '@openartifactsai/protocol/workspace-files';
import { HISTORY_AGENT, HISTORY_SYSTEM, History, type StoredVersion } from '@openartifactsai/server-sdk/history';

/** Who made a version (the store's own type). */
type HistoryAuthor = typeof HISTORY_AGENT;

/** Whether a page's file is kept in its history: a file of the page, not Open Artifacts' own bookkeeping. */
export function pageTracks(rel: string): boolean {
  const segs = rel.toLowerCase().split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'))) return false;
  if (segs[0]!.startsWith('_')) return false;
  if (segs[0] === 'db' || segs[0] === 'history' || segs[0] === 'node_modules') return false;
  const low = rel.toLowerCase();
  return low !== 'comments.json' && !low.endsWith('.lock');
}

/** The history of the page in `root`. Every record starts a version of its own. */
export function pageHistory(root: string): History {
  return new History(root, { idleMs: 0 });
}

/** The page's tracked files as they are on disk now (path → bytes). Links are not followed. */
export function pageContents(root: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (dir: string, prefix: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        // A folder Open Artifacts keeps (`db`, `history`, `_blobs`, `.git`) is skipped whole.
        if (pageTracks(`${rel}/x`)) walk(join(dir, entry.name), rel);
      } else if (entry.isFile() && pageTracks(rel)) {
        try {
          out.set(rel, readFileSync(join(dir, entry.name)));
        } catch {
          // Gone meanwhile.
        }
      }
    }
  };
  walk(root, '');
  return out;
}

/** Records whatever differs between the page's files and the history's head: the first version, or the agent's. */
export function catchUpPage(history: History, root: string): StoredVersion | null {
  const now = pageContents(root);
  const changes = new Map<string, Buffer | null>(now);
  for (const path of history.head().keys()) if (!now.has(path) && pageTracks(path)) changes.set(path, null);
  return history.record(changes, history.empty ? HISTORY_SYSTEM : HISTORY_AGENT);
}

/** Records `paths` of the page as they are on disk now (gone: deleted), as `who`'s version. */
export function recordPage(history: History, root: string, paths: Iterable<string>, who: HistoryAuthor = HISTORY_AGENT): StoredVersion | null {
  const changes = new Map<string, Buffer | null>();
  for (const path of paths) {
    if (!pageTracks(path)) continue;
    try {
      const file = join(root, ...path.split('/'));
      changes.set(path, lstatSync(file).isFile() ? readFileSync(file) : null);
    } catch {
      changes.set(path, null);
    }
  }
  return changes.size ? history.record(changes, who) : null;
}

/**
 * Brings the page's files back as version `n` left them (all, or `paths`), as a version of its own: recorded first,
 * then written, so the next catch-up finds nothing new. The database and comments are left as they are. Throws when
 * the version is not kept.
 */
export function restorePage(history: History, root: string, n: number, paths?: string[], who: HistoryAuthor = HISTORY_AGENT): { version: StoredVersion | null; changed: string[] } {
  const restored = history.restoreTo(n, paths);
  if (!restored) throw new Error(`Version ${n} is not kept (or a file it holds is missing from the history).`);
  for (const path of restored.keys()) if (!pageTracks(path)) restored.delete(path);
  const directory = new WorkspaceDirectory(root);
  // Every path is checked before anything is written: none may lead out of the folder.
  const files = [...restored].map(([path, bytes]) => ({ path, bytes, file: directory.resolve(join(root, ...path.split('/')), false) }));
  const version = history.record(restored, who, { restoredFrom: n });
  for (const { file, bytes } of files) {
    if (bytes === null) {
      rmSync(file, { force: true });
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(temp, bytes, { flag: 'wx' });
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
  return { version, changed: files.map((f) => f.path) };
}
