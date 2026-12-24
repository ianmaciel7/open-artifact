import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  assetKey,
  buildManifest,
  checkDesignSystem,
  compileTokensCss,
  emptySystemIndex,
  listComponents,
  normalizeTokens,
  tokensCssDeclarations,
  parseCardMarker,
} from '../src/index.ts';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const TOKENS = {
  name: 'Acme',
  color: {
    themes: [{ id: 'Light', name: 'Light' }, { id: 'dark', name: 'Dark' }],
    tokens: [
      { name: 'surface-100', value: { light: '#FBF7F1', dark: '#1d1a17' }, usage: 'Page background.' },
      { name: 'ink', value: { light: '#2b2118', dark: 'oklch(0.9 0.02 80)' } },
      { name: 'accent', value: '{ink}' },
      { name: 'loop-a', value: '{loop-b}' },
      { name: 'loop-b', value: '{loop-a}' },
      { name: 'evil', value: 'red; } body { background: url(x)' },
      { name: 'late', value: { dark: '#000' } },
    ],
  },
  type: {
    fonts: [{ family: 'Acme Sans', file: 'AcmeSans.woff2', weight: '300 800' }],
    families: { Sans: '"Acme Sans", system-ui, sans-serif', bad: 'x; }' },
    groups: [{ name: 'Text', family: 'sans', styles: [{ name: 'body', fontSize: 15, lineHeight: 1.4, fontWeight: 'bold' }, { name: 'bad', fontSize: 'huge' }] }],
  },
  spacing: { tokens: [{ name: 'space-1.5', value: '6px' }, { name: 'ink', value: '4px' }] },
  radius: { tokens: [{ name: 'radius-md', value: 8 }] },
  shadow: { tokens: [{ name: 'shadow-sm', value: { light: '0 1px 2px rgba(0,0,0,0.1)', dark: '0 1px 2px #000' } }] },
  zIndex: { tokens: [{ name: 'z-modal', value: 100 }] },
  motion: { duration: '200ms' },
};

