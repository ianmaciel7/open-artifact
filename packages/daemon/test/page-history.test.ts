/**
 * A page's version history (page-history.ts): each `Artifact publish` to a page keeps a version of its files, and
 * `open-artifacts history <folder>` (cli-history.ts) lists, shows and restores them; the page's database is never
 * rewound.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import type { DaemonState, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { historyCommand } from '../src/cli-history.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { pageContents, pageHistory, pageTracks } from '../src/page-history.ts';

let daemon: Daemon;
let state: DaemonState;
const caller = { harness: 'dsh', session: 'page-history-1', workspace: tempDir('open-artifacts-ws-') };

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

const tool = (name: string, args: Record<string, unknown>): Promise<ToolCallResult> => api<ToolCallResult>(state, 'tools.call', { name, arguments: args, caller });

type Listed = { type: string; versions: { n: number; author: { kind: string }; files: { path: string; op: string }[]; restoredFrom?: number; current?: true }[] };
const list = (root: string): Listed => {
  const result = historyCommand([root, '--json']);
  assert.equal(result.code, 0, result.out);
  return JSON.parse(result.out) as Listed;
};

test('keeps only the page’s own files, never what Open Artifacts keeps for itself', () => {
  for (const path of ['index.html', 'app.js', 'images/logo.svg', 'data.json']) assert.ok(pageTracks(path), path);
  for (const path of ['db/notes/a', 'history/index.json', '_blobs/x', '_agent/asking', '.artifact.json', 'comments.json', 'node_modules/x/y.js', 'a/.hidden', 'x.lock']) {
    assert.ok(!pageTracks(path), path);
  }
  const root = tempDir('open-artifacts-page-files-');
  for (const [path, text] of Object.entries({ 'index.html': 'x', 'css/a.css': 'y', 'db/notes/a': '{}', 'history/index.json': '{}', '.artifact.json': '{}', '_blobs/b': 'z' })) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  assert.deepEqual([...pageContents(root).keys()].sort(), ['css/a.css', 'index.html']);
});

test('two publishes of a page are two versions; the first comes back as a version of its own, and its data stays', async () => {
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Poll', open: 'never', capabilities: { db: true } });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  const { url } = made;
  const root = String(made.root);

  const first = await tool('Artifact', { action: 'publish', url, files: { 'index.html': '<title>Poll</title>one', 'app.js': 'let a = 1;' } });
  assert.equal(first.error, undefined, JSON.stringify(first.error));
  // Data people wrote through the page, between the two publishes.
  mkdirSync(join(root, 'db', 'votes'), { recursive: true });
  writeFileSync(join(root, 'db', 'votes', 'ada'), '{"pick":"soup"}');
  // Right after the first: still a version of its own.
  const second = await tool('Artifact', { action: 'publish', url, files: { 'index.html': '<title>Poll</title>two', 'app.js': null } });
  assert.equal(second.error, undefined, JSON.stringify(second.error));

  const listed = list(root);
  assert.equal(listed.type, 'page');
  assert.deepEqual(
    listed.versions.map((v) => [v.n, v.author.kind, v.files]),
    [
      [2, 'agent', [{ path: 'app.js', op: 'deleted' }, { path: 'index.html', op: 'edited' }]],
      [1, 'agent', [{ path: 'app.js', op: 'added' }, { path: 'index.html', op: 'added' }]],
    ],
  );
  assert.equal(listed.versions[0]!.current, true);
  // The history is the folder's bookkeeping: reading the page does not list it.
  const read = JSON.stringify(await tool('Artifact', { action: 'read', url }));
  assert.ok(!read.includes('history/'), read);
  assert.ok(read.includes('"index.html"'), read);
  assert.deepEqual(historyCommand([root, 'show', '1', 'index.html']), { code: 0, out: '<title>Poll</title>one' });
  assert.match(historyCommand([root]).out, /#2 .*Agent .*deleted app\.js, edited index\.html .*current/);

  const restored = historyCommand([root, 'restore', '1']);
  assert.equal(restored.code, 0, restored.out);
  assert.match(restored.out, /Brought back version 1 as version 3/);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<title>Poll</title>one');
  assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'let a = 1;');
  // The page's database is not rewound, nor is its marker touched.
  assert.equal(readFileSync(join(root, 'db', 'votes', 'ada'), 'utf8'), '{"pick":"soup"}');
  assert.ok(existsSync(join(root, '.artifact.json')));
  const after = list(root);
  assert.deepEqual(after.versions.map((v) => [v.n, v.restoredFrom ?? null]), [
    [3, 1],
    [2, null],
    [1, null],
  ]);
  // The restore is a version too: the second publish can come back.
  assert.equal(historyCommand([root, 'restore', '2', 'index.html']).code, 0);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<title>Poll</title>two');

  // An edit made with the agent's own file tools is recorded before the next publish, so it can come back too.
  writeFileSync(join(root, 'index.html'), '<title>Poll</title>by hand');
  assert.equal((await tool('Artifact', { action: 'publish', url, files: { 'index.html': '<title>Poll</title>three' } })).error, undefined);
  const history = pageHistory(root);
  const texts = history.versions().slice(-2).map((v) => history.read(v.changes['index.html']!)?.toString('utf8'));
  assert.deepEqual(texts, ['<title>Poll</title>by hand', '<title>Poll</title>three']);
});

test('refuses a folder that is not a page, and an unknown version', async () => {
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Lone', open: 'never' });
  const root = String(made.root);
  assert.equal(historyCommand([root, 'restore', '9']).code, 1);
  assert.equal(historyCommand([root, 'show', '1']).code, 1);
  assert.equal(historyCommand([root, 'nope']).code, 1);
  assert.equal(historyCommand([]).code, 1);
  // The command line runs the same command, with no daemon.
  const home = tempDir('open-artifacts-cli-home-');
  const bin = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
  const env = { ...process.env, HOME: join(home, 'user'), USERPROFILE: join(home, 'user'), OPEN_ARTIFACTS_HOME: home };
  const run = spawnSync(process.execPath, [bin, 'history', root], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'No versions yet.\n');
  const missing = spawnSync(process.execPath, [bin, 'history', root, 'restore', '9'], { env, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /There is no version 9/);
  const other = tempDir('open-artifacts-not-page-');
  writeFileSync(join(other, '.artifact.json'), JSON.stringify({ type: 'design' }));
  const refused = historyCommand([other]);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /a design/);
  assert.equal(existsSync(join(other, 'history')), false);
});
