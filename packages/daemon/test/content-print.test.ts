/**
 * The fingerprint a folder's checkpoint keeps of each source (`content-print.ts`, issue #109): it sees a file removed,
 * renamed or added whatever that file's modification time, and it is unknown (`null`), never a print, when the files
 * cannot all be read. The newest modification time alone (the Library's `contentAt`) sees none of the first three.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONTENT_PRINT_LIMITS, contentPrint, type ContentPrintFs } from '../src/content-print.ts';

const at = (iso: string): Date => new Date(iso);

/** A folder with A (older) and B (newer), as the QA case had it. */
function twoFiles(): string {
  const root = tempDir('open-artifacts-content-print-');
  writeFileSync(join(root, 'a.html'), 'A');
  writeFileSync(join(root, 'b.html'), 'B');
  utimesSync(join(root, 'a.html'), at('2026-01-01T00:00:00Z'), at('2026-01-01T00:00:00Z'));
  utimesSync(join(root, 'b.html'), at('2026-02-01T00:00:00Z'), at('2026-02-01T00:00:00Z'));
  return root;
}

/** The newest modification time among the files, as the Library's `contentAt` has it. */
const newest = (root: string): number => Math.max(...readdirSync(root).map((name) => statSync(join(root, name)).mtimeMs));

test('content print: the same files give the same print; bookkeeping does not count', () => {
  const root = twoFiles();
  const print = contentPrint(root);
  assert.match(print ?? '', /^[0-9a-f]{64}$/);
  assert.equal(contentPrint(root), print);
  for (const dir of ['_agent', 'history', '_blobs', '.git', 'node_modules', 'exports']) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, 'x'), 'x');
  }
  writeFileSync(join(root, '.marker'), 'x');
  assert.equal(contentPrint(root), print, 'markers, agent state, blobs, history, exports and dependencies are not content');
  assert.match(contentPrint(tempDir('open-artifacts-content-print-empty-')) ?? '', /^[0-9a-f]{64}$/, 'an empty folder that can be read has a print');
});

test('content print: removing or renaming a file that is not the newest changes it, though the newest time stays', () => {
  const removed = twoFiles();
  const before = contentPrint(removed);
  const newestBefore = newest(removed);
  rmSync(join(removed, 'a.html'));
  assert.equal(newest(removed), newestBefore, 'the newest time alone does not see it');
  assert.notEqual(contentPrint(removed), before);

  const renamed = twoFiles();
  const unrenamed = contentPrint(renamed);
  renameSync(join(renamed, 'a.html'), join(renamed, 'c.html'));
  assert.equal(newest(renamed), newestBefore);
  assert.notEqual(contentPrint(renamed), unrenamed);

  const moved = twoFiles();
  const unmoved = contentPrint(moved);
  mkdirSync(join(moved, 'pages'));
  renameSync(join(moved, 'a.html'), join(moved, 'pages', 'a.html'));
  assert.notEqual(contentPrint(moved), unmoved, 'a file moved into a folder changes it');
});

test('content print: a new file with an older preserved modification time changes it, as does a resize', () => {
  const root = twoFiles();
  const before = contentPrint(root);
  const newestBefore = newest(root);
  writeFileSync(join(root, 'c.html'), 'C');
  utimesSync(join(root, 'c.html'), at('2025-06-01T00:00:00Z'), at('2025-06-01T00:00:00Z'));
  assert.equal(newest(root), newestBefore, 'the newest time alone does not see it');
  const added = contentPrint(root);
  assert.notEqual(added, before);

  writeFileSync(join(root, 'a.html'), 'A longer');
  utimesSync(join(root, 'a.html'), at('2026-01-01T00:00:00Z'), at('2026-01-01T00:00:00Z'));
  assert.notEqual(contentPrint(root), added, 'a file of another size with the same time changes it');
});

