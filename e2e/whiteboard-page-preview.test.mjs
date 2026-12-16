// The page picker is enabled only in an explicitly opted-in preview build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const skip = process.env.VITE_WHITEBOARD_PAGE_PREVIEW !== '1' || browserOff || !findChrome() || skipFor('whiteboard');
test('experimental Whiteboard picker switches the real canvas without exposing write tools', { skip, timeout: 90000 }, async () => {
  const { dir } = install(typePath('whiteboard'));
  const home = tmpDir('page-preview-home');
  const run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('page-preview-server') });
  const root = tmpDir('page-preview-board');
  let browser;
  function record(file, value) {
    const where = path.join(root, 'db', file + '.json');
    fs.mkdirSync(path.dirname(where), { recursive: true });
    fs.writeFileSync(where, JSON.stringify(value));
  }
  try {
    record('board/meta', { v: 1, title: 'Two pages', order: ['legacy', 'review'] });
    record('board/pages', { v: 1, pages: [{ id: 'review', title: 'Review' }, { id: 'page-1', title: 'Page 1' }] });
    record('elements/legacy', { type: 'note', x: 0, y: 0, text: 'Legacy element' });
    record('elements/review', { type: 'note', x: 0, y: 0, text: 'Review element', pageId: 'review' });
    const { url } = await run.json(['open', root, '--type', 'whiteboard', '--json']);
    browser = await launch({ width: 1000, height: 700 });
    const downloads = tmpDir('browser-downloads');
    await browser.downloadsTo(downloads);
    const regular = await browser.load(url, { ready: "document.querySelector('#wb-legacy')" });
    assert.equal(await regular.evaluate("!!document.querySelector('#wb-review') && !document.querySelector('select')"), true);
    await regular.close();
    const entry = new URL(url);
    entry.searchParams.set('open_artifacts_page_preview', '1');
    entry.searchParams.set('open_artifacts_page', 'unknown');
    const preview = await browser.load(entry.href, { ready: "document.querySelector('select option[value=review]') && document.querySelector('#wb-legacy')" });
    assert.equal(await preview.evaluate("document.querySelector('select').value"), 'page-1', 'unknown fallback is independent of order');
    assert.equal(await preview.evaluate("!document.querySelector('#wb-review') && !document.querySelector('[aria-label=\"Board tools\"]')"), true);
    await preview.evaluate("const select = document.querySelector('select'); select.value = 'review'; select.dispatchEvent(new Event('change', { bubbles: true }));");
    assert.ok(await preview.waitFor("document.querySelector('#wb-review') && !document.querySelector('#wb-legacy')", 10000));
    assert.equal(await preview.evaluate("new URL(location.href).searchParams.get('open_artifacts_page')"), 'review');
    entry.searchParams.set('open_artifacts_page', 'review');
    const direct = await browser.load(entry.href, { ready: "document.querySelector('#wb-review')" });
    assert.equal(await direct.evaluate("!document.querySelector('#wb-legacy') && document.querySelector('select').value === 'review'"), true);
    await direct.close();
    await preview.evaluate("document.querySelector('#wb-review').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));");
    assert.equal(await preview.evaluate("!!document.querySelector('[contenteditable=true]')"), false);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'db/elements/review.json'), 'utf8'));
    assert.equal(saved.pageId, 'review');
    assert.equal(saved.text, 'Review element');
    const exportButton = "[...document.querySelectorAll('button')].find((button) => button.textContent === 'Export this page (JSON)')";
    assert.ok(await preview.waitFor(exportButton + '?.disabled === false'), 'native download permission is available');
    await preview.evaluate(exportButton + '.click()');
    const filename = 'Review - Two pages.json';
    const candidates = [path.join(downloads, filename), path.join(home, 'Downloads', filename)];
    await until(() => candidates.some((item) => fs.existsSync(item)), 20000);
    const exported = candidates.find((item) => fs.existsSync(item));
    assert.ok(exported, 'the scoped JSON reached the download destination');
    const file = JSON.parse(fs.readFileSync(exported, 'utf8'));
    assert.equal(file.format, 'open-artifacts-whiteboard');
    assert.equal(file.title, 'Review - Two pages');
    assert.deepEqual(file.items.map((element) => element.id), ['review']);
    assert.equal(file.outline, 'Review element');
    assert.ok(!JSON.stringify(file).includes('Legacy element'));
    assert.ok(!('url' in file) && !('pageId' in file.items[0]));
  } finally {
    await browser?.close();
    await run.run(['stop', root]).catch(() => {});
    removeTmp();
  }
});
