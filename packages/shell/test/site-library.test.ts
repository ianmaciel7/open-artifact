/**
 * A site's home page is the shared library page (src/home/site-library.ts): its routes over the site's Library API
 * (what each sends, a move's confirmation and the preview a refusal carries), what it asks of the site, its words (its
 * name as the title, the trash), its Settings (the sections a person has, this browser's models as the settings
 * routes), the folder in the address (`/f/<id>`, src/home/folder-address.ts), and the
 * folder Share dialog's pure parts (src/lib/folder-share.ts).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RouteError, errorPreview } from '@openartifactsai/library-page/library';
import type { ArtifactView, FolderMovePreview, FolderShareView, HomeToHost, LibraryEvent } from '@openartifactsai/protocol';
import { folderOfPath, pathFolderAddress, pathOfFolder, syncFolderAddress, type FolderStore } from '../src/home/folder-address.ts';
import { hashFolderAddress } from '../src/home/library/page.ts';
import type { HomeHost } from '../src/home/host.ts';
import { siteApi, siteArtifact, siteCopySupport, canDuplicateSiteArtifact, siteCopyPage, siteHost, siteSections, siteSettings, siteWords, type SiteHostEnv, type SiteModelRoutes } from '../src/home/site-library.ts';
import {
  applyFolderShareChange,
  FOLDER_ACCESS,
  folderGuests,
  folderShareAsView,
  folderShareChange,
  folderShareUrl,
  folderShareViewOf,
  inheritedAccess,
  readFolderShare,
  sendFolderShare,
} from '../src/lib/folder-share.ts';

type Call = { url: string; init?: RequestInit };

/** A fake fetch answering from a table by route (a function: the answer and its status), recording the requests. */
function fakeFetch(answers: Record<string, unknown | ((call: Call) => [number, unknown])>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    const route = url.split('?')[0]!.replace('/api/open-artifacts.', '');
    const answer = answers[route] ?? (route === 'artifacts.creatable' ? { types: [] } : undefined);
    const [status, body] = typeof answer === 'function' ? (answer as (call: Call) => [number, unknown])(call) : answer === undefined ? [404, { message: `no ${route}` }] : [200, answer];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetcher, calls };
}

const bodyOf = (call: Call) => JSON.parse(String(call.init?.body)) as Record<string, unknown>;

