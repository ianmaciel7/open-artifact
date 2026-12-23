import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkDesignSystem, editingModeOf, emptySystemIndex, generateSystemFiles, SYSTEM_VERSION } from '../src/index.ts';

/** A small system whose index has version `v` (and `extra` keys). */
function system(v: unknown, extra: Record<string, unknown> = {}): Map<string, string> {
  const index = { ...emptySystemIndex('Acme', new Date('2026-12-01T00:00:00Z')), v, ...extra };
  return new Map([
    ['design-system.json', JSON.stringify(index)],
    ['tokens.json', JSON.stringify({ color: { tokens: [{ name: 'ink', value: '#111111' }] } })],
    ['README.md', '# Acme\n'],
  ]);
}

const indexErrors = (files: Map<string, string>) => checkDesignSystem(files).filter((f) => f.file === 'design-system.json' && f.level === 'error');

describe('the index version', () => {
  it('reads the current version without an index error', () => {
    assert.equal(SYSTEM_VERSION, 3);
    assert.deepEqual(indexErrors(system(3)), []);
  });

  it('refuses a newer version than this one reads, naming both', () => {
    const errors = indexErrors(system(4));
    assert.equal(errors.length, 1, JSON.stringify(errors));
    assert.match(errors[0]!.message, /version 4/);
    assert.match(errors[0]!.message, /newer/);
    assert.match(errors[0]!.message, /version 3/);
  });

  it('still refuses an older version or another layout', () => {
    for (const files of [system(2), system('3'), system(3, { layout: 'bundle' })]) {
      const errors = indexErrors(files);
      assert.equal(errors.length, 1, JSON.stringify(errors));
      assert.match(errors[0]!.message, /Expected version 3 with layout "files"/);
    }
  });

  it('generates nothing for a newer version, so its files stay as they are', () => {
    assert.deepEqual(generateSystemFiles({ files: system(4) }), {});
    assert.ok('manifest.json' in generateSystemFiles({ files: system(3) }));
  });
});

describe('editingModeOf', () => {
  it('lets the page edit a current index, unless it says off or code', () => {
    assert.equal(editingModeOf(JSON.stringify(emptySystemIndex('Acme'))), null);
    assert.equal(editingModeOf(JSON.stringify({ ...emptySystemIndex('Acme'), editing: 'off' })), 'off');
    assert.equal(editingModeOf(JSON.stringify({ ...emptySystemIndex('Acme'), editing: 'code' })), 'code');
  });

  it('opens a newer version read-only, whatever its editing says', () => {
    assert.equal(editingModeOf(JSON.stringify({ ...emptySystemIndex('Acme'), v: 4 })), 'newer');
    assert.equal(editingModeOf(JSON.stringify({ ...emptySystemIndex('Acme'), v: 4, editing: 'code' })), 'newer');
  });

  it('opens an index it cannot read read-only', () => {
    const { createdOnFiles: _, ...unmarked } = emptySystemIndex('Acme');
    for (const text of [undefined, '{', '[]', JSON.stringify(unmarked), JSON.stringify({ ...emptySystemIndex('Acme'), v: 2 }), JSON.stringify({ ...emptySystemIndex('Acme'), layout: 'bundle' })]) {
      assert.equal(editingModeOf(text), 'index', String(text));
    }
  });
});
