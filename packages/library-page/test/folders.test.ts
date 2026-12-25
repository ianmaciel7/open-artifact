/**
 * The library's folders on the page: what each view lists, the time a folder sorts by, a folder card's picture, the
 * places Move to offers, a drag of the page's own, and the store's folder actions over fake routes.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FOLDER_LIMITS } from '@openartifactsai/protocol';
import type { FolderApi, PageApi } from '../src/api.ts';
import { NO_FILTERS } from '../src/filters.ts';
import { backgroundCreate, folderCells, folderTimes, listing, moveOptions, NOT_BACKGROUND, onBackground, popupOn, refusalWords, type Entry, type FolderListQuery } from '../src/folders.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import { dragOffersLink, PAGE_MOVE_TYPE } from '../src/import-link.ts';
import { RouteError, type PageArtifact, type PageFolder } from '../src/library/routes.ts';
import { folderList, pageView } from '../src/library/shape.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);
const NOW = Date.parse('2026-12-05T12:00:00.000Z');

const art = (id: string, over: Partial<PageArtifact> = {}): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title: id,
  openedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  shared: false,
  thumbnail: null,
  openable: true,
  viewUrl: `http://127.0.0.1:1/a/${id}`,
  folderId: null,
  ...over,
});

const fold = (id: string, name: string, parentId: string | null = null, over: Partial<PageFolder> = {}): PageFolder => ({
  id,
  name,
  parentId,
  path: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  pinned: false,
  etag: '1',
  shared: false,
  can: ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'],
  ...over,
});

const base: FolderListQuery = { filters: NO_FILTERS, query: '', now: NOW, locale: 'en', folder: null };
const names = (entries: Entry[]) => entries.map((e) => (e.kind === 'folder' ? `F:${e.folder.name}` : e.artifact.id));

describe('what a view lists', () => {
  const folders = [fold('f1', 'Design'), fold('f2', 'Docs'), fold('f3', 'Archive', 'f1')];
  const artifacts = [
    art('top-new', { openedAt: '2026-12-04T00:00:00.000Z' }),
    art('top-old', { openedAt: '2026-11-20T00:00:00.000Z' }),
    art('in-design', { folderId: 'f1', openedAt: '2026-12-02T00:00:00.000Z' }),
    art('in-archive', { folderId: 'f3', openedAt: '2026-12-03T00:00:00.000Z', title: 'Plan' }),
    art('lost', { folderId: 'fld_gone', openedAt: '2026-11-25T00:00:00.000Z' }),
  ];

  it('home: the top-level folders and the artifacts in none, a folder by the latest thing in it', () => {
    const view = listing(artifacts, folders, base);
    assert.equal(view.kind, 'mixed');
    // Design's latest is in Archive (Dec 3); Docs has nothing, so its own time (Nov 1) puts it last.
    assert.deepEqual(names(view.kind === 'mixed' ? view.entries : []), ['top-new', 'F:Design', 'lost', 'top-old', 'F:Docs']);
  });

  it('a folder: what is directly in it', () => {
    const view = listing(artifacts, folders, { ...base, folder: 'f1' });
    assert.deepEqual(names(view.kind === 'mixed' ? view.entries : []), ['F:Archive', 'in-design']);
  });

  it('pinned folders first; by name, folders and artifacts together', () => {
    const pinned = folders.map((f) => (f.id === 'f2' ? { ...f, pinned: true } : f));
    const view = listing(artifacts, pinned, base);
    assert.deepEqual(names(view.kind === 'mixed' ? view.entries : []).slice(0, 1), ['F:Docs']);
    const byName = listing(artifacts, folders, { ...base, filters: { ...NO_FILTERS, sort: 'name' } });
    assert.deepEqual(names(byName.kind === 'mixed' ? byName.entries : []), ['F:Design', 'F:Docs', 'lost', 'top-new', 'top-old']);
  });

  it('a search lists the whole library flat, folders by name above; a filter lists no folders', () => {
    const view = listing(artifacts, folders, { ...base, query: 'a' });
    assert.equal(view.kind, 'found');
    if (view.kind !== 'found') return;
    assert.deepEqual(view.folders.map((f) => f.name), ['Archive']);
    assert.ok(view.artifacts.some((a) => a.id === 'in-archive'));
    const filtered = listing(artifacts, folders, { ...base, query: 'a', filters: { ...NO_FILTERS, types: ['docs'] } });
    assert.deepEqual(filtered.kind === 'found' ? filtered.folders : null, []);
  });

  it("a search on a folder's page reaches its subtree only", () => {
    const view = listing(artifacts, folders, { ...base, folder: 'f1', query: 'in-' });
    assert.deepEqual(view.kind === 'found' ? view.artifacts.map((a) => a.id).sort() : null, ['in-archive', 'in-design']);
  });

  it("a folder's time: its own for Date created, else the latest in it", () => {
    assert.equal(folderTimes(folders, artifacts, 'created').get('f1'), '2026-11-01T00:00:00.000Z');
    assert.equal(folderTimes(folders, artifacts, 'opened').get('f1'), '2026-12-03T00:00:00.000Z');
    assert.equal(folderTimes(folders, artifacts, 'updated').get('f2'), '2026-11-01T00:00:00.000Z');
  });
});

describe("a folder card's picture", () => {
  it('the artifacts in it last edited first, then folders by name, empty places to four', () => {
    const folders = [fold('f', 'F'), fold('b', 'Beta', 'f'), fold('a', 'alpha', 'f')];
    const cells = folderCells('f', folders, [art('x', { folderId: 'f', updatedAt: '2026-12-01T00:00:00.000Z' }), art('y', { folderId: 'f', updatedAt: '2026-12-03T00:00:00.000Z' })]);
    assert.deepEqual(
      cells.map((c) => (c.kind === 'artifact' ? c.artifact.id : c.kind === 'folder' ? c.folder.name : c.kind)),
      ['y', 'x', 'alpha', 'Beta'],
    );
    assert.deepEqual(folderCells('f', [fold('f', 'F')], [art('x', { folderId: 'f' })]).map((c) => c.kind), ['artifact', 'free', 'free', 'free']);
  });

  it('more than four: three and the count of the rest', () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'g'].map((id) => art(id, { folderId: 'f' }));
    const cells = folderCells('f', [fold('f', 'F')], many);
    assert.equal(cells.length, 4);
    assert.deepEqual(cells[3], { kind: 'more', count: 3 });
  });
});

describe('Move to', () => {
  const folders = [fold('f1', 'Design'), fold('f3', 'Archive', 'f1'), fold('f2', 'Docs')];
  const artifacts = [art('a', { folderId: 'f1' })];

  it('No folder, then the tree; where it is now ticked, a folder and what is inside it off', () => {
    const forArtifact = moveOptions({ kind: 'artifact', id: 'a' }, folders, artifacts, FOLDER_LIMITS, { noFolder: 'No folder' });
    assert.deepEqual(forArtifact.map((o) => [o.name, o.level, o.refusal]), [
      ['No folder', 0, null],
      ['Design', 1, 'here'],
      ['Archive', 2, null],
      ['Docs', 1, null],
    ]);
    const forFolder = moveOptions({ kind: 'folder', id: 'f1' }, folders, artifacts, FOLDER_LIMITS, { noFolder: 'No folder' });
    assert.deepEqual(forFolder.map((o) => o.refusal), ['here', 'self', 'inside', null]);
    assert.equal(refusalWords('inside', t, FOLDER_LIMITS), 'This folder is inside the one you’re moving.');
    assert.equal(refusalWords('here', t, FOLDER_LIMITS, true), 'It’s in No folder now.');
  });

  it('a search: No folder by how it starts, folders by what their name holds, with their path', () => {
    const search = (query: string) => moveOptions({ kind: 'artifact', id: 'a' }, folders, artifacts, FOLDER_LIMITS, { noFolder: 'No folder', query }).map((o) => o.name);
    assert.deepEqual(search('no'), ['No folder']);
    assert.deepEqual(search('folder'), []);
    assert.deepEqual(search('CHI'), ['Archive']);
    assert.deepEqual(moveOptions({ kind: 'artifact', id: 'a' }, folders, artifacts, FOLDER_LIMITS, { noFolder: 'No folder', query: 'arch' })[0]!.path, ['Design']);
  });
});

describe("a drag of the page's own", () => {
  it('is not a link to import, though it carries the link', () => {
    assert.equal(dragOffersLink(['text/uri-list', 'text/plain']), true);
    assert.equal(dragOffersLink([PAGE_MOVE_TYPE, 'text/uri-list', 'text/plain']), false);
  });
});

describe('the shapes', () => {
  it('reads an artifact folder id and the folders route', () => {
    assert.equal(pageView({ id: 'a', folderId: 'fld_1234567890' }, '').folderId, 'fld_1234567890');
    assert.equal(pageView({ id: 'a' }, '').folderId, null);
    const list = folderList({ folders: [{ id: 'fld_1234567890', name: 'X', parentId: null, etag: 3 as unknown as string }, { name: 'no id' }] });
    assert.equal(list.folders.length, 1);
    assert.equal(list.folders[0]!.etag, '3');
    assert.deepEqual(list.limits, FOLDER_LIMITS);
  });
});

// ---------- the store ----------

function fakeStore(options: { folders?: Partial<FolderApi> | null; artifacts?: PageArtifact[]; list?: PageFolder[] } = {}) {
  let artifacts = options.artifacts ?? [];
  let folderRecords = options.list ?? [];
  const calls: unknown[][] = [];
  const created: unknown[][] = [];
  const folderApi: FolderApi = {
    list: async () => ({ folders: folderRecords, limits: FOLDER_LIMITS }),
    create: async (name, parentId) => {
      const made = fold(`fld_new${folderRecords.length}`, name, parentId);
      folderRecords = [...folderRecords, made];
      return made;
    },
    update: async (id, patch) => ({ ...folderRecords.find((f) => f.id === id)!, ...patch }),
    remove: async () => {},
    move: async (...args) => {
      calls.push(args);
    },
    ...options.folders,
  };
  const api: PageApi = {
    list: async () => ({ artifacts, types: [{ id: 'docs', title: 'Docs', description: '' }] }),
    open: async () => ({ url: '', sessionId: '', title: '' }),
    preview: async () => null,
    update: async (id) => artifacts.find((a) => a.id === id)!,
    remove: async () => ({ trash: '', path: '' }),
    restore: async () => artifacts[0]!,
    saveThumbnail: async () => null,
    thumbnailUrl: () => '',
    events: () => null,
    ...(options.folders === null ? {} : { folders: folderApi }),
  };
  const host: PageHost = {
    canCreate: () => true,
    create: (...args) => void created.push(args),
    away: () => false,
    pendingWindow: () => null,
    show: async () => ({ sessionGone: false }),
    copy: async () => {},
    visible: () => true,
    folderLink: (id) => `http://127.0.0.1:1/#folder/${id}`,
  };
  const store = createPageStore({ api, host, t, eventDelayMs: 0 });
  return {
    store,
    calls,
    created,
    setArtifacts: (next: PageArtifact[]) => (artifacts = next),
    setFolders: (next: PageFolder[]) => (folderRecords = next),
  };
}

describe('the store and folders', () => {
  it('without the host’s folders: nothing of folders, and a new artifact goes where it always did', async () => {
    const { store, created } = fakeStore({ folders: null, artifacts: [art('a', { folderId: 'fld_x123456789' })] });
    await store.getState().reload();
    assert.deepEqual(store.getState().folders, []);
    store.getState().openFolder('fld_x123456789');
    store.getState().create('docs');
    assert.deepEqual(created, [[{ id: 'docs', title: 'Docs' }]]);
    assert.equal(await store.getState().move({ kind: 'artifact', id: 'a' }, null), false);
  });

  it('lists the artifacts when the folders cannot be read, and says so once', async () => {
    const { store } = fakeStore({ artifacts: [art('a')], folders: { list: async () => Promise.reject(new Error('down')) } });
    await store.getState().reload();
    assert.equal(store.getState().status, 'ready');
    assert.equal(store.getState().artifacts.length, 1);
    assert.equal(store.getState().toast?.message, en['folder.loadFailed']);
    store.getState().dismissToast();
    await store.getState().reload();
    assert.equal(store.getState().toast, null);
  });

  it("makes an artifact on a folder's page in that folder", async () => {
    const { store, created } = fakeStore({ list: [fold('f1', 'Design')] });
    await store.getState().reload();
    store.getState().openFolder('f1');
    store.getState().create('docs');
    assert.deepEqual(created, [[{ id: 'docs', title: 'Docs' }, 'f1']]);
  });

  it('moves at once, says where to, and puts it back when the daemon refuses', async () => {
    const { store, calls } = fakeStore({ artifacts: [art('a')], list: [fold('f1', 'Design')] });
    await store.getState().reload();
    assert.equal(await store.getState().move({ kind: 'artifact', id: 'a' }, 'f1', { quiet: true }), true);
    assert.deepEqual(calls, [[{ kind: 'artifact', id: 'a' }, 'f1', null]]);
    assert.equal(store.getState().artifacts[0]!.folderId, 'f1');
    assert.equal(store.getState().said, 'Moved a to Design.');
    assert.equal(store.getState().toast, null);

    const refusing = fakeStore({ artifacts: [art('a')], list: [fold('f1', 'Design')], folders: { move: async () => Promise.reject(new RouteError('no', 'moved_elsewhere')) } });
    await refusing.store.getState().reload();
    const moving = refusing.store.getState().move({ kind: 'artifact', id: 'a' }, 'f1');
    assert.equal(refusing.store.getState().artifacts[0]!.folderId, 'f1');
    assert.equal(await moving, false);
    assert.equal(refusing.store.getState().artifacts[0]!.folderId, null);
    assert.equal(refusing.store.getState().toast?.message, 'Couldn’t move a. It was moved somewhere else. Try again.');
  });

  it('a place it cannot go says why; where it is, nothing', async () => {
    const { store, calls } = fakeStore({ list: [fold('f1', 'Design'), fold('f2', 'Inner', 'f1')] });
    await store.getState().reload();
    assert.equal(await store.getState().move({ kind: 'folder', id: 'f1' }, 'f2'), false);
    assert.equal(store.getState().toast?.message, 'This folder is inside the one you’re moving.');
    assert.equal(await store.getState().move({ kind: 'folder', id: 'f2' }, 'f1'), false);
    assert.deepEqual(calls, []);
  });

  it('makes a folder: a bad name says why; made, the search goes and a notice says so', async () => {
    const { store } = fakeStore();
    await store.getState().reload();
    assert.equal(await store.getState().createFolder('  ', null), 'Enter a folder name.');
    store.getState().setQuery('zzz');
    assert.equal(await store.getState().createFolder(' Plans ', null), null);
    assert.equal(store.getState().folders[0]!.name, 'Plans');
    assert.equal(store.getState().query, '');
    assert.equal(store.getState().toast?.message, 'Folder Plans created.');
    const refused = fakeStore({ folders: { create: async () => Promise.reject(new RouteError('deep', 'folder_depth_limit')) } });
    assert.equal(await refused.store.getState().createFolder('x', 'f1'), 'This folder is already 8 levels deep, so it can’t hold another folder.');
  });

  it("deletes a folder: what it held moves up, and its page gives way to its parent's", async () => {
    let asked: unknown;
    const { store, setFolders } = fakeStore({
      artifacts: [art('a', { folderId: 'f2' })],
      list: [fold('f1', 'Design'), fold('f2', 'Inner', 'f1')],
      folders: { remove: async (_id, options) => void (asked = options) },
    });
    await store.getState().reload();
    store.getState().openFolder('f2');
    setFolders([fold('f1', 'Design')]);
    await store.getState().removeFolder(store.getState().folders[1]!);
    assert.deepEqual(asked, { etag: '1', contents: 'up' });
    assert.equal(store.getState().folder, 'f1');
    assert.equal(store.getState().artifacts[0]!.folderId, 'f1');
    assert.equal(store.getState().toast?.message, 'Folder Inner deleted.');
  });

  it('a folder on screen that went elsewhere gives way to its nearest one still there; one that never was stays', async () => {
    const { store, setFolders } = fakeStore({ list: [fold('f1', 'A'), fold('f2', 'B', 'f1'), fold('f3', 'C', 'f2')] });
    await store.getState().reload();
    store.getState().openFolder('f3');
    setFolders([fold('f1', 'A')]);
    await store.getState().reload();
    assert.equal(store.getState().folder, 'f1');
    store.getState().openFolder('fld_never00000');
    await store.getState().reload();
    assert.equal(store.getState().folder, 'fld_never00000');
  });

  it("copies a folder's link from the host", async () => {
    const { store } = fakeStore({ list: [fold('f1', 'A')] });
    await store.getState().reload();
    assert.equal(store.getState().folderLinks, true);
    await store.getState().copyFolderLink(store.getState().folders[0]!);
    assert.equal(store.getState().toast?.message, en['toast.copied']);
  });
});

describe('a menu and the folder on screen', () => {
  it('keeps a menu while its folder is on screen, and drops it when another folder (or the top level) is opened', () => {
    const menu = { kind: 'actions', id: 'art_1' };
    assert.equal(popupOn({ popup: menu, at: null }, null), menu);
    assert.equal(popupOn({ popup: menu, at: 'fld_a' }, 'fld_a'), menu);
    // The host opened a folder from outside (its address, Back): the card's menu of the page before goes.
    assert.equal(popupOn({ popup: menu, at: null }, 'fld_a'), null);
    assert.equal(popupOn({ popup: menu, at: 'fld_a' }, 'fld_b'), null);
    assert.equal(popupOn({ popup: menu, at: 'fld_a' }, null), null);
    assert.equal(popupOn(null, null), null);
  });
});

describe("an empty folder's background menu (#105)", () => {
  const VIEW: PageFolder['can'] = [];
  /** A stand-in for the element a right click landed on: inside one of `inside` (selectors it is in), or plain. */
  const at = (...inside: string[]) => ({
    closest: (selector: string) => (selector.split(', ').some((one) => inside.includes(one)) ? {} : null),
  });

  it('opens on the blank background only: an item, a control or a field keeps its own menu', () => {
    assert.equal(onBackground({ defaultPrevented: false, target: at() }), true);
    assert.equal(onBackground({ defaultPrevented: true, target: at() }), false, "a card's or row's own menu took it");
    for (const inside of ['.oa-item', 'button', 'a', 'input', 'textarea', '[contenteditable="true"]', '[role="menu"]', '[role="dialog"]', '.oa-tools', '.oa-path']) {
      assert.ok(NOT_BACKGROUND.split(', ').includes(inside), inside);
      assert.equal(onBackground({ defaultPrevented: false, target: at(inside) }), false, inside);
    }
    assert.equal(onBackground({ defaultPrevented: false, target: null }), false);
    assert.equal(onBackground({ defaultPrevented: false, target: {} }), false, 'not an element (a text node has no closest)');
  });

  it('offers what the folder allows, and nothing (no menu) where it allows nothing or is not read yet', () => {
    const on = { canCreate: true, hasFolders: true };
    assert.deepEqual(backgroundCreate(fold('f1', 'A'), on), { artifacts: true, folders: true }, 'a writable folder');
    assert.deepEqual(backgroundCreate(fold('f1', 'A', null, { can: ['add_artifact'] }), on), { artifacts: true, folders: false });
    assert.deepEqual(backgroundCreate(fold('f1', 'A', null, { can: ['add_child'] }), on), { artifacts: false, folders: true });
    assert.equal(backgroundCreate(fold('f1', 'A', null, { can: VIEW, role: 'viewer' }), on), null, "a viewer's folder");
    assert.equal(backgroundCreate(fold('f1', 'A', null, { can: ['rename', 'move'] }), on), null);
    assert.equal(backgroundCreate(undefined, on), null, 'the folder’s record is not read yet');
    assert.deepEqual(backgroundCreate(fold('f1', 'A'), { canCreate: false, hasFolders: true }), { artifacts: false, folders: true }, 'the app cannot start a session');
    assert.equal(backgroundCreate(fold('f1', 'A', null, { can: ['add_artifact'] }), { canCreate: false, hasFolders: true }), null);
    assert.equal(backgroundCreate(fold('f1', 'A'), { canCreate: true, hasFolders: false }), null, 'no folders on the host');
  });

  it('makes an artifact (or a session) in the open folder, empty or not, and nowhere else', async () => {
    const { store, created } = fakeStore({ artifacts: [art('a', { folderId: 'f2' })], list: [fold('f1', 'Empty'), fold('f2', 'Full')] });
    await store.getState().reload();
    store.getState().openFolder('f1');
    assert.equal(store.getState().createIn('docs', 'f1'), true);
    assert.equal(store.getState().createIn(undefined, 'f1'), true);
    store.getState().openFolder('f2');
    assert.equal(store.getState().createIn('docs', 'f2'), true, 'the blank part of a folder with artifacts');
    assert.deepEqual(created, [[{ id: 'docs', title: 'Docs' }, 'f1'], [undefined, 'f1'], [{ id: 'docs', title: 'Docs' }, 'f2']]);
  });

  it('never falls back to the top level: a folder left, gone or no longer taking artifacts makes nothing', async () => {
    const { store, created, setFolders } = fakeStore({ list: [fold('f1', 'A'), fold('f2', 'B')] });
    await store.getState().reload();
    store.getState().openFolder('f2');
    assert.equal(store.getState().createIn('docs', 'f1'), false, 'the menu was of another folder');
    store.getState().openFolder('f1');
    setFolders([fold('f1', 'A', null, { can: ['add_child'] }), fold('f2', 'B')]);
    await store.getState().reload();
    assert.equal(store.getState().createIn('docs', 'f1'), false, 'add_artifact revoked while the menu was open');
    setFolders([fold('f2', 'B')]);
    await store.getState().reload();
    assert.equal(store.getState().createIn('docs', 'f1'), false, 'the folder was removed');
    assert.deepEqual(created, []);
  });

  it('leaves the New button as it was: on a folder that takes no artifacts it still makes one at the top level', async () => {
    const { store, created } = fakeStore({ list: [fold('f1', 'A', null, { can: ['add_child'] })] });
    await store.getState().reload();
    store.getState().openFolder('f1');
    assert.equal(store.getState().createIn('docs', 'f1'), false);
    store.getState().create('docs');
    assert.deepEqual(created, [[{ id: 'docs', title: 'Docs' }]]);
  });

  it('makes nothing without the host’s folders', async () => {
    const { store, created } = fakeStore({ folders: null });
    await store.getState().reload();
    store.getState().openFolder('f1');
    assert.equal(store.getState().createIn('docs', 'f1'), false);
    assert.deepEqual(created, []);
  });
});
