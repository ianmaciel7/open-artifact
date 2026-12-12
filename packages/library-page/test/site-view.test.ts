/**
 * The library opens on the site the person last narrowed it to ("Shared on <site>"): someone who keeps only what is on
 * one site sees just that each time, and showing every artifact again forgets it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PageApi } from '../src/api.ts';
import { NO_FILTERS } from '../src/filters.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, vars) => fill(en[key] ?? key, vars);

function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
}

function store(storage: PageHost['storage']) {
  const api: PageApi = {
    list: async () => ({ artifacts: [], types: [] }),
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
    assert.deepEqual(store(storage).getState().filters, NO_FILTERS);
    storage.setItem('open-artifacts.site-view', 'cloud');
    store(storage).getState().clearFilters();
    assert.deepEqual(store(storage).getState().filters, NO_FILTERS);
  });

  it('storage that refuses leaves the choice to this visit', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const page = store(broken);
    assert.deepEqual(page.getState().filters, NO_FILTERS);
    page.getState().setFilters({ sharing: 'shared', site: 'cloud' });
    assert.equal(page.getState().filters.site, 'cloud');
  });
});
