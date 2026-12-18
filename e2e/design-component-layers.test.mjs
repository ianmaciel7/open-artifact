import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { launch } from './lib/browser.mjs';
import { buttonNamed, chromeSkip } from './lib/editor.mjs';
import { copyFixture, skipFor, tmpDir, typePath } from './lib/target.mjs';

it('Layers identifies the selected Design System component instance', { skip: skipFor('design') || chromeSkip(), timeout: 90000 }, async () => {
  const root = tmpDir('design-component-layers');
  copyFixture('design', root);
  const file = path.join(root, 'project', 'Main.dc.html');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box"><h1>Heading</h1><x-import component-from-global-scope="Kit.Badge"></x-import></div></x-dc>`));
  const server = createTypeServer({ assetsDir: path.join(typePath('design'), 'scripts'), idleMs: 0, secret: 'test-owner', downloadsDir: path.join(root, 'downloads'), lanAddresses: () => [] });
  await server.listen();
  try {
    const { url } = await server.open({ root, type: 'design' });
    const browser = await launch();
    try {
      const frame = "document.querySelector('iframe[data-board=\"Main.dc.html\"]')";
      const page = await browser.load(new URL('index.html', url).href, { ready: `${frame}?.contentDocument?.querySelector('h1')`, settle: 800, ignore: [/favicon\.ico/] });
      try {
        // Load a real callable component in the same preview globals used by the Design runtime.
        await page.evaluate(`${frame}.contentWindow.Kit = { Badge: () => 'Example badge' }; 1`);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('padding: 40px', 'padding: 41px'));
        assert.ok(await page.waitFor(`${frame}?.contentDocument?.body?.textContent.includes("Example badge")`, 10000), 'the imported component renders on the artboard');
        const heading = await page.evaluate(`(() => {
          const frame = ${frame};
          const rect = frame.getBoundingClientRect();
          const item = frame.contentDocument.querySelector('h1').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (item.left + item.width / 2) * zoom, rect.top + (item.top + item.height / 2) * zoom];
        })()`);
        await page.click(...heading);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the ordinary element is selected');
        await page.press('\\', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' });
        const selector = '[data-outline-row="Main.dc.html"]';
        const active = `document.querySelector('${selector}[aria-selected="true"]')`;
        assert.ok(await page.waitFor(`${active}?.textContent.includes("Heading")`), 'Layers shows the selected heading');
        await page.evaluate(`${active}.focus(); 1`);
        await page.press('ArrowDown');
        await page.press('Enter');
        assert.ok(await page.waitFor(`[...(${active}?.querySelectorAll(':scope > span') ?? [])].some(span => span.textContent.trim() === 'Badge')`, 5000), `Layers identifies the selected component: ${await page.evaluate(`${active}?.textContent`)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    } finally { await browser.close(); }
  } finally { await server.stop(); }
});
