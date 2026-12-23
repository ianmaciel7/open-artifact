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

describe('a file at a card name the last generate did not write', () => {
  /** A system generated once, with Button and the Logos group, then given files by hand or by an import. */
  const generated = (): Map<string, string> => {
    const files = new Map([
      ['design-system.json', JSON.stringify({ ...emptySystemIndex('Acme UI'), namespace: 'Acme' })],
      ['components/bundle.js', BUNDLE],
      ['components/Button/preview.html', '<!-- @dsCard height=120 group="Actions" -->\n<div></div>\n'],
      ['components/Badge/preview.html', '<!-- @dsCard height=80 group="Display" -->\n<div></div>\n'],
      ['assets/Logos/mark.svg', '<svg/>'],
    ]);
    apply(files, generateSystemFiles({ files }));
    assert.ok(files.has('api/components/Badge.md') && files.has('api/assets/Logos.md'));
    return files;
  };

  it('keeps a component or asset card name that the previous manifest never listed', () => {
    const files = generated();
    files.set('api/components/Notes.md', '# Notes\n\nWhy the components are named so (imported).\n');
    files.set('api/assets/Brand.md', '# Brand\n\nHow to use the brand (imported).\n');
    const out = generateSystemFiles({ files });
    assert.ok(!('api/components/Notes.md' in out), 'Notes was never a component of this system');
    assert.ok(!('api/assets/Brand.md' in out), 'Brand was never an asset group of this system');
    apply(files, out);
    assert.deepEqual(changes(files, generateSystemFiles({ files })), []);
  });

  it('still removes the card of a component or asset group the previous manifest listed', () => {
    const files = generated();
    files.delete('components/Badge/preview.html');
    files.delete('assets/Logos/mark.svg');
    const out = generateSystemFiles({ files });
    assert.equal(out['api/components/Badge.md'], null);
    assert.equal(out['api/assets/Logos.md'], null);
  });

  it('applies the same rule to cards the page lists but has not read', () => {
    const files = generated();
    files.delete('components/Badge/preview.html');
    const out = generateSystemFiles({ files, listed: ['api/components/Notes.md', 'api/components/Badge.md'] });
    assert.ok(!('api/components/Notes.md' in out));
    assert.equal(out['api/components/Badge.md'], null);
  });

  it('writes manifest.json last, so a run stopped part way removes the stale cards when run again', () => {
    const files = generated();
    files.delete('components/Badge/preview.html');
    const out = generateSystemFiles({ files });
    assert.equal(Object.keys(out).at(-1), 'manifest.json');
    // Stopped before manifest.json was written: every other change applied, the old manifest kept.
    const { 'manifest.json': _manifest, ...rest } = out;
    const stopped = new Map(files);
    apply(stopped, { ...rest, 'api/components/Badge.md': stopped.get('api/components/Badge.md')! });
    assert.equal(generateSystemFiles({ files: stopped })['api/components/Badge.md'], null);
  });
});
