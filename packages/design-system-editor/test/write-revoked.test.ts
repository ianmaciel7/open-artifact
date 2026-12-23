/**
 * Edit access taken away while the page is open (#73, T73-5): once a save
 * is refused as `not_writer`, nothing the page hears later gives editing
 * back, not even an index that turns editing off and on again.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { PublishBatch } from '@openartifactsai/runtime';

// The toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let sync: typeof import('../src/services/sync.ts');
let useFiles: typeof import('../src/state/files.ts').useFiles;
let provideSession: typeof import('../src/services/session.ts').provideSession;

before(async () => {
  sync = await import('../src/services/sync.ts');
  ({ useFiles } = await import('../src/state/files.ts'));
  ({ provideSession } = await import('../src/services/session.ts'));
});

const artifactError = (code: string): Error => Object.assign(new Error(code), { name: 'ArtifactError', code });

const index = (extra: Record<string, unknown> = {}): string => JSON.stringify({
  v: 3, layout: 'files', createdOnFiles: { v: 1, at: '2026-12-01T00:00:00Z' }, title: 'Acme', namespace: 'Acme',
  libraries: [], sections: {}, groups: [], assetGroups: {}, blobs: {}, docs: { sections: [] }, ...extra,
});

/** What the host answers when the page reads a file, per artifact path. */
let disk: Record<string, string>;
let publish: (batch: PublishBatch) => Promise<{ hashes: Record<string, string | null> }>;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  disk = {};
  publish = async (batch) => ({ hashes: Object.fromEntries(Object.keys(batch).map((path) => [path, `${path}-saved`])) });
  provideSession({
    artifact: {
      publish: (batch: PublishBatch) => publish(batch),
      readText: async (path: string) => {
        if (!(path in disk)) throw artifactError('not_found');
        return disk[path]!;
      },
    },
    viewer: { name: 'Ana' },
    canEdit: true,
    isOwner: true,
    assets: null, agent: null, room: null, downloads: null, comments: null, history: null, shell: null,
  } as unknown as Parameters<typeof provideSession>[0]);
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null, reading: {} });
  useFiles.getState().load({
    title: 'T', readOnly: false,
    listing: { 'design-system.json': { hash: 'i0', size: 1 }, 'notes.md': { hash: 'n0', size: 4 } },
    server: { 'design-system.json': index(), 'notes.md': 'base' },
  });
});

afterEach(() => mock.timers.reset());

/** The index changes elsewhere to `text`. */
async function indexChanged(text: string, hash: string): Promise<void> {
  disk['project/design-system.json'] = text;
  await sync.applyRemote({ 'project/design-system.json': hash });
}

describe('edit access taken away while the page is open', () => {
  it('stays read-only when the index turns editing off and on again after a refused save', async () => {
    publish = async () => { throw artifactError('not_writer'); };
    useFiles.getState().edit({ 'notes.md': 'mine' });
    await sync.flush();
    assert.equal(useFiles.getState().readOnly, true, 'the refused save makes the page read-only');

    await indexChanged(index({ editing: 'off' }), 'i1');
    assert.equal(useFiles.getState().readOnly, true);
    await indexChanged(index(), 'i2');
    assert.equal(useFiles.getState().readOnly, true, 'an index that allows editing again does not give back edit access');
    assert.equal(useFiles.getState().save, 'readonly');
  });

  it('saves stay off after a refused save even if some state says the page is editable again', async () => {
    let publishes = 0;
    publish = async () => { publishes++; throw artifactError('not_writer'); };
    useFiles.getState().edit({ 'notes.md': 'mine' });
    await sync.flush();
    assert.equal(publishes, 1);
    // Whatever restores an older working state (it should not), the save path itself checks the access.
    useFiles.setState({ readOnly: false, save: 'dirty' });
    useFiles.getState().edit({ 'notes.md': 'mine, again' });
    sync.schedule(0);
    mock.timers.runAll();
    await sync.flush();
    assert.equal(publishes, 1, 'no save goes out once the host refused one');
  });

  it('a viewer who can edit still follows the index off and on', async () => {
    await indexChanged(index({ editing: 'off' }), 'i1');
    assert.equal(useFiles.getState().readOnly, true);
    assert.equal(useFiles.getState().readOnlyReason, 'off');
    await indexChanged(index(), 'i2');
    assert.equal(useFiles.getState().readOnly, false);
    assert.equal(useFiles.getState().readOnlyReason, null);
  });
});

