import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { copyFixture } from './lib/target.mjs';
import { audit, validate } from './visual-audit.mjs';

const board = { id: 'sample', path: '/', ready: 'main', viewports: [{ width: 500, height: 300 }, { width: 800, height: 500 }], visible: ['#first'], disjoint: [['#first','#second']] };
const fixture = { origin: 'http://127.0.0.1:8000', boards: [board] };

test('requires loopback, unique board IDs and bounded viewport sizes', () => {
  assert.doesNotThrow(() => validate(fixture));
  assert.throws(() => validate({ ...fixture, origin: 'https://example.com' }), /loopback/);
  assert.throws(() => validate({ ...fixture, boards: [{ ...board, path: '//example.com/' }] }), /origin/);
  assert.throws(() => validate({ ...fixture, boards: [board, board] }), /unique/);
  assert.throws(() => validate({ ...fixture, boards: [{ ...board, viewports: [{ width: 1, height: 500 }] }] }), /viewport/);
});

test('detects clipping, overflow, overlap, runtime errors and changed pixels', { timeout: 90000, skip: process.env.E2E_BROWSER === '0' || !findChrome() }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oa-visual-audit-'));
  let broken = false;
  const server = createServer((req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(204).end(); return; }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><style>body{margin:0}main{position:relative;color:white;background:navy;width:${broken ? '1200px' : '100%'}}#first,#second{width:100px;height:35px}#first{background:teal}#second{background:purple;position:absolute;top:${broken ? '10px' : '60px'}}#clip{width:${broken ? '50px' : '200px'};overflow:hidden}</style><main><div id="clip"><div id="first">One</div></div><div id="second">Two</div></main>${broken ? '<script>setTimeout(() => { throw Error("synthetic audit error") }, 5)</script>' : ''}`);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const config = { ...fixture, origin: `http://127.0.0.1:${server.address().port}` };
    const approved = path.join(dir, 'approved');
    const baseline = await audit(config, approved);
    assert.equal(baseline.passed, true, JSON.stringify(baseline));
    const identical = await audit(config, path.join(dir, 'identical'), approved);
    assert.equal(identical.passed, true, JSON.stringify(identical));
    assert.deepEqual(identical.results.map(r => r.pixelComparison.changed), [0,0]);
    broken = true;
    const output = path.join(dir, 'broken');
    const result = await audit(config, output, approved);
    assert.equal(result.passed, false);
    for (const r of result.results) {
      for (const kind of ['clipped','horizontal-overflow','overlap','browser-error','pixels-changed']) {
        assert.ok(r.findings.some(f => f.kind === kind), JSON.stringify(r));
      }
      assert.ok(r.pixelComparison.changed > 0);
      assert.ok((await fs.stat(path.join(output, r.diff))).size > 0);
    }
    assert.equal(JSON.parse(await fs.readFile(path.join(output, 'audit.json'))).passed, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('waits for native Design rendering and checks its desktop and compact layouts', {
  timeout: 90000, skip: process.env.E2E_BROWSER === '0' || !findChrome(),
}, async () => {
  const runtime = await fs.readFile(new URL('../dist/server/support.js', import.meta.url));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oa-visual-design-'));
  const server = createServer((req, res) => {
    if (req.url === '/support.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(runtime);
    } else if (req.url === '/Overview.dc.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sample Design</title><script src="./support.js"></script></head>
<body><x-dc><helmet><style>body{margin:0}main{width:640px;height:240px;box-sizing:border-box;padding:16px;background:white}
button{position:absolute;left:490px;top:24px}</style></helmet>
<main data-audit-ready="{{ ready }}"><h1>Study overview</h1><button id="start">{{ label }}</button></main></x-dc>
<script type="text/x-dc" data-dc-script>
class Component extends DCLogic {
  renderVals() { return { ready: 'rendered', label: 'Start practice' }; }
}
</script></body></html>`);
    } else {
      res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const config = {
      origin: `http://127.0.0.1:${server.address().port}`,
      boards: [{
        id: 'native-design', path: '/Overview.dc.html', ready: 'main[data-audit-ready=rendered]',
        viewports: [{ width: 800, height: 500 }, { width: 390, height: 844 }], visible: ['#start'],
      }],
    };
    const output = path.join(dir, 'run');
    const { results } = await audit(config, output);
    const [desktop, compact] = results;
    assert.deepEqual(desktop.findings, []);
    assert.deepEqual(compact.findings.map(f => f.kind).sort(), ['clipped', 'horizontal-overflow']);
    for (const result of results) assert.ok((await fs.stat(path.join(output, result.screenshot))).size > 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('opens a native Design in the editor and renders a real artboard frame', {
  timeout: 90000, skip: process.env.E2E_BROWSER === '0' || !findChrome(),
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oa-visual-editor-'));
  const root = path.join(dir, 'artifact');
  const assetsDir = new URL('../dist/server/', import.meta.url);
  const server = createTypeServer({
    assetsDir: fileURLToPath(assetsDir), types: ['design'], idleMs: 0, secret: 'test-only',
    lanAddresses: () => [], downloadsDir: dir,
  });
  try {
    copyFixture('design', root);
    await server.listen(0, '127.0.0.1');
    const opened = await server.open({ root, type: 'design' });
    const browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      const iframe = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
      const boardVisible = `${iframe}?.contentDocument?.querySelector('h1')?.textContent === 'Smoke canvas'`;
      const page = await browser.load(new URL('index.html', opened.url).href, {
        ready: boardVisible, ignore: [/favicon\.ico/],
      });
      const bounds = await page.evaluate(`(${iframe}).getBoundingClientRect().toJSON()`);
      assert.ok(bounds.width > 0 && bounds.height > 0, JSON.stringify(bounds));
      assert.deepEqual(page.problems, []);
      assert.ok((await fs.stat(await page.screenshot(path.join(dir, 'editor.png')))).size > 0);
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
