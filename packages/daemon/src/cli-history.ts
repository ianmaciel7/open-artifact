/**
 * `open-artifacts history <folder> …`: a page's versions from the command line (page-history.ts). It works on the
 * folder directly, with no daemon; the page's open views reload when a restore changes its files. The types with an
 * editor keep their own versions, listed by their own `open-artifacts history` (the type server's).
 *
 *   history <folder> [--all] [--json]       versions, newest first (30 unless --all)
 *   history <folder> show <n> <path>        a file as version n left it
 *   history <folder> restore <n> [path…]    bring version n back (every file, or these); a version of its own
 *
 * Listing first records whatever changed on disk since the last version, so the latest edits are in the list. A
 * restore whose staging folder cannot be removed afterwards succeeded: it exits 0 and prints a warning on stderr.
 */

import * as nodeFs from 'node:fs';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { textOf, type StoredVersion } from '@openartifactsai/server-sdk/history';
import { catchUpPage, pageHistory, pageVersionBytesMatch, restorePage, type PageReadFs, type RestoreFs } from './page-history.ts';

export const HISTORY_USAGE = 'history <page folder> [--all] [--json] | show <n> <path> | restore <n> [path…]';

/** Versions printed without `--all`. */
const SHOWN = 30;

/** What the command printed, and its exit code; `warning`: what to tell the person besides (it did not fail). */
export interface HistoryCommandResult {
  code: number;
  out: string;
  warning?: string;
}

/** `2026-11-16 14:03` in local time. */
function when(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function who(version: StoredVersion): string {
  if (version.author.kind === 'system') return 'Original';
  if (version.author.kind === 'agent') return 'Agent';
  return version.author.name || 'Someone';
}

/** The folder's type, from its `.artifact.json` (null: none, or unreadable). */
function typeOf(root: string): string | null {
  try {
    const marker = JSON.parse(readFileSync(join(root, '.artifact.json'), 'utf8')) as { type?: unknown };
    return typeof marker.type === 'string' ? marker.type : null;
  } catch {
    return null;
  }
}

/** `history …` (the arguments after `history`). `fs`: the disk (a test's, one that fails). */
export function historyCommand(args: string[], fs: RestoreFs & PageReadFs = nodeFs): HistoryCommandResult {
  const fail = (message: string): HistoryCommandResult => ({ code: 1, out: message });
  const json = args.includes('--json');
  const all = args.includes('--all');
  const positional = args.filter((arg) => arg !== '--json' && arg !== '--all');
  const dir = positional[0];
  if (!dir) return fail(`Pass the page's folder: open-artifacts ${HISTORY_USAGE}`);
  const root = resolve(dir);
  if (!existsSync(join(root, '.artifact.json'))) return fail(`${root} is not an artifact folder.`);
  const type = typeOf(root);
  if (type !== 'page') {
    return fail(`${root} is ${type ? `a ${type}` : 'not a page'}: this command lists a page's versions. A type with an editor lists its own with its own command (its reference/cli.md, History).`);
  }
  const history = pageHistory(root);
  const action = positional[1];
  // The latest edits first, so they are listed, and a restore can be undone. A page that cannot be read is listed as
  // the history last kept it, but is not restored over: what is on disk now would not be kept.
  let behind: string | undefined;
  try {
    catchUpPage(history, root, fs);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (action === 'restore') return fail(`Nothing was restored: the files as they are now could not be kept as a version first. ${reason}`);
    behind = `The latest changes on disk are not in the history: ${reason}`;
  }

  if (action === 'show' || action === 'restore') {
    const n = Number(positional[2]);
    const version = Number.isInteger(n) ? history.version(n) : undefined;
    if (!version) return fail(`There is no version ${positional[2] ?? ''}. Run \`open-artifacts history ${dir}\` to list them.`);
    const paths = positional.slice(3);
    if (action === 'show') {
      if (paths.length !== 1) return fail('Pass one path: open-artifacts history <folder> show <n> <path>.');
      const sha = history.stateAt(n)?.get(paths[0]!);
      if (!sha) return fail(`${paths[0]} did not exist after version ${n}.`);
      const bytes = history.read(sha);
      if (bytes && !pageVersionBytesMatch(bytes, sha)) return fail(`Version ${n} has corrupt content for ${paths[0]}; nothing was shown.`);
      const text = bytes ? textOf(bytes) : undefined;
      if (typeof text !== 'string') return fail(`${paths[0]} is not text (or no longer kept).`);
      return { code: 0, out: text, ...(behind ? { warning: behind } : {}) };
    }
    try {
      const result = restorePage(history, root, n, paths.length ? paths : undefined, undefined, fs);
      const warning = result.warning ? { warning: result.warning } : {};
      if (json) return { code: 0, out: JSON.stringify({ restored: n, version: result.version?.n ?? null, changed: result.changed, ...warning }, null, 2), ...warning };
      if (!result.version) return { code: 0, out: `Nothing to change: ${paths.length ? 'those files already match' : 'the files already match'} version ${n}.` };
      return { code: 0, out: `Brought back version ${n} as version ${result.version.n}:\n${result.changed.map((p) => `  ${p}`).join('\n')}`, ...warning };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }
  if (action !== undefined) return fail(`Unknown history action "${action}": list (no action), show <n> <path> or restore <n> [path…].`);

  const versions = [...history.versions()].reverse();
  const changes = history.fileChanges();
  if (json) {
    const listed = versions.map((v, i) => ({
      n: v.n,
      at: v.at,
      author: v.author,
      files: changes.get(v.n) ?? [],
      ...(v.restoredFrom !== undefined ? { restoredFrom: v.restoredFrom } : {}),
      ...(i === 0 ? { current: true } : {}),
      ...(v.note !== undefined ? { note: v.note } : {}),
    }));
    return { code: 0, out: JSON.stringify({ type, versions: listed, ...(behind ? { warning: behind } : {}) }, null, 2), ...(behind ? { warning: behind } : {}) };
  }
  if (!versions.length) return { code: 0, out: 'No versions yet.', ...(behind ? { warning: behind } : {}) };
  const shown = all ? versions : versions.slice(0, SHOWN);
  const lines = [`${versions.length} version(s), newest first:`];
  for (const [i, v] of shown.entries()) {
    const files = changes.get(v.n) ?? [];
    const list = files.slice(0, 4).map((f) => `${f.op} ${f.path}`).join(', ') + (files.length > 4 ? `, +${files.length - 4} more` : '');
    const notes = [v.restoredFrom !== undefined ? `restored #${v.restoredFrom}` : '', i === 0 ? 'current' : ''].filter(Boolean).join(', ');
    lines.push(`  #${String(v.n).padEnd(4)} ${when(v.at)}  ${who(v).padEnd(10)}  ${list}${notes ? `  (${notes})` : ''}`);
    if (v.note !== undefined) lines.push(v.note.replace(/^/gm, '        '));
  }
  if (shown.length < versions.length) lines.push(`  … ${versions.length - shown.length} older (--all lists them)`);
  return { code: 0, out: lines.join('\n'), ...(behind ? { warning: behind } : {}) };
}
