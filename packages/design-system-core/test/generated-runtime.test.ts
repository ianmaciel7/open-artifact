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

test('reports an explicit malformed bundle header instead of inventing generated runtime imports', () => {
  for (const bundle of [
    '/* @ds-bundle: {"namespace":"Demo","components":[} */\nwindow.Demo = { Button() {} };',
    '/* @ds-bundle: {"namespace":"Demo","components":[]}\nwindow.Demo = { Button() {} };',
    '/* @ds-bundle */\nwindow.Demo = { Button() {} };',
  ]) {
    const files = fixture(bundle);
    const out = generateSystemFiles({ files });
    for (const path of ['README.md', 'api/README.md', 'api/components/Button.md', 'api/components/Specimen.md']) {
      assert.match(out[path] ?? '', /Runtime exports are not verified/);
      assert.doesNotMatch(out[path] ?? '', /window\.Demo|Demo\.Button|Demo\.Specimen|x-import/);
    }
    assert.match(out['api/components/Button.md'] ?? '', /An actual runtime button/);
    assert.match(out['api/components/Specimen.md'] ?? '', /documentation-only specimen/);
    assert.match(out['api/README.md'] ?? '', /api\/components\/Specimen\.md/);
    assert.equal(files.get('components/bundle.js'), bundle);
    // An imported system without an overview still gets an honest API index.
    files.delete('README.md');
    const withoutOverview = generateSystemFiles({ files });
    assert.equal(withoutOverview['README.md'], undefined);
    assert.match(withoutOverview['api/README.md'] ?? '', /Runtime exports are not verified/);
  }
});

test('does not mistake an unrelated comment for an explicit bundle header', () => {
  const files = fixture('/* @ds-bundle-guide: explanatory comment */\nwindow.Demo = { Button() {}, Specimen() {} };');
  const out = generateSystemFiles({ files });
  assert.match(out['api/components/Specimen.md'] ?? '', /Demo\.Specimen/);
  assert.doesNotMatch(out['api/README.md'] ?? '', /Runtime exports are not verified/);
});
