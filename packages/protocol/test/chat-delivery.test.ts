import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decideChatReceipt, pendingChatDeliveries, type DirectedChatDelivery } from '../src/chat-delivery.ts';
import { resolveChatRecipients } from '../src/chat-recipients.ts';

const thread = 'existing-conversation-fixture';
const message: DirectedChatDelivery = {
  id: 'message-first', threadId: thread, recipientIds: ['chatgpt', 'gemini'], acknowledgedIds: [],
};

test('separate members acknowledge independently; other threads and members see no delivery', () => {
  const acked = { ...message, acknowledgedIds: ['chatgpt'] };
  assert.equal(decideChatReceipt(acked, thread, 'chatgpt'), 'already-acknowledged');
  assert.equal(decideChatReceipt(acked, thread, 'gemini'), 'acknowledge');
  assert.equal(decideChatReceipt(acked, 'other-thread', 'gemini'), 'not-visible');
  assert.equal(decideChatReceipt(acked, thread, 'claude'), 'not-visible');
  assert.equal(decideChatReceipt(undefined, thread, 'claude'), 'not-visible');
});
test('pending retrieval is non-destructive and suppresses repeated records in one batch', () => {
  const records = [message, message, { ...message, id: 'different', threadId: 'different' }];
  assert.deepEqual(pendingChatDeliveries(records, thread, 'chatgpt'), [message]);
  assert.deepEqual(pendingChatDeliveries(records, thread, 'chatgpt'), [message]);
});

test('synthetic Claude and ChatGPT reconnect and reply without copying a duplicate into the delivery batch', () => {
  const roster = [
    { id: 'claude', alias: 'Claude', label: 'Claude fixture' },
    { id: 'chatgpt', alias: 'ChatGPT', label: 'ChatGPT fixture' },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-chat-fixture-'));
  try {
    const file = join(dir, 'checkpoint.json');
    const destinations = resolveChatRecipients(roster, 'claude', ['@ChatGPT']);
    assert.equal(destinations.ok, true);
    if (!destinations.ok) throw new Error('could not resolve fixture');
    const send = { ...message, recipientIds: destinations.ids };
    const save = (rows: readonly DirectedChatDelivery[]) => writeFileSync(file, JSON.stringify(rows), 'utf8');
    const load = (): DirectedChatDelivery[] => JSON.parse(readFileSync(file, 'utf8'));
    save([send]);
    const first = pendingChatDeliveries(load(), thread, 'chatgpt');
    assert.deepEqual(first.map((value) => value.id), [send.id]);
    assert.deepEqual(pendingChatDeliveries(load(), thread, 'chatgpt'), first);
    assert.equal(decideChatReceipt(first[0], thread, 'chatgpt'), 'acknowledge');
    const reverse = resolveChatRecipients(roster, 'chatgpt', ['@Claude']);
    assert.equal(reverse.ok, true);
    if (!reverse.ok) throw new Error('could not resolve fixture reply');
    const reply: DirectedChatDelivery = {
      id: 'message-reply', threadId: thread, recipientIds: reverse.ids, acknowledgedIds: [],
    };
    save([{ ...send, acknowledgedIds: ['chatgpt'] }, reply, reply]);
    assert.deepEqual(pendingChatDeliveries(load(), thread, 'chatgpt'), []);
    assert.deepEqual(pendingChatDeliveries(load(), thread, 'claude'), [reply]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a stale unacknowledged copy never redelivers a message already acknowledged by another copy', () => {
  const acked = { ...message, acknowledgedIds: ['chatgpt'] };
  // Reconnect merges a cached copy (read before the ack) with the server's current one, in either order.
  assert.deepEqual(pendingChatDeliveries([acked, message], thread, 'chatgpt'), []);
  assert.deepEqual(pendingChatDeliveries([message, acked], thread, 'chatgpt'), []);
  // Another recipient's receipt is independent: gemini still has the message once.
  assert.deepEqual(pendingChatDeliveries([acked, message], thread, 'gemini').map((r) => r.id), [message.id]);
});

test('copies of one message ID that disagree on thread or recipients deliver nothing', () => {
  const moved = { ...message, threadId: 'other-thread' };
  assert.deepEqual(pendingChatDeliveries([moved, message], thread, 'chatgpt'), []);
  assert.deepEqual(pendingChatDeliveries([message, moved], thread, 'chatgpt'), []);
  const widened = { ...message, recipientIds: [...message.recipientIds, 'claude'] };
  assert.deepEqual(pendingChatDeliveries([message, widened], thread, 'claude'), []);
  assert.deepEqual(pendingChatDeliveries([widened, message], thread, 'claude'), []);
  assert.deepEqual(pendingChatDeliveries([message, widened], thread, 'chatgpt'), []);
  // The same recipients listed in another order are the same message.
  const reordered = { ...message, recipientIds: [...message.recipientIds].reverse() };
  assert.deepEqual(pendingChatDeliveries([message, reordered], thread, 'chatgpt'), [message]);
  // A record for this recipient in another thread does not hide an unrelated message here.
  const next = { ...message, id: 'message-second' };
  assert.deepEqual(pendingChatDeliveries([moved, message, next], thread, 'chatgpt').map((r) => r.id), [next.id]);
});

test('replay keeps first-seen order and returns one copy per message', () => {
  const second = { ...message, id: 'message-second' };
  const third = { ...message, id: 'message-third' };
  assert.deepEqual(pendingChatDeliveries([second, message, second, third, message], thread, 'chatgpt')
    .map((r) => r.id), [second.id, message.id, third.id]);
});
