import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChatMention, defaultAlias, draftEnterAction, directedRoute, holdsDirectedDrafts, mentionedRecipients, mentionPrefix, nextMentionFocus, showsDirectedChat } from '../src/shell/directed-chat.ts';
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
test('one conversation: requests and directed messages by time, and the line under an own message names who has it', async () => {
  const { chatTimeline, excerpt, receiptLine, receiptNames, unreceivedIds } = await import('../src/shell/directed-chat.ts');
  const message = (id: string, sender_id: string, sent_at: string, receipts: Array<{ recipient_id: string; ack_at: string | null }>) =>
    ({ id, thread_id: 'a', reply_to: null, sender_id, text: id, sent_at, receipts });
  const mine = message('a', 'owner', '2026-01-01T10:02:00Z', [{ recipient_id: 'grant_a', ack_at: '2026-01-01T10:03:00Z' }, { recipient_id: 'grant_b', ack_at: null }, { recipient_id: 'gone', ack_at: null }]);
  const theirs = message('b', 'grant_a', '2026-01-01T10:04:00Z', [{ recipient_id: 'owner', ack_at: null }]);
  const seen = message('c', 'grant_b', '2026-01-01T10:00:00Z', [{ recipient_id: 'owner', ack_at: '2026-01-01T10:01:00Z' }]);
  assert.deepEqual(receiptNames(mine, roster), { got: ['Dot'], waiting: ['ChatGPT', 'Participante'] });
  assert.equal(receiptLine(mine, roster), 'Recebida por Dot · Aguardando ChatGPT, Participante');
  assert.equal(receiptLine(message('d', 'owner', '', []), roster), '');
  // Only what was sent to this participant and it has not marked: never its own message, never one already marked.
  assert.deepEqual(unreceivedIds([mine, theirs, seen], 'owner'), ['b']);
  const asks = [{ at: '2026-01-01T10:01:00Z', text: 'first' }, { at: 'not a time', text: 'undated' }, { at: '2026-01-01T10:05:00Z', text: 'last' }];
  const order = chatTimeline(asks, [seen, mine, theirs]).map((entry) => entry.kind === 'ask' ? entry.ask.text : entry.message.id);
  // An unreadable time stays right after the request before it.
  assert.deepEqual(order, ['c', 'first', 'undated', 'a', 'b', 'last']);
  assert.deepEqual(chatTimeline(asks, []).map((entry) => entry.kind === 'ask' && entry.index), [0, 1, 2]);
  assert.equal(excerpt('  uma\n linha   só '), 'uma linha só');
  assert.equal(excerpt('x'.repeat(80)).length, 60);
});

test('the conversation groups a run of messages and names its days', async () => {
  const { clockTime, continuesRun, dayKey, dayLabel } = await import('../src/shell/directed-chat.ts');
  const at = (minute: number, sender = 'a', reply: string | null = null) =>
    ({ id: 'm' + minute, thread_id: 't', reply_to: reply, sender_id: sender, text: 'x', sent_at: new Date(2026, 5, 1, 10, minute).toISOString(), receipts: [] });
  assert.equal(continuesRun(at(0), at(3)), true);
  assert.equal(continuesRun(at(0), at(6)), false, 'five minutes apart starts again');
  assert.equal(continuesRun(at(0), at(1, 'b')), false, 'another sender starts again');
  assert.equal(continuesRun(at(0), at(1, 'a', 'm0')), false, 'an answer keeps its header');
  assert.equal(continuesRun(undefined, at(1)), false);
  const now = new Date(2026, 5, 2, 9, 0);
  assert.equal(dayLabel(now.getTime(), now), 'Hoje');
  assert.equal(dayLabel(new Date(2026, 5, 1, 23, 0).getTime(), now), 'Ontem');
  assert.notEqual(dayKey(new Date(2026, 5, 1).getTime()), dayKey(now.getTime()));
  assert.match(clockTime(new Date(2026, 5, 1, 9, 5).getTime()), /^09:05$/);
});

test('a picture is drawn no larger than it is, and keeps its shape when it shrinks', async () => {
  const { fitWithin } = await import('../src/shell/chat-image.ts');
  assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(3200, 1600, 1600), { width: 1600, height: 800 });
  assert.deepEqual(fitWithin(10, 4000, 1600), { width: 4, height: 1600 });
  assert.deepEqual(fitWithin(0, 0, 1600), { width: 1, height: 1 });
});