describe('tokens', () => {
  const { tokens, notes } = normalizeTokens(TOKENS);

  it('validates, lowercases and resolves', () => {
    assert.deepEqual(tokens.themes.map((t) => t.id), ['light', 'dark']);
    assert.deepEqual(tokens.colors.map((t) => t.name), ['surface-100', 'ink', 'accent', 'late']);
    assert.equal(tokens.colors[0]!.resolved.light, '#fbf7f1');
    assert.equal(tokens.colors[2]!.resolved.dark, 'oklch(0.9 0.02 80)');
    assert.equal(tokens.colors[3]!.resolved.light, '#000', 'a later-theme-only value is borrowed for the first');
    assert.deepEqual(tokens.spacing.map((t) => t.name), ['space-1.5'], 'duplicate --ink dropped');
    assert.equal(tokens.radius[0]!.value, '8px');
    assert.deepEqual(Object.keys(tokens.families), ['sans']);
    assert.equal(tokens.groups[0]!.styles.length, 1);
    assert.equal(tokens.groups[0]!.styles[0]!.fontWeight, '700');
    assert.equal(tokens.fonts[0]!.file, 'fonts/AcmeSans.woff2');
    assert.equal(tokens.extras[0]!.title, 'Z index');
    assert.ok(notes.some((n) => n.message.includes('loop-a')));
    assert.ok(notes.some((n) => n.message.includes('evil')));
    assert.ok(notes.some((n) => n.message.includes('"motion"')));
  });

  it('compiles tokens.css', () => {
    const css = compileTokensCss(tokens, { title: 'Acme' });
    assert.match(css, /^\/\* Acme — generated from tokens\.json \*\//);
    assert.match(css, /:root, \[data-theme="light"\] \{\n  --surface-100: #fbf7f1;/);
    assert.match(css, /--accent: var\(--ink\);/);
    assert.match(css, /\[data-theme="dark"\] \{\n  --surface-100: #1d1a17;\n  --ink: oklch\(0\.9 0\.02 80\);\n  --accent: var\(--ink\);/);
    assert.match(css, /--space-1\\\.5: 6px;/);
    assert.match(css, /--font-sans: "Acme Sans", system-ui, sans-serif;/);
    assert.match(css, /--text-body: 700 15px\/1\.4 var\(--font-sans\);/);
    assert.match(css, /\.body \{\s+font-family: var\(--font-sans\);\s+font-size: 15px;\s+line-height: 1\.4;\s+font-weight: 700;\s+letter-spacing: 0;/);
    assert.match(css, /@font-face \{ font-family: "Acme Sans"; src: url\("fonts\/AcmeSans\.woff2"\) format\("woff2"\); font-weight: 300 800;/);
    assert.doesNotMatch(css, /url\(x\)|body \{ background/);
  });

  it('keeps valid font features and ranges, and drops only a bad one', () => {
    const { tokens: read, notes: said } = normalizeTokens({
      type: {
        fonts: [
          { family: 'Acme Sans', file: 'AcmeSans.woff2', features: '"ss01" 1,"liga"  0, "tnum"', unicodeRange: 'u+0-7f, U+20ac, U+4??' },
          { family: 'Acme Mono', file: 'AcmeMono.woff2', features: 'ss01 1', unicodeRange: 'U+110000' },
          { family: 'Acme Icons', file: 'AcmeIcons.woff2', features: '"ss01" 1; } body {', unicodeRange: 'U+FF-10' },
        ],
      },
    });
    assert.deepEqual(read.fonts.map((font) => font.family), ['Acme Sans', 'Acme Mono', 'Acme Icons'], 'every face stays');
    assert.equal(read.fonts[0]!.features, '"ss01" 1, "liga" 0, "tnum"');
    assert.equal(read.fonts[0]!.unicodeRange, 'U+0-7F, U+20AC, U+4??');
    for (const font of read.fonts.slice(1)) {
      assert.equal(font.features, undefined);
      assert.equal(font.unicodeRange, undefined);
    }
    assert.equal(said.filter((n) => n.message.includes('features')).length, 2);
    assert.equal(said.filter((n) => n.message.includes('unicodeRange')).length, 2);

    const css = compileTokensCss(read);
    assert.match(css, /font-family: "Acme Sans";[^}]*font-feature-settings: "ss01" 1, "liga" 0, "tnum"; unicode-range: U\+0-7F, U\+20AC, U\+4\?\?; font-display: swap; \}/);
    assert.match(css, /font-family: "Acme Mono";[^}]*font-style: normal; font-display: swap; \}/);
    assert.doesNotMatch(css, /body \{/);
  });

  it('reports a type style value it drops, and compiles the same CSS', () => {
    const tokens = (style: object) => ({ type: { groups: [{ name: 'Text', styles: [{ name: 'body', fontSize: '15px', ...style }] }] } });
    const bad = tokens({ lineHeight: 'normal', fontWeight: 1001, letterSpacing: 'nope' });
    assert.equal(compileTokensCss(normalizeTokens(bad).tokens), compileTokensCss(normalizeTokens(tokens({})).tokens));
    const index = JSON.stringify({ v: 2, title: 'Acme' });
    const errors = checkDesignSystem(new Map([['design-system.json', index], ['tokens.json', JSON.stringify(bad)]]))
      .filter((d) => d.file === 'tokens.json' && d.level === 'error')
      .map((d) => d.message);
    assert.equal(errors.length, 3, errors.join('\n'));
    assert.match(errors[0]!, /style body: lineHeight "normal".*ignored/);
    assert.match(errors[1]!, /style body: fontWeight 1001.*ignored/);
    assert.match(errors[2]!, /style body: letterSpacing "nope".*ignored/);
    // Values that are read, and letterSpacing "normal" (the same as the default 0), say nothing.
    for (const style of [{}, { lineHeight: 1.4, fontWeight: 'bold', letterSpacing: '-0.01em' }, { lineHeight: '22px', fontWeight: '300 800', letterSpacing: 'normal' }, { lineHeight: null, fontWeight: '', letterSpacing: null }]) {
      assert.deepEqual(normalizeTokens(tokens(style)).notes, [], JSON.stringify(style));
    }
  });

  it('reports a bad font descriptor in check', () => {
    const files = new Map<string, string>([
      ['design-system.json', JSON.stringify(emptySystemIndex('Acme UI', new Date('2026-01-01T00:00:00Z')))],
      ['tokens.json', JSON.stringify({ type: { fonts: [{ family: 'Acme Sans', file: 'AcmeSans.woff2', unicodeRange: 'latin' }] } })],
      ['fonts/AcmeSans.woff2', ''],
    ]);
    const findings = checkDesignSystem(files).filter((finding) => finding.file === 'tokens.json');
    assert.ok(findings.some((finding) => finding.message.includes('unicodeRange')), JSON.stringify(findings));
    assert.ok(!findings.some((finding) => finding.message.includes('missing')), 'the face and its file are kept');
  });
});

describe('system', () => {
  const files = new Map<string, string>([
    ['design-system.json', JSON.stringify(emptySystemIndex('Acme UI', new Date('2026-01-01T00:00:00Z')))],
    ['tokens.json', JSON.stringify(TOKENS)],
    ['README.md', '# Acme\n\nHello.'],
    ['components/bundle.js', '/* @ds-bundle: {"format":4,"namespace":"AcmeUI","components":[{"name":"Button"}]} */\nwindow.AcmeUI = {};'],
    ['components/Button/preview.html', '<!-- @dsCard group="Actions" height=88 subtitle="Primary" -->\n<div id="root"></div>'],
    ['components/Button/README.md', '# Button\n\nTriggers an action. Use one per view.'],
    ['components/Badge/preview.html', '<div></div>'],
  ]);

  it('parses markers and lists components', () => {
    assert.deepEqual(parseCardMarker('<!-- @dsCard group="Actions" height=88 subtitle="Primary" -->'), { group: 'Actions', height: 88, subtitle: 'Primary' });
    const components = listComponents(files);
    assert.deepEqual(components.map((c) => c.name), ['Button', 'Badge']);
    assert.equal(components[0]!.summary, 'Triggers an action.');
  });

  it('builds the manifest', () => {
    const manifest = buildManifest(JSON.parse(files.get('design-system.json')!), files);
    assert.equal(manifest.manifestVersion, 3);
    assert.equal(manifest.namespace, 'AcmeUI');
    assert.deepEqual(manifest.files, ['components/Button/README.md', 'components/bundle.js', 'tokens.css']);
    assert.deepEqual(manifest.components[0], { name: 'Button', group: 'Actions', summary: 'Triggers an action.' });
  });

  it('encodes asset keys', () => {
    assert.equal(assetKey('acme mark é.svg'), 'acme~20mark~20~c3~a9.svg');
  });

  it('checks the project', () => {
    const findings = checkDesignSystem(files);
    assert.ok(findings.some((f) => f.level === 'error' && f.message.includes('loop-a')));
    assert.ok(findings.filter((f) => f.level === 'error').every((f) => f.file === 'tokens.json'));
    assert.ok(findings.some((f) => f.file === 'components/Badge/preview.html' && f.message.includes('marker')));
  });

  it('reports a font the tokens name but the system has no file for, until the file is there', () => {
    const typed = (extra: [string, string][] = []) => new Map<string, string>([
      ['design-system.json', JSON.stringify(emptySystemIndex('Acme UI'))],
      ['tokens.json', JSON.stringify({ type: { fonts: [{ family: 'Acme Sans', file: 'AcmeSans.woff2', weight: '400' }] } })],
      ['README.md', '# Acme UI\n'],
      ...extra,
    ]);
    const missing = (findings: ReturnType<typeof checkDesignSystem>) =>
      findings.filter((f) => f.level === 'error' && f.file === 'tokens.json' && f.message.includes('fonts/AcmeSans.woff2'));
    assert.equal(missing(checkDesignSystem(typed())).length, 1);
    assert.deepEqual(missing(checkDesignSystem(typed([['fonts/AcmeSans.woff2', 'wOF2']]))), []);
  });
});

describe('generateSystemFiles', () => {
  it('writes every generated file and drops cards of removed components', async () => {
    const { emptySystemIndex, generateSystemFiles, USAGE_START } = await import('../src/index.ts');
    const files = new Map<string, string>([
      ['design-system.json', JSON.stringify({ ...emptySystemIndex('Acme UI'), namespace: 'Acme' })],
      ['tokens.json', JSON.stringify({ color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'accent', value: '#c2410c' }] } })],
      ['README.md', '# Acme UI\n\nRules.\n'],
      ['components/bundle.js', '/* @ds-bundle: {"format":1,"namespace":"Acme","components":[{"name":"Button"}]} */\nwindow.Acme = {};\n'],
      ['components/Button/preview.html', '<!-- @dsCard height=120 group="Actions" -->\n<div></div>\n'],
      ['api/components/Gone.md', 'stale'],
      // The last generate wrote Gone.md (it records the card with the SHA-256 of its text).
      ['manifest.json', JSON.stringify({ manifestVersion: 3, components: [{ name: 'Gone' }], cards: { 'api/components/Gone.md': sha256('stale') } })],
    ]);
    const out = generateSystemFiles({ files });
    assert.match(out['tokens.css'] ?? '', /--accent: #c2410c;/);
    assert.equal(JSON.parse(out['manifest.json'] ?? '{}').namespace, 'Acme');
    assert.equal(out['api/components/Gone.md'], null);
    assert.ok(Object.keys(out).some((path) => path.startsWith('api/components/Button')));
    assert.ok((out['README.md'] ?? '').startsWith('# Acme UI\n\nRules.'));
    assert.ok((out['README.md'] ?? '').includes(USAGE_START));
  });

  it('keeps the token card and the README block while tokens.json does not parse', async () => {
    const { emptySystemIndex, generateSystemFiles } = await import('../src/index.ts');
    const good = JSON.stringify({ color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'accent', value: '#c2410c', usage: 'Links' }] } });
    const base: [string, string][] = [
      ['design-system.json', JSON.stringify({ ...emptySystemIndex('Acme UI'), namespace: 'Acme' })],
      ['README.md', '# Acme UI\n\nRules.\n'],
      ['components/bundle.js', '/* @ds-bundle: {"format":1,"namespace":"Acme","components":[{"name":"Button"},{"name":"Card"}]} */\nwindow.Acme = {};\n'],
      ['components/Button/preview.html', '<!-- @dsCard height=120 group="Actions" -->\n<div></div>\n'],
    ];
    const first = generateSystemFiles({ files: new Map([...base, ['tokens.json', good]]) });
    assert.match(first['api/tokens.md']!, /--accent/);
    assert.match(first['README.md']!, /var\(--accent\)/);

    // Mid-edit: a trailing comma. A component is added meanwhile.
    const files = new Map<string, string>([...base, ['tokens.json', `${good.slice(0, -1)},`],
      ['components/Card/preview.html', '<!-- @dsCard height=120 group="Layout" -->\n<div></div>\n']]);
    for (const path of ['tokens.css', 'api/tokens.md', 'api/README.md', 'README.md', 'api/components/Button.md']) files.set(path, first[path]!);
    const out = generateSystemFiles({ files });
    // The last good tokens stay documented, like the last good tokens.css: no card that lists no tokens.
    for (const path of ['tokens.css', 'api/tokens.md', 'README.md']) assert.ok(!(path in out), `${path} rewritten: ${out[path]}`);
    // The rest is generated as usual.
    assert.match(out['api/components/Card.md'] ?? '', /# Card/);
    assert.match(out['api/README.md'] ?? '', /api\/tokens\.md/);
    // Listed cards whose text was not read: the token card is kept, a gone component's card removed.
    const manifest = JSON.stringify({ manifestVersion: 3, cards: { 'api/components/Gone.md': sha256('gone') } });
    const listed = generateSystemFiles({ files: new Map([...base, ['tokens.json', '{'], ['manifest.json', manifest]]),
      listed: ['api/tokens.md', 'api/components/Gone.md'], hashes: { 'api/components/Gone.md': sha256('gone') } });
    assert.ok(!('api/tokens.md' in listed));
    assert.equal(listed['api/components/Gone.md'], null);
  });

  it('generates nothing without a readable index', async () => {
    const { generateSystemFiles } = await import('../src/index.ts');
    assert.deepEqual(generateSystemFiles({ files: new Map([['design-system.json', '{']]) }), {});
  });
});

describe('published design systems', () => {
  it('edits a legacy palette without losing its other tokens or theme overrides', async () => {
    const { setThemedValue, renameEntry } = await import('../src/index.ts');
    const raw = {
      color: { themes: ['Light', 'dark'], groups: [{ tokens: [{ name: 'ink', value: '#111' }, { name: 'text', value: '{--ink}' }] }] },
      radius: { tokens: [{ name: 'pill', value: 'full' }] },
      motion: { tokens: [{ name: 'fast', value: 125 }] },
    };
    const edited = renameEntry(setThemedValue(raw, 'color', 'ink', '#fff', 'dark'), 'color', 'ink', 'fg');
    const { tokens } = normalizeTokens(edited);
    assert.deepEqual(tokens.colors.map((c) => c.name), ['fg', 'text']);
    assert.deepEqual(tokens.colors[1]?.resolved, { light: '#111', dark: '#fff' });
    assert.equal(tokens.radius[0]?.value, '9999px');
    assert.equal(tokens.extras[0]?.tokens[0]?.value, '125ms');
  });

  it('combines encoded groups, physical files and uploads into one catalogue', async () => {
    const { normalizeSystemIndex, listAssets, generateSystemFiles } = await import('../src/index.ts');
    const name = '品牌 Logos';
    const key = assetKey(name);
    const record = (name: string) => ({ name, blob: '0123456789abcdef0123456789abcdef', size: 8, type: 'image/svg+xml' });
    const index = normalizeSystemIndex({ ...emptySystemIndex('Acme'), groups: [key], assetGroups: {
      [key]: { order: ['logo.svg', 'alt.svg'], files: { 'logo.svg': record('logo.svg'), 'alt.svg': record('alt.svg') } },
    } });
    const files = new Map([['design-system.json', JSON.stringify(index)], [`assets/${name}/logo.svg`, '<svg/>'], ['components/index.d.ts', 'export type IconName = "close" | "menu";']]);
    const groups = listAssets(index, files.keys());
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.name, name);
    assert.deepEqual(groups[0]?.items.map((item) => item.path ?? item.blob), [`assets/${name}/logo.svg`, record('').blob]);
    const generated = generateSystemFiles({ files });
    assert.match(generated['api/assets/Logos.md']!, /logo\.svg/);
    assert.match(generated['api/icons.md']!, /menu/);
    assert.deepEqual(JSON.parse(generated['manifest.json']!).assetGroups[0].files, [{ path: `assets/${name}/alt.svg`, id: record('').blob }]);
  });

  it('rejects unreadable token maps even when the document is valid JSON', () => {
    const files = new Map([['design-system.json', JSON.stringify(emptySystemIndex('Acme'))], ['tokens.json', '{"color":{"accent":{"$value":"#123"}}}']]);
    assert.ok(checkDesignSystem(files).some((f) => f.file === 'tokens.json' && f.level === 'error'));
  });
});

