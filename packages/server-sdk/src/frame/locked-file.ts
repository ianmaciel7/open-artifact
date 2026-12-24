/**
 * How a file of the artifact's folder that several writers change (`comments.json`, `_tasks.json`) is written: one
 * writer at a time, and the whole file replaced at once.
 */

import { randomBytes } from 'node:crypto';
import { closeSync, openSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { FrameError } from './files.ts';

/**
 * How two writes are kept apart: `file`, the O_EXCL lock file every process honours (the agent's CLI and the type
 * server write the same folder); `process`, within this process alone, for a store whose process is the only writer
 * (no file is made, and nothing waits).
 */
export type FileLock = 'file' | 'process';

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;

/** Files being written under the `process` lock, by path: a write that comes back to the same file while it runs. */
const writing = new Set<string>();

/** Runs `write` (which reads the file, changes it and replaces it) while no other writer does. */
export function lockedWrite<T>(file: string, how: FileLock, write: () => T): T {
  const name = basename(file);
  if (how === 'process') {
    // A write runs to its end in one turn of this process, so the only other writer can be `write` itself.
    if (writing.has(file)) throw new FrameError('unavailable', `${name} is being written.`, 409);
    writing.add(file);
    try {
      return write();
    } finally {
      writing.delete(file);
    }
  }
  const lock = `${file}.lock`;
  const started = Date.now();
  let fd: number;
  for (;;) {
    try {
      fd = openSync(lock, 'wx');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
          rmSync(lock, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - started > LOCK_WAIT_MS) throw new FrameError('unavailable', `${name} is locked by another writer.`, 409);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    return write();
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

/** Replaces `root/name` with `text` through a dot temp file beside it, so a reader sees the old file or the new one. */
export function replaceFile(root: string, name: string, text: string): void {
  const tmp = join(root, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(tmp, text, { flag: 'wx' });
  try {
    renameSync(tmp, join(root, name));
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}
