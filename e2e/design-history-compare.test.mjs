// Two kept versions of a design side by side, and each version drawn with its own styles, tokens and pictures: the
// artboard's file is the same in every version here, and only the files it loads change.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { History, HISTORY_AGENT, HISTORY_SYSTEM } from '../packages/type-server/src/history.ts';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { buttonNamed, clickOn } from './lib/editor.mjs';

const RED = '#c0392b';
const BLUE = '#1d6fd1';
const GREEN = '#1f8a4c';
const rgb = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

const board = body => `<!doctype html>
<html><head><meta charset="utf-8"><script src="./support.js"></script></head><body><x-dc>
<helmet><link rel="stylesheet" href="ds/acme/styles.css"><style>body{margin:0}</style></helmet>
${body}
</x-dc></body></html>`;
const MAIN = board(`<div id="card" style="width:600px;height:400px;box-sizing:border-box;padding:48px;background:var(--brand);color:#fff;font:40px sans-serif">
<img id="logo" src="assets/logo.svg" alt="" style="width:64px;height:64px"><div>Harbour Tea</div></div>`);
const SECOND = board('<div style="width:600px;height:400px;background:var(--brand)"></div>');
const styles = '@import "tokens.css";\nbody{color:var(--brand)}\n';
const tokens = color => `:root{--brand:${color}}\n`;
const logo = width => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="64"><rect width="100%" height="100%" fill="#fff"/></svg>`;
// A rectangle on the canvas whose colour is only in its css, as the panel writes it.
const canvas = (second, note) => `${JSON.stringify({
  v: 3, title: 'Harbour Tea', launch: { view: 'canvas' }, pages: [],
  boards: { 'Main.dc.html': { x: 0, y: 0, w: 600, h: 400, title: 'Home' }, ...(second ? { 'Second.dc.html': { x: 700, y: 0, w: 600, h: 400, title: 'Menu' } } : {}) },
  order: second ? ['Main.dc.html', 'Second.dc.html'] : ['Main.dc.html'], notes: { box: { x: 0, y: 460, w: 200, h: 80, kind: 'rect', css: { background: note } } }, designSystems: [],
})}\n`;

/** Every file under `root` with its bytes. */
function snapshot(root) {
  const files = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(root, file).replaceAll('\\', '/')] = fs.readFileSync(file).toString('base64');
  }
  return files;
}

test('a design version is drawn from its own files, and two versions show side by side without a write', {
  timeout: 90000, skip: process.env.E2E_BROWSER === '0' || !findChrome(),
}, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-design-compare-')));
  const root = path.join(dir, 'artifact');
  // Three versions an hour apart: red, then the token alone turns blue (and the logo widens), then green with one more artboard.
  const versions = [
    { 'project/canvas.json': canvas(false, RED), 'project/Main.dc.html': MAIN, 'project/ds/acme/styles.css': styles, 'project/ds/acme/tokens.css': tokens(RED), 'project/assets/logo.svg': logo(64) },
    { 'project/ds/acme/tokens.css': tokens(BLUE), 'project/assets/logo.svg': logo(128) },
    { 'project/ds/acme/tokens.css': tokens(GREEN), 'project/canvas.json': canvas(true, GREEN), 'project/Second.dc.html': SECOND },
  ];
  const history = new History(root);
  versions.forEach((files, i) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    history.record(new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)])), i ? HISTORY_AGENT : HISTORY_SYSTEM, {}, new Date(Date.now() - (3 - i) * 3600_000));
  });
  const server = createTypeServer({
    assetsDir: fileURLToPath(new URL('../dist/server/', import.meta.url)),
    types: ['design'], idleMs: 0, secret: 'test-only', lanAddresses: () => [], downloadsDir: dir,
  });
  const shots = screenshots();
  let browser;
  try {
    await server.listen(0, '127.0.0.1');
    const opened = await server.open({ root, type: 'design' });
    browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const page = await browser.load(new URL('index.html', opened.url).href, { ready: buttonNamed('Version history'), ignore: [/favicon\.ico/] });
    /** The colour of the artboard's card in a frame, and how wide its logo is by itself. */
    const look = frame => `(() => {
      const doc = document.querySelector(${JSON.stringify(frame)})?.contentDocument;
      const card = doc?.getElementById('card'), logo = doc?.getElementById('logo');
      return card && logo?.complete && logo.naturalWidth ? getComputedStyle(card).backgroundColor + ' ' + logo.naturalWidth : null;
    })()`;
    const shows = async (frame, color, width) => assert.ok(await page.waitFor(`${look(frame)} === ${JSON.stringify(`${rgb(color)} ${width}`)}`, 10000),
      `${frame} shows ${await page.evaluate(look(frame))}, not ${rgb(color)} ${width}`);
    const mainIn = side => `[data-compare="${side}"] iframe[title^="Main.dc.html"]`;
    const row = text => `[...document.querySelectorAll('aside[aria-label="Version history"] button[aria-expanded]')].find(b => b.textContent.includes(${JSON.stringify(text)}))`;
    const listOpen = `[...document.querySelectorAll('[role="listbox"]')].some(el => el.getClientRects().length > 0)`; // a closed one stays, hidden
    const compareOpen = `document.querySelector('[aria-label="Compare versions"]')`;

    // The artboard is selected, so a Delete that got through to the canvas would show.
    await shows('iframe[data-board="Main.dc.html"]', GREEN, 128);
    await page.evaluate(`document.querySelector('[data-board-title="Main.dc.html"]')?.click()`);
    await clickOn(page, buttonNamed('Version history'));
    assert.ok(await page.waitFor(row('Original') + ' || ' + row('5 changes')), 'the versions are listed');
    const before = snapshot(root);

    // One earlier version alone: its own token and picture, not the current ones.
    await clickOn(page, row('5 changes'), 'the first version');
    await clickOn(page, buttonNamed('Preview'));
    await shows('iframe[title^="Main.dc.html ("]', RED, 64);
    await clickOn(page, buttonNamed('Back to latest'));

    // The current version offers Compare: beside the one before it.
    await clickOn(page, row('Current'), 'the current version');
    await clickOn(page, buttonNamed('Compare'));
    await shows(mainIn('before'), BLUE, 128);
    await shows(mainIn('after'), GREEN, 128);
    const note = side => `[...document.querySelectorAll('[data-compare="${side}"] [role="group"] div')].some(el => el.offsetWidth === 200 && getComputedStyle(el).backgroundColor === `;
    assert.ok(await page.evaluate(`${note('before')}'${rgb(RED)}')`), 'the older rectangle has its own colour');
    assert.ok(await page.evaluate(`${note('after')}'${rgb(GREEN)}')`), 'and the newer one its own');
    const labels = side => `document.querySelector('[data-compare="${side}"]').innerText`;
    assert.match(await page.evaluate(labels('before')), /Before[\s\S]*Version 2 · Today|Before[\s\S]*Version 2 · Yesterday/);
    assert.match(await page.evaluate(labels('after')), /After[\s\S]*Version 3 · [\s\S]*\(current\)/);
    assert.match(await page.evaluate(labels('after')), /Menu\s*Added/, 'an artboard only the newer version has is marked');
    const boxes = () => page.evaluate(`['before', 'after'].map(side => { const r = document.querySelector('[data-compare="' + side + '"] iframe').getBoundingClientRect(), s = document.querySelector('[data-compare="' + side + '"]').getBoundingClientRect(); return { w: r.width, top: s.top, bottom: s.bottom, left: s.left, right: s.right }; })`);
    let [left, right] = await boxes();
    assert.equal(left.w, right.w, 'one scale on both sides');
    assert.ok(left.right <= right.left && left.top === right.top, 'side by side');
    await shots(page, 'compare-wide.png');

    // Another version, from the keyboard: Escape in the open list closes the list only.
    const picker = `document.querySelector('[data-compare="before"] [aria-label="Before version"]')`;
    await page.evaluate(`${picker}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(listOpen), 'Enter opens the list of versions');
    await page.press('Escape');
    assert.ok(await page.waitFor(`!(${listOpen}) && ${compareOpen}`), 'Escape closed the list, not the comparison');
    await page.press('Enter');
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="option"]')].filter(el => el.getClientRects().length).length === 2`), 'Before offers the versions older than After');
    await page.press('ArrowDown');
    await page.press('Enter');
    await shows(mainIn('before'), RED, 64);
    await shows(mainIn('after'), GREEN, 128);

    // The canvas under it takes no keys, and a pan moves both sides.
    await page.evaluate(`document.querySelector('[data-compare="after"] [role="group"]').focus()`);
    const lefts = () => page.evaluate(`['before', 'after'].map(side => document.querySelector('[data-compare="' + side + '"] iframe').getBoundingClientRect().left - document.querySelector('[data-compare="' + side + '"]').getBoundingClientRect().left)`);
    const was = await lefts();
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(`document.querySelector('[data-compare="before"] iframe').getBoundingClientRect().left < ${was[0]}`), 'an arrow key pans');
    const now = await lefts();
    assert.equal(Math.round(now[0] - was[0]), Math.round(now[1] - was[1]), 'both sides move together');
    await page.press('Delete');
    await page.press('z', { ctrl: true });

    // Narrow: one above the other.
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 480, height: 800, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelector('[data-compare="before"]').getBoundingClientRect().bottom <= document.querySelector('[data-compare="after"]').getBoundingClientRect().top`), 'stacked when narrow');
    [left, right] = await boxes();
    assert.ok(left.right - left.left > 400, `each side has the window's width: ${left.right - left.left}`);
    await shots(page, 'compare-narrow.png');
    await page.cdp('Emulation.clearDeviceMetricsOverride');

    await page.press('Escape');
    assert.ok(await page.waitFor(`!${compareOpen}`), 'Escape goes back to the design');
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.deepEqual(snapshot(root), before, 'nothing was written: not the design, not its history');
    await shows('iframe[data-board="Main.dc.html"]', GREEN, 128);

    // The newest version still grows while its author writes: the comparison follows it, a style on its own included.
    const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
    write('project/ds/acme/tokens.css', tokens(RED));
    assert.ok(await page.waitFor(`document.querySelectorAll('aside[aria-label="Version history"] button[aria-expanded]').length === 4`, 10000), 'a new version is listed');
    await clickOn(page, row('Current'), 'the new version');
    await clickOn(page, buttonNamed('Compare'));
    await shows(mainIn('before'), GREEN, 128);
    await shows(mainIn('after'), RED, 128);
    write('project/ds/acme/tokens.css', tokens(BLUE));
    await shows(mainIn('after'), BLUE, 128);
    await shows(mainIn('before'), GREEN, 128);
    assert.match(await page.evaluate(labels('after')), /Version 4 · /, 'still the same version');
    assert.deepEqual(page.problems, []);
  } finally {
    await browser?.close();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
