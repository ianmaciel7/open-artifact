/**
 * Account conversations (#137, first slice): a conversation that belongs to an account, not to an artifact, kept in the
 * host's own database. Storage only: no route, MCP tool or page reads it yet.
 *
 * `packages/host-cloudflare/test/catalog-d1.test.ts` runs this whole file on D1 too.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  appendAccountConversationMessage,
  createAccountConversation,
  listAccountConversationMessages,
  listAccountConversations,
} from '../src/core/catalog/account-conversations.ts';
import { Catalog } from '../src/core/catalog/catalog.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const status = (code: number) => (e: { status?: number }) => e.status === code;

describe('account conversations in the host database', () => {
  const driver = openSqlite(':memory:');
  let ada: string;
  let bob: string;
  let clock = Date.parse('2026-12-24T12:00:00.000Z');
  // A fixed clock: several messages share one millisecond, so the order must come from how they were written.
  const now = () => new Date(clock);
  before(async () => {
    const catalog = await Catalog.open(driver, { signingKeys: ['k'.repeat(32)] });
    ada = (await catalog.createUser({ name: 'Ada' })).id;
    bob = (await catalog.createUser({ name: 'Bob' })).id;
  });
  after(() => driver.close());

  const conversation = async (userId: string, requestId: string, title = 'General') =>
    (await createAccountConversation(driver, { userId, requestId, title }, now)).conversation;
  const append = (userId: string, conversationId: string, text: string, requestId: string, extra: { replyTo?: string; recipientIds?: string[] } = {}) =>
    appendAccountConversationMessage(driver, { userId, conversationId, senderId: 'owner', requestId, text, ...extra }, now);

  it('creates a conversation once per request and lists the account’s own, newest first', async () => {
    const first = await createAccountConversation(driver, { userId: ada, requestId: 'ada-create-1', title: ' Plans ' }, now);
    assert.equal(first.replayed, false);
    assert.equal(first.conversation.title, 'Plans');
    assert.match(first.conversation.id, /^acv_/);
    const again = await createAccountConversation(driver, { userId: ada, requestId: 'ada-create-1', title: 'Plans' }, now);
    assert.equal(again.replayed, true, 'a retried create gives the same conversation');
    assert.equal(again.conversation.id, first.conversation.id);
    await assert.rejects(createAccountConversation(driver, { userId: ada, requestId: 'ada-create-1', title: 'Other' }, now), status(409));
    const second = await conversation(ada, 'ada-create-2', 'Later');
    const listed = await listAccountConversations(driver, ada);
    assert.deepEqual(listed.map((c) => c.id), [second.id, first.conversation.id]);
    assert.deepEqual(listed[0], { id: second.id, title: 'Later', created_at: second.created_at });
  });

  it('refuses a create without a stable request id or with a title too long', async () => {
    await assert.rejects(createAccountConversation(driver, { userId: ada, requestId: 'short', title: 'x' }, now), status(400));
    await assert.rejects(createAccountConversation(driver, { userId: ada, requestId: 'ada-long-title', title: 'x'.repeat(201) }, now), status(400));
  });

  it('appends messages and pages back through them with a cursor, in the order written', async () => {
    const { id } = await conversation(ada, 'ada-paging');
    const sent: string[] = [];
    for (let i = 0; i < 5; i++) sent.push((await append(ada, id, `m${i}`, `ada-paging-m${i}`)).id);
    const page1 = await listAccountConversationMessages(driver, { userId: ada, conversationId: id, limit: 2 });
    assert.deepEqual(page1.items.map((m) => m.text), ['m3', 'm4'], 'the newest page, oldest first');
    assert.equal(page1.next_cursor, sent[3]);
    const page2 = await listAccountConversationMessages(driver, { userId: ada, conversationId: id, limit: 2, before: page1.next_cursor });
    assert.deepEqual(page2.items.map((m) => m.text), ['m1', 'm2']);
    const page3 = await listAccountConversationMessages(driver, { userId: ada, conversationId: id, limit: 2, before: page2.next_cursor });
    assert.deepEqual(page3.items.map((m) => m.text), ['m0']);
    assert.equal(page3.next_cursor, undefined, 'the last page names no next cursor');
    const end = await listAccountConversationMessages(driver, { userId: ada, conversationId: id, before: sent[0] });
    assert.deepEqual(end, { items: [] }, 'nothing is older than the first message');
    const all = await listAccountConversationMessages(driver, { userId: ada, conversationId: id });
    assert.deepEqual(all.items.map((m) => m.id), sent);
    assert.equal(all.next_cursor, undefined);
  });

  it('keeps a message once per request, its thread, and its receipts in the shape of the artifact chat', async () => {
    const { id } = await conversation(ada, 'ada-threads');
    const root = await append(ada, id, 'hello', 'ada-threads-root', { recipientIds: ['agent-a', 'agent-a', 'agent-b'] });
    assert.deepEqual({ status: root.status, replayed: root.replayed, thread: root.thread_id }, { status: 'stored', replayed: false, thread: root.id });
    const retry = await append(ada, id, 'hello', 'ada-threads-root', { recipientIds: ['agent-b', 'agent-a'] });
    assert.deepEqual({ id: retry.id, replayed: retry.replayed }, { id: root.id, replayed: true });
    await assert.rejects(append(ada, id, 'changed', 'ada-threads-root'), status(409));
    const reply = await append(ada, id, 'more', 'ada-threads-reply', { replyTo: root.id });
    assert.equal(reply.thread_id, root.id);
    const { items } = await listAccountConversationMessages(driver, { userId: ada, conversationId: id });
    assert.deepEqual(items.map((m) => [m.text, m.thread_id, m.reply_to]), [['hello', root.id, null], ['more', root.id, root.id]]);
    assert.deepEqual(items[0]!.receipts, [{ recipient_id: 'agent-a', ack_at: null }, { recipient_id: 'agent-b', ack_at: null }]);
    assert.deepEqual(items[1]!.receipts, []);
    await assert.rejects(append(ada, id, 'x', 'ada-threads-bad', { replyTo: 'acm_nothere' }), status(404));
    await assert.rejects(append(ada, id, '   ', 'ada-threads-empty'), /Enter a message/);
  });

  it('never lets one account read or write another account’s conversation', async () => {
    const mine = await conversation(ada, 'ada-private');
    const message = await append(ada, mine.id, 'private', 'ada-private-m');
    const theirs = await conversation(bob, 'bob-own-conv');
    assert.deepEqual((await listAccountConversations(driver, bob)).map((c) => c.id), [theirs.id]);
    assert.ok(!(await listAccountConversations(driver, ada)).some((c) => c.id === theirs.id));
    // Bob may reuse Ada's request id: keys are per account, and he gets a conversation of his own.
    const same = await createAccountConversation(driver, { userId: bob, requestId: 'ada-private', title: 'General' }, now);
    assert.equal(same.replayed, false);
    assert.notEqual(same.conversation.id, mine.id);
    await assert.rejects(listAccountConversationMessages(driver, { userId: bob, conversationId: mine.id }), status(404));
    await assert.rejects(append(bob, mine.id, 'intrusion', 'bob-intrude-1'), status(404));
    // A reply from Bob's own conversation to Ada's message does not reach it.
    await assert.rejects(append(bob, theirs.id, 'reply', 'bob-intrude-2', { replyTo: message.id }), status(404));
    // Nor does Ada's message work as a cursor in Bob's conversation.
    await append(bob, theirs.id, 'his', 'bob-own-msg');
    await assert.rejects(listAccountConversationMessages(driver, { userId: bob, conversationId: theirs.id, before: message.id }), status(400));
    const { items } = await listAccountConversationMessages(driver, { userId: ada, conversationId: mine.id });
    assert.deepEqual(items.map((m) => m.text), ['private'], 'nothing Bob tried landed in Ada’s conversation');
  });

  it('refuses an empty, unknown or malformed cursor and a limit out of range, rather than starting over', async () => {
    const { id } = await conversation(ada, 'ada-cursor');
    await append(ada, id, 'only', 'ada-cursor-m');
    for (const before of ['', 'acm_nothere', 'x'.repeat(97)]) {
      await assert.rejects(listAccountConversationMessages(driver, { userId: ada, conversationId: id, before }), status(400), JSON.stringify(before));
    }
    for (const limit of [0, 101, 1.5]) {
      await assert.rejects(listAccountConversationMessages(driver, { userId: ada, conversationId: id, limit }), status(400), String(limit));
    }
    const empty = await conversation(ada, 'ada-empty');
    assert.deepEqual(await listAccountConversationMessages(driver, { userId: ada, conversationId: empty.id }), { items: [] });
  });

  it('a new millisecond orders after the shared one', async () => {
    const { id } = await conversation(ada, 'ada-clock');
    await append(ada, id, 'a', 'ada-clock-a');
    clock += 1;
    await append(ada, id, 'b', 'ada-clock-b');
    const { items } = await listAccountConversationMessages(driver, { userId: ada, conversationId: id, limit: 1 });
    assert.deepEqual(items.map((m) => m.text), ['b']);
  });
});
