import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { isDirty, useFiles, type ListedFile } from '../src/state/files.ts';
import { createRemoteChanges, listingChanges, type ApplyRemoteChanges } from '../src/lib/remote-changes.ts';
import { savedView } from '../src/lib/saved-view.ts';

const projectPath = (path: string): string | null => (path.startsWith('project/') ? path.slice('project/'.length) : null);
const artifactPath = (path: string): string => `project/${path}`;
const isGenerated = (path: string): boolean => path === 'tokens.css' || path === 'manifest.json' || path.startsWith('api/');
const isEager = (path: string): boolean => path === 'design-system.json' || path === 'tokens.json' || path.endsWith('README.md');

/** A read the test answers when it chooses. */
function deferred() {
  let resolve!: (text: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

type Reads = Map<string, ReturnType<typeof deferred>[]>;

function setup(files: Record<string, string>, extra: { paused?: () => boolean; hold?: (changes: Record<string, string | null>) => void } = {}) {
  const listing: Record<string, ListedFile> = {};
  for (const [path, text] of Object.entries(files)) listing[path] = { hash: `${path}@0`, size: text.length };
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, reading: {} });
  useFiles.getState().load({ title: 'T', readOnly: false, listing, server: { ...files } });
  const reads: Reads = new Map();
  const merged: string[] = [];
  const apply: ApplyRemoteChanges = createRemoteChanges({
    store: useFiles,
    read: (path) => {
      const read = deferred();
      reads.set(path, [...(reads.get(path) ?? []), read]);
      return read.promise;
    },
    projectPath,
    isGenerated,
    isEager,
    merged: (path) => merged.push(path),
    ...extra,
  });
  /** The `n`th read of `path` (from 0). */
  const read = (path: string, n = 0) => {
    const list = reads.get(artifactPath(path));
    assert.ok(list?.[n], `read ${n} of ${path} was asked for`);
    return list[n]!;
  };
  return { apply, read, merged };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  useFiles.setState({ texts: {}, server: {}, listing: {}, conflicts: [] });
});

describe('a remote change read while the viewer types', () => {
  it('keeps an edit made during the read and merges it with theirs (T57-3)', async () => {
    const { apply, read, merged } = setup({ 'notes.md': 'one\ntwo\nthree\n' });
    const done = apply({ 'project/notes.md': 'h1' });
    // Clean when the change came in; the viewer types before the read answers.
    useFiles.getState().edit({ 'notes.md': 'ONE\ntwo\nthree\n' });
    read('notes.md').resolve('one\ntwo\nTHREE\n');
    await done;
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'ONE\ntwo\nTHREE\n', 'their line and the viewer’s line are both kept');
    assert.equal(state.server['notes.md'], 'one\ntwo\nthree\n'.replace('three', 'THREE'));
    assert.equal(state.listing['notes.md']?.hash, 'h1');
    assert.deepEqual(merged, ['notes.md']);
    assert.ok(isDirty(state), 'the merged text is left to save');
  });

  it('flags a clash with an edit made during the read instead of dropping it', async () => {
    const { apply, read } = setup({ 'notes.md': 'one\n' });
    const done = apply({ 'project/notes.md': 'h1' });
    useFiles.getState().edit({ 'notes.md': 'mine\n' });
    read('notes.md').resolve('theirs\n');
    await done;
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'mine\n');
    assert.deepEqual(state.conflicts.map((c) => [c.path, c.mine, c.theirs, c.theirsHash]), [['notes.md', 'mine\n', 'theirs\n', 'h1']]);
  });

  it('still follows the server when nothing was typed', async () => {
    const { apply, read } = setup({ 'notes.md': 'one\n' });
    const done = apply({ 'project/notes.md': 'h1' });
    read('notes.md').resolve('two\n');
    await done;
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'two\n');
    assert.equal(state.listing['notes.md']?.hash, 'h1');
    assert.ok(!isDirty(state));
  });
});

