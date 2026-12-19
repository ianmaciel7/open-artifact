import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptySystemIndex, generateSystemFiles } from '../src/index.ts';

const fixture = (bundle: string) => new Map<string, string>([
  ['design-system.json', JSON.stringify({ ...emptySystemIndex('Fixture'), namespace: 'Demo' })],
  ['README.md', '# Fixture\n\nUse real components.'],
  ['components/bundle.js', bundle],
  ['components/Button/README.md', 'An actual runtime button.'],
  ['components/Specimen/README.md', 'A documentation-only specimen.'],
  ['components/Specimen/preview.html', '<div>Typography specimen.</div>'],
]);

test('references only declared exports while still indexing documentation-only specimens', () => {
  const files = fixture('/* @ds-bundle: {"format":1,"namespace":"Demo","components":[{"name":"Button"}]} */\nwindow.Demo = { Button() {} };');
  const out = generateSystemFiles({ files });
  assert.match(out['api/components/Button.md'] ?? '', /Demo\.Button/);
  assert.match(out['README.md'] ?? '', /const \{ Button \} = window\.Demo/);
  const specimen = out['api/components/Specimen.md'] ?? '';
  assert.doesNotMatch(specimen, /Demo\.Specimen|x-import/);
  assert.match(specimen, /documentation-only specimen/);
  assert.match(out['api/README.md'] ?? '', /api\/components\/Specimen\.md/);
});

test('keeps generated imports for older bundles that do not have an export header', () => {
  const files = fixture('window.Demo = { Button() {}, Specimen() {} };');
  const out = generateSystemFiles({ files });
  assert.match(out['api/components/Specimen.md'] ?? '', /Demo\.Specimen/);
});
