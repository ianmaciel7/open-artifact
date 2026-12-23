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
let toasts: import('./toast-stub.ts').ToastSeen[];

before(async () => {
  sync = await import('../src/services/sync.ts');
  ({ useFiles } = await import('../src/state/files.ts'));
  ({ provideSession } = await import('../src/services/session.ts'));
  ({ toasts } = await import('./toast-stub.ts'));
});

/** An error as the runtime raises it. */
const artifactError = (code: string): Error => Object.assign(new Error(code), { name: 'ArtifactError', code });

/** The batches the page published, and what the next publish does. */
let published: PublishBatch[];
let next: (batch: PublishBatch) => Promise<{ hashes: Record<string, string | null> }>;
const answer = async (batch: PublishBatch) => ({ hashes: Object.fromEntries(Object.keys(batch).map((path) => [path, `${path}-saved`])) });

beforeEach(() => {
  // Saves the sync service schedules (and the backoff while offline) wait on fake timers, never on real ones.
  mock.timers.enable({ apis: ['setTimeout'] });
  published = [];
  next = answer;
  toasts.length = 0;
  provideSession({
    artifact: { publish: (batch: PublishBatch) => (published.push(batch), next(batch)) },
    viewer: { name: 'Ana' },
    canEdit: true,
    isOwner: true,
    assets: null, agent: null, room: null, downloads: null, comments: null, history: null, shell: null,
  } as unknown as Parameters<typeof provideSession>[0]);
  // A conflict on notes.md: ours says "mine", theirs says "theirs".
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null });
  useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'notes.md': { hash: 'h0', size: 4 } }, server: { 'notes.md': 'base' } });
  useFiles.getState().edit({ 'notes.md': 'mine' });
  useFiles.getState().addConflict({ path: 'notes.md', mine: 'mine', theirs: 'theirs', theirsHash: 'h1' });
});

afterEach(() => mock.timers.reset());

const titles = (): string[] => toasts.map((t) => t.title ?? '');
const SAVED = 'Your version was saved as a copy';

describe('Keep as copy: saved only once the server has the copy', () => {
  it('says the copy is waiting to save, not saved, while its publish is pending', () => {
    sync.saveMineAsCopy('notes.md');
    assert.equal(published.length, 0, 'nothing was published yet');
    assert.ok(!titles().includes(SAVED), `no "saved" before the publish: ${JSON.stringify(titles())}`);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0]!.title, 'Your version was kept as a copy');
    assert.match(toasts[0]!.description ?? '', /notes-mine\.md/);
    assert.match(toasts[0]!.description ?? '', /not saved yet/);
    assert.equal(useFiles.getState().texts['notes-mine.md'], 'mine');
  });

  it('confirms the copy as saved after the ack for that path and content', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.equal(published.length, 1);
    assert.deepEqual(published[0]!['project/notes-mine.md'], { content: 'mine', ifMatch: null });
    assert.deepEqual(titles(), ['Your version was kept as a copy', SAVED]);
    assert.equal(toasts[1]!.description, 'notes-mine.md');
    assert.equal(useFiles.getState().server['notes-mine.md'], 'mine');
    // Later saves do not say it again.
    useFiles.getState().edit({ 'notes.md': 'theirs, edited' });
    await sync.flush();
    assert.equal(titles().filter((t) => t === SAVED).length, 1);
  });

  it('does not confirm on a save that did not carry the copy', async () => {
    // A save already on its way when Keep as copy is chosen carries other files only.
    next = async (batch) => ({ hashes: Object.fromEntries(Object.keys(batch).filter((p) => p !== 'project/notes-mine.md').map((p) => [p, `${p}-saved`])) });
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.ok(!titles().includes(SAVED));
  });

  it('offline: says the copy is not saved yet and why, keeps its text, and confirms once it saves', async () => {
    next = async () => { throw new Error('fetch failed'); };
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.equal(useFiles.getState().save, 'offline');
    assert.ok(!titles().includes(SAVED));
    const notice = toasts.at(-1)!;
    assert.equal(notice.title, 'Your copy is not saved yet');
    assert.match(notice.description ?? '', /notes-mine\.md/);
    assert.match(notice.description ?? '', /offline|connection/i);
    assert.equal(useFiles.getState().texts['notes-mine.md'], 'mine', 'the copy is kept');
    // Retrying while still offline does not say it again.
    await sync.flush();
    assert.equal(titles().filter((t) => t === 'Your copy is not saved yet').length, 1);
    // Back online.
    next = answer;
    await sync.flush();
    assert.equal(titles().at(-1), SAVED);
    assert.equal(useFiles.getState().server['notes-mine.md'], 'mine');
  });

  it('not_writer: says the copy is not saved and why, and keeps its text', async () => {
    next = async () => { throw artifactError('not_writer'); };
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.equal(useFiles.getState().readOnly, true);
    assert.ok(!titles().includes(SAVED));
    const notice = toasts.find((t) => t.title === 'Your copy was not saved');
    assert.ok(notice, `a notice for the copy: ${JSON.stringify(titles())}`);
    assert.match(notice.description ?? '', /notes-mine\.md/);
    assert.match(notice.description ?? '', /can no longer edit this design system/);
    assert.equal(useFiles.getState().texts['notes-mine.md'], 'mine', 'the copy is kept');
  });
});
