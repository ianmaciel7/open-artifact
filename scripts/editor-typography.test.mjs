import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';

const shared = ['data', 'design', 'design-system', 'docs', 'motion', 'slides', 'whiteboard'];

async function compileControl(relative) {
  const file = fileURLToPath(new URL(relative, import.meta.url));
  const compiler = await compile(readFileSync(file, 'utf8'), { base: dirname(file), onDependency() {} });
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
