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
