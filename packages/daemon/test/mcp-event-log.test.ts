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

const MAX = 999_999_999_999_999;
const header = (floor: string | number = 0) => `{"epoch":"0123456789ab","floor":${floor}}\n`;
const line = (seq: number, extra: Record<string, unknown> = {}) => `${JSON.stringify({ seq, ...event(seq), ...extra })}\n`;

function logWith(text: string, options: ConstructorParameters<typeof EventLog>[0] = {}) {
  const dir = tempDir('open-artifacts-event-log-');
  const make = () => new EventLog({ dir: () => dir, ...options });
  const log = make();
  writeFileSync(log.fileOf('k'), text);
  return { log, make };
}

test('a position that is not an integer from 1 to 15 digits is not an entry and not the head', () => {
  for (const seq of ['1.5', '1e999', '-1', '0', '1000000000000000']) {
    const bad = `{"seq":${seq},"eventId":"fb_bad","name":"artifact.feedback","timestamp":"${new Date().toISOString()}","data":{}}\n`;
    const { log, make } = logWith(header() + line(1) + bad);
    assert.deepEqual(log.state('k').entries.map((e) => e.seq), [1], seq);
    const [added] = log.append('k', [event(2)]);
    assert.equal(added!.seq, 2, seq);
    assert.deepEqual(parseEventCursor(eventCursor('0123456789ab', added!.seq)), { epoch: '0123456789ab', seq: 2 });
    assert.deepEqual(make().state('k').entries.map((e) => e.eventId), ['fb_1', 'fb_2'], seq);
  }
  for (const floor of ['1.5', '1e999', '-1', '1000000000000000']) {
    const { log } = logWith(header(floor) + line(1));
    assert.equal(log.state('k').floor, 0, floor);
    assert.deepEqual(log.append('k', [event(2)]).map((e) => e.seq), [2], floor);
  }
});

test('a line without a name, a usable timestamp or an object as data is not an entry', () => {
  const bad = [{ name: undefined }, { name: 7 }, { eventId: 7 }, { timestamp: 'soon' }, { timestamp: 5 }, { timestamp: undefined }, { data: undefined }, { data: null }, { data: [] }, { data: 'x' }];
  const { log } = logWith(header() + line(1) + bad.map((extra, i) => line(i + 2, extra)).join(''));
  assert.deepEqual(log.state('k').entries.map((e) => e.seq), [1]);
  assert.equal(log.state('k').head, bad.length + 1);
});

test('the position of a skipped line is not given again, also after the file is written again', () => {
  const old = new Date(Date.now() - 120_000).toISOString();
  const limits = { entries: 3, ageMs: 60_000 };
  const { log, make } = logWith(header() + line(1, { timestamp: old }) + line(2, { timestamp: old }) + line(3, { name: undefined }), { limits });
  assert.deepEqual(log.state('k').entries, []);
  assert.ok(readFileSync(log.fileOf('k'), 'utf8').endsWith('\n{"seq":3}\n'), 'the position is kept in the file');
  const again = make().state('k');
  assert.equal(again.head, 3);
  assert.equal(again.floor, 2);
  assert.deepEqual(again.entries, []);
  assert.deepEqual(make().append('k', [event(4)]).map((e) => e.seq), [4]);
  // Written again by another prune while the position is still only in that line.
  const later = logWith(header() + line(1, { timestamp: old }) + '{"seq":9}\n', { limits });
  later.log.state('k');
  assert.equal(later.make().state('k').head, 9);
  // A header that cannot be read makes a new one: the position stays too.
  const headless = logWith(line(1) + line(5, { data: null }));
  headless.log.state('k');
  assert.equal(headless.make().state('k').head, 5);
  assert.deepEqual(headless.make().append('k', [event(6)]).map((e) => e.seq), [6]);
});

test('a line with a bad timestamp does not stop pruning by age', () => {
  const old = new Date(Date.now() - 120_000).toISOString();
  const { log } = logWith(header() + line(1, { timestamp: 'soon' }) + line(2, { timestamp: old }) + line(3, { timestamp: old }) + line(4), {
    limits: { entries: 10, ageMs: 60_000 },
  });
  const state = log.state('k');
  assert.deepEqual(state.entries.map((e) => e.seq), [4]);
  assert.equal(state.floor, 3);
  assert.equal(state.head, 4);
});

test('an event with a timestamp that cannot be read is logged with the time it was logged, and read back', () => {
  const dir = tempDir('open-artifacts-event-log-');
  const now = Date.now();
  const make = () => new EventLog({ dir: () => dir, now: () => now });
  const added = make().append('k', [event(1, 'soon'), event(2, ''), event(3)]);
  assert.deepEqual(added.map((e) => e.seq), [1, 2, 3]);
  assert.equal(added[0]!.timestamp, new Date(now).toISOString());
  assert.deepEqual(make().state('k').entries, added, 'what was returned is what is read back');
  assert.deepEqual(make().append('k', [event(1, 'soon')]), [], 'still once per eventId');
});

test('a line with a position near the highest one a cursor carries does not stop the log', () => {
  const position = (seq: number) => `{"seq":${seq}}\n`;
  for (const [name, text, kept] of [
    ['a skipped line at the highest', header() + line(1) + position(MAX), ['fb_1']],
    ['a skipped line one below it', header() + line(1) + position(MAX - 1), ['fb_1']],
    ['a skipped line at the highest believed', header() + line(1) + position(900_000_000_000_000), ['fb_1']],
    ['skipped lines between whole ones', header() + position(MAX) + line(2) + position(MAX) + line(4), ['fb_2', 'fb_4']],
    ['a whole line at the highest', header() + line(1) + line(MAX), ['fb_1', `fb_${MAX}`]],
    ['the floor at the highest', header(MAX) + line(1), ['fb_1']],
  ] as const) {
    const { log, make } = logWith(text);
    const before = log.state('k');
    assert.deepEqual(before.entries.map((e) => e.eventId), kept, name);
    const added = [...log.append('k', [event(101)]), ...make().append('k', [event(102), event(103)]), ...make().append('k', [event(104)])];
    assert.deepEqual(added.map((e) => e.seq), [1, 2, 3, 4].map((n) => before.head + n), name);
    const state = make().state('k');
    assert.equal(state.epoch, before.epoch, name);
    assert.deepEqual(state.entries.slice(kept.length), added, name);
    for (const entry of state.entries) assert.equal(parseEventCursor(eventCursor(state.epoch, entry.seq))?.seq, entry.seq, name);
  }
});

test('a line whose position is not believed holds the next one, which is not given again', () => {
  const old = new Date(Date.now() - 120_000).toISOString();
  const { log, make } = logWith(header() + line(1, { timestamp: old }) + line(2) + `{"seq":${MAX}}\n`, { limits: { entries: 10, ageMs: 60_000 } });
  assert.equal(log.state('k').head, 3);
  assert.equal(make().state('k').head, 3, 'the same after the file is written again');
  assert.deepEqual(make().append('k', [event(4)]).map((e) => e.seq), [4]);
  assert.deepEqual(make().state('k').entries.map((e) => e.seq), [2, 4]);
});
