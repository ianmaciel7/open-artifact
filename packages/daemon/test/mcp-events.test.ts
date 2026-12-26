/**
 * Feedback as MCP events (`mcp-events.ts`) over a real inbox: an open stream takes feedback as it comes (told as taken,
 * so the ledger and the pages hear it); without one it waits as before; an open wait still comes first; the end of a
 * long action never goes this way. A poll or a stream first sends again what the log holds after the cursor, then takes
 * what waited, so a session that comes back has it, with the same `eventId` each time; another session never does.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artifactUrl, taskMessage, wakeMessage, type InboxMessage, type SessionRef, type WakeRequestItem, type WakeThread } from '@openartifactsai/protocol';
import { Inbox } from '../src/inbox.ts';
import { EventLog } from '../src/mcp-event-log.ts';
import { FEEDBACK_EVENT, McpEventsHub, feedbackEventId, isFeedback, type EventSink } from '../src/mcp-events.ts';
import { sessionKeyOf } from '../src/store.ts';

let n = 0;
const session = (name: string): SessionRef => ({ harness: 'mcp', session: `${name}-${++n}`, workspace: '/w' });
const artifact = { id: 'art_events', title: 'Quarterly review', root: '/w/deck' };

/** A wake as the router queues it: a comment thread, or a request. */
function feedback(item: { thread: WakeThread } | { request: WakeRequestItem }, at = new Date().toISOString()): InboxMessage {
  const rendered = wakeMessage(artifact, 'thread' in item ? [item.thread] : [], 'request' in item ? [item.request] : [], { viewUrl: 'http://127.0.0.1/a/art_events' });
  return { kind: 'wake', artifact: artifactUrl(artifact.id), artifactId: artifact.id, text: rendered.text, source: rendered.source, at };
}
const comment = (text: string, where = 'Slide 3 of 5'): InboxMessage => feedback({ thread: { id: `t_${++n}`, where, messages: [{ from: 'user', text }] } });
const ask = (text: string): InboxMessage => feedback({ request: { id: `ask_${++n}`, text, userText: text } });
const task = (): InboxMessage => {
  const rendered = taskMessage(artifact, { task: 'tk', action: 'export', result: { ok: true } }, { viewUrl: 'http://x' });
  return { kind: 'wake', artifactId: artifact.id, text: rendered.text, source: rendered.source, at: new Date().toISOString() };
};

/** A hub over a real inbox, with what the inbox reports and what each stream was sent. */
function setup(options: { heartbeat?: { minMs: number; maxMs: number; defaultMs: number }; owner?: SessionRef; limits?: { entries: number; ageMs: number } } = {}) {
  const reports: Array<[string, string, number]> = [];
  const inbox = new Inbox({
    queued: (key, messages) => reports.push(['queued', key, messages.length]),
    taken: (key, messages) => reports.push(['taken', key, messages.length]),
    returned: (key, messages) => reports.push(['returned', key, messages.length]),
  });
  const dir = tempDir('open-artifacts-mcp-events-');
  const log = new EventLog({ dir: () => dir, ...(options.limits ? { limits: options.limits } : {}) });
  const hub = new McpEventsHub({ inbox, log, ownerOf: () => options.owner ?? null, ...(options.heartbeat ? { heartbeat: options.heartbeat } : {}) });
  return { inbox, hub, reports };
}

function sink(): EventSink & { frames: Array<Record<string, any>>; ended: boolean; open: boolean } {
  const out = {
    frames: [] as Array<Record<string, any>>,
    ended: false,
    open: true,
    send(frame: Record<string, unknown>) {
      if (!out.open) return false;
      out.frames.push(frame);
      return true;
    },
    end() {
      out.ended = true;
    },
  };
  return out;
}
const events = (frames: Array<Record<string, any>>) => frames.filter((f) => f.method === 'notifications/events/event').map((f) => f.params);
const request = (cursor: string | null = null, extra: Record<string, unknown> = {}) => ({ name: FEEDBACK_EVENT, arguments: {}, cursor, ...extra });

