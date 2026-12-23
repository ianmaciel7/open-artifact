#!/usr/bin/env node
// Shows one pull request running on this machine: checks out its head in a preview folder, installs, builds,
// serves the example artifacts on localhost (test-artifacts/home.mjs of that checkout) and prints what to click.
//   node scripts/preview-pr.mjs 275              build and serve (Ctrl+C stops it)
//   node scripts/preview-pr.mjs 275 --no-open    do not open the browser
//   node scripts/preview-pr.mjs 275 --port 4900  on a given port
//   node scripts/preview-pr.mjs --clean          remove the preview folder
// One folder, ~/.oa-preview/checkout (OA_PREVIEW_DIR), is reused by every pull request: dependencies are installed
// again only when package-lock.json changes. So one preview runs at a time: a lock file in the folder refuses a second
// run. The script cleans and deletes only inside a folder it marked as its own, when that folder was new or empty.
// Building a pull request runs its code on this machine, so one from a fork is refused unless --allow-fork.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Paths whose change is seen on the hosted site, which this preview does not run. */
const HOSTED = /^(packages\/host-cloudflare|packages\/host|deploy)\//;
/** Example artifacts the pull request's `test-artifacts/` lacks, copied from its own e2e fixtures. */
const EXTRA_EXAMPLES = [
  ['e2e/fixtures/design-system', 'test-artifacts/design-system/sample'],
  ['e2e/fixtures/page-sample', 'test-artifacts/page/sample'],
];
const MARKER = 'preview-folder';
const LOCK = 'lock';
/** Variables that would point git somewhere other than the folder it runs in (set inside a git hook, for example). */
const GIT_REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'];
const SECRETS = ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'CLOUDFLARE_API_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN'];

