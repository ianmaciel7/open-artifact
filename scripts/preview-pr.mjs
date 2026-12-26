#!/usr/bin/env node
// Shows one pull request running on this machine: checks out its head in a preview folder, installs, builds,
// serves the example artifacts on localhost (test-artifacts/home.mjs of that checkout) and prints what to click.
//   node scripts/preview-pr.mjs 275              build and serve (Ctrl+C stops it)
//   node scripts/preview-pr.mjs 275 --no-open    do not open the browser
//   node scripts/preview-pr.mjs 275 --port 4900  on a given port
//   node scripts/preview-pr.mjs 275 --commit <sha>  only that commit: refused when the pull request has moved on
//   node scripts/preview-pr.mjs --clean          remove the preview folder
// scripts/preview-hub.mjs lists the open pull requests on a local page and runs this script for the one clicked. A
// parent that starts it with an IPC channel, as the hub does, is told each state and can send { type: 'stop' }.
// One folder, ~/.oa-preview/checkout (OA_PREVIEW_DIR), is reused by every pull request: dependencies are installed
// again only when package-lock.json changes. So one preview runs at a time: a lock file in the folder refuses a second
// run. The script cleans and deletes only inside a folder it marked as its own, when that folder was new or empty.
// The commits it fetches are kept under a ref name of that folder, so --clean forgets those of no other folder.
// Building a pull request runs its code on this machine, so one from a fork is refused unless --allow-fork.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the preview's daemon says its process and address. */
const DAEMON_FILE = path.join('test-artifacts', '.home', 'daemon', 'daemon.json');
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
/** Written just before the checkout is made and removed once it is deleted: without it, a `checkout` is someone else's. */
const MADE = 'checkout-made';
/** Variables that would point git somewhere other than the folder it runs in (set inside a git hook, for example). */
const GIT_REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'];
const SECRETS = ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'CLOUDFLARE_API_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN'];

