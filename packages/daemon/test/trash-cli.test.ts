/**
 * `open-artifacts trash empty` (`cli-trash.ts`): always a preview first; `--dry-run` deletes nothing; `--confirm` sends
 * exactly the preview's plan back; without either it asks at a terminal and refuses where it cannot; inside an agent
 * session only the dry run runs; failures come back per artifact and fail the command.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBRARY_ROUTES, type TrashEmptyPreview, type TrashEmptyResult } from '@openartifactsai/protocol';
import type { ShareCommandIo } from '../src/cli-share.ts';
import { trashCommand } from '../src/cli-trash.ts';

const PREVIEW: TrashEmptyPreview & { host: string } = {
  dryRun: true,
  count: 2,
  items: [
    { id: 'art_one0000000000', title: 'One', type: 'whiteboard', trashedAt: '2026-12-01T00:00:00.000Z' },
    { id: 'art_two0000000000', title: 'Two', type: 'docs', trashedAt: '2026-12-02T00:00:00.000Z' },
  ],
  plan: 'the-plan',
  digest: 'd'.repeat(64),
  expiresAt: '2026-12-23T01:00:00.000Z',
  more: false,
  host: 'https://site.example',
};

function fakeIo(options: { args?: string[]; interactive?: boolean; answer?: string; agent?: boolean; preview?: TrashEmptyPreview; result?: Partial<TrashEmptyResult> } = {}) {
  const calls: Array<{ name: string; body: unknown }> = [];
  const printed: unknown[] = [];
  const said: string[] = [];
  const asked: string[] = [];
  const io: ShareCommandIo = {
    args: [...(options.args ?? [])],
    out: (value) => void printed.push(value),
    say: (line) => void said.push(line),
    personOnly: (act) => {
      if (options.agent) throw new Error(`refused inside an agent session: ${act}`);
    },
    call: async <T,>(name: string, body?: unknown): Promise<T> => {
      calls.push({ name, body });
      const b = body as { plan?: string };
      if (!b.plan) return (options.preview ?? PREVIEW) as T;
      return { dryRun: false, digest: PREVIEW.digest, purged: 2, kept: 0, failed: 0, results: PREVIEW.items.map((i) => ({ id: i.id, title: i.title, status: 'purged' })), ...options.result } as T;
    },
    interactive: options.interactive ?? false,
    ask: async (question) => {
      asked.push(question);
      return options.answer ?? '';
    },
  };
  return { io, calls, printed, said, asked };
}

test('--dry-run lists what would go and deletes nothing, even inside an agent session', async () => {
  const run = fakeIo({ args: ['--dry-run', '--site', 'work'], agent: true });
  await trashCommand('empty', run.io);
  assert.deepEqual(run.calls, [{ name: LIBRARY_ROUTES.trashEmpty, body: { site: 'work' } }]);
  assert.match(String(run.printed[0]), /2 artifact\(s\) in the trash on https:\/\/site\.example would be deleted for good/);
  assert.match(String(run.printed[0]), /One \(art_one0000000000, whiteboard\)/);
  const json = fakeIo({ args: ['--dry-run', '--json'] });
  await trashCommand('empty', json.io);
  assert.equal((json.printed[0] as TrashEmptyPreview).count, 2);
});

test('--confirm previews, then sends exactly that plan back with confirm: true', async () => {
  const run = fakeIo({ args: ['--confirm'] });
  await trashCommand('empty', run.io);
  assert.deepEqual(run.calls, [
    { name: LIBRARY_ROUTES.trashEmpty, body: {} },
    { name: LIBRARY_ROUTES.trashEmpty, body: { plan: 'the-plan', confirm: true } },
  ]);
  assert.match(String(run.printed[0]), /Deleted 2 artifact\(s\) for good/);
});

test('without --confirm: asked at a terminal (anything but yes cancels), refused where it cannot ask', async () => {
  const no = fakeIo({ interactive: true, answer: 'no' });
  await trashCommand('empty', no.io);
  assert.equal(no.calls.length, 1, 'only the preview');
  assert.match(no.asked[0]!, /Delete these 2 artifact\(s\) for good\?/);
  assert.equal(no.printed[0], 'Cancelled: nothing was deleted.');

  const yes = fakeIo({ interactive: true, answer: 'yes' });
  await trashCommand('empty', yes.io);
  assert.equal(yes.calls.length, 2);

  const script = fakeIo({});
  await assert.rejects(trashCommand('empty', script.io), /pass --confirm/);
  assert.equal(script.calls.length, 1, 'nothing deleted');
});

test('inside an agent session, deleting is refused before anything is asked of the site', async () => {
  const run = fakeIo({ args: ['--confirm'], agent: true });
  await assert.rejects(trashCommand('empty', run.io), /refused inside an agent session: trash-empty/);
  assert.equal(run.calls.length, 0);
});

test('an empty trash asks nothing; a partial failure lists each one kept and fails the command', async () => {
  const empty = fakeIo({ args: ['--confirm'], preview: { ...PREVIEW, count: 0, items: [], plan: '' } });
  await trashCommand('empty', empty.io);
  assert.equal(empty.calls.length, 1);
  assert.match(String(empty.printed[0]), /is empty: nothing to delete/);

  const partial = fakeIo({
    args: ['--confirm'],
    result: { purged: 1, kept: 1, failed: 1, results: [{ id: 'art_one0000000000', title: 'One', status: 'purged' }, { id: 'art_two0000000000', title: 'Two', status: 'failed', message: 'disk on fire' }] },
  });
  await assert.rejects(trashCommand('empty', partial.io), /1 artifact\(s\) could not be deleted/);
  assert.match(String(partial.printed[0]), /Two \(art_two0000000000\): failed: disk on fire/);
});

test('refuses unknown subcommands, extra words and both flags at once', async () => {
  await assert.rejects(trashCommand('list', fakeIo().io), /Usage: open-artifacts trash empty/);
  await assert.rejects(trashCommand('empty', fakeIo({ args: ['everything'] }).io), /Usage/);
  await assert.rejects(trashCommand('empty', fakeIo({ args: ['--dry-run', '--confirm'] }).io), /pass one of them/);
});
