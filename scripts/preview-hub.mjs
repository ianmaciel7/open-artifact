#!/usr/bin/env node
// A page on this computer that lists the open pull requests and opens a running, usable preview of the one clicked.
//   node scripts/preview-hub.mjs              serves the page and opens it (Ctrl+C stops it and the preview)
//   node scripts/preview-hub.mjs --no-open    does not open the browser, for the page or for a preview that is ready
//   node scripts/preview-hub.mjs --port 4785  on a given port
// scripts/preview-pr.mjs builds and serves each preview. Its one folder is reused, so one preview exists at a time:
// opening another closes the one that is open. `gh`, logged in, is what reads the pull requests.
// A preview runs the pull request's code with this account's access. It is trusted only when its branch is in this
// repository and GitHub says its author can write here; any other needs an explicit yes, for the exact commit shown.
// The page can start code, so it answers on the loopback address only, to its own origin, with a token made per run.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostedFiles, howToSee, openBrowser, repoEnv } from './preview-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const APP = 'open-artifact-preview-hub';
const PORT = 4780;
const FIELDS = 'number,title,body,author,headRefOid,headRefName,isCrossRepository,isDraft,url,state,statusCheckRollup,files';
/** `gh` returns at most this many files of a pull request. */
const FILES_MAX = 100;
const LOG_LINES = 60;

