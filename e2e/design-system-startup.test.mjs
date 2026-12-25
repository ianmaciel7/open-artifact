import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { generateSystemFiles } from '../packages/design-system-core/src/index.ts';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { launch } from './lib/browser.mjs';
import { chromeSkip, clickOn, textIn } from './lib/editor.mjs';
import { postJson, until } from './lib/http.mjs';
import { copyFixture, tmpDir, typePath } from './lib/target.mjs';

const assetsDir = path.join(typePath('design-system'), 'scripts');
const editorBuilt = fs.existsSync(path.join(assetsDir, 'editors', 'design-system', 'index.html'));
const buttonNote = 'components/Button/README.md';
const buttonCard = 'api/components/Button.md';

it('opens before generated reference files can be read and saves only the changed reference', {
  skip: chromeSkip() || (!editorBuilt && 'design-system editor is not built'),
  timeout: 30000,
}, async () => {
  const root = tmpDir('design-system-startup');
  copyFixture('design-system', root);
  const project = path.join(root, 'project');
  const files = new Map(fs.readdirSync(project, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(project, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')];
    }));
  const generated = generateSystemFiles({ files });
  assert.ok(generated[buttonCard], 'fixture must have a generated button reference');
  assert.ok(Object.keys(generated).filter(file => file.startsWith('api/')).length > 1);
  for (const [file, content] of Object.entries(generated)) {
    if (content === null) continue;
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), content);
  }

  const server = createTypeServer({ assetsDir, idleMs: 0, secret: 'test-owner', downloadsDir: path.join(root, 'downloads'), lanAddresses: () => [] });
  await server.listen();
  try {
    const { url } = await server.open({ root, type: 'design-system' });
    const browser = await launch();
    try {
      const page = await browser.load('about:blank');
      try {
        await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `{
          const fetchFromServer = window.fetch.bind(window);
          window.referenceReads = [];
          window.referenceChanges = [];
          window.WebSocket = class extends WebSocket {
            constructor(...args) {
              super(...args);
              this.addEventListener('message', ({ data }) => {
                const message = JSON.parse(data);
                if (message.event === 'files') referenceChanges.push(message.data.changes);
              });
            }
          };
          window.publishedPaths = [];
          window.fetch = (request, options) => {
            const url = new URL(request instanceof Request ? request.url : request, location.href);
            const path = url.searchParams.get('path');
            if (url.pathname.endsWith('/_api/file') && path?.startsWith('project/api/')) {
              referenceReads.push(path);
              if (!window.allowReferenceReads) return new Promise(() => {});
              if (path === 'project/api/tokens.md' && referenceReads.length === 1) {
                return fetchFromServer(request, options).then(async (response) => {
                  // Wait for the original server response before changing the file.
                  const text = await response.text();
                  return new Promise(resolve => {
                    window.releaseReferenceRead = () => resolve(new Response(text, { status: response.status, headers: response.headers }));
                  });
                });
              }
            }
            if (url.pathname.endsWith('/_api/publish') && options?.body) {
              publishedPaths.push(...Object.keys(JSON.parse(options.body).files));
            }
            return fetchFromServer(request, options);
          };
        }` });
        await page.cdp('Page.navigate', { url: new URL('index.html', url).href });
        assert.ok(await page.waitFor(textIn('Warm paper surfaces'), 8000), 'cover must open while reference reads are blocked');
        assert.deepEqual(await page.evaluate('window.referenceReads'), []);
        const components = `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`;
        await clickOn(page, components, 'Components');
        const editor = `document.querySelector('[contenteditable=true][aria-label="${buttonNote}"]')`;
        assert.ok(await page.waitFor(editor, 8000));
        assert.deepEqual(await page.evaluate('window.publishedPaths'), [], 'opening an up-to-date artifact is read-only');
        await page.evaluate(`(() => {
          const field = ${editor};
          field.focus();
          const range = document.createRange();
          range.selectNodeContents(field.querySelector('p'));
          range.collapse(false);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          document.execCommand('insertText', false, ' Aplica-se à ação principal.');
        })()`);
        assert.ok(await until(() => fs.readFileSync(path.join(project, buttonCard), 'utf8').includes('Aplica-se à ação principal.'), 8000), 'updated generated reference did not save');
        const writes = await page.evaluate('window.publishedPaths');
        assert.deepEqual(writes.filter(p => p.startsWith('project/api/')), ['project/' + buttonCard]);
        assert.deepEqual(await page.evaluate('window.referenceReads'), []);
        // References still open on demand in the Files section; only the requested one is read.
        await page.evaluate('window.allowReferenceReads = true');
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Files'))`, 'Files');
        const fileButton = (name) => `[...document.querySelectorAll('nav[aria-label="Project files"] button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
        await clickOn(page, fileButton('api'), 'api folder');
        await clickOn(page, fileButton('tokens.md'), 'generated tokens reference');
        assert.ok(await page.waitFor('typeof window.releaseReferenceRead === "function"', 5000));
        assert.deepEqual(await page.evaluate('window.publishedPaths'), writes, 'reading a generated file does not rewrite the project');
        const tokenRef = 'project/api/tokens.md';
        const replacement = '# Tokens\n\nRevision from a second connection.\n';
        const remote = await postJson(new URL('_api/publish', url), {
          files: { [tokenRef]: { content: replacement } },
          client: 'secondary-test-client',
        });
        assert.equal(remote.status, 200);
        const { hashes } = await remote.json();
        assert.ok(await page.waitFor(`window.referenceChanges.some(change => change['project/api/tokens.md'] === ${JSON.stringify(hashes[tokenRef])})`, 5000));
        await page.evaluate('window.releaseReferenceRead(); 1');
        const rendered = `document.querySelector('textarea[aria-label="api/tokens.md"]')?.value`;
        assert.ok(await page.waitFor(`${rendered} === ${JSON.stringify(replacement)}`, 5000), 'a stale first response must not win over a newer reference');
        assert.deepEqual(await page.evaluate('window.referenceReads'), [tokenRef, tokenRef]);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    } finally { await browser.close(); }
  } finally { await server.stop(); }
});
