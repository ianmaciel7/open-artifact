// Creating a design system, and regenerating one that came from elsewhere, without losing a person's files (#64).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkDesignSystem, emptySystemIndex, generateSystemFiles, isGeneratedPath, USAGE_END, USAGE_START } from '../src/index.ts';

/** Applies a generate result to `files`, as `open-artifacts generate` does on disk. */
function apply(files: Map<string, string>, out: Record<string, string | null>): void {
  for (const [path, text] of Object.entries(out)) {
    if (text === null) files.delete(path);
    else files.set(path, text);
  }
}

/** The paths a generate result would change. */
function changes(files: ReadonlyMap<string, string>, out: Record<string, string | null>): string[] {
  return Object.entries(out).filter(([path, text]) => text !== (files.get(path) ?? null)).map(([path]) => path);
}

const BUNDLE = '/* @ds-bundle: {"format":1,"namespace":"Acme","components":[{"name":"Button"}]} */\nwindow.Acme = {};\n';

describe('creating a design system from scratch', () => {
  it('generates a system that checks clean and is then up to date', () => {
    const files = new Map([['design-system.json', `${JSON.stringify(emptySystemIndex('Acme UI'), null, 2)}\n`]]);
    apply(files, generateSystemFiles({ files }));
    assert.ok(files.has('manifest.json') && files.has('api/README.md') && files.has('api/tokens.md'));
    assert.deepEqual(checkDesignSystem(files).filter((f) => f.level === 'error'), []);
    assert.deepEqual(changes(files, generateSystemFiles({ files })), []);
  });
});

describe('generated paths', () => {
  it('names only the files the generator writes', () => {
    for (const path of ['tokens.css', 'manifest.json', 'api/README.md', 'api/tokens.md', 'api/assets.md', 'api/icons.md',
      'api/components/Button.md', 'api/components/Gone.md', 'api/assets/Logos.md', 'api/assets/group-2.md']) {
      assert.equal(isGeneratedPath(path), true, path);
    }
    for (const path of ['api/vendor-notes.md', 'api/reference/intent.txt', 'api/components/notes.txt', 'api/components/my notes.md',
      'api/components/Button/README.md', 'api/assets/Logos/README.md', 'api/diagram.png', 'tokens.json', 'README.md', 'components/Button/README.md']) {
      assert.equal(isGeneratedPath(path), false, path);
    }
  });
});

describe('regenerating a system that came from elsewhere', () => {
  const system = (): Map<string, string> => new Map([
    ['design-system.json', JSON.stringify({ ...emptySystemIndex('Acme UI'), namespace: 'Acme', convertedFrom: { kind: 'claude', at: '2026-12-01T00:00:00Z' } })],
    ['README.md', `# Acme UI\n\nWritten by a person.\n\n${USAGE_START}\nold block\n${USAGE_END}\n`],
    ['components/bundle.js', BUNDLE],
    ['components/Button/preview.html', '<!-- @dsCard height=120 group="Actions" -->\n<div></div>\n'],
    ['api/components/Gone.md', 'a card of a component that is gone'],
    ['api/assets/Old.md', 'a card of an asset group that is gone'],
    ['api/vendor-notes.md', '# Vendor notes\n\nImported with the system.\n'],
    ['api/reference/intent.txt', 'why the tokens are named so'],
    ['api/diagram.png', '\u0089PNG\r\n\u001a\n\u0000binary'],
  ]);

  it('removes stale generated cards and keeps files the generator does not write', () => {
    const files = system();
    const out = generateSystemFiles({ files });
    assert.equal(out['api/components/Gone.md'], null);
    assert.equal(out['api/assets/Old.md'], null);
    for (const path of ['api/vendor-notes.md', 'api/reference/intent.txt', 'api/diagram.png']) assert.ok(!(path in out), `${path} must be left alone`);
    assert.ok(out['api/components/Button.md']);
  });

  it('is idempotent: a second run changes nothing and brings nothing back', () => {
    const files = system();
    const before = new Map(files);
    apply(files, generateSystemFiles({ files }));
    for (const path of ['api/vendor-notes.md', 'api/reference/intent.txt', 'api/diagram.png']) assert.equal(files.get(path), before.get(path), path);
    assert.match(files.get('README.md') ?? '', /^# Acme UI\n\nWritten by a person\.\n/);
    assert.deepEqual(changes(files, generateSystemFiles({ files })), []);
    assert.ok(!files.has('api/components/Gone.md') && !files.has('api/assets/Old.md'));
    assert.equal(files.get('README.md')?.split(USAGE_START).length, 2, 'one usage block');
  });

  it('writes nothing over an index that is not yet a system kept in files', () => {
    const person = { 'api/components/Button.md': '# Button (written by a person)\n', 'api/vendor-notes.md': 'notes', 'manifest.json': '{"kept":true}\n' };
    const legacy = [
      { title: 'Old', content: { tokens: {} } },
      { ...emptySystemIndex('Old'), createdOnFiles: undefined },
      { ...emptySystemIndex('Old'), createdOnFiles: 'yes' },
      { ...emptySystemIndex('Old'), v: 2 },
      { ...emptySystemIndex('Old'), layout: 'inline' },
      { ...emptySystemIndex('Old'), content: { 'README.md': '# Old' } },
      [],
    ];
    for (const index of legacy) {
      const files = new Map([['design-system.json', JSON.stringify(index)], ['README.md', '# Old\n'], ...Object.entries(person)]);
      assert.deepEqual(generateSystemFiles({ files }), {}, JSON.stringify(index));
    }
  });
});