describe('reads answered out of order', () => {
  it('an older read answered last does not bring back the older text', async () => {
    const { apply, read } = setup({ 'notes.md': 'v0\n' });
    const first = apply({ 'project/notes.md': 'h1' });
    const second = apply({ 'project/notes.md': 'h2' });
    read('notes.md', 1).resolve('v2\n');
    await second;
    read('notes.md', 0).resolve('v1\n');
    await first;
    const state = useFiles.getState();
    assert.equal(state.server['notes.md'], 'v2\n');
    assert.equal(state.texts['notes.md'], 'v2\n');
    assert.equal(state.listing['notes.md']?.hash, 'h2');
  });

  it('a save answered during the read is not replaced by the text read before it', async () => {
    const { apply, read } = setup({ 'notes.md': 'v0\n' });
    const done = apply({ 'project/notes.md': 'h1' });
    // The viewer's save (it met their change, merged and went through) is recorded first.
    useFiles.getState().acknowledge({ 'notes.md': { text: 'saved\n', hash: 'h2', adopt: true } });
    read('notes.md').resolve('v1\n');
    await done;
    const state = useFiles.getState();
    assert.equal(state.server['notes.md'], 'saved\n');
    assert.equal(state.texts['notes.md'], 'saved\n');
    assert.equal(state.listing['notes.md']?.hash, 'h2');
    assert.deepEqual(state.conflicts, []);
  });

  it('a forced re-read after a lost save race wins over the slower read it overtook', async () => {
    const { apply, read } = setup({ 'notes.md': 'v0\n' });
    const pushed = apply({ 'project/notes.md': 'h1' });
    const forced = apply({ 'project/notes.md': 'h1' }, { force: true });
    read('notes.md', 1).resolve('v1\n');
    await forced;
    assert.equal(useFiles.getState().listing['notes.md']?.hash, 'h1');
    useFiles.getState().edit({ 'notes.md': 'mine\n' });
    read('notes.md', 0).resolve('v1\n');
    await pushed;
    assert.equal(useFiles.getState().texts['notes.md'], 'mine\n', 'the late duplicate changes nothing');
    assert.deepEqual(useFiles.getState().conflicts, []);
  });
});

describe('a group of changes lands at once', () => {
  it('never shows the new index beside the old tokens', async () => {
    const { apply, read } = setup({ 'design-system.json': '{"v":3}\n', 'tokens.json': '{"a":1}\n' });
    const seen: [string | undefined, string | undefined][] = [];
    const stop = useFiles.subscribe((state) => seen.push([state.server['design-system.json'], state.server['tokens.json']]));
    const done = apply({ 'project/tokens.json': 'th1', 'project/design-system.json': 'ih1' });
    read('tokens.json').resolve('{"a":2}\n');
    await tick();
    assert.equal(useFiles.getState().server['tokens.json'], '{"a":1}\n', 'nothing recorded while the index is on its way');
    read('design-system.json').resolve('{"v":3,"title":"New"}\n');
    await done;
    stop();
    const state = useFiles.getState();
    assert.equal(state.server['tokens.json'], '{"a":2}\n');
    assert.equal(state.server['design-system.json'], '{"v":3,"title":"New"}\n');
    const mixed = seen.filter(([index, tokens]) => (index === '{"v":3}\n') !== (tokens === '{"a":1}\n'));
    assert.deepEqual(mixed, [], 'no state held one new file and one old');
  });

  it('reads the files of a group together, not one after another', async () => {
    const { apply, read } = setup({ 'design-system.json': '{}\n', 'tokens.json': '{}\n' });
    const done = apply({ 'project/tokens.json': 'th1', 'project/design-system.json': 'ih1' });
    // Both reads were asked for before either answered.
    read('design-system.json').resolve('{"v":1}\n');
    read('tokens.json').resolve('{"t":1}\n');
    await done;
    assert.equal(useFiles.getState().listing['tokens.json']?.hash, 'th1');
  });

  it('holds the group when a version is opened during the reads', async () => {
    let paused = false;
    const held: Record<string, string | null>[] = [];
    const { apply, read } = setup({ 'notes.md': 'v0\n' }, { paused: () => paused, hold: (changes) => held.push(changes) });
    const done = apply({ 'project/notes.md': 'h1' });
    paused = true;
    read('notes.md').resolve('v1\n');
    await done;
    assert.deepEqual(held, [{ 'project/notes.md': 'h1' }]);
    assert.equal(useFiles.getState().server['notes.md'], 'v0\n');
  });
});

