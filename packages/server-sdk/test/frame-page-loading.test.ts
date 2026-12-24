/**
 * What the page area says while a page is on its way (#262), in Chrome: "Loading the page…" from the inner shell's
 * first report, which lifts the Shell's cover before the page is there, until the page is ready or the problem card is
 * up, and again while a Reload runs, also one that starts over after the session itself failed. Needs a Chrome: skipped
 * without on a person's computer, failed without in CI, so it cannot go quiet there. Cloudflare's Workers Builds also sets
 * `CI` but has no browser, so it is skipped there: a release needs GitHub's runs of the same commit, which do run it.
 *
 * The inner shell (shell.html, shell.css, shell.ts) is served from source inside a page that listens as the Shell does;
 * the artifact's own page is on another origin, whose answer the test holds back.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { findChrome, snapshotPageAndRead } from '../src/snapshot.ts';

const CHROME = findChrome();
const SKIP = CHROME || (process.env.CI && !process.env.WORKERS_CI) ? false : 'no Chrome, Chromium or Edge on this computer';
const client = (name: string): string => readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', name), 'utf8');

type Answer = [type: string, body: string] | number;

/** A server on this computer; `answer(pathname)` is what to send, or a status alone. */
async function serve(answer: (pathname: string) => Answer | Promise<Answer>): Promise<{ origin: string; server: Server }> {
  const server = createServer((req, res) => {
    void (async () => {
      const out = await answer(new URL(req.url!, 'http://localhost').pathname);
      if (typeof out === 'number') res.writeHead(out).end();
      else res.writeHead(200, { 'content-type': out[0], 'cache-control': 'no-store' }).end(out[1]);
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

/**
 * What a scenario has in the page: `look()` is the page area now (the note's text or null, the problem card's or null,
 * the shell's state), `until` waits for one, `press` clicks Reload, `tell` calls the test's server.
 */
const HELPERS = `
  const frame = document.createElement('iframe');
  frame.src = '/page/?open_artifacts_shell=' + encodeURIComponent(location.origin);
  document.body.append(frame);
  const look = () => {
    const doc = frame.contentDocument;
    // Between two documents the frame has none, or one with no root yet: nothing is shown then.
    if (!doc || !doc.documentElement) return { note: null, problem: null, state: null, reports: window.reports };
    const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
    const text = (id, of = id) => (shown(doc.getElementById(id)) ? doc.getElementById(of).textContent : null);
    return { note: text('page-loading'), problem: text('problem', 'problemTitle'), state: doc.documentElement.dataset.openArtifactsShell ?? null, reports: window.reports };
  };
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const until = async (what, holds) => {
    for (const end = Date.now() + 7000; ; await sleep(20)) {
      const now = look();
      if (holds(now)) return now;
      if (Date.now() > end) throw new Error('timed out waiting for ' + what + ': ' + JSON.stringify(now));
    }
  };
  const press = () => frame.contentDocument.getElementById('problemReload').click();
  const tell = (what) => fetch('/' + what);
`;
const LOADING = { note: 'Loading the page…', problem: null, state: null };
const REVEALED = { note: null, problem: null, state: 'revealed' };

describe('the page area while a page loads', { skip: SKIP }, () => {
  const now = { readyTimeoutS: 60, sessionFails: false, sessions: 0, held: Promise.resolve(), release: (): void => undefined };
  let content: Awaited<ReturnType<typeof serve>>;
  let shell: Awaited<ReturnType<typeof serve>>;

  before(async () => {
    content = await serve(async (path) => {
      if (!path.startsWith('/_f/')) return 404;
      await now.held;
      return ['text/html', '<!doctype html><title>Page</title><h1>The page</h1><script>addEventListener("load", () => parent.postMessage({ __frame_ready: true }, "*"))</script>'];
    });
    const files: Record<string, Answer> = {
      '/': ['text/html', `<!doctype html><title>Shell</title><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><p>Shell</p><script>
        window.reports = 0;
        addEventListener('message', (e) => { if (e.data && e.data.openArtifacts === 'chrome_report') window.reports++; });
      </script>`],
      '/page/': ['text/html; charset=utf-8', client('shell.html')],
      '/page/shell.css': ['text/css', client('shell.css')],
      '/page/shell.js': ['text/javascript', stripTypeScriptTypes(client('shell.ts'))],
      '/page/comments.css': ['text/css', ''],
      '/page/comments.js': ['text/javascript', ''],
    };
    shell = await serve((path) => {
      if (path === '/release') now.release();
      if (path === '/recover') now.sessionFails = false;
      if (path === '/release' || path === '/recover') return 204;
      if (path !== '/page/api/frame/session') return files[path] ?? 404;
      now.sessions++;
      if (now.sessionFails) return 503;
      return ['application/json', JSON.stringify({
        id: 'a1', key: 'page', title: 'Page', ver: 'v1', brokerGen: 1, contract: 1, contentOrigin: content.origin, outerOrigins: [shell.origin],
        grants: [], configs: {}, stubs: {}, flags: {}, events: false, readyTimeoutS: now.readyTimeoutS,
      })];
    });
  });
  beforeEach(() => {
    Object.assign(now, { readyTimeoutS: 60, sessionFails: false, sessions: 0 });
    now.held = new Promise((resolve) => (now.release = resolve));
  });
  after(() => {
    now.release();
    for (const each of [content, shell]) {
      each?.server.closeAllConnections();
      each?.server.close();
    }
  });

  /** Runs `scenario` (the body of an async function, with {@link HELPERS}) in the page, and gives what it returned. */
  async function run(scenario: string): Promise<Record<string, Record<string, unknown>>> {
    const read = `(async () => { ${HELPERS} ${scenario} })().catch((error) => ({ error: String(error) }))`;
    const out = (await snapshotPageAndRead(CHROME!, { url: `${shell.origin}/`, width: 800, height: 600, settleMs: 0, read })).read as Record<string, Record<string, unknown>>;
    assert.ok(out, 'the scenario ended in time');
    assert.equal(out.error, undefined);
    return out;
  }

  it('says the page is loading after the report that lifts the Shell’s cover, until the page is ready', async () => {
    const seen = await run(`
      const loading = await until('the note', (now) => now.note && now.reports > 0);
      await tell('release');
      return { loading, ready: await until('the page', (now) => now.state === 'revealed') };
    `);
    assert.partialDeepStrictEqual(seen, { loading: LOADING, ready: REVEALED });
  });

  it('gives way to the problem card of a page that never starts, and comes back for its Reload', async () => {
    now.readyTimeoutS = 5;
    const seen = await run(`
      const problem = await until('the card', (now) => now.problem);
      press();
      const again = await until('the note', (now) => now.note);
      await tell('release');
      return { problem, again, ready: await until('the page', (now) => now.state === 'revealed') };
    `);
    assert.partialDeepStrictEqual(seen, { problem: { note: null, problem: 'This page did not start', state: 'problem' }, again: LOADING, ready: REVEALED });
  });

  it('after a failed session, Reload asks again: the problem card while it still fails, the page once it answers', async () => {
    now.sessionFails = true;
    const failed = { note: null, problem: 'This artifact cannot open', state: 'problem' };
    const seen = await run(`
      const first = await until('the card', (now) => now.problem);
      press();
      const pressed = look();
      const second = await until('the card again', (now) => now.problem);
      await sleep(600);
      const later = look();
      await tell('recover');
      press();
      const loading = await until('the note', (now) => now.note && now.reports > 0);
      await tell('release');
      return { first, pressed, second, later, loading, ready: await until('the page', (now) => now.state === 'revealed') };
    `);
    assert.partialDeepStrictEqual(seen, { first: failed, pressed: { problem: null }, second: failed, later: failed, loading: LOADING, ready: REVEALED });
    assert.equal(now.sessions, 3, 'one request for each try');
  });
});
