import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assetKey, buildManifest, emptySystemIndex, indexedUploads, listAssets, normalizeSystemIndex } from '../src/index.ts';

const BLOB = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const record = (name: string, blob = BLOB) => ({ name, blob, size: 12, type: 'image/svg+xml' });
const group = (name: string, file = 'mark.svg') => ({ name, order: [file], files: { [file]: record(file) } });

test('keeps explicitly ordered groups first and mixes all unlisted groups by name', () => {
  const index = normalizeSystemIndex({
    ...emptySystemIndex('Acme'),
    groups: ['Pinned', 'Zeta'],
    assetGroups: {
      Zulu: group('Zulu'),
      Zeta: group('Zeta'),
      Pinned: group('Pinned'),
      Beta: group('Beta'),
      [assetKey('Équipe')]: group('Équipe'),
    },
  });
  const files = new Map([['assets/Alpha/a.svg', ''], ['assets/Other/README.md', '# Other']]);
  const before = JSON.stringify(index);
  const expected = ['Pinned', 'Zeta', 'Alpha', 'Beta', 'Other', 'Zulu', 'Équipe'];
  assert.deepEqual(listAssets(index, files.keys()).map((g) => g.name), expected);
  assert.deepEqual(buildManifest(index, files).assetGroups.map((g) => g.name), expected);
  assert.equal(JSON.stringify(index), before);
});

test('unlisted index insertion and physical file insertion order do not change the group order', () => {
  for (const entries of [
    [['Zulu', group('Zulu')], ['Alpha', group('Alpha')]],
    [['Alpha', group('Alpha')], ['Zulu', group('Zulu')]],
  ] as const) {
    const index = normalizeSystemIndex({ ...emptySystemIndex('Acme'), assetGroups: Object.fromEntries(entries) });
    for (const paths of [['assets/Yankee/y.svg', 'assets/Bravo/b.svg'], ['assets/Bravo/b.svg', 'assets/Yankee/y.svg']]) {
      assert.deepEqual(listAssets(index, paths).map((g) => g.name), ['Alpha', 'Bravo', 'Yankee', 'Zulu']);
      assert.deepEqual(buildManifest(index, new Map<string, string>(paths.map((path) => [path, '']))).assetGroups.map((g) => g.name), ['Alpha', 'Bravo', 'Yankee', 'Zulu']);
    }
  }
});

test('an explicitly listed legacy alias keeps its group position, without changing item or upload precedence', () => {
  const name = 'Café';
  const canonical = assetKey(name);
  const index = normalizeSystemIndex({
    ...emptySystemIndex('Acme'),
    groups: [name, 'Missing~20Group'],
    assetGroups: {
      [canonical]: { name, order: ['mark.svg', 'physical.svg'], files: { 'mark.svg': record('mark.svg', OTHER), 'physical.svg': record('physical.svg', OTHER) } },
      [name]: { name, order: ['mark.svg', 'physical.svg'], files: { 'mark.svg': record('mark.svg'), 'physical.svg': record('physical.svg') } },
      Zulu: group('Zulu'),
    },
  });
  const files = new Map([['assets/Alpha/a.svg', ''], ['assets/Café/physical.svg', '']]);
  const before = JSON.stringify(index);
  const groups = listAssets(index, files.keys());
  assert.deepEqual(groups.map((g) => g.name), [name, 'Missing Group', 'Alpha', 'Zulu']);
  assert.equal(groups[0]?.items.find((item) => item.name === 'mark.svg')?.blob, BLOB);
  assert.equal(groups[0]?.items.find((item) => item.name === 'physical.svg')?.path, 'assets/Café/physical.svg');
  assert.equal(groups[0]?.items.find((item) => item.name === 'physical.svg')?.blob, undefined);
  const manifest = buildManifest(index, files);
  assert.deepEqual(manifest.assetGroups.map((g) => g.name), [name, 'Alpha', 'Zulu']);
  assert.deepEqual(manifest.assetGroups[0]?.files, [{ path: 'assets/Café/mark.svg', id: BLOB }]);
  assert.equal(indexedUploads(index).get('assets/Café/mark.svg')?.blob, BLOB);
  assert.equal(JSON.stringify(index), before);
});
