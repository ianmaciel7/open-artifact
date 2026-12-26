/**
 * When persisting feedback to the event log fails in `McpEventsHub.hear`, affected streams are terminated with a generic
 * error so the client reconnects from its last cursor, the message stays pending in the inbox, and other sessions'
 * streams remain open and unaffected.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  artifactUrl,
  wakeMessage,
  type InboxMessage,
  type SessionRef,
  type WakeThread,
} from '@openartifactsai/protocol';
import { Inbox } from '../src/inbox.ts';
import { EventLog } from '../src/mcp-event-log.ts';
import { FEEDBACK_EVENT, McpEventsHub, feedbackEventId, type EventSink } from '../src/mcp-events.ts';
import { sessionKeyOf } from '../src/store.ts';

let n = 0;
const session = (name: string): SessionRef => ({ harness: 'mcp', session: `${name}-${++n}`, workspace: '/w' });
const artifact = { id: 'art_write_fail', title: 'Write failure fixture', root: '/w/deck' };

function comment(text: string, where = 'Slide 1 of 3'): InboxMessage {
  const thread: WakeThread = { id: `t_${++n}`, where, messages: [{ from: 'user', text }] };
  const rendered = wakeMessage(artifact, [thread], [], { viewUrl: 'http://127.0.0.1/a/art_write_fail' });
  return {
    kind: 'wake',
    artifact: artifactUrl(artifact.id),
    artifactId: artifact.id,
    text: rendered.text,
    source: rendered.source,
    at: new Date().toISOString(),
  };
}

function setup(options: { logLine?: (line: string) => void } = {}) {
  const inbox = new Inbox();
  const dir = tempDir('open-artifacts-mcp-events-write-fail-');
  const log = new EventLog({ dir: () => dir });
  const hub = new McpEventsHub({
    inbox,
    log,
    ownerOf: () => null,
    ...(options.logLine ? { logLine: options.logLine } : {}),
  });
  return { inbox, log, hub };
}

function sink(options: {
  throwOnSend?: (frame: Record<string, unknown>) => boolean;
  onSend?: (frame: Record<string, unknown>) => void;
  throwOnEnd?: boolean;
} = {}): EventSink & {
  frames: Array<Record<string, any>>;
  ended: boolean;
  endCalls: number;
} {
  const out = {
    frames: [] as Array<Record<string, any>>,
    ended: false,
    endCalls: 0,
    send(frame: Record<string, unknown>) {
      options.onSend?.(frame);
      if (options.throwOnSend?.(frame)) throw new Error('sink send failure');
      out.frames.push(frame);
      return true;
    },
    end() {
      out.endCalls++;
      if (options.throwOnEnd) throw new Error('sink end failure');
      out.ended = true;
    },
  };
  return out;
}

const request = (cursor: string | null = null) => ({ name: FEEDBACK_EVENT, arguments: {}, cursor });
const events = (frames: Array<Record<string, any>>) => frames.filter((f) => f.method === 'notifications/events/event').map((f) => f.params);
const terminations = (frames: Array<Record<string, any>>) => frames.filter((f) => f.method === 'notifications/events/terminated').map((f) => f.params);

test('write failure before logging terminates only the affected stream and keeps the message pending', () => {
  const { inbox, log, hub } = setup();
  const affected = session('affected');
  const other = session('other');
  const key = sessionKeyOf(affected)!;
  const otherKey = sessionKeyOf(other)!;

  const affectedSink = sink();
  const otherSink = sink();
  hub.stream({ ref: affected }, 1, request(), affectedSink);
  hub.stream({ ref: other }, 2, request(), otherSink);

  const originalAppend = log.append.bind(log);
  const rawDetail = 'EIO /private/disk/path';
  log.append = (targetKey, entries) => {
    if (targetKey === key) throw Object.assign(new Error(rawDetail), { code: 'EIO' });
    return originalAppend(targetKey, entries);
  };

  try {
    const msg = comment('Keep me pending');
    assert.deepEqual(inbox.append(key, msg), { taken: false });
    assert.equal(inbox.peek(key).length, 1);
    assert.equal(feedbackEventId(inbox.peek(key)[0]!), feedbackEventId(msg));

    const [terminated] = terminations(affectedSink.frames);
    assert.ok(terminated, 'expected notifications/events/terminated frame');
    assert.equal(terminated.error.code, -32603);
    assert.equal(terminated.error.message, 'Event log write failed; reconnect from your last cursor.');
    assert.ok(!JSON.stringify(terminated).includes(rawDetail), 'must not leak raw error details');
    assert.deepEqual(terminated._meta, { 'io.modelcontextprotocol/subscriptionId': 1 });
    assert.equal(affectedSink.ended, true);
    assert.equal(events(affectedSink.frames).length, 0);
    assert.equal(hub.open(key), 0);

    // Another session's stream stays open and still receives live feedback.
    assert.equal(hub.open(otherKey), 1);
    assert.equal(otherSink.ended, false);
    assert.equal(terminations(otherSink.frames).length, 0);
    const otherMsg = comment('Deliver to unaffected session');
    assert.deepEqual(inbox.append(otherKey, otherMsg), { taken: true, by: 'listener' });
    assert.equal(inbox.count(otherKey), 0);
    assert.deepEqual(events(otherSink.frames).map((e) => e.eventId), [feedbackEventId(otherMsg)]);
  } finally {
    log.append = originalAppend;
    hub.closeAll();
  }
});

test('reconnecting from lastCursor after storage recovers delivers the preserved pending message and drains inbox', () => {
  const { inbox, log, hub } = setup();
  const me = session('recover');
  const key = sessionKeyOf(me)!;

  const firstSink = sink();
  hub.stream({ ref: me }, 10, request(), firstSink);
  const lastCursor = firstSink.frames[0]!.params.cursor as string;

  const originalAppend = log.append.bind(log);
  log.append = (targetKey, entries) => {
    if (targetKey === key) throw new Error('temporary ENOSPC');
    return originalAppend(targetKey, entries);
  };

  const msg = comment('Recover me after write failure');
  assert.deepEqual(inbox.append(key, msg), { taken: false });
  assert.equal(hub.open(key), 0);
  assert.equal(terminations(firstSink.frames).length, 1);

  // Storage recovers.
  log.append = originalAppend;
  const reconnected = sink();
  hub.stream({ ref: me }, 11, request(lastCursor), reconnected);
  try {
    assert.deepEqual(events(reconnected.frames).map((e) => e.eventId), [feedbackEventId(msg)]);
    assert.equal(inbox.count(key), 0);
  } finally {
    hub.closeAll();
  }
});

test('partial failure after writing to the log terminates stream, keeps inbox pending, and deduplicates on reconnect', () => {
  const { inbox, log, hub } = setup();
  const me = session('partial');
  const key = sessionKeyOf(me)!;

  const firstSink = sink();
  hub.stream({ ref: me }, 20, request(), firstSink);
  const lastCursor = firstSink.frames[0]!.params.cursor as string;

  const originalAppend = log.append.bind(log);
  log.append = (targetKey, entries) => {
    if (targetKey === key) {
      originalAppend(targetKey, entries);
      throw Object.assign(new Error('post-write failure /internal/log'), { code: 'EIO' });
    }
    return originalAppend(targetKey, entries);
  };

  const msg = comment('Written before throw');
  assert.deepEqual(inbox.append(key, msg), { taken: false });
  assert.equal(log.state(key).entries.length, 1, 'entry was written before append threw');
  assert.equal(inbox.peek(key).length, 1, 'message remained pending in inbox');
  assert.equal(hub.open(key), 0);
  const [terminated] = terminations(firstSink.frames);
  assert.ok(terminated);
  assert.equal(terminated.error.code, -32603);
  assert.equal(terminated.error.message, 'Event log write failed; reconnect from your last cursor.');
  assert.equal(firstSink.ended, true);

  // Restore storage and reconnect from lastCursor: event is delivered once with exact eventId and inbox is drained.
  log.append = originalAppend;
  const reconnected = sink();
  hub.stream({ ref: me }, 21, request(lastCursor), reconnected);
  try {
    assert.deepEqual(events(reconnected.frames).map((e) => e.eventId), [feedbackEventId(msg)]);
    assert.equal(inbox.count(key), 0);
  } finally {
    hub.closeAll();
  }
});

test('multiple streams on the same session key all terminate cleanly even if one sink throws', () => {
  const { inbox, log, hub } = setup();
  const me = session('multi');
  const other = session('other-multi');
  const key = sessionKeyOf(me)!;
  const otherKey = sessionKeyOf(other)!;

  const failingSink = sink({
    throwOnSend: (frame) => frame.method === 'notifications/events/terminated',
    throwOnEnd: true,
  });
  const s2 = sink();
  const s3 = sink();
  const otherSink = sink();

  hub.stream({ ref: me }, 31, request(), failingSink);
  hub.stream({ ref: me }, 32, request(), s2);
  hub.stream({ ref: me }, 33, request(), s3);
  hub.stream({ ref: other }, 34, request(), otherSink);
  assert.equal(hub.open(key), 3);

  const originalAppend = log.append.bind(log);
  log.append = (targetKey, entries) => {
    if (targetKey === key) throw new Error('boom');
    return originalAppend(targetKey, entries);
  };

  try {
    const msg = comment('Fail all three streams');
    assert.deepEqual(inbox.append(key, msg), { taken: false });
    assert.equal(inbox.count(key), 1);
    assert.equal(hub.open(key), 0);
    assert.equal(failingSink.endCalls, 1);

    for (const [id, s] of [[32, s2], [33, s3]] as const) {
      const [terminated] = terminations(s.frames);
      assert.ok(terminated, `stream ${id} should receive terminated`);
      assert.equal(terminated.error.code, -32603);
      assert.equal(terminated.error.message, 'Event log write failed; reconnect from your last cursor.');
      assert.deepEqual(terminated._meta, { 'io.modelcontextprotocol/subscriptionId': id });
      assert.equal(s.ended, true);
      assert.equal(s.endCalls, 1);
    }

    assert.equal(hub.open(otherKey), 1);
    assert.equal(otherSink.ended, false);
  } finally {
    log.append = originalAppend;
    hub.closeAll();
  }
});

test('synchronous reentrancy inside sink.send during termination does not re-enter hear on dying streams', () => {
  const { inbox, log, hub } = setup();
  const me = session('reentrant');
  const key = sessionKeyOf(me)!;

  const reentrantMsg = comment('Sent synchronously during termination');
  let reentrantAttempted = false;
  let reentrantResult: { taken: boolean; by?: 'listener' } | undefined;
  let openDuringTerminate: number | undefined;

  const s1 = sink({
    onSend(frame) {
      if (frame.method === 'notifications/events/terminated' && !reentrantAttempted) {
        reentrantAttempted = true;
        openDuringTerminate = hub.open(key);
        reentrantResult = inbox.append(key, reentrantMsg);
      }
    },
  });
  const s2 = sink();
  hub.stream({ ref: me }, 41, request(), s1);
  hub.stream({ ref: me }, 42, request(), s2);
  const lastCursor = s1.frames[0]!.params.cursor as string;

  let appendCalls = 0;
  const originalAppend = log.append.bind(log);
  log.append = (targetKey, entries) => {
    if (targetKey === key) {
      appendCalls++;
      throw new Error('EIO disk full');
    }
    return originalAppend(targetKey, entries);
  };

  const firstMsg = comment('Triggered write failure');
  try {
    assert.deepEqual(inbox.append(key, firstMsg), { taken: false });
    assert.equal(reentrantAttempted, true);
    assert.equal(openDuringTerminate, 0, 'all streams for the key must be closed before sink.send runs');
    assert.deepEqual(reentrantResult, { taken: false });
    assert.equal(appendCalls, 1, 'hear must not be re-entered on dying streams');
    assert.equal(hub.open(key), 0);
    assert.deepEqual(
      inbox.peek(key).map(feedbackEventId),
      [feedbackEventId(reentrantMsg), feedbackEventId(firstMsg)],
    );

    for (const [id, s] of [[41, s1], [42, s2]] as const) {
      const term = terminations(s.frames);
      assert.equal(term.length, 1, `stream ${id} should receive exactly one terminated frame`);
      assert.equal(term[0]!.error.code, -32603);
      assert.equal(term[0]!.error.message, 'Event log write failed; reconnect from your last cursor.');
      assert.equal(events(s.frames).length, 0);
      assert.equal(s.ended, true);
      assert.equal(s.endCalls, 1);
    }

    log.append = originalAppend;
    const reconnected = sink();
    hub.stream({ ref: me }, 43, request(lastCursor), reconnected);
    assert.deepEqual(
      events(reconnected.frames).map((e) => e.eventId),
      [feedbackEventId(reentrantMsg), feedbackEventId(firstMsg)],
    );
    assert.equal(inbox.count(key), 0);
  } finally {
    log.append = originalAppend;
    hub.closeAll();
  }
});

test('logs a diagnostic line via logLine when EventLog.append throws without leaking it to the client', () => {
  const logLines: string[] = [];
  const { inbox, log, hub } = setup({ logLine: (line) => logLines.push(line) });
  const me = session('logged');
  const key = sessionKeyOf(me)!;

  const s = sink();
  hub.stream({ ref: me }, 51, request(), s);

  const originalAppend = log.append.bind(log);
  const rawDetail = 'EIO /private/disk/path';
  log.append = (targetKey, entries) => {
    if (targetKey === key) throw Object.assign(new Error(rawDetail), { code: 'EIO' });
    return originalAppend(targetKey, entries);
  };

  try {
    assert.deepEqual(inbox.append(key, comment('Trigger logged failure')), { taken: false });

    const failureLines = logLines.filter((line) => line.includes('event log write failed'));
    assert.deepEqual(failureLines, [`mcp events: event log write failed for ${key}: ${rawDetail}`]);

    const [terminated] = terminations(s.frames);
    assert.ok(terminated);
    assert.equal(terminated.error.message, 'Event log write failed; reconnect from your last cursor.');
    assert.ok(!JSON.stringify(terminated).includes(rawDetail));
  } finally {
    log.append = originalAppend;
    hub.closeAll();
  }
});
