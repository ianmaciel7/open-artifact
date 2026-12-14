import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { findChrome } from './lib/browser.mjs';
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