const ARTIFACT: Partial<ArtifactView> = {
  id: 'art_1',
  title: 'Deck',
  type: 'slides',
  typeTitle: 'Slides',
  url: 'http://site.test/a/art_1',
  pinned: false,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  contentAt: '2026-12-03T00:00:00Z',
  openedAt: null,
  role: 'viewer',
  folderId: 'fld_aaaaaaaaaa',
};
const FOLDER = { id: 'fld_aaaaaaaaaa', name: 'Design', parentId: null, path: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', pinned: false, etag: '2', shared: true, can: ['move'], role: 'owner' };
const PREVIEW: FolderMovePreview = { gains: { people: 1, link: false }, loses: { people: 0, link: false }, from: null, to: 'Design', digest: 'd1' };

describe('site library: routes', () => {
  it('offers Duplicate for all copy-capable hosted types without leaking it to legacy hosts or non-owners', async () => {
    const allSupported = await siteCopySupport(fakeFetch({
      'artifacts.creatable': { types: [], copyPages: true, copyPortableArtifacts: true, copyAllTypes: true },
    }).fetcher);
    assert.equal(allSupported, 'all');
    const portableOnly = await siteCopySupport(fakeFetch({
      'artifacts.creatable': { types: [], copyPages: true, copyPortableArtifacts: true },
    }).fetcher);
    assert.equal(portableOnly, 'portable');
    const portableTypes = ['page', 'design', 'design-system', 'slides', 'whiteboard', 'data', 'motion'];
    const allTypes = [...portableTypes, 'docs', 'sheets', 'custom-type', 'poll-kit'];
    for (const type of allTypes) {
      assert.equal(canDuplicateSiteArtifact({ type, role: 'owner' }, allSupported), true, type);
      assert.equal(canDuplicateSiteArtifact({ type, role: 'editor' }, allSupported), false, type);
      assert.equal(canDuplicateSiteArtifact({ type, role: 'commenter' }, allSupported), false, type);
      assert.equal(canDuplicateSiteArtifact({ type, role: 'viewer' }, allSupported), false, type);
      assert.equal(canDuplicateSiteArtifact({ type, role: 'owner' }, portableOnly), portableTypes.includes(type), type);
      assert.equal(canDuplicateSiteArtifact({ type, role: 'owner' }, 'page'), type === 'page', type);
      assert.equal(canDuplicateSiteArtifact({ type, role: 'owner' }, 'none'), false, type);
    }
    for (const bad of ['', '../evil', 'a/b']) {
      assert.equal(canDuplicateSiteArtifact({ type: bad, role: 'owner' }, allSupported), false, bad);
    }
  });

  it('discovers Page copy support and sends the exact idempotent browser request', async () => {
    const { fetcher, calls } = fakeFetch({
      'artifacts.creatable': { types: [], copyPages: true },
      'artifacts.copy': { ...ARTIFACT, id: 'art_copy', type: 'page', title: 'Copy', role: 'owner' },
    });
    assert.equal(await siteCopySupport(fetcher), 'page');
    assert.equal(await siteCopySupport(fakeFetch({}).fetcher), 'none');
    const input = { id: 'art_1', title: 'Copy', folderId: FOLDER.id, copyKey: 'web-copy-test-01' };
    const copy = await siteCopyPage(input, fetcher);
    assert.equal(copy.id, 'art_copy');
    assert.equal(copy.title, 'Copy');
    assert.equal(calls[1]!.url, '/api/open-artifacts.artifacts.copy');
    assert.equal(calls[1]!.init?.method, 'POST');
    assert.deepEqual(bodyOf(calls[1]!), input);
    const denied = fakeFetch({ 'artifacts.copy': () => [403, { code: 'not_granted', message: 'Private folder required' }] });
    await assert.rejects(siteCopyPage(input, denied.fetcher), /Private folder required/);
  });

  it('offers installed types only to signed-in people and hides unavailable types', async () => {
    const { fetcher } = fakeFetch({ artifacts: { artifacts: [] }, 'artifacts.creatable': { types: [
      { id: 'docs', title: 'Docs', enabled: true, runnable: true },
      { id: 'page', title: 'Page', enabled: true, runnable: false },
    ] } });
    assert.deepEqual((await siteApi({ fetcher, folders: true }).list()).types.map((type) => type.id), ['docs']);
    assert.deepEqual((await siteApi({ fetcher, folders: false }).list()).types, []);
  });

  it("lists the site's artifacts in the page's shape: no type tiles, Opened as when it last changed, the role and folder kept", async () => {
    const { fetcher, calls } = fakeFetch({ artifacts: { artifacts: [ARTIFACT] } });
    const list = await siteApi({ fetcher, folders: true }).list();
    assert.equal(calls[0]!.url, '/api/open-artifacts.artifacts');
    assert.deepEqual(list.types, []);
    assert.equal(list.artifacts[0]!.openedAt, '2026-12-03T00:00:00Z');
    assert.equal(list.artifacts[0]!.role, 'viewer');
    assert.equal(list.artifacts[0]!.folderId, FOLDER.id);
    assert.equal(siteArtifact({ ...ARTIFACT, contentAt: undefined }).openedAt, '2026-12-02T00:00:00Z');
  });

  it('keeps to what the app that frames the page asked for', async () => {
    const theirs = { ...ARTIFACT, id: 'art_2', owner: { harness: 'other', session: 's' } } as unknown as ArtifactView;
    const mine = { ...ARTIFACT, id: 'art_3', owner: { harness: 'mine', session: 's' } } as unknown as ArtifactView;
    const { fetcher } = fakeFetch({ artifacts: { artifacts: [theirs, mine] } });
    const app = { library: { harness: 'mine' } } as Pick<HomeHost, 'library'>;
    assert.deepEqual((await siteApi({ fetcher, folders: true, app: () => app }).list()).artifacts.map((a) => a.id), ['art_3']);
  });

  it("opens an artifact at its Shell's address; rename and pin, delete to the trash and restore are POSTs", async () => {
    const { fetcher, calls } = fakeFetch({
      artifacts: { artifacts: [ARTIFACT] },
      'artifacts.update': { ...ARTIFACT, title: 'Plan' },
      'artifacts.delete': { deleted: 'art_1', folderKept: '' },
      'artifacts.restore': ARTIFACT,
    });
    const api = siteApi({ fetcher, folders: true });
    await api.list();
    assert.deepEqual(await api.open('art_1'), { url: '/a/art_1', sessionId: '', title: 'Deck' });
    assert.equal((await api.update('art_1', { title: 'Plan' })).title, 'Plan');
    assert.deepEqual(bodyOf(calls[2]!), { id: 'art_1', title: 'Plan' });
    const removed = await api.remove('art_1');
    assert.equal(removed.trash, 'art_1');
    assert.deepEqual(bodyOf(calls[3]!), { id: 'art_1' });
    await api.restore('art_1');
    assert.deepEqual(bodyOf(calls[4]!), { id: 'art_1' });
    for (const call of calls.slice(2)) assert.equal(call.init?.method, 'POST');
    assert.equal(await api.preview('art_1'), null);
    assert.equal(await api.saveThumbnail('art_1', 'v1', new Uint8Array()), null);
  });

  it('has folders only for a person who is signed in, on the folders routes', async () => {
    assert.equal(siteApi({ fetcher: fakeFetch({}).fetcher, folders: false }).folders, undefined);
    const { fetcher, calls } = fakeFetch({
      folders: { folders: [FOLDER], limits: { depth: 8, folders: 1000, children: 1000, name: 200 } },
      'folders.create': { folder: FOLDER },
      'folders.update': { folder: { ...FOLDER, name: 'Plans' } },
      'folders.delete': { moved: { artifacts: 0, folders: 0 } },
      'folders.move': { kind: 'artifact', id: 'art_1', folderId: FOLDER.id },
    });
    const folders = siteApi({ fetcher, folders: true }).folders!;
    assert.deepEqual((await folders.list()).folders.map((f) => f.name), ['Design']);
    assert.equal((await folders.create('Design', null)).id, FOLDER.id);
    assert.deepEqual(bodyOf(calls[1]!), { name: 'Design', parentId: null });
    await folders.update(FOLDER.id, { name: 'Plans' }, '2');
    assert.deepEqual(bodyOf(calls[2]!), { id: FOLDER.id, name: 'Plans', etag: '2' });
    await folders.remove(FOLDER.id, { contents: 'up' });
    assert.deepEqual(bodyOf(calls[3]!), { id: FOLDER.id, contents: 'up' });
    await folders.move({ kind: 'artifact', id: 'art_1' }, FOLDER.id);
    assert.deepEqual(bodyOf(calls[4]!), { kind: 'artifact', id: 'art_1', to: FOLDER.id });
    await folders.move({ kind: 'folder', id: 'fld_b' }, null, FOLDER.id, { confirm: 'tok_1' });
    assert.deepEqual(bodyOf(calls[5]!), { kind: 'folder', id: 'fld_b', to: null, from: FOLDER.id, confirm: 'tok_1' });
     // The owner's home page and description go to the site's folders.update as they are; null clears the home page.
    await folders.update(FOLDER.id, { home: 'art_1', description: 'What it is for' });
    assert.deepEqual(bodyOf(calls[6]!), { id: FOLDER.id, home: 'art_1', description: 'What it is for' });
    await folders.update(FOLDER.id, { home: null });
    assert.deepEqual(bodyOf(calls[7]!), { id: FOLDER.id, home: null });
    // A site has none of this computer's folder routes (suggestions, sharing to a site).
    assert.equal(folders.call, undefined);
  });

  it("throws a move's refusal with the site's code and the preview the page asks about", async () => {
    const { fetcher } = fakeFetch({ 'folders.move': () => [409, { code: 'move_preview_required', message: 'It changes who can open it.', preview: PREVIEW }] });
    await assert.rejects(siteApi({ fetcher, folders: true }).folders!.move({ kind: 'artifact', id: 'art_1' }, FOLDER.id), (error: unknown) => {
      assert.ok(error instanceof RouteError);
      assert.equal((error as RouteError).code, 'move_preview_required');
      assert.equal(error.message, 'It changes who can open it.');
      assert.deepEqual(errorPreview(error), PREVIEW);
      return true;
    });
  });

  it('reads the list again on artifact and folder events only', () => {
    let send: ((event: LibraryEvent) => void) | null = null;
    let stopped = false;
    const api = siteApi({
      fetcher: fakeFetch({}).fetcher,
      folders: true,
      events: (on) => ((send = on), () => (stopped = true)),
    });
    let reads = 0;
    const stop = api.events!(() => reads++, () => {});
    send!({ type: 'artifacts/changed' } as LibraryEvent);
    send!({ type: 'folders/changed' } as LibraryEvent);
    send!({ type: 'comments/changed' } as unknown as LibraryEvent);
    assert.equal(reads, 2);
    (stop as () => void)();
    assert.equal(stopped, true);
    assert.equal(siteApi({ fetcher: fakeFetch({}).fetcher, folders: true }).events!(() => {}, () => {}), null);
  });
});

describe('site library: the home page', () => {
  function env(app: HomeHost | null, shareFolder?: SiteHostEnv['shareFolder'], framed = app !== null) {
    const sent: HomeToHost[] = [];
    const went: string[] = [];
    const host = siteHost({
      appOrigin: 'https://site.test',
      app: () => app,
      framed,
      toApp: (message) => sent.push(message),
      navigate: (url) => went.push(url),
      copy: async () => {},
      visible: () => true,
      storage: null,
      typeOf: () => 'slides',
      ...(shareFolder ? { shareFolder } : {}),
    });
    return { host, sent, went };
  }


  it('passes the chosen type and current folder to the web creation handler', () => {
    const made: unknown[] = [];
    const host = siteHost({ appOrigin: 'https://site.test', app: () => null, framed: false, toApp: () => {}, navigate: () => {}, copy: async () => {}, visible: () => true, storage: null, typeOf: () => '', create: (type, into) => made.push({ type, into }) });
    assert.equal(host.canCreate(), true);
    host.create({ id: 'docs', title: 'Docs' }, 'fld_aaaaaaaaaa');
    assert.deepEqual(made, [{ type: { id: 'docs', title: 'Docs' }, into: 'fld_aaaaaaaaaa' }]);
  });

  it('makes nothing and starts no session; a folder links to its page on the site', () => {
    const { host } = env(null);
    assert.equal(host.canCreate(), false);
    assert.equal(host.folderLink!('fld_aaaaaaaaaa'), 'https://site.test/f/fld_aaaaaaaaaa');
    assert.equal(host.shareFolder, undefined, 'no Share dialog for someone who is not signed in');
    const shared: string[] = [];
    assert.ok(env(null, (folder) => shared.push(folder.id)).host.shareFolder);
  });

  it("gives a menu's Open in new tab its address on the site, and none inside an app", () => {
    const { host } = env(null);
    assert.equal(host.newTabLink!({ kind: 'artifact', id: 'art_1' }), 'https://site.test/a/art_1');
    assert.equal(host.newTabLink!({ kind: 'folder', id: 'fld_aaaaaaaaaa' }), 'https://site.test/f/fld_aaaaaaaaaa');
    // Framed is enough: the app may not have said hello yet, or never will.
    assert.equal(env(null, undefined, true).host.newTabLink!({ kind: 'artifact', id: 'art_1' }), null);
  });

  it("opens an artifact at its Shell's address, or in the app that frames the page when it shows artifacts", async () => {
    const plain = env(null);
    await plain.host.show({ url: '/a/art_1?panel=share', sessionId: '', title: 'Deck' }, null);
    assert.deepEqual(plain.went, ['/a/art_1?panel=share']);
    const framed = env({ caps: { artifacts: true } } as HomeHost);
    await framed.host.show({ url: '/a/art_1', sessionId: '', title: 'Deck' }, null);
    assert.deepEqual(framed.sent, [{ openArtifacts: 'open_artifact', url: 'https://site.test/a/art_1', id: 'art_1', title: 'Deck', type: 'slides' }]);
    assert.deepEqual(framed.went, []);
  });

  it("says the site's words for the trash, the page's own for the rest, in the page's language", () => {
    const home = (key: string, vars?: Record<string, string>) => `${key}${vars?.title ? `:${vars.title}` : ''}`;
    const en = siteWords(false, home);
    assert.equal(en('action.delete'), 'moveToTrash');
    assert.equal(en('toast.deleted', { title: 'Deck' }), 'movedToTrash:Deck');
    assert.equal(en('empty.body'), 'noArtifactsCloud');
    // A folder is deleted, not moved to the trash: what was in it moves up.
    assert.equal(en('folder.delete'), 'Delete');
    assert.equal(siteWords(true, home)('folder.delete'), '删除');
    assert.equal(en('folder.sharedWithYou'), 'Shared with you');
    assert.equal(siteWords(true, home)('folder.sharedWithYou'), '共享给你的');
    assert.equal(en('no.such.key'), 'no.such.key');
  });

  it("titles the page with the site's name, the page's own without one", () => {
    const home = (key: string) => key;
    assert.equal(siteWords(false, home, 'Acme Artifacts')('title'), 'Acme Artifacts');
    assert.equal(siteWords(true, home, 'Acme Artifacts')('title'), 'Acme Artifacts');
    assert.equal(siteWords(false, home)('title'), 'Open Artifacts');
    assert.equal(siteWords(false, home, '')('title'), 'Open Artifacts');
  });
});

describe('site library: Settings', () => {
  it('has sections only for a person who is signed in: Types where the site keeps them, the models where `sample` is the viewer’s, Trash always', () => {
    assert.deepEqual(siteSections({ signedIn: false, types: true, models: true }), []);
    assert.deepEqual(siteSections({ signedIn: true, types: false, models: false }), ['trash']);
    assert.deepEqual(siteSections({ signedIn: true, types: true, models: false }), ['types', 'trash']);
    assert.deepEqual(siteSections({ signedIn: true, types: true, models: true }), ['types', 'models', 'access', 'usage', 'trash']);
  });

  it("answers the settings view's model routes from this browser's, and refuses the rest", async () => {
    const calls: unknown[][] = [];
    const record = (name: string) => async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return { from: name };
    };
    const routes = {
      modelsList: record('modelsList'),
      modelsSet: record('modelsSet'),
      modelsRemove: record('modelsRemove'),
      modelsTest: record('modelsTest'),
      grantsList: record('grantsList'),
      grantsRevoke: record('grantsRevoke'),
      usageSummary: record('usageSummary'),
    } as unknown as SiteModelRoutes;
    const api = siteSettings(routes, ['https://api.example.com']);
    assert.deepEqual(api.browserKeys, { endpoints: ['https://api.example.com'] });
    assert.deepEqual(siteSettings(routes).browserKeys, {});
    assert.deepEqual(await api.call('models.list'), { from: 'modelsList' });
    await api.call('models.set', { body: { name: 'k', tabOnly: true } });
    await api.call('models.remove', { body: { name: 'k' } });
    await api.call('models.test', { body: { name: 'k' } });
    await api.call('grants.list', { query: { id: 'art_1' } });
    await api.call('grants.revoke', { body: { scope: 'all' } });
    await api.call('usage.summary');
    assert.deepEqual(calls, [
      ['modelsList'],
      ['modelsSet', { name: 'k', tabOnly: true }],
      ['modelsRemove', 'k'],
      ['modelsTest', { name: 'k' }],
      ['grantsList', 'art_1'],
      ['grantsRevoke', { scope: 'all' }],
      ['usageSummary', undefined],
    ]);
    // A site lists no types of a computer: an allowance is named by its type's id.
    assert.deepEqual(await api.call('types'), { types: [] });
    await assert.rejects(api.call('sites'), /not offered on a site/);
    await assert.rejects(api.call('runtime.status'), /not offered on a site/);
    // `sample` off: nothing is answered, and the keys are not said to be here.
    const none = siteSettings(null);
    assert.equal(none.browserKeys, undefined);
    await assert.rejects(none.call('models.list'), /not offered on a site/);
  });
});

