/** A transient read failure is not a missing log. Tests use only temporary synthetic event files. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { tempDir } from './helpers.ts';
import { EventLog } from '../src/mcp-event-log.ts';

const event = (n: number) => ({ eventId: 'fixture_' + n, name: 'artifact.feedback', timestamp: new Date().toISOString(), data: { n } });

function failRead(path: string, readNumber: number, code: string, action: () => void): void {
  const original = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = ((...args: Parameters<typeof original>) => {
    if (args[0] === path && ++reads === readNumber) throw Object.assign(new Error('fixture read failed'), { code });
    return original(...args);
  }) as typeof original;
  syncBuiltinESMExports();
  try { assert.throws(action, { code }); }
  finally { fs.readFileSync = original; syncBuiltinESMExports(); }
}

for (const code of ['EACCES', 'EIO', 'EPERM', 'ENOTDIR']) {
  test('state propagates ' + code + ' without rewriting retained log', () => {
    const dir = tempDir('oa-event-log-io-');
    const log = new EventLog({ dir: () => dir });
    log.append('k', [event(1)]);
    const before = log.state('k');
    const path = log.fileOf('k');
    const bytes = fs.readFileSync(path, 'utf8');
    failRead(path, 1, code, () => { log.state('k'); });
    assert.equal(fs.readFileSync(path, 'utf8'), bytes);
    assert.deepEqual(log.state('k'), before);
    assert.deepEqual(log.append('k', [event(2)]).map(e => e.seq), [2]);
  });
  test('append propagates ' + code + ' on the tail probe without appending to a torn line', () => {
    const dir = tempDir('oa-event-log-io-');
    const log = new EventLog({ dir: () => dir });
    log.append('k', [event(1)]);
    const path = log.fileOf('k');
    fs.appendFileSync(path, '{"seq":2,"eventId":"torn"');
    const bytes = fs.readFileSync(path, 'utf8');
    failRead(path, 2, code, () => { log.append('k', [event(2)]); });
    assert.equal(fs.readFileSync(path, 'utf8'), bytes);
    assert.deepEqual(log.append('k', [event(2)]).map(e => e.seq), [2]);
    assert.deepEqual(log.state('k').entries.map(e => e.eventId), ['fixture_1', 'fixture_2']);
  });
}

test('ENOENT still creates a missing log and changes its epoch after actual removal', () => {
  const dir = tempDir('oa-event-log-io-');
  const log = new EventLog({ dir: () => dir });
  const initial = log.state('k');
  log.append('k', [event(1)]);
  fs.rmSync(log.fileOf('k'));
  const recreated = log.state('k');
  assert.notEqual(recreated.epoch, initial.epoch);
  assert.equal(recreated.head, 0);
});
