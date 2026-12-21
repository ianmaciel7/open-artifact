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
