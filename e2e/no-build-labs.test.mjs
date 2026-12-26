// The two no-build labs (`test-artifacts/page/no-build-lab` and `no-build-libs`, #114) in a real Chrome, served from a
// local server under a Content-Security-Policy without `unsafe-eval`, as a hosted page gets. No daemon, no artifact type.
//
// What only a browser can show, and what was wrong before this suite existed:
//   - no demo FAILs, with motion on and with reduced motion (the Web Animations demo read `playbackRate` before the
//     animation was ready; the Motion demo read the panel's offset before Motion had written it, at 0 ms);
//   - a narrow screen gets no sideways scroll;
//   - a demo run again changes what the page publishes (`globalThis.noBuildLab` / `noBuildLibs`, `data-lab-done`), and a
//     run under way publishes nothing;
//   - the OKLCH demo fails when a swatch is not the oklch() colour asked for.
// A demo may be BLOCKED here (no GPU on a build machine): that is a result, not a failure.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff } from './lib/target.mjs';

const T = { timeout: 120000 };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-artifacts', 'page');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'";
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;

const LAB = { dir: 'no-build-lab', done: "document.documentElement.dataset.labDone === 'true'", results: 'globalThis.noBuildLab?.results' };
const LIBS = { dir: 'no-build-libs', done: "document.body.dataset.labDone === 'true'", results: 'globalThis.noBuildLibs' };

describe('the no-build labs in a real browser', { skip }, () => {
  const ctx = {};

  before(async () => {
    ctx.server = http.createServer((req, res) => {
      const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://lab').pathname));
      if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP });
      res.end(fs.readFileSync(file));
    });
    await new Promise(resolve => ctx.server.listen(0, '127.0.0.1', resolve));
    ctx.url = `http://127.0.0.1:${ctx.server.address().port}`;
    ctx.browser = await launch({ width: 960, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.server?.closeAllConnections?.();
    ctx.server?.close();
  });

  const open = lab => ctx.browser.load(`${ctx.url}/${lab.dir}/index.html`, { ready: lab.done, ignore: [/favicon/] });
  const statuses = async (page, lab) => JSON.parse(await page.evaluate(`JSON.stringify(Object.fromEntries(Object.entries(${lab.results} ?? {}).map(([id, r]) => [id, r.status + ': ' + r.detail])))`));
  const failed = results => Object.entries(results).filter(([, text]) => text.startsWith('FAIL'));
  const motion = (page, value) => page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  /** Presses a button of the page and waits for the run it starts to end. */
  async function runAgain(page, lab, selector) {
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    assert.ok(await page.waitFor(lab.done, 30000), `${lab.dir}: the run started by ${selector} did not end`);
  }

  for (const lab of [LAB, LIBS]) {
    it(`${lab.dir}: no demo fails, with motion on and with reduced motion`, T, async () => {
      const page = await open(lab);
      try {
        const demos = await page.evaluate("document.querySelectorAll('[data-demo]').length");
        for (const value of ['no-preference', 'reduce']) {
          await motion(page, value);
          await runAgain(page, lab, '[data-run-all]');
          const results = await statuses(page, lab);
          assert.equal(Object.keys(results).length, demos, `${value}: a demo has no result`);
          assert.deepEqual(failed(results), [], `${value}: ${JSON.stringify(results, null, 2)}`);
          assert.ok(Object.values(results).some(text => text.startsWith('PASS')), `${value}: nothing passed`);
        }
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it(`${lab.dir}: a narrow screen gets no sideways scroll`, T, async () => {
      const page = await open(lab);
      try {
        for (const width of [320, 390]) {
          await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
          await runAgain(page, lab, '[data-run-all]');
          const [scroll, client] = JSON.parse(await page.evaluate('JSON.stringify([document.documentElement.scrollWidth, document.documentElement.clientWidth])'));
          assert.ok(scroll <= client, `${width} px wide: the page is ${scroll} px wide in a ${client} px window`);
        }
      } finally {
        await page.close();
      }
    });
  }

  it('no-build-lab: a run under way publishes nothing, and takes no second run', T, async () => {
    const page = await open(LAB);
    try {
      // Read in the same task as the click: the run has started and cannot have ended.
      const during = JSON.parse(await page.evaluate(`(() => {
        document.querySelector('[data-run-all]').click();
        document.querySelector('[data-demo="oklch"] [data-run]').click();
        return JSON.stringify({
          done: document.documentElement.dataset.labDone,
          published: 'noBuildLab' in globalThis,
          rows: [...document.querySelectorAll('[data-matrix] tr td:nth-child(3)')].map(td => td.textContent),
          disabled: [...document.querySelectorAll('[data-run], [data-run-all]')].every(b => b.getAttribute('aria-disabled') === 'true'),
        });
      })()`));
      assert.equal(during.done, 'false');
      assert.equal(during.published, false, 'the last run was still published');
      assert.ok(during.rows.every(text => text === 'NOT RUN' || text === 'RUNNING'), `rows during a run: ${during.rows}`);
      assert.ok(during.disabled, 'the run buttons do not say they are unavailable');
      assert.ok(await page.waitFor(LAB.done, 30000));
      assert.deepEqual(failed(await statuses(page, LAB)), []);
      assert.equal(await page.evaluate("document.querySelector('[aria-disabled]')"), null);
    } finally {
      await page.close();
    }
  });

  it('no-build-lab: the OKLCH demo fails on a swatch that is not the colour asked for, and what is published follows', T, async () => {
    const page = await open(LAB);
    try {
      assert.match((await statuses(page, LAB)).oklch, /^PASS/);
      // What a browser that kept the hex fallback would compute.
      await page.evaluate("document.querySelector('[data-swatches] span:nth-child(3)').style.background = 'rgb(124, 91, 189)'");
      await runAgain(page, LAB, '[data-demo="oklch"] [data-run]');
      assert.match((await statuses(page, LAB)).oklch, /^FAIL: swatch 3 computed as rgb\(124, 91, 189\)/);
      assert.equal(await page.evaluate(`document.querySelectorAll('[data-matrix] tr')[[...document.querySelectorAll('[data-demo]')].findIndex(s => s.dataset.demo === 'oklch')].children[2].textContent`), 'FAIL');
      await page.evaluate("document.querySelector('[data-swatches] span:nth-child(3)').style.background = ''");
      await runAgain(page, LAB, '[data-demo="oklch"] [data-run]');
      assert.match((await statuses(page, LAB)).oklch, /^PASS/);
    } finally {
      await page.close();
    }
  });

  it('no-build-libs: a library that is gone is BLOCKED in what is published, and PASS again once it is back', T, async () => {
    const page = await open(LIBS);
    try {
      assert.match((await statuses(page, LIBS))['d3-bars'], /^PASS/);
      await page.evaluate('(globalThis.keptD3 = globalThis.d3, delete globalThis.d3)');
      await runAgain(page, LIBS, '[data-demo="d3-bars"] [data-run]');
      const without = await statuses(page, LIBS);
      assert.match(without['d3-bars'], /^BLOCKED/);
      assert.match(without['motion-panel'], /^PASS/, 'the other demo kept its result');
      assert.equal(await page.evaluate(`document.querySelector('[data-demo="d3-bars"] [data-status]').value`), 'BLOCKED');
      await page.evaluate('(globalThis.d3 = globalThis.keptD3, true)');
      await runAgain(page, LIBS, '[data-run-all]');
      assert.deepEqual(Object.values(await statuses(page, LIBS)).map(text => text.slice(0, 4)), ['PASS', 'PASS']);
    } finally {
      await page.close();
    }
  });
});