test('an open stream takes feedback as it comes: logged, told as taken, sent with a cursor; nothing waits', () => {
  const { inbox, hub, reports } = setup();
  const me = session('a');
  const key = sessionKeyOf(me)!;
  const s = sink();
  const close = hub.stream({ ref: me }, 11, request(), s);
  const active = s.frames[0]!;
  assert.equal(active.method, 'notifications/events/active');
  assert.equal(active.params.truncated, false);
  assert.equal(active.params.heartbeatMs, 30_000);
  assert.deepEqual(active.params._meta, { 'io.modelcontextprotocol/subscriptionId': 11 });

  const message = comment('Make the title bigger');
  assert.deepEqual(inbox.append(key, message), { taken: true, by: 'listener' });
  assert.equal(inbox.count(key), 0, 'nothing waits');
  assert.deepEqual(reports, [['taken', key, 1]]);
  const [sent] = events(s.frames);
  assert.equal(sent.eventId, feedbackEventId(message));
  assert.equal(sent.name, 'artifact.feedback');
  assert.equal(sent.timestamp, message.at);
  assert.equal(sent.data.reason, 'comment');
  assert.equal(sent.data.threads[0].where, 'Slide 3 of 5');
  assert.equal(sent.data.text, message.text);
  assert.deepEqual(sent.data.session, me, 'no owner known: the subscriber');
  assert.notEqual(sent.cursor, active.params.cursor);
  assert.deepEqual(sent._meta, { 'io.modelcontextprotocol/subscriptionId': 11 });

  // The end of a long action is not feedback: it waits, for the session's next call.
  assert.deepEqual(inbox.append(key, task()), { taken: false });
  assert.equal(inbox.count(key), 1);
  assert.equal(events(s.frames).length, 1);

  // Closed: what comes waits again.
  close();
  assert.equal(hub.open(key), 0);
  assert.deepEqual(inbox.append(key, ask('Shorter')), { taken: false });
  assert.equal(inbox.count(key), 2);
});

test('an open wait comes first; a stream of another session takes nothing; every stream of the key gets each event', async () => {
  const { inbox, hub } = setup();
  const me = session('a');
  const other = session('b');
  const key = sessionKeyOf(me)!;
  const mine = [sink(), sink()];
  const theirs = sink();
  mine.forEach((s, i) => hub.stream({ ref: me }, i, request(), s));
  hub.stream({ ref: other }, 9, request(), theirs);
  const waited = inbox.wait(key, 5000);
  assert.deepEqual(inbox.append(key, comment('first')), { taken: true });
  assert.equal((await waited).length, 1);
  assert.equal(events(mine[0]!.frames).length, 0, 'the wait had it');
  inbox.append(key, comment('second'));
  assert.deepEqual(events(mine[0]!.frames).map((e) => e.eventId), events(mine[1]!.frames).map((e) => e.eventId));
  assert.equal(events(mine[0]!.frames).length, 1);
  assert.equal(events(theirs.frames).length, 0, 'the other session gets nothing of it');
  // Put back by an adapter that could not hand it over: the stream takes it then.
  const back = comment('given back');
  inbox.giveBack(key, [back, task()]);
  assert.equal(events(mine[0]!.frames).at(-1)!.eventId, feedbackEventId(back));
  assert.equal(inbox.count(key), 1, 'the task waits');
});

test('the acceptance scenario: away, the feedback waits; back with no cursor it is taken; an earlier cursor sends the same eventId again', () => {
  const { inbox, hub } = setup();
  const a = session('a');
  const b = session('b');
  const keyA = sessionKeyOf(a)!;
  const bStream = sink();
  hub.stream({ ref: b }, 1, request(), bStream);
  const message = comment('Slide 3: swap the chart', 'Slide 3 of 5');
  inbox.append(keyA, message);
  assert.equal(inbox.count(keyA), 1, 'A is away: it waits');
  assert.deepEqual(hub.poll(b, request()).events, []);
  assert.equal(events(bStream.frames).length, 0);

  // A polls from now: nothing of the past, a cursor, and "more" at once: what was waiting.
  const first = hub.poll(a, request());
  assert.deepEqual(first.events, []);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextPollMs, 3000);
  assert.equal(inbox.count(keyA), 1, 'a poll from now takes nothing: a client that never comes back has lost nothing');
  assert.deepEqual(hub.poll(a, request()).cursor, first.cursor, 'and from now again answers the same');
  const second = hub.poll(a, request(first.cursor));
  assert.equal(inbox.count(keyA), 0, 'taken from the inbox by the poll that answers it');
  assert.equal(second.events.length, 1);
  assert.equal(second.events[0]!.eventId, feedbackEventId(message));
  assert.equal(second.events[0]!.cursor, undefined, 'a poll carries one cursor for the batch');
  assert.equal(second.hasMore, false);
  // The same cursor again (the answer was lost): the same event, the same eventId.
  assert.deepEqual(hub.poll(a, request(first.cursor)).events.map((e) => e.eventId), [feedbackEventId(message)]);
  assert.deepEqual(hub.poll(a, request(second.cursor)).events, []);
  // A stream from the earlier cursor replays it too, and from now does not.
  const replay = sink();
  hub.stream({ ref: a }, 2, request(first.cursor), replay);
  assert.deepEqual(events(replay.frames).map((e) => e.eventId), [feedbackEventId(message)]);
  const fresh = sink();
  hub.stream({ ref: a }, 3, request(), fresh);
  assert.deepEqual(events(fresh.frames), []);
  assert.equal(events(bStream.frames).length, 0, 'B never had it');
});