/** An answer the page shows by its `code`; `detail` is what a program said. */
export class HubError extends Error {
  constructor(code, detail = '') {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

/** Without control characters or the marks of Markdown, for text shown as text. */
function plain(text) {
  return String(text ?? '')
    .replace(/[^\P{C}\n\t]/gu, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '');
}

/** One line that says what the pull request changes: the first sentence of "What changes", or of the description. */
export function summary(body) {
  const lines = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const from = lines.findIndex((line) => /^##\s+(what\b|o que muda)/i.test(line));
  const first = (list) => {
    let before = '';
    for (const line of list) {
      const text = plain(line.replace(/^\s*(?:[-*+]|\d+\.|>)\s+/, '')).trim();
      if (!text || /^(#|\||-{3,}|```|<|🤖)/u.test(text)) continue;
      // A line that only links issues ("Closes #1. Part of #2.").
      if (!text.replace(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?|refs?|part of|and)\b|#\d+|[\s.,:;()]/gi, '')) continue;
      // What it was before says less than what follows it.
      if (/^(before|antes):/i.test(text)) before ||= text;
      else return text;
    }
    return before;
  };
  const text = (from >= 0 && first(lines.slice(from + 1))) || first(lines);
  const sentence = /^.{20,}?[.!?](?=\s)/.exec(text)?.[0] ?? text;
  return sentence.length > 180 ? `${sentence.slice(0, 179).trimEnd()}…` : sentence;
}

/** The steps of "How to see it" as text, without what the click has already done: running the preview script. */
export function steps(body) {
  return plain(howToSee(body))
    .split(/\r?\n/)
    .filter((line) => !/^\s*como ver:?\s*$/i.test(line) && !/^\s*(?:[-*]|\d+\.)?\s*(?:run|rode)?:?\s*node scripts\/preview-pr\.mjs \d+\.?\s*$/i.test(line))
    .join('\n')
    .trim();
}

/** `{ state, failed }` from `gh`'s statusCheckRollup, counting only the last run of each check. */
export function checks(rollup) {
  const last = new Map();
  for (const check of rollup ?? []) {
    const key = check.context ?? `${check.workflowName ?? ''}/${check.name}`;
    const kept = last.get(key);
    if (!kept || String(check.startedAt ?? '') >= String(kept.startedAt ?? '')) last.set(key, check);
  }
  if (!last.size) return { state: 'none', failed: [] };
  const verdict = (check) => {
    const said = (check.state ?? (check.status === 'COMPLETED' ? check.conclusion : 'PENDING')) || 'PENDING';
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(said)) return 'passed';
    return ['PENDING', 'EXPECTED', 'STALE'].includes(said) ? 'pending' : 'failed';
  };
  const all = [...last.values()];
  const failed = all.filter((check) => verdict(check) === 'failed').map((check) => plain(check.name ?? check.context));
  return { state: failed.length ? 'failed' : all.some((check) => verdict(check) === 'pending') ? 'pending' : 'passed', failed };
}

/**
 * Why the code of a pull request may not run without asking, or null when it may. `permission` is GitHub's answer for
 * its author on this repository; on a public one anybody has `read`, so only writing counts.
 */
export function distrust(pr, permission) {
  if (pr.isCrossRepository !== false) return 'fork';
  return permission === 'admin' || permission === 'write' ? null : 'author';
}

/** What the page shows of a pull request. */
export function describe(pr, permission) {
  const files = (pr.files ?? []).map((file) => file.path);
  const seen = files.filter((file) => !/(^|\/)(test|e2e|docs)\/|\.md$|\.test\.\w+$/.test(file));
  const hosted = hostedFiles(files);
  return {
    number: pr.number,
    title: plain(pr.title).replace(/\s+/g, ' ').trim(),
    summary: summary(pr.body),
    how: steps(pr.body),
    author: pr.author?.login ?? '',
    commit: pr.headRefOid,
    branch: pr.headRefName,
    draft: Boolean(pr.isDraft),
    url: /^https:\/\/github\.com\//.test(pr.url) ? pr.url : '',
    checks: checks(pr.statusCheckRollup),
    distrust: distrust(pr, permission),
    // The preview runs the local app: 'all' of what could be seen is on the hosted site, or 'some' of it.
    hosted: !hosted.length ? null : files.length < FILES_MAX && seen.every((file) => hosted.includes(file)) ? 'all' : 'some',
  };
}

/** Runs `gh` without blocking the page. */
function gh(args) {
  return new Promise((done, failed) => {
    execFile('gh', args, { cwd: REPO, env: repoEnv(), maxBuffer: 32 * 1024 * 1024, timeout: 60000, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return done(stdout);
      const said = plain(stderr).trim();
      failed(new HubError(error.code === 'ENOENT' ? 'gh-missing' : /gh auth login|authentication|HTTP 401/i.test(said) ? 'gh-login' : 'gh', said || error.message));
    });
  });
}

/** GitHub as the hub reads it. A stand-in takes its place in the tests. */
export const github = {
  list: async () => JSON.parse(await gh(['pr', 'list', '--state', 'open', '--limit', '100', '--json', FIELDS])),
  view: async (number) => JSON.parse(await gh(['pr', 'view', String(number), '--json', FIELDS])),
  /** What the author may do in this repository, or null when GitHub does not say: then it is not trusted. */
  async permission(author) {
    if (!author?.login || author.is_bot || !/^[\w-]+$/.test(author.login)) return null;
    try {
      return (await gh(['api', `repos/{owner}/{repo}/collaborators/${author.login}/permission`, '--jq', '.permission'])).trim();
    } catch {
      return null;
    }
  },
};

/** Starts `preview-pr.mjs` for one commit. It says each state on the channel, and ends when that closes. */
export function launchPreview({ number, commit, fork, open = true }) {
  const args = [path.join(HERE, 'preview-pr.mjs'), String(number), '--commit', commit];
  if (fork) args.push('--allow-fork');
  if (!open) args.push('--no-open');
  return spawn(process.execPath, args, { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
}

/** Ends a preview that did not close when asked. */
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

/**
 * The list, and the one preview: what the page asks for, without HTTP. A preview has `patience` to close when asked.
 * While it is being prepared it hears that only once git has returned, and ending git half-way could leave the preview
 * folder broken: there it has `gitPatience`.
 */
export function createHub({ source = github, launch = launchPreview, kill = killTree, patience = 20000, gitPatience = 180000 } = {}) {
  let changes = [];
  let listedAt = null;
  let listError = null;
  let listing = null;
  /** `{ number, title, commit, how, state, url, failure, log }`; `state` is starting…ready, failed or stopping. */
  let current = null;
  /** The process of `current`, while it runs. */
  let running = null;
  /** Set while a start is being checked, so that two clicks cannot both pass. */
  let starting = false;
  let closed = false;

  const refresh = () =>
    (listing ??= (async () => {
      try {
        const list = await source.list();
        const known = new Map();
        const permission = (author) => {
          const login = author?.login ?? '';
          if (!known.has(login)) known.set(login, source.permission(author));
          return known.get(login);
        };
        changes = await Promise.all(list.map(async (pr) => describe(pr, pr.isCrossRepository ? null : await permission(pr.author))));
        listedAt = Date.now();
        listError = null;
      } catch (error) {
        listError = { code: error.code ?? 'gh', detail: error.detail ?? error.message };
      } finally {
        listing = null;
      }
    })());

  /** Asks the running preview to close and waits until it has. */
  async function stop() {
    if (!running) {
      current = null;
      return;
    }
    const { child, gone } = running;
    const wait = (current.stoppedIn ??= current.state) === 'preparing' ? gitPatience : patience;
    current.state = 'stopping';
    current.url = null;
    if (child.connected) child.send({ type: 'stop' }, () => undefined);
    const late = setTimeout(() => kill(child), wait);
    await gone;
    clearTimeout(late);
  }

  function run(change) {
    const preview = { number: change.number, title: change.title, commit: change.commit, how: change.how, state: 'preparing', url: null, failure: null, log: [], since: Date.now() };
    const child = launch({ number: change.number, commit: change.commit, fork: change.distrust === 'fork' });
    current = preview;
    let reason = '';
    const enter = (state) => {
      preview.state = state;
      preview.since = Date.now();
    };
    child.on('message', (message) => {
      if (message?.type !== 'state' || preview.state === 'stopping') return;
      if (message.state === 'failed') reason = String(message.reason);
      else if (message.state === 'ready') {
        if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(message.url)) return;
        preview.url = message.url;
        enter('ready');
      } else if (['installing', 'building', 'starting'].includes(message.state)) enter(message.state);
    });
    const keep = (chunk) => {
      const text = `${preview.log.pop() ?? ''}${chunk}`.replace(/\x1b\[[\d;?]*[A-Za-z]/g, '');
      preview.log.push(...text.split(/\r?\n/).map((line) => line.slice(-2000)));
      preview.log.splice(0, preview.log.length - LOG_LINES);
    };
    child.stdout?.setEncoding('utf8').on('data', keep);
    child.stderr?.setEncoding('utf8').on('data', keep);
    const gone = new Promise((done) => {
      let over = false;
      const end = (why) => {
        if (over) return;
        over = true;
        running = null;
        if (preview.state === 'stopping') current = null;
        else {
          preview.failure = { during: preview.state, reason: plain(reason || why) };
          preview.url = null;
          enter('failed');
        }
        done();
      };
      child.once('error', (error) => end(error.message));
      const ended = (code, signal) => end(signal ? `ended by ${signal}` : `ended with code ${code}`);
      child.once('close', ended);
      // `close` waits for the last of the output, which something left behind could hold open.
      child.once('exit', (code, signal) => setTimeout(ended, 1000, code, signal));
    });
    running = { child, gone };
  }

  return {
    refresh,
    state: () => ({
      changes,
      listedAt,
      listing: Boolean(listing),
      listError,
      current: current && { ...current, log: current.state === 'failed' ? current.log.map(plain).join('\n').trim() : '' },
    }),
    /**
     * Builds and opens one pull request at `commit`, the one the person saw. GitHub is asked again first, so what is
     * trusted, and what was agreed to, is what runs.
     */
    async start({ number, commit, confirmed = false }) {
      if (closed) throw new HubError('closed');
      if (starting || (running && current.state !== 'ready')) throw new HubError('busy');
      starting = true;
      try {
        const pr = await source.view(number);
        if (pr.state !== 'OPEN') throw new HubError('not-open');
        const change = describe(pr, pr.isCrossRepository ? null : await source.permission(pr.author));
        changes = changes.map((known) => (known.number === change.number ? change : known));
        if (change.commit !== commit) throw new HubError('moved');
        if (change.distrust && confirmed !== true) throw new HubError('confirm');
        await stop();
        if (closed) throw new HubError('closed');
        run(change);
      } finally {
        starting = false;
      }
    },
    stop,
    async close() {
      closed = true;
      await stop();
    },
  };
}

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin' };

/** The page and its three commands. Everything but the page itself and `/ping` needs the token the page carries. */
export function createHubServer(hub, { token = randomBytes(32).toString('hex'), page = readFileSync(path.join(HERE, 'preview-hub.html'), 'utf8') } = {}) {
  const server = createServer(async (request, response) => {
    const json = (status, body) => response.writeHead(status, { ...HEADERS, 'content-type': 'application/json' }).end(JSON.stringify(body));
    try {
      // Another name for this address means a site that points its own domain here.
      const host = request.headers.host ?? '';
      const { port } = server.address();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json(403, { code: 'host' });
      const route = `${request.method} ${request.url.split('?')[0]}`;
      if (route === 'GET /ping') return json(200, { app: APP });
      if (route === 'GET /') {
        const nonce = randomBytes(16).toString('base64');
        const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
        return response.writeHead(200, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy }).end(page.replaceAll('{{nonce}}', nonce).replaceAll('{{token}}', token));
      }
      const given = Buffer.from(String(request.headers['x-hub-token'] ?? ''));
      if (given.length !== token.length || !timingSafeEqual(given, Buffer.from(token))) return json(403, { code: 'token' });
      if (route === 'GET /api/state') return json(200, hub.state());
      if (request.method === 'POST' && request.headers.origin !== `http://${host}`) return json(403, { code: 'origin' });
      if (route === 'POST /api/refresh') await hub.refresh();
      else if (route === 'POST /api/stop') await hub.stop();
      else if (route === 'POST /api/start') {
        let text = '';
        for await (const chunk of request) {
          text += chunk;
          if (text.length > 10000) return json(413, { code: 'request' });
        }
        let asked;
        try {
          asked = JSON.parse(text);
        } catch {
          asked = null;
        }
        if (!Number.isSafeInteger(asked?.number) || asked.number < 1 || !/^[0-9a-f]{40}$/.test(asked.commit)) return json(400, { code: 'request' });
        await hub.start(asked);
      } else return json(404, { code: 'request' });
      json(200, hub.state());
    } catch (error) {
      const known = error instanceof HubError;
      json(known ? 409 : 500, { code: known ? error.code : 'internal', detail: error.detail ?? error.message, state: hub.state() });
    }
  });
  return server;
}

/** Whether a hub already answers there. */
async function isHub(port) {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(2000) })).json()).app === APP;
  } catch {
    return false;
  }
}

/** Listens on the first free port of ten, or answers the port of a hub that is already there. */
export async function listen(server, from = PORT, tries = 10) {
  for (let port = from; port < from + tries; port++) {
    const error = await new Promise((done) => {
      server.once('error', done);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', done);
        done(null);
      });
    });
    if (!error) return { port, already: false };
    if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    if (await isHub(port)) return { port, already: true };
  }
  throw new Error(`No free port from ${from} to ${from + tries - 1}.`);
}

export function parseArgs(argv) {
  const options = { open: true, port: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-open') options.open = false;
    else if (argv[i] === '--port') {
      options.port = Number(argv[++i]);
      if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('--port needs a number');
    } else throw new Error(`Unknown argument: ${argv[i]}. Usage: node scripts/preview-hub.mjs [--no-open] [--port <n>]`);
  }
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  const hub = createHub({ launch: (change) => launchPreview({ ...change, open: options.open }) });
  const server = createHubServer(hub);
  const { port, already } = await listen(server, options.port ?? PORT, options.port ? 1 : 10);
  const url = `http://127.0.0.1:${port}/`;
  console.log(already ? `The previews page is already open at ${url}` : `Previews of the open pull requests: ${url}  (this computer only; Ctrl+C stops it)`);
  if (options.open) openBrowser(url);
  if (already) return;
  let ending = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, async () => {
      if (ending) return;
      ending = true;
      console.log('Closing the preview…');
      await hub.close();
      process.exit(0);
    });
  }
  await hub.refresh();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
