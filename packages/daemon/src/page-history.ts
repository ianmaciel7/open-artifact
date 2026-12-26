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

import { createHash, randomBytes } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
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

/** Verify stored Page bytes against the content identity the version names, before showing or installing them. */
export function pageVersionBytesMatch(bytes: Buffer, sha: string): boolean {
  return createHash('sha256').update(bytes).digest('hex') === sha;
}

/** The history of the page in `root`. Every record starts a version of its own. */
export function pageHistory(root: string): History {
  return new History(root, { idleMs: 0 });
}

/** The file reads a capture makes: the real disk's, or a test's (a disk that fails). */
export type PageReadFs = Pick<typeof nodeFs, 'lstatSync' | 'readFileSync' | 'readdirSync'>;

/** Whether `error` says the path is not there (so a file of the page is really gone), not that it could not be read. */
const absent = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** A read that failed for another reason than the file being gone: the capture stops, so nothing is taken for removed. */
const unreadable = (what: string, error: unknown): Error =>
  new Error(`${what} could not be read (${error instanceof Error ? error.message : String(error)}); no version was recorded, and the files on disk are as they were.`);

/**
 * The page's tracked files as they are on disk now (path → bytes). Links are not followed. A file or folder that is
 * gone (`ENOENT`) is simply not there; one that cannot be read for another reason (`EACCES`, `EIO`) throws, so a
 * capture never mistakes an unreadable file for a removed one.
 */
export function pageContents(root: string, io: PageReadFs = nodeFs): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (dir: string, prefix: string): void => {
    let entries;
    try {
      entries = io.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      // Gone meanwhile (or the page's folder is): nothing of it is there.
      if (absent(error)) return;
      throw unreadable(prefix ? `The folder ${prefix}` : "The page's folder", error);
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        // A folder Open Artifacts keeps (`db`, `history`, `_blobs`, `.git`) is skipped whole.
        if (pageTracks(`${rel}/x`)) walk(join(dir, entry.name), rel);
      } else if (entry.isFile() && pageTracks(rel)) {
        try {
          out.set(rel, io.readFileSync(join(dir, entry.name)));
        } catch (error) {
          // Gone meanwhile.
          if (!absent(error)) throw unreadable(rel, error);
        }
      }
    }
  };
  walk(root, '');
  return out;
}

/**
 * Records whatever differs between the page's files and the history's head: the first version, or the agent's.
 * Throws, recording nothing, when a file or folder of the page cannot be read.
 */
export function catchUpPage(history: History, root: string, io: PageReadFs = nodeFs): StoredVersion | null {
  const now = pageContents(root, io);
  const changes = new Map<string, Buffer | null>(now);
  for (const path of history.head().keys()) if (!now.has(path) && pageTracks(path)) changes.set(path, null);
  return history.record(changes, history.empty ? HISTORY_SYSTEM : HISTORY_AGENT);
}

/**
 * Records `paths` of the page as they are on disk now (gone: deleted), as `who`'s version. Throws, recording nothing,
 * when one of them cannot be read for another reason than being gone.
 */
export function recordPage(history: History, root: string, paths: Iterable<string>, who: HistoryAuthor = HISTORY_AGENT, io: PageReadFs = nodeFs): StoredVersion | null {
  const changes = new Map<string, Buffer | null>();
  for (const path of paths) {
    if (!pageTracks(path)) continue;
    const file = join(root, ...path.split('/'));
    try {
      changes.set(path, io.lstatSync(file).isFile() ? io.readFileSync(file) : null);
    } catch (error) {
      if (!absent(error)) throw unreadable(path, error);
      changes.set(path, null);
    }
  }
  return changes.size ? history.record(changes, who) : null;
}

/** The file operations a restore makes: the real disk's, or a test's (a disk that ignores case, one that fails). */
export type RestoreFs = Pick<typeof nodeFs, 'lstatSync' | 'mkdirSync' | 'readdirSync' | 'renameSync' | 'rmSync' | 'rmdirSync' | 'writeFileSync'>;

/** A path as a disk that ignores case and Unicode form compares it (Windows, macOS): `Logo.svg` and `logo.svg` are one. */
const folded = (path: string): string => path.normalize('NFC').toLowerCase();

/**
 * Brings the page's files back as version `n` left them (all, or `paths`), as a version of its own, so the next
 * catch-up finds nothing new. The database and comments are left as they are. Throws when the version is not kept,
 * and when the restore cannot finish, with the page's files and its history as they were.
 *
 * How, so that it holds on a disk that ignores case (where `Logo.svg` and `logo.svg` are one file) and where a folder
 * became a file of the same name or the other way round: every path is checked first; the new bytes are written into
 * a hidden staging folder in the page; then the files the restore removes or replaces are moved aside into it, the
 * removals first (so a removed `logo.svg` cannot take a restored `Logo.svg` with it), and folders left empty are
 * removed (so a file can come back in their place); then the new files are moved in and the version is recorded. A
 * failure at any step up to the record puts back what was moved, in reverse order. Once the version is recorded the
 * restore has happened: if the staging folder cannot be removed after that, the files are left restored and the result
 * carries a `warning` that names the folder, instead of an error.
 */
