import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultAlias, directedRoute, mentionedRecipients, mentionPrefix, showsDirectedChat } from '../src/shell/directed-chat.ts';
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
test('a connection name becomes a valid default alias', () => {
  assert.equal(defaultAlias('Claude Code'), 'ClaudeCode');
  assert.equal(defaultAlias('Dot (ChatGPT)'), 'DotChatGPT');
  assert.equal(defaultAlias('Conexão 7'), 'Conexao7');
  assert.equal(defaultAlias('123'), '');
  assert.ok(/^[a-z][a-z0-9_-]{0,31}$/i.test(defaultAlias('x'.repeat(80))));
});
test('while directed chat is available, the route is the leading address list or the reply', () => {
  assert.deepEqual(directedRoute('@Dot oi', roster, { available: true, held: true, replying: false }), { directed: true, destinations: ['Dot'] });
  assert.deepEqual(directedRoute('@Claude oi', roster, { available: true, held: true, replying: false }), { directed: true, destinations: null });
  assert.deepEqual(directedRoute('oi', roster, { available: true, held: true, replying: true }), { directed: true, destinations: [] });
  assert.deepEqual(directedRoute('Diga oi para @Dot', roster, { available: true, held: true, replying: false }), { directed: false, destinations: [] });
});
test('losing directed chat in an open pane keeps an addressed draft or reply out of the ordinary Ask', () => {
  // The pane had the roster (held), then the role or the host took directed chat away.
  for (const [text, replying] of [['@Dot oi', false], ['@Dot, @ChatGPT oi', false], ['oi', true], ['@Desconhecido oi', false]] as const) {
    assert.deepEqual(directedRoute(text, roster, { available: false, held: true, replying }), { directed: true, destinations: null }, text);
  }
  assert.deepEqual(directedRoute('Diga oi para @Dot', roster, { available: false, held: true, replying: false }), { directed: false, destinations: [] });
});
test('a pane that never had directed chat keeps the ordinary Ask for any text', () => {
  for (const text of ['@Dot oi', 'oi', '@ alguém']) {
    assert.deepEqual(directedRoute(text, null, { available: false, held: false, replying: false }), { directed: false, destinations: [] }, text);
  }
});
test('directed history is shown only while directed chat is available and its roster is loaded', () => {
  assert.equal(showsDirectedChat(true, roster), true);
  assert.equal(showsDirectedChat(false, roster), false);
  assert.equal(showsDirectedChat(true, null), false);
});
