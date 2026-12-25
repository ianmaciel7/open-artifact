import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChatMention, defaultAlias, directedRoute, holdsDirectedDrafts, mentionedRecipients, mentionPrefix, nextMentionFocus, showsDirectedChat } from '../src/shell/directed-chat.ts';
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
test('suggestions follow the address list the way delivery reads it: punctuation and line breaks', () => {
  for (const text of ['@Dot, @ch', '@Dot\n@ch', '@Dot,\r\n@ChatGPT;\n\n@ch', '\n@Dot: @ch']) assert.equal(mentionPrefix(text, text.length), 'ch', text);
  for (const text of ['Exemplo @ch', 'Oi, @ch', '@Dot,@ch', '@Dot oi\n@ch']) assert.equal(mentionPrefix(text, text.length), null, text);
});
test('arrows move through the suggestions, and up from the first one returns to the field', () => {
  assert.equal(nextMentionFocus('ArrowDown', 0, 3), 1);
  assert.equal(nextMentionFocus('ArrowUp', 0, 3), -1);
  assert.equal(nextMentionFocus('ArrowDown', 2, 3), 2);
  assert.equal(nextMentionFocus('ArrowUp', 2, 3), 1);
  assert.equal(nextMentionFocus('ArrowDown', 0, 1), 0);
  assert.equal(nextMentionFocus('ArrowUp', 0, 1), -1);
  for (const key of ['Enter', 'Escape', 'Tab', ' ']) assert.equal(nextMentionFocus(key, 0, 3), null, key);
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
// QA, #110: AskPane only held a draft once `participants` answered, so a role lost while the roster was still loading,
// or after it was refused, turned `@Claude oi` into an ordinary Ask. The hold starts when directed chat is offered.
test('a role lost before the roster answers, or after it was refused, keeps an addressed draft out of the Ask', () => {
  const route = (text: string, offeredFor: string | null, available: boolean, replying = false) =>
    directedRoute(text, null, { available, held: holdsDirectedDrafts(offeredFor, 'art_a', available), replying });
  // Directed chat offered for art_a, roster still loading (or refused): the draft is blocked, not sent anywhere.
  assert.deepEqual(route('@Claude oi', null, true), { directed: true, destinations: null });
  // The pane recorded the offer for art_a; then the role went away before the roster answered.
  assert.equal(holdsDirectedDrafts('art_a', 'art_a', false), true);
  assert.deepEqual(route('@Claude oi', 'art_a', false), { directed: true, destinations: null });
  assert.deepEqual(route('oi', 'art_a', false, true), { directed: true, destinations: null }, 'a reply in progress');
  // Removing the leading @ is the deliberate way back to the ordinary Ask.
  assert.deepEqual(route('oi', 'art_a', false), { directed: false, destinations: [] });
  assert.deepEqual(route('Diga oi para @Claude', 'art_a', false), { directed: false, destinations: [] });
});
test('the hold is per artifact, and a pane that was never offered directed chat holds nothing', () => {
  assert.equal(holdsDirectedDrafts(null, 'art_a', false), false);
  assert.equal(holdsDirectedDrafts('art_b', 'art_a', false), false);
  assert.equal(holdsDirectedDrafts(null, 'art_a', true), true);
  assert.deepEqual(directedRoute('@Claude oi', null, { available: false, held: holdsDirectedDrafts('art_b', 'art_a', false), replying: false }),
    { directed: false, destinations: [] });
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

test('a mention pick replaces the whole alias around the caret, preserving punctuation and message text', () => {
  for (const [marked, expected, caret] of [
    ['@Do|', '@Dot ', 5],
    ['@ChatGPT @Do|', '@ChatGPT @Dot ', 14],
    ['@Do|t oi', '@Dot oi', 5],
    ['@D|ot, oi', '@Dot, oi', 6],
    ['@|Dot  oi', '@Dot  oi', 5],
    ['@Do|t', '@Dot ', 5],
    ['@ChatGPT; @D|ot!\nOi', '@ChatGPT; @Dot!\nOi', 16],
    ['@D|ot, @ChatGPT oi', '@Dot, @ChatGPT oi', 6],
    ['@Do|t.', '@Dot.', 5],
  ] as const) {
    const i = marked.indexOf('|');
    assert.deepEqual(applyChatMention(marked.replace('|', ''), i, 'Dot'), { text: expected, caret }, marked);
  }
});
test('a mention pick refuses a stale caret, invalid alias or malformed adjacent address', () => {
  for (const [text, caret, alias] of [
    ['oi @Do', 6, 'Dot'],
    ['@Do', -1, 'Dot'],
    ['@Do', 4, 'Dot'],
    ['@Do', 3, '@Dot'],
    ['@Dot@ChatGPT oi', 3, 'Dot'],
    ['@Dot,ChatGPT oi', 3, 'Dot'],
  ] as const) assert.equal(applyChatMention(text, caret, alias), null, text);
});
