import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveChatRecipients, suggestChatRecipients } from '../src/chat-recipients.ts';

const claude = { id: 'fixture-c', label: 'Claude', alias: 'Claude' };
const chatGPT = { id: 'fixture-g', label: 'ChatGPT', alias: 'ChatGPT' };
const gemini = { id: 'fixture-m', label: 'Gemini', alias: 'Gemini' };
const owner = { id: 'fixture-i', label: 'Ian', alias: 'Ian' };
const roster = [claude, chatGPT, gemini, owner];

test('maps a mention to stable ID, independent of its displayed name or case', () => {
  const renamed = [{ ...chatGPT, label: 'ChatGPT (signed in)' }];
  assert.deepEqual(resolveChatRecipients(renamed, claude.id, ['@CHATGPT']), { ok: true, ids: [chatGPT.id] });
});
test('group members retain order and duplicate aliases do not duplicate an ID', () => {
  assert.deepEqual(resolveChatRecipients(roster, owner.id, ['@Claude', '@Gemini', '@claude']), {
    ok: true, ids: [claude.id, gemini.id],
  });
});
test('unknown members reject the entire group, without falling back to an owner', () => {
  assert.deepEqual(resolveChatRecipients([claude, owner], owner.id, ['Claude', 'ChatGPT']), {
    ok: false, reason: 'unknown',
  });
});
test('alias collision rejects routing and hides ambiguous autocomplete', () => {
  const conflicting = [...roster, { id: 'other', label: 'Other', alias: 'chatgpt' }];
  assert.deepEqual(resolveChatRecipients(conflicting, owner.id, ['ChatGPT']), { ok: false, reason: 'ambiguous' });
  assert.deepEqual(suggestChatRecipients(conflicting, owner.id, '@ch'), []);
});
test('suggest only participants known to this chat and omit the sender', () => {
  assert.deepEqual(suggestChatRecipients([claude, chatGPT, owner], chatGPT.id, '@C'), [claude]);
});
test('reject self, empty and over-limit sends', () => {
  assert.deepEqual(resolveChatRecipients(roster, owner.id, ['@Ian']), { ok: false, reason: 'self' });
  assert.deepEqual(resolveChatRecipients(roster, owner.id, []), { ok: false, reason: 'empty' });
  assert.deepEqual(resolveChatRecipients(roster, owner.id, Array<string>(17).fill('Claude')), {
    ok: false, reason: 'too-many',
  });
});
test('display names, email addresses and arbitrary text are not routing tokens', () => {
  for (const raw of ['ChatGPT@host', '@@Claude', 'Claude, please check', 'Chat GPT']) {
    assert.deepEqual(resolveChatRecipients(roster, owner.id, [raw]), { ok: false, reason: 'unknown' });
  }
});
