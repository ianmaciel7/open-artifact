import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { copyFixture } from './lib/target.mjs';

test('Escape dismisses a native artboard dialog before stopping Play', {
  timeout: 45000, skip: process.env.E2E_BROWSER === '0' || !findChrome(),
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oa-design-dialog-'));
  const root = path.join(dir, 'artifact');
  const server = createTypeServer({
    assetsDir: fileURLToPath(new URL('../dist/server/', import.meta.url)),
    types: ['design'], idleMs: 0, secret: 'test-only', lanAddresses: () => [], downloadsDir: dir,
  });
  let browser;
  try {
    copyFixture('design', root);
    const indexFile = path.join(root, 'project/canvas.json');
    const canvas = JSON.parse(await fs.readFile(indexFile, 'utf8'));
    canvas.boards['Main.dc.html'].is_interactive = true;
    await fs.writeFile(indexFile, JSON.stringify(canvas));
    await fs.writeFile(path.join(root, 'project/Main.dc.html'), `<!doctype html>
<html><head><script src="./support.js"></script></head><body><x-dc>
<button id="outside">Start</button>
<dialog id="example" aria-label="An example"><button autofocus>Inside</button></dialog>
</x-dc></body></html>`);
    await server.listen(0, '127.0.0.1');
    const opened = await server.open({ root, type: 'design' });
    browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const frame = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument`;
    const play = `document.querySelector('[data-board-title="Main.dc.html"] [data-board-action="play"]')`;
    const playing = `/^(Edit|Stop)$/.test(${play}?.textContent.trim())`;
    const page = await browser.load(new URL('index.html', opened.url).href, { ready: `${frame}?.getElementById('example') && ${play}`, ignore: [/favicon\.ico/] });
    await page.evaluate(`${play}.click()`);
    const row = `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === 'Play on canvas')`;
    assert.ok(await page.waitFor(row), 'the Play menu is open');
    await page.evaluate(`${row}.click()`);
    assert.ok(await page.waitFor(playing), 'the artboard is playing');
    await page.evaluate(`(() => { const doc = ${frame}; doc.getElementById('outside').focus(); doc.getElementById('example').showModal(); })()`);
    assert.ok(await page.waitFor(`${frame}?.querySelector('dialog:modal')?.contains(${frame}.activeElement)`), 'focus is in the native modal');
    await page.press('Escape');
    assert.ok(await page.waitFor(`${frame}?.getElementById('example')?.open === false && (${playing})`, 2500), 'only the dialog should close');
    await page.evaluate(`${frame}.getElementById('outside').focus()`);
    await page.press('Escape');
    assert.ok(await page.waitFor(`!(${playing})`), 'a second Escape stops Play');
    assert.deepEqual(page.problems, []);
  } finally {
    await browser?.close();
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
