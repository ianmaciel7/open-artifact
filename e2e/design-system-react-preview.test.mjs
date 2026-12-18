import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';
import { build } from 'esbuild';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { launch } from './lib/browser.mjs';
import { buttonNamed, chromeSkip, clickOn, textIn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { copyFixture, skipFor, tmpDir, typePath } from './lib/target.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const note = 'Use primary for the one action that moves the task forward.';
const nav = `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`;
const gallery = `document.querySelector('iframe[title="Button preview"]')`;
const live = `document.querySelector('iframe[title="Button with live props"]')`;

// Build the repository's real shared Button, not an imitation of it. Both previews
// share the installed production React runtime and work without a CDN.
async function putReactButton(root) {
  const project = path.join(root, 'project');
  const write = (name, text) => {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const compile = async (contents, plugins = []) => (await build({
    stdin: { contents, resolveDir: repo },
    bundle: true, write: false, minify: true, format: 'iife', jsx: 'automatic', plugins,
    define: { 'process.env.NODE_ENV': '"production"' },
  })).outputFiles[0].text;
  const sharedReact = { name: 'shared-react', setup(ctx) {
    ctx.onResolve({ filter: /^react$/ }, ({ path: name }) => ({ path: name, namespace: 'shared-react' }));
    ctx.onLoad({ filter: /.*/, namespace: 'shared-react' }, () => ({ contents: 'module.exports = window.React;' }));
  } };
  write('components/lib/react.js', await compile("import React from 'react'; window.React = React;"));
  write('components/lib/react-dom.js', await compile("import { createRoot } from 'react-dom/client'; window.ReactDOM = { createRoot };", [sharedReact]));
  write('components/bundle.js',
    '/* @ds-bundle: {"format":4,"namespace":"SmokeSystem","components":[{"name":"Button"}]} */\n' +
    await compile("import * as React from 'react'; import { Button } from './packages/ui/src/button.tsx'; window.SmokeSystem = { Button };", [sharedReact]));
  // Expose the supported literal choices of the real source aliases in the
  // portable design-system declaration. This is descriptive, not a replacement component.
  write('components/Button/Button.d.ts', `export interface ButtonProps {
    /** @default "secondary" */
    variant?: "primary" | "secondary" | "soft" | "ghost" | "danger";
    /** @default "md" */
    size?: "sm" | "md" | "lg";
    children?: string;
  }`);
  write('components/Button/README.md', note + '\n');
  write('components/Button/preview.html', `<!-- @dsCard group="Actions" height=88 -->
<div id="root" style="padding:16px"></div>
<script>
  const h = React.createElement;
  function Sample() {
    const [count, setCount] = React.useState(0);
    return h(SmokeSystem.Button, { variant: 'primary', size: 'lg', onClick: () => setCount(c => c + 1) }, 'Pressed ' + count);
  }
  ReactDOM.createRoot(document.getElementById('root')).render(h(Sample));
</script>
`);
  const idx = JSON.parse(fs.readFileSync(path.join(project, 'design-system.json'), 'utf8'));
  idx.libraries = [['react', 'React'], ['react-dom', 'ReactDOM']].map(([name, global]) => ({
    name, global, version: require(name + '/package.json').version, file: 'components/lib/' + name + '.js',
  }));
  write('design-system.json', JSON.stringify(idx));
}

it('mounts an imported shared React Button, interacts with its preview, and applies live props without changing saved notes', { skip: skipFor('design-system') || chromeSkip(), timeout: 90000 }, async () => {
  const root = tmpDir('design-system-react-preview');
  copyFixture('design-system', root);
  await putReactButton(root);
  const server = createTypeServer({ assetsDir: path.join(typePath('design-system'), 'scripts'), idleMs: 0, secret: 'test-owner', downloadsDir: path.join(root, 'downloads'), lanAddresses: () => [] });
  await server.listen();
  try {
    const { url } = await server.open({ root, type: 'design-system' });
    const browser = await launch();
    try {
      const page = await browser.load(new URL('index.html', url).href, { ready: textIn('Warm paper surfaces'), ignore: [/favicon\.ico/] });
      try {
        await clickOn(page, nav, 'Components');
        const galleryButton = `${gallery}?.contentDocument?.querySelector('button')`;
        assert.ok(await page.waitFor(`${galleryButton}?.classList.contains('h-8') && ${galleryButton}?.classList.contains('bg-accent')`, 10000), 'gallery renders the imported primary/large Button');
        assert.ok(await page.waitFor(textIn(note), 8000), 'the component usage note is shown');
        const point = await page.evaluate(`(() => {
          const outer = ${gallery}.getBoundingClientRect();
          const inner = ${galleryButton}.getBoundingClientRect();
          return [outer.x + inner.x + inner.width / 2, outer.y + inner.y + inner.height / 2];
        })()`);
        await page.click(...point);
        assert.ok(await page.waitFor(`${galleryButton}?.textContent === 'Pressed 1'`, 8000), 'click reaches the real preview and updates React state');

        await clickOn(page, buttonNamed('Try props'));
        const liveButton = `${live}?.contentDocument?.querySelector('button')`;
        assert.ok(await page.waitFor(`${liveButton}?.classList.contains('h-7') && ${liveButton}?.classList.contains('bg-surface')`, 10000), 'live preview starts with default props');
        const pick = async (label, choice) => {
          await clickOn(page, `document.querySelector('[role="combobox"][aria-label="${label}"]')`, label);
          await clickOn(page, `[...document.querySelectorAll('[role="option"]')].find(e => e.textContent.trim() === '${choice}')`, choice);
        };
        await pick('variant', 'danger');
        assert.ok(await page.waitFor(`${liveButton}?.classList.contains('bg-danger')`, 8000), 'the changed variant reaches the real Button');
        await pick('size', 'lg');
        assert.ok(await page.waitFor(`${liveButton}?.classList.contains('h-8') && ${liveButton}?.classList.contains('bg-danger')`, 8000), 'the size changes without resetting the variant');
        await clickOn(page, buttonNamed('Reset'));
        assert.ok(await page.waitFor(`${liveButton}?.classList.contains('h-7') && ${liveButton}?.classList.contains('bg-surface')`, 8000), 'reset restores both defaults');
        const componentReference = path.join(root, 'project/api/components/Button.md');
        assert.ok(await until(() => fs.existsSync(componentReference), 10000));
        const reference = fs.readFileSync(componentReference, 'utf8');
        for (const term of ['primary', 'danger', 'sm', 'lg', note]) assert.ok(reference.includes(term), `reference contains ${term}`);
        assert.equal(fs.readFileSync(path.join(root, 'project/components/Button/README.md'), 'utf8'), note + '\n');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    } finally { await browser.close(); }
  } finally { await server.stop(); }
});
