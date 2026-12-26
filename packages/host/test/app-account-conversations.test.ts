/**
 * Account conversations (#137, second slice): the owner's routes over the store (`app/account-conversations.ts`).
 * A signed-in browser only; every route reads and writes the signed-in account's conversations and no one else's.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeApp, type TestApp } from './app-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };
type Conversation = { id: string; title: string; created_at: string };
type Message = { id: string; thread_id: string; reply_to: string | null; sender_id: string; text: string; sent_at: string; receipts: unknown[] };

async function call(app: TestApp, route: string, cookie: string | undefined, body?: unknown, extra: { origin?: string | null } = {}): Promise<Answer> {
  const response = await app.fetch(`/api/open-artifacts.${route}`, { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { body }), ...extra });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function expect(answer: Answer, status: number, code?: string): Record<string, unknown> {
  assert.equal(answer.status, status, JSON.stringify(answer.body));
  if (code) assert.equal(answer.body.code, code);
  return answer.body;
}

const create = async (app: TestApp, cookie: string, requestId: string, title = 'General'): Promise<Conversation> =>
  expect(await call(app, 'conversations.create', cookie, { request_id: requestId, title }), 201).conversation as Conversation;
const send = async (app: TestApp, cookie: string, id: string, requestId: string, text: string, extra: Record<string, unknown> = {}) =>
  expect(await call(app, 'conversations.send', cookie, { id, request_id: requestId, text, ...extra }), 201) as { id: string; thread_id: string; status: string; replayed: boolean };
const page = async (app: TestApp, cookie: string, query: string) =>
  expect(await call(app, `conversation?${query}`, cookie), 200) as { conversation: Conversation; items: Message[]; next_cursor?: string };

test('the owner creates, lists, sends to, pages and deletes a conversation of their account', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const plans = await create(app, ada.cookie, 'ada-create-01', ' Plans ');
    assert.equal(plans.title, 'Plans');
    assert.match(plans.id, /^acv_/);
    const retried = expect(await call(app, 'conversations.create', ada.cookie, { request_id: 'ada-create-01', title: 'Plans' }), 200);
    assert.deepEqual({ id: (retried.conversation as Conversation).id, replayed: retried.replayed }, { id: plans.id, replayed: true }, 'a retried create gives the same one');
    const later = await create(app, ada.cookie, 'ada-create-02', 'Later');
    const listed = expect(await call(app, 'conversations', ada.cookie), 200).conversations as Conversation[];
    assert.deepEqual(listed.map((c) => c.id), [later.id, plans.id], 'newest first');

    const root = await send(app, ada.cookie, plans.id, 'ada-send-root', 'hello');
    assert.deepEqual({ status: root.status, replayed: root.replayed, thread: root.thread_id }, { status: 'stored', replayed: false, thread: root.id });
    const again = expect(await call(app, 'conversations.send', ada.cookie, { id: plans.id, request_id: 'ada-send-root', text: 'hello' }), 200);
    assert.deepEqual({ id: again.id, replayed: again.replayed }, { id: root.id, replayed: true }, 'a retried send stores nothing more');
    const reply = await send(app, ada.cookie, plans.id, 'ada-send-reply', 'more', { reply_to: root.id });
    assert.equal(reply.thread_id, root.id);

    const read = await page(app, ada.cookie, `id=${plans.id}`);
    assert.deepEqual(read.conversation, plans);
    assert.deepEqual(read.items.map((m) => [m.text, m.reply_to, m.sender_id]), [['hello', null, ada.user.id], ['more', root.id, ada.user.id]],
      'the owner’s participant id is the account’s user id');
    assert.equal(read.next_cursor, undefined);

    assert.deepEqual(expect(await call(app, 'conversations.delete', ada.cookie, { id: plans.id }), 200), { deleted: plans.id });
    expect(await call(app, `conversation?id=${plans.id}`, ada.cookie), 404, 'not_found');
    expect(await call(app, 'conversations.delete', ada.cookie, { id: plans.id }), 404, 'not_found');
    assert.deepEqual((expect(await call(app, 'conversations', ada.cookie), 200).conversations as Conversation[]).map((c) => c.id), [later.id]);
  } finally {
    await app.close();
  }
});

test('messages page back with a cursor, oldest first within a page, and a wrong cursor is refused', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const { id } = await create(app, ada.cookie, 'ada-paging-01');
    const sent: string[] = [];
    for (let i = 0; i < 5; i++) sent.push((await send(app, ada.cookie, id, `ada-paging-m${i}`, `m${i}`)).id);
    const first = await page(app, ada.cookie, `id=${id}&limit=2`);
    assert.deepEqual(first.items.map((m) => m.text), ['m3', 'm4']);
    assert.equal(first.next_cursor, sent[3]);
    const second = await page(app, ada.cookie, `id=${id}&limit=2&before=${first.next_cursor}`);
    assert.deepEqual(second.items.map((m) => m.text), ['m1', 'm2']);
    const third = await page(app, ada.cookie, `id=${id}&limit=2&before=${second.next_cursor}`);
    assert.deepEqual(third.items.map((m) => m.text), ['m0']);
    assert.equal(third.next_cursor, undefined, 'the last page names no next cursor');
    for (const query of ['before=', 'before=acm_nothere', 'limit=0', 'limit=101', 'limit=1.5', 'limit=abc', 'limit=']) {
      expect(await call(app, `conversation?id=${id}&${query}`, ada.cookie), 400, 'invalid_argument');
    }
  } finally {
    await app.close();
  }
});

test('one account never reads, writes to, pages through or deletes another account’s conversation', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const mine = await create(app, ada.cookie, 'ada-private-01');
    const message = await send(app, ada.cookie, mine.id, 'ada-private-m', 'private');
    const theirs = await create(app, bob.cookie, 'bob-own-conv-01');
    await send(app, bob.cookie, theirs.id, 'bob-own-m', 'his');

    assert.deepEqual((expect(await call(app, 'conversations', bob.cookie), 200).conversations as Conversation[]).map((c) => c.id), [theirs.id]);
    expect(await call(app, `conversation?id=${mine.id}`, bob.cookie), 404, 'not_found');
    expect(await call(app, 'conversations.send', bob.cookie, { id: mine.id, request_id: 'bob-intrude-1', text: 'intrusion' }), 404, 'not_found');
    expect(await call(app, 'conversations.send', bob.cookie, { id: theirs.id, request_id: 'bob-intrude-2', text: 'reply', reply_to: message.id }), 404, 'not_found');
    expect(await call(app, `conversation?id=${theirs.id}&before=${message.id}`, bob.cookie), 400, 'invalid_argument');
    expect(await call(app, 'conversations.delete', bob.cookie, { id: mine.id }), 404, 'not_found');

    const read = await page(app, ada.cookie, `id=${mine.id}`);
    assert.deepEqual(read.items.map((m) => m.text), ['private'], 'nothing Bob tried landed in Ada’s conversation, and it is still there');
  } finally {
    await app.close();
  }
});

test('bad input is refused with a 400 and nothing is stored', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const { id } = await create(app, ada.cookie, 'ada-input-01');
    const refusals: Array<[string, unknown]> = [
      ['conversations.create', {}],
      ['conversations.create', { request_id: 'short' }],
      ['conversations.create', { request_id: 'ada-input-02', title: 'x'.repeat(201) }],
      ['conversations.create', { request_id: 'ada-input-03', title: 7 }],
      ['conversations.send', { request_id: 'ada-input-m1', text: 'no conversation' }],
      ['conversations.send', { id, text: 'no request id' }],
      ['conversations.send', { id, request_id: 'ada-input-m2', text: '   ' }],
      ['conversations.send', { id, request_id: 'ada-input-m3', text: 42 }],
      ['conversations.send', { id, request_id: 'ada-input-m4', text: 'to someone', recipients: ['agent-a'] }],
      ['conversations.send', { id, request_id: 'ada-input-m5', text: 'reply', reply_to: 7 }],
      ['conversations.delete', {}],
      ['conversations.delete', { id: 7 }],
    ];
    for (const [route, body] of refusals) {
      const answer = await call(app, route, ada.cookie, body);
      assert.equal(answer.status, 400, `${route} ${JSON.stringify(body)}: ${JSON.stringify(answer.body)}`);
    }
    const notJson = await app.fetch('/api/open-artifacts.conversations.create', { cookie: ada.cookie, body: 'not json', headers: { 'content-type': 'application/json' } });
    assert.equal(notJson.status, 400);
    expect(await call(app, 'conversation', ada.cookie), 400, 'invalid_argument');
    assert.deepEqual((await page(app, ada.cookie, `id=${id}`)).items, [], 'no refused send stored a message');
    assert.deepEqual((expect(await call(app, 'conversations', ada.cookie), 200).conversations as Conversation[]).map((c) => c.id), [id]);
  } finally {
    await app.close();
  }
});

test('without a signed-in browser every route answers 401, and a write from another origin is refused', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const { id } = await create(app, ada.cookie, 'ada-auth-01');
    const routes: Array<[string, unknown?]> = [
      ['conversations'],
      [`conversation?id=${id}`],
      ['conversations.create', { request_id: 'anon-create-1' }],
      ['conversations.send', { id, request_id: 'anon-send-01', text: 'hi' }],
      ['conversations.delete', { id }],
    ];
    for (const [route, body] of routes) {
      expect(await call(app, route, undefined, body), 401, 'unauthorized');
      const bearer = await app.fetch(`/api/open-artifacts.${route}`, { headers: { authorization: 'Bearer oat_unknown' }, ...(body === undefined ? {} : { body }) });
      assert.equal(bearer.status, 401, `${route}: an agent token is not a browser session`);
    }
    const crossSite = await call(app, 'conversations.delete', ada.cookie, { id }, { origin: 'https://evil.example' });
    assert.equal(crossSite.status, 403, JSON.stringify(crossSite.body));
    assert.equal((await page(app, ada.cookie, `id=${id}`)).conversation.id, id, 'the cross-origin delete removed nothing');
  } finally {
    await app.close();
  }
});
