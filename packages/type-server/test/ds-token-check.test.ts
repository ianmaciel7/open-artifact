import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokensToCss } from '@openartifactsai/design-system-core';
import { TYPES } from '../src/types.ts';
import { installedTokenFindings } from '../src/ds-token-check.ts';

const sourceA = JSON.stringify({ color: { tokens: [{ name: "brand", value: "#112233" }] } });
const sourceB = JSON.stringify({ color: { tokens: [{ name: "brand", value: "#445566" }] } });
function fixture(source = sourceA, css = tokensToCss(sourceA, { title: 'Acme' }).css) {
  const types = TYPES.design.scaffold('Test design', '.');
  const index = JSON.parse(types['canvas.json']!);
  index.designSystems = [{ namespace: 'acme', title: 'Acme', artifact: 'private' }];
  return new Map([['canvas.json', JSON.stringify(index)], ['ds/acme/tokens.json', source], ['ds/acme/tokens.css', css]]);
}
test('Design check reports installed generated token drift without changing the copy', () => {
  const files = fixture(sourceB);
  const before = [...files];
  assert.match(files.get('ds/acme/tokens.css')!, /--brand: #112233/);
  const findings = TYPES.design.check(files);
  assert.ok(findings.some(x => x.file === 'ds/acme/tokens.css' && x.level === 'warning' && x.message.startsWith('Installed token drift')));
  assert.deepEqual([...files], before);
});
test('title and platform line endings are independent of token drift', () => {
  const css = tokensToCss(sourceA, { title: 'New name' }).css.replaceAll('\n', '\r\n');
  assert.deepEqual(installedTokenFindings(fixture(sourceA, css)), []);
});
test('non-generated stylesheets and unrecorded copies are not treated as generated', () => {
  assert.deepEqual(installedTokenFindings(fixture(sourceB, ':root { --brand: red; }')), []);
  const files = fixture(sourceB);
  files.set('canvas.json', '{}');
  assert.deepEqual(installedTokenFindings(files), []);
});
test('malformed token source produces an actionable warning on the source file', () => {
  assert.deepEqual(installedTokenFindings(fixture('{')).map(x => x.file), ['ds/acme/tokens.json']);
});

/* Two installed copies declaring the same variable or class differently (#69). */
function pair(artboard: string, beta = sourceB) {
  const types = TYPES.design.scaffold('Test design', '.');
  const index = JSON.parse(types['canvas.json']!);
  index.designSystems = [
    { namespace: 'alpha', title: 'Alpha', artifact: 'a' },
    { namespace: 'beta', title: 'Beta', artifact: 'b' },
  ];
  return new Map([
    ['canvas.json', JSON.stringify(index)],
    ['ds/alpha/tokens.json', sourceA], ['ds/alpha/tokens.css', tokensToCss(sourceA).css],
    ['ds/beta/tokens.json', beta], ['ds/beta/tokens.css', tokensToCss(beta).css],
    ['board.html', artboard],
  ]);
}
const both = '<link rel="stylesheet" href="ds/alpha/tokens.css"><link rel="stylesheet" href="ds/beta/tokens.css">';
test('an artboard that links two copies declaring the same variable differently is warned', () => {
  const files = pair(both);
  const before = [...files];
  const found = TYPES.design.check(files).filter(x => x.message.startsWith('Token collision'));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'board.html');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /--brand/);
  assert.match(found[0]!.message, /ds\/alpha\//);
  assert.match(found[0]!.message, /ds\/beta\//);
  assert.deepEqual([...files], before);
});
test('no collision warning for one linked copy, agreeing copies, or copies on separate artboards', () => {
  assert.deepEqual(installedTokenFindings(pair('<link rel="stylesheet" href="ds/alpha/tokens.css">')), []);
  assert.deepEqual(installedTokenFindings(pair(both, sourceA)), []);
  const files = pair('<link rel="stylesheet" href="ds/alpha/tokens.css">');
  files.set('other.html', '<link rel="stylesheet" href="../ds/beta/tokens.css">');
  assert.deepEqual(installedTokenFindings(files), []);
});
test('a collision of a type style class is warned too', () => {
  const style = (size: number) => JSON.stringify({ type: { groups: [{ name: 'Body', styles: [{ name: 'body', fontSize: `${size}px` }] }] } });
  const files = pair(both);
  files.set('ds/alpha/tokens.json', style(16)); files.set('ds/alpha/tokens.css', tokensToCss(style(16)).css);
  files.set('ds/beta/tokens.json', style(18)); files.set('ds/beta/tokens.css', tokensToCss(style(18)).css);
  const found = installedTokenFindings(files).filter(x => x.message.startsWith('Token collision'));
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /\.body/);
});

