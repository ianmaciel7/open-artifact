import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { launch } from './lib/browser.mjs';
import { chromeSkip, clickOn, textIn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { copyFixture, skipFor, tmpDir, typePath } from './lib/target.mjs';

const notePath = 'components/Button/README.md';
const originalNote = 'Button is the primary action on a page.';
const noteText = ' Use it once per screen.';
const selector = `document.querySelector('[contenteditable=true][aria-label="${notePath}"]')`;
const components = `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`;

it('saves a component usage note and persists keyboard undo after reload', { skip: skipFor('design-system') || chromeSkip(), timeout: 90000 }, async () => {
  const root = tmpDir('design-system-component-notes');
  copyFixture('design-system', root);
  const file = path.join(root, 'project', notePath);
  const overview = path.join(root, 'project', 'README.md');
  const server = createTypeServer({ assetsDir: path.join(typePath('design-system'), 'scripts'), idleMs: 0, secret: 'test-owner', downloadsDir: path.join(root, 'downloads'), lanAddresses: () => [] });
  await server.listen();
  try {
    const { url } = await server.open({ root, type: 'design-system' });
    const browser = await launch();
    try {
      const page = await browser.load(new URL('index.html', url).href, { ready: textIn('Warm paper surfaces'), ignore: [/favicon\.ico/] });
      try {
        await clickOn(page, components, 'Components');
        assert.ok(await page.waitFor(`${selector}?.textContent.includes(${JSON.stringify(originalNote)})`, 8000));
        assert.ok(await until(() => fs.readFileSync(overview, "utf8").includes("<!-- /open-artifacts:usage -->"), 8000));
        const seed = fs.readFileSync(overview, "utf8");
        await page.evaluate(`(() => {
          const editor = ${selector};
          editor.focus();
          const range = document.createRange();
          range.selectNodeContents(editor.querySelector('p'));
          range.collapse(false);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          document.execCommand('insertText', false, ${JSON.stringify(noteText)});
        })()`);
        assert.ok(await until(() => fs.readFileSync(file, 'utf8').trim() === originalNote + noteText, 10000), 'component note did not save');
        assert.equal(fs.readFileSync(overview, 'utf8'), seed, 'overview was not part of the component note edit');
        await page.evaluate(`(${components}).focus()`);
        await page.press('z', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
        assert.ok(await until(() => fs.readFileSync(file, 'utf8').trim() === originalNote, 10000), 'keyboard undo did not persist');
        await page.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await page.waitFor(components, 10000));
        await clickOn(page, components, 'Components after reload');
        assert.ok(await page.waitFor(`${selector}?.textContent.trim() === ${JSON.stringify(originalNote)}`, 10000));
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    } finally { await browser.close(); }
  } finally { await server.stop(); }
});