describe('what stays as before', () => {
  it('a file never opened only takes its new hash; a deletion of a clean file removes it', async () => {
    const { apply } = setup({ 'notes.md': 'v0\n' });
    useFiles.getState().acknowledge({ 'components/Button/Button.tsx': { hash: 'b0', size: 3 } });
    await apply({ 'project/components/Button/Button.tsx': 'b1', 'project/notes.md': null });
    const state = useFiles.getState();
    assert.equal(state.listing['components/Button/Button.tsx']?.hash, 'b1');
    assert.ok(!('notes.md' in state.listing));
    assert.ok(!('notes.md' in state.texts));
  });

  it('a deletion of a file with unsaved changes is a conflict', async () => {
    const { apply } = setup({ 'notes.md': 'v0\n' });
    useFiles.getState().edit({ 'notes.md': 'mine\n' });
    await apply({ 'project/notes.md': null });
    assert.deepEqual(useFiles.getState().conflicts.map((c) => [c.path, c.theirs]), [['notes.md', null]]);
    assert.equal(useFiles.getState().texts['notes.md'], 'mine\n');
  });

  it('a change to the hash already held is skipped', async () => {
    const { apply } = setup({ 'notes.md': 'v0\n' });
    await apply({ 'project/notes.md': 'notes.md@0' });
    assert.equal(useFiles.getState().server['notes.md'], 'v0\n');
  });

  it('a failed read leaves the file at its old hash', async () => {
    const { apply, read } = setup({ 'notes.md': 'v0\n' });
    const done = apply({ 'project/notes.md': 'h1' });
    read('notes.md').reject(new Error('offline'));
    await done;
    assert.equal(useFiles.getState().listing['notes.md']?.hash, 'notes.md@0');
  });
});

describe('catching up after the change stream was down', () => {
  it('lists changed, new and removed project files', () => {
    const changes = listingChanges(
      { 'project/a.md': { sha256: 'a1' }, 'project/b.md': { sha256: 'b0' }, 'project/c.md': { sha256: 'c0' }, 'project/_blobs/x': { sha256: 'x' }, 'other.txt': { sha256: 'o' } },
      { 'a.md': { hash: 'a0', size: 1 }, 'b.md': { hash: 'b0', size: 1 }, 'gone.md': { hash: 'g0', size: 1 } },
      projectPath,
      artifactPath,
    );
    assert.deepEqual(changes, { 'project/a.md': 'a1', 'project/c.md': 'c0', 'project/gone.md': null });
  });
});

describe('generated files follow what is saved', () => {
  it('a file left in the conflict bar counts with the server’s text', () => {
    const state = {
      texts: { 'tokens.json': '{"mine":1}\n', 'design-system.json': '{"v":3,"x":1}\n', 'notes.md': 'edited\n' },
      server: { 'tokens.json': '{"server":1}\n', 'design-system.json': '{"v":3}\n', 'notes.md': 'old\n' },
    };
    const view = savedView(state, new Set(['tokens.json']));
    assert.equal(view['tokens.json'], '{"server":1}\n');
    assert.equal(view['design-system.json'], '{"v":3,"x":1}\n', 'files that are saved keep the working copy');
    assert.equal(view['notes.md'], 'edited\n');
    assert.equal(savedView(state, new Set()), state.texts, 'unchanged when nothing is in conflict');
  });

  it('a conflicted file never written keeps out of the view', () => {
    const view = savedView({ texts: { 'new.md': 'mine\n' }, server: {} }, new Set(['new.md']));
    assert.ok(!('new.md' in view));
  });
});

