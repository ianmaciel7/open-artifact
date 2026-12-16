import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { copyFixture } from './lib/target.mjs';

test('Design HTML notes run only on demand and persist explicitly applied state', {
  timeout: 45000, skip: process.env.E2E_BROWSER === '0' || !findChrome(),
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oa-design-embed-'));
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
    canvas.notes ??= {};
    canvas.notes.sample = { x: 40, y: 40, w: 360, h: 160, kind: 'html',
      html: '<p>Example</p><script>boardEmbed.save({example: (boardEmbed.load()?.example ?? 0) + 1});</script>' };
    await fs.writeFile(indexFile, JSON.stringify(canvas));
    await server.listen(0, '127.0.0.1');
    const opened = await server.open({ root, type: 'design' });
    browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const note = `document.querySelector('[data-note="sample"] button')`;
    const preview = `document.querySelector('iframe[title="Isolated HTML preview"]')`;
    const button = label => `[...document.querySelectorAll('dialog:modal button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
    const page = await browser.load(new URL('index.html', opened.url).href, { ready: note, ignore: [/favicon\.ico/] });
    assert.equal(await page.evaluate(`Boolean(${preview})`), false);
    await page.evaluate(`${note}.click()`);
    assert.ok(await page.waitFor(`Boolean(${button('Run preview')})`));
    assert.equal(await page.evaluate(`Boolean(${preview})`), false);
    await page.evaluate(`${button('Run preview')}.click()`);
    assert.ok(await page.waitFor(`${preview}?.getAttribute('sandbox') === 'allow-scripts'`));
    assert.equal(await page.evaluate(`${preview}.getAttribute('referrerpolicy')`), 'no-referrer');
    assert.equal(await page.evaluate(`${preview}.contentDocument === null`), true);
    assert.ok(await page.waitFor(`${button('Apply changes')}?.disabled === false`));
    assert.equal(JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState, undefined);
    await page.evaluate(`${button('Apply changes')}.click()`);
    await page.evaluate(`${button('Enter preview')}.click()`);
    await page.press('Escape');
    assert.ok(await page.waitFor(`!${preview} && Boolean(${button('Run preview')})`), 'Escape leaves the sandbox before closing the dialog');
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('dialog:modal')`));
    for (let i = 0; i < 20 && !JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState; i++)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState, '{"example":1}');
    const reloaded = await browser.load(new URL("index.html", opened.url).href, { ready: note, ignore: [/favicon\.ico/] });
    assert.equal(await reloaded.evaluate(`Boolean(${preview})`), false);
    await reloaded.evaluate(`${note}.click()`);
    assert.ok(await reloaded.waitFor(`Boolean(${button('Run preview')})`));
    await reloaded.evaluate(`${button('Run preview')}.click()`);
    assert.ok(await reloaded.waitFor(`${button('Apply changes')}?.disabled === false`), 'reopened preview reads saved state and stages its next value');
    await reloaded.evaluate(`${button('Apply changes')}.click()`);
    for (let i = 0; i < 20 && JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState !== '{"example":2}'; i++)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState, '{"example":2}');
  } finally {
    await browser?.close();
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