export function restorePage(
  history: History,
  root: string,
  n: number,
  paths?: string[],
  who: HistoryAuthor = HISTORY_AGENT,
  fs: RestoreFs = nodeFs,
): { version: StoredVersion | null; changed: string[]; warning?: string } {
  const target = history.stateAt(n);
  const restored = history.restoreTo(n, paths);
  if (!target || !restored) throw new Error(`Version ${n} is not kept (or a file it holds is missing from the history).`);
  for (const [path, bytes] of restored) {
    if (!pageTracks(path)) restored.delete(path);
    else if (bytes !== null && !pageVersionBytesMatch(bytes, target.get(path) ?? '')) {
      throw new Error(`Version ${n} has corrupt content for ${path}; nothing was restored.`);
    }
  }
  if (!restored.size) return { version: null, changed: [] };
  const directory = new WorkspaceDirectory(root);
  // Every path is checked before anything is written: none may lead out of the folder.
  const plan = [...restored].map(([path, bytes]) => ({ path, bytes, file: directory.resolve(join(root, ...path.split('/')), false) }));
  const removals = plan.filter((item) => item.bytes === null);
  const writes = plan.filter((item): item is typeof item & { bytes: Buffer } => item.bytes !== null);
  // The page's folder as the resolved paths spell it (each is `<top><sep><path>`).
  const top = plan[0]!.file.slice(0, plan[0]!.file.length - plan[0]!.path.length - 1);
  const exists = (file: string): nodeFs.Stats | null => {
    try {
      return fs.lstatSync(file);
    } catch (error) {
      if (absent(error)) return null;
      throw error;
    }
  };

  // A file that would come back inside a folder whose name is a file now, which the restore does not remove: refused
  // before anything changes (a restore of some paths only; a whole restore removes that file).
  const removed = new Set(removals.map((item) => folded(item.path)));
  for (const { path } of writes) {
    const steps = path.split('/');
    for (let i = 1; i < steps.length; i++) {
      const folder = steps.slice(0, i).join('/');
      const info = exists(join(top, ...steps.slice(0, i)));
      if (info && !info.isDirectory() && !removed.has(folded(folder))) {
        throw new Error(`${folder} is a file now, and version ${n} has ${path} inside a folder of that name: restore ${folder} too (or the whole version). Nothing was changed.`);
      }
    }
  }

  const stage = join(top, `.history-restore-${process.pid}-${randomBytes(4).toString('hex')}`);
  fs.mkdirSync(stage);
  const undo: Array<() => void> = [];
  /** Removes the empty folders from `dir` up to, not including, `stop`. */
  const prune = (dir: string, stop: string): void => {
    for (let at = dir; at !== stop && at.length > stop.length && at !== dirname(at); at = dirname(at)) {
      try {
        fs.rmdirSync(at);
      } catch {
        return;
      }
    }
  };
  /** Removes the staging folder: null when it is gone, else what to tell the person (the folder is kept). */
  const removeStage = (): string | null => {
    try {
      fs.rmSync(stage, { recursive: true, force: true });
      return null;
    } catch (error) {
      return `the staging folder could not be removed (${error instanceof Error ? error.message : String(error)}): it is kept at ${stage}, and can be deleted.`;
    }
  };
  let step = 'staging';
  let version: StoredVersion | null;
  try {
    // 1. The new bytes, staged: nothing of the page has changed if this fails (a full disk).
    const staged = writes.map(({ bytes }, i) => {
      const file = join(stage, `${i}.tmp`);
      fs.writeFileSync(file, bytes, { flag: 'wx' });
      return file;
    });
    // 2. What is removed or replaced, moved aside: removals first, then what a write replaces. A folder is left.
    let aside = 0;
    for (const { path, file } of [...removals, ...writes]) {
      step = path;
      const info = exists(file);
      if (!info || info.isDirectory()) continue;
      const backup = join(stage, `${aside++}.aside`);
      fs.renameSync(file, backup);
      undo.push(() => {
        fs.mkdirSync(dirname(file), { recursive: true });
        fs.renameSync(backup, file);
      });
    }
    // Folders the removals left empty go too, so a file of the same name can come back.
    for (const { file } of removals) prune(dirname(file), top);
    // 3. The new files, moved in.
    writes.forEach(({ path, file }, i) => {
      step = path;
      const made = fs.mkdirSync(dirname(file), { recursive: true });
      if (made) undo.push(() => prune(dirname(file), dirname(made)));
      fs.renameSync(staged[i]!, file);
      undo.push(() => fs.rmSync(file, { force: true }));
    });
    // 4. The version, last: a restore that did not happen is not in the history.
    step = 'the history';
    version = history.record(restored, who, { restoredFrom: n });
  } catch (error) {
    const failed: string[] = [];
    for (const back of undo.reverse()) {
      try {
        back();
      } catch (undoError) {
        failed.push(undoError instanceof Error ? undoError.message : String(undoError));
      }
    }
    const reason = error instanceof Error ? error.message : String(error);
    if (failed.length) {
      throw new Error(`Version ${n} could not be brought back (${step}: ${reason}), and putting the files back failed too (${failed.join('; ')}): what was moved aside is in ${stage}.`);
    }
    const left = removeStage();
    throw new Error(`Version ${n} could not be brought back (${step}: ${reason}); the page's files are as they were${left ? `, but ${left}` : '.'}`);
  }
  // Committed: what is left is cleanup, and a cleanup that fails undoes nothing.
  const left = removeStage();
  return { version, changed: plan.map((item) => item.path), ...(left ? { warning: `Version ${n} was brought back, but ${left}` } : {}) };
}
