/**
 * A fingerprint of an artifact's content files, for telling whether they changed since a folder's checkpoint was
 * recorded (`FolderCheckpoint.contentPrint`, issue #109). It hashes, in path order, each content file's path relative to
 * the artifact's root, its size and its modification time, so a file added (whatever its modification time), removed,
 * renamed, resized or touched gives another print. It does not read the files: an edit that keeps a file's size and its
 * modification time is not seen.
 *
 * A symbolic link to a file counts as that file, with where the link points. The walk does not go through one to a
 * folder (it can lead back up, or out of the artifact).
 *
 * It answers `null`, never a print, when it cannot say: a folder (the root or one below it) that cannot be listed, a file
 * that cannot be read for its size and time (gone meanwhile), an entry that is neither a file nor a folder (a link to a
 * folder, a pipe), or a tree beyond the walk's bounds. A print of part of the files would let two different trees look
 * the same.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readlinkSync, statSync, type Dirent } from 'node:fs';
import { join } from 'node:path';

/** Whether a file under an artifact's root is content (not a marker, agent state, a blob or the version history). */
export function isContentPath(rel: string): boolean {
  const parts = rel.split('/');
  return !!rel && !parts.some((part) => part.startsWith('.')) && parts[0] !== '_agent' && parts[0] !== '_blobs' && parts[0] !== 'history';
}

/** The walk's bounds: entries listed in all, and folder levels below the root. Past either, the print is unknown. */
export const CONTENT_PRINT_LIMITS = { entries: 4000, depth: 5 } as const;

/** What the walk reads, so a test can make a listing or a stat fail. */
export interface ContentPrintFs {
  readdir(dir: string): Dirent[];
  stat(path: string): { size: bigint; mtimeNs: bigint; isFile(): boolean };
}

const nodeFs: ContentPrintFs = {
  readdir: (dir) => readdirSync(dir, { withFileTypes: true }),
  stat: (path) => statSync(path, { bigint: true }),
};

/** The fingerprint of the content files under `root`, or `null` when they could not all be read (see the module). */
export function contentPrint(root: string, fs: ContentPrintFs = nodeFs): string | null {
  const lines: string[] = [];
  let seen = 0;
  const walk = (dir: string, rel: string, depth: number): boolean => {
    let entries: Dirent[];
    try {
      entries = fs.readdir(dir);
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (++seen > CONTENT_PRINT_LIMITS.entries) return false;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      // Bookkeeping (markers, agent state, blobs, history) is not content, nor are exports and dependencies.
      if (!isContentPath(path) || entry.name === 'node_modules' || entry.name === 'exports') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth >= CONTENT_PRINT_LIMITS.depth || !walk(full, path, depth + 1)) return false;
        continue;
      }
      try {
        const stat = fs.stat(full);
        // What a link leads to is followed here, so a link to a folder is no file: its own time says nothing of the files in it.
        if (!stat.isFile()) return false;
        const link = entry.isSymbolicLink() ? ` ${JSON.stringify(readlinkSync(full))}` : '';
        lines.push(`${JSON.stringify(path)} ${stat.size} ${stat.mtimeNs}${link}`);
      } catch {
        return false;
      }
    }
    return true;
  };
  if (!walk(root, '', 0)) return null;
  lines.sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
