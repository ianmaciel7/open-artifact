#!/usr/bin/env node
// Shows one pull request running on this machine: checks out its head in a preview folder, installs, builds,
// serves the example artifacts on localhost (test-artifacts/home.mjs of that checkout) and prints what to click.
//   node scripts/preview-pr.mjs 275              build and serve (Ctrl+C stops it)
//   node scripts/preview-pr.mjs 275 --no-open    do not open the browser
//   node scripts/preview-pr.mjs 275 --port 4900  on a given port
//   node scripts/preview-pr.mjs --clean          remove the preview folder
// One folder, ~/.oa-preview/checkout (OA_PREVIEW_DIR), is reused by every pull request: dependencies are installed
// again only when package-lock.json changes. So one preview runs at a time. Building a pull request runs its code on this machine, so one
// from a fork is refused unless --allow-fork.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  for (const key of Object.keys(copy)) if (SECRETS.includes(key.toUpperCase())) delete copy[key];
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
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr.trim()}`);
  return result.stdout.trim();
}

function step(command, args, cwd) {
  // `npm.cmd` on Windows starts only through a shell; the arguments here are plain words.
  const shell = process.platform === 'win32' && command.endsWith('.cmd');
  const result = spawnSync(command, args, { cwd, env: childEnv(), stdio: 'inherit', shell });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.error?.message ?? `exit ${result.status}`}).`);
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

/** Deletes the preview folder under `root`, only when this script made it. Junctions are removed, never followed. */
export function removeCheckout(root) {
  const checkout = path.join(root, 'checkout');
  if (!existsSync(checkout)) return false;
  const marker = path.join(root, 'preview-folder');
  if (!existsSync(marker)) throw new Error(`${checkout} was not made by this script: remove it yourself.`);
  // Not `git worktree remove`: on Windows it gives up half-way through node_modules ("Directory not empty").
  rmSync(checkout, { recursive: true, force: true, maxRetries: 5 });
  for (const name of ['built', 'installed', 'preview-folder']) rmSync(path.join(root, name), { force: true });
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

async function main(argv) {
  const started = Date.now();
  const options = parseArgs(argv);
  const root = path.resolve(process.env.OA_PREVIEW_DIR || path.join(homedir(), '.oa-preview'));
  const checkout = path.join(root, 'checkout');
  const builtStamp = path.join(root, 'built');
  const installedStamp = path.join(root, 'installed');
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  const running = async () => {
    const pid = await runningServer(checkout);
    if (pid !== null) throw new Error(`A preview is still running (process ${pid}). Stop it first (Ctrl+C in its window).`);
  };

  if (options.clean) {
    await running();
    if (!removeCheckout(root)) return console.log(`Nothing to remove: ${checkout} does not exist.`);
    capture('git', ['worktree', 'prune']);
    return console.log(`Removed ${checkout}`);
  }

  const pr = JSON.parse(capture('gh', ['pr', 'view', String(options.number), '--json', 'number,title,body,headRefOid,isCrossRepository,files']));
  const about = report(pr, options);
  console.log(`${about}\n`);
  await running();

  const ref = `refs/pr-preview/${options.number}`;
  capture('git', ['fetch', '--quiet', 'origin', `+refs/pull/${options.number}/head:${ref}`]);
  if (!existsSync(checkout)) {
    rmSync(builtStamp, { force: true });
    rmSync(installedStamp, { force: true });
    capture('git', ['worktree', 'prune']);
    capture('git', ['worktree', 'add', '--detach', checkout, pr.headRefOid]);
    writeFileSync(path.join(root, 'preview-folder'), '');
  }
  // Without it, git would answer for whatever repository contains this folder.
  if (!existsSync(path.join(checkout, '.git'))) throw new Error(`${checkout} is not a git checkout any more: run with --clean.`);
  if (read(builtStamp) !== pr.headRefOid) {
    rmSync(builtStamp, { force: true });
    capture('git', ['checkout', '--quiet', '--force', '--detach', pr.headRefOid], checkout);
    // Example artifacts start again from the pull request's own files, without what an earlier preview left.
    capture('git', ['clean', '-fdq', '--', 'test-artifacts'], checkout);
    rmSync(path.join(checkout, 'dist'), { recursive: true, force: true });
    if (!existsSync(path.join(checkout, 'test-artifacts', 'home.mjs'))) throw new Error('This pull request has no test-artifacts/home.mjs: update its branch from main.');
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const lock = createHash('sha256').update(readFileSync(path.join(checkout, 'package-lock.json'))).digest('hex');
    if (read(installedStamp) !== lock) {
      rmSync(installedStamp, { force: true });
      console.log('Installing dependencies (several minutes, only when package-lock.json changed)…');
      step(npm, ['ci', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund'], checkout);
      writeFileSync(installedStamp, lock);
    }
    console.log('Building…');
    step(npm, ['run', 'build'], checkout);
    writeFileSync(builtStamp, pr.headRefOid);
  }
  addExamples(checkout);

  const port = options.port ?? (await freePort());
  const server = spawn(process.execPath, ['test-artifacts/home.mjs', '--port', String(port)], { cwd: checkout, env: { ...childEnv(), OPEN_ARTIFACTS_RELEASE_NOTES: 'off' }, stdio: ['ignore', 'pipe', 'inherit'] });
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
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      // On Windows the console hands Ctrl+C to the server too, and `kill` ends it at once: let it close first.
      if (process.platform === 'win32' && signal === 'SIGINT') setTimeout(() => server.kill(), 5000).unref();
      else server.kill(signal);
    });
  }
  server.on('exit', (code) => process.exit(code ?? 0));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
