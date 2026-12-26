/**
 * `open-artifacts folder checkpoint|handoff`: the CLI records a folder's handoff checkpoint as `folders.update` takes it
 * (with the folder's etag), and prints the summary a next collaborator is given to open explicitly: the sources as they
 * are now, what is unknown, and nothing that says anyone read them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBRARY_ROUTES, type FolderCheckpointView, type FolderView } from '@openartifactsai/protocol';
import { folderCommand, folderHandoffText, folderText } from '../src/cli-folders.ts';

const R = LIBRARY_ROUTES;
const ID = 'fld_0000000000chk001';
const A = 'art_0000000000aaaaaa';
const B = 'art_0000000000bbbbbb';

function view(checkpoint?: FolderCheckpointView): FolderView {
  return { id: ID, name: 'Overview', parentId: null, path: [], createdAt: '', updatedAt: '', pinned: false, etag: '7', shared: false, can: [], ...(checkpoint ? { checkpoint } : {}) };
}

const checkpoint: FolderCheckpointView = {
  decisions: ['Keep the existing editors'],
  questions: [],
  next: 'Open the spec on a phone.',
  at: '2026-12-23T10:00:00.000Z',
  sources: [
    { artifact: A, role: 'specification', state: 'available', title: 'Spec v2', folderId: null, revision: 'current', sinceCheckpoint: 'changed' },
    { artifact: B, role: 'memory', state: 'trashed', revision: 'current', sinceCheckpoint: 'unknown' },
  ],
};

async function run(sub: string, args: string[], current?: FolderCheckpointView): Promise<{ sent: unknown[]; printed: unknown[] }> {
  const sent: unknown[] = [];
  const printed: unknown[] = [];
  await folderCommand(sub, {
    args,
    out: (value) => printed.push(value),
    say: () => {},
    personOnly: () => {},
    interactive: false,
    ask: async () => '',
    agent: null,
    cwd: '/',
    call: async <T>(name: string, body?: unknown): Promise<T> => {
      if (name === R.folders) return { folders: [view(current)] } as T;
      if (name === R.foldersUpdate) {
        sent.push(body);
        return { folder: view(current) } as T;
      }
      throw new Error(`unexpected ${name}`);
    },
  });
  return { sent, printed };
}

test('folder checkpoint: --next with repeated --decision, --question and --source; --clear; the etag goes along', async () => {
  const { sent } = await run('checkpoint', [ID, '--next', 'Open the spec on a phone.', '--decision', 'Keep the editors', '--decision', 'No new type', '--question', 'Which viewport?', '--source', `open-artifacts://artifact/${A}`, '--source', B]);
  assert.deepEqual(sent, [{ id: ID, etag: '7', checkpoint: { next: 'Open the spec on a phone.', decisions: ['Keep the editors', 'No new type'], questions: ['Which viewport?'], sources: [A, B] } }]);
  assert.deepEqual((await run('checkpoint', [ID, '--clear'], checkpoint)).sent, [{ id: ID, etag: '7', checkpoint: null }]);
  await assert.rejects(run('checkpoint', [ID, '--decision', 'no next test']), { code: 'invalid_argument' });
  await assert.rejects(run('checkpoint', [ID, '--clear', '--next', 'both']), { code: 'invalid_argument' });
  await assert.rejects(run('checkpoint', []), { code: 'invalid_argument' });
});

test('folder checkpoint: --source normalizes legacy URI, query/hash, and padded whitespace to bare artifact IDs', async () => {
  const { sent } = await run('checkpoint', [
    ID,
    '--next',
    'Recheck normalized sources.',
    '--source',
    A,
    '--source',
    `open-artifacts://artifact/${A}`,
    '--source',
    `open-artifact://artifact/${B}`,
    '--source',
    `open-artifacts://artifact/${A}?tab=1#top`,
    '--source',
    `  open-artifact://artifact/${B}?x=1#y  `,
  ]);
  assert.deepEqual(sent, [
    { id: ID, etag: '7', checkpoint: { next: 'Recheck normalized sources.', decisions: [], questions: [], sources: [A, A, B, A, B] } },
  ]);
});

test('folder handoff: the summary names what to open as it is now and what is unknown, never that it was read; it writes nothing', async () => {
  const text = folderHandoffText(view(checkpoint));
  assert.match(text, /^Handoff for Overview \(fld_0000000000chk001\), recorded 2026-12-23T10:00:00.000Z\./);
  assert.match(text, /Next test: Open the spec on a phone\./);
  assert.match(text, /Decisions:\n {2}- Keep the existing editors/);
  assert.match(text, /Open questions: none recorded\./);
  assert.match(text, /Open these as they are now \(no revision is pinned\):\n {2}1\. Spec v2 \(art_0000000000aaaaaa\), specification, changed since this checkpoint was recorded\n {2}2\. art_0000000000bbbbbb, memory: in the trash, not available/);
  assert.match(text, /Unknown: whether anyone has opened or read these sources/);
  assert.match(text, /what changed in a source marked changed/);
  assert.match(text, /unchanged means the same file paths, sizes and modification times, not that what they hold was compared/);
  const unchanged = folderHandoffText(view({ ...checkpoint, sources: [{ ...checkpoint.sources[0]!, sinceCheckpoint: 'unchanged' }, { ...checkpoint.sources[0]!, artifact: B, sinceCheckpoint: 'unknown' }] }));
  assert.match(unchanged, /1\. Spec v2 \(art_0000000000aaaaaa\), specification, unchanged since this checkpoint was recorded\n {2}2\. Spec v2 \(art_0000000000bbbbbb\), specification, not known whether it changed since\n/);
  assert.doesNotMatch(text, /has read|was read|adopted/);
  const { sent, printed } = await run('handoff', [ID], checkpoint);
  assert.deepEqual(sent, []);
  assert.equal(printed[0], text);
  const json = await run('handoff', [ID, '--json'], checkpoint);
  assert.deepEqual(json.printed[0], { folder: ID, checkpoint });
  assert.match(String((await run('handoff', [ID])).printed[0]), /No checkpoint is recorded/);
});

test('folder show: a checkpoint is summed up in one line that points to folder handoff', () => {
  assert.match(folderText(view(checkpoint)), /Checkpoint \(2026-12-23T10:00:00.000Z\): next test: Open the spec on a phone\. 1 decision\(s\), 0 open question\(s\), 2 source\(s\): open-artifacts folder handoff fld_0000000000chk001/);
});
