/**
 * A page's version history (page-history.ts): each `Artifact publish` to a page keeps a version of its files, and
 * `open-artifacts history <folder>` (cli-history.ts) lists, shows and restores them; the page's database is never
 * rewound.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import type { DaemonState, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { historyCommand } from '../src/cli-history.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { catchUpPage, pageContents, pageHistory, pageTracks, recordPage, restorePage, type PageReadFs, type RestoreFs } from '../src/page-history.ts';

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

/** Writes `files` into `root` (in place of a folder of that name too; null: removes that path) and records them as a version of the page. */
const version = (root: string, files: Record<string, string | null>, history = pageHistory(root)): void => {
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, ...path.split('/'));
    if (text === null) rmSync(file, { recursive: true, force: true });
    else {
      rmSync(file, { recursive: true, force: true });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }
  catchUpPage(history, root);
};

/** The page's files on disk now, by the names the folder lists (path → text). */
const onDisk = (root: string): Record<string, string> => Object.fromEntries([...pageContents(root)].map(([path, bytes]) => [path, bytes.toString('utf8')]).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * The real disk seen as a disk that ignores case does (Windows, macOS): every step of a path finds an entry whose name
 * differs only in case, so `Logo.svg` and `logo.svg` are one file. A write or rename keeps the name the entry has.
 */
const caseInsensitive = (): RestoreFs => {
  const real = (path: string): string => {
    const steps = path.split(sep);
    let at = steps[0] === '' ? sep : steps[0]!;
    for (const step of steps.slice(1)) {
      if (!step) continue;
      let name = step;
      try {
        name = readdirSync(at).find((entry) => entry.toLowerCase() === step.toLowerCase()) ?? step;
      } catch {
        // Not a folder (yet): the step is taken as given.
      }
      at = join(at, name);
    }
    return at;
  };
  return {
    lstatSync: ((path: string, options?: never) => fs.lstatSync(real(path), options)) as RestoreFs['lstatSync'],
    mkdirSync: ((path: string, options?: never) => fs.mkdirSync(real(path), options)) as RestoreFs['mkdirSync'],
    readdirSync: ((path: string, options?: never) => fs.readdirSync(real(path), options)) as RestoreFs['readdirSync'],
    renameSync: (from, to) => fs.renameSync(real(String(from)), real(String(to))),
    rmSync: (path, options) => fs.rmSync(real(String(path)), options),
    rmdirSync: (path, options) => fs.rmdirSync(real(String(path)), options),
    writeFileSync: ((path: string, data: never, options?: never) => fs.writeFileSync(real(path), data, options)) as RestoreFs['writeFileSync'],
  };
};

test('a restore brings back a file whose name changed only in case, on a disk that ignores case too', () => {
  for (const disk of [undefined, caseInsensitive()]) {
    const root = tempDir('open-artifacts-page-case-');
    const history = pageHistory(root);
    version(root, { 'index.html': '<img src="Logo.svg">', 'Logo.svg': '<svg>one</svg>' }, history);
    // Renamed by hand, as a disk that ignores case lets one rename a file.
    rmSync(join(root, 'Logo.svg'));
    version(root, { 'index.html': '<img src="logo.svg">', 'logo.svg': '<svg>two</svg>' }, history);
    const restored = restorePage(history, root, 1, undefined, undefined, disk);
    assert.equal(restored.version?.n, 3);
    assert.deepEqual(onDisk(root), { 'Logo.svg': '<svg>one</svg>', 'index.html': '<img src="Logo.svg">' }, disk ? 'ignoring case' : 'this disk');
    assert.equal(catchUpPage(history, root), null, 'the disk matches the version the restore recorded');
  }
});

test('a restore brings a file back where a folder of the same name is now, and a folder where a file is', () => {
  const root = tempDir('open-artifacts-page-kinds-');
  const history = pageHistory(root);
  version(root, { 'index.html': 'one', 'img': 'a file named img', 'pics/a.png': 'a' }, history);
  version(root, { 'img': null, 'img/b.png': 'b', 'pics': null }, history);
  version(root, { 'pics': 'now a file' }, history);
  assert.deepEqual(onDisk(root), { 'img/b.png': 'b', 'index.html': 'one', 'pics': 'now a file' });
  restorePage(history, root, 1);
  assert.deepEqual(onDisk(root), { 'img': 'a file named img', 'index.html': 'one', 'pics/a.png': 'a' });
  restorePage(history, root, 3);
  assert.deepEqual(onDisk(root), { 'img/b.png': 'b', 'index.html': 'one', 'pics': 'now a file' });
  assert.equal(catchUpPage(history, root), null);
});

test('a restore that cannot finish reports it and leaves the page, and its history, as they were', () => {
  const root = tempDir('open-artifacts-page-failed-');
  const history = pageHistory(root);
  version(root, { 'index.html': 'one', 'a.css': 'a1', 'b.js': 'b1', 'gone.txt': 'g' }, history);
  version(root, { 'index.html': 'two', 'a.css': 'a2', 'b.js': 'b2', 'gone.txt': null, 'new.txt': 'n' }, history);
  const before = onDisk(root);
  const versions = history.versions().length;
  // The disk fails the third file put in place (a full disk, a file another program holds open).
  let renames = 0;
  const failing: RestoreFs = {
    ...fs,
    renameSync: (from, to) => {
      if (String(from).endsWith('.tmp') && ++renames === 3) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      fs.renameSync(from, to);
    },
  };
  assert.throws(() => restorePage(history, root, 1, undefined, undefined, failing), /EIO/);
  assert.deepEqual(onDisk(root), before);
  assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.')), [], 'no staging folder or temp file is left');
  assert.equal(pageHistory(root).versions().length, versions, 'no version was recorded');
  // A path only, whose folder is a file now that the restore was not asked to remove: refused, nothing changed.
  version(root, { 'kit': 'a file', 'index.html': 'three' }, history);
  version(root, { 'kit': null, 'kit/x.js': 'x' }, history);
  version(root, { 'kit': 'a file again' }, history);
  const now = onDisk(root);
  assert.throws(() => restorePage(history, root, 4, ['kit/x.js']), /kit/);
  assert.deepEqual(onDisk(root), now);
  // And through the command: it fails, with the reason.
  const refused = historyCommand([root, 'restore', '4', 'kit/x.js']);
  assert.equal(refused.code, 1);
  assert.deepEqual(onDisk(root), now);
});

/** An error as the disk gives it (`EACCES`, `EIO`, `ENOENT`). */
const ioError = (code: string, call: string, path: string): Error => Object.assign(new Error(`${code}: ${call} '${path}'`), { code });

// These failures occur during restoration, after a successful catch-up, not while reading the page.
for (const code of ['EACCES', 'EIO']) {
  test(`a restore does not treat a file it cannot stat as deleted (${code})`, () => {
    const root = tempDir('open-artifacts-page-restore-stat-delete-');
    const history = pageHistory(root);
    version(root, { 'index.html': 'one' }, history);
    version(root, { 'current.js': 'new' }, history);
    const before = onDisk(root);
    const head = [...history.head()];
    const count = history.versions().length;
    const failed: RestoreFs = {
      ...fs,
      lstatSync: ((path: string, options?: never) => {
        if (path === join(root, 'current.js')) throw ioError(code, 'lstat', path);
        return fs.lstatSync(path, options);
      }) as RestoreFs['lstatSync'],
    };
    assert.throws(() => restorePage(history, root, 1, undefined, undefined, failed), new RegExp(code));
    assert.deepEqual(onDisk(root), before);
    assert.equal(pageHistory(root).versions().length, count);
    assert.deepEqual([...pageHistory(root).head()], head);
    assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.history-restore-')), []);
  });

  test(`a restore that cannot stat a replacement stops before overwriting it (${code})`, () => {
    const root = tempDir('open-artifacts-page-restore-stat-write-');
    const history = pageHistory(root);
    version(root, { 'index.html': 'old' }, history);
    version(root, { 'index.html': 'new' }, history);
    const before = onDisk(root);
    const head = [...history.head()];
    const count = history.versions().length;
    let installed = false;
    let recorded = false;
    // A later record failure is a second line of defense: no new file should ever be installed here.
    history.record = () => {
      recorded = true;
      throw ioError('ENOSPC', 'record', root);
    };
    const failed: RestoreFs = {
      ...fs,
      lstatSync: ((path: string, options?: never) => {
        if (path === join(root, 'index.html')) throw ioError(code, 'lstat', path);
        return fs.lstatSync(path, options);
      }) as RestoreFs['lstatSync'],
      renameSync: (from, to) => {
        if (String(from).endsWith('.tmp')) installed = true;
        fs.renameSync(from, to);
      },
    };
    assert.throws(() => restorePage(history, root, 1, undefined, undefined, failed), new RegExp(code));
    assert.equal(installed, false, 'no replacement reached the page');
    assert.equal(recorded, false, 'history did not need rollback');
    assert.deepEqual(onDisk(root), before);
    assert.equal(pageHistory(root).versions().length, count);
    assert.deepEqual([...pageHistory(root).head()], head);
    assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.history-restore-')), []);
  });
}

test('a restore refuses an unreadable parent before staging or changing any file', () => {
  const root = tempDir('open-artifacts-page-restore-stat-parent-');
  const history = pageHistory(root);
  version(root, { 'index.html': 'one', 'kit/x.js': 'old' }, history);
  version(root, { 'kit/x.js': 'new' }, history);
  const before = onDisk(root);
  const head = [...history.head()];
  const count = history.versions().length;
  const failed: RestoreFs = {
    ...fs,
    lstatSync: ((path: string, options?: never) => {
      if (path === join(root, 'kit')) throw ioError('EIO', 'lstat', path);
      return fs.lstatSync(path, options);
    }) as RestoreFs['lstatSync'],
  };
  assert.throws(() => restorePage(history, root, 1, undefined, undefined, failed), /EIO/);
  assert.deepEqual(onDisk(root), before);
  assert.equal(pageHistory(root).versions().length, count);
  assert.deepEqual([...pageHistory(root).head()], head);
  assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.history-restore-')), []);
});

test('a file that cannot be read is not recorded as removed: the capture stops, and the history stays as it was', () => {
  const root = tempDir('open-artifacts-page-unreadable-');
  const history = pageHistory(root);
  version(root, { 'index.html': 'A', 'assets/x.js': 'B' }, history);
  const versions = history.versions().length;
  const failing = (fails: (call: string, path: string) => string | null): PageReadFs => {
    const check = (call: string, path: unknown): void => {
      const code = fails(call, String(path));
      if (code) throw ioError(code, call, String(path));
    };
    return {
      readdirSync: ((path: string, options?: never) => (check('scandir', path), fs.readdirSync(path, options))) as PageReadFs['readdirSync'],
      readFileSync: ((path: string, options?: never) => (check('open', path), fs.readFileSync(path, options))) as PageReadFs['readFileSync'],
      lstatSync: ((path: string, options?: never) => (check('lstat', path), fs.lstatSync(path, options))) as PageReadFs['lstatSync'],
    };
  };
  const cases: Array<[string, (call: string, path: string) => string | null]> = [
    ['the page folder cannot be listed', (call, path) => (call === 'scandir' && path === root ? 'EACCES' : null)],
    ['a folder of the page cannot be listed', (call, path) => (call === 'scandir' && path === join(root, 'assets') ? 'EIO' : null)],
    ['a file cannot be read', (call, path) => (call === 'open' && path === join(root, 'index.html') ? 'EACCES' : null)],
  ];
  for (const [what, fails] of cases) {
    assert.throws(() => pageContents(root, failing(fails)), /EACCES|EIO/, what);
    assert.throws(() => catchUpPage(history, root, failing(fails)), /EACCES|EIO/, what);
    assert.equal(history.versions().length, versions, `${what}: nothing was recorded`);
  }
  // What a publish records after writing: a file it cannot stat or read is not taken for removed either.
  for (const call of ['lstat', 'open']) {
    const io = failing((c, path) => (c === call && path === join(root, 'index.html') ? 'EACCES' : null));
    assert.throws(() => recordPage(history, root, ['index.html', 'assets/x.js'], undefined, io), /EACCES/, call);
    assert.equal(history.versions().length, versions, `${call}: nothing was recorded`);
  }
  assert.deepEqual([...history.head().keys()].sort(), ['assets/x.js', 'index.html'], 'both files are still in the head');
  // The command lists what was kept, with a warning, and restores nothing over files it could not keep first.
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ type: 'page' }));
  const io = failing((call, path) => (call === 'open' && path === join(root, 'index.html') ? 'EACCES' : null)) as RestoreFs & PageReadFs;
  const listed = historyCommand([root], { ...fs, ...io });
  assert.equal(listed.code, 0, listed.out);
  assert.match(listed.warning ?? '', /EACCES/);
  const refused = historyCommand([root, 'restore', '1'], { ...fs, ...io });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /Nothing was restored/);
  assert.equal(history.versions().length, versions);
  // A file that is really gone (and one that went between the listing and the read) is a removal.
  rmSync(join(root, 'assets'), { recursive: true });
  const gone = failing((call, path) => (call === 'open' && path === join(root, 'index.html') ? 'ENOENT' : null));
  assert.equal(catchUpPage(history, root, gone)?.n, versions + 1);
  assert.deepEqual([...history.head().keys()], []);
});

