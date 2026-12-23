import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  auditTable, bodyMetrics, chromeTypographyRows, compileStyles, controlWeight, declaredFaces, families, familyOf, lastValue, renderChromeTypography, repo, resolveFamilies,
  toPx,
} from './editor-typography.mjs';

const shared = ['data', 'design', 'design-system', 'docs', 'motion', 'slides', 'whiteboard'];

async function compileControl(relative) {
  const output = await compileStyles(fileURLToPath(new URL(relative, import.meta.url)), ['font-control']);
  assert.match(output, /\.font-control\s*\{/, `Missing font-control in ${relative}`);
  // The last definition wins: an editor may override the shared theme.
  return controlWeight(output);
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


// A family list is only a request: the bundled Inter (editor-kit's @fontsource-variable import) is declared as
// "Inter Variable", so a stack that starts with "Inter" renders a system face wherever Inter is not installed.
for (const editor of shared) {
  it(`${editor} editor chrome stacks start with the Inter face its page declares`, async () => {
    const output = await compileStyles(resolve(repo, 'packages', editor + '-editor/src/styles.css'));
    const faces = new Set([...output.matchAll(/@font-face\s*\{[^}]*?font-family:\s*([^;]+);/g)].map((match) => families(match[1])[0]));
    for (const token of ['--font-sans', '--font-sans-roboto']) {
      const value = [...output.matchAll(new RegExp(`${token}:\\s*([^;]+);`, 'g'))].at(-1)?.[1];
      if (value === undefined) continue;
      const stack = families(value);
      assert.ok(faces.has(stack[0]), `${token} starts with ${stack[0]}, but the page declares only ${[...faces].join(', ')}`);
      assert.equal(stack[1], 'Inter', `${token} keeps an installed Inter as the next choice`);
    }
  });
}

const editorStyles = (editor) => resolve(repo, 'packages', editor + '-editor/src/styles.css');

// The chrome of every page (whatever the body sets and its menus, dialogs and toolbars inherit) asks for a face the page
// declares, so it is the bundled Inter on a computer without Inter, as in the other editors.
for (const editor of [...shared, 'sheets']) {
  it(`${editor} editor page chrome inherits a stack that starts with a declared face`, async () => {
    const output = await compileStyles(editorStyles(editor));
    const body = familyOf(output, 'body');
    assert.ok(body, `no body font-family in ${editor}`);
    const stack = resolveFamilies(output, body);
    assert.ok(declaredFaces(output).has(stack[0]), `${editor} body starts with ${stack[0]}`);
  });
}

it('sheets chrome --font-sans names the bundled Inter and keeps its language fallbacks', async () => {
  const output = await compileStyles(editorStyles('sheets'));
  const stack = families(lastValue(output, '--font-sans'));
  assert.ok(declaredFaces(output).has(stack[0]), `--font-sans starts with ${stack[0]}`);
  assert.deepEqual(stack.slice(1), SHEETS_CELLS_STACK);
});

// Cell text is the workbook's content: it keeps the stack it was drawn and measured in before (#138), whatever the chrome asks for.
const SHEETS_CELLS_STACK = ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'PingFang SC', 'Hiragino Sans', 'Microsoft YaHei', 'sans-serif'];

it('keeps Sheets cells, records and charts in the stack they were measured in', async () => {
  const output = await compileStyles(editorStyles('sheets'));
  assert.deepEqual(families(lastValue(output, '--ui-font-cells')), SHEETS_CELLS_STACK);
  assert.deepEqual(resolveFamilies(output, lastValue(output, '--ui-font-sans-display')), SHEETS_CELLS_STACK);
  for (const selector of ['.sheet-grid', '.sheet-records', '.sheet-wrapped-text-counter']) {
    assert.equal(familyOf(output, selector), 'var(--ui-font-cells)', selector);
  }
  const frame = await compileStyles(resolve(repo, 'packages/sheets-editor/src/chart-frame/frame.css'), []);
  assert.deepEqual(resolveFamilies(frame, familyOf(frame, 'body')), SHEETS_CELLS_STACK);
});

it('keeps the Whiteboard board in the stack its exporter measures with', async () => {
  const { BOARD_SANS_FONT_STACK } = await import('../packages/whiteboard-editor/src/lib/fonts.ts');
  const output = await compileStyles(editorStyles('whiteboard'));
  assert.deepEqual(families(lastValue(output, '--wb-face')), families(BOARD_SANS_FONT_STACK));
  assert.equal(familyOf(output, '.wb-surface'), 'var(--wb-face)');
});

// The audit's table of what each page's chrome asks for is read from the stylesheets, so it cannot drift from them.
it('the chrome typography table in the audit matches the compiled stylesheets', async () => {
  const table = auditTable();
  assert.ok(table, 'docs/references/editor-typography-audit.md has no chrome-typography table');
  assert.equal(table, renderChromeTypography(await chromeTypographyRows()), 'run node scripts/editor-typography.mjs --write');
});

// The Shell (its bar, panels and the home page) is chrome too: it ships the Inter its stack asks for, like the editors.
it('every page bundles the face its chrome asks for first', async () => {
  for (const row of await chromeTypographyRows()) {
    assert.ok(row.sansBundled, `${row.surface} asks for ${row.sans}`);
    assert.ok(row.sans && row.mono && row.weight, `${row.surface} has a body family, a mono family and a control weight`);
  }
});

// Size, line height and tracking are what the body sets (or inherits from html) in the page's default context, with
// custom properties taken from :root, where the body reads them; a density or theme scope further down is not the body's.
it('reads each page body size, line height and tracking from the compiled stylesheet', async () => {
  assert.equal(toPx('13px'), 13);
  assert.equal(toPx('0.8125rem'), 13);
  assert.equal(toPx('calc(0.8125rem * 1)'), 13);
  assert.equal(toPx('1.5'), undefined, 'a unitless line height is a factor, not a length');
  const synthetic = 'html, :host { line-height: 1.5; }\n:root, .scope { --scale: 1; --size: calc(0.875rem * var(--scale)); }\n' +
    '.dense { --size: 99px; }\nbody { font-size: var(--size); letter-spacing: -0.01em; }';
  assert.deepEqual(bodyMetrics(synthetic), { size: '14px', lineHeight: '1.5 (21px)', tracking: '-0.01em' });
  assert.deepEqual(bodyMetrics('body { font-size: 13px; line-height: 1.25rem; }'), { size: '13px', lineHeight: '20px', tracking: 'normal' });

  const rows = new Map((await chromeTypographyRows()).map((row) => [row.surface, row]));
  for (const surface of ['Data', 'Design', 'Design System', 'Docs', 'Motion', 'Slides', 'Whiteboard', 'Frame comments', 'Shell']) {
    assert.deepEqual(rows.get(surface)?.body, { size: '13px', lineHeight: '1.5 (19.5px)', tracking: 'normal' }, surface);
  }
  // Sheets sets its own body size and leading through its type tokens (0.8125rem at --ui-rem-scale 1, 1.25rem).
  assert.deepEqual(rows.get('Sheets')?.body, { size: '13px', lineHeight: '20px', tracking: 'normal' });
});