test('a stream that opens takes what waited, after what the log holds past its cursor; maxEvents, maxAgeMs and bad cursors', async () => {
  const { inbox, hub } = setup();
  const a = session('a');
  const key = sessionKeyOf(a)!;
  const start = hub.poll(a, request()).cursor;
  const old = feedback({ request: { id: 'ask_old', text: 'old one' } }, new Date(Date.now() - 3_600_000).toISOString());
  inbox.append(key, comment('one'));
  inbox.append(key, old);
  inbox.append(key, comment('two'));
  // maxAgeMs: the old one stays in the inbox for the session's other ways.
  const s = sink();
  hub.stream({ ref: a }, 5, request(start, { maxAgeMs: 60_000 }), s);
  assert.equal(events(s.frames).length, 2);
  assert.deepEqual(inbox.peek(key).map((m) => m.source?.requests[0]?.id), ['ask_old']);
  // maxEvents: a partial batch and hasMore.
  const young = { maxAgeMs: 60_000 };
  const page = hub.poll(a, request(start, { maxEvents: 1, ...young }));
  assert.equal(page.events.length, 1);
  assert.equal(page.hasMore, true);
  const rest = hub.poll(a, request(page.cursor, young));
  assert.equal(rest.events.length, 1);
  assert.equal(rest.hasMore, false);
  // A cursor that is not this log's: from the oldest kept, truncated.
  const bad = hub.poll(a, request('000000000000:1', young));
  assert.equal(bad.truncated, true);
  assert.equal(bad.events.length, 2);
  const garbage = sink();
  hub.stream({ ref: a }, 6, request('nonsense', young), garbage);
  assert.equal(garbage.frames[0]!.params.truncated, true);
  // A poll with maxAgeMs that leaves out logged entries says so. Let the clock move first: entries logged in the same
  // millisecond are not older than maxAgeMs 0, and fast runners log and poll within one.
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(hub.poll(a, request(start, { maxAgeMs: 0 })).truncated, true);
});

test('no session and no folder is Forbidden, before anything is sent', () => {
  const { hub } = setup();
  const s = sink();
  assert.throws(() => hub.stream({ ref: { harness: 'mcp', session: null, workspace: null } }, 1, request(), s), (e: { code: number }) => e.code === -32024);
  assert.equal(s.frames.length, 0);
  assert.throws(() => hub.poll({ harness: 'mcp', session: null, workspace: null }, request()), (e: { code: number }) => e.code === -32024);
});

test('heartbeats carry the position; a stream that cannot be written closes; closeAll sends the final result', async () => {
  const { inbox, hub } = setup({ heartbeat: { minMs: 20, maxMs: 1000, defaultMs: 30 } });
  const a = session('a');
  const key = sessionKeyOf(a)!;
  const s = sink();
  hub.stream({ ref: a }, 'h', request(null, { heartbeatMs: 1 }), s);
  assert.equal(s.frames[0]!.params.heartbeatMs, 20, 'clamped to the bounds');
  const beat = await until(() => s.frames.find((f) => f.method === 'notifications/events/heartbeat'), 2000);
  assert.equal(beat.params.cursor, s.frames[0]!.params.cursor);
  s.open = false;
  await until(() => hub.open(key) === 0, 2000);
  assert.deepEqual(inbox.append(key, comment('after')), { taken: false }, 'a closed stream takes nothing');
  const t = sink();
  hub.stream({ ref: a }, 'z', request(), t);
  hub.closeAll();
  assert.deepEqual(t.frames.at(-1), { jsonrpc: '2.0', id: 'z', result: { resultType: 'complete', _meta: { 'io.modelcontextprotocol/subscriptionId': 'z' } } });
  assert.equal(t.ended, true);
  assert.equal(hub.open(), 0);
});

test('a stream whose session was not named moves to the session found later, and takes what waits there', async () => {
  const { inbox, hub } = setup({ heartbeat: { minMs: 20, maxMs: 1000, defaultMs: 20 } });
  const folder: SessionRef = { harness: 'mcp', session: null, workspace: `/w/${++n}` };
  const found = session('found');
  let now: SessionRef = folder;
  const s = sink();
  hub.stream({ ref: folder, again: () => now }, 1, request(), s);
  inbox.append(sessionKeyOf(found)!, ask('waiting for the named session'));
  now = found;
  await until(() => events(s.frames).length === 1, 2000);
  assert.equal(s.frames.filter((f) => f.method === 'notifications/events/active').length, 2, 'told where it stands in the new log');
  assert.equal(hub.open(sessionKeyOf(folder)!), 0);
  assert.equal(hub.open(sessionKeyOf(found)!), 1);
  hub.closeAll();
});