/* An artboard's own result checked against the systems it links (#72). */
const unknown = (files: Map<string, string>) => installedTokenFindings(files).filter(x => x.message.startsWith('Unknown token'));
const linked = (body: string) => `<link rel="stylesheet" href="ds/acme/tokens.css"><div style="${body}"></div>`;
test('an artboard that uses a variable its linked system does not declare is warned, with the nearest token', () => {
  const files = fixture();
  files.set('board.dc.html', linked('color: var(--brnd); background: var(--brand)'));
  const before = [...files];
  const found = unknown(files);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'board.dc.html');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /--brnd/);
  assert.match(found[0]!.message, /ds\/acme\//);
  assert.match(found[0]!.message, /did you mean --brand\?/);
  assert.ok(TYPES.design.check(files).some(x => x.file === 'board.dc.html' && x.message.startsWith('Unknown token')));
  assert.deepEqual([...files], before);
});
test('declared, local, runtime and other-stylesheet variables are not reported', () => {
  const files = fixture();
  files.set('ds/acme/components/bundle.css', '.btn { --acme-btn-bg: var(--brand); }');
  files.set('styles.css', ':root { --page-gap: 8px; }');
  files.set('board.dc.html', '<link rel="stylesheet" href="styles.css">' + linked('color: var(--brand); --local: 4px; gap: var(--local); padding: var(--page-gap); background: var(--acme-btn-bg); border-color: var(--dc-line); zoom: var(--board-zoom)') +
    '<script>el.style.setProperty("--set-by-script", "1"); x = "var(--set-by-script)";</script>' +
    '<style>/* var(--in-a-comment) */</style><!-- var(--in-markup-comment) -->');
  assert.deepEqual(unknown(files), []);
});
test('an artboard that links no system gets no token verdict', () => {
  const files = fixture();
  files.set('board.dc.html', '<div style="color: var(--brnd)"></div>');
  assert.deepEqual(installedTokenFindings(files), []);
});
test('a linked system whose tokens cannot be read is reported as not verified, not as unknown tokens', () => {
  const files = fixture('{', ':root { --brand: red; }');
  files.delete('ds/acme/tokens.css');
  files.set('board.dc.html', linked('color: var(--brnd)'));
  const all = installedTokenFindings(files).filter(x => x.file === 'board.dc.html');
  // The tokens.css it links is gone, which is named on its own (#69).
  assert.ok(all.some(x => x.message.startsWith('Missing design system file') && /ds\/acme\/tokens\.css/.test(x.message)));
  const findings = all.filter(x => !x.message.startsWith('Missing design system file'));
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.level, 'info');
  assert.match(findings[0]!.message, /^Token references not verified/);
  assert.match(findings[0]!.message, /ds\/acme\//);
});
test('a handwritten tokens.css counts for what it declares', () => {
  const files = fixture(sourceA, ':root { --brand: red; --accent: blue; }');
  files.set('board.dc.html', linked('color: var(--accent); background: var(--brand)'));
  assert.deepEqual(unknown(files), []);
});