export function parseArgs(argv) {
  const options = { number: null, open: true, clean: false, allowFork: false, port: null, commit: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-open') options.open = false;
    else if (arg === '--clean') options.clean = true;
    else if (arg === '--allow-fork') options.allowFork = true;
    else if (arg === '--port') {
      options.port = Number(argv[++i]);
      if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('--port needs a number');
    } else if (arg === '--commit') {
      options.commit = argv[++i] ?? '';
      if (!/^[0-9a-f]{40}$/.test(options.commit)) throw new Error('--commit needs a full commit id');
    } else if (/^#?\d+$/.test(arg) && options.number === null) options.number = Number(arg.replace('#', ''));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.number === null && !options.clean) throw new Error('Usage: node scripts/preview-pr.mjs <pull request number> [--no-open] [--port <n>] [--commit <sha>] [--allow-fork] | --clean');
  return options;
}

/** The text of the description's "How to see it" section ("Como ver" in Portuguese), without the template's comments; '' when there is none. */
export function howToSee(body) {
  const lines = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+(how to see it|como ver)\s*$/i.test(line));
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
  // Its author wrote these: an escape sequence in them could hide or disguise what the terminal shows.
  const plain = (text) => String(text ?? '').replace(/[^\P{C}\n\t]/gu, '');
  const lines = [`Pull request ${pr.number}: ${plain(pr.title)}`, `Commit ${pr.headRefOid.slice(0, 10)}`, '', 'How to see it:'];
  lines.push(plain(howToSee(pr.body)) || '  The description has no "How to see it" section. Ask its author for the page, the clicks and what should happen.');
  const hosted = hostedFiles((pr.files ?? []).map((file) => file.path));
  if (hosted.length) lines.push('', `This preview runs the local app only. ${hosted.length} changed file(s) belong to the hosted site and may not show here, e.g. ${plain(hosted[0]).replace(/\s+/g, ' ')}.`);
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

/** The environment for `git` and `gh`, so that they answer for the folder they run in. */
export function repoEnv(env = process.env) {
  const copy = { ...env };
  for (const key of Object.keys(copy)) if (GIT_REDIRECTS.includes(key.toUpperCase())) delete copy[key];
  return copy;
}

function capture(command, args, cwd = REPO) {
  const result = spawnSync(command, args, { cwd, env: repoEnv(), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The install or build step now running, and whether a signal asked to stop. */
let current = null;
let interrupted = false;

/**
 * Whether Linux lists processes of this group and all of them have ended, waiting only for their parent to collect them.
 * Signals still find such a group, for as long as nobody collects them: in a container whose first process does not,
 * for ever. When /proc shows no process of the group, or cannot be read, this says no: the signal's answer stands.
 */
function onlyEnded(group) {
  let found = false;
  try {
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      let stat;
      try {
        stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') continue; // collected since the listing
        throw error;
      }
      // `pid (name) state parent group …`: the name can hold spaces and parentheses.
      const [state, , pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(pgrp) !== group) continue;
      if (state !== 'Z' && state !== 'X') return false;
      found = true;
    }
  } catch {
    return false;
  }
  return found;
}

/** Whether a step still has a process: on POSIX any of its group, so also what npm started and left behind. */
export function stepAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(process.platform === 'win32' ? pid : -pid)) return false;
  // Asked twice: a process that started another and ended during the first look can hide the new one from it.
  return !(process.platform === 'linux' && onlyEnded(pid) && onlyEnded(pid));
}

function signalStep(pid, signal) {
  // On Windows the step is a shell: killing it alone would leave npm writing in the folder.
  if (process.platform === 'win32') return void spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
  try {
    process.kill(-pid, signal);
  } catch {
    // it has ended
  }
}

/** Ends what is left of a step: asked to first, then killed. False when some of it still runs after ten seconds. */
async function endStep(pid) {
  if (stepAlive(pid)) signalStep(pid, 'SIGTERM');
  for (let tries = 0; tries < 100 && stepAlive(pid); tries++) {
    if (tries === 50) signalStep(pid, 'SIGKILL');
    await new Promise((done) => setTimeout(done, 100));
  }
  return !stepAlive(pid);
}

/** Runs a command line as `shell: true` does, for a supervisor that starts programs only (`npm.cmd` is not one). */
const SHELL = "process.exit(require('node:child_process').spawnSync(process.argv[1], { shell: true, stdio: 'inherit' }).status ?? 1)";

/**
 * Starts a step so that all it starts can be found again. On POSIX that is a process group. Windows keeps no such link
 * once a parent has ended, so there the step runs in a Job, which ends every process in it when the step is over or
 * this script is gone; without a Job the step does not start.
 */
async function startStep(command, args, cwd) {
  const options = { cwd, env: childEnv() };
  if (process.platform !== 'win32') return spawn(command, args, { ...options, stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  const { windowsJobCommand } = await import('../packages/daemon/src/models/cli/windows-job.ts');
  // `npm.cmd` starts only through a shell; the arguments here are plain words.
  const job = command.endsWith('.cmd') ? windowsJobCommand(process.execPath, ['-e', SHELL, [command, ...args].join(' ')]) : windowsJobCommand(command, args);
  // The Job gives its programs no console, so what they print comes through pipes.
  const child = spawn(job.command, job.args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  return child;
}

/**
 * Runs without blocking the event loop, so that a signal is handled while npm is still working. `started` is told the
 * step's process id (on POSIX also its group), then null once nothing of it runs. While something does, it is not told,
 * so the lock stays.
 */
export async function step(command, args, cwd, started = () => undefined) {
  const windows = process.platform === 'win32';
  const child = await startStep(command, args, cwd);
  current = child;
  if (child.pid) started(child.pid);
  const failure = await new Promise((done) => {
    child.once('error', (error) => done(error.message));
    // `close` comes after the last of the output, and on Windows after every process that could write to it.
    child.once(windows ? 'close' : 'exit', (code, signal) => done(code === 0 ? null : (signal ?? `exit ${code}`)));
  });
  // Nothing may still write in the folder once the step is over, also when it succeeded: what it left behind ends too.
  // On Windows the Job has done that, and the id may already be another program's.
  const ended = windows || (await endStep(child.pid));
  const left = `Some of what ${command} ${args.join(' ')} started is still running (process group ${child.pid}) and may write in ${cwd}, so the preview folder stays locked. End it (kill -KILL -- -${child.pid}), then run again.`;
  if (interrupted) {
    if (!ended) console.error(left);
    process.exit(130);
  }
  current = null;
  if (!ended) throw new Error(failure ? `${command} ${args.join(' ')} failed (${failure}). ${left}` : left);
  started(null);
  if (failure) throw new Error(`${command} ${args.join(' ')} failed (${failure}).`);
}

/** Stops the running step and everything it started, then ends this process (which releases the lock). */
function stopStep(signal) {
  if (!current?.pid) process.exit(130);
  interrupted = true;
  const { pid } = current;
  signalStep(pid, signal);
  // One that ignores the signal does not hold the terminal.
  setTimeout(() => signalStep(pid, 'SIGKILL'), 5000).unref();
}

/** Tells the parent that started this script with an IPC channel, if one did. `then` runs once it is told. */
function tell(message, then = () => undefined) {
  if (process.send && process.connected) process.send(message, then);
  else then();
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
  const made = path.join(root, MADE);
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
    const head = git && spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: checkout, env: childEnv() }).status;
    if (head === 0) refuse('its "checkout" has a branch checked out, so someone may be working in it.');
    if (!linkStats(made)) refuse('its "checkout" was not made by this script.');
    // The record that this script made a checkout says nothing about what is there now.
    const byHand = `Look at what is in ${checkout} and, if you do not need it, remove it by hand.`;
    if (!git?.isFile() && readdirSync(checkout).length) refuse(`its "checkout" has files but no .git file, so nothing shows that this script made them. ${byHand}`);
    // The file git writes in a working tree names the repository it belongs to.
    if (git) {
      const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(path.join(checkout, '.git'), 'utf8'))?.[1];
      if (!gitdir || !contains(path.join(commonDir(repo), 'worktrees'), realPath(path.resolve(checkout, gitdir)))) refuse('its "checkout" belongs to another repository.');
      // 1 is git's answer for a detached commit; any other is an error.
      if (head !== 1) refuse(`git cannot read its "checkout". ${byHand}`);
    }
  }
  return { root, checkout, marker, made, content };
}

/** Creates the folder and its marker when they are missing. Call with the lock held. */
export function claimFolder(folder, repo = REPO) {
  const found = checkFolder(folder, repo);
  mkdirSync(found.root, { recursive: true });
  if (!existsSync(found.marker)) writeFileSync(found.marker, found.content, { flag: 'wx' });
  return found;
}

/** Says the checkout about to be made is this script's. */
export function claimCheckout(folder) {
  writeFileSync(path.join(folder, MADE), '');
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
  if (!Number.isInteger(pid) || pid === 0) return false;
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
  const record = { token, pid: process.pid, step: null, server: null, startedAt: new Date().toISOString() };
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
        ? `A preview is already being prepared or shown from this folder, by process ${isAlive(held.pid) ? held.pid : stepAlive(held.step) ? held.step : held.server} (started ${held.startedAt}). Wait for it, or stop it (Ctrl+C in its window). If that process is not a preview, delete ${file}.`
        : `Another run holds ${file}. If no preview is being prepared, delete it and run again.`,
    );
  const stale = (held) => Boolean(held?.pid) && !isAlive(held.pid) && !stepAlive(held.step) && !isAlive(held.server);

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
  const save = () => {
    if (mine()) writeFileSync(file, JSON.stringify(record));
  };
  return {
    /** The install or build now running (its own process group), which can outlive a killed script too. */
    step(pid) {
      record.step = pid;
      save();
    },
    server(pid) {
      record.server = pid;
      save();
    },
    /** Keeps the file while a step still runs: a later run replaces it once that has ended. */
    release() {
      if (mine() && !stepAlive(record.step)) rmSync(file, { force: true });
    },
  };
}

