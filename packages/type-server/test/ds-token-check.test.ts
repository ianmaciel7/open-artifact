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