/* Only real links, applicable sources and CSS uses count (#72 review). */
test('a link inside an HTML comment links nothing, so no token verdict is given', () => {
  const files = fixture();
  files.set('board.dc.html', '<!-- <link rel="stylesheet" href="ds/acme/tokens.css"> --><style>.x { color: var(--brnd); }</style>');
  assert.deepEqual(installedTokenFindings(files), []);
});
test('data-href is not an href', () => {
  const files = fixture();
  files.set('board.dc.html', '<link rel="stylesheet" data-href="ds/acme/tokens.css"><div style="color: var(--brnd)"></div>');
  assert.deepEqual(installedTokenFindings(files), []);
});
test('a stylesheet the artboard does not link does not declare tokens for it', () => {
  const files = fixture();
  files.set('unused.css', ':root { --brnd: pink; }');
  files.set('board.dc.html', linked('color: var(--brnd)'));
  const found = unknown(files);
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /--brnd \(did you mean --brand\?\)/);
});
test('a README in the system copy does not declare tokens', () => {
  const files = fixture();
  files.set('ds/acme/README.md', 'Example:\n\n```css\n:root { --brnd: pink; }\n```\n');
  files.set('board.dc.html', linked('color: var(--brnd)'));
  assert.equal(unknown(files).length, 1);
});
test('visible text that spells var(--x) is not a CSS use', () => {
  const files = fixture();
  files.set('board.dc.html', '<link rel="stylesheet" href="ds/acme/tokens.css"><p>Example: var(--brnd)</p>');
  assert.deepEqual(installedTokenFindings(files), []);
});
test('uses in <style> and in a stylesheet the artboard links are checked; script text is not', () => {
  const files = fixture();
  files.set('pages/page.css', '.card { color: var(--accnt); }');
  files.set('pages/board.dc.html', '<link rel="stylesheet" href="../ds/acme/tokens.css"><link rel="stylesheet" href="./page.css">' +
    '<style>.x { background: var(--brnd); }</style><script>x = "var(--from-script)";</script>');
  const found = unknown(files);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'pages/board.dc.html');
  assert.match(found[0]!.message, /--accnt/);
  assert.match(found[0]!.message, /--brnd/);
  assert.doesNotMatch(found[0]!.message, /--from-script/);
});
test('an unreadable dependency or a computed property name is reported as not verified, not as unknown tokens', () => {
  const cases = [
    '<link rel="stylesheet" href="missing.css">',
    '<link rel="stylesheet" href="https://cdn.example.com/theme.css">',
    '<script src="lib/theme.js"></script>',
    '<script>for (const [k, v] of entries) el.style.setProperty(k, v);</script>',
  ];
  for (const extra of cases) {
    const files = fixture();
    files.set('board.dc.html', '<script src="./support.js"></script>' + linked('color: var(--brnd)') + extra);
    const findings = installedTokenFindings(files).filter(x => x.file === 'board.dc.html');
    assert.equal(findings.length, 1, extra);
    assert.equal(findings[0]!.level, 'info', extra);
    assert.match(findings[0]!.message, /^Token references not verified/, extra);
  }
});
test('support.js and Google Fonts do not stop a verdict, and a linked script declares what it sets', () => {
  const files = fixture();
  files.set('lib/theme.js', 'document.documentElement.style.setProperty("--theme-gap", "4px");');
  files.set('board.dc.html', '<script src="./support.js"></script><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">' +
    '<script src="lib/theme.js"></script>' + linked('gap: var(--theme-gap); color: var(--brnd)'));
  const found = unknown(files);
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /--brnd/);
  assert.doesNotMatch(found[0]!.message, /--theme-gap/);
});
test('a commented-out, data-href or script-text link does not make a collision', () => {
  const alpha = '<link rel="stylesheet" href="ds/alpha/tokens.css">';
  for (const beta of ['<!-- <link rel="stylesheet" href="ds/beta/tokens.css"> -->', '<link rel="stylesheet" data-href="ds/beta/tokens.css">',
    '<script>const s = \'<link rel="stylesheet" href="ds/beta/tokens.css">\';</script>']) {
    assert.deepEqual(installedTokenFindings(pair(alpha + beta)).filter(x => x.message.startsWith('Token collision')), [], beta);
  }
});