/** The node fs, with listings of `failing` folders (and stats of `unstatable` files) refused. */
function failing(failingDirs: (dir: string) => boolean, unstatable: (path: string) => boolean = () => false): ContentPrintFs {
  return {
    readdir: (dir: string): Dirent[] => {
      if (failingDirs(dir)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      return readdirSync(dir, { withFileTypes: true });
    },
    stat: (path: string) => {
      if (unstatable(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return statSync(path, { bigint: true });
    },
  };
}

test('content print: unknown when the folder cannot be listed, or only part of it can be read', () => {
  const root = twoFiles();
  mkdirSync(join(root, 'pages'));
  writeFileSync(join(root, 'pages', 'p.html'), 'P');
  assert.ok(contentPrint(root));

  // Total failure: the root cannot be listed (or is gone). Two such reads are not "the same".
  assert.equal(contentPrint(root, failing((dir) => dir === root)), null);
  assert.equal(contentPrint(join(root, 'not-there')), null);

  // Partial failure: a folder below the root cannot be listed, or a file cannot be read for its size and time.
  assert.equal(contentPrint(root, failing((dir) => dir === join(root, 'pages'))), null);
  assert.equal(contentPrint(root, failing(() => false, (path) => path === join(root, 'a.html'))), null);
});

test('content print: unknown past the walk bounds, never a print of part of the files', () => {
  const wide = tempDir('open-artifacts-content-print-wide-');
  for (let i = 0; i <= CONTENT_PRINT_LIMITS.entries; i++) writeFileSync(join(wide, `f${i}.txt`), '');
  assert.equal(contentPrint(wide), null);
  rmSync(join(wide, 'f0.txt'));
  assert.ok(contentPrint(wide), 'at the bound it is read in full');

  const deep = tempDir('open-artifacts-content-print-deep-');
  let dir = deep;
  for (let level = 0; level < CONTENT_PRINT_LIMITS.depth; level++) mkdirSync((dir = join(dir, `d${level}`)));
  writeFileSync(join(dir, 'leaf.txt'), 'x');
  assert.ok(contentPrint(deep), `${CONTENT_PRINT_LIMITS.depth} levels below the root are read`);
  mkdirSync(join(dir, 'deeper'));
  assert.equal(contentPrint(deep), null, 'a folder below that is not read, so the print is unknown');
});

test('content print: unknown when an entry is a link to a folder, whose files the walk does not read', () => {
  const root = twoFiles();
  const elsewhere = tempDir('open-artifacts-content-print-linked-');
  writeFileSync(join(elsewhere, 'p.html'), 'P');
  // A junction needs no privilege on Windows; elsewhere the type is ignored.
  symlinkSync(elsewhere, join(root, 'pages'), 'junction');
  const before = contentPrint(root);
  writeFileSync(join(elsewhere, 'p.html'), 'P, edited');
  assert.ok(before === null || contentPrint(root) !== before, 'an edit below the link never leaves the same print');
  assert.equal(contentPrint(root), null);

  rmSync(join(root, 'pages'), { recursive: true });
  symlinkSync(elsewhere, join(root, 'exports'), 'junction');
  assert.ok(contentPrint(root), 'a link where nothing is content does not count');
});

test('content print: the root may itself be reached through a link', () => {
  const root = twoFiles();
  const link = join(tempDir('open-artifacts-content-print-root-'), 'root');
  symlinkSync(root, link, 'junction');
  assert.equal(contentPrint(link), contentPrint(root));
});

test('content print: a link to a file counts as the file it leads to, and pointing it elsewhere changes it', (t) => {
  const root = twoFiles();
  const elsewhere = tempDir('open-artifacts-content-print-targets-');
  const old = at('2026-01-01T00:00:00Z');
  for (const name of ['one.html', 'two.html']) {
    writeFileSync(join(elsewhere, name), name);
    utimesSync(join(elsewhere, name), old, old);
  }
  const link = join(root, 'linked.html');
  try {
    symlinkSync(join(elsewhere, 'one.html'), link, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    t.skip('this account may not make file links');
    return;
  }
  const before = contentPrint(root);
  assert.ok(before);
  rmSync(link);
  symlinkSync(join(elsewhere, 'two.html'), link, 'file');
  const pointed = contentPrint(root);
  assert.notEqual(pointed, before, 'a target of the same size and time is still another file');
  writeFileSync(join(elsewhere, 'two.html'), 'two, edited');
  assert.notEqual(contentPrint(root), pointed);
});

test('content print: unknown when an entry is neither a file nor a folder', { skip: process.platform === 'win32' }, () => {
  const root = twoFiles();
  execFileSync('mkfifo', [join(root, 'pipe')]);
  assert.equal(contentPrint(root), null);
});