/** A promise the test settles when it chooses. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Lets every queued promise reaction run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

describe('edit access taken away while a version is being opened or previewed', () => {
  /** Publishes the test holds; until it sets `hold`, saves are answered at once. */
  type Held = ReturnType<typeof deferred<{ hashes: Record<string, string | null> }>>;
  type Listing = Record<string, { sha256: string; size: number }>;

  /** A session with version history whose listing and save answers the test controls. */
  async function withHistory(): Promise<{ files: ReturnType<typeof deferred<Listing>>; published: PublishBatch[]; saves: Held[]; hold: () => void }> {
    const files = deferred<Listing>();
    const published: PublishBatch[] = [];
    const saves: Held[] = [];
    let holding = false;
    provideSession({
      artifact: {
        publish: (batch: PublishBatch) => {
          published.push(batch);
          if (!holding) return Promise.resolve({ hashes: Object.fromEntries(Object.keys(batch).map((path) => [path, `${path}-saved`])) });
          const save = deferred<{ hashes: Record<string, string | null> }>();
          saves.push(save);
          return save.promise;
        },
        readText: async () => { throw artifactError('not_found'); },
      },
      history: {
        files: () => files.promise,
        read: async (_n: number, path: string) => (path === 'project/design-system.json' ? index() : 'old'),
      },
      viewer: { name: 'Ana' },
      canEdit: true,
      isOwner: true,
      assets: null, agent: null, room: null, downloads: null, comments: null, shell: null,
    } as unknown as Parameters<typeof provideSession>[0]);
    // The generated files the index asks for are saved first, so that only the viewer's save is left to hold.
    await sync.flush();
    published.length = 0;
    return { files, published, saves, hold: () => { holding = true; } };
  }

  it('a save refused while the version is being read: leaving the version keeps the page read-only', async () => {
    const { files, published, saves, hold } = await withHistory();
    hold();
    const opening = sync.enterPreview(1);
    await settle();
    // While the version's listing is on its way, the viewer edits and the save goes out.
    useFiles.getState().edit({ 'notes.md': 'mine' });
    void sync.flush();
    await settle();
    assert.equal(published.length, 1);
    assert.equal(useFiles.getState().save, 'saving');
    // The version opens (it keeps the working state as it is now: editable, saving)…
    files.resolve({ 'project/design-system.json': { sha256: 'v1', size: 1 }, 'project/notes.md': { sha256: 'v2', size: 3 } });
    await opening;
    assert.equal(useFiles.getState().preview, 1);
    // …then the save is refused: edit access was taken away.
    saves[0]!.reject(artifactError('not_writer'));
    await settle();

    await sync.exitPreview();
    const state = useFiles.getState();
    assert.equal(state.preview, null);
    assert.equal(state.readOnly, true, 'back on the current files, the page stays read-only');
    assert.equal(state.save, 'readonly');
    // Nothing saves from now on, whether scheduled or asked for.
    sync.schedule(0);
    mock.timers.runAll();
    await sync.flush();
    await settle();
    assert.equal(published.length, 1, 'no save goes out after the refusal');
  });

  it('a save refused before the version opened: leaving the version keeps the page read-only', async () => {
    const { files, published, saves, hold } = await withHistory();
    hold();
    useFiles.getState().edit({ 'notes.md': 'mine' });
    void sync.flush();
    await settle();
    assert.equal(published.length, 1);
    // Opening a version waits for the save on its way; it is refused.
    const opening = sync.enterPreview(1);
    saves[0]!.reject(artifactError('not_writer'));
    await settle();
    files.resolve({ 'project/design-system.json': { sha256: 'v1', size: 1 } });
    await opening;
    await sync.exitPreview();
    assert.equal(useFiles.getState().readOnly, true);
    assert.equal(useFiles.getState().save, 'readonly');
  });

  it('a viewer who can still edit gets back to editing after the version', async () => {
    const { files, published } = await withHistory();
    const opening = sync.enterPreview(1);
    await settle();
    files.resolve({ 'project/design-system.json': { sha256: 'v1', size: 1 } });
    await opening;
    assert.equal(useFiles.getState().readOnly, true, 'a version is shown read-only');
    await sync.exitPreview();
    assert.equal(useFiles.getState().readOnly, false);
    assert.equal(useFiles.getState().preview, null);
    assert.equal(published.length, 0);
  });
});