describe('a hash that returns to the one held while a change is still being read (#345)', () => {
  const asset = 'components/Button/Button.tsx';
  const assetPath = `project/${asset}`;

  /** An unread asset changes (A → B) in one group with a file whose read is late. */
  function late() {
    const page = setup({ 'tokens.json': '{"a":1}\n' });
    useFiles.getState().acknowledge({ [asset]: { hash: 'A', size: 1 } });
    const done = page.apply({ [assetPath]: 'B', 'project/tokens.json': 'th1' });
    const settle = async () => {
      page.read('tokens.json').resolve('{"a":2}\n');
      await done;
    };
    return { ...page, settle };
  }

  it('does not record the outdated hash, and the rest of the group still lands', async () => {
    const { apply, settle } = late();
    await apply({ [assetPath]: 'A' });
    await settle();
    const state = useFiles.getState();
    assert.equal(state.listing[asset]?.hash, 'A');
    assert.equal(state.listing['tokens.json']?.hash, 'th1');
    assert.equal(state.server['tokens.json'], '{"a":2}\n');
  });

  it('takes a later change to the value that was rolled back', async () => {
    const { apply, read } = setup({ 'notes.md': 'A\n', 'tokens.json': '{"a":1}\n' });
    const first = apply({ 'project/notes.md': 'B', 'project/tokens.json': 'th1' });
    await apply({ 'project/notes.md': 'notes.md@0' });
    // A read answered this late returns what the file holds by now.
    read('notes.md').resolve('B\n');
    read('tokens.json').resolve('{"a":2}\n');
    await first;
    assert.equal(useFiles.getState().server['notes.md'], 'A\n');
    const again = apply({ 'project/notes.md': 'B' });
    read('notes.md', 1).resolve('B\n');
    await again;
    const state = useFiles.getState();
    assert.equal(state.server['notes.md'], 'B\n');
    assert.equal(state.texts['notes.md'], 'B\n');
    assert.equal(state.listing['notes.md']?.hash, 'B');
  });

  it('takes a newer value that follows the rollback', async () => {
    const { apply, settle } = late();
    await apply({ [assetPath]: 'A' });
    await apply({ [assetPath]: 'C' });
    await settle();
    assert.equal(useFiles.getState().listing[asset]?.hash, 'C');
  });

  it('keeps a file whose pending deletion was undone by re-creating it', async () => {
    const { apply, read } = setup({ 'notes.md': 'A\n', 'tokens.json': '{"a":1}\n' });
    const first = apply({ 'project/notes.md': null, 'project/tokens.json': 'th1' });
    await apply({ 'project/notes.md': 'notes.md@0' });
    read('tokens.json').resolve('{"a":2}\n');
    await first;
    const state = useFiles.getState();
    assert.equal(state.server['notes.md'], 'A\n');
    assert.equal(state.listing['notes.md']?.hash, 'notes.md@0');
  });

  it('raises no conflict with an edit made while the rolled-back change was read', async () => {
    const { apply, read } = setup({ 'notes.md': 'A\n' });
    const first = apply({ 'project/notes.md': 'B' });
    useFiles.getState().edit({ 'notes.md': 'mine\n' });
    await apply({ 'project/notes.md': 'notes.md@0' });
    read('notes.md').resolve('B\n');
    await first;
    const state = useFiles.getState();
    assert.deepEqual(state.conflicts, []);
    assert.equal(state.texts['notes.md'], 'mine\n');
    assert.equal(state.server['notes.md'], 'A\n');
  });
});