test('a stream that has a session stays with it, whatever a later lookup finds', async () => {
  const { inbox, hub } = setup({ heartbeat: { minMs: 20, maxMs: 1000, defaultMs: 20 } });
  const mine = session('mine');
  const other = session('other');
  const s = sink();
  // A lookup that guessed this session (the most recent of its folder) guesses another one later.
  hub.stream({ ref: mine, again: () => other }, 1, request(), s);
  inbox.append(sessionKeyOf(other)!, ask('for the other session'));
  await until(() => s.frames.filter((f) => f.method === 'notifications/events/heartbeat').length >= 2, 2000);
  assert.equal(events(s.frames).length, 0, "the other session's feedback is not taken");
  assert.equal(inbox.count(sessionKeyOf(other)!), 1);
  assert.equal(hub.open(sessionKeyOf(mine)!), 1);
  assert.equal(s.frames.filter((f) => f.method === 'notifications/events/active').length, 1);
  hub.closeAll();
});

test('what decides an eventId, and what counts as feedback', () => {
  const message = comment('same');
  const moved = { ...message, text: `[Open Artifacts] moved\n\n${message.text}` };
  assert.equal(feedbackEventId(moved), feedbackEventId(message), 'a message that moved inboxes keeps its id');
  assert.notEqual(feedbackEventId({ ...message, at: new Date(Date.parse(message.at) + 1).toISOString() }), feedbackEventId(message));
  assert.match(feedbackEventId(message), /^fb_[0-9a-f]{24}$/);
  assert.equal(isFeedback(message), true);
  assert.equal(isFeedback(ask('x')), true);
  assert.equal(isFeedback(task()), false);
  assert.equal(isFeedback({ kind: 'notice', text: 'x', at: '' }), false);
});

test('feedback put back with an `at` that is no time is still sent from the log on a later poll', () => {
  const { inbox, hub } = setup();
  const me = session('a');
  const key = sessionKeyOf(me)!;
  const { cursor } = hub.poll(me, request());
  const messages = [comment('One'), comment('Two')].map((message) => ({ ...message, at: 'soon' }));
  for (const message of messages) inbox.append(key, message);
  const first = hub.poll(me, request(cursor, { maxEvents: 1 }));
  assert.deepEqual(first.events.map((e) => e.eventId), [feedbackEventId(messages[0]!)]);
  assert.equal(first.hasMore, true);
  assert.equal(inbox.count(key), 1, 'the second stays pending until its page');
  const second = hub.poll(me, request(first.cursor));
  assert.deepEqual(second.events.map((e) => e.eventId), [feedbackEventId(messages[1]!)]);
  assert.ok(Number.isFinite(Date.parse(second.events[0]!.timestamp)));
  assert.deepEqual(hub.poll(me, request(cursor)).events, [...first.events, ...second.events], 'the same again from the first cursor');
});

test('polls a burst larger than retention without taking events before their page', () => {
  const { inbox, hub } = setup({ limits: { entries: 5, ageMs: 60_000 } });
  const me = session('burst');
  const key = sessionKeyOf(me)!;
  const messages = Array.from({ length: 12 }, (_, i) => comment(`burst ${i}`));
  for (const message of messages) inbox.append(key, message);
  let page = hub.poll(me, request());
  const got: string[] = [];
  for (let i = 0; i < 6; i++) {
    assert.equal(page.hasMore, true);
    page = hub.poll(me, request(page.cursor, { maxEvents: 2 }));
    assert.equal(page.truncated, false);
    got.push(...page.events.map((e) => e.eventId));
    assert.equal(inbox.count(key), 12 - (i + 1) * 2);
  }
  assert.equal(page.hasMore, false);
  assert.deepEqual(got, messages.map(feedbackEventId));
});

test('a zero-size poll leaves feedback waiting, and replay fills the page first', () => {
  const { inbox, hub } = setup();
  const me = session('zero');
  const key = sessionKeyOf(me)!;
  const start = hub.poll(me, request()).cursor;
  const one = comment('one');
  const two = comment('two');
  inbox.append(key, one);
  const zero = hub.poll(me, request(start, { maxEvents: 0 }));
  assert.deepEqual(zero.events, []);
  assert.equal(zero.cursor, start);
  assert.equal(zero.hasMore, true);
  assert.equal(inbox.count(key), 1);
  const first = hub.poll(me, request(start, { maxEvents: 1 }));
  assert.deepEqual(first.events.map((e) => e.eventId), [feedbackEventId(one)]);
  inbox.append(key, two);
  const replay = hub.poll(me, request(start, { maxEvents: 1 }));
  assert.deepEqual(replay.events, first.events);
  assert.equal(replay.hasMore, true);
  assert.equal(inbox.count(key), 1);
  const second = hub.poll(me, request(replay.cursor, { maxEvents: 1 }));
  assert.deepEqual(second.events.map((e) => e.eventId), [feedbackEventId(two)]);
  assert.equal(second.hasMore, false);
  assert.equal(inbox.count(key), 0);
});
