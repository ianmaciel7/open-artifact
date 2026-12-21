import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionedRecipients, mentionPrefix } from '../src/shell/directed-chat.ts';
const roster = { self: 'owner', participants: [
  { id: 'owner', alias: 'Ian', label: 'Ian' },
  { id: 'grant_a', alias: 'Dot', label: 'Dot' },
  { id: 'grant_b', alias: 'ChatGPT', label: 'ChatGPT' },
] };
test('addressing routes selected aliases, not grant IDs or mentions in the body', () => {
  assert.deepEqual(mentionedRecipients('@CHATGPT @Dot @dot, Diga oi para @Claude', roster), ['Dot', 'ChatGPT']);
  assert.deepEqual(mentionedRecipients('Diga oi para @Claude', roster), []);
});
test('unknown, self, ambiguous, incomplete and unavailable roster do not fall back to owner', () => {
  for (const text of ['@Dot @Claude Olá', '@Ian oi', '@', '@Dot!abc']) assert.equal(mentionedRecipients(text, roster), null);
  assert.equal(mentionedRecipients('@Dot oi', null), null);
  assert.equal(mentionedRecipients('@Dot oi', { ...roster, participants: [...roster.participants, { id: 'other', alias: 'dot', label: 'Other' }] }), null);
});
test('suggestions only appear in the leading address list', () => {
  assert.equal(mentionPrefix('@Dot @ch', 8), 'ch');
  assert.equal(mentionPrefix('Exemplo @ch', 11), null);
  assert.equal(mentionPrefix('@', 1), '');
});