test('a restore whose staging folder cannot be removed afterwards is still a restore, with a warning that names the folder', () => {
  const root = tempDir('open-artifacts-page-cleanup-');
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ type: 'page' }));
  const history = pageHistory(root);
  version(root, { 'index.html': 'old' }, history);
  version(root, { 'index.html': 'new' }, history);
  // The disk refuses to remove the staging folder (a virus scanner holds a file in it, a network share).
  const busy: RestoreFs & PageReadFs = {
    ...fs,
    rmSync: (path, options) => {
      if (/\.history-restore-/.test(String(path))) throw ioError('EBUSY', 'rm', String(path));
      fs.rmSync(path, options);
    },
  };
  const restored = restorePage(history, root, 1, undefined, undefined, busy);
  assert.equal(restored.version?.n, 3);
  assert.deepEqual(onDisk(root), { 'index.html': 'old' }, 'the files are the restored version');
  assert.equal(catchUpPage(history, root), null, 'the disk matches the head');
  const stage = readdirSync(root).filter((name) => name.startsWith('.history-restore-'));
  assert.equal(stage.length, 1, 'the staging folder is kept');
  assert.match(restored.warning ?? '', new RegExp(stage[0]!.replace(/[.]/g, '\\.')));
  assert.match(restored.warning ?? '', /EBUSY/);
  rmSync(join(root, stage[0]!), { recursive: true });
  // Through the command: the restore succeeded, and the cleanup that did not is a warning, not a failure.
  const command = historyCommand([root, 'restore', '2'], busy);
  assert.equal(command.code, 0, command.out);
  assert.match(command.out, /Brought back version 2 as version 4/);
  assert.match(command.warning ?? '', /\.history-restore-.*EBUSY|EBUSY.*\.history-restore-/);
  assert.deepEqual(onDisk(root), { 'index.html': 'new' });
  const json = JSON.parse(historyCommand([root, 'restore', '1', '--json'], busy).out) as { version: number; warning?: string };
  assert.equal(json.version, 5);
  assert.match(json.warning ?? '', /\.history-restore-/);
});

