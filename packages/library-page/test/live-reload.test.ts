/**
 * The list read again for library events that keep coming: it still shows, is read a limited number of times, and
 * always ends on what the last event told of.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { FOLDER_LIMITS } from '@openartifactsai/protocol';
import type { PageApi } from '../src/api.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import type { PageArtifact, PageFolder } from '../src/library/routes.ts';
import { createPageStore, type PageHost, type PageStore } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);

const art = (id: string, title: string): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title,
  openedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  shared: false,
  thumbnail: null,
  openable: true,
  viewUrl: `http://127.0.0.1:1/a/${id}`,
  folderId: null,
});

const host: PageHost = {
  canCreate: () => true,
  create: () => {},
  away: () => false,
  pendingWindow: () => null,
  show: async () => ({ sessionGone: false }),
  copy: async () => {},
  visible: () => true,
};

/** Where a busy library stops sending events: a page that reads without end fails the test instead of hanging it. */
const RUNAWAY = 50;

/** A page over a library of one artifact, whose events the test sends. */
function makePage() {
  let title = 'First';
  let reads = 0;
  let failing = false;
  let duringRead: (() => void) | null = null;
  let onEvent: (() => void) | undefined;
  const api = {
    list: async () => {
      reads++;
      const answer = { artifacts: [art('a1', title)], types: [] };
      if (reads < RUNAWAY) duringRead?.();
      if (failing) throw new Error('The site is away.');
      return answer;
    },
    update: async (id: string, patch: { title?: string }) => {
      title = patch.title ?? title;
      return art(id, title);
    },
    events: (listener: () => void) => {
      onEvent = listener;
      return () => { onEvent = undefined; };
    },
    folders: { list: async () => ({ folders: [], limits: FOLDER_LIMITS }) },
  } as unknown as PageApi;
  const store = createPageStore({ api, host, t });
  return {
    store,
    reads: () => reads,
    title: () => store.getState().artifacts[0]?.title,
    emit: () => onEvent?.(),
    set: (next: string) => { title = next; },
    fail: (now: boolean) => { failing = now; },
    during: (run: (() => void) | null) => { duringRead = run; },
  };
}

describe('library events that keep coming', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  /** Lets `ms` pass in small steps, what is under way answering between them; `each` runs at every step. */
  const pass = async (ms: number, each?: () => void) => {
    for (let at = 0; at < ms; at += 50) {
      each?.();
      mock.timers.tick(50);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };

  it('shows the list when an event arrives during every read', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.during(page.emit);
    await page.store.getState().reload();
    assert.equal(page.store.getState().status, 'ready');
    assert.equal(page.title(), 'First');
    assert.ok(page.reads() <= 2, `${page.reads()} reads`);
    stop();
  });

  it('reads at a limited rate while events keep coming, and once more after the last one', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.during(page.emit);
    await page.store.getState().reload();
    await pass(30_000);
    assert.ok(page.reads() > 4, `${page.reads()} reads: the list is not read again`);
    assert.ok(page.reads() <= 26, `${page.reads()} reads in 30 s`);
    page.during(null);
    page.set('Last');
    await pass(4_000);
    assert.equal(page.title(), 'Last');
    const settled = page.reads();
    await pass(30_000);
    assert.equal(page.reads(), settled);
    stop();
  });

  it('reads again though the events are closer together than the wait after one', async () => {
    const page = makePage();
    await page.store.getState().reload();
    const stop = page.store.getState().watchEvents();
    page.set('Second');
    await pass(1_000, page.emit);
    assert.equal(page.title(), 'Second');
    await pass(29_000, page.emit);
    assert.ok(page.reads() <= 24, `${page.reads()} reads in 30 s`);
    stop();
  });

  it('says a read failed when an event arrives during every one, and recovers', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.fail(true);
    page.during(page.emit);
    await page.store.getState().reload();
    assert.equal(page.store.getState().status, 'error');
    assert.ok(page.reads() <= 2, `${page.reads()} reads`);
    page.fail(false);
    await pass(1_000);
    assert.equal(page.store.getState().status, 'ready');
    stop();
  });

  it('never puts an old name back when a rename ends during a read, however many events arrive', async () => {
    const page = makePage();
    await page.store.getState().reload();
    const stop = page.store.getState().watchEvents();
    const first = page.store.getState().artifacts[0]!;
    // The rename ends during the second read of the reload, the one the page would show whatever the events.
    let renamed: Promise<void> | undefined;
    page.during(() => {
      page.emit();
      if (page.reads() === 3) renamed = page.store.getState().rename(first, 'Renamed');
    });
    const seen: (string | undefined)[] = [];
    const unsubscribe = page.store.subscribe(() => { if (renamed) seen.push(page.title()); });
    await page.store.getState().reload();
    await renamed;
    assert.ok(seen.length > 0);
    assert.deepEqual([...new Set(seen)], ['Renamed']);
    assert.ok(page.reads() <= 4, `${page.reads()} reads`);
    unsubscribe();
    stop();
  });

  it('reads nothing more once the page stops listening', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.during(() => {
      page.emit();
      if (page.reads() === 2) stop();
    });
    await page.store.getState().reload();
    await pass(10_000);
    assert.equal(page.reads(), 2);

    const again = page.store.getState().watchEvents();
    page.emit();
    again();
    await pass(10_000);
    assert.equal(page.reads(), 2);
  });

  for (const first of [0, 1]) {
    it(`keeps one page's updates when the ${first === 0 ? 'first' : 'second'} of two stops listening`, async () => {
      let title = 'First';
      let list = () => {};
      const listeners = new Set<() => void>();
      const api = {
        list: async () => {
          const answer = { artifacts: [art('a1', title)], types: [] };
          list();
          return answer;
        },
        events: (listener: () => void) => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      } as unknown as PageApi;
      const store = createPageStore({ api, host, t });
      const stops = [store.getState().watchEvents(), store.getState().watchEvents()];
      stops[first]!();
      // An event overtakes both reads, so only the reload put off for later can show what it told of.
      list = () => { for (const one of listeners) one(); };
      await store.getState().reload();
      list = () => {};
      title = 'Last';
      await pass(4_000);
      assert.equal(store.getState().artifacts[0]?.title, 'Last');
      stops[1 - first]!();
    });
  }
});

