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

type Sync = typeof import('../src/services/sync.ts');
let sync: Sync;
let useFiles: typeof import('../src/state/files.ts').useFiles;
let provideSession: typeof import('../src/services/session.ts').provideSession;

before(async () => {
  sync = await import('../src/services/sync.ts');
  ({ useFiles } = await import('../src/state/files.ts'));
  ({ provideSession } = await import('../src/services/session.ts'));
});

/** Each publish waits until the test settles it; every settled one fails as offline. */
let published: PublishBatch[];
let pending: Array<() => void>;
const offline = (): Promise<never> => new Promise((_, reject) => pending.push(() => reject(new Error('fetch failed'))));

/** Lets every queued promise reaction run (the saves chain several awaits). */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
/** Fails the oldest publish still waiting, then lets the page react. */
const failNext = async (): Promise<void> => {
  const reject = pending.shift();
  assert.ok(reject, 'a publish is waiting');
  reject();
  await settle();
};

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  published = [];
  pending = [];
  provideSession({
    artifact: { publish: (batch: PublishBatch) => (published.push(batch), offline()) },
    viewer: { name: 'Ana' },
    canEdit: true,
    isOwner: true,
    assets: null, agent: null, room: null, downloads: null, comments: null, history: null, shell: null,
  } as unknown as Parameters<typeof provideSession>[0]);
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null });
  useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'notes.md': { hash: 'h0', size: 4 } }, server: { 'notes.md': 'base' } });
  useFiles.getState().edit({ 'notes.md': 'mine' });
});

afterEach(async () => {
  // Leave no save of this test running into the next one, and no retry timer: with nothing left to save, the retry
  // runs and ends without publishing. (A timer of one test's fake clock, cleared in the next, upsets that one.)
  while (pending.length) await failNext();
  useFiles.getState().load({ title: 'T', readOnly: false, listing: {}, server: {} });
  mock.timers.runAll();
  await settle();
  assert.equal(pending.length, 0);
  mock.timers.reset();
});

describe('Save now while a save is on its way', () => {
  it('clicks made while a save is in flight wait for it and run one more save, not one each', async () => {
    void sync.flush();
    await settle();
    assert.equal(published.length, 1, 'the first save is on its way');
    // Three clicks while it waits.
    void sync.saveNow();
    void sync.saveNow();
    void sync.saveNow();
    await settle();
    assert.equal(published.length, 1, 'nothing more goes out while the first save waits');
    await failNext();
    assert.equal(published.length, 2, 'the clicks ran one save between them');
    await failNext();
    assert.equal(published.length, 2, 'and no queued save after it');
    assert.equal(useFiles.getState().save, 'offline');
  });

  it('clicks during a manual save do not restart the back-off, and the retry waits it out', async () => {
    void sync.saveNow();
    await settle();
    void sync.saveNow();
    void sync.saveNow();
    await failNext();
    assert.equal(published.length, 1, 'duplicate clicks joined the save on its way');
    // The back-off started from the beginning once (2 s, doubled by the failure): the retry is 4 s away.
    mock.timers.tick(3_999);
    await settle();
    assert.equal(published.length, 1, 'no retry before the back-off');
    mock.timers.tick(1);
    await settle();
    assert.equal(published.length, 2, 'the retry goes after 4 s');
    await failNext();
    // That retry failed too: the next one waits 8 s, unless the viewer asks for a save.
    mock.timers.tick(7_999);
    await settle();
    assert.equal(published.length, 2);
    void sync.saveNow();
    await settle();
    assert.equal(published.length, 3, 'a new click saves at once');
    await failNext();
    // …and starts the back-off from the beginning: the next retry is 4 s away again, not 16 s.
    mock.timers.tick(3_999);
    await settle();
    assert.equal(published.length, 3);
    mock.timers.tick(1);
    await settle();
    assert.equal(published.length, 4);
  });

  it('a click after the save on its way failed is a fresh save (and a fresh back-off)', async () => {
    void sync.saveNow();
    await settle();
    await failNext();
    assert.equal(published.length, 1);
    void sync.saveNow();
    await settle();
    assert.equal(published.length, 2, 'the click no longer joins the save that ended');
  });
});
