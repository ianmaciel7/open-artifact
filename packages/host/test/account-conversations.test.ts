/**
 * Account conversations (#137, first slice): a conversation that belongs to an account, not to an artifact, kept in the
 * host's own database. The store itself; `app-account-conversations.test.ts` covers the owner's routes over it.
 *
 * `packages/host-cloudflare/test/catalog-d1.test.ts` runs this whole file on D1 too.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  accountConversationCandidates,
  addAccountConversationParticipant,
  appendAccountConversationMessage,
  createAccountConversation,
  deleteAccountConversation,
  listAccountConversationMessages,
  listAccountConversationParticipants,
  listAccountConversations,
  removeAccountConversationParticipant,
  resolveAccountConversationRecipients,
} from '../src/core/catalog/account-conversations.ts';
import { Catalog } from '../src/core/catalog/catalog.ts';
import { openSqlite } from '../src/node/sqlite.ts';
import type { SqlDriver } from '../src/core/types.ts';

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

  it('deletes a conversation with its messages and receipts, for its own account only', async () => {
    const mine = await conversation(ada, 'ada-delete');
    const root = await append(ada, mine.id, 'bye', 'ada-delete-m', { recipientIds: ['agent-a'] });
    const kept = await conversation(ada, 'ada-delete-kept');
    await append(ada, kept.id, 'stays', 'ada-delete-kept-m', { recipientIds: ['agent-a'] });
    await assert.rejects(deleteAccountConversation(driver, { userId: bob, conversationId: mine.id }), status(404), 'another account’s reads as missing');
    assert.equal((await listAccountConversationMessages(driver, { userId: ada, conversationId: mine.id })).items.length, 1, 'Bob’s try removed nothing');
    assert.deepEqual(await deleteAccountConversation(driver, { userId: ada, conversationId: mine.id }), { deleted: mine.id });
    assert.ok(!(await listAccountConversations(driver, ada)).some((c) => c.id === mine.id));
    await assert.rejects(listAccountConversationMessages(driver, { userId: ada, conversationId: mine.id }), status(404));
    await assert.rejects(deleteAccountConversation(driver, { userId: ada, conversationId: mine.id }), status(404), 'a second delete finds nothing');
    const left = await driver.get<{ messages: number; receipts: number }>(
      'SELECT (SELECT COUNT(*) FROM account_conversation_messages WHERE conversation_id = ?) AS messages, ' +
      '(SELECT COUNT(*) FROM account_conversation_deliveries WHERE message_id = ?) AS receipts', [mine.id, root.id]);
    assert.deepEqual({ messages: Number(left?.messages), receipts: Number(left?.receipts) }, { messages: 0, receipts: 0 });
    const other = await listAccountConversationMessages(driver, { userId: ada, conversationId: kept.id });
    assert.deepEqual(other.items.map((m) => [m.text, m.receipts.length]), [['stays', 1]], 'another conversation keeps its messages and receipts');
  });

  it('a send that loses a race with the delete stores nothing and answers 404', async () => {
    const doomed = await conversation(ada, 'ada-race');
    // The delete lands after the send checked the conversation and before it writes.
    const racing: SqlDriver = {
      all: (sql, params) => driver.all(sql, params),
      get: (sql, params) => driver.get(sql, params),
      run: (sql, params) => driver.run(sql, params),
      batch: async (statements) => {
        await deleteAccountConversation(driver, { userId: ada, conversationId: doomed.id });
        return driver.batch(statements);
      },
    };
    await assert.rejects(appendAccountConversationMessage(racing, { userId: ada, conversationId: doomed.id, senderId: 'owner', requestId: 'ada-race-m', text: 'late', recipientIds: ['agent-a'] }, now), status(404));
    const left = await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM account_conversation_messages WHERE conversation_id = ?', [doomed.id]);
    assert.equal(Number(left?.n), 0, 'no orphan message');
  });

  it('a new millisecond orders after the shared one', async () => {
    const { id } = await conversation(ada, 'ada-clock');
    await append(ada, id, 'a', 'ada-clock-a');
    clock += 1;
    await append(ada, id, 'b', 'ada-clock-b');
    const { items } = await listAccountConversationMessages(driver, { userId: ada, conversationId: id, limit: 1 });
    assert.deepEqual(items.map((m) => m.text), ['b']);
  });
  // The roster (third slice): the owner, always, and agents enrolled from the account's own OAuth grants.
  const resource = 'https://app.example/mcp';
  let grants = 0;
  /** An unrevoked OAuth grant of the account for this host's MCP resource, as the code flow leaves it. */
  const grant = async (userId: string, name: string, scopes: string[] = ['comments']): Promise<string> => {
    const id = `tok_roster_${++grants}`;
    const at = now().toISOString();
    await driver.run("INSERT INTO oauth_clients (id, name, redirect_uris, created_at) VALUES (?, ?, '[]', ?)", [`client-${id}`, name, at]);
    await driver.run('INSERT INTO agent_tokens (id, user_id, label, scopes, token_hash, refresh_hash, created_at, access_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, userId, name, JSON.stringify(scopes), `hash-${id}`, `refresh-${id}`, at, '2099-01-01T00:00:00.000Z']);
    await driver.run('INSERT INTO oauth_grants (token_id, client_id, user_id, resource, created_at) VALUES (?, ?, ?, ?, ?)', [id, `client-${id}`, userId, resource, at]);
    return id;
  };
  const roster = (userId: string, conversationId: string) => listAccountConversationParticipants(driver, { userId, conversationId });
  const candidates = (userId: string, conversationId: string) => accountConversationCandidates(driver, { userId, conversationId, resource }, now);
  const add = async (userId: string, conversationId: string, label: string, alias: string) => {
    const ref = (await candidates(userId, conversationId)).find((c) => c.label === label)?.ref ?? 'no-such-connection';
    return addAccountConversationParticipant(driver, { userId, conversationId, resource, connection: ref, alias }, now);
  };
  const recipients = (userId: string, conversationId: string, ids: unknown, senderId = userId) =>
    resolveAccountConversationRecipients(driver, { userId, conversationId, senderId, recipients: ids });

  it('the owner is always a participant and cannot be removed; agents join from the account’s own grants and leave', async () => {
    const { id } = await conversation(ada, 'ada-roster');
    assert.deepEqual(await roster(ada, id), [{ id: ada, role: 'owner', alias: null, label: 'Ada' }], 'the owner, by their user id');
    await assert.rejects(removeAccountConversationParticipant(driver, { userId: ada, conversationId: id, participantId: ada }, now), status(400));
    await grant(ada, 'Claude');
    await grant(ada, 'Reader', ['artifacts.read']);
    await grant(bob, 'Bob App');
    assert.deepEqual((await candidates(ada, id)).map((c) => c.label), ['Claude'], 'only this account’s grants that may chat (the comments scope)');
    await assert.rejects(add(ada, id, 'Claude', '1bad'), status(400), 'a malformed alias');
    await assert.rejects(add(ada, id, 'Reader', 'reader'), status(400), 'a grant without the comments scope');
    await assert.rejects(add(ada, id, 'Bob App', 'bob'), status(400), 'another account’s grant');
    const claude = await add(ada, id, 'Claude', 'Claude');
    assert.match(claude.id, /^acp_/);
    assert.deepEqual({ ...claude, id: '' }, { id: '', role: 'agent', alias: 'Claude', label: 'Claude' });
    assert.deepEqual((await roster(ada, id)).map((p) => p.id), [ada, claude.id]);
    assert.deepEqual(await candidates(ada, id), [], 'an enrolled grant is no longer offered');
    await grant(ada, 'Other');
    await assert.rejects(add(ada, id, 'Other', 'claude'), status(409), 'an alias is taken whatever its case');
    await assert.rejects(removeAccountConversationParticipant(driver, { userId: ada, conversationId: id, participantId: 7 as unknown as string }, now), status(400));
    assert.deepEqual(await removeAccountConversationParticipant(driver, { userId: ada, conversationId: id, participantId: claude.id }, now), { removed: true });
    assert.deepEqual(await removeAccountConversationParticipant(driver, { userId: ada, conversationId: id, participantId: claude.id }, now), { removed: false }, 'a retried remove changes nothing');
    assert.deepEqual((await roster(ada, id)).map((p) => p.id), [ada]);
    assert.ok((await add(ada, id, 'Other', 'claude')).id, 'a removed participant frees its alias');
  });

  it('only the owning account reads or changes a conversation’s participants', async () => {
    const { id } = await conversation(ada, 'ada-roster-private');
    await grant(ada, 'Private');
    const agent = await add(ada, id, 'Private', 'Private');
    await assert.rejects(roster(bob, id), status(404));
    await assert.rejects(candidates(bob, id), status(404));
    await assert.rejects(addAccountConversationParticipant(driver, { userId: bob, conversationId: id, resource, connection: 'x', alias: 'bob' }, now), status(404));
    await assert.rejects(removeAccountConversationParticipant(driver, { userId: bob, conversationId: id, participantId: agent.id }, now), status(404));
    await assert.rejects(recipients(bob, id, [agent.id]), status(404));
    const theirs = await conversation(bob, 'bob-roster');
    assert.deepEqual((await candidates(bob, theirs.id)).map((c) => c.label), ['Bob App'], 'Bob is offered only his own grants');
    await assert.rejects(recipients(bob, theirs.id, [agent.id]), status(400), 'a participant of another conversation is unknown here');
    assert.deepEqual((await roster(ada, id)).map((p) => p.id), [ada, agent.id], 'Bob’s tries changed nothing');
  });

  it('recipients must be current participants other than the sender', async () => {
    const { id } = await conversation(ada, 'ada-recipients');
    const token = await grant(ada, 'Helper');
    const helper = await add(ada, id, 'Helper', 'Helper');
    assert.deepEqual(await recipients(ada, id, [helper.id, helper.id]), [helper.id], 'duplicates count once');
    assert.deepEqual(await recipients(ada, id, [ada], helper.id), [ada], 'an agent may address the owner');
    await assert.rejects(recipients(ada, id, [helper.id], 'acp_stranger'), status(403), 'the sender must take part too');
    for (const bad of [[], 'x', [7], ['acp_unknown'], [ada], Array.from({ length: 17 }, () => helper.id)]) {
      await assert.rejects(recipients(ada, id, bad), status(400), JSON.stringify(bad));
    }
    await driver.run('UPDATE agent_tokens SET revoked_at = ? WHERE id = ?', [now().toISOString(), token]);
    assert.deepEqual((await roster(ada, id)).map((p) => p.id), [ada], 'a revoked grant is out at once');
    await assert.rejects(recipients(ada, id, [helper.id]), status(400));
  });

  it('a delete takes the conversation’s participants with it', async () => {
    const { id } = await conversation(ada, 'ada-roster-delete');
    await grant(ada, 'Gone');
    await add(ada, id, 'Gone', 'Gone');
    await deleteAccountConversation(driver, { userId: ada, conversationId: id });
    const left = await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM account_conversation_members WHERE conversation_id = ?', [id]);
    assert.equal(Number(left?.n), 0);
  });
});