/**
 * The process id of the preview server running from that checkout, or null. A server stopped abruptly leaves its
 * `daemon.json` behind and the system can give its pid to another program, so its address must answer too.
 */
export async function runningServer(checkout) {
  try {
    const { pid, url } = JSON.parse(readFileSync(path.join(checkout, DAEMON_FILE), 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0 || new URL(url).hostname !== '127.0.0.1') return null;
    process.kill(pid, 0);
    await fetch(url, { signal: AbortSignal.timeout(3000) });
    return pid;
  } catch {
    return null;
  }
}

/** Deletes the preview checkout under `folder`, only when this script made it. Junctions are removed, never followed. */
export function removeCheckout(folder, repo = REPO) {
  const { root, checkout, marker, made } = checkFolder(folder, repo);
  if (!existsSync(checkout)) {
    // Deleted by hand: what is put there next is not this script's.
    rmSync(made, { force: true });
    return false;
  }
  if (!existsSync(marker)) throw new Error(`${checkout} was not made by this script: remove it yourself.`);
  // Not `git worktree remove` first: on Windows it gives up half-way through node_modules ("Directory not empty").
  // `.git` goes last: if a file in use stops this half-way, the rest is still known as this script's.
  const remove = (target) => rmSync(target, { recursive: true, force: true, maxRetries: 5 });
  for (const name of readdirSync(checkout)) if (name !== '.git') remove(path.join(checkout, name));
  remove(checkout);
  for (const name of ['built', 'installed']) rmSync(path.join(root, name), { force: true });
  rmSync(made, { force: true });
  return true;
}

/** Where the commits fetched for this folder's previews are kept: each folder has a name of its own. */
export function refPrefix(root) {
  return `refs/pr-preview/folder-${createHash('sha256').update(root).digest('hex').slice(0, 16)}/`;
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

export function openBrowser(url) {
  // One argument of a program started directly, never a command interpreter's line (Windows: the URL handler).
  let href;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('not a web link');
    href = parsed.href;
  } catch {
    console.log(`Open ${url} in your browser.`);
    return;
  }
  const [command, args] =
    process.platform === 'win32' ? [`${process.env.SystemRoot || 'C:\\Windows'}\\System32\\rundll32.exe`, ['url.dll,FileProtocolHandler', href]] : process.platform === 'darwin' ? ['open', [href]] : ['xdg-open', [href]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true, shell: false });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

const viewPullRequest = (number) => JSON.parse(capture('gh', ['pr', 'view', String(number), '--json', 'number,title,body,headRefOid,isCrossRepository,files']));

export async function main(argv, { repo = REPO, view = viewPullRequest, run = step } = {}) {
  const started = Date.now();
  const options = parseArgs(argv);
  const folder = path.resolve(process.env.OA_PREVIEW_DIR || path.join(homedir(), '.oa-preview'));
  // Checked before anything is written: a folder that is not ours is left exactly as it was.
  const { root, checkout, made } = checkFolder(folder, repo);
  if (options.clean && !existsSync(checkout) && !existsSync(made)) return console.log(`Nothing to remove: ${checkout} does not exist.`);
  mkdirSync(root, { recursive: true });
  const lock = lockFolder(root);
  process.on('exit', () => lock.release());
  let server = null;
  if (process.send && !options.clean) {
    // Windows has no signal a parent could send for this script to handle: it asks here. One that is gone asks too.
    const stop = () => {
      if (!server) return stopStep('SIGTERM');
      // On Windows `kill` would end the server alone and leave what it started.
      if (process.platform === 'win32') signalStep(server.pid);
      else server.kill('SIGTERM');
    };
    process.on('message', (message) => {
      if (message?.type === 'stop') stop();
    });
    process.on('disconnect', stop);
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      if (!server) return stopStep(signal);
      // On Windows the console hands Ctrl+C to the server too, and `kill` ends it at once: let it close first.
      if (process.platform === 'win32' && signal === 'SIGINT') setTimeout(() => server.kill(), 5000).unref();
      // The server closes what it started on these two only.
      else server.kill(signal === 'SIGHUP' ? 'SIGTERM' : signal);
    });
  }
  claimFolder(root, repo);
  const builtStamp = path.join(root, 'built');
  const installedStamp = path.join(root, 'installed');
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  const running = async () => {
    const pid = await runningServer(checkout);
    if (pid !== null) throw new Error(`A preview is still running (process ${pid}). Stop it first (Ctrl+C in its window). If that process is not a preview, delete ${path.join(checkout, DAEMON_FILE)}.`);
  };

  if (options.clean) {
    await running();
    const removed = removeCheckout(root, repo);
    // Forget this one working tree only; `git worktree prune` would also forget others that are away for now.
    try {
      capture('git', ['worktree', 'remove', '--force', checkout], repo);
    } catch {
      // git did not know it
    }
    for (const kept of capture('git', ['for-each-ref', '--format=%(refname)', refPrefix(root)], repo).split('\n').filter(Boolean)) capture('git', ['update-ref', '-d', kept], repo);
    lock.release();
    return console.log(removed ? `Removed ${checkout}` : `${checkout} was already gone.`);
  }

  const pr = view(options.number);
  if (options.commit && options.commit !== pr.headRefOid) throw new Error(`Pull request ${pr.number} is now at commit ${pr.headRefOid.slice(0, 10)}, not ${options.commit.slice(0, 10)}. Look at it again before you run it.`);
  const about = report(pr, options);
  console.log(`${about}\n\nThis runs the pull request's code with your account's access to this computer. If you have not read it, stop now (Ctrl+C).\n`);
  await running();

  const ref = `${refPrefix(root)}${options.number}`;
  capture('git', ['fetch', '--quiet', 'origin', `+refs/pull/${options.number}/head:${ref}`], repo);
  if (!existsSync(checkout)) {
    rmSync(builtStamp, { force: true });
    rmSync(installedStamp, { force: true });
    claimCheckout(root);
    // --force: git may still remember this folder from an earlier preview that was deleted by hand.
    capture('git', ['worktree', 'add', '--force', '--detach', checkout, pr.headRefOid], repo);
  }
  verifyCheckout(checkout, repo);
  if (read(builtStamp) !== pr.headRefOid) {
    rmSync(builtStamp, { force: true });
    capture('git', ['checkout', '--quiet', '--force', '--detach', pr.headRefOid], checkout);
    // Example artifacts start again from the pull request's own files, without what an earlier preview left
    // (-x: its daemon's state, histories and sharing are ignored files).
    capture('git', ['clean', '-ffdxq', '--', 'test-artifacts'], checkout);
    rmSync(path.join(checkout, 'dist'), { recursive: true, force: true });
    if (!existsSync(path.join(checkout, 'test-artifacts', 'home.mjs'))) throw new Error('This pull request has no test-artifacts/home.mjs: update its branch from main.');
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const lockHash = createHash('sha256').update(readFileSync(path.join(checkout, 'package-lock.json'))).digest('hex');
    if (read(installedStamp) !== lockHash) {
      rmSync(installedStamp, { force: true });
      tell({ type: 'state', state: 'installing' });
      console.log('Installing dependencies (several minutes, only when package-lock.json changed)…');
      await run(npm, ['ci', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund'], checkout, lock.step);
      writeFileSync(installedStamp, lockHash);
    }
    tell({ type: 'state', state: 'building' });
    console.log('Building…');
    await run(npm, ['run', 'build'], checkout, lock.step);
    writeFileSync(builtStamp, pr.headRefOid);
  }
  addExamples(checkout);

  tell({ type: 'state', state: 'starting' });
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
    tell({ type: 'state', state: 'ready', url });
    if (options.open) openBrowser(url);
  });
  server.on('exit', (code) => process.exit(code ?? 0));
}

/** Says why, here and to the parent that listens, and ends with a failure. */
export function fail(error) {
  console.error(error.message);
  tell({ type: 'state', state: 'failed', reason: error.message }, () => process.exit(1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(fail);
}
