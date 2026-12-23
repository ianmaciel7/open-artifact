/**
 * A design system installed in a deck is its copy under `project/ds/<folder>/` AND its `designSystems` record; the
 * editor's colour pickers and text styles read the copy's `tokens.json` (#71, T71-2: tokens and fonts in decks).
 * A deck missing either half got no word from `check`, though a Design canvas did.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { checkSlidesProject, newDeckIndex, serializeDeckIndex } from '../src/index.ts';

const tokens = JSON.stringify({ color: { tokens: [{ name: 'brand', value: '#112233' }] } });
function deck(records: string[], files: Record<string, string> = {}): Map<string, string> {
  const index = {
    ...newDeckIndex('Deck'),
    order: ['s1'],
    designSystems: records.map((namespace) => ({ title: namespace, namespace, artifact: `../${namespace}`, version: null, copiedAt: '2026-12-23T00:00:00Z' })),
  };
  return new Map([
    ['deck.json', serializeDeckIndex(index)],
    ['slides/s1.html', '<section id="s1" style="background:#ffffff;color:#1a1a1a"><h1>Hi</h1></section>\n'],
    ...Object.entries(files),
  ]);
}
const about = (files: Map<string, string>) => checkSlidesProject(files).filter((f) => /design system|ds\//i.test(f.message) && f.level !== 'error');

it('a record whose copy has no tokens.json is a warning on deck.json naming the file', () => {
  const found = about(deck(['acme'], { 'ds/acme/README.md': '# Acme' }));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'deck.json');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /project\/ds\/acme\/tokens\.json/);
});

it('a copy with no record is a warning on its folder, whatever files it holds', () => {
  const found = about(deck([], { 'ds/acme/tokens.json': tokens, 'ds/acme/fonts/Acme.woff2': '' }));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'ds/acme/');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /no record in deck\.json designSystems/);
});

it('a copy installed with both halves, and a deck with no system, get no such warning', () => {
  assert.deepEqual(about(deck(['acme'], { 'ds/acme/tokens.json': tokens })), []);
  assert.deepEqual(about(deck([])), []);
  const before = [...deck(['acme'])];
  checkSlidesProject(new Map(before));
  assert.deepEqual([...deck(['acme'])], before, 'check changes nothing');
});