test('show rejects a corrupted content object instead of printing it as the version', () => {
  const root = tempDir('open-artifacts-page-history-integrity-show-');
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ type: 'page' }));
  const history = pageHistory(root);
  version(root, { 'index.html': 'old markup' }, history);
  version(root, { 'index.html': 'new markup' }, history);
  const sha = history.stateAt(1)!.get('index.html')!;
  const object = join(root, 'history', 'objects', sha);
  writeFileSync(object, 'damaged');
  const storedIndex = readFileSync(join(root, 'history', 'index.json'));
  const result = historyCommand([root, 'show', '1', 'index.html']);
  assert.equal(result.code, 1);
  assert.match(result.out, /corrupt content.*index\.html/);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), 'new markup');
  assert.deepEqual(readFileSync(join(root, 'history', 'index.json')), storedIndex);
});

test('restore rejects corrupted content before changing any page file, data, comment or history', () => {
  const root = tempDir('open-artifacts-page-history-integrity-restore-');
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ type: 'page' }));
  const history = pageHistory(root);
  version(root, { 'index.html': 'old markup', 'app.js': 'old script' }, history);
  version(root, { 'index.html': 'new markup', 'app.js': 'new script' }, history);
  mkdirSync(join(root, 'db'));
  writeFileSync(join(root, 'db', 'notes'), 'keep data');
  writeFileSync(join(root, 'comments.json'), 'keep comments');
  const sha = history.stateAt(1)!.get('app.js')!;
  const object = join(root, 'history', 'objects', sha);
  writeFileSync(object, 'damaged');
  const before = readFileSync(join(root, 'history', 'index.json'));
  const head = [...history.head()];
  const count = history.versions().length;
  const result = historyCommand([root, 'restore', '1']);
  assert.equal(result.code, 1);
  assert.match(result.out, /corrupt content.*app\.js/);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), 'new markup');
  assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'new script');
  assert.equal(readFileSync(join(root, 'db', 'notes'), 'utf8'), 'keep data');
  assert.equal(readFileSync(join(root, 'comments.json'), 'utf8'), 'keep comments');
  assert.equal(readFileSync(object, 'utf8'), 'damaged');
  assert.deepEqual(readFileSync(join(root, 'history', 'index.json')), before);
  assert.deepEqual([...pageHistory(root).head()], head);
  assert.equal(pageHistory(root).versions().length, count);
  assert.deepEqual(readdirSync(root).filter(name => name.startsWith('.history-restore-')), []);
});
