/**
 * The library opens on the site the person last narrowed it to ("Shared on <site>"): someone who keeps only what is on
 * one site sees just that each time, and showing every artifact again forgets it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PageApi } from '../src/api.ts';
import { NO_FILTERS, type Filters } from '../src/filters.ts';
import { scopedViewStorage } from '../src/view-preferences.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import { pageView } from '../src/library/shape.ts';
import type { PageArtifact } from '../src/library/routes.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, vars) => fill(en[key] ?? key, vars);

function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
}

const artifact = (id: string, change: Partial<PageArtifact> = {}): PageArtifact => ({
  ...pageView({ id, root: `/tmp/${id}`, type: 'design', createdAt: '2026-01-01T00:00:00.000Z', contentAt: '2026-01-02T00:00:00.000Z' }, 'test'),
  ...change,
});

function store(storage: PageHost['storage'], artifacts: PageArtifact[] = []) {
  const api: PageApi = {
    list: async () => ({ artifacts, types: [] }),
    open: async () => ({ url: '', sessionId: '', title: '' }),
    preview: async () => null,
    update: async () => { throw new Error('no'); },
    remove: async () => ({ trash: '', path: '' }),
    restore: async () => { throw new Error('no'); },
    saveThumbnail: async () => null,
    thumbnailUrl: () => '',
    events: () => null,
  };
  const host: PageHost = {
    canCreate: () => true,
    create: () => {},
    away: () => false,
    pendingWindow: () => null,
    show: async () => ({ sessionGone: false }),
    copy: async () => {},
    visible: () => true,
    folderLink: (id) => `http://127.0.0.1:1/#folder/${id}`,
    storage,
  };
  return createPageStore({ api, host, t, eventDelayMs: 0 });
}

describe('the library’s site view', () => {
  it('opens with nothing picked when no site was kept', () => {
    assert.deepEqual(store(memoryStorage()).getState().filters, NO_FILTERS);
    assert.deepEqual(store(null).getState().filters, NO_FILTERS);
  });

  it('keeps the site the list was narrowed to, and opens on it next time', () => {
    const storage = memoryStorage();
    const first = store(storage);
    first.getState().setFilters({ ...first.getState().filters, sharing: 'shared', site: 'cloud' });
    const next = store(storage).getState().filters;
    assert.equal(next.sharing, 'shared');
    assert.equal(next.site, 'cloud');
  });

  it('other filters leave the kept site alone; showing everything again forgets it', () => {
    const storage = memoryStorage();
    storage.setItem('open-artifacts.site-view', 'cloud');
    const page = store(storage);
    page.getState().setFilters({ pinned: true });
    assert.equal(store(storage).getState().filters.site, 'cloud');
    page.getState().setFilters({ sharing: 'any', site: null });
    assert.deepEqual(store(storage).getState().filters, { ...NO_FILTERS, pinned: true });
    page.getState().setFilters({ sharing: 'shared', site: 'cloud' });
    store(storage).getState().clearFilters();
    assert.deepEqual(store(storage).getState().filters, NO_FILTERS);
  });

  it('reconstructs the store with all view preferences, but not transient search or menu state', async () => {
    const storage = memoryStorage();
    const first = store(storage);
    const filters: Filters = {
      sort: 'name', types: ['docs', 'page'], projects: ['/work/project', ''],
      date: 'week', sharing: 'shared', site: 'cloud', pinned: true,
    };
    first.getState().setFilters(filters);
    first.getState().setLayout('list');
    first.getState().openFolder('folder');
    await first.getState().reload();
    assert.deepEqual(first.getState().filters, filters);
    first.getState().setQuery('temporary');
    first.getState().setMenuFor('artifact');
    const next = store(storage);
    assert.deepEqual(next.getState().filters, filters);
    assert.equal(next.getState().layout, 'list');
    assert.equal(next.getState().query, '');
    assert.equal(next.getState().menuFor, null);
    next.getState().clearFilters();
    assert.deepEqual(store(storage).getState().filters, { ...NO_FILTERS, sort: 'name' });
    next.getState().setFilters(NO_FILTERS);
    next.getState().setLayout('grid');
    assert.deepEqual(store(storage).getState().filters, NO_FILTERS);
    assert.equal(store(storage).getState().layout, 'grid');
  });

  it('separates saved preferences for two site accounts and a signed-out visitor', () => {
    const storage = memoryStorage();
    storage.setItem('open-artifacts.site-view', 'legacy');
    storage.setItem('open-artifacts.view', 'list');
    const alice = () => store(scopedViewStorage(storage, 'user:alice'));
    const bob = () => store(scopedViewStorage(storage, 'user:bob'));
    const visitor = () => store(scopedViewStorage(storage, 'visitor'));
    alice().getState().setFilters({ sort: 'name', projects: ['/private/alice'] });
    alice().getState().setLayout('list');
    assert.deepEqual(bob().getState().filters, NO_FILTERS);
    assert.equal(bob().getState().layout, 'grid');
    assert.deepEqual(visitor().getState().filters, NO_FILTERS);
    bob().getState().setFilters({ pinned: true });
    assert.deepEqual(alice().getState().filters, { ...NO_FILTERS, sort: 'name', projects: ['/private/alice'] });
    assert.equal(alice().getState().layout, 'list');
    assert.equal(bob().getState().filters.pinned, true);
  });

  it('drops remembered types, projects and sites the loaded library no longer holds, and nothing else', async () => {
    const storage = memoryStorage();
    const saved: Filters = {
      sort: 'name', types: ['design', 'gone-type'], projects: ['/work/kept', '/work/gone'],
      date: 'week', sharing: 'shared', site: 'gone-site', pinned: true,
    };
    store(storage).getState().setFilters(saved);
    const list = [
      artifact('a', { project: '/work/kept', shares: [{ site: 'cloud', sync: 'live', url: null }] }),
      artifact('b'),
    ];
    const page = store(storage, list);
    assert.deepEqual(page.getState().filters, saved);
    await page.getState().reload();
    assert.deepEqual(page.getState().filters, { ...saved, types: ['design'], projects: ['/work/kept'], site: null });

    // Choices the library still holds stay, the no-project sentinel among them.
    const held: Filters = { ...NO_FILTERS, types: ['design'], projects: ['/work/kept', ''], sharing: 'shared', site: 'cloud' };
    store(storage).getState().setFilters(held);
    const again = store(storage, list);
    await again.getState().reload();
    assert.deepEqual(again.getState().filters, held);
  });

  it('leaves filters picked during the visit alone when the list loads', async () => {
    const page = store(memoryStorage(), [artifact('a')]);
    page.getState().setFilters({ types: ['other'] });
    await page.getState().reload();
    assert.deepEqual(page.getState().filters.types, ['other']);
  });

  it('storage that refuses leaves the choice to this visit', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const page = store(broken);
    assert.deepEqual(page.getState().filters, NO_FILTERS);
    page.getState().setFilters({ sharing: 'shared', site: 'cloud', sort: 'name' });
    page.getState().setLayout('list');
    assert.equal(page.getState().filters.site, 'cloud');
    assert.equal(page.getState().filters.sort, 'name');
    assert.equal(page.getState().layout, 'list');
  });
});
