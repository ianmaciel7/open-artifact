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

/** The families of a CSS `font-family` list, unquoted. */
const families = (list) => list.split(',').map((name) => name.trim().replace(/^(["'])(.*)\1$/, '$2'));

// A family list is only a request: the bundled Inter (editor-kit's @fontsource-variable import) is declared as
// "Inter Variable", so a stack that starts with "Inter" renders a system face wherever Inter is not installed.
for (const editor of shared) {
  it(`${editor} editor chrome stacks start with the Inter face its page declares`, async () => {
    const file = resolve(repo, 'packages', editor + '-editor/src/styles.css');
    const compiler = await compile(readFileSync(file, 'utf8'), { base: dirname(file), onDependency() {}, customCssResolver: resolveWorkspaceCss });
    const output = compiler.build(['font-sans']);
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

/** An editor stylesheet compiled as its page gets it. */
async function compileStyles(file, candidates = ['font-sans']) {
  const compiler = await compile(readFileSync(file, 'utf8'), { base: dirname(file), onDependency() {}, customCssResolver: resolveWorkspaceCss });
  return compiler.build(candidates);
}
/** The last value compiled for a custom property (the one the page ends up with; font tokens are not set per theme). */
const lastValue = (output, name) => [...output.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))].at(-1)?.[1].trim();
/** A `font-family` value with its `var()` references followed to the families they hold. */
function resolveFamilies(output, value) {
  for (let depth = 0; depth < 10; depth++) {
    const next = value.replace(/var\((--[\w-]+)\)/g, (_, name) => lastValue(output, name) ?? '');
    if (next === value) break;
    value = next;
  }
  return families(value);
}
const declaredFaces = (output) => new Set([...output.matchAll(/@font-face\s*\{[^}]*?font-family:\s*([^;]+);/g)].map((match) => families(match[1])[0]));
/** The `font-family` of the last rule that lists `selector` (the one that wins: the editors' own rules come after the shared ones). */
const familyOf = (output, selector) =>
  [...output.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].split(',').some((part) => part.trim() === selector))
    .map((match) => match[2].match(/(?:^|;)\s*font-family:\s*([^;]+);/)?.[1].trim())
    .filter(Boolean)
    .at(-1);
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
