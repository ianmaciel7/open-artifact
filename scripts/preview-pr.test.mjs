import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { addExamples, checkFolder, childEnv, claimCheckout, claimFolder, freePort, howToSee, lockFolder, parseArgs, refPrefix, removeCheckout, report, runningServer, stepAlive, verifyCheckout } from './preview-pr.mjs';

const PR = { number: 7, title: 'A change', body: '', headRefOid: 'abcdef0123456789', isCrossRepository: false, files: [] };

test('parseArgs takes a number, with or without #, and the flags', () => {
  assert.deepEqual(parseArgs(['#7', '--no-open', '--port', '4900']), { number: 7, open: false, clean: false, allowFork: false, port: 4900, commit: null });
  assert.throws(() => parseArgs([]), /Usage/);
  assert.equal(parseArgs(['--clean']).clean, true);
  assert.throws(() => parseArgs(['7', '--port', 'x']), /--port/);
  assert.throws(() => parseArgs(['7; rm']), /Unknown argument/);
  assert.equal(parseArgs(['7', '--commit', 'a'.repeat(40)]).commit, 'a'.repeat(40));
  assert.throws(() => parseArgs(['7', '--commit', 'abc']), /--commit/);
  assert.throws(() => parseArgs(['7', '--commit']), /--commit/);
});

test('howToSee reads its section only, without the template comments', () => {
  const body = '## What changes\nx\n\n## How to see it\n<!-- hint -->\n1. Open Sheets.\r\n2. Click A1.\n\n## How it was tested\ny';
  assert.equal(howToSee(body), '1. Open Sheets.\n2. Click A1.');
  assert.equal(howToSee('## How to see it\n<!-- hint -->\n'), '');
  assert.equal(howToSee(null), '');
  assert.equal(howToSee('## Como ver\n1. Abra.\n\n## Testes'), '1. Abra.');
});

test('report refuses a fork, and says when the section is missing or the change is hosted', () => {
  assert.throws(() => report({ ...PR, isCrossRepository: true }), /fork/);
  assert.match(report({ ...PR, isCrossRepository: true }, { allowFork: true }), /Pull request 7/);
  assert.match(report(PR), /no "How to see it" section/);
  assert.doesNotMatch(report(PR), /hosted site/);
  assert.match(report({ ...PR, files: [{ path: 'packages/host/src/a.ts' }] }), /hosted site/);
  assert.doesNotMatch(report({ ...PR, files: [{ path: 'packages/host/test/a.test.ts' }] }), /hosted site/);
});

test('childEnv drops tokens and keeps the rest', () => {
  assert.deepEqual(childEnv({ PATH: 'p', GH_TOKEN: 'x', cloudflare_api_token: 'y' }), { PATH: 'p' });
});

