/**
 * `Artifact {action: "waiting"}` and `waiting_for_you` on this computer: a session gets what waits in its own
 * artifacts, and in its project's that no session is there for; never another session's, and asking changes nothing.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { artifactIdOf, type DaemonState, type SessionRef } from '@openartifactsai/protocol';
import { CommentStore } from '@openartifactsai/server-sdk/comments';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { sessionKeyOf } from '../src/store.ts';

type Answer = Record<string, any>;
let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-waiting-');
const one: SessionRef = { harness: 'waiting-test', session: 'one', workspace };
const two: SessionRef = { harness: 'waiting-test', session: 'two', workspace };

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, homeDir: tempDir('open-artifacts-no-home-'), workspaceFoldersOnly: true });
  state = (await readDaemon())!;
});
after(async () => { await daemon?.close(); });

const tool = (caller: SessionRef, args: Record<string, unknown>): Promise<Answer> => api<Answer>(state, 'tools.call', { name: 'Artifact', arguments: args, caller });
const waiting = (caller: SessionRef, args: Record<string, unknown> = {}): Promise<Answer> => tool(caller, { action: 'waiting', ...args });
const ids = (answer: Answer): string[] => answer.waiting.map((item: { id: string }) => item.id);
const put = (root: string, path: string, data: unknown): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(data));
};
async function page(caller: SessionRef, title: string, capabilities?: Record<string, unknown>): Promise<{ url: string; root: string }> {
  const made = await tool(caller, { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never', ...(capabilities ? { capabilities } : {}) });
  assert.ok(!made.error, JSON.stringify(made));
  return { url: made.url, root: made.root };
}
const comments = (...threads: unknown[]) => ({ version: 1, threads });
const thread = (id: string, at: string, status: string | null, extra = {}) => ({
  id,
  anchor: 'null',
  label: 'the page',
  location: {},
  status: 'open',
  createdAt: at,
  updatedAt: at,
  ...(status ? { agent: { status, sentAt: at } } : {}),
  messages: [{ id: `m_${id}`, author: { kind: 'user', name: 'Ada' }, text: `Text of ${id}`, at }],
  ...extra,
});

test('a session gets what waits in its artifacts, oldest first, and nothing changes', async () => {
  const mine = await page(one, 'Mine', { dev: true });
  const plain = await page(one, 'No panel');
  put(mine.root, 'comments.json', comments(thread('t_new', '2026-01-03T00:00:00Z', 'pending'), thread('t_old', '2026-01-01T00:00:00Z', 'delivered'), thread('t_done', '2026-01-01T00:00:00Z', 'replied'), thread('t_private', '2026-01-01T00:00:00Z', null), thread('t_closed', '2026-01-01T00:00:00Z', 'pending', { status: 'resolved' })));
  put(mine.root, 'db/dev_notes/n1.json', { text: 'Title is cut', status: 'new', createdAt: Date.parse('2026-01-02T00:00:00Z') });
  put(mine.root, 'db/dev_notes/n2.json', { text: 'Seen', status: 'seen' });
  put(mine.root, 'db/duvidas/q1.json', { q: 'Blue or green?' });
  // Without the panel, a collection of that name is the page's own.
  put(plain.root, 'db/dev_notes/x.json', { text: 'Page data', status: 'new' });

  const before = readFileSync(join(mine.root, 'comments.json'), 'utf8');
  const answer = await waiting(one);
  assert.deepEqual(answer.waiting.map((i: Answer) => [i.kind, i.id, i.waits_for]), [['comment', 't_old', 'you'], ['note', 'dev_notes/n1', 'you'], ['comment', 't_new', 'you'], ['question', 'duvidas/q1', 'your_user']]);
  assert.deepEqual(answer.waiting[0], { kind: 'comment', waits_for: 'you', url: mine.url, title: 'Mine', id: 't_old', from: 'Ada', since: '2026-01-01T00:00:00.000Z', text: 'Text of t_old' });
  assert.deepEqual([answer.more, answer.checked], [false, { artifacts: 2, of: 2 }]);
  assert.deepEqual(ids(await waiting(one)), ids(answer));
  assert.equal(readFileSync(join(mine.root, 'comments.json'), 'utf8'), before);

  const first = await waiting(one, { limit: 3 });
  assert.equal(first.more, true);
  const rest = await waiting(one, { limit: 3, cursor: first.next_cursor });
  assert.deepEqual([...ids(first), ...ids(rest)], ids(answer));
  assert.equal(rest.more, false);
  assert.equal((await waiting(one, { limit: 0 })).error.code, 'invalid_argument');

  const read = await tool(one, { action: 'read', url: mine.url });
  assert.deepEqual(read.waiting_for_you.items.map((i: Answer) => i.id), ['t_old', 'dev_notes/n1', 't_new']);
  assert.deepEqual([read.waiting_for_you.questions_for_your_user, read.waiting_for_you.more, read.waiting_for_you.see], [1, false, `Artifact {action: "waiting", url: "${mine.url}"}`]);
  assert.equal((await tool(one, { action: 'read', url: plain.url })).waiting_for_you, undefined);
});

test('a real CommentStore thread keeps the person name and ignores an agent reply when re-sent', async () => {
  const art = await page(one, 'CommentStore shape');
  const store = new CommentStore(art.root);
  const created = store.create({ text: 'Make the title blue', author: { kind: 'user', name: 'Ada' } });
  store.markSent(created.id);
  store.addMessage(created.id, { kind: 'agent', name: 'Claude' }, 'Done, it is blue now.');
  store.markSent(created.id);

  const answer = await waiting(one, { url: art.url });
  assert.equal(answer.waiting.length, 1);
  assert.equal(answer.waiting[0].id, created.id);
  assert.equal(answer.waiting[0].from, 'Ada');
  assert.equal(answer.waiting[0].text, 'Make the title blue');
});

test('what is in the inbox is shown and stays, until a call takes it', async () => {
  const { url } = await page(one, 'Asked');
  const key = sessionKeyOf(one)!;
  daemon.inbox.append(key, { artifactId: artifactIdOf(url)!, text: '[Artifact edit request sent to agent] Shorter' } as never);
  assert.deepEqual((await waiting(one)).messages, ['[Artifact edit request sent to agent] Shorter']);
  assert.deepEqual((await waiting(one)).messages, ['[Artifact edit request sent to agent] Shorter']);
  assert.equal(daemon.inbox.count(key), 1);
  assert.equal((await waiting(two)).messages, undefined);
  assert.equal((await tool(one, { action: 'read', url })).messages.length, 1, 'the next call takes it');
  assert.equal(daemon.inbox.count(key), 0);
});

test('what waits for another session is not given, until that session is gone', async () => {
  const theirs = await page(one, 'Of one');
  put(theirs.root, 'comments.json', comments(thread('t_theirs', '2026-01-01T00:00:00Z', 'pending')));
  const all = await waiting(two);
  assert.deepEqual([all.waiting, all.more, all.checked], [[], false, { artifacts: 0, of: 0 }]);
  assert.match(all.not_included, /another session/, 'it is told that there are others, not what waits there');
  const named = await waiting(two, { url: theirs.url });
  assert.deepEqual(named.waiting, []);
  assert.match(named.not_included, /another session/);
  assert.ok(!JSON.stringify(named).includes('t_theirs'));
  assert.equal((await tool(two, { action: 'read', url: theirs.url })).waiting_for_you, undefined);

  process.env.OPEN_ARTIFACTS_OWNER_GONE_MS = '0';
  try {
    assert.deepEqual(ids(await waiting(two, { url: theirs.url })), [], 'a session never reported may still be there');
    daemon.harnesses.remember(one);
    assert.ok(ids(await waiting(two, { url: theirs.url })).includes('t_theirs'), 'its session is gone: what waits is left for the next one');
    assert.equal(daemon.store.get(artifactIdOf(theirs.url)!)?.owner?.session, 'one', 'and looking does not take it');
    assert.deepEqual(ids(await waiting({ ...two, harness: 'other-app' }, { url: theirs.url })), [], 'never across apps');
  } finally {
    delete process.env.OPEN_ARTIFACTS_OWNER_GONE_MS;
  }
});

test('outside the workspace an artifact answers as one that is not there', async () => {
  const { url } = await page(one, 'Hidden');
  const outside: SessionRef = { harness: 'waiting-test', session: 'three', workspace: tempDir('open-artifacts-elsewhere-') };
  const hidden = await waiting(outside, { url });
  assert.equal(hidden.error.code, 'not_found');
  const none = 'open-artifacts://artifact/art_0000000000000000';
  assert.deepEqual(JSON.parse(JSON.stringify(hidden).replaceAll(url, none)), await waiting(outside, { url: none }));
});

test('a library folder gives its artifacts only, with its instructions; a published one is left to its site', async () => {
  const folder = daemon.folders.create('Box');
  daemon.folders.update(folder.id, { instructions: 'Only blue.' });
  const inside = await tool(one, { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Inside', open: 'never', library_folder: folder.id });
  put(inside.root, 'comments.json', comments(thread('t_in', '2026-01-01T00:00:00Z', 'pending')));
  const answer = await waiting(one, { library_folder: folder.id });
  assert.deepEqual(ids(answer), ['t_in']);
  assert.deepEqual(answer.folder_instructions.map((f: Answer) => f.text), ['Only blue.']);
  assert.equal((await waiting(one, { library_folder: 'fld_0000000000000000' })).error.code, 'not_found');
  assert.equal((await waiting(one, { library_folder: folder.id, url: inside.url })).error.code, 'invalid_argument');
  daemon.store.update(artifactIdOf(inside.url)!, { remote: { name: 'site', host: 'site.example', url: 'https://site.example/a/x' } as never });
  const published = await waiting(one, { library_folder: folder.id });
  assert.deepEqual(published.waiting, []);
  assert.match(published.not_included, /published to a site/);
});
