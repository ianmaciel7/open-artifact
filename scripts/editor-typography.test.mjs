import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';

const repo = fileURLToPath(new URL('../', import.meta.url));
async function resolveWorkspaceCss(id) {
  const match = /^@openartifactsai\/([^/]+)\/(.+)$/.exec(id);
  if (!match) return;
  const [, workspace, file] = match;
  const root = resolve(repo, 'packages', workspace);
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const target = pkg.exports?.['./' + file];
  if (typeof target === 'string') return resolve(root, target);
}

const shared = ['data', 'design', 'design-system', 'docs', 'motion', 'slides', 'whiteboard'];

async function compileControl(relative) {
  const file = fileURLToPath(new URL(relative, import.meta.url));
  const compiler = await compile(readFileSync(file, 'utf8'), { base: dirname(file), onDependency() {}, customCssResolver: resolveWorkspaceCss });
  const output = compiler.build(['font-control']);
  const rule = output.match(/\.font-control\s*\{([^}]+)\}/)?.[1];
  assert.ok(rule, `Missing font-control in ${relative}`);
  const weight = rule.match(/(?:^|;)\s*font-weight:\s*([^;]+);/)?.[1].trim();
  if (weight === 'var(--font-weight-control)') {
    // Use the last definition: an editor may override the shared theme.
    return [...output.matchAll(/--font-weight-control:\s*(\d+);/g)].at(-1)?.[1];
  }
  return weight;
}

for (const editor of shared) {
  it(`${editor} editor chrome compiles its shared control weight`, async () => {
    assert.equal(await compileControl(`../packages/${editor}-editor/src/styles.css`), '435');
  });
}

it('keeps intentional Sheets and shadow-root comment weight exceptions', async () => {
  assert.equal(await compileControl('../packages/sheets-editor/src/styles.css'), '500');
  assert.equal(await compileControl('../packages/editor-kit/src/collab/cds/comments.css'), '450');
});

it('keeps the original shared sans fallback and confines Roboto to the existing consumers', async () => {
  const source = readFileSync(resolve(repo, 'packages/ui/src/theme.css'), 'utf8');
  assert.match(source, /--font-sans: [^;]*"Segoe UI", sans-serif;/);
  assert.match(source, /--font-sans-roboto: [^;]*"Segoe UI", Roboto, sans-serif;/);
  for (const editor of shared) {
    const css = readFileSync(resolve(repo, 'packages', editor + '-editor/src/styles.css'), 'utf8');
    assert.equal(css.includes('font-family: var(--font-sans-roboto);'), ['data', 'motion'].includes(editor), editor);
  }
});