const fold = (id: string, name: string): PageFolder => ({
  id,
  name,
  parentId: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  etag: `e-${id}`,
  can: ['rename', 'move', 'delete', 'add_artifact', 'add_child'],
}) as unknown as PageFolder;

/**
 * A page over a library of artifacts `a1`, `a2` and folders `f1`, `f2`, whose reads wait to be let through. An answer
 * holds the library as it was when it was asked for.
 */
function makeHeldPage() {
  let artifacts = [art('a1', 'One'), art('a2', 'Two')];
  let folders = [fold('f1', 'First'), fold('f2', 'Second')];
  let onEvent: (() => void) | undefined;
  let holding = false;
  const held: (() => void)[] = [];
  const counts = { reads: 0, writes: 0 };
  const change = <T extends { id: string }>(all: T[], id: string, patch: Partial<T>) => all.map((one) => (one.id === id ? { ...one, ...patch } : one));
  const wrote = <T>(answer: T): T => {
    counts.writes++;
    return answer;
  };
  const api = {
    list: () => {
      counts.reads++;
      const answer = { artifacts: [...artifacts], types: [] };
      return holding ? new Promise((resolve) => { held.push(() => resolve(answer)); }) : Promise.resolve(answer);
    },
    update: async (id: string, patch: Partial<PageArtifact>) => {
      artifacts = change(artifacts, id, patch);
      return wrote(artifacts.find((a) => a.id === id)!);
    },
    remove: async (id: string) => {
      artifacts = artifacts.filter((a) => a.id !== id);
      return wrote({ trash: `t-${id}`, path: '' });
    },
    restore: async () => {
      artifacts = [...artifacts, art('back', 'Back')];
      return wrote(artifacts.at(-1)!);
    },
    duplicate: async (id: string, options?: { folderId?: string | null }) => {
      artifacts = [...artifacts, { ...art('copy', `Copy of ${id}`), folderId: options?.folderId ?? null }];
      return wrote(artifacts.at(-1)!);
    },
    importLink: async () => {
      artifacts = [...artifacts, art('copy', 'Imported')];
      return wrote({ ...artifacts.at(-1)!, notes: ['One picture was left out.'] });
    },
    events: (listener: () => void) => {
      onEvent = listener;
      return () => { onEvent = undefined; };
    },
    folders: {
      list: async () => ({ folders: [...folders], limits: FOLDER_LIMITS }),
      create: async (name: string, parentId: string | null) => {
        folders = [...folders, { ...fold('new', name), parentId }];
        return wrote(folders.at(-1)!);
      },
      update: async (id: string, patch: Partial<PageFolder>) => {
        folders = change(folders, id, patch);
        return wrote(folders.find((f) => f.id === id)!);
      },
      remove: async (id: string) => {
        folders = folders.filter((f) => f.id !== id);
        wrote(undefined);
      },
      move: async (what: { kind: string; id: string }, to: string | null) => {
        if (what.kind === 'artifact') artifacts = change(artifacts, what.id, { folderId: to });
        else folders = change(folders, what.id, { parentId: to });
        wrote(undefined);
      },
      call: async (_route: string, init: { body: { id: string } }) => {
        folders = change(folders, init.body.id, { description: 'Shared' });
        return wrote({ folder: folders.find((f) => f.id === init.body.id)!, progress: {} });
      },
    },
  };
  const store = createPageStore({ api: api as unknown as PageApi, host, t });
  return {
    store,
    counts,
    hold: (now: boolean) => { holding = now; },
    held: () => held.length,
    release: () => { for (const go of held.splice(0)) go(); },
    emit: () => onEvent?.(),
    /** A change the host makes past the store. */
    addPast: () => { artifacts = [...artifacts, art('copy', 'Copied')]; wrote(undefined); },
  };
}

