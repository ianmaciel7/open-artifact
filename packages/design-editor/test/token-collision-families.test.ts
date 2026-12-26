import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictingTokens, swatchValue, type InstalledSystem } from '../src/lib/design-systems.ts';

const accent = { name: 'accent', value: '#0077ff' };
const system = (namespace: string, fields: Partial<InstalledSystem> = {}): InstalledSystem => ({
  namespace, title: namespace, artifact: '', version: null, copiedAt: '',
  colors: [], looks: [], styles: [], families: [], spacing: [], radius: [], ...fields,
});
const a = system('a', { colors: [accent] });
const s = system('s', { spacing: [{ name: 'accent', value: '8px' }] });
const r = system('r', { radius: [{ name: 'accent', value: '12px' }] });
const same = system('same', { colors: [accent] });
const diff = system('diff', { colors: [{ ...accent, value: '#000000' }] });
const other = system('other', { spacing: [{ name: 'gap', value: '8px' }], radius: [{ name: 'rounded', value: '12px' }] });
const themed = (name: string, value: string) => system(name, {
  colors: [accent], looks: [{ id: 'dark', name: 'dark', colors: [{ ...accent, value, variants: [value] }] }],
});
const cases: [string, InstalledSystem[], boolean][] = [
  ['single', [a], false], ['spacing', [a, s], true], ['spacing reversed', [s, a], true],
  ['radius', [a, r], true], ['radius reversed', [r, a], true], ['equal colors', [a, same], false],
  ['different colors', [a, diff], true], ['unrelated scales', [a, other], false], ['scale only', [s, r], false],
  ['two color systems + spacing', [same, s, a], true], ['different themes', [themed('t1', '#000'), themed('t2', '#fff')], true],
  ['empty', [], false],
];
for (const [name, systems, conflict] of cases) test('color swatch collision: ' + name, () => {
  const result = conflictingTokens(systems);
  assert.equal(result.has('accent'), conflict);
  assert.equal(swatchValue(accent, result), conflict ? accent.value : 'var(--accent, #0077ff)');
});
