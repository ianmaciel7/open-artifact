/**
 * The MCP event log (`mcp-event-log.ts`): positions only grow, through pruning and a restart; an event is logged once
 * by `eventId`; pruning keeps the newest and says what it cut (`floor`); a log made again gets a new epoch; a torn line
 * is skipped.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { EventLog, eventCursor, parseEventCursor } from '../src/mcp-event-log.ts';

const event = (n: number, timestamp = new Date().toISOString()) => ({ eventId: `fb_${n}`, name: 'artifact.feedback', timestamp, data: { n } });

test('appends with growing positions, once per eventId, and reads back what it wrote', () => {
  const dir = tempDir('open-artifacts-event-log-');
  const log = new EventLog({ dir: () => dir });
  const first = log.state('mcp:a');
  assert.equal(first.head, 0);
  assert.match(first.epoch, /^[0-9a-f]{12}$/);
  assert.deepEqual(log.append('mcp:a', [event(1), event(2)]).map((e) => e.seq), [1, 2]);
  assert.deepEqual(log.append('mcp:a', [event(2), event(3)]).map((e) => e.seq), [3], 'fb_2 is there already');
  assert.deepEqual(log.append('mcp:a', [event(3)]), []);
  const state = new EventLog({ dir: () => dir }).state('mcp:a');
  assert.equal(state.epoch, first.epoch, 'the same log after a restart');
  assert.deepEqual(state.entries.map((e) => [e.seq, e.eventId]), [[1, 'fb_1'], [2, 'fb_2'], [3, 'fb_3']]);
  assert.equal(state.head, 3);
  // Another key has a log of its own.
  assert.notEqual(log.state('mcp:b').epoch, first.epoch);
  assert.equal(log.state('mcp:b').head, 0);
});

test('pruning keeps the newest entries, raises the floor, and never gives a position again, also after a restart', () => {
  const dir = tempDir('open-artifacts-event-log-');
  const limits = { entries: 3, ageMs: 60_000 };
  const log = new EventLog({ dir: () => dir, limits });
  log.append('k', [1, 2, 3, 4, 5].map((n) => event(n)));
  const state = log.state('k');
  assert.deepEqual(state.entries.map((e) => e.seq), [3, 4, 5]);
  assert.equal(state.floor, 2);
  // Every entry older than the limit: all go, and the next position is still past the last one given.
  let now = Date.now() + 120_000;
  const later = new EventLog({ dir: () => dir, limits, now: () => now });
  assert.deepEqual(later.state('k').entries, []);
  assert.equal(later.state('k').floor, 5);
  now += 1;
  assert.deepEqual(later.append('k', [event(6, new Date(now).toISOString())]).map((e) => e.seq), [6]);
  assert.equal(new EventLog({ dir: () => dir, limits, now: () => now }).state('k').head, 6);
});

test('a log made again gets a new epoch; a torn line is skipped and does not swallow the next one', () => {
  const dir = tempDir('open-artifacts-event-log-');
  const log = new EventLog({ dir: () => dir });
  log.append('k', [event(1)]);
  const epoch = log.state('k').epoch;
  appendFileSync(log.fileOf('k'), '{"seq":2,"eventId":"fb_torn"');
  assert.deepEqual(log.append('k', [event(2)]).map((e) => e.seq), [2]);
  assert.deepEqual(log.state('k').entries.map((e) => e.eventId), ['fb_1', 'fb_2']);
  assert.ok(readFileSync(log.fileOf('k'), 'utf8').includes('"fb_torn"\n'), 'the torn line stays on a line of its own');
  rmSync(log.fileOf('k'));
  const again = log.state('k');
  assert.notEqual(again.epoch, epoch);
  assert.equal(again.head, 0);
});

test('cursors: epoch and position, anything else is not one', () => {
  assert.deepEqual(parseEventCursor(eventCursor('0123456789ab', 42)), { epoch: '0123456789ab', seq: 42 });
  for (const bad of ['', 'x', '0123456789ab', '0123456789ab:', '0123456789ab:-1', 'zzzzzzzzzzzz:1', '0123456789ab:1:2']) assert.equal(parseEventCursor(bad), null, bad);
});

test('a line that is JSON but not an object is skipped, as the header too', () => {
  const dir = tempDir('open-artifacts-event-log-');
  const log = new EventLog({ dir: () => dir });
  log.append('k', [event(1)]);
  const epoch = log.state('k').epoch;
  appendFileSync(log.fileOf('k'), 'null\n7\n"text"\ntrue\n[]\n');
  assert.deepEqual(log.append('k', [event(1), event(2)]).map((e) => e.seq), [2]);
  const state = new EventLog({ dir: () => dir }).state('k');
  assert.equal(state.epoch, epoch);
  assert.deepEqual(state.entries.map((e) => e.eventId), ['fb_1', 'fb_2']);
  // A file with no header left: a new one.
  writeFileSync(log.fileOf('k'), 'null\n');
  const again = log.state('k');
  assert.notEqual(again.epoch, epoch);
  assert.equal(again.head, 0);
});