describe('a change made on the page while an older list is on its way', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const artifact = (s: PageStore, id: string) => s.artifacts.find((a) => a.id === id);
  const folder = (s: PageStore, id: string) => s.folders.find((f) => f.id === id);

  /**
   * Makes a change while the second read of a reload is on its way, the one shown whatever the events. Every list shown
   * from then on must hold the change (`holds`), and the reads must stay bounded.
   */
  async function overtake(act: (s: PageStore) => unknown, holds: (s: PageStore) => boolean, before?: (s: PageStore) => unknown) {
    const page = makeHeldPage();
    const { store, counts } = page;
    await store.getState().reload();
    await before?.(store.getState());
    await settle();
    const stop = store.getState().watchEvents();
    counts.reads = 0;
    counts.writes = 0;
    page.hold(true);
    const reload = store.getState().reload();
    await settle();
    page.emit();
    page.release();
    await settle();
    assert.equal(counts.reads, 2);
    assert.equal(page.held(), 1);
    const acted = act(store.getState());
    await settle();
    assert.ok(counts.writes > 0, 'nothing was written');
    page.emit();
    let shown = store.getState();
    const lists: boolean[] = [];
    const unsubscribe = store.subscribe((s) => {
      if (s.artifacts !== shown.artifacts || s.folders !== shown.folders) lists.push(holds(s));
      shown = s;
    });
    page.hold(false);
    page.release();
    await Promise.all([reload, acted]);
    await settle();
    assert.ok(lists.length > 0, 'no list was shown');
    assert.ok(lists.every(Boolean), 'a list from before the change was shown over it');
    assert.ok(holds(store.getState()));
    assert.ok(counts.reads <= 2 + counts.writes, `${counts.reads} reads for ${counts.writes} changes`);
    unsubscribe();
    stop();
    return page;
  }

  const changes: Record<string, [act: (s: PageStore) => unknown, holds: (s: PageStore) => boolean, before?: (s: PageStore) => unknown]> = {
    'a rename': [(s) => s.rename(artifact(s, 'a1')!, 'Renamed'), (s) => artifact(s, 'a1')?.title === 'Renamed'],
    'a pin': [(s) => s.pin(artifact(s, 'a1')!, true), (s) => artifact(s, 'a1')?.pinned === true],
    'an unpin': [(s) => s.pin(artifact(s, 'a1')!, false), (s) => artifact(s, 'a1')?.pinned === false, (s) => s.pin(artifact(s, 'a1')!, true)],
    'a delete': [(s) => s.remove(artifact(s, 'a1')!), (s) => !artifact(s, 'a1')],
    'a restore': [(s) => s.undo('t-back'), (s) => !!artifact(s, 'back')],
    'a duplicate': [(s) => s.duplicate(artifact(s, 'a1')!), (s) => !!artifact(s, 'copy')],
    'a paste': [(s) => s.pasteArtifact('f1'), (s) => artifact(s, 'copy')?.folderId === 'f1', (s) => s.copyArtifact(artifact(s, 'a1')!)],
    'an import from a link': [(s) => s.importLink(), (s) => !!artifact(s, 'copy'), (s) => s.openImport('https://openartifacts.net/a/abcdefghij0123456789')],
    'a move': [(s) => s.move({ kind: 'artifact', id: 'a1' }, 'f1'), (s) => artifact(s, 'a1')?.folderId === 'f1'],
    'a new folder': [(s) => s.createFolder('Made', null), (s) => !!folder(s, 'new')],
    'a folder rename': [(s) => s.renameFolder(folder(s, 'f1')!, 'Renamed'), (s) => folder(s, 'f1')?.name === 'Renamed'],
    'a folder pin': [(s) => s.pinFolder(folder(s, 'f1')!, true), (s) => folder(s, 'f1')?.pinned === true],
    'a folder unpin': [(s) => s.pinFolder(folder(s, 'f1')!, false), (s) => folder(s, 'f1')?.pinned === false, (s) => s.pinFolder(folder(s, 'f1')!, true)],
    'a folder delete': [(s) => s.removeFolder(folder(s, 'f1')!), (s) => !folder(s, 'f1')],
    'a folder move': [(s) => s.move({ kind: 'folder', id: 'f1' }, 'f2'), (s) => folder(s, 'f1')?.parentId === 'f2'],
    'a folder description': [(s) => s.describeFolder(folder(s, 'f1')!, 'Words'), (s) => folder(s, 'f1')?.description === 'Words'],
    'folder instructions': [(s) => s.instructFolder(folder(s, 'f1')!, 'Words'), (s) => folder(s, 'f1')?.instructions === 'Words'],
    'a folder home page': [(s) => s.setFolderHome(folder(s, 'f1')!, artifact(s, 'a1')!), (s) => (folder(s, 'f1') as { home?: string | null } | undefined)?.home === 'a1'],
    'a folder of a project': [(s) => s.folderFromProject('/work/site'), (s) => !!folder(s, 'new')],
    'a change of what a folder shares': [(s) => s.setExcluded(folder(s, 'f1')!, 'site', artifact(s, 'a1')!, true), (s) => folder(s, 'f1')?.description === 'Shared'],
    'a pin of several': [
      (s) => s.bulkPin([{ kind: 'artifact', id: 'a1' }, { kind: 'folder', id: 'f1' }], true),
      (s) => artifact(s, 'a1')?.pinned === true && folder(s, 'f1')?.pinned === true,
    ],
    'a delete of several': [
      (s) => s.bulkRemove([{ kind: 'artifact', id: 'a1' }, { kind: 'artifact', id: 'a2' }, { kind: 'folder', id: 'f1' }]),
      (s) => s.artifacts.length === 0 && !folder(s, 'f1'),
    ],
  };
  for (const [what, [act, holds, before]] of Object.entries(changes)) {
    it(`never shows the older list over ${what}`, async () => {
      await overtake(act, holds, before);
    });
  }

  it('stays in a folder made and opened while the older list was on its way', async () => {
    const page = await overtake(
      async (s) => {
        await s.createFolder('Made', null);
        s.openFolder('new');
      },
      (s) => s.folder === 'new' && !!folder(s, 'new'),
    );
    assert.equal(page.store.getState().folder, 'new');
  });

  it('never shows the older list after a change the host made past the store', async () => {
    const page = makeHeldPage();
    const { store } = page;
    page.hold(true);
    const reload = store.getState().reload();
    await settle();
    page.addPast();
    const changed = store.getState().changed();
    const shown: boolean[] = [];
    const unsubscribe = store.subscribe((s) => { if (s.artifacts.length > 0) shown.push(!!artifact(s, 'copy')); });
    page.hold(false);
    page.release();
    await Promise.all([reload, changed]);
    assert.ok(shown.length > 0);
    assert.ok(shown.every(Boolean), 'the list from before the change was shown');
    assert.equal(page.counts.reads, 2);
    unsubscribe();
  });

  it('keeps a pin when a list from before it is shown while the pin is on its way', async () => {
    for (const kind of ['artifact', 'folder'] as const) {
      let finish = () => {};
      const sent = new Promise<void>((resolve) => { finish = resolve; });
      const api = {
        list: async () => ({ artifacts: [art('a1', 'One')], types: [] }),
        update: () => sent,
        events: () => null,
        folders: { list: async () => ({ folders: [fold('f1', 'First')], limits: FOLDER_LIMITS }), update: () => sent },
      } as unknown as PageApi;
      const store = createPageStore({ api, host, t });
      await store.getState().reload();
      const s = store.getState();
      const pinned = kind === 'artifact' ? s.pin(artifact(s, 'a1')!, true) : s.pinFolder(folder(s, 'f1')!, true);
      await store.getState().reload();
      finish();
      await pinned;
      const now = store.getState();
      assert.equal((kind === 'artifact' ? artifact(now, 'a1') : folder(now, 'f1'))?.pinned, true, kind);
    }
  });
});