export function parseArgs(argv) {
  const options = { number: null, open: true, clean: false, allowFork: false, port: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-open') options.open = false;
    else if (arg === '--clean') options.clean = true;
    else if (arg === '--allow-fork') options.allowFork = true;
    else if (arg === '--port') {
      options.port = Number(argv[++i]);
      if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('--port needs a number');
    } else if (/^#?\d+$/.test(arg) && options.number === null) options.number = Number(arg.replace('#', ''));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.number === null && !options.clean) throw new Error('Usage: node scripts/preview-pr.mjs <pull request number> [--no-open] [--port <n>] [--allow-fork] | --clean');
  return options;
}

/** The text of the description's "How to see it" section, without the template's comments; '' when there is none. */
export function howToSee(body) {
  const lines = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+how to see it\s*$/i.test(line));
  if (start < 0) return '';
  const end = lines.findIndex((line, i) => i > start && /^##?\s/.test(line));
  return lines.slice(start + 1, end < 0 ? lines.length : end).join('\n').trim();
}

export function hostedFiles(files) {
  return files.filter((file) => HOSTED.test(file) && !/\/test\//.test(file));
}

/** What to say before the build, from what `gh pr view` returned. Throws when the pull request must not run here. */
export function report(pr, { allowFork = false } = {}) {
  if (pr.isCrossRepository && !allowFork) {
    throw new Error(`Pull request ${pr.number} comes from a fork, and a preview runs its code on this machine. Read it first, then pass --allow-fork.`);
  }
  const lines = [`Pull request ${pr.number}: ${pr.title}`, `Commit ${pr.headRefOid.slice(0, 10)}`, '', 'How to see it:'];
  lines.push(howToSee(pr.body) || '  The description has no "How to see it" section. Ask its author for the page, the clicks and what should happen.');
  const hosted = hostedFiles((pr.files ?? []).map((file) => file.path));
  if (hosted.length) lines.push('', `This preview runs the local app only. ${hosted.length} changed file(s) belong to the hosted site and may not show here, e.g. ${hosted[0]}.`);
  return lines.join('\n');
}

export function childEnv(env = process.env) {
  const copy = { ...env };
  for (const key of Object.keys(copy)) if (SECRETS.includes(key.toUpperCase()) || GIT_REDIRECTS.includes(key.toUpperCase())) delete copy[key];
  return copy;
}

export function addExamples(checkout) {
  for (const [from, to] of EXTRA_EXAMPLES) {
    const source = path.join(checkout, from);
    const target = path.join(checkout, to);
    if (existsSync(source) && !existsSync(target)) cpSync(source, target, { recursive: true });
  }
}

function capture(command, args, cwd = REPO) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (GIT_REDIRECTS.includes(key.toUpperCase())) delete env[key];
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The install or build step now running, and whether a signal asked to stop. */
let current = null;
let interrupted = false;

/** Runs without blocking the event loop, so that a signal is handled while npm is still working. */
async function step(command, args, cwd) {
  // `npm.cmd` on Windows starts only through a shell; the arguments here are plain words.
  const shell = process.platform === 'win32' && command.endsWith('.cmd');
  const failure = await new Promise((done) => {
    current = spawn(command, args, { cwd, env: childEnv(), stdio: 'inherit', shell });
    current.once('error', (error) => done(error.message));
    current.once('exit', (code, signal) => done(code === 0 ? null : (signal ?? `exit ${code}`)));
  });
  current = null;
  if (interrupted) process.exit(130);
  if (failure) throw new Error(`${command} ${args.join(' ')} failed (${failure}).`);
}

/** Stops the running step and everything it started, then ends this process (which releases the lock). */
function stopStep(signal) {
  if (!current) process.exit(130);
  interrupted = true;
  // On Windows the step is a shell: killing it alone would leave npm writing in the folder.
  if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(current.pid)], { stdio: 'ignore' });
  else current.kill(signal);
}

/** The path with links and junctions resolved, as far as it exists. */
function realPath(target) {
  const full = path.resolve(target);
  try {
    return realpathSync.native(full);
  } catch (error) {
    if (error.code !== 'ENOENT' || path.dirname(full) === full) throw error;
    return path.join(realPath(path.dirname(full)), path.basename(full));
  }
}

/** Whether `child` is `parent` or inside it. `path.relative` ignores case on Windows. */
function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const same = (a, b) => path.relative(a, b) === '';
const linkStats = (file) => lstatSync(file, { throwIfNoEntry: false });
const commonDir = (cwd) => realPath(path.resolve(cwd, capture('git', ['rev-parse', '--git-common-dir'], cwd)));

/**
 * Reads only. Returns the real paths of the preview folder, or throws when this script may not use it: everything it
 * forces, cleans or deletes is inside a folder that carries its marker.
 */
export function checkFolder(folder, repo = REPO) {
  const root = realPath(folder);
  const checkout = path.join(root, 'checkout');
  const marker = path.join(root, MARKER);
  const refuse = (why) => {
    throw new Error(`Refusing to use ${root} as the preview folder: ${why} Nothing was changed. Set OA_PREVIEW_DIR to a new or empty folder, or unset it.`);
  };
  if (same(root, path.parse(root).root)) refuse('it is the root of a drive.');
  if (same(root, realPath(homedir()))) refuse('it is your home folder.');
  if (contains(root, realPath(repo))) refuse('it is, or contains, the repository this script runs from.');
  for (const line of capture('git', ['worktree', 'list', '--porcelain'], repo).split(/\r?\n/)) {
    if (!line.startsWith('worktree ')) continue;
    const worktree = realPath(line.slice('worktree '.length));
    if (!same(worktree, checkout) && contains(worktree, root)) refuse(`it is inside the checkout ${worktree}.`);
  }
  const content = `${JSON.stringify({ madeBy: 'scripts/preview-pr.mjs', checkout, repository: commonDir(repo) })}\n`;
  if (linkStats(root)) {
    if (!linkStats(root).isDirectory()) refuse('it is not a folder.');
    if (linkStats(marker)) {
      if (readFileSync(marker, 'utf8') !== content) refuse(`its ${MARKER} file was not written by this script for this folder and repository (an earlier version wrote an empty one: delete that folder yourself).`);
    } else if (readdirSync(root).some((name) => name !== LOCK && !name.startsWith(`${LOCK}.`))) {
      refuse('it has files and this script did not create it.');
    }
  }
  const stats = linkStats(checkout);
  if (stats) {
    if (stats.isSymbolicLink() || !stats.isDirectory()) refuse('its "checkout" is a link or a file, not a folder of its own.');
    const git = linkStats(path.join(checkout, '.git'));
    if (git?.isDirectory()) refuse('its "checkout" is a repository of its own, not one this script made.');
    // The preview is always on a detached commit: a branch there means someone is working in it.
    if (git && spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: checkout, env: childEnv() }).status === 0) refuse('its "checkout" has a branch checked out, so someone may be working in it.');
  }
  return { root, checkout, marker, content };
}

/** Creates the folder and its marker when they are missing. Call with the lock held. */
export function claimFolder(folder, repo = REPO) {
  const found = checkFolder(folder, repo);
  mkdirSync(found.root, { recursive: true });
  if (!existsSync(found.marker)) writeFileSync(found.marker, found.content, { flag: 'wx' });
  return found;
}