/* Two installed copies whose bundles assign the same global (#69). */
const bundle = (namespace: string, component = 'Button') => `/* @ds-bundle: {"format":1,"namespace":"${namespace}","components":[{"name":"${component}"}]} */\nwindow.${namespace} = {};\n`;
function bundles(artboard: string, alpha = bundle('Acme'), beta = bundle('Acme', 'Card')) {
  const files = pair(artboard, sourceA);
  files.set('ds/alpha/components/bundle.js', alpha);
  files.set('ds/beta/components/bundle.js', beta);
  return files;
}
const bothScripts = '<script src="ds/alpha/components/bundle.js"></script><script src="ds/beta/components/bundle.js"></script>';
const collisions = (files: Map<string, string>) => TYPES.design.check(files).filter(x => x.message.startsWith('Bundle collision'));
test('an artboard that loads two copies whose bundles assign the same global is warned', () => {
  const files = bundles(bothScripts);
  const before = [...files];
  const found = collisions(files);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'board.html');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /window\.Acme/);
  assert.match(found[0]!.message, /ds\/alpha\/ and ds\/beta\//);
  assert.deepEqual([...files], before, 'check changes nothing');
});
test('the warning does not depend on which copy is loaded first, nor on folders above the artboard', () => {
  const reversed = collisions(bundles('<script src="ds/beta/components/bundle.js"></script><script src="ds/alpha/components/bundle.js"></script>'));
  assert.equal(reversed.length, 1);
  assert.match(reversed[0]!.message, /ds\/alpha\/ and ds\/beta\//);
  const files = bundles('');
  files.delete('board.html');
  files.set('pages/board.html', '<script src="../ds/alpha/components/bundle.js"></script><script src="../ds/beta/components/bundle.js"></script>');
  assert.equal(collisions(files)[0]?.file, 'pages/board.html');
});
test('distinct globals, one bundle, separate artboards, headerless or unrecorded bundles are not warned', () => {
  assert.deepEqual(collisions(bundles(bothScripts, bundle('Alpha'), bundle('Beta'))), []);
  assert.deepEqual(collisions(bundles('<script src="ds/alpha/components/bundle.js"></script>')), []);
  const apart = bundles('<script src="ds/alpha/components/bundle.js"></script>');
  apart.set('other.html', '<script src="ds/beta/components/bundle.js"></script>');
  assert.deepEqual(collisions(apart), []);
  assert.deepEqual(collisions(bundles(bothScripts, 'window.Acme = {};\n', bundle('Acme'))), [], 'no header: the global is not known');
  const unrecorded = bundles(bothScripts);
  const index = JSON.parse(unrecorded.get('canvas.json')!);
  index.designSystems = index.designSystems.slice(0, 1);
  unrecorded.set('canvas.json', JSON.stringify(index));
  assert.deepEqual(collisions(unrecorded), []);
  assert.deepEqual(collisions(bundles(`<!-- ${bothScripts} -->`)), [], 'scripts in a comment are not loaded');
});

/* A design system taken off the canvas while an artboard still uses it (#69, T69-5). */
const uses = '<link rel="stylesheet" href="ds/acme/tokens.css"><script src="ds/acme/components/bundle.js"></script><div style="color: var(--brand)"></div>';
function inUse(artboard = uses) {
  const files = fixture();
  files.set('ds/acme/components/bundle.js', '/* @ds-bundle {"namespace":"Acme"} */\nwindow.Acme = {};\n');
  files.set('board.html', artboard);
  return files;
}
const removed = (files: Map<string, string>) => TYPES.design.check(files).filter(x => /^(Removed design system|Missing design system file)/.test(x.message));
test('an artboard that still loads a design system whose copy and record are gone is warned, naming what it loads', () => {
  const files = inUse();
  for (const path of [...files.keys()]) if (path.startsWith('ds/')) files.delete(path);
  files.set('canvas.json', JSON.stringify({ ...JSON.parse(files.get('canvas.json')!), designSystems: [] }));
  const before = [...files];
  const found = removed(files);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'board.html');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /^Removed design system in use: /);
  assert.match(found[0]!.message, /ds\/acme\/tokens\.css/);
  assert.match(found[0]!.message, /ds\/acme\/components\/bundle\.js/);
  assert.deepEqual([...files], before, 'check changes nothing');
});
test('one file the copy no longer has is named on the artboard that loads it, also from a folder below', () => {
  const files = inUse();
  files.delete('ds/acme/components/bundle.js');
  files.delete('board.html');
  files.set('pages/board.html', uses.replaceAll('"ds/', '"../ds/'));
  const found = removed(files);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'pages/board.html');
  assert.match(found[0]!.message, /^Missing design system file: /);
  assert.match(found[0]!.message, /ds\/acme\/components\/bundle\.js/);
  assert.doesNotMatch(found[0]!.message, /tokens\.css/);
  // ds-sync only compares the files a copy still has, so it cannot bring this one back.
  assert.doesNotMatch(found[0]!.message, /ds-sync/);
  assert.match(found[0]!.message, /from the system's own folder/);
  assert.match(found[0]!.message, /install the system again/);
});
test('a canvas.json with no designSystems key still warns about an artboard that loads a removed copy', () => {
  const files = inUse();
  for (const path of [...files.keys()]) if (path.startsWith('ds/')) files.delete(path);
  const { designSystems: _, ...canvas } = JSON.parse(files.get('canvas.json')!);
  files.set('canvas.json', JSON.stringify(canvas));
  const found = removed(files);
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /^Removed design system in use: /);
  assert.match(found[0]!.message, /ds\/acme\/tokens\.css/);
});
test('an artboard whose design system files are all there, or that loads none, is not warned', () => {
  assert.deepEqual(removed(inUse()), []);
  assert.deepEqual(removed(inUse('<link rel="stylesheet" href="https://example.com/ds/acme/tokens.css"><div></div>')), []);
  assert.deepEqual(removed(inUse(`<!-- ${uses} -->`)), [], 'tags in a comment load nothing');
  const files = inUse();
  files.set('ds/acme/README.md', 'Load ds/acme/missing.css');
  assert.deepEqual(removed(files), [], 'only the artboards are read');
});
test('tags in a <template> or in a script of a non-JavaScript type load nothing, so they are not warned', () => {
  const gone = (artboard: string) => {
    const files = inUse(artboard);
    for (const path of [...files.keys()]) if (path.startsWith('ds/')) files.delete(path);
    files.set('canvas.json', JSON.stringify({ ...JSON.parse(files.get('canvas.json')!), designSystems: [] }));
    return removed(files);
  };
  assert.deepEqual(gone(`<template><link rel="stylesheet" href="ds/acme/tokens.css"><script src="ds/acme/components/bundle.js"></script></template><div></div>`), []);
  assert.deepEqual(gone(`<template><template></template><link rel="stylesheet" href="ds/acme/tokens.css"></template>`), [], 'a nested template closes only itself');
  assert.deepEqual(gone(`<TEMPLATE><script>"</template>"</script><link rel="stylesheet" href="ds/acme/tokens.css"></TEMPLATE>`), [], 'a </template> inside a script ends nothing');
  for (const type of ['application/json', 'text/plain', 'importmap', 'speculationrules', ' ', 'text/javascript; charset=utf-8', 'text/babel']) {
    assert.deepEqual(gone(`<script type="${type}" src="ds/acme/components/bundle.js"></script>`), [], `type="${type}" is a data block`);
  }
  for (const type of ['', 'module', 'text/javascript', ' TEXT/JavaScript ', 'application/ecmascript']) {
    assert.equal(gone(`<script type="${type}" src="ds/acme/components/bundle.js"></script>`).length, 1, `type="${type}" loads`);
  }
  assert.equal(gone('<script language="javascript" src="ds/acme/components/bundle.js"></script>').length, 1, 'language="javascript" loads');
  assert.deepEqual(gone('<script language="vbscript" src="ds/acme/components/bundle.js"></script>'), [], 'language="vbscript" does not');
  assert.deepEqual(gone('<script nomodule src="ds/acme/components/bundle.js"></script>'), [], 'a browser with modules skips a nomodule script');
  const after = gone(`<template><link rel="stylesheet" href="ds/acme/old.css"></template><link rel="stylesheet" href="ds/acme/tokens.css">`);
  assert.equal(after.length, 1, 'a tag after the template still counts');
  assert.match(after[0]!.message, /ds\/acme\/tokens\.css/);
  assert.doesNotMatch(after[0]!.message, /old\.css/);
});
test('a tag whose path differs from the file only in case is warned: files are read by their exact name, so it fails on a case-sensitive disk', () => {
  const files = inUse(uses.replace('components/bundle.js', 'components/BUNDLE.js'));
  const found = removed(files);
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /^Missing design system file: /);
  assert.match(found[0]!.message, /ds\/acme\/components\/BUNDLE\.js/);
  assert.match(found[0]!.message, /ds\/acme\/components\/bundle\.js/, 'names the file that is there');
  assert.match(found[0]!.message, /only in case/);
  assert.deepEqual(removed(inUse()), [], 'the exact name is not warned');
});

