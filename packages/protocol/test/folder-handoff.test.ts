/**
 * `folderHandoffText`: the handoff summary the CLI prints and the library page copies, one formatter for both.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderHandoffText, type FolderCheckpointView } from '../src/index.ts';

const ID = 'fld_0000000000chk001';
const A = 'art_0000000000aaaaaa';
const B = 'art_0000000000bbbbbb';

const checkpoint: FolderCheckpointView = {
  decisions: [],
  questions: ['Which viewport?', 'Who reviews it?'],
  next: 'Open the spec on a phone.',
  at: '2026-12-23T10:00:00.000Z',
  sources: [
    { artifact: A, state: 'available', title: 'Spec v2', folderId: null, revision: 'current', sinceCheckpoint: 'unknown' },
    { artifact: B, role: 'validation', state: 'missing', title: 'Leaked title', revision: 'current', sinceCheckpoint: 'changed' },
  ],
};

test('folderHandoffText: every part in order, an unavailable source by id only, and what it cannot know', () => {
  assert.equal(
    folderHandoffText({ id: ID, name: 'Overview', checkpoint }),
    [
      'Handoff for Overview (fld_0000000000chk001), recorded 2026-12-23T10:00:00.000Z.',
      'Next test: Open the spec on a phone.',
      'Decisions: none recorded.',
      'Open questions:',
      '  - Which viewport?',
      '  - Who reviews it?',
      'Open these as they are now (no revision is pinned):',
      '  1. Spec v2 (art_0000000000aaaaaa), no longer a reference, not known whether it changed since',
      '  2. art_0000000000bbbbbb, validation: no longer in the library, not available',
      'Unknown: whether anyone has opened or read these sources, and what changed in a source marked changed (unchanged means the same file paths, sizes and modification times, not that what they hold was compared); it records only what was written here.',
    ].join('\n'),
  );
});

test('folderHandoffText: without a checkpoint it says none is recorded and how to record one', () => {
  assert.equal(folderHandoffText({ id: ID, name: 'Overview' }), `No checkpoint is recorded for Overview (${ID}): open-artifacts folder checkpoint ${ID} --next <text>.`);
});

test('folderHandoffText: multiline text stays in its own field, rather than adding summary headings', () => {
  const multiline: FolderCheckpointView = {
    ...checkpoint,
    next: 'Run the suite.\r\nDecisions: text in the next test.',
    decisions: ['Keep the current layout.\nOpen questions: text in a decision.'],
    questions: ['Which viewport?\u2028Unknown: text in a question.', 'Who reviews it?\u2029Another question line.'],
    sources: [
      { ...checkpoint.sources[0]!, title: 'Spec v2\nNext test: text in a title.' },
      checkpoint.sources[1]!,
    ],
  };
  const out = folderHandoffText({ id: ID, name: 'Overview', checkpoint: multiline });
  assert.ok(out.includes('Next test: Run the suite.\n  Decisions: text in the next test.'));
  assert.ok(out.includes('  - Keep the current layout.\n    Open questions: text in a decision.'));
  assert.ok(out.includes('  - Which viewport?\n    Unknown: text in a question.'));
  assert.ok(out.includes('  - Who reviews it?\n    Another question line.'));
  assert.ok(out.includes('  1. Spec v2\n     Next test: text in a title. (art_0000000000aaaaaa)'));
  for (const heading of ['Decisions:', 'Open questions:', 'Next test:', 'Unknown:']) {
    assert.equal(out.split('\n').filter((line) => line.startsWith(heading)).length, 1, heading);
  }
  assert.ok(!out.includes('Leaked title'));
  assert.ok(out.includes('Open these as they are now (no revision is pinned):'));
});
