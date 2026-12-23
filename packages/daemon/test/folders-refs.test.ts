/**
 * A folder's pinned references (`FolderRecord.refs`, issue #109's first building block): artifacts of the library the
 * folder points to by id and role, apart from what is filed in it. A reference is kept by id, so a rename or a move
 * leaves it resolving to the same artifact; one whose artifact is in the trash or gone shows that state without its
 * title; changing the references changes no artifact; and the home page keeps its own rule.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FOLDER_REF_ROLES, FOLDER_REFS_MAX, type FolderRecord } from '@openartifactsai/protocol';
import { FolderStore } from '../src/folders.ts';
import { ArtifactStore } from '../src/store.ts';

const artifacts = new ArtifactStore();

function fresh(): { folders: FolderStore; file: string; changes: () => number } {
  const file = join(tempDir('open-artifacts-folder-refs-'), 'folders.json');
  const folders = new FolderStore(artifacts, file);
  let count = 0;
  folders.on('changed', () => count++);
  return { folders, file, changes: () => count };
}

function artifact(title: string, folderId?: string | null) {
  return artifacts.create({ root: join(tempDir('open-artifacts-folder-refs-art-'), 'a'), type: 'docs', title, ...(folderId ? { folderId } : {}) });
}

const roles = (refs: ReadonlyArray<{ artifact: string; role: string }> | undefined) => (refs ?? []).map((r) => `${r.artifact}:${r.role}`);

test('folder refs: pinned, reordered and removed in the order given, kept by id across a fresh read of folders.json', async () => {
  const { folders, file, changes } = fresh();
  const made = folders.create('Exams overview');
  const spec = artifact('Spec');
  const ds = artifact('Design system');
  const tests = artifact('Validation plan');
  assert.deepEqual(FOLDER_REF_ROLES.includes('specification'), true);
  await new Promise((done) => setTimeout(done, 5));

  const pinned = folders.update(made.id, { refs: [{ artifact: spec.id, role: 'specification' }, { artifact: `open-artifacts://artifact/${ds.id}`, role: 'design_system' }] }, '1');
  assert.deepEqual(roles(pinned.refs), [`${spec.id}:specification`, `${ds.id}:design_system`], 'a url is kept as its id');
  assert.equal(pinned.etag, 2);
  assert.ok(pinned.updatedAt > made.updatedAt, 'what the folder shows changed');
  assert.ok(pinned.refs!.every((r) => typeof r.addedAt === 'string' && r.addedAt));

  // Refreshing: another store reading the same file sees the same references.
  const reread = new FolderStore(artifacts, file).get(made.id)!;
  assert.deepEqual(reread.refs, pinned.refs);

  await new Promise((done) => setTimeout(done, 5));
  const reordered = folders.update(made.id, {
    refs: [
      { artifact: tests.id, role: 'validation' },
      { artifact: ds.id, role: 'design_system' },
      { artifact: spec.id, role: 'specification' },
    ],
  });
  assert.deepEqual(roles(reordered.refs), [`${tests.id}:validation`, `${ds.id}:design_system`, `${spec.id}:specification`]);
  const addedAt = (record: FolderRecord, id: string) => record.refs!.find((r) => r.artifact === id)!.addedAt;
  assert.equal(addedAt(reordered, spec.id), addedAt(pinned, spec.id), 'a reference kept keeps when it was added');
  assert.ok(addedAt(reordered, tests.id) > addedAt(pinned, spec.id));

  const removed = folders.update(made.id, { refs: [{ artifact: spec.id, role: 'specification' }] });
  assert.deepEqual(roles(removed.refs), [`${spec.id}:specification`]);
  const cleared = folders.update(made.id, { refs: null });
  assert.equal(cleared.refs, undefined, 'null clears them');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).folders[0].refs, undefined, 'and the file keeps none');
  const writes = changes();
  assert.deepEqual(folders.update(made.id, { refs: [] }), cleared, 'nothing to change writes nothing');
  assert.equal(changes(), writes);
});

test('folder refs: a rename or a move leaves the reference resolving to the same artifact; the home page keeps its own rule', () => {
  const { folders } = fresh();
  const project = folders.create('Project');
  const elsewhere = folders.create('Elsewhere');
  const a = artifact('Draft A', project.id);
  folders.update(project.id, { home: a.id, refs: [{ artifact: a.id, role: 'memory' }] });
  assert.equal(folders.view(folders.get(project.id)!).home, a.id);

  artifacts.update(a.id, { title: 'Final A' });
  artifacts.update(a.id, { folderId: elsewhere.id });
  const view = folders.view(folders.get(project.id)!);
  assert.equal(view.home, null, 'moved out: no home page');
  assert.deepEqual(view.refs, [{ artifact: a.id, role: 'memory', addedAt: view.refs![0]!.addedAt, state: 'available', title: 'Final A', folderId: elsewhere.id }]);
});

test('folder refs: an artifact in the trash or gone shows that state without its title, and is still reordered or removed', () => {
  const { folders, file } = fresh();
  const made = folders.create('Overview');
  const kept = artifact('Kept');
  const binned = artifact('Private plan');
  folders.update(made.id, { refs: [{ artifact: kept.id, role: 'implementation' }, { artifact: binned.id, role: 'specification' }] });
  // An artifact the library no longer has at all: written by hand, as an older copy of the file could have it.
  const gone = 'art_0000000000gone01';
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; folders: FolderRecord[] };
  saved.folders[0]!.refs!.push({ artifact: gone, role: 'validation', addedAt: new Date().toISOString() });
  writeFileSync(file, JSON.stringify(saved));
  artifacts.remove(binned.id);

  const view = folders.view(folders.get(made.id)!);
  assert.deepEqual(
    view.refs!.map(({ artifact, state, title }) => ({ artifact, state, title })),
    [
      { artifact: kept.id, state: 'available', title: 'Kept' },
      { artifact: binned.id, state: 'trashed', title: undefined },
      { artifact: gone, state: 'missing', title: undefined },
    ],
  );
  assert.ok(!('title' in view.refs![1]!) && !('folderId' in view.refs![1]!), 'nothing of an unavailable artifact is shown');
  assert.ok(!JSON.stringify(view).includes('Private plan'));

  // Kept references are reordered and removed whatever their state; a new one must be an artifact of the library.
  const reordered = folders.update(made.id, { refs: [{ artifact: gone, role: 'validation' }, { artifact: binned.id, role: 'specification' }] });
  assert.deepEqual(roles(reordered.refs), [`${gone}:validation`, `${binned.id}:specification`]);
  assert.throws(() => folders.update(made.id, { refs: [{ artifact: 'art_0000000000gone02', role: 'memory' }] }), { code: 'folder_refs_invalid', status: 400 });
  assert.equal(artifacts.restore(binned.id)?.id, binned.id);
  assert.equal(folders.view(folders.get(made.id)!).refs![1]!.state, 'available', 'put back, it resolves again');
});

test('folder refs: removing a reference, or deleting the folder, changes no artifact', () => {
  const { folders } = fresh();
  const made = folders.create('Overview');
  const other = folders.create('Other');
  const a = artifact('Referenced', other.id);
  folders.update(made.id, { refs: [{ artifact: a.id, role: 'specification' }] });
  const before = artifacts.get(a.id)!;
  folders.update(made.id, { refs: null });
  folders.update(made.id, { refs: [{ artifact: a.id, role: 'specification' }] });
  folders.remove(made.id);
  assert.deepEqual(artifacts.get(a.id), before, 'the same record: not moved, renamed, edited or put in the trash');
  assert.equal(artifacts.trashed(a.id), null);
});

test('folder refs: a list that is not one, a role it does not know, a duplicate, too many or an id that is not an artifact is refused (400)', () => {
  const { folders, changes } = fresh();
  const made = folders.create('Overview');
  const a = artifact('A');
  const writes = changes();
  const bad: unknown[] = [
    'not a list',
    { artifact: a.id, role: 'memory' },
    [a.id],
    [{ artifact: a.id }],
    [{ artifact: a.id, role: 'owner' }],
    [{ artifact: 'fld_0000000000notart', role: 'memory' }],
    [{ artifact: 42, role: 'memory' }],
    [{ artifact: a.id, role: 'memory' }, { artifact: a.id, role: 'specification' }],
    Array.from({ length: FOLDER_REFS_MAX + 1 }, () => ({ artifact: a.id, role: 'memory' })),
  ];
  for (const refs of bad) assert.throws(() => folders.update(made.id, { refs }), { code: 'folder_refs_invalid', status: 400 }, JSON.stringify(refs).slice(0, 80));
  assert.equal(changes(), writes, 'a refusal writes nothing');
  assert.throws(() => folders.update(made.id, { refs: [{ artifact: a.id, role: 'memory' }] }, '9'), { code: 'folder_stale', status: 409 });
});
