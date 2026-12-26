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
    api,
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

describe('rename and renameFolder stale response guards (#92)', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it('renameFolder ignores stale out-of-order responses and late failures', async () => {
    const f1 = fold('f1', 'Old', null, { etag: '1' });
    const first = deferred<PageFolder>();
    const second = deferred<PageFolder>();
    let updateCalls = 0;
    let listCalls = 0;
    const { store } = fakeStore({
      list: [f1],
      folders: {
        list: async () => {
          listCalls++;
          return { folders: [f1], limits: FOLDER_LIMITS };
        },
        update: async () => (++updateCalls === 1 ? first.promise : second.promise),
      },
    });
    await store.getState().reload();

    const r1 = store.getState().renameFolder(f1, 'First');
    const r2 = store.getState().renameFolder(f1, 'Second');

    second.resolve({ ...f1, name: 'Second', etag: '2' });
    assert.equal(await r2, null);
    assert.equal(store.getState().folders[0]!.name, 'Second');
    assert.equal(store.getState().folders[0]!.etag, '2');

    first.resolve({ ...f1, name: 'First', etag: '1' });
    assert.equal(await r1, null);
    assert.equal(store.getState().folders[0]!.name, 'Second');
    assert.equal(store.getState().folders[0]!.etag, '2');

    // Late rejection from an earlier rename must neither report an error nor trigger a reload.
    const third = deferred<PageFolder>();
    const fourth = deferred<PageFolder>();
    const state = store.getState();
    const current = state.folders[0]!;
    const callsBefore = updateCalls;
    const { store: store2 } = fakeStore({
      list: [current],
      folders: {
        list: async () => {
          listCalls++;
          return { folders: [current], limits: FOLDER_LIMITS };
        },
        update: async () => (++updateCalls === callsBefore + 1 ? third.promise : fourth.promise),
      },
    });
    await store2.getState().reload();
    const listBeforeRace = listCalls;
    const r3 = store2.getState().renameFolder(current, 'Third');
    const r4 = store2.getState().renameFolder(current, 'Fourth');
    fourth.resolve({ ...current, name: 'Fourth', etag: '3' });
    assert.equal(await r4, null);
    third.reject(new RouteError('stale', 'folder_stale'));
    assert.equal(await r3, null);
    assert.equal(store2.getState().folders[0]!.name, 'Fourth');
    assert.equal(listCalls, listBeforeRace);
  });

  it('renameFolder preserves concurrent pin changes and newer reloaded revisions', async () => {
    const f1 = fold('f1', 'Old', null, { pinned: false, etag: '1' });
    const renameDef = deferred<PageFolder>();
    const pinDef = deferred<PageFolder>();
    const { store } = fakeStore({
      list: [f1],
      folders: {
        update: async (_id, patch) => (patch.name !== undefined ? renameDef.promise : pinDef.promise),
      },
    });
    await store.getState().reload();

    const r1 = store.getState().renameFolder(f1, 'Renamed');
    const p1 = store.getState().pinFolder(f1, true);
    pinDef.resolve({ ...f1, pinned: true, etag: '1' });
    await p1;

    // Stale rename response still carries pinned: false.
    renameDef.resolve({ ...f1, name: 'Renamed', pinned: false, etag: '2' });
    assert.equal(await r1, null);
    assert.equal(store.getState().folders[0]!.name, 'Renamed');
    assert.equal(store.getState().folders[0]!.pinned, true);

    // A reload bringing a newer etag must not be reverted by an older rename response.
    const staleDef = deferred<PageFolder>();
    const reloadStore = fakeStore({
      list: [f1],
      folders: {
        update: async () => staleDef.promise,
      },
    });
    await reloadStore.store.getState().reload();
    const r2 = reloadStore.store.getState().renameFolder(f1, 'Stale');
    reloadStore.setFolders([{ ...f1, name: 'Newer', pinned: true, etag: '3' }]);
    await reloadStore.store.getState().reload();
    staleDef.resolve({ ...f1, name: 'Stale', pinned: false, etag: '2' });
    assert.equal(await r2, null);
    assert.equal(reloadStore.store.getState().folders[0]!.name, 'Newer');
    assert.equal(reloadStore.store.getState().folders[0]!.pinned, true);
    assert.equal(reloadStore.store.getState().folders[0]!.etag, '3');
    assert.equal(reloadStore.store.getState().toast, null);
  });

  it('next rename after a concurrent pin-before-rename uses the updated etag and preserves pin and order', async () => {
    const f1 = fold('f1', 'Alpha', null, { pinned: false, etag: '1' });
    const f2 = fold('f2', 'Beta', null, { pinned: false, etag: '1' });
    const rename1Def = deferred<PageFolder>();
    const pinDef = deferred<PageFolder>();
    const seenRenameEtags: Array<string | undefined> = [];
    const { store } = fakeStore({
      list: [f1, f2],
      folders: {
        update: async (id, patch, etag) => {
          if (patch.pinned !== undefined) return pinDef.promise;
          seenRenameEtags.push(etag);
          if (seenRenameEtags.length === 1) return rename1Def.promise;
          return { ...store.getState().folders.find((f) => f.id === id)!, name: patch.name!, etag: '3' };
        },
      },
    });
    await store.getState().reload();

    const r1 = store.getState().renameFolder(f1, 'Renamed');
    const p1 = store.getState().pinFolder(f1, true);
    pinDef.resolve({ ...f1, pinned: true, etag: '1' });
    await p1;

    // Stale rename response carries pinned: false but advances etag to '2'.
    rename1Def.resolve({ ...f1, name: 'Renamed', pinned: false, etag: '2' });
    assert.equal(await r1, null);
    const afterFirst = store.getState().folders.find((f) => f.id === 'f1')!;
    assert.equal(afterFirst.name, 'Renamed');
    assert.equal(afterFirst.pinned, true);
    assert.equal(afterFirst.etag, '2');

    // Pin order puts the pinned renamed folder ahead of Beta.
    const view1 = listing([], store.getState().folders, base);
    assert.deepEqual(names(view1.kind === 'mixed' ? view1.entries : []), ['F:Renamed', 'F:Beta']);

    // Next rename must send the updated etag '2' and still preserve pin and order.
    assert.equal(await store.getState().renameFolder(afterFirst, 'Final'), null);
    assert.deepEqual(seenRenameEtags, ['1', '2']);
    const afterSecond = store.getState().folders.find((f) => f.id === 'f1')!;
    assert.equal(afterSecond.name, 'Final');
    assert.equal(afterSecond.pinned, true);
    assert.equal(afterSecond.etag, '3');
    const view2 = listing([], store.getState().folders, base);
    assert.deepEqual(names(view2.kind === 'mixed' ? view2.entries : []), ['F:Final', 'F:Beta']);

    // Conflict path: concurrent pin bumped etag to '2' and rename returned same etag '2'.
    // Must not revert pin or blindly overwrite; triggers authoritative reload.
    const conflictRen = deferred<PageFolder>();
    const conflictPin = deferred<PageFolder>();
    let listCalls = 0;
    const conflict = fakeStore({
      list: [f1, f2],
      folders: {
        list: async () => {
          listCalls++;
          return { folders: conflictState, limits: FOLDER_LIMITS };
        },
        update: async (_id, patch, etag) => {
          if (patch.pinned !== undefined) return conflictPin.promise;
          conflictEtags.push(etag);
          return conflictRen.promise;
        },
      },
    });
    let conflictState = [f1, f2];
    const conflictEtags: Array<string | undefined> = [];
    await conflict.store.getState().reload();
    const listBefore = listCalls;
    const cr = conflict.store.getState().renameFolder(f1, 'Renamed');
    const cp = conflict.store.getState().pinFolder(f1, true);
    conflictPin.resolve({ ...f1, pinned: true, etag: '2' });
    await cp;
    conflictState = [{ ...f1, name: 'Renamed', pinned: true, etag: '3' }, f2];
    conflictRen.resolve({ ...f1, name: 'Renamed', pinned: false, etag: '2' });
    assert.equal(await cr, null);
    assert.equal(conflict.store.getState().folders.find((f) => f.id === 'f1')!.pinned, true);
    assert.equal(conflict.store.getState().toast, null);
    // Allow triggered reload to settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(listCalls, listBefore + 1, 'conflict path should trigger authoritative reload');
    assert.equal(conflict.store.getState().folders.find((f) => f.id === 'f1')!.etag, '3');
    assert.equal(conflict.store.getState().folders.find((f) => f.id === 'f1')!.pinned, true);
  });

  it('renameFolder rejects responses with a mismatched folder id without mutating state or showing success', async () => {
    const f1 = fold('f1', 'Original', null, { pinned: false, etag: '1' });
    const f2 = fold('f2', 'Other', null, { pinned: false, etag: '1' });
    let listCalls = 0;
    const { store } = fakeStore({
      list: [f1, f2],
      folders: {
        list: async () => {
          listCalls++;
          return { folders: [f1, f2], limits: FOLDER_LIMITS };
        },
        update: async () => ({ ...f2, name: 'WrongTarget', etag: '9' }),
      },
    });
    await store.getState().reload();
    const listBefore = listCalls;
    const dialog = { kind: 'rename' as const, id: 'f1' };
    store.getState().openFolderDialog(dialog);

    const err = await store.getState().renameFolder(f1, 'WrongTarget');
    assert.notEqual(err, null, 'mismatched-ID response must return an error');
    assert.equal(store.getState().folders.find((f) => f.id === 'f1')!.name, 'Original');
    assert.equal(store.getState().folders.find((f) => f.id === 'f1')!.etag, '1');
    assert.equal(store.getState().folders.find((f) => f.id === 'f2')!.name, 'Other');
    assert.equal(store.getState().folders.find((f) => f.id === 'f2')!.etag, '1');
    assert.equal(store.getState().folderDialog, dialog);
    assert.equal(store.getState().toast, null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(listCalls, listBefore + 1, 'mismatched-ID response should trigger authoritative reload');

    // Also verify the concurrent-mutation branch rejects mismatched-ID responses.
    const renDef = deferred<PageFolder>();
    const pinDef = deferred<PageFolder>();
    const concurrent = fakeStore({
      list: [f1, f2],
      folders: {
        update: async (_id, patch) => (patch.pinned !== undefined ? pinDef.promise : renDef.promise),
      },
    });
    await concurrent.store.getState().reload();
    concurrent.store.getState().openFolderDialog(dialog);
    const r = concurrent.store.getState().renameFolder(f1, 'Hijacked');
    const p = concurrent.store.getState().pinFolder(f1, true);
    pinDef.resolve({ ...f1, pinned: true, etag: '1' });
    await p;
    renDef.resolve({ ...f2, name: 'Hijacked', etag: '9' });
    const concurrentErr = await r;
    assert.notEqual(concurrentErr, null, 'mismatched-ID response in concurrent branch must return an error');
    assert.equal(concurrent.store.getState().folders.find((f) => f.id === 'f1')!.name, 'Original');
    assert.equal(concurrent.store.getState().folders.find((f) => f.id === 'f1')!.pinned, true);
    assert.equal(concurrent.store.getState().folders.find((f) => f.id === 'f1')!.etag, '1');
    assert.equal(concurrent.store.getState().folders.find((f) => f.id === 'f2')!.name, 'Other');
    assert.equal(concurrent.store.getState().folderDialog, dialog);
    assert.equal(concurrent.store.getState().toast, null);
  });

  it('renameFolder closes only the dialog instance that started the rename', async () => {
    const f1 = fold('f1', 'One', null, { etag: '1' });
    const f2 = fold('f2', 'Two', null, { etag: '1' });
    let pending = deferred<PageFolder>();
    const { store } = fakeStore({
      list: [f1, f2],
      folders: { update: async () => pending.promise },
    });
    await store.getState().reload();

    // Normal case: dialog stays the same, so resolving closes it.
    store.getState().openFolderDialog({ kind: 'rename', id: 'f1' });
    const ok = store.getState().renameFolder(f1, 'One A');
    pending.resolve({ ...f1, name: 'One A', etag: '2' });
    assert.equal(await ok, null);
    assert.equal(store.getState().folderDialog, null);

    // Reopened rename dialog for the same folder must stay open.
    pending = deferred<PageFolder>();
    store.getState().openFolderDialog({ kind: 'rename', id: 'f1' });
    const staleReopen = store.getState().renameFolder(store.getState().folders[0]!, 'One B');
    store.getState().closeFolderDialog();
    const reopened = { kind: 'rename' as const, id: 'f1' };
    store.getState().openFolderDialog(reopened);
    pending.resolve({ ...f1, name: 'One B', etag: '3' });
    assert.equal(await staleReopen, null);
    assert.equal(store.getState().folderDialog, reopened);

    // Another folder's dialog opened while rename is in flight must stay open.
    pending = deferred<PageFolder>();
    const other = { kind: 'rename' as const, id: 'f2' };
    store.getState().openFolderDialog(other);
    const programmatic = store.getState().renameFolder(store.getState().folders[0]!, 'One C');
    pending.resolve({ ...f1, name: 'One C', etag: '4' });
    assert.equal(await programmatic, null);
    assert.equal(store.getState().folderDialog, other);

    // Unchanged name called programmatically must not close another open dialog.
    assert.equal(await store.getState().renameFolder(store.getState().folders[0]!, store.getState().folders[0]!.name), null);
    assert.equal(store.getState().folderDialog, other);
  });

  it('renameFolder does not resurrect or toast a deleted folder', async () => {
    const f1 = fold('f1', 'Temp', null, { etag: '1' });
    const pending = deferred<PageFolder>();
    const { store, setFolders } = fakeStore({
      list: [f1],
      folders: { update: async () => pending.promise },
    });
    await store.getState().reload();

    store.getState().openFolderDialog({ kind: 'rename', id: 'f1' });
    const r1 = store.getState().renameFolder(f1, 'Ghost');
    setFolders([]);
    await store.getState().reload();
    pending.resolve({ ...f1, name: 'Ghost', etag: '2' });
    assert.equal(await r1, null);
    assert.deepEqual(store.getState().folders, []);
    assert.equal(store.getState().folderDialog, null);
    assert.equal(store.getState().toast, null);
  });

  it('rolls back overlapping artifact renames to the last confirmed title in every settlement order', async () => {
    for (const firstResult of ['reject', 'save', 'wrong-id']) {
      for (const secondResult of ['reject', 'save', 'wrong-id']) {
        for (const order of [[0, 1], [1, 0]]) {
          const original = art('a1', { title: 'Old' });
          const { api, store } = fakeStore({ artifacts: [original] });
          const replies = [deferred<PageArtifact>(), deferred<PageArtifact>()];
          let calls = 0;
          api.update = async () => replies[calls++]!.promise;
          await store.getState().reload();
          const requests = ['First', 'Second'].map(title => store.getState().rename(store.getState().artifacts[0]!, title));
          assert.equal(store.getState().artifacts[0]!.title, 'Second');
          for (const i of order) {
            const outcome = [firstResult, secondResult][i];
            if (outcome === 'reject') replies[i]!.reject(new Error('save failed'));
            else replies[i]!.resolve({ ...original, id: outcome === 'save' ? 'a1' : 'other', title: i ? 'Second' : 'First' });
            await requests[i];
          }
          const expected = secondResult === 'save' ? 'Second' : firstResult === 'save' ? 'First' : 'Old';
          assert.equal(store.getState().artifacts[0]!.title, expected, JSON.stringify({ firstResult, secondResult, order }));
        }
      }
    }
  });

  it('artifact rename ignores stale out-of-order responses, late failures, concurrent pins, reloads, and deletes', async () => {
    const a1 = art('a1', { title: 'Old', pinned: false });
    const first = deferred<PageArtifact>();
    const second = deferred<PageArtifact>();
    let calls = 0;
    const api: PageApi = {
      list: async () => ({ artifacts: currentArtifacts, types: [{ id: 'docs', title: 'Docs', description: '' }] }),
      open: async () => ({ url: '', sessionId: '', title: '' }),
      preview: async () => null,
      update: async (_id, patch) => {
        if (patch.pinned !== undefined) return pinDef.promise;
        return ++calls === 1 ? first.promise : second.promise;
      },
      remove: async () => ({ trash: 't1', path: '' }),
      restore: async () => a1,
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
    };
    let currentArtifacts = [a1];
    let pinDef = deferred<PageArtifact>();
    const store = createPageStore({ api, host, t, eventDelayMs: 0 });
    await store.getState().reload();

    // Out-of-order success: r2 finishes first, r1 finishes late with old title.
    const r1 = store.getState().rename(a1, 'First');
    const r2 = store.getState().rename(a1, 'Second');
    second.resolve({ ...a1, title: 'Second' });
    await r2;
    first.resolve({ ...a1, title: 'First' });
    await r1;
    assert.equal(store.getState().artifacts[0]!.title, 'Second');

    // Late rejection after a newer rename must not roll back or toast error.
    const lateErr = deferred<PageArtifact>();
    const newerOk = deferred<PageArtifact>();
    api.update = async () => (++calls === 3 ? lateErr.promise : newerOk.promise);
    const cur = store.getState().artifacts[0]!;
    const r3 = store.getState().rename(cur, 'Third');
    const r4 = store.getState().rename(cur, 'Fourth');
    newerOk.resolve({ ...cur, title: 'Fourth' });
    await r4;
    lateErr.reject(new Error('network blip'));
    await r3;
    assert.equal(store.getState().artifacts[0]!.title, 'Fourth');
    assert.equal(store.getState().toast, null);

    // Concurrent pin must not be reverted by a rename response carrying pinned: false.
    const renameWithPin = deferred<PageArtifact>();
    pinDef = deferred<PageArtifact>();
    api.update = async (_id, patch) => (patch.pinned !== undefined ? pinDef.promise : renameWithPin.promise);
    const beforePin = store.getState().artifacts[0]!;
    const r5 = store.getState().rename(beforePin, 'Renamed');
    const p1 = store.getState().pin(beforePin, true);
    pinDef.resolve({ ...beforePin, pinned: true });
    await p1;
    renameWithPin.resolve({ ...beforePin, title: 'Renamed', pinned: false });
    await r5;
    assert.equal(store.getState().artifacts[0]!.title, 'Renamed');
    assert.equal(store.getState().artifacts[0]!.pinned, true);

    // Reloaded newer state must not be reverted by an in-flight rename response.
    const renameDuringReload = deferred<PageArtifact>();
    api.update = async () => renameDuringReload.promise;
    const beforeReload = store.getState().artifacts[0]!;
    const r6 = store.getState().rename(beforeReload, 'LocalStale');
    currentArtifacts = [{ ...beforeReload, title: 'ServerNew', pinned: false }];
    await store.getState().reload();
    renameDuringReload.resolve({ ...beforeReload, title: 'LocalStale', pinned: true });
    await r6;
    assert.equal(store.getState().artifacts[0]!.title, 'ServerNew');
    assert.equal(store.getState().artifacts[0]!.pinned, false);

    // Deleted artifact must not be resurrected or trigger rollback error toast.
    const renameDuringDelete = deferred<PageArtifact>();
    api.update = async () => renameDuringDelete.promise;
    const beforeDelete = store.getState().artifacts[0]!;
    const r7 = store.getState().rename(beforeDelete, 'Ghost');
    await store.getState().remove(beforeDelete);
    renameDuringDelete.reject(new Error('not found'));
    await r7;
    assert.deepEqual(store.getState().artifacts, []);
    assert.equal(store.getState().toast?.kind, 'info');
  });

  it('always converges to the last-issued rename across shuffled resolution orders (seeded)', async () => {
    const seed = 92_2026;
    let state = seed >>> 0;
    const nextRand = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
    const shuffle = <T>(items: T[]): T[] => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    };

    for (let trial = 0; trial < 20; trial++) {
      const f1 = fold('f1', 'Start', null, { etag: '1' });
      const a1 = art('a1', { title: 'Start' });
      const folderDefs = Array.from({ length: 5 }, () => deferred<PageFolder>());
      const artDefs = Array.from({ length: 5 }, () => deferred<PageArtifact>());
      let fi = 0;
      let ai = 0;
      const api: PageApi = {
        list: async () => ({ artifacts: [a1], types: [{ id: 'docs', title: 'Docs', description: '' }] }),
        open: async () => ({ url: '', sessionId: '', title: '' }),
        preview: async () => null,
        update: async () => artDefs[ai++]!.promise,
        remove: async () => ({ trash: '', path: '' }),
        restore: async () => a1,
        saveThumbnail: async () => null,
        thumbnailUrl: () => '',
        events: () => null,
        folders: {
          list: async () => ({ folders: [f1], limits: FOLDER_LIMITS }),
          create: async () => f1,
          update: async () => folderDefs[fi++]!.promise,
          remove: async () => {},
          move: async () => {},
        },
      };
      const host: PageHost = {
        canCreate: () => true,
        create: () => {},
        away: () => false,
        pendingWindow: () => null,
        show: async () => ({ sessionGone: false }),
        copy: async () => {},
        visible: () => true,
      };
      const store = createPageStore({ api, host, t, eventDelayMs: 0 });
      await store.getState().reload();

      const names = ['N1', 'N2', 'N3', 'N4', 'N5'];
      const fReqs = names.map((n) => store.getState().renameFolder(f1, n));
      const aReqs = names.map((n) => store.getState().rename(a1, n));

      const order = shuffle([0, 1, 2, 3, 4]);
      for (const idx of order) {
        folderDefs[idx]!.resolve({ ...f1, name: names[idx]!, etag: String(idx + 2) });
        artDefs[idx]!.resolve({ ...a1, title: names[idx]! });
        await Promise.resolve();
      }
      await Promise.all([...fReqs, ...aReqs]);
      assert.equal(store.getState().folders[0]!.name, 'N5', `seed=${seed} trial=${trial} order=${order.join(',')}`);
      assert.equal(store.getState().artifacts[0]!.title, 'N5', `seed=${seed} trial=${trial} order=${order.join(',')}`);
    }
  });
});

