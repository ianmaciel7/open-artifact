/**
 * A request a page sends is followed by its id: the send answers with it, and the agent status lists where it stands
 * (`requests`), from the daemon's record and from the folder's own.
 *
 * 2026-12-03 (#120): a page had only a count of what waited, and a request the daemon could not take was written into
 * the artifact's folder, where no session the daemon knows ever looks.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ArtifactRequest, TypeApiWakeResult } from '@openartifactsai/protocol';
import type { TypeApi, TypeApiWakeBody } from '@openartifactsai/server-sdk';
import { agentStatus, drainFolderInbox, enqueue, folderRequests, forgetPresence, markTaken, normalizeRequest, pending, sendToAgent, settleTaken } from '../src/agent.ts';

const temp = (): Promise<string> => mkdtemp(join(tmpdir(), 'oa-agent-requests-'));
const inFolder = async (root: string, folder: string): Promise<number> => (await readdir(join(root, '_agent', folder)).catch(() => [])).length;

/** A daemon that answers every wake with `answer` and remembers what it was handed. */
function daemonAnswering(answer: TypeApiWakeResult | Error): { daemon: TypeApi; wakes: TypeApiWakeBody[] } {
  const wakes: TypeApiWakeBody[] = [];
  const daemon = {
    wake: async (_id: string, body: TypeApiWakeBody) => {
      wakes.push(body);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as TypeApi;
  return { daemon, wakes };
}

test('an unavailable local inbox gives brief feedback with the request id', async () => {
  const root = await temp();
  try {
    await writeFile(join(root, '_agent'), 'not a directory');
    const request = normalizeRequest({ text: 'Warmer', title: 'Colors' }, 'send');
    assert.deepEqual(await sendToAgent({ root, artifactId: 'art_a', request, daemon: null }), {
      status: 'failed',
      id: request.id,
      reason: 'The request could not be saved to the local inbox.',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a send answers with the request id, the one the daemon is handed', async () => {
  const root = await temp();
  const { daemon, wakes } = daemonAnswering({ status: 'inbox', via: 'inbox' });
  const request = normalizeRequest({ text: 'Warmer', title: 'Colors' }, 'send');
  const result = await sendToAgent({ root, artifactId: 'art_a', request, daemon });
  assert.deepEqual(result, { status: 'queued', id: request.id });
  assert.equal(wakes[0]!.requests![0]!.id, request.id);
  assert.equal(await inFolder(root, 'inbox'), 0, 'with a daemon nothing is written to the folder');
});

test('a daemon that cannot take a request: the send failed, and nothing is left in a folder nobody reads', async () => {
  const root = await temp();
  const request = () => normalizeRequest({ text: 'Warmer' }, 'send');
  const refused = await sendToAgent({ root, artifactId: 'art_a', request: request(), daemon: daemonAnswering(new Error('Too many messages to the agent from this artifact in the last minute.')).daemon });
  assert.equal(refused.status, 'failed');
  assert.match(refused.reason!, /Too many messages/);
  assert.match(refused.id!, /^[0-9a-f]{12}$/);
  const dropped = await sendToAgent({ root, artifactId: 'art_a', request: request(), daemon: daemonAnswering({ status: 'failed', via: 'dropped' }).daemon });
  assert.equal(dropped.status, 'failed');
  assert.equal(await inFolder(root, 'inbox'), 0);
  // No daemon at all: the folder is the queue, and an agent's `wait` on it reads it.
  const alone = await sendToAgent({ root, artifactId: 'art_a', request: request(), daemon: null });
  assert.equal(alone.status, 'queued');
  assert.equal(await inFolder(root, 'inbox'), 1);
});

test('a staged request goes to the daemon as staged, with the line the agent reads, and not as the person\'s own words', async () => {
  const root = await temp();
  const { daemon, wakes } = daemonAnswering({ status: 'inbox', via: 'inbox' });
  const request = normalizeRequest({ text: 'Rename the deck', userText: 'Rename the deck' }, 'stage');
  assert.deepEqual(await sendToAgent({ root, artifactId: 'art_a', request, daemon }), { status: 'staged', id: request.id });
  assert.equal(wakes[0]!.stage, true);
  assert.match(wakes[0]!.requests![0]!.text, /^The person staged this request; confirm with them before acting on it\.\n\nRename the deck$/);
  assert.equal(wakes[0]!.requests![0]!.userText, undefined);
  assert.equal(await inFolder(root, 'inbox'), 0);
});

test('the folder says where its own requests stand: waiting, taken by a wait, done when the agent comes back', async () => {
  const root = await temp();
  const states = async (): Promise<string[]> => (await folderRequests(root)).map((r) => `${r.id} ${r.state}`);
  await enqueue(root, { id: 'r1', at: '2026-12-03T10:00:00.000Z', title: 'Ask', text: 'First', deliver: 'send' });
  await enqueue(root, { id: 'r2', at: '2026-12-03T10:00:01.000Z', title: 'Ask', text: 'Second', deliver: 'send' });
  assert.deepEqual(await folderRequests(root), [
    { id: 'r1', kind: 'request', state: 'waiting', at: '2026-12-03T10:00:00.000Z' },
    { id: 'r2', kind: 'request', state: 'waiting', at: '2026-12-03T10:00:01.000Z' },
  ]);
  // A `wait` hands over the first.
  await markTaken(root, [(await pending(root))[0]!.file]);
  assert.deepEqual(await states(), ['r1 taken', 'r2 waiting']);
  // The agent comes back for more (or its work stopped).
  await settleTaken(root);
  assert.deepEqual(await states(), ['r1 done', 'r2 waiting']);
  assert.deepEqual((await agentStatus(root, null, false)).requests?.map((r) => r.state), ['done', 'waiting']);
  assert.equal((await agentStatus(root, null, false)).queued, 1);
  // Said for ten minutes, then no more.
  const done = join(root, '_agent', 'done');
  const old = new Date(Date.now() - 11 * 60_000);
  for (const name of await readdir(done)) await utimes(join(done, name), old, old);
  assert.deepEqual(await states(), ['r2 waiting']);
});

test('the agent status lists the daemon\'s record and the folder\'s as one, and passes on only what is well formed', async () => {
  const root = await temp();
  let requests: unknown = [
    { id: 'req_b', kind: 'request', state: 'taken', at: '2026-12-03T10:00:05.000Z' },
    { id: 'th_1', kind: 'thread', state: 'waiting', at: '2026-12-03T10:00:02.000Z' },
    { id: 'req_x', kind: 'request', state: 'made-up', at: '2026-12-03T10:00:03.000Z' },
    { kind: 'request', state: 'waiting' },
    null,
  ];
  const daemon = { presence: async () => ({ presence: 'online', canSend: true, canSendSession: true, busy: false, agentName: 'Codex', waiting: 1, requests }) } as unknown as TypeApi;
  await enqueue(root, { id: 'r1', at: '2026-12-03T10:00:03.000Z', title: 'Ask', text: 'In the folder', deliver: 'send' });
  const status = await agentStatus(root, daemon, false, 'art_listed');
  assert.deepEqual(
    status.requests?.map((r: ArtifactRequest) => `${r.kind} ${r.id} ${r.state}`),
    ['thread th_1 waiting', 'request r1 waiting', 'request req_b taken'],
  );
  assert.equal(status.queued, 2);
  // A host that keeps no record: left out, so a page never reads a list it was not given.
  requests = undefined;
  forgetPresence(daemon, 'art_listed');
  assert.equal('requests' in (await agentStatus(root, daemon, false, 'art_listed')), false);
});

test('requests left in the folder go to the daemon once it is there; one nobody read for a day is dropped', async () => {
  const root = await temp();
  const now = Date.parse('2026-12-03T12:00:00.000Z');
  await enqueue(root, { id: 'stale', at: '2026-12-01T09:00:00.000Z', title: 'Old', text: 'From two days ago', deliver: 'send' });
  await enqueue(root, { id: 'fresh', at: '2026-12-03T11:59:00.000Z', title: 'New', text: 'From a minute ago', deliver: 'send' });
  await enqueue(root, { id: 'staged', at: '2026-12-03T11:59:30.000Z', title: 'Prepared', text: 'Prepared a moment ago', deliver: 'stage' });
  const { daemon, wakes } = daemonAnswering({ status: 'inbox', via: 'inbox' });
  const lines: string[] = [];
  assert.equal(await drainFolderInbox(root, 'art_a', daemon, (line) => lines.push(line), now), 2);
  assert.deepEqual(wakes.map((w) => [w.requests![0]!.id, w.requests![0]!.sentAt, w.stage === true]), [
    ['fresh', '2026-12-03T11:59:00.000Z', false],
    ['staged', '2026-12-03T11:59:30.000Z', true],
  ]);
  assert.equal(await inFolder(root, 'inbox'), 0);
  assert.match(lines[0]!, /dropped a request left in the folder since 2026-12-01/);

  // A daemon that cannot take them leaves them where they are, for the next time.
  await enqueue(root, { id: 'kept', at: '2026-12-03T11:59:40.000Z', title: 'Kept', text: 'Still here', deliver: 'send' });
  assert.equal(await drainFolderInbox(root, 'art_a', daemonAnswering(new Error('down')).daemon, () => undefined, now), 0);
  assert.equal(await inFolder(root, 'inbox'), 1);
});