describe('site library: the folder in the address', () => {
  it('reads /f/<id> and /, and leaves any other path alone', () => {
    assert.equal(folderOfPath('/'), null);
    assert.equal(folderOfPath('/f/fld_aaaaaaaaaa'), 'fld_aaaaaaaaaa');
    assert.equal(folderOfPath('/f/fld_aaaaaaaaaa/'), 'fld_aaaaaaaaaa');
    assert.equal(folderOfPath('/f/'), undefined);
    assert.equal(folderOfPath('/t/slides'), undefined);
    assert.equal(folderOfPath('/f/%E0%A4'), undefined);
    assert.equal(pathOfFolder(null), '/');
    assert.equal(pathOfFolder('a b'), '/f/a%20b');
  });

  /** The page's store, as far as the folder goes, and a browser window of one page at `path`. */
  function fixture(path: string) {
    let state = { folder: null as string | null };
    const listeners = new Set<(next: typeof state, previous: typeof state) => void>();
    let folders = [{ id: 'f1' }, { id: 'f2' }];
    const store: FolderStore = {
      getState: () => ({
        folder: state.folder,
        settings: null,
        folders,
        openFolder: (folder: string | null) => {
          const previous = state;
          state = { folder };
          for (const listener of listeners) listener(state, previous);
        },
      }),
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    };
    const entries = [path];
    let index = 0;
    const log: string[] = [];
    const popstate = new Set<() => void>();
    const win = {
      location: {
        get pathname() {
          return entries[index]!;
        },
      },
      history: {
        state: null,
        pushState: (_: unknown, __: string, url: string) => {
          entries.splice(index + 1, entries.length, url);
          index += 1;
          log.push(`push ${url}`);
        },
        replaceState: (_: unknown, __: string, url: string) => {
          entries[index] = url;
          log.push(`replace ${url}`);
        },
      },
      addEventListener: (_: string, on: () => void) => popstate.add(on),
      removeEventListener: (_: string, on: () => void) => popstate.delete(on),
    } as unknown as Window;
    const back = () => {
      index -= 1;
      for (const on of popstate) on();
    };
    return { store, win, log, back, folder: () => state.folder, drop: (id: string) => (folders = folders.filter((f) => f.id !== id)), listening: () => popstate.size };
  }

  it('opens on the folder the path names; going in and out of folders adds entries, Back goes back', () => {
    const { store, win, log, back, folder, listening } = fixture('/f/f1');
    const stop = syncFolderAddress(store, pathFolderAddress(win));
    assert.equal(folder(), 'f1');
    store.getState().openFolder('f2');
    store.getState().openFolder(null);
    assert.deepEqual(log, ['push /f/f2', 'push /']);
    back();
    assert.equal(folder(), 'f2');
    back();
    assert.equal(folder(), 'f1');
    assert.equal(log.length, 2, 'going back adds nothing');
    stop();
    assert.equal(listening(), 0);
  });

  it('a folder gone from the list gives way in the same entry; another page of the site is left alone', () => {
    const one = fixture('/f/f2');
    syncFolderAddress(one.store, pathFolderAddress(one.win));
    one.drop('f2');
    one.store.getState().openFolder(null);
    assert.deepEqual(one.log, ['replace /']);
    const two = fixture('/t/slides');
    syncFolderAddress(two.store, pathFolderAddress(two.win));
    assert.equal(two.folder(), null);
    two.store.getState().openFolder('f1');
    assert.deepEqual(two.log, []);
  });

  it("the daemon's page keeps its hash: settings hashes are not the library's", () => {
    let hash = '#settings/types';
    const address = hashFolderAddress({ hash: () => hash, pushed: () => false, push: () => {}, replace: () => {}, back: () => {}, listen: () => () => {} });
    assert.equal(address.read(), undefined);
    hash = '#folder/f1';
    assert.equal(address.read(), 'f1');
    hash = '';
    assert.equal(address.read(), null);
  });
});

