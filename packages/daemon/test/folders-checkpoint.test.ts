/**
 * A folder's handoff checkpoint (`FolderRecord.checkpoint`, issue #109): the decisions made, the questions still open,
 * the next concrete test and the references the next collaborator is meant to open. It is kept across a fresh read of
 * folders.json, names its sources by id (so a rename or a move leaves them resolving), shows an unavailable source
 * without its title, labels every source as its current state (no revision is pinned), and changes no artifact.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FOLDER_CHECKPOINT_LIMITS } from '@openartifactsai/protocol';
import { FolderStore } from '../src/folders.ts';
import { ArtifactStore } from '../src/store.ts';

const artifacts = new ArtifactStore();

function fresh(): { folders: FolderStore; file: string; changes: () => number } {
  const file = join(tempDir('open-artifacts-folder-checkpoint-'), 'folders.json');
  const folders = new FolderStore(artifacts, file);
  let count = 0;
  folders.on('changed', () => count++);
  return { folders, file, changes: () => count };
}

function artifact(title: string, folderId?: string | null) {
  return artifacts.create({ root: join(tempDir('open-artifacts-folder-checkpoint-art-'), 'a'), type: 'docs', title, ...(folderId ? { folderId } : {}) });
}

test('folder checkpoint: recorded with its references, kept across a fresh read, shown as the current state of each source', async () => {
  const { folders, file } = fresh();
  const made = folders.create('Exams overview');
  const elsewhere = folders.create('Elsewhere');
  const spec = artifact('Spec');
  const tests = artifact('Validation plan');
  folders.update(made.id, { refs: [{ artifact: spec.id, role: 'specification' }, { artifact: tests.id, role: 'validation' }] });
  await new Promise((done) => setTimeout(done, 5));
  const before = folders.get(made.id)!;

  const recorded = folders.update(made.id, {
    checkpoint: {
      decisions: ['  Keep the existing editors  '],
      questions: ['Which viewport is the baseline?'],
      next: 'Open the spec on a phone: the outline fits without scrolling sideways.',
      sources: [`open-artifacts://artifact/${spec.id}`],
    },
  }, String(before.etag));
  assert.deepEqual(recorded.checkpoint && { ...recorded.checkpoint, at: 'x' }, {
    decisions: ['Keep the existing editors'],
    questions: ['Which viewport is the baseline?'],
    next: 'Open the spec on a phone: the outline fits without scrolling sideways.',
    sources: [spec.id],
    at: 'x',
  });
  assert.ok(recorded.checkpoint!.at > before.updatedAt);
  assert.ok(recorded.updatedAt > before.updatedAt, 'what the folder shows changed');
  assert.equal(recorded.etag, before.etag + 1);
  assert.deepEqual(new FolderStore(artifacts, file).get(made.id)!.checkpoint, recorded.checkpoint, 'refreshing keeps it');
  assert.deepEqual(new FolderStore(artifacts, file).get(made.id)!.refs, recorded.refs, 'and the references');

  // A rename and a move of the source: it still resolves to the same artifact, as it is now.
  artifacts.update(spec.id, { title: 'Spec v2' });
  artifacts.update(spec.id, { folderId: elsewhere.id });
  const view = folders.view(folders.get(made.id)!);
  assert.deepEqual(view.checkpoint!.sources, [{ artifact: spec.id, role: 'specification', state: 'available', title: 'Spec v2', folderId: elsewhere.id, revision: 'current' }]);
  assert.equal(view.checkpoint!.next, recorded.checkpoint!.next);

  // The same checkpoint again writes nothing; null clears it and leaves the references.
  const again = folders.update(made.id, { checkpoint: { decisions: ['Keep the existing editors'], questions: ['Which viewport is the baseline?'], next: recorded.checkpoint!.next, sources: [spec.id] } });
  assert.equal(again.etag, recorded.etag);
  const cleared = folders.update(made.id, { checkpoint: null });
  assert.equal(cleared.checkpoint, undefined);
  assert.equal(cleared.refs?.length, 2);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).folders.find((f: { id: string }) => f.id === made.id).checkpoint, undefined);
});

test('folder checkpoint: a source in the trash or no longer referenced shows by id only, and recording or clearing it changes no artifact', () => {
  const { folders } = fresh();
  const made = folders.create('Overview');
  const kept = artifact('Kept');
  const binned = artifact('Private plan');
  folders.update(made.id, {
    refs: [{ artifact: kept.id, role: 'implementation' }, { artifact: binned.id, role: 'memory' }],
    checkpoint: { next: 'Run the suite once.', sources: [kept.id, binned.id] },
  });
  const before = artifacts.get(kept.id)!;
  artifacts.remove(binned.id);
  // The reference to the kept one is removed; the checkpoint still names it, as it was recorded.
  folders.update(made.id, { refs: [{ artifact: binned.id, role: 'memory' }] });
  const view = folders.view(folders.get(made.id)!);
  assert.deepEqual(view.checkpoint!.sources, [
    { artifact: kept.id, state: 'available', title: 'Kept', folderId: null, revision: 'current' },
    { artifact: binned.id, role: 'memory', state: 'trashed', revision: 'current' },
  ]);
  assert.deepEqual(view.checkpoint!.decisions, []);
  assert.deepEqual(view.checkpoint!.questions, []);
  assert.ok(!JSON.stringify(view.checkpoint).includes('Private plan'), 'nothing of an unavailable source is shown');
  folders.update(made.id, { checkpoint: null });
  assert.deepEqual(artifacts.get(kept.id), before, 'not moved, renamed, edited or put in the trash');
  assert.equal(artifacts.restore(binned.id)?.id, binned.id);
});

test('folder checkpoint: no next test, text too long or with control characters, too many items, or a source that is not a reference is refused (400)', () => {
  const { folders, changes } = fresh();
  const made = folders.create('Overview');
  const a = artifact('A');
  const b = artifact('B');
  folders.update(made.id, { refs: [{ artifact: a.id, role: 'specification' }] });
  const writes = changes();
  const long = 'x'.repeat(FOLDER_CHECKPOINT_LIMITS.text + 1);
  const many = Array.from({ length: FOLDER_CHECKPOINT_LIMITS.items + 1 }, (_, i) => `item ${i}`);
  const bad: unknown[] = [
    'not an object',
    [],
    {},
    { next: '   ' },
    { next: long },
    { next: 'ok', decisions: 'one' },
    { next: 'ok', decisions: [''] },
    { next: 'ok', questions: [long] },
    { next: 'ok', questions: ['a\u0000b'] },
    { next: 'ok', decisions: many },
    { next: 'ok', sources: [b.id] },
    { next: 'ok', sources: ['fld_0000000000notart'] },
    { next: 'ok', sources: [a.id, a.id] },
    { next: 'ok', extra: true },
  ];
  for (const checkpoint of bad) assert.throws(() => folders.update(made.id, { checkpoint }), { code: 'folder_checkpoint_invalid', status: 400 }, JSON.stringify(checkpoint).slice(0, 80));
  assert.equal(changes(), writes, 'a refusal writes nothing');
  // A source pinned in the same change is one of the references.
  const both = folders.update(made.id, { refs: [{ artifact: a.id, role: 'specification' }, { artifact: b.id, role: 'validation' }], checkpoint: { next: 'Check B.', sources: [b.id] } });
  assert.deepEqual(both.checkpoint!.sources, [b.id]);
  // Multi-line text keeps its lines.
  assert.deepEqual(folders.update(made.id, { checkpoint: { next: 'Step one\nStep two' } }).checkpoint!.next, 'Step one\nStep two');
});