/** Fails unless the existing checkout is a working tree of this repository: git answers for the folder around it. */
export function verifyCheckout(checkout, repo = REPO) {
  const problem = () => new Error(`${checkout} is not a preview checkout of this repository any more: run with --clean.`);
  if (!linkStats(path.join(checkout, '.git'))?.isFile()) throw problem();
  let top;
  let common;
  try {
    top = realPath(capture('git', ['rev-parse', '--show-toplevel'], checkout));
    common = commonDir(checkout);
  } catch {
    throw problem();
  }
  if (!same(top, checkout) || !same(common, commonDir(repo))) throw problem();
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

/**
 * Takes the folder for this process, or throws naming who has it. The file is created exclusively; one left by
 * processes that are gone is replaced. `server` records the preview server, which can outlive a killed script.
 */
export function lockFolder(folder) {
  const file = path.join(folder, LOCK);
  const token = randomUUID();
  const record = { token, pid: process.pid, server: null, startedAt: new Date().toISOString() };
  const read = () => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      return error.code === 'ENOENT' ? null : {};
    }
  };
  // Linking a finished file into place means nobody ever reads a half-written lock.
  const create = () => {
    const draft = `${file}.${token}`;
    writeFileSync(draft, JSON.stringify(record));
    try {
      linkSync(draft, file);
      return true;
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      try {
        writeFileSync(file, JSON.stringify(record), { flag: 'wx' }); // a disk without hard links
        return true;
      } catch (second) {
        if (second.code === 'EEXIST') return false;
        throw second;
      }
    } finally {
      rmSync(draft, { force: true });
    }
  };
  const busy = (held) =>
    new Error(
      held?.pid
        ? `A preview is already being prepared or shown from this folder, by process ${isAlive(held.pid) ? held.pid : held.server} (started ${held.startedAt}). Wait for it, or stop it (Ctrl+C in its window). If that process is not a preview, delete ${file}.`
        : `Another run holds ${file}. If no preview is being prepared, delete it and run again.`,
    );
  const stale = (held) => Boolean(held?.pid) && !isAlive(held.pid) && !isAlive(held.server);

  if (!create()) {
    const held = read();
    if (held && !stale(held)) throw busy(held);
    // Only the holder of this second file removes a stale lock, so two runs cannot remove each other's new one.
    const takeover = `${file}.takeover`;
    try {
      writeFileSync(takeover, String(process.pid), { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error(`Another run is replacing an old lock. If none is running, delete ${takeover} and run again.`);
    }
    try {
      const now = read();
      if (now && !stale(now)) throw busy(now);
      rmSync(file, { force: true });
      if (!create()) throw busy(read());
    } finally {
      rmSync(takeover, { force: true });
    }
  }
  const mine = () => read()?.token === token;
  return {
    server(pid) {
      record.server = pid;
      if (mine()) writeFileSync(file, JSON.stringify(record));
    },
    release() {
      if (mine()) rmSync(file, { force: true });
    },
  };
}

/**
 * The process id of the preview server running from that checkout, or null. A server stopped abruptly leaves its
 * `daemon.json` behind and the system can give its pid to another program, so its address must answer too.
 */
export async function runningServer(checkout) {
  try {
    const { pid, url } = JSON.parse(readFileSync(path.join(checkout, 'test-artifacts/.home/daemon/daemon.json'), 'utf8'));
    process.kill(pid, 0);
    await fetch(url, { signal: AbortSignal.timeout(3000) });
    return pid;
  } catch {
    return null;
  }
}

/** Deletes the preview checkout under `folder`, only when this script made it. Junctions are removed, never followed. */
export function removeCheckout(folder, repo = REPO) {
  const { root, checkout, marker } = checkFolder(folder, repo);
  if (!existsSync(checkout)) return false;
  if (!existsSync(marker)) throw new Error(`${checkout} was not made by this script: remove it yourself.`);
  // Not `git worktree remove` first: on Windows it gives up half-way through node_modules ("Directory not empty").
  rmSync(checkout, { recursive: true, force: true, maxRetries: 5 });
  for (const name of ['built', 'installed']) rmSync(path.join(root, name), { force: true });
  return true;
}

/** The first free port from `from` on, on the loopback address the daemon listens on. */
export async function freePort(from = 4800) {
  for (let port = from; port < from + 100; port++) {
    const free = await new Promise((done) => {
      const server = createServer();
      server.once('error', () => done(false));
      server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error(`No free port from ${from} to ${from + 99}.`);
}

function openBrowser(url) {
  const [command, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: process.platform === 'win32' });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

const viewPullRequest = (number) => JSON.parse(capture('gh', ['pr', 'view', String(number), '--json', 'number,title,body,headRefOid,isCrossRepository,files']));

export async function main(argv, { repo = REPO, view = viewPullRequest, run = step } = {}) {
  const started = Date.now();
  const options = parseArgs(argv);
  const folder = path.resolve(process.env.OA_PREVIEW_DIR || path.join(homedir(), '.oa-preview'));
  // Checked before anything is written: a folder that is not ours is left exactly as it was.
  const { root, checkout } = checkFolder(folder, repo);
  if (options.clean && !existsSync(checkout)) return console.log(`Nothing to remove: ${checkout} does not exist.`);
  mkdirSync(root, { recursive: true });
  const lock = lockFolder(root);
  process.on('exit', () => lock.release());
  let server = null;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      if (!server) return stopStep(signal);
      // On Windows the console hands Ctrl+C to the server too, and `kill` ends it at once: let it close first.
      if (process.platform === 'win32' && signal === 'SIGINT') setTimeout(() => server.kill(), 5000).unref();
      else server.kill(signal);
    });
  }
  claimFolder(root, repo);
  const builtStamp = path.join(root, 'built');
  const installedStamp = path.join(root, 'installed');
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  const running = async () => {
    const pid = await runningServer(checkout);
    if (pid !== null) throw new Error(`A preview is still running (process ${pid}). Stop it first (Ctrl+C in its window).`);
  };

  if (options.clean) {
    await running();
    if (!removeCheckout(root, repo)) return console.log(`Nothing to remove: ${checkout} does not exist.`);
    // Forget this one working tree only; `git worktree prune` would also forget others that are away for now.
    try {
      capture('git', ['worktree', 'remove', '--force', checkout], repo);
    } catch {
      // git did not know it
    }
    lock.release();
    return console.log(`Removed ${checkout}`);
  }

  const pr = view(options.number);
  const about = report(pr, options);
  console.log(`${about}\n`);
  await running();

  const ref = `refs/pr-preview/${options.number}`;
  capture('git', ['fetch', '--quiet', 'origin', `+refs/pull/${options.number}/head:${ref}`], repo);
  if (!existsSync(checkout)) {
    rmSync(builtStamp, { force: true });
    rmSync(installedStamp, { force: true });
    // --force: git may still remember this folder from an earlier preview that was deleted by hand.
    capture('git', ['worktree', 'add', '--force', '--detach', checkout, pr.headRefOid], repo);
  }
  verifyCheckout(checkout, repo);
  if (read(builtStamp) !== pr.headRefOid) {
    rmSync(builtStamp, { force: true });
    capture('git', ['checkout', '--quiet', '--force', '--detach', pr.headRefOid], checkout);
    // Example artifacts start again from the pull request's own files, without what an earlier preview left.
    capture('git', ['clean', '-fdq', '--', 'test-artifacts'], checkout);
    rmSync(path.join(checkout, 'dist'), { recursive: true, force: true });
    if (!existsSync(path.join(checkout, 'test-artifacts', 'home.mjs'))) throw new Error('This pull request has no test-artifacts/home.mjs: update its branch from main.');
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const lockHash = createHash('sha256').update(readFileSync(path.join(checkout, 'package-lock.json'))).digest('hex');
    if (read(installedStamp) !== lockHash) {
      rmSync(installedStamp, { force: true });
      console.log('Installing dependencies (several minutes, only when package-lock.json changed)…');
      await run(npm, ['ci', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund'], checkout);
      writeFileSync(installedStamp, lockHash);
    }
    console.log('Building…');
    await run(npm, ['run', 'build'], checkout);
    writeFileSync(builtStamp, pr.headRefOid);
  }
  addExamples(checkout);

  const port = options.port ?? (await freePort());
  server = spawn(process.execPath, ['test-artifacts/home.mjs', '--port', String(port)], { cwd: checkout, env: { ...childEnv(), OPEN_ARTIFACTS_RELEASE_NOTES: 'off' }, stdio: ['ignore', 'pipe', 'inherit'] });
  lock.server(server.pid);
  let output = '';
  server.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    if (output === null) return;
    output += chunk;
    const url = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    if (!url) return;
    output = null;
    console.log(`\n${about}\n\nReady in ${Math.round((Date.now() - started) / 1000)} s: ${url}  (this computer only; Ctrl+C stops it)`);
    if (options.open) openBrowser(url);
  });
  server.on('exit', (code) => process.exit(code ?? 0));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
