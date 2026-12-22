/**
 * Multi-selection helpers, bulk capabilities, bulk Move options, and store selection/bulk actions.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FOLDER_LIMITS } from '@openartifactsai/protocol';
import type { FolderApi, PageApi } from '../src/api.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import { RouteError, type PageArtifact, type PageFolder } from '../src/library/routes.ts';
import {
  bulkCapabilities,
  bulkMoveOptions,
  marqueeSelection,
  parseSelectionKey,
  pruneSelection,
  rangeSelection,
  selectionKey,
  toggleSelection,
} from '../src/selection.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);
const ALL: PageFolder['can'] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];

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
  can: ALL,
  ...over,
});

describe('selection keys and pure operations', () => {
  it('builds and parses selection keys cleanly', () => {
    assert.equal(selectionKey({ kind: 'artifact', id: 'a1' }), 'artifact:a1');
    assert.equal(selectionKey({ kind: 'folder', id: 'fld_1:2' }), 'folder:fld_1:2');
    assert.deepEqual(parseSelectionKey('artifact:a1'), { kind: 'artifact', id: 'a1' });
    assert.deepEqual(parseSelectionKey('folder:fld_1:2'), { kind: 'folder', id: 'fld_1:2' });
    assert.equal(parseSelectionKey('artifact:'), null);
    assert.equal(parseSelectionKey('folder:'), null);
    assert.equal(parseSelectionKey('other:x'), null);
  });

  it('toggles keys without duplicates', () => {
    assert.deepEqual(toggleSelection([], 'artifact:a1'), ['artifact:a1']);
    assert.deepEqual(toggleSelection(['artifact:a1', 'folder:f1'], 'artifact:a1'), ['folder:f1']);
    assert.deepEqual(toggleSelection(['artifact:a1', 'artifact:a1', 'folder:f1'], 'artifact:a2'), ['artifact:a1', 'folder:f1', 'artifact:a2']);
  });

  it('computes visual range selections (forward, reverse, additive, and fallback anchor)', () => {
    const order = ['folder:f1', 'folder:f2', 'artifact:a1', 'artifact:a2', 'artifact:a3'];
    assert.deepEqual(rangeSelection(order, 'folder:f1', 'artifact:a2', false, []), ['folder:f1', 'folder:f2', 'artifact:a1', 'artifact:a2']);
    assert.deepEqual(rangeSelection(order, 'artifact:a2', 'folder:f2', false, ['artifact:a3']), ['folder:f2', 'artifact:a1', 'artifact:a2']);
    assert.deepEqual(rangeSelection(order, 'artifact:a1', 'artifact:a3', true, ['folder:f1']), ['folder:f1', 'artifact:a1', 'artifact:a2', 'artifact:a3']);
    assert.deepEqual(rangeSelection(order, null, 'artifact:a2', false, []), ['artifact:a2']);
    assert.deepEqual(rangeSelection(order, 'missing', 'artifact:a2', false, []), ['artifact:a2']);
    assert.deepEqual(rangeSelection(order, 'folder:f1', 'missing', false, ['folder:f1']), ['folder:f1']);
  });

  it('computes marquee replacement and XOR toggle mode', () => {
    assert.deepEqual(marqueeSelection(['artifact:a1'], ['artifact:a2', 'artifact:a2', 'folder:f1'], false), ['artifact:a2', 'folder:f1']);
    assert.deepEqual(marqueeSelection(['artifact:a1', 'artifact:a2'], ['artifact:a2', 'folder:f1', 'folder:f1'], true), ['artifact:a1', 'folder:f1']);
    assert.deepEqual(marqueeSelection(['artifact:a1'], [], true), ['artifact:a1']);
    assert.deepEqual(marqueeSelection(['artifact:a1'], [], false), []);
  });

  it('prunes invisible keys while keeping order', () => {
    assert.deepEqual(pruneSelection(['folder:f1', 'artifact:gone', 'artifact:a1', 'folder:f1'], new Set(['artifact:a1', 'folder:f1'])), ['folder:f1', 'artifact:a1']);
  });
});

describe('bulkCapabilities', () => {
  it('returns disabled capabilities when selection is empty', () => {
    assert.deepEqual(bulkCapabilities([], [], { hasFolders: true, localFolders: true, allFolders: [] }), {
      count: 0,
      canPin: false,
      pinTarget: true,
      canMove: false,
      canDelete: false,
    });
  });

  it('computes pinTarget based on whether all selected items are pinned', () => {
    const f1 = fold('f1', 'F1', null, { pinned: true });
    const a1 = art('a1', { pinned: true });
    const a2 = art('a2', { pinned: false });
    assert.deepEqual(bulkCapabilities([f1], [a1], { hasFolders: true, localFolders: true, allFolders: [f1] }), {
      count: 2,
      canPin: true,
      pinTarget: false,
      canMove: true,
      canDelete: true,
    });
    assert.equal(bulkCapabilities([f1], [a1, a2], { hasFolders: true, localFolders: true, allFolders: [f1] }).pinTarget, true);
  });

  it('gates move and delete on mixed permissions and local shared folders', () => {
    const ownerFolder = fold('f_own', 'Mine', null, { role: 'owner', can: [...ALL, 'share'] });
    const editorFolder = fold('f_ed', 'Edited', null, { role: 'editor', can: ['add_artifact', 'add_child'] });
    const ownerArt = art('a_own', { role: 'owner' });
    const viewerArt = art('a_view', { role: 'viewer' });
    const editorArt = art('a_ed', { role: 'editor' });

    assert.deepEqual(bulkCapabilities([ownerFolder], [ownerArt], { hasFolders: true, localFolders: false, allFolders: [ownerFolder] }), {
      count: 2,
      canPin: true,
      pinTarget: true,
      canMove: true,
      canDelete: true,
    });
    assert.deepEqual(bulkCapabilities([], [ownerArt, viewerArt], { hasFolders: true, localFolders: false, allFolders: [] }), {
      count: 2,
      canPin: true,
      pinTarget: true,
      canMove: false,
      canDelete: false,
    });
    assert.deepEqual(bulkCapabilities([editorFolder], [editorArt], { hasFolders: true, localFolders: false, allFolders: [editorFolder] }), {
      count: 2,
      canPin: true,
      pinTarget: true,
      canMove: false,
      canDelete: false,
    });
    assert.equal(bulkCapabilities([], [ownerArt], { hasFolders: false, localFolders: false, allFolders: [] }).canMove, false);

    const share = (id: string) => ({
      id,
      url: `https://x.test/f/${id}`,
      endpoint: 'https://x.test',
      auto: false,
      allow_copy: false,
      updated_at: '2026-12-01T00:00:00.000Z',
      members: {},
    });
    const localShared = fold('f_shared', 'Shared', null, { shared: true, shares: { official: share('s1') } });
    const parentOfShared = fold('f_parent', 'Parent', null);
    const childShared = fold('f_child', 'Child', 'f_parent', { shared: true, shares: { official: share('s2') } });
    assert.equal(bulkCapabilities([localShared], [], { hasFolders: true, localFolders: true, allFolders: [localShared] }).canDelete, false);
    assert.equal(bulkCapabilities([parentOfShared], [], { hasFolders: true, localFolders: true, allFolders: [parentOfShared, childShared] }).canDelete, false);
    assert.equal(bulkCapabilities([localShared], [], { hasFolders: true, localFolders: false, allFolders: [localShared] }).canDelete, true);
  });
});

describe('bulkMoveOptions', () => {
  it('combines destination refusals across multiple selected items', () => {
    const f1 = fold('f1', 'One');
    const f2 = fold('f2', 'Two');
    const f2Child = fold('f2c', 'Sub', 'f2');
    const aRoot = art('a1', { folderId: null });
    const aInF1 = art('a2', { folderId: 'f1' });
    const opts = bulkMoveOptions(
      [{ kind: 'artifact', id: 'a1' }, { kind: 'artifact', id: 'a2' }, { kind: 'folder', id: 'f2' }],
      [f1, f2, f2Child],
      [aRoot, aInF1],
      FOLDER_LIMITS,
      { noFolder: 'No folder', locale: 'en' },
    );
    const byId = new Map(opts.map((o) => [o.id ?? '', o.refusal]));
    assert.equal(byId.get(''), null, 'not all items are at root');
    assert.equal(byId.get('f1'), null, 'a1 and f2 are not in f1 yet');
    assert.equal(byId.get('f2'), 'self', 'cannot move f2 into itself');
    assert.equal(byId.get('f2c'), 'inside', 'cannot move f2 into its child');

    const rootOnly = bulkMoveOptions(
      [{ kind: 'artifact', id: 'a1' }, { kind: 'folder', id: 'f1' }],
      [f1, f2],
      [aRoot, aInF1],
      FOLDER_LIMITS,
      { noFolder: 'No folder', locale: 'en' },
    );
    assert.equal(rootOnly.find((o) => o.id === null)?.refusal, 'here', 'both already at root');
  });
});

describe('store selection and bulk actions', () => {
  function makeStore(options: {
    artifacts?: PageArtifact[];
    folders?: PageFolder[];
    move?: FolderApi['move'];
  }) {
    let artifacts = [...(options.artifacts ?? [])];
    let folders = [...(options.folders ?? [])];
    const updatedArtifacts: Array<{ id: string; pinned?: boolean }> = [];
    const updatedFolders: Array<{ id: string; pinned?: boolean }> = [];
    const removedArtifacts: string[] = [];
    const removedFolders: Array<{ id: string; contents?: 'up' }> = [];

    const folderApi: FolderApi = {
      list: async () => ({ folders: folders.map((f) => ({ ...f })), limits: FOLDER_LIMITS }),
      create: async () => folders[0]!,
      update: async (id, patch) => {
        updatedFolders.push({ id, ...patch });
        folders = folders.map((f) => (f.id === id ? { ...f, ...patch } : f));
        return folders.find((f) => f.id === id)!;
      },
      remove: async (id, opts) => {
        removedFolders.push({ id, ...(opts?.contents ? { contents: opts.contents } : {}) });
        const target = folders.find((f) => f.id === id);
        const parent = target?.parentId ?? null;
        folders = folders.filter((f) => f.id !== id).map((f) => (f.parentId === id ? { ...f, parentId: parent } : f));
        artifacts = artifacts.map((a) => (a.folderId === id ? { ...a, folderId: parent } : a));
      },
      move:
        options.move ??
        (async (what, to) => {
          if (what.kind === 'artifact') artifacts = artifacts.map((a) => (a.id === what.id ? { ...a, folderId: to } : a));
          else folders = folders.map((f) => (f.id === what.id ? { ...f, parentId: to } : f));
        }),
    };
    let onEvent: Parameters<PageApi['events']>[0] | undefined;
    const api: PageApi = {
      list: async () => ({ artifacts: artifacts.map((a) => ({ ...a })), types: [{ id: 'docs', title: 'Docs', description: '' }] }),
      open: async () => ({ url: '', sessionId: '', title: '' }),
      preview: async () => null,
      update: async (id, patch) => {
        updatedArtifacts.push({ id, ...patch });
        artifacts = artifacts.map((a) => (a.id === id ? { ...a, ...patch } : a));
        return artifacts.find((a) => a.id === id)!;
      },
      remove: async (id) => {
        removedArtifacts.push(id);
        artifacts = artifacts.filter((a) => a.id !== id);
        return { trash: '', path: '' };
      },
      restore: async () => artifacts[0]!,
      saveThumbnail: async () => null,
      thumbnailUrl: () => '',
      events: (listener) => {
        onEvent = listener;
        return () => { onEvent = undefined; };
      },
      folders: folderApi,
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
    return {
      store,
      api,
      emit: (event: unknown) => onEvent?.(event),
      updatedArtifacts,
      updatedFolders,
      removedArtifacts,
      removedFolders,
      dropArtifact: (id: string) => {
        artifacts = artifacts.filter((a) => a.id !== id);
      },
    };
  }

  it('drains a burst of library events during a pending read without applying its stale snapshot', async () => {
    const old = art('a1', { title: 'Before' });
    const { api, emit, store } = makeStore({ artifacts: [old], folders: [fold('f1', 'Before folder')] });
    const originals = { list: api.list, folders: api.folders!.list };
    await store.getState().reload();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    api.list = async () => {
      if (++reads === 1) {
        await gate;
        return originals.list();
      }
      return { ...(await originals.list()), artifacts: [{ ...old, title: 'After' }] };
    };
    api.folders!.list = async () => {
      const result = await originals.folders();
      return reads === 1 ? result : { ...result, folders: [fold('f1', 'After folder')] };
    };
    const stop = store.getState().watchEvents();
    try {
      const loading = store.getState().reload();
      await Promise.resolve();
      assert.equal(reads, 1);
      emit({ type: 'artifact-changed' });
      emit({ type: 'folders-changed' });
      // Let a debounced reload try to run while the old request still owns the in-flight promise.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      release();
      await loading;
      assert.equal(reads, 2);
      assert.equal(store.getState().artifacts[0]?.title, 'After');
      assert.equal(store.getState().folders[0]?.name, 'After folder');
    } finally {
      stop();
    }
  });

  it('never reverts a completed rename when an older snapshot resolves afterward', async () => {
    const old = art('a1', { title: 'Before' });
    const folder = fold('f1', 'Before folder');
    const { api, store } = makeStore({ artifacts: [old], folders: [folder] });
    await store.getState().reload();
    const original = api.list;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    api.list = async () => {
      if (++reads !== 1) return original();
      const before = await original();
      await gate;
      return before;
    };
    const loading = store.getState().reload();
    await store.getState().rename(old, 'After');
    await store.getState().renameFolder(folder, 'After folder');
    const seen: string[] = [];
    const unsubscribe = store.subscribe((state) => seen.push([state.artifacts[0]?.title, state.folders[0]?.name].join('/')));
    try {
      release();
      await loading;
      assert.equal(reads, 2);
      assert.equal(store.getState().artifacts[0]?.title, 'After');
      assert.equal(store.getState().folders[0]?.name, 'After folder');
      assert.ok(seen.every((names) => names === 'After/After folder'));
    } finally {
      unsubscribe();
    }
  });

  it('clears selection on folder navigation and settings, and prunes deleted items on reload', async () => {
    const f1 = fold('f1', 'F1');
    const a1 = art('a1');
    const a2 = art('a2');
    const { store, dropArtifact } = makeStore({ folders: [f1], artifacts: [a1, a2] });
    await store.getState().reload();

    store.getState().toggleSelected('artifact:a1');
    store.getState().toggleSelected('artifact:a2');
    assert.deepEqual(store.getState().selected, ['artifact:a1', 'artifact:a2']);

    dropArtifact('a1');
    await store.getState().reload();
    assert.deepEqual(store.getState().selected, ['artifact:a2']);

    store.getState().openFolder('f1');
    assert.deepEqual(store.getState().selected, []);
    assert.equal(store.getState().selectionAnchor, null);

    store.getState().selectAllVisible(['artifact:a2']);
    store.getState().openSettings();
    assert.deepEqual(store.getState().selected, []);
  });

  it('runs bulkPin, bulkMove (with move_preview_required confirmation), and bulkRemove', async () => {
    const f1 = fold('f1', 'Team', null, { shared: true });
    const f2 = fold('f2', 'Empty');
    const a1 = art('a1');
    const a2 = art('a2');
    const preview = { gains: { people: 2, link: false }, loses: { people: 0, link: false }, from: null, to: 'Team', digest: 'd1' };
    const { store, updatedArtifacts, updatedFolders, removedArtifacts, removedFolders } = makeStore({
      folders: [f1, f2],
      artifacts: [a1, a2],
      move: async (what, to, _from, opts) => {
        if (to === 'f1' && opts?.confirm !== 'd1') throw new RouteError('confirm', 'move_preview_required', { preview });
        if (what.kind === 'artifact') {
          const next = store.getState().artifacts.map((a) => (a.id === what.id ? { ...a, folderId: to } : a));
          store.setState({ artifacts: next });
        }
      },
    });
    await store.getState().reload();

    await store.getState().bulkPin(
      [{ kind: 'folder', id: 'f2' }, { kind: 'artifact', id: 'a1' }],
      true,
    );
    assert.deepEqual(updatedArtifacts, [{ id: 'a1', pinned: true }]);
    assert.deepEqual(updatedFolders, [{ id: 'f2', pinned: true }]);
    assert.equal(store.getState().toast?.message, 'Pinned 2 items.');

    // Bulk move two artifacts into a shared folder requiring confirmation.
    store.getState().setSelected(['artifact:a1', 'artifact:a2']);
    const movePromise = store.getState().bulkMove([{ kind: 'artifact', id: 'a1' }, { kind: 'artifact', id: 'a2' }], 'f1');
    await movePromise;
    assert.equal(store.getState().moveConfirm?.what.id, 'a1');
    await store.getState().confirmMove();
    assert.equal(store.getState().moveConfirm?.what.id, 'a2');
    await store.getState().confirmMove();
    assert.equal(store.getState().moveConfirm, null);
    assert.deepEqual(store.getState().selected, []);
    assert.equal(store.getState().toast?.message, 'Moved 2 items to Team.');

    await store.getState().bulkRemove([{ kind: 'artifact', id: 'a2' }, { kind: 'folder', id: 'f2' }]);
    assert.deepEqual(removedArtifacts, ['a2']);
    assert.deepEqual(removedFolders.map((r) => r.id), ['f2']);
    assert.equal(store.getState().toast?.message, 'Deleted 2 items.');
  });
});

describe('bulk move consistency (#104)', () => {
  /** A library whose daemon holds the truth: every list reads it, every move changes it. */
  function makeLibrary(options: { artifacts: PageArtifact[]; folders: PageFolder[]; fail?: (what: { kind: string; id: string }, to: string | null, confirm?: string) => Error | null }) {
    let artifacts = options.artifacts.map((a) => ({ ...a }));
    let folders = options.folders.map((f) => ({ ...f }));
    const moves: string[] = [];
    let hold: Promise<void> | null = null;
    let reads = 0;
    /** Holds the next read after it has taken its snapshot: it answers only when `release` runs. */
    const holdNextRead = () => {
      let release!: () => void;
      hold = new Promise<void>((resolve) => { release = resolve; });
      return () => release();
    };
    let moveGate: Promise<void> | null = null;
    const holdMoves = () => {
      let release!: () => void;
      moveGate = new Promise<void>((resolve) => { release = resolve; });
      return () => { moveGate = null; release(); };
    };
    const snapshot = () => ({ artifacts: artifacts.map((a) => ({ ...a })), folders: folders.map((f) => ({ ...f })) });
    const api: PageApi = {
      list: async () => {
        reads++;
        const taken = snapshot();
        const waiting = hold;
        hold = null;
        if (waiting) await waiting;
        return { artifacts: taken.artifacts, types: [{ id: 'docs', title: 'Docs', description: '' }] };
      },
      open: async () => ({ url: '', sessionId: '', title: '' }),
      preview: async () => null,
      update: async (id) => artifacts.find((a) => a.id === id)!,
      remove: async () => ({ trash: '', path: '' }),
      restore: async () => artifacts[0]!,
      saveThumbnail: async () => null,
      thumbnailUrl: () => '',
      events: () => () => {},
      folders: {
        list: async () => ({ folders: snapshot().folders, limits: FOLDER_LIMITS }),
        create: async () => folders[0]!,
        update: async (id) => folders.find((f) => f.id === id)!,
        remove: async () => {},
        move: async (what, to, _from, opts) => {
          if (moveGate) await moveGate;
          const failure = options.fail?.(what, to, opts?.confirm) ?? null;
          if (failure) throw failure;
          moves.push(`${what.kind}:${what.id}`);
          if (what.kind === 'artifact') artifacts = artifacts.map((a) => (a.id === what.id ? { ...a, folderId: to } : a));
          else folders = folders.map((f) => (f.id === what.id ? { ...f, parentId: to } : f));
        },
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
    return { store, moves, holdNextRead, holdMoves, reads: () => reads, server: () => snapshot() };
  }

  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  const placeOfArtifacts = (list: readonly PageArtifact[]) => Object.fromEntries(list.map((a) => [a.id, a.folderId]));
  const three = () => [art('a1', { folderId: 'src' }), art('a2', { folderId: 'src' }), art('a3', { folderId: 'src' })];
  const subjects = (...ids: string[]) => ids.map((id) => ({ kind: 'artifact' as const, id }));

  it('keeps every moved item in the destination when a read taken before the move answers after it', async () => {
    const lib = makeLibrary({ artifacts: three(), folders: [fold('src', 'Source'), fold('dst', 'Destination')] });
    await lib.store.getState().reload();
    lib.store.getState().openFolder('src');
    lib.store.getState().setSelected(['artifact:a1', 'artifact:a2', 'artifact:a3']);
    const release = lib.holdNextRead();
    const stale = lib.store.getState().reload();
    await lib.store.getState().bulkMove(subjects('a1', 'a2', 'a3'), 'dst');
    release();
    await stale;
    await settle();
    assert.deepEqual(lib.moves, ['artifact:a1', 'artifact:a2', 'artifact:a3']);
    assert.deepEqual(placeOfArtifacts(lib.store.getState().artifacts), { a1: 'dst', a2: 'dst', a3: 'dst' });
    assert.deepEqual(placeOfArtifacts(lib.server().artifacts), { a1: 'dst', a2: 'dst', a3: 'dst' });
    assert.deepEqual(lib.store.getState().selected, []);
    assert.equal(lib.store.getState().bulkBusy, false);
    assert.equal(lib.store.getState().toast?.message, 'Moved 3 items to Destination.');
  });

  it('says what moved and keeps what did not selected for a retry when one move fails part way', async () => {
    const lib = makeLibrary({
      artifacts: three(),
      folders: [fold('src', 'Source'), fold('dst', 'Destination')],
      fail: (what) => (what.id === 'a2' && failing ? new Error('disk is busy') : null),
    });
    let failing = true;
    await lib.store.getState().reload();
    lib.store.getState().openFolder('src');
    lib.store.getState().setSelected(['artifact:a1', 'artifact:a2', 'artifact:a3']);
    const release = lib.holdNextRead();
    const stale = lib.store.getState().reload();
    await lib.store.getState().bulkMove(subjects('a1', 'a2', 'a3'), 'dst');
    release();
    await stale;
    await settle();
    // The page shows what the daemon holds: a1 moved once, a2 failed, a3 never tried.
    assert.deepEqual(lib.moves, ['artifact:a1']);
    assert.deepEqual(placeOfArtifacts(lib.server().artifacts), { a1: 'dst', a2: 'src', a3: 'src' });
    assert.deepEqual(placeOfArtifacts(lib.store.getState().artifacts), { a1: 'dst', a2: 'src', a3: 'src' });
    assert.deepEqual(lib.store.getState().selected, ['artifact:a2', 'artifact:a3']);
    assert.equal(lib.store.getState().bulkBusy, false);
    const said = lib.store.getState().toast;
    assert.equal(said?.kind, 'error');
    assert.match(said?.message ?? '', /^Moved 1 of 3 items to Destination\. /);
    assert.match(said?.message ?? '', /disk is busy/);

    // A retry of what is still selected sends only what did not move.
    failing = false;
    const retry = lib.store.getState().selected.map((key) => ({ kind: 'artifact' as const, id: key.slice('artifact:'.length) }));
    await lib.store.getState().bulkMove(retry, 'dst');
    await settle();
    assert.deepEqual(lib.moves, ['artifact:a1', 'artifact:a2', 'artifact:a3']);
    assert.deepEqual(placeOfArtifacts(lib.store.getState().artifacts), { a1: 'dst', a2: 'dst', a3: 'dst' });
    assert.deepEqual(lib.store.getState().selected, []);
  });

  it('reports the moves already made when a later item is refused', async () => {
    const lib = makeLibrary({ artifacts: three(), folders: [fold('src', 'Source'), fold('dst', 'Destination')] });
    await lib.store.getState().reload();
    lib.store.getState().openFolder('src');
    lib.store.getState().setSelected(['artifact:a1', 'artifact:a2', 'artifact:a3']);
    const release = lib.holdMoves();
    const running = lib.store.getState().bulkMove(subjects('a1', 'a2', 'a3'), 'dst');
    await settle();
    // While a1 is on its way, the destination is deleted elsewhere: a2 can no longer go there.
    lib.store.setState({ folders: lib.store.getState().folders.filter((f) => f.id !== 'dst') });
    release();
    await running;
    await settle();
    assert.deepEqual(lib.moves, ['artifact:a1']);
    assert.match(lib.store.getState().toast?.message ?? '', /^Moved 1 of 3 items/);
    assert.deepEqual(lib.store.getState().selected, ['artifact:a2', 'artifact:a3']);
    assert.equal(lib.store.getState().bulkBusy, false);
  });

  it('moves nothing when the destination is one of the selected folders', async () => {
    const lib = makeLibrary({
      artifacts: [art('a1', { folderId: 'src' }), art('a2', { folderId: 'src' })],
      folders: [fold('src', 'Source'), fold('dst', 'Destination', 'src')],
    });
    await lib.store.getState().reload();
    lib.store.getState().openFolder('src');
    lib.store.getState().setSelected(['artifact:a1', 'artifact:a2', 'folder:dst']);
    await lib.store.getState().bulkMove([...subjects('a1', 'a2'), { kind: 'folder', id: 'dst' }], 'dst');
    await settle();
    assert.deepEqual(lib.moves, []);
    assert.deepEqual(placeOfArtifacts(lib.store.getState().artifacts), { a1: 'src', a2: 'src' });
    assert.equal(lib.store.getState().toast?.kind, 'error');
    assert.deepEqual(lib.store.getState().selected, ['artifact:a1', 'artifact:a2', 'folder:dst']);
    assert.equal(lib.store.getState().bulkBusy, false);
  });

  it('moves a selected folder with what it holds instead of pulling its selected contents out', async () => {
    const lib = makeLibrary({
      artifacts: [art('a1', { folderId: 'box' }), art('a2', { folderId: 'src' })],
      folders: [fold('src', 'Source'), fold('box', 'Box', 'src'), fold('inner', 'Inner', 'box'), fold('dst', 'Destination')],
    });
    await lib.store.getState().reload();
    await lib.store.getState().bulkMove(
      [{ kind: 'artifact', id: 'a1' }, { kind: 'folder', id: 'inner' }, { kind: 'folder', id: 'box' }, { kind: 'artifact', id: 'a2' }, { kind: 'artifact', id: 'a2' }],
      'dst',
    );
    await settle();
    assert.deepEqual(lib.moves, ['folder:box', 'artifact:a2']);
    const server = lib.server();
    assert.equal(server.folders.find((f) => f.id === 'box')?.parentId, 'dst');
    assert.equal(server.folders.find((f) => f.id === 'inner')?.parentId, 'box');
    assert.deepEqual(placeOfArtifacts(server.artifacts), { a1: 'box', a2: 'dst' });
    assert.equal(lib.store.getState().toast?.message, 'Moved 2 items to Destination.');
  });

  it('leaves the selection of the folder opened meanwhile alone when an earlier bulk move ends', async () => {
    const lib = makeLibrary({
      artifacts: [...three(), art('b1', { folderId: 'other' })],
      folders: [fold('src', 'Source'), fold('dst', 'Destination'), fold('other', 'Other')],
    });
    await lib.store.getState().reload();
    lib.store.getState().openFolder('src');
    lib.store.getState().setSelected(['artifact:a1', 'artifact:a2', 'artifact:a3']);
    const release = lib.holdMoves();
    const running = lib.store.getState().bulkMove(subjects('a1', 'a2', 'a3'), 'dst');
    await settle();
    lib.store.getState().openFolder('other');
    // A second batch cannot start while the first one is still sending.
    assert.equal(lib.store.getState().bulkBusy, true);
    lib.store.getState().setSelected(['artifact:b1']);
    release();
    await running;
    await settle();
    assert.deepEqual(lib.moves, ['artifact:a1', 'artifact:a2', 'artifact:a3']);
    assert.deepEqual(lib.store.getState().selected, ['artifact:b1']);
    assert.equal(lib.store.getState().folder, 'other');
    assert.equal(lib.store.getState().bulkBusy, false);
  });

  it('keeps what moved and the rest selected where it was when a confirmation is declined part way', async () => {
    const preview = { gains: { people: 2, link: false }, loses: { people: 0, link: false }, from: 'Source', to: 'Team', digest: 'd1' };
    const lib = makeLibrary({
      artifacts: three(),
      folders: [fold('src', 'Source'), fold('dst', 'Team', null, { shared: true })],
      fail: (what, _to, confirm) => (what.id === 'a2' && confirm !== 'd1' ? new RouteError('confirm', 'move_preview_required', { preview }) : null),
    });
    await lib.store.getState().reload();
    lib.store.getState().openFolder('src');
    lib.store.getState().setSelected(['artifact:a1', 'artifact:a2', 'artifact:a3']);
    await lib.store.getState().bulkMove(subjects('a1', 'a2', 'a3'), 'dst');
    assert.equal(lib.store.getState().moveConfirm?.what.id, 'a2');
    assert.equal(lib.store.getState().bulkBusy, true);
    lib.store.getState().cancelMove();
    await settle();
    assert.deepEqual(lib.moves, ['artifact:a1']);
    assert.deepEqual(placeOfArtifacts(lib.store.getState().artifacts), { a1: 'dst', a2: 'src', a3: 'src' });
    assert.deepEqual(lib.store.getState().selected, ['artifact:a2', 'artifact:a3']);
    assert.equal(lib.store.getState().toast?.message, 'Moved 1 item to Team.');
    assert.equal(lib.store.getState().bulkBusy, false);

    // Confirmed this time, the retry moves only what is left, each once.
    await lib.store.getState().bulkMove(subjects('a2', 'a3'), 'dst');
    await lib.store.getState().confirmMove();
    await settle();
    assert.deepEqual(lib.moves, ['artifact:a1', 'artifact:a2', 'artifact:a3']);
    assert.deepEqual(lib.store.getState().selected, []);
    assert.equal(lib.store.getState().toast?.message, 'Moved 2 items to Team.');
  });

  it('keeps a single move when a read taken before it answers while it is on its way', async () => {
    const lib = makeLibrary({ artifacts: [art('a1', { folderId: 'src' })], folders: [fold('src', 'Source'), fold('dst', 'Destination')] });
    await lib.store.getState().reload();
    const releaseMove = lib.holdMoves();
    const releaseRead = lib.holdNextRead();
    const stale = lib.store.getState().reload();
    const moving = lib.store.getState().move({ kind: 'artifact', id: 'a1' }, 'dst');
    await settle();
    releaseRead();
    await stale;
    releaseMove();
    assert.equal(await moving, true);
    await settle();
    assert.deepEqual(placeOfArtifacts(lib.server().artifacts), { a1: 'dst' });
    assert.deepEqual(placeOfArtifacts(lib.store.getState().artifacts), { a1: 'dst' });
  });
});