describe('site library: sharing a folder', () => {
  const member = (id: string, role: 'viewer' | 'editor' = 'viewer') => ({ id, kind: 'user' as const, label: id, role });
  const VIEW: FolderShareView = {
    id: FOLDER.id,
    name: 'Design',
    links: { viewer: { on: true, url: 'https://site.test/s/v' }, editor: { on: false } } as FolderShareView['links'],
    cloud: { url: 'https://site.test/f/fld_aaaaaaaaaa', access: 'restricted', owner: { id: 'u1', name: 'Ann' }, members: [member('user:u2')], canManage: true },
    inherited: [],
  };

  it("draws as an artifact's share view, without an artifact's settings", () => {
    const view = folderShareAsView(VIEW);
    assert.equal(view.lan, false);
    assert.equal(view.links, VIEW.links);
    assert.deepEqual(view.cloud!.settings, { viewersCanExport: false, editorsCanAskAgent: false });
    assert.deepEqual(FOLDER_ACCESS, ['restricted', 'link']);
  });

  it("asks only what a folder has of an artifact's change", () => {
    assert.deepEqual(folderShareChange({ access: 'public' }), {});
    assert.deepEqual(folderShareChange({ access: 'link', settings: { viewersCanExport: true } } as never), { access: 'link' });
    // A guest who came in through its link is removed; a folder's guest has no role of their own to change.
    assert.deepEqual(folderShareChange({ guests: { g1: null, g2: 'editor' } }), { guests: { g1: null } });
    assert.deepEqual(folderShareChange({ guests: { g2: 'editor' } }), {});
    assert.deepEqual(folderShareChange({ members: { 'user:u2': null }, links: { viewer: false }, reset: [] }), { members: { 'user:u2': null }, links: { viewer: false } });
    assert.deepEqual(folderShareChange({ reset: ['editor'] }), { reset: ['editor'] });
  });

  it('shows a change at once: a role, someone removed, general access', () => {
    const changed = applyFolderShareChange(VIEW, { members: { 'user:u2': 'editor' }, access: 'link' });
    assert.equal(changed.cloud.members[0]!.role, 'editor');
    assert.equal(changed.cloud.access, 'link');
    assert.equal(changed.cloud.url, VIEW.cloud.url);
    assert.deepEqual(applyFolderShareChange(VIEW, { members: { 'user:u2': null } }).cloud.members, []);
  });

  it('lists the folders above that add someone, nearest first', () => {
    const above = inheritedAccess([
      { id: 'p1', name: 'Team', access: 'restricted', members: [member('user:u3')] },
      { id: 'p2', name: 'Quiet', access: 'restricted', members: [] },
      { id: 'p3', name: 'Open', access: 'link', members: [] },
    ]);
    assert.deepEqual(above.map((a) => [a.id, a.link, a.members.length]), [['p1', false, 1], ['p3', true, 0]]);
  });

  it("checks the site's answer enough to draw it", () => {
    assert.equal(folderShareViewOf(null), null);
    assert.equal(folderShareViewOf({ id: 'x' }), null);
    const read = folderShareViewOf({ id: 'x', cloud: { ...VIEW.cloud, access: 'public' } })!;
    assert.equal(read.cloud.access, 'restricted');
    assert.deepEqual(read.inherited, []);
    assert.deepEqual(read.links, {});
    assert.equal('people' in read, false, 'a site that does not say allows every kind');
    assert.deepEqual(folderShareViewOf({ ...VIEW, people: ['email'] })!.people, ['email']);
    assert.deepEqual(folderShareViewOf({ ...VIEW, people: [] })!.people, [], 'nobody by name');
    assert.equal('guests' in read, false);
    assert.equal('signIn' in read, false, 'links let guests in');
    assert.equal(folderShareViewOf({ ...VIEW, signIn: true })!.signIn, true, 'links need a signed-in person');
    assert.equal('signIn' in folderShareViewOf({ ...VIEW, signIn: 'yes' })!, false);
    const guest = { id: 'g1', name: 'Kim', role: 'viewer', joined: '2026-12-01T00:00:00Z', online: false, active: true };
    assert.deepEqual(folderShareViewOf({ ...VIEW, guests: [guest, null, { id: 3 }] })!.guests, [guest]);
  });

  it('lists who came in through its links as the Share panel lists guests: online first, then the one seen last', () => {
    const at = (id: string, seen: string, online = false) => ({ id, name: id, role: 'viewer' as const, joined: '2026-12-01T00:00:00Z', seen, online, active: true });
    const order = folderGuests({ guests: [at('old', '2026-12-02T00:00:00Z'), at('new', '2026-12-04T00:00:00Z'), at('here', '2026-12-01T00:00:00Z', true)] });
    assert.deepEqual(order.map((g) => g.id), ['here', 'new', 'old']);
    assert.deepEqual(folderGuests({}), []);
  });


  it('reads with a GET by id and changes with a same-origin JSON POST; a refusal throws the site\'s words', async () => {
    assert.equal(folderShareUrl('a b'), '/api/open-artifacts.folder.share?id=a+b');
    const { fetcher, calls } = fakeFetch({ 'folder.share': (call: Call) => (call.init?.method === 'POST' && bodyOf(call).access === 'link' ? [403, { message: 'Only its owner shares it.' }] : [200, VIEW]) });
    assert.equal((await readFolderShare(FOLDER.id, fetcher)).name, 'Design');
    assert.equal(calls[0]!.url, `/api/open-artifacts.folder.share?id=${FOLDER.id}`);
    await sendFolderShare(FOLDER.id, { members: { 'user:u2': 'editor' } }, fetcher);
    assert.equal(calls[1]!.init?.method, 'POST');
    assert.equal(new Headers(calls[1]!.init?.headers).get('content-type'), 'application/json');
    assert.deepEqual(bodyOf(calls[1]!), { id: FOLDER.id, members: { 'user:u2': 'editor' } });
    await assert.rejects(sendFolderShare(FOLDER.id, { access: 'link' }, fetcher), /Only its owner shares it\./);
  });
});
