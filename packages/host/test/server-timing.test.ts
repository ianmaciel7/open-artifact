import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serverTiming } from '../src/core/server-timing.ts';

test('phases are timed until they settle, in the order they started, then the total', async () => {
  let clock = 1000;
  const timing = serverTiming(() => clock);
  let finishSlow: () => void = () => {};
  const slow = timing.time('boot', () => new Promise<string>((done) => { finishSlow = () => done('boot'); }));
  const quick = timing.time('shell', async () => { clock += 2.04; return 'shell'; });
  assert.equal(await quick, 'shell');
  clock += 10;
  finishSlow();
  assert.equal(await slow, 'boot');
  await assert.rejects(timing.time('access', async () => { clock += 0.26; throw new Error('refused'); }), /refused/);
  assert.equal(timing.header(), 'boot;dur=12, shell;dur=2, access;dur=0.3, total;dur=12.3');
});

test('a phase name is a fixed token, never something read, and total is the timer’s own', async () => {
  const timing = serverTiming(() => 0);
  for (const name of ['total', 'Boot', 'a b', 'x;desc=leak', '', 'a'.repeat(33)]) {
    await assert.rejects(timing.time(name, async () => 1), /Not a Server-Timing phase name/);
  }
  assert.equal(timing.header(), 'total;dur=0');
});