test('addExamples copies the fixtures that exist and leaves an existing example alone', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  try {
    mkdirSync(path.join(root, 'e2e/fixtures/design-system'), { recursive: true });
    writeFileSync(path.join(root, 'e2e/fixtures/design-system/a.txt'), 'a');
    addExamples(root);
    addExamples(root);
    assert.ok(existsSync(path.join(root, 'test-artifacts/design-system/sample/a.txt')));
    assert.ok(!existsSync(path.join(root, 'test-artifacts/page')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runningServer needs a live process and an address that answers', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  const server = createServer((request, response) => response.end());
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    assert.equal(await runningServer(root), null);
    const state = path.join(root, 'test-artifacts/.home/daemon');
    mkdirSync(state, { recursive: true });
    const write = (pid) => writeFileSync(path.join(state, 'daemon.json'), JSON.stringify({ pid, url }));
    write(process.pid);
    assert.equal(await runningServer(root), process.pid);
    write(2 ** 30);
    assert.equal(await runningServer(root), null);
    // The pid now belongs to something else: it is alive, but nothing answers at the address.
    await new Promise((done) => server.close(done));
    write(process.pid);
    assert.equal(await runningServer(root), null);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'preview-pr.mjs');
/** A pid no system hands out. */
const GONE = 2 ** 30;

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, env: childEnv(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/**
 * A real repository that is its own `origin`, with two "pull requests" (7 and 8), and a harness that runs the script's
 * `main` against it in a process of its own: only `gh` and `npm` are stood in for.
 */
function world() {
  const base = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  const repo = path.join(base, 'repo');
  mkdirSync(path.join(repo, 'test-artifacts'), { recursive: true });
  writeFileSync(path.join(repo, 'package-lock.json'), '{}\n');
  writeFileSync(
    path.join(repo, 'test-artifacts/home.mjs'),
    "import { createServer } from 'node:http';\nconst port = Number(process.argv[3]);\ncreateServer((request, response) => response.end()).listen(port, '127.0.0.1', () => console.log(`Test artifacts (0): http://127.0.0.1:${port}/`));\n",
  );
  git(base, 'init', '--quiet', 'repo');
  git(repo, 'add', '.');
  git(repo, 'commit', '--quiet', '-m', 'one');
  const head = git(repo, 'rev-parse', 'HEAD');
  for (const number of [7, 8]) git(repo, 'update-ref', `refs/pull/${number}/head`, head);
  git(repo, 'remote', 'add', 'origin', repo);
  const harness = path.join(base, 'harness.mjs');
  writeFileSync(
    harness,
    `import { fail, main, step } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
const pr = { number: 7, title: 't', body: '', headRefOid: ${JSON.stringify(head)}, isCrossRepository: false, files: [] };
const run = async (command, args, cwd, started) => {
  // A build as npm runs one: a process whose own child does the writing.
  if (process.env.T_STEP === 'real') return step(process.execPath, ['-e', ${JSON.stringify("require('node:child_process').spawn(process.execPath, ['-e', \"setInterval(() => require('node:fs').appendFileSync('ticks', 'x'), 20)\"], { stdio: 'inherit' }); setInterval(() => {}, 1000)")}], cwd, started);
  // One that ends, well or badly, once the child it leaves behind writes.
  // On Windows Node ends its own children with it, unless they are detached.
  if (process.env.T_STEP === 'leaves' || process.env.T_STEP === 'succeeds') return step(process.execPath, ['-e', ${JSON.stringify("require('node:child_process').spawn(process.execPath, ['-e', \"setInterval(() => require('node:fs').appendFileSync('ticks', 'x'), 20); setTimeout(() => process.exit(), 20000)\"], { stdio: 'ignore', detached: process.platform === 'win32' }); setInterval(() => { if (require('node:fs').existsSync('ticks')) process.exit(Number(process.argv[1])); }, 20)")}, process.env.T_STEP === 'leaves' ? '1' : '0'], cwd, started);
  // A build that succeeded, with something left that no signal ends (as one waiting on a dead disk).
  if (process.env.T_STEP === 'stuck') {
    const kill = process.kill;
    let group;
    process.kill = (pid, signal) => (pid === -group ? true : kill.call(process, pid, signal));
    return step(process.execPath, ['-e', ''], cwd, (pid) => { group = pid ?? group; started(pid); });
  }
  if (process.env.T_STEP === 'fail') throw new Error('the build broke');
  if (process.env.T_STEP === 'interrupt') { process.emit('SIGINT'); await new Promise((done) => setTimeout(done, 30000)); }
  if (process.env.T_STEP === 'wait') { console.log('BUILDING'); await new Promise((done) => setTimeout(done, 60000)); }
};
main(process.argv.slice(2), { repo: ${JSON.stringify(repo)}, view: () => pr, run }).catch(fail);
`,
  );
  const env = (folder, more) => ({ ...childEnv(), OA_PREVIEW_DIR: folder, ...more });
  const running = [];
  return {
    base,
    repo,
    head,
    folder: path.join(base, 'preview'),
    run: (folder, args = ['7', '--no-open'], more = {}) => spawnSync(process.execPath, [harness, ...args], { env: env(folder, more), encoding: 'utf8', timeout: 60000 }),
    /** Starts a preview and resolves when it prints `until`. */
    async start(folder, until, more = {}) {
      const child = spawn(process.execPath, [harness, '7', '--no-open'], { env: env(folder, more), stdio: ['ignore', 'pipe', 'pipe'] });
      running.push({ child, folder });
      let output = '';
      await new Promise((done, fail) => {
        const read = (chunk) => {
          output += chunk;
          if (output.includes(until)) done();
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.once('exit', (code) => fail(new Error(`ended with ${code}:\n${output}`)));
      });
      return child;
    },
    /** Starts a preview as the hub does, with an IPC channel, and keeps what it says of its state. */
    listen(folder, more = {}, args = ['7', '--no-open']) {
      const child = spawn(process.execPath, [harness, ...args], { env: env(folder, more), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      running.push({ child, folder });
      const states = [];
      const gone = new Promise((done) => child.once('exit', done));
      const reached = (state) =>
        new Promise((done, failed) => {
          child.on('message', () => states.at(-1)?.state === state && done(states.at(-1)));
          child.once('exit', (code) => failed(new Error(`ended with ${code}: ${JSON.stringify(states)}`)));
        });
      child.on('message', (message) => states.push(message));
      return { child, states, gone, reached };
    },
    async remove() {
      for (const { child, folder } of running) {
        let server = null;
        try {
          server = JSON.parse(readFileSync(path.join(folder, 'lock'), 'utf8')).server;
        } catch {
          // no lock left
        }
        if (child.exitCode === null && child.signalCode === null) {
          const gone = new Promise((done) => child.once('exit', done));
          child.kill();
          await gone;
        }
        // The server holds its folder until it is really gone: on Windows, removing it sooner fails.
        for (let tries = 0; server && tries < 200; tries++) {
          try {
            process.kill(server, tries === 0 ? 'SIGKILL' : 0);
          } catch {
            break;
          }
          await new Promise((done) => setTimeout(done, 50));
        }
      }
      // `maxRetries` does not cover a folder still held deep in the tree, so try the whole removal again.
      for (let tries = 0; ; tries++) {
        try {
          rmSync(base, { recursive: true, force: true });
          return;
        } catch (error) {
          if (error.code !== 'EBUSY' || tries === 100) throw error;
          await new Promise((done) => setTimeout(done, 100));
        }
      }
    },
  };
}

/** Someone's repository with work that is not committed, where the preview would put its checkout. */
function someonesWork(folder) {
  const checkout = path.join(folder, 'checkout');
  mkdirSync(path.join(checkout, 'test-artifacts'), { recursive: true });
  git(checkout, 'init', '--quiet');
  writeFileSync(path.join(checkout, 'test-artifacts/notes.txt'), 'not committed');
  writeFileSync(path.join(folder, 'built'), 'mine');
  return () => {
    assert.equal(readFileSync(path.join(checkout, 'test-artifacts/notes.txt'), 'utf8'), 'not committed');
    assert.equal(readFileSync(path.join(folder, 'built'), 'utf8'), 'mine');
    assert.deepEqual(readdirSync(folder).sort(), ['built', 'checkout']);
  };
}

test('a parent with an IPC channel is told each state, and its stop ends the server and frees the folder', async () => {
  const w = world();
  try {
    for (const end of [(child) => child.send({ type: 'stop' }), (child) => child.disconnect()]) {
      const preview = w.listen(w.folder);
      const { url } = await preview.reached('ready');
      assert.equal((await fetch(url)).status, 200);
      end(preview.child);
      await preview.gone;
      await assert.rejects(fetch(url));
      assert.ok(!existsSync(path.join(w.folder, 'lock')));
      assert.equal(preview.states[0].state, preview.states.length === 4 ? 'installing' : 'starting');
    }
  } finally {
    await w.remove();
  }
});

test('a parent can stop a build, and is told why one failed', async () => {
  const w = world();
  try {
    const building = w.listen(w.folder, { T_STEP: 'real' });
    await building.reached('installing');
    building.child.send({ type: 'stop' });
    await building.gone;
    assert.ok(!existsSync(path.join(w.folder, 'lock')));
    const failing = w.listen(w.folder, { T_STEP: 'fail' });
    await failing.gone;
    assert.deepEqual(failing.states.at(-1), { type: 'state', state: 'failed', reason: 'the build broke' });
  } finally {
    await w.remove();
  }
});

test('--commit refuses a pull request that has moved on', async () => {
  const w = world();
  try {
    const result = w.run(w.folder, ['7', '--no-open', '--commit', 'f'.repeat(40)]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /is now at commit/);
    assert.ok(!existsSync(path.join(w.folder, 'checkout')));
  } finally {
    await w.remove();
  }
});

test('a folder the script did not mark is refused, and nothing in it changes', async () => {
  const w = world();
  try {
    const untouched = someonesWork(w.folder);
    for (const args of [['7', '--no-open'], ['--clean']]) {
      const result = w.run(w.folder, args);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /did not create it.*Nothing was changed/);
      untouched();
    }
    // The empty marker an earlier version wrote does not count.
    writeFileSync(path.join(w.folder, 'preview-folder'), '');
    assert.match(w.run(w.folder, ['--clean']).stderr, /not written by this script/);
  } finally {
    await w.remove();
  }
});

test('the repository, what contains it, its other checkouts, the home folder and a drive root are refused', async () => {
  const w = world();
  try {
    const other = path.join(w.base, 'other');
    git(w.repo, 'worktree', 'add', '--quiet', '--detach', other);
    assert.throws(() => checkFolder(w.repo, w.repo), /repository this script runs from/);
    assert.throws(() => checkFolder(w.base, w.repo), /repository this script runs from/);
    assert.throws(() => checkFolder(other, w.repo), /inside the checkout/);
    assert.throws(() => checkFolder(path.join(other, 'preview'), w.repo), /inside the checkout/);
    assert.throws(() => checkFolder(homedir(), w.repo), /home folder|contains/);
    assert.throws(() => checkFolder(path.parse(w.base).root, w.repo), /root of a drive/);
    assert.match(w.run(w.repo).stderr, /Refusing to use/);
    assert.deepEqual(readdirSync(w.repo).sort(), ['.git', 'package-lock.json', 'test-artifacts']);
  } finally {
    await w.remove();
  }
});

test('a marked folder is still refused when its checkout is a link or has a branch checked out', async () => {
  const w = world();
  try {
    const work = path.join(w.base, 'work');
    mkdirSync(work);
    writeFileSync(path.join(work, 'a.txt'), 'a');
    const { checkout } = claimFolder(w.folder, w.repo);
    symlinkSync(work, checkout, 'junction');
    assert.throws(() => removeCheckout(w.folder, w.repo), /link or a file/);
    assert.ok(existsSync(path.join(work, 'a.txt')));
    rmSync(checkout, { recursive: true, force: true });
    git(w.repo, 'worktree', 'add', '--quiet', '-b', 'work', checkout);
    writeFileSync(path.join(checkout, 'package-lock.json'), 'edited');
    assert.match(w.run(w.folder).stderr, /branch checked out/);
    assert.equal(readFileSync(path.join(checkout, 'package-lock.json'), 'utf8'), 'edited');
  } finally {
    await w.remove();
  }
});

test('verifyCheckout wants a working tree of this repository', async () => {
  const w = world();
  try {
    const checkout = path.join(w.base, 'checkout');
    mkdirSync(checkout);
    assert.throws(() => verifyCheckout(checkout, w.repo), /not a preview checkout/);
    writeFileSync(path.join(checkout, '.git'), 'gitdir: nowhere\n');
    assert.throws(() => verifyCheckout(checkout, w.repo), /not a preview checkout/);
  } finally {
    await w.remove();
  }
});

test('removeCheckout deletes the checkout of a folder the script made, and keeps the folder its own', async () => {
  const w = world();
  try {
    assert.equal(removeCheckout(w.folder, w.repo), false);
    const { checkout, marker } = claimFolder(w.folder, w.repo);
    claimCheckout(w.folder);
    git(w.repo, 'worktree', 'add', '--quiet', '--detach', checkout);
    mkdirSync(path.join(checkout, 'node_modules'));
    assert.equal(removeCheckout(w.folder, w.repo), true);
    assert.ok(!existsSync(checkout));
    assert.ok(existsSync(marker));
  } finally {
    await w.remove();
  }
});

test('a checkout with files and no .git file is left alone, whatever the record of an earlier one says', async () => {
  const w = world();
  try {
    const { checkout } = claimFolder(w.folder, w.repo);
    claimCheckout(w.folder);
    mkdirSync(checkout);
    writeFileSync(path.join(checkout, 'notes.txt'), 'not committed');
    for (const args of [['7', '--no-open'], ['--clean']]) {
      const result = w.run(w.folder, args);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /no \.git file.*remove it by hand/);
      assert.deepEqual(readdirSync(checkout), ['notes.txt']);
    }
    // An empty one holds nothing to lose.
    rmSync(path.join(checkout, 'notes.txt'));
    assert.equal(removeCheckout(w.folder, w.repo), true);
  } finally {
    await w.remove();
  }
});

test('a checkout git cannot read is left alone', async () => {
  const w = world();
  try {
    const { checkout } = claimFolder(w.folder, w.repo);
    claimCheckout(w.folder);
    mkdirSync(checkout);
    writeFileSync(path.join(checkout, '.git'), `gitdir: ${path.join(w.repo, '.git/worktrees/gone')}\n`);
    writeFileSync(path.join(checkout, 'notes.txt'), 'not committed');
    assert.throws(() => removeCheckout(w.folder, w.repo), /git cannot read.*remove it by hand/);
    assert.ok(existsSync(path.join(checkout, 'notes.txt')));
  } finally {
    await w.remove();
  }
});

test('--clean forgets the commits fetched for its own folder only', async () => {
  const w = world();
  try {
    const other = path.join(w.base, 'other-preview');
    const failed = (folder, number) => assert.match(w.run(folder, [number, '--no-open'], { T_STEP: 'fail' }).stderr, /the build broke/);
    const refs = () => git(w.repo, 'for-each-ref', '--format=%(refname)', 'refs/pr-preview/').split('\n').filter(Boolean);
    failed(w.folder, '7');
    const first = refs();
    failed(w.folder, '8');
    const own = refs();
    // Another pull request, and one that both folders show.
    failed(other, '8');
    failed(other, '7');
    const others = refs().filter((ref) => !own.includes(ref));
    assert.equal(first.length, 1);
    assert.equal(own.length, 2);
    assert.equal(others.length, 2);
    assert.match(w.run(w.folder, ['--clean']).stdout, /Removed/);
    assert.deepEqual(refs(), others);
    assert.ok(others.every((ref) => ref.startsWith(refPrefix(checkFolder(other, w.repo).root))));
  } finally {
    await w.remove();
  }
});

test('a second run is refused while the first is building, and --clean too', async () => {
  const w = world();
  try {
    const first = await w.start(w.folder, 'BUILDING', { T_STEP: 'wait' });
    for (const args of [['7', '--no-open'], ['--clean']]) {
      const second = w.run(w.folder, args);
      assert.equal(second.status, 1, second.stdout);
      assert.match(second.stderr, new RegExp(`already being prepared or shown.*process ${first.pid} `));
    }
    assert.ok(existsSync(path.join(w.folder, 'checkout/package-lock.json')));
  } finally {
    await w.remove();
  }
});

test('a second run is refused while the first is serving', async () => {
  const w = world();
  try {
    await w.start(w.folder, 'Ready in');
    assert.ok(JSON.parse(readFileSync(path.join(w.folder, 'lock'), 'utf8')).server > 0);
    assert.match(w.run(w.folder).stderr, /already being prepared or shown/);
  } finally {
    await w.remove();
  }
});

test('a lock left by processes that are gone is replaced', async () => {
  const w = world();
  try {
    claimFolder(w.folder, w.repo);
    writeFileSync(path.join(w.folder, 'lock'), JSON.stringify({ token: 'old', pid: GONE, server: null }));
    await w.start(w.folder, 'Ready in');
    assert.notEqual(JSON.parse(readFileSync(path.join(w.folder, 'lock'), 'utf8')).token, 'old');
    assert.ok(!existsSync(path.join(w.folder, 'lock.takeover')));
  } finally {
    await w.remove();
  }
});

test('the lock is released when a step fails and when the run is interrupted', async () => {
  const w = world();
  try {
    const failed = w.run(w.folder, undefined, { T_STEP: 'fail' });
    assert.match(failed.stderr, /the build broke/);
    assert.ok(existsSync(path.join(w.folder, 'preview-folder')));
    assert.ok(!existsSync(path.join(w.folder, 'lock')));
    const interrupted = w.run(w.folder, undefined, { T_STEP: 'interrupt' });
    assert.equal(interrupted.status, 130, interrupted.stderr);
    assert.ok(!existsSync(path.join(w.folder, 'lock')));
  } finally {
    await w.remove();
  }
});

test('the lock stays while a step still runs', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  const windows = process.platform === 'win32';
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: !windows });
  try {
    const lock = lockFolder(root);
    lock.step(child.pid);
    lock.release();
    assert.equal(JSON.parse(readFileSync(path.join(root, 'lock'), 'utf8')).step, child.pid);
    lock.step(null);
    lock.release();
    assert.deepEqual(readdirSync(root), []);
  } finally {
    child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
});

test('lockFolder keeps a lock with a live server or unreadable content, and releases only its own', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  const file = path.join(root, 'lock');
  try {
    writeFileSync(file, JSON.stringify({ token: 'x', pid: GONE, server: process.pid }));
    assert.throws(() => lockFolder(root), /already being prepared/);
    writeFileSync(file, '');
    assert.throws(() => lockFolder(root), /delete it/);
    rmSync(file);
    const lock = lockFolder(root);
    writeFileSync(file, JSON.stringify({ token: 'someone else', pid: process.pid }));
    lock.release();
    assert.ok(existsSync(file));
    assert.deepEqual(readdirSync(root), ['lock']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--clean and a preview leave alone a checkout this script did not make, or one of another repository', async () => {
  const w = world();
  try {
    const other = path.join(w.base, 'other');
    git(w.base, 'clone', '--quiet', w.repo, 'other');
    const { checkout } = claimFolder(w.folder, w.repo);
    const refused = (why) => {
      for (const args of [['7', '--no-open'], ['--clean']]) {
        const result = w.run(w.folder, args);
        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, why);
      }
      assert.equal(readFileSync(path.join(checkout, 'package-lock.json'), 'utf8'), 'not committed');
    };
    mkdirSync(checkout);
    writeFileSync(path.join(checkout, 'package-lock.json'), 'not committed');
    refused(/was not made by this script/);
    rmSync(checkout, { recursive: true });
    git(other, 'worktree', 'add', '--quiet', '--detach', checkout);
    writeFileSync(path.join(checkout, 'package-lock.json'), 'not committed');
    refused(/was not made by this script/);
    // Even where this script was about to make one.
    claimCheckout(w.folder);
    refused(/belongs to another repository/);
  } finally {
    await w.remove();
  }
});

test('another commit starts without what the preview before it left, and --clean forgets the fetched commits', async () => {
  const w = world();
  try {
    writeFileSync(path.join(w.repo, 'test-artifacts/.gitignore'), '/.home/\nhistory/\n');
    git(w.repo, 'add', '.');
    git(w.repo, 'commit', '--quiet', '-m', 'ignore');
    const checkout = path.join(w.folder, 'checkout');
    const failed = () => assert.match(w.run(w.folder, undefined, { T_STEP: 'fail' }).stderr, /the build broke/);
    failed();
    git(checkout, 'checkout', '--quiet', '--detach', git(w.repo, 'rev-parse', 'HEAD'));
    mkdirSync(path.join(checkout, 'test-artifacts/.home/daemon'), { recursive: true });
    writeFileSync(path.join(checkout, 'test-artifacts/.home/daemon/library.json'), '{}');
    failed();
    assert.ok(!existsSync(path.join(checkout, 'test-artifacts/.home')));
    assert.equal(git(w.repo, 'for-each-ref', 'refs/pr-preview/').split('\n').length, 1);
    assert.match(w.run(w.folder, ['--clean']).stdout, /Removed/);
    assert.equal(git(w.repo, 'for-each-ref', 'refs/pr-preview/'), '');
    // A checkout deleted by hand: --clean forgets it too, so what is put there next is not taken for the script's.
    failed();
    rmSync(checkout, { recursive: true, force: true });
    assert.match(w.run(w.folder, ['--clean']).stdout, /already gone/);
    git(w.repo, 'worktree', 'prune');
    git(w.repo, 'worktree', 'add', '--quiet', '--detach', checkout);
    assert.match(w.run(w.folder, ['--clean']).stderr, /was not made by this script/);
  } finally {
    await w.remove();
  }
});

/** Whether the stand-in build still writes in the checkout. */
async function ticking(folder) {
  const size = () => readFileSync(path.join(folder, 'checkout/ticks')).length;
  const before = size();
  await new Promise((done) => setTimeout(done, 400));
  return size() > before;
}
async function untilTicking(folder) {
  for (let tries = 0; !existsSync(path.join(folder, 'checkout/ticks')); tries++) {
    assert.ok(tries < 200, 'the build did not start');
    await new Promise((done) => setTimeout(done, 50));
  }
}

// Windows ends a killed process at once, without its handler: there a stop is Ctrl+C, which a test cannot send.
test('stopping a build stops all it started before the lock is released', { skip: process.platform === 'win32' }, async () => {
  const w = world();
  try {
    const child = await w.start(w.folder, 'Installing', { T_STEP: 'real' });
    await untilTicking(w.folder);
    const ended = new Promise((done) => child.once('exit', done));
    child.kill('SIGTERM');
    assert.equal(await ended, 130);
    assert.equal(await ticking(w.folder), false);
    assert.ok(!existsSync(path.join(w.folder, 'lock')));
  } finally {
    await w.remove();
  }
});

test('a step that fails leaves nothing of it writing in the folder', async () => {
  const w = world();
  try {
    const result = w.run(w.folder, undefined, { T_STEP: 'leaves' });
    assert.match(result.stderr, /failed \(exit 1\)/);
    assert.equal(await ticking(w.folder), false);
    assert.ok(!existsSync(path.join(w.folder, 'lock')));
  } finally {
    await w.remove();
  }
});

test('a step that succeeds leaves nothing of it writing in the folder', async () => {
  const w = world();
  try {
    await w.start(w.folder, 'Ready in', { T_STEP: 'succeeds' });
    assert.equal(await ticking(w.folder), false);
  } finally {
    await w.remove();
  }
});

// Cloudflare's build machine: nobody collects a process whose parent is gone, and signals still find its group.
const noGroups = process.platform !== 'linux' ? 'only Linux lists processes in /proc' : spawnSync('setsid', ['true']).status !== 0 ? 'setsid is missing' : false;
test('a step whose processes have all ended is over, also when nobody collects them', { skip: noGroups }, async (t) => {
  // The outer shell becomes a `sleep` that never collects its child: the leader of a group of two.
  const parent = spawn('sh', ['-c', 'setsid sh -c "$0" & exec sleep 60', 'sleep 60 & echo $$; exec sleep 60'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let group = 0;
  try {
    group = Number(await new Promise((done) => parent.stdout.once('data', done)));
    assert.ok(group > 1);
    const until = async (what, reached) => {
      for (let tries = 0; !reached(); tries++) {
        assert.ok(tries < 100, what);
        await new Promise((done) => setTimeout(done, 50));
      }
    };
    process.kill(group, 'SIGKILL');
    await until('the leader did not end', () => / Z /.test(readFileSync(`/proc/${group}/stat`, 'utf8')));
    assert.equal(stepAlive(group), true, 'the other process of the group still runs');
    process.kill(-group, 'SIGKILL');
    await until('a group of ended processes counts as running', () => !stepAlive(group));
    try {
      process.kill(-group, 0);
    } catch {
      t.skip('this machine collected the ended process, so the case could not be made');
    }
  } finally {
    if (group > 1) {
      try {
        process.kill(-group, 'SIGKILL');
      } catch {
        // it has ended
      }
    }
    parent.kill('SIGKILL');
  }
});

// On Windows the system ends what a step started; there is no group to ask about.
test('a step whose processes cannot be ended is not called done, and the folder stays locked until they are gone', { skip: process.platform === 'win32' }, async () => {
  const w = world();
  try {
    const result = w.run(w.folder, undefined, { T_STEP: 'stuck' });
    assert.equal(result.status, 1, result.stdout);
    const { step: group } = JSON.parse(readFileSync(path.join(w.folder, 'lock'), 'utf8'));
    assert.match(result.stderr, new RegExp(`still running \\(process group ${group}\\).*stays locked`));
    assert.doesNotMatch(result.stdout, /Ready in/);
    assert.ok(!existsSync(path.join(w.folder, 'installed')));
    await w.start(w.folder, 'Ready in');
  } finally {
    await w.remove();
  }
});

test('npm runs as a step, and what it prints is shown', () => {
  const code = `import { step } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
await step(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['config', 'get', 'prefix', '--no-audit'], ${JSON.stringify(tmpdir())});
console.log('DONE');`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: childEnv() });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\S.*[\s\S]*DONE/);
  assert.notEqual(result.stdout.trim(), 'DONE');
});

test('a build that outlives a killed script still holds the folder', { skip: process.platform === 'win32' }, async () => {
  const w = world();
  let group = 0;
  try {
    const child = await w.start(w.folder, 'Installing', { T_STEP: 'real' });
    await untilTicking(w.folder);
    group = JSON.parse(readFileSync(path.join(w.folder, 'lock'), 'utf8')).step;
    const ended = new Promise((done) => child.once('exit', done));
    child.kill('SIGKILL');
    await ended;
    assert.equal(await ticking(w.folder), true);
    assert.match(w.run(w.folder, ['--clean']).stderr, new RegExp(`already being prepared or shown.*process ${group} `));
  } finally {
    if (group) process.kill(-group, 'SIGKILL');
    await w.remove();
  }
});

test('report prints no escape sequence of the pull request', () => {
  const text = report({ ...PR, title: 'a\u001b[2Jb', body: '## How to see it\n1. \u001b]0;x\u0007Olá, 你好\n2. ok' });
  assert.doesNotMatch(text, /[\u001b\u0007]/);
  assert.doesNotMatch(report({ ...PR, files: [{ path: 'packages/host/\u001b[2Jx.ts' }] }), /\u001b/);
  assert.match(text, /Olá, 你好\n2\. ok/);
});

test('freePort skips a port that is taken', async () => {
  const taken = createServer();
  await new Promise((done) => taken.listen(0, '127.0.0.1', done));
  const { port } = taken.address();
  try {
    assert.notEqual(await freePort(port), port);
  } finally {
    taken.close();
  }
});