test('a reaction names who chose it, the reader first as "Você"', async () => {
  const { reactionNames, QUICK_REACTIONS } = await import('../src/shell/directed-chat.ts');
  const roster = { self: 'me', participants: [{ id: 'me', alias: 'Ian', label: 'Ian' }, { id: 'c', alias: 'Claude', label: 'Claude' }] } as never;
  assert.equal(reactionNames(['me', 'c', 'gone'], roster), 'Você, Claude, Alguém');
  assert.equal(QUICK_REACTIONS.length, 6);
});

test('a message link names the message in the address and is read back from it', async () => {
  const { chatMessageLink, linkedChatMessage, pinnedMessages } = await import('../src/shell/directed-chat.ts');
  const link = chatMessageLink('https://site.example/a/art_1?x=1#slide-2', 'chatmsg_abc');
  assert.equal(link, 'https://site.example/a/art_1?x=1&chat=chatmsg_abc#slide-2');
  assert.equal(linkedChatMessage(link), 'chatmsg_abc');
  assert.equal(chatMessageLink(link, 'chatmsg_def'), 'https://site.example/a/art_1?x=1&chat=chatmsg_def#slide-2');
  assert.equal(linkedChatMessage('https://site.example/a/art_1'), null);
  assert.equal(linkedChatMessage('https://site.example/a/art_1?chat=%3Cscript%3E'), null);
  const m = (id: string, extra: object) => ({ id, text: id, ...extra }) as never;
  assert.deepEqual(pinnedMessages([m('a', { pinned_at: '2026-01-01' }), m('b', {}), m('c', { pinned_at: '2026-01-02' }), m('d', { pinned_at: '2026-01-03', deleted_at: 'x' })]).map((x) => x.id), ['c', 'a']);
});

test('one emoji is told from text', async () => {
  const { oneEmoji } = await import('../src/shell/directed-chat.ts');
  assert.equal(oneEmoji(' 🚀 '), '🚀');
  assert.equal(oneEmoji('🇧🇷'), '🇧🇷');
  for (const no of ['', 'a', '🚀 ok', '+', '1']) assert.equal(oneEmoji(no), null);
});

test('replyPreview shows Mensagem apagada for deleted messages and Imagem for image-only messages', async () => {
  const { replyPreview } = await import('../src/shell/directed-chat.ts');
  assert.equal(replyPreview({ text: '', deleted_at: '2026-01-01T00:00:00.000Z' }), 'Mensagem apagada');
  assert.equal(replyPreview({ text: 'old', deleted_at: '2026-01-01T00:00:00.000Z' }), 'Mensagem apagada');
  assert.equal(replyPreview({ text: '' }), 'Imagem');
  assert.equal(replyPreview({ text: 'Olá mundo' }), 'Olá mundo');
});

test('chatRequest passes artifact id in the query string for upload_image', async () => {
  const { chatRequest } = await import('../src/shell/directed-chat.ts');
  const seen: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await chatRequest('art_test 1', 'upload_image', { data: 'abc' });
    await chatRequest('art_test 1', 'participants');
  } finally {
    globalThis.fetch = orig;
  }
  assert.deepEqual(seen, [
    '/api/open-artifacts.artifacts.chat?upload=image&id=art_test%201',
    '/api/open-artifacts.artifacts.chat',
  ]);
});
test('Enter in the draft: a held key never picks a second time or sends, a new press does', () => {
  const press = { key: 'Enter', shiftKey: false, repeat: false, composing: false };
  assert.equal(draftEnterAction(press, true), 'pick');
  assert.equal(draftEnterAction(press, false), 'send');
  // The key still down after it picked a mention: the list is closed now, and the same gesture must not send.
  for (const suggesting of [true, false]) assert.equal(draftEnterAction({ ...press, repeat: true }, suggesting), 'ignore');
  // Shift+Enter is a line break and a composing Enter belongs to the IME: both are left to the field, held or not.
  for (const repeat of [true, false]) {
    assert.equal(draftEnterAction({ ...press, shiftKey: true, repeat }, false), null);
    assert.equal(draftEnterAction({ ...press, composing: true, repeat }, true), null);
  }
  assert.equal(draftEnterAction({ ...press, key: 'a' }, true), null);
});
