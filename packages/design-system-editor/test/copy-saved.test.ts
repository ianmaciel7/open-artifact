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

const NOT_YET = 'Your copy is not saved yet';
const NOT_SAVED = 'Your copy was not saved';
const COPY = 'notes-mine.md';

describe('Keep as copy, then the copy is deleted before it saves', () => {
  it('a local delete: the deleted copy is gone from texts and not published', async () => {
    sync.saveMineAsCopy('notes.md');
    assert.deepEqual(await sync.deleteFiles([COPY]), [COPY]);
    assert.equal(typeof useFiles.getState().texts[COPY], 'undefined');
    await sync.flush();
    assert.equal(published.length, 0, 'nothing to publish: the flush had no batch');
    assert.ok(!titles().includes(SAVED));
  });

  it('offline on another file after an empty flush: no notice for the deleted copy', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.deleteFiles([COPY]);
    await sync.flush();
    assert.equal(published.length, 0);
    next = async () => { throw new Error('fetch failed'); };
    useFiles.getState().edit({ 'notes.md': 'theirs, edited' });
    await sync.flush();
    assert.equal(useFiles.getState().save, 'offline');
    assert.ok(!titles().includes(NOT_YET), `no "not saved yet" for a deleted copy: ${JSON.stringify(titles())}`);
    assert.ok(!titles().includes(SAVED));
  });

  it('offline on another file without an empty flush first: no notice for the deleted copy', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.deleteFiles([COPY]);
    next = async () => { throw new Error('fetch failed'); };
    useFiles.getState().edit({ 'notes.md': 'theirs, edited' });
    await sync.flush();
    assert.equal(useFiles.getState().save, 'offline');
    assert.ok(!titles().includes(NOT_YET), JSON.stringify(titles()));
  });

  it('not_writer on another file after an empty flush: no notice for the deleted copy', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.deleteFiles([COPY]);
    await sync.flush();
    next = async () => { throw artifactError('not_writer'); };
    useFiles.getState().edit({ 'notes.md': 'theirs, edited' });
    await sync.flush();
    assert.equal(useFiles.getState().readOnly, true);
    assert.ok(!titles().includes(NOT_SAVED), `no "not saved" for a deleted copy: ${JSON.stringify(titles())}`);
  });

  it('a copy that is not the deleted one keeps its pending notice', async () => {
    sync.saveMineAsCopy('notes.md');
    // A second conflict, on other.md, kept as a copy too.
    useFiles.getState().acknowledge({ 'other.md': { text: 'base', hash: 'o0' } });
    useFiles.getState().edit({ 'other.md': 'mine' });
    useFiles.getState().addConflict({ path: 'other.md', mine: 'mine', theirs: 'theirs', theirsHash: 'o1' });
    sync.saveMineAsCopy('other.md');
    await sync.deleteFiles([COPY]);
    next = async () => { throw new Error('fetch failed'); };
    await sync.flush();
    const notices = toasts.filter((t) => t.title === NOT_YET);
    assert.equal(notices.length, 1, JSON.stringify(titles()));
    assert.match(notices[0]!.description ?? '', /other-mine\.md/);
  });

  it('the name can be used again after the delete, and that copy is tracked anew', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.deleteFiles([COPY]);
    await sync.flush();
    // A new conflict on notes.md, kept as a copy under the same name.
    useFiles.getState().edit({ 'notes.md': 'mine again' });
    useFiles.getState().addConflict({ path: 'notes.md', mine: 'mine again', theirs: 'theirs 2', theirsHash: 'h2' });
    sync.saveMineAsCopy('notes.md');
    assert.equal(useFiles.getState().texts[COPY], 'mine again', 'the freed name is used');
    next = async () => { throw new Error('fetch failed'); };
    await sync.flush();
    assert.equal(titles().filter((t) => t === NOT_YET).length, 1, 'the new copy is told offline once');
    next = answer;
    await sync.flush();
    assert.equal(titles().filter((t) => t === SAVED).length, 1);
    assert.equal(useFiles.getState().server[COPY], 'mine again');
  });

  it('a delete after the copy saved: published as a delete, the saved toast only once', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.deepEqual(titles(), ['Your version was kept as a copy', SAVED]);
    assert.deepEqual(await sync.deleteFiles([COPY]), [COPY]);
    assert.equal(published.at(-1)!['project/notes-mine.md'], null);
    next = async () => { throw new Error('fetch failed'); };
    useFiles.getState().edit({ 'notes.md': 'theirs, edited' });
    await sync.flush();
    assert.equal(titles().filter((t) => t === SAVED).length, 1);
    assert.ok(!titles().includes(NOT_YET));
  });

  it('a delete that fails keeps the saved copy', async () => {
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    // Already saved: a delete that fails leaves it as it was; no notice either way.
    next = async () => { throw new Error('fetch failed'); };
    assert.deepEqual(await sync.deleteFiles([COPY]), []);
    assert.equal(useFiles.getState().texts[COPY], 'mine');
  });

  it('deleted while the save carrying it is on its way: the delete waits for it and removes the saved copy', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    next = async (batch) => { await gate; return answer(batch); };
    sync.saveMineAsCopy('notes.md');
    const saving = sync.flush();
    await Promise.resolve();
    const deleting = sync.deleteFiles([COPY]);
    release();
    await saving;
    assert.deepEqual(await deleting, [COPY]);
    await sync.flush();
    assert.equal(typeof useFiles.getState().texts[COPY], 'undefined');
    assert.ok(!(COPY in useFiles.getState().listing), 'the copy is not left on the server');
    assert.equal(published.at(-1)!['project/notes-mine.md'], null, 'the saved copy is deleted on the server');
    assert.ok(titles().filter((t) => t === SAVED).length <= 1);
    assert.ok(!titles().includes(NOT_YET));
  });

  it('a historical preview does not drop a copy still waiting to save', async () => {
    let releaseFiles!: () => void;
    const filesGate = new Promise<void>((resolve) => { releaseFiles = resolve; });
    let releasePublish!: () => void;
    const publishGate = new Promise<void>((resolve) => { releasePublish = resolve; });
    provideSession({
      artifact: { publish: (batch: PublishBatch) => (published.push(batch), next(batch)) },
      viewer: { name: 'Ana' },
      canEdit: true,
      isOwner: true,
      history: {
        files: async () => { await filesGate; return { 'project/notes.md': { sha256: 'v3', size: 3 } }; },
        read: async () => 'old',
      },
      assets: null, agent: null, room: null, downloads: null, comments: null, shell: null,
    } as unknown as Parameters<typeof provideSession>[0]);
    // Offline: the save before the version is shown does not carry the copy through.
    next = async () => { throw new Error('fetch failed'); };
    sync.saveMineAsCopy('notes.md');
    // A version is opened; while it is being read, a save starts, and it fails once the version is shown.
    const previewing = sync.enterPreview(3);
    await new Promise((resolve) => setImmediate(resolve));
    next = async () => { await publishGate; throw new Error('fetch failed'); };
    const saving = sync.flush();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(published.length, 2, 'the second save is on its way');
    releaseFiles();
    await previewing;
    assert.equal(useFiles.getState().preview, 3);
    assert.equal(typeof useFiles.getState().texts[COPY], 'undefined', 'the version does not have the copy');
    releasePublish();
    await saving;
    await sync.exitPreview();
    assert.equal(useFiles.getState().texts[COPY], 'mine');
    next = answer;
    await sync.flush();
    assert.equal(titles().filter((t) => t === SAVED).length, 1, JSON.stringify(titles()));
  });
});

describe('Keep as copy: confirmed only with a real hash', () => {
  it('an ack with a null hash for the copy does not say saved', async () => {
    next = async (batch) => ({ hashes: Object.fromEntries(Object.keys(batch).map((p) => [p, p === 'project/notes-mine.md' ? null : `${p}-saved`])) });
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.ok(!titles().includes(SAVED), JSON.stringify(titles()));
  });

  it('an ack with an empty hash for the copy does not say saved', async () => {
    next = async (batch) => ({ hashes: Object.fromEntries(Object.keys(batch).map((p) => [p, p === 'project/notes-mine.md' ? '' : `${p}-saved`])) });
    sync.saveMineAsCopy('notes.md');
    await sync.flush();
    assert.ok(!titles().includes(SAVED), JSON.stringify(titles()));
  });
});