/* An active embedded stylesheet can import more local styles (#72). */
test('leading imports in active style elements contribute their declarations and their own token uses', () => {
  const files = new Map<string, string>([
    ['canvas.json', JSON.stringify({ designSystems: [{ namespace: 'acme' }] })],
    ['ds/acme/tokens.css', ':root { --brand: red; }'],
    ['pages/local.css', '/* first */ @import url("./nested.css"); :root { --local: red; }'],
    ['pages/nested.css', ':root { --nested: red; }'],
    ['pages/second.css', ':root { --second: blue; }'],
    ['pages/board.dc.html', '<link rel="stylesheet" href="../ds/acme/tokens.css"><style>/* lead */ @layer theme; @import "local.css"; @import url(second.css); .a { color: var(--local); padding: var(--nested); background: var(--second); }</style>'],
  ]);
  const before = [...files];
  assert.deepEqual(installedTokenFindings(files), []);
  assert.deepEqual([...files], before);
  files.set('pages/nested.css', ':root { --nested: red; } .bad { color: var(--typo); }');
  const found = unknown(files);
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /--typo/);
  assert.doesNotMatch(found[0]!.message, /--local|--nested|--second/);
});

test('late imports, style attributes, non-CSS and inert style elements do not load stylesheets', () => {
  for (const markup of [
    '<style>.x { color: red; } @import "local.css";</style>',
    '<div style=\'@import "local.css";\'></div>',
    '<template><style>@import "local.css";</style></template>',
    '<noscript><style>@import "local.css";</style></noscript>',
    '<style type="text/plain">@import "local.css";</style>',
    '<style>@media all { @import "local.css"; }</style>',
    '<style>.x::before { content: \'@import "local.css";\'; }</style>',
  ]) {
    const files = new Map<string, string>([
      ['canvas.json', JSON.stringify({ designSystems: [{ namespace: 'acme' }] })],
      ['ds/acme/tokens.css', ':root { --brand: red; }'],
      ['local.css', ':root { --local: red; }'],
      ['board.html', linked('color: var(--local)') + markup],
    ]);
    const found = unknown(files);
    assert.equal(found.length, 1, markup);
    assert.match(found[0]!.message, /--local/, markup);
  }
});

