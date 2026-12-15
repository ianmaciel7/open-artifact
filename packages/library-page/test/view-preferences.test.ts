import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NO_FILTERS, type Filters } from '../src/filters.ts';
import { readFilters, readLayout, rememberFilters, rememberLayout, scopedViewStorage, viewScope } from '../src/view-preferences.ts';

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

describe('library view preferences', () => {
  it('round trips every filter and layout, including the no-project sentinel', () => {
    const storage = memoryStorage();
    const filters: Filters = { sort: 'name', types: ['docs'], projects: [''], date: 'today', sharing: 'shared', site: 'cloud', pinned: true };
    rememberFilters(storage, filters);
    rememberLayout(storage, 'list');
    assert.deepEqual(readFilters(storage), filters);
    assert.equal(readLayout(storage), 'list');
    rememberFilters(storage, NO_FILTERS);
    rememberLayout(storage, 'grid');
    assert.deepEqual(readFilters(storage), NO_FILTERS);
    assert.equal(readLayout(storage), 'grid');
  });

  it('restores the old local site selection and layout only in its existing namespace', () => {
    const storage = memoryStorage();
    storage.setItem('open-artifacts.site-view', 'cloud');
    storage.setItem('open-artifacts.view', 'list');
    assert.deepEqual(readFilters(storage), { ...NO_FILTERS, sharing: 'shared', site: 'cloud' });
    assert.equal(readLayout(storage), 'list');
    const scoped = scopedViewStorage(storage, 'user:alice');
    assert.deepEqual(readFilters(scoped), NO_FILTERS);
    assert.equal(readLayout(scoped), 'grid');
    rememberFilters(storage, NO_FILTERS);
    assert.equal(storage.getItem('open-artifacts.site-view'), '');
  });

  it('falls back safely from invalid JSON, wrong shapes and invalid fields', () => {
    const storage = memoryStorage();
    for (const invalid of ['{', 'null', '42', '[]', '"name"']) {
      storage.setItem('open-artifacts.filters.v1', invalid);
      assert.deepEqual(readFilters(storage), NO_FILTERS);
    }
    storage.setItem('open-artifacts.filters.v1', JSON.stringify({
      sort: 'removed', date: 'invalid', sharing: 'private', site: 'unexpected',
      types: ['docs', 'docs', '', 3], projects: ['', '', 4, '/work/a'], pinned: 'true',
    }));
    assert.deepEqual(readFilters(storage), { ...NO_FILTERS, types: ['docs'], projects: ['', '/work/a'], sharing: 'private' });
    storage.setItem('open-artifacts.filters.v1', JSON.stringify({ sort: 'name', pinned: true, types: 'docs', projects: {} }));
    assert.deepEqual(readFilters(storage), { ...NO_FILTERS, sort: 'name', pinned: true });
    storage.setItem('open-artifacts.view', 'obsolete');
    assert.equal(readLayout(storage), 'grid');
  });

  it('does not throw or write unrelated state when storage is blocked', () => {
    const blocked = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    for (const storage of [null, undefined, blocked]) {
      assert.deepEqual(readFilters(storage), NO_FILTERS);
      assert.equal(readLayout(storage), 'grid');
      assert.doesNotThrow(() => rememberFilters(storage, { ...NO_FILTERS, sort: 'name' }));
      assert.doesNotThrow(() => rememberLayout(storage, 'list'));
    }
  });

  it('scopes a non-empty account id to its user and anything else to visitors', () => {
    assert.equal(viewScope('alice'), 'user:alice');
    for (const missing of ['', undefined, null, 42, {}]) assert.equal(viewScope(missing), 'visitor');
    const storage = memoryStorage();
    rememberFilters(scopedViewStorage(storage, viewScope('')), { ...NO_FILTERS, pinned: true });
    assert.deepEqual(readFilters(scopedViewStorage(storage, viewScope('alice'))), NO_FILTERS);
    assert.equal(readFilters(scopedViewStorage(storage, viewScope(undefined))).pinned, true);
  });

  it('keeps namespaces apart even with punctuation in account IDs', () => {
    const storage = memoryStorage();
    const a = scopedViewStorage(storage, 'user:a:b');
    const b = scopedViewStorage(storage, 'user:a%3Ab');
    const visitor = scopedViewStorage(storage, 'visitor');
    rememberFilters(a, { ...NO_FILTERS, sort: 'name', pinned: true });
    rememberLayout(a, 'list');
    assert.deepEqual(readFilters(b), NO_FILTERS);
    assert.deepEqual(readFilters(visitor), NO_FILTERS);
    assert.deepEqual(readFilters(scopedViewStorage(storage, 'user:a:b')), { ...NO_FILTERS, sort: 'name', pinned: true });
    assert.equal(readLayout(a), 'list');
    assert.equal(readLayout(b), 'grid');
  });
});
