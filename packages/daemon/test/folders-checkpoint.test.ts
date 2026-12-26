/**
 * A folder's handoff checkpoint (`FolderRecord.checkpoint`, issue #109): the decisions made, the questions still open,
 * the next concrete test and the references the next collaborator is meant to open. It is kept across a fresh read of
 * folders.json, names its sources by id (so a rename or a move leaves them resolving), shows an unavailable source
 * without its title, labels every source as its current state (no revision is pinned), and changes no artifact.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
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
  assert.deepEqual(view.checkpoint!.sources, [{ artifact: spec.id, role: 'specification', state: 'available', title: 'Spec v2', folderId: elsewhere.id, revision: 'current', sinceCheckpoint: 'unknown' }]);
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
    { artifact: kept.id, state: 'available', title: 'Kept', folderId: null, revision: 'current', sinceCheckpoint: 'unknown' },
    { artifact: binned.id, role: 'memory', state: 'trashed', revision: 'current', sinceCheckpoint: 'unknown' },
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

test('folder checkpoint: each source says whether its content changed since the checkpoint was recorded, or that it is not known', () => {
  const file = join(tempDir('open-artifacts-folder-checkpoint-stamps-'), 'folders.json');
  // Each artifact's content fingerprint, as the daemon reads it (none: its files cannot all be read); `fresh` is asked
  // for when a checkpoint is recorded.
  const stamps = new Map<string, string>();
  const asked: boolean[] = [];
  const contentOf = (id: string, fresh: boolean): string | null => {
    asked.push(fresh);
    return stamps.get(id) ?? null;
  };
  const folders = new FolderStore(artifacts, file, contentOf);
  const made = folders.create('Stamped overview');
  const spec = artifact('Stamped spec');
  const plan = artifact('Stamped plan');
  const unread = artifact('No stamp');
  stamps.set(spec.id, 'print-spec-1');
  stamps.set(plan.id, 'print-plan-1');
  const checkpoint = { next: 'Open both.', sources: [spec.id, plan.id, unread.id] };
  const recorded = folders.update(made.id, {
    refs: [{ artifact: spec.id, role: 'specification' }, { artifact: plan.id, role: 'validation' }, { artifact: unread.id, role: 'reference' }],
    checkpoint,
  });
  assert.ok(asked.length > 0 && asked.every(Boolean), 'recording reads each fingerprint fresh');
  // The fingerprints are kept with the checkpoint (a source without one has none), across a fresh read of folders.json.
  assert.deepEqual(recorded.checkpoint!.contentPrint, { [spec.id]: 'print-spec-1', [plan.id]: 'print-plan-1' });
  assert.deepEqual(new FolderStore(artifacts, file, contentOf).get(made.id)!.checkpoint, recorded.checkpoint);
  const since = () => folders.view(folders.get(made.id)!).checkpoint!.sources.map((source) => source.sinceCheckpoint);
  asked.length = 0;
  assert.deepEqual(since(), ['unchanged', 'unchanged', 'unknown']);
  assert.ok(asked.every((fresh) => !fresh), 'a view may read a recent fingerprint');

  // The spec is edited after the checkpoint: it is labelled changed, and still opens as it is now.
  stamps.set(spec.id, 'print-spec-2');
  const view = folders.view(folders.get(made.id)!).checkpoint!;
  assert.deepEqual(view.sources[0], { artifact: spec.id, role: 'specification', state: 'available', title: 'Stamped spec', folderId: null, revision: 'current', sinceCheckpoint: 'changed' });
  assert.ok(!('contentPrint' in view), 'the view gives no fingerprint');
  assert.deepEqual(since(), ['changed', 'unchanged', 'unknown']);

  // Recording the same text again takes the sources as they are now.
  const again = folders.update(made.id, { checkpoint });
  assert.equal(again.etag, recorded.etag + 1);
  assert.deepEqual(since(), ['unchanged', 'unchanged', 'unknown']);

  // A source whose files cannot all be read now is unknown, not unchanged; once they can be read again, it compares.
  stamps.delete(plan.id);
  assert.deepEqual(since(), ['unchanged', 'unknown', 'unknown']);
  stamps.set(plan.id, 'print-plan-1');
  assert.deepEqual(since(), ['unchanged', 'unchanged', 'unknown']);

  // A source in the trash is not known to have changed or not, and nothing of it is read.
  artifacts.remove(plan.id);
  asked.length = 0;
  assert.deepEqual(since(), ['unchanged', 'unknown', 'unknown']);
  assert.equal(asked.length, 1, 'only an available source with a recorded fingerprint is read');
  artifacts.restore(plan.id);

  // Without a way to read fingerprints (a store made without one), every source is unknown and none is kept.
  const plain = new FolderStore(artifacts, file);
  assert.deepEqual(plain.view(plain.get(made.id)!).checkpoint!.sources.map((source) => source.sinceCheckpoint), ['unknown', 'unknown', 'unknown']);
  const unstamped = new FolderStore(artifacts, join(tempDir('open-artifacts-folder-checkpoint-plain-'), 'folders.json'));
  const other = unstamped.create('Plain');
  unstamped.update(other.id, { refs: [{ artifact: spec.id, role: 'specification' }], checkpoint: { next: 'x', sources: [spec.id] } });
  assert.equal(unstamped.get(other.id)!.checkpoint!.contentPrint, undefined);
});

test('folder checkpoint: duplicate stored source IDs resolve once, in first-occurrence order, without a read-side write', () => {
  const { folders, file } = fresh();
  const made = folders.create('Synthetic overview');
  const a = artifact('A');
  const b = artifact('B');
  const missing = 'art_0000000000missing';
  folders.update(made.id, { refs: [{ artifact: a.id, role: 'memory' }, { artifact: b.id, role: 'validation' }] });
  // A damaged/older catalog may contain duplicate entries even though new requests refuse them.
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const record = data.folders.find((f: { id: string }) => f.id === made.id);
  record.checkpoint = {
    next: 'Run the test.', at: '2026-12-23T10:00:00.000Z', decisions: ['Keep A.'], questions: [],
    sources: [b.id, a.id, b.id, 'not-an-id', missing, a.id, missing],
    contentPrint: { [a.id]: 'a-print', [b.id]: 'b-print', [missing]: 'missing-print' },
  };
  const raw = JSON.stringify(data);
  writeFileSync(file, raw);
  const calls: string[] = [];
  const reread = new FolderStore(artifacts, file, (id) => {
    calls.push(id);
    return record.checkpoint.contentPrint[id] ?? null;
  });
  const checkpoint = reread.get(made.id)!.checkpoint!;
  assert.deepEqual(checkpoint.sources, [b.id, a.id, missing]);
  assert.equal(checkpoint.next, 'Run the test.');
  assert.deepEqual(checkpoint.contentPrint, record.checkpoint.contentPrint);
  const view = reread.view(reread.get(made.id)!).checkpoint!;
  assert.deepEqual(view.sources.map((source) => [source.artifact, source.state]), [
    [b.id, 'available'], [a.id, 'available'], [missing, 'missing'],
  ]);
  assert.deepEqual(calls, [b.id, a.id]);
  assert.equal(readFileSync(file, 'utf8'), raw);
});