test('unreadable or conditional leading imports in an embedded stylesheet are not guessed at', () => {
  for (const markup of [
    '<style>@import "missing.css";</style>',
    '<style>@import "https://example.invalid/remote.css";</style>',
    '<style>@import "local.css" print;</style>',
    '<style>@import "local.css" supports(display: grid);</style>',
    '<style>@import "local.css" layer(theme);</style>',
    '<style media="print">@import "local.css";</style>',
    '<style>@import url("escaped\\2e css");</style>',
    '<style>@im\\70ort "local.css";</style>',
  ]) {
    const files = new Map<string, string>([
      ['canvas.json', JSON.stringify({ designSystems: [{ namespace: 'acme' }] })],
      ['ds/acme/tokens.css', ':root { --brand: red; }'],
      ['local.css', ':root { --local: red; }'],
      ['board.html', linked('color: var(--local)') + markup],
    ]);
    const before = [...files];
    const findings = installedTokenFindings(files);
    assert.equal(findings.length, 1, markup);
    assert.equal(findings[0]!.level, 'info', markup);
    assert.match(findings[0]!.message, /^Token references not verified/, markup);
    assert.deepEqual([...files], before, 'check changes nothing');
  }
});

test('an embedded import chain is cycle-safe and does not follow late imports in the imported file', () => {
  const files = new Map<string, string>([
    ['canvas.json', JSON.stringify({ designSystems: [{ namespace: 'acme' }] })],
    ['ds/acme/tokens.css', ':root { --brand: red; }'],
    ['local.css', '@import "nested.css"; .x { color: var(--known); } @import "late.css";'],
    ['nested.css', '@import "local.css"; :root { --known: red; }'],
    ['late.css', ':root { --late: red; }'],
    ['board.html', linked('color: var(--late); padding: var(--known)') + '<style>@import "local.css";</style>'],
  ]);
  const found = unknown(files);
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /--late/);
  assert.doesNotMatch(found[0]!.message, /--known/);
});
