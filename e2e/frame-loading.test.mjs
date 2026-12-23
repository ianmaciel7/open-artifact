// End-to-end test, in Chrome, of what the page area says while a page is on its way (#262). The frame's inner shell
// (shell.html, shell.css, shell.ts) is bundled here from source inside a page that listens as the Shell does; the
// artifact's own page is on another origin, whose answer the test holds back. Only Chrome is needed, and nothing built.
//
// The Shell lifts its cover at the inner shell's first report, which comes before the page: from then the inner shell
// says the page is loading, until the page is ready or the problem card is up, and again while a slow reload runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { build } from 'esbuild';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { browserOff, repoRoot } from './lib/target.mjs';

const T = { timeout: 60000 };
const WAIT = 10000;
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;
const shots = screenshots();
const client = path.join(repoRoot, 'packages/server-sdk/src/frame/client');

/** A server on this computer; `answer(pathname)` is `[type, body]`, or undefined for a 404. */
async function serve(answer) {
  const server = http.createServer(async (req, res) => {
    const out = await answer(new URL(req.url, 'http://localhost').pathname);
    if (!out) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': out[0], 'cache-control': 'no-store' }).end(out[1]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

describe('the page area while a page loads', { skip }, () => {
  const ctx = { readyTimeoutS: 60 };
  /** Holds the artifact's page back until `ctx.release()`. */
  const hold = () => { ctx.held = new Promise(resolve => { ctx.release = resolve; }); };
  const inShell = expression => ctx.page.evaluate(`(() => { const doc = document.querySelector('iframe').contentDocument; return ${expression}; })()`);
  const NOTE = "(() => { const el = doc.getElementById('page-loading'); return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' && el.getAttribute('role') === 'status' && el.textContent; })()";
  const open = async () => { ctx.page = await ctx.browser.load(`${ctx.shell.origin}/`, { ready: 'window.reports > 0', settle: 0 }); };
  const until = async (expression, what) => {
    const end = Date.now() + WAIT;
    while (!(await inShell(expression).catch(() => false))) {
      assert.ok(Date.now() < end, what);
      await new Promise(r => setTimeout(r, 25));
    }
  };

  before(async () => {
    const { outputFiles } = await build({ entryPoints: [path.join(client, 'shell.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', logLevel: 'silent' });
    const read = name => fs.readFileSync(path.join(client, name), 'utf8');
    ctx.content = await serve(async pathname => {
      if (!pathname.startsWith('/_f/')) return undefined;
      await ctx.held;
      return ['text/html', '<!doctype html><title>Page</title><h1>The page</h1><script>addEventListener("load", () => parent.postMessage({ __frame_ready: true }, "*"))</script>'];
    });
    ctx.shell = await serve(pathname => ({
      '/': ['text/html', `<!doctype html><title>Shell</title><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><script>
        window.reports = 0;
        addEventListener('message', (e) => { if (e.data && e.data.openArtifacts === 'chrome_report') window.reports++; });
      </script><iframe src="/page/?open_artifacts_shell=${encodeURIComponent(ctx.shell.origin)}"></iframe>`],
      '/page/': ['text/html; charset=utf-8', read('shell.html')],
      '/page/shell.css': ['text/css', read('shell.css')],
      '/page/shell.js': ['text/javascript', outputFiles[0].text],
      '/page/comments.css': ['text/css', ''],
      '/page/comments.js': ['text/javascript', ''],
      '/page/api/frame/session': ['application/json', JSON.stringify({
        id: 'a1', key: 'page', title: 'Page', ver: 'v1', brokerGen: 1, contract: 1, contentOrigin: ctx.content.origin, outerOrigins: [ctx.shell.origin],
        grants: [], configs: {}, stubs: {}, flags: {}, events: false, readyTimeoutS: ctx.readyTimeoutS,
      })],
    })[pathname]);
    ctx.browser = await launch({ width: 800, height: 600 });
  }, T);
  beforeEach(async () => {
    await ctx.page?.close();
    ctx.page = null;
    ctx.readyTimeoutS = 60;
    ctx.release?.();
    hold();
  });
  after(async () => {
    ctx.release?.();
    await ctx.browser?.close();
    await ctx.shell?.close();
    await ctx.content?.close();
  });

  it('says the page is loading after the report that lifts the Shell’s cover, until the page is ready', T, async () => {
    // Loaded once the inner shell has reported: what lifts the Shell's cover.
    await open();
    await until(NOTE, 'the page area says it is loading');
    assert.equal(await inShell(NOTE), 'Loading the page…');
    assert.equal(await inShell("doc.documentElement.dataset.openArtifactsShell ?? 'waiting'"), 'waiting', 'the page has not come: the report came first');
    assert.equal(await inShell("getComputedStyle(doc.getElementById('page-loading')).pointerEvents"), 'none');
    await shots(ctx.page, 'frame-loading.png');
    ctx.release();
    await until(`doc.documentElement.dataset.openArtifactsShell === 'revealed' && !${NOTE}`, 'the notice goes when the page is ready');
  });

  it('gives way to the problem card of a page that never starts', T, async () => {
    ctx.readyTimeoutS = 5;
    await open();
    await until(NOTE, 'the page area says it is loading');
    await until(`!doc.getElementById('problem').hidden && !${NOTE}`, 'the problem card takes its place');
    // Its Reload starts over, and says so again.
    await inShell("doc.getElementById('problemReload').click()");
    await until(`doc.getElementById('problem').hidden && ${NOTE}`, 'the notice is back while the page is loaded again');
    ctx.release();
    await until(`doc.documentElement.dataset.openArtifactsShell === 'revealed' && !${NOTE}`, 'the notice goes when the page is ready');
  });
});