describe('tokensCssDeclarations', () => {
  const source = {
    color: { themes: [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }], tokens: [{ name: 'brand', value: { light: '#112233', dark: '#ffffff' } }, { name: 'link', value: '{brand}' }] },
    spacing: { tokens: [{ name: 'space-2', value: '8px' }] },
    radius: { tokens: [{ name: 'radius-sm', value: '4px' }] },
    type: { families: { body: 'Inter, sans-serif' }, groups: [{ name: 'Body', family: 'body', styles: [{ name: 'body', fontSize: '16px' }] }] },
  };
  it('names every variable and class the compiled tokens.css declares', () => {
    const tokens = normalizeTokens(source).tokens;
    const css = compileTokensCss(tokens);
    const compiled = new Set([...css.matchAll(/^\s*(--[A-Za-z0-9_\\.-]+):/gm)].map((m) => m[1]!));
    for (const m of css.matchAll(/^\.([A-Za-z0-9_\\.-]+) \{/gm)) compiled.add('.' + m[1]!);
    assert.deepEqual(new Set(tokensCssDeclarations(tokens).keys()), compiled);
  });
  it('tells two systems apart exactly where a declaration differs', () => {
    const a = tokensCssDeclarations(normalizeTokens(source).tokens);
    const other = structuredClone(source);
    other.color.tokens[0]!.value = { light: '#112233', dark: '#eeeeee' };
    const b = tokensCssDeclarations(normalizeTokens(other).tokens);
    assert.deepEqual([...a.keys()].filter((name) => a.get(name) !== b.get(name)), ['--brand']);
  });
});
