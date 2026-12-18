import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { launch } from './lib/browser.mjs';
import { chromeSkip, clickOn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { repoRoot, skipFor, tmpDir } from './lib/target.mjs';

const title = 'Font search slide';
const remoteFontRequests = /^failed \(.*\): https:\/\/fonts\.(?:googleapis|gstatic)\.com\//;
const heading = `document.querySelector('[data-open-artifacts-mode="edit"] h1')`;
const trigger = `document.querySelector('button[aria-label^="Font:"]')`;
const search = `document.querySelector('input[aria-label="Search fonts"]')`;
const list = `document.querySelector('[role="listbox"][aria-label="Fonts"]')`;
const results = `[...(${list})?.querySelectorAll('[role="option"]') ?? []].map(n => n.textContent.trim())`;

it('filters Slides font choices by normalized search and persists the applied family after reload', { skip: skipFor('slides') || chromeSkip(), timeout: 90000 }, async () => {
  const root = tmpDir('slides-font-search');
  const project = path.join(root, 'project');
  const slide = path.join(project, 'slides', 'cover.html');
  fs.mkdirSync(path.dirname(slide), { recursive: true });
  fs.writeFileSync(path.join(project, 'deck.json'), JSON.stringify({
    v: 5, lists: 'css', size: '16:9', title, order: ['cover'], cover: 'cover',
    format: { v: 1, shared: [] }, sections: {}, faces: {}, designSystems: [],
  }));
  fs.writeFileSync(slide, `<section id="cover"><h1>${title}</h1></section>\n`);
  const server = createTypeServer({ assetsDir: path.join(repoRoot, 'dist/server'), idleMs: 0, secret: 'slides-font-search', lanAddresses: () => [] });
  await server.listen();
  try {
    const { url } = await server.open({ root, type: 'slides' });
    const browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      const page = await browser.load(new URL('index.html', url).href, { ready: heading, ignore: [/favicon\.ico/, remoteFontRequests] });
      try {
        // A web-safe font must remain selectable without the external preview stylesheets.
        await page.cdp('Network.setBlockedURLs', { urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'] });
        await clickOn(page, heading, 'slide heading');
        await clickOn(page, trigger, 'Font picker');
        assert.ok(await page.waitFor(`document.activeElement === (${search})`), 'the search receives focus');
        await page.cdp('Input.insertText', { text: 'courièr-nèw' });
        assert.ok(await page.waitFor(`JSON.stringify(${results}) === '["Courier New"]'`), 'punctuation and accents do not hide the match');
        await clickOn(page, `(${list}).querySelector('[role="option"]')`, 'Courier New');
        assert.ok(await until(() => fs.readFileSync(slide, 'utf8').includes('Courier New'), 10000), 'the chosen font must save to the slide');
        await page.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await page.waitFor(`(${heading}) && getComputedStyle(${heading}).fontFamily.includes("Courier New")`, 10000));
        await clickOn(page, heading, 'reloaded slide heading');
        assert.ok(await page.waitFor(`(${trigger})?.getAttribute('aria-label') === 'Font: Courier New'`));
        await clickOn(page, trigger, 'reopened Font picker');
        assert.ok(await page.waitFor(`(${search})?.value === ''`), 'search resets on reopening');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    } finally { await browser.close(); }
  } finally { await server.stop(); }
});
