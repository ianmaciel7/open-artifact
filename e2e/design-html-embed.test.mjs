import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { copyFixture, repoRoot } from './lib/target.mjs';
import { buttonNamed, clickOn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';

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
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQrDwKAAIeAWAo14T4AAAAAElFTkSuQmCC';
    await page.evaluate(`(async () => {
      const input = document.querySelector('dialog:modal input[type=file]');
      const transfer = new DataTransfer();
      const blob = await (await fetch(${JSON.stringify(png)})).blob();
      transfer.items.add(new File([blob], 'fixture.png', { type: 'image/png' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    assert.ok(await page.waitFor(`${button('Apply changes')}?.disabled === false`), 'valid PNG staged');
    assert.equal(JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlPoster, undefined);
    await page.evaluate(`${button('Apply changes')}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-note="sample"] img')?.naturalWidth === 1`), 'canvas only displays the static image');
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
    assert.equal(JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlPoster, png);
    assert.ok(await reloaded.waitFor(`document.querySelector('[data-note="sample"] img')?.naturalWidth === 1`));
    await reloaded.evaluate(`${note}.click()`);
    assert.ok(await reloaded.waitFor(`Boolean(${button('Run preview')})`));
    await reloaded.evaluate(`${button('Run preview')}.click()`);
    assert.ok(await reloaded.waitFor(`${button('Apply changes')}?.disabled === false`), 'reopened preview reads saved state and stages its next value');
    await reloaded.evaluate(`${button('Apply changes')}.click()`);
    for (let i = 0; i < 20 && JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState !== '{"example":2}'; i++)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(JSON.parse(await fs.readFile(indexFile, 'utf8')).notes.sample.htmlState, '{"example":2}');
    await assertFigmaPageExport(browser, dir, root, png);
  } finally {
    await browser?.close();
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});


async function assertFigmaPageExport(browser, dir, root, png) {
  const home = path.join(dir, 'home');
  const downloads = path.join(home, 'Downloads');
  await fs.mkdir(downloads, { recursive: true });
  const env = {
    ...process.env, HOME: home, OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_PORT: '0',
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(home, 'type-server'),
    OPEN_ARTIFACTS_BUILTIN_TYPES: path.join(repoRoot, 'artifact-types'),
    OPEN_ARTIFACTS_SHELL_DIR: path.join(repoRoot, 'dist/daemon/shell'), OPEN_ARTIFACTS_DOWNLOADS: 'folder',
  };
  const main = path.join(repoRoot, 'packages/daemon/src/bin/open-artifacts.ts');
  const cli = (...args) => promisify(execFile)(process.execPath, [main, ...args], { cwd: repoRoot, env, timeout: 30000 });
  try {
    const { stdout } = await cli('artifact', JSON.stringify({
      action: 'publish', type_url: 'open-artifacts://type/design', folder: root, title: 'Design embed export',
    }), '--workspace', dir);
    await browser.downloadsTo(downloads);
    const page = await browser.load(JSON.parse(stdout).view_url, { ready: "document.querySelector('[data-note=sample] img')" });
    await clickOn(page, buttonNamed('Share'));
    const localCard = "document.querySelector('[data-share-card-toggle=local]')";
    assert.ok(await page.waitFor(localCard));
    await clickOn(page, localCard);
    await clickOn(page, buttonNamed('Export'));
    const row = `document.querySelector('[data-export-row="HTML · All artboards on this page for Figma"]:not(:disabled)')`;
    assert.ok(await page.waitFor(row));
    await page.evaluate(`(${row}).scrollIntoView({ block: 'center' })`);
    await clickOn(page, row);
    let file;
    assert.ok(await until(async () => (file = (await fs.readdir(downloads)).find(f => f.endsWith('.figma.html'))), 15000));
    const artifact = path.join(downloads, file);
    const exported = await fs.readFile(artifact, 'utf8');
    assert.ok(exported.includes(png), 'download includes the explicitly staged PNG');
    assert.doesNotMatch(exported, /boardEmbed|\{"example":2\}|<iframe|<script/i);
    const capture = await browser.load(pathToFileURL(artifact).href, {
      ready: "document.querySelector('[data-html-embed-placeholder] img')?.naturalWidth === 1",
    });
    assert.equal(await capture.evaluate("document.querySelectorAll('iframe').length"), 0);
    await capture.close();
  } finally { await cli('daemon', 'stop'); }
}
