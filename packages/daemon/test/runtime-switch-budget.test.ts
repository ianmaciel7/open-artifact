import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { reserveRuntimeSwitchSlot } from '../src/runtime-switch-budget.ts';

const SLOT = 30 * 60_000;
const now = 862 * SLOT + 100;
function fixture(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'synthetic-switch-budget-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

// Only a synthetic reservation. No daemon, runtime binary, remote or service is invoked.
function worker(home: string, at: number, abrupt = false) {
  const moduleUrl = new URL('../src/runtime-switch-budget.ts', import.meta.url).href;
  const source = `import { reserveRuntimeSwitchSlot } from ${JSON.stringify(moduleUrl)};
    const [home, at, abrupt] = process.argv.slice(1);
    process.stdout.write('ready\\n');
    process.stdin.once('data', () => {
      const result = reserveRuntimeSwitchSlot(home, Number(at));
      process.stdout.write(String(result) + '\\n');
      process.exitCode = abrupt === 'yes' && result ? 17 : 0;
      process.stdin.pause();
    });
    process.stdin.resume();`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', source, home, String(at), abrupt ? 'yes' : 'no'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { HOME: home, USERPROFILE: home, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
  });
  let stdout = '', stderr = '';
  const deadline = setTimeout(() => child.kill(), 5000);
  child.once('close', () => clearTimeout(deadline));
  child.once('error', () => clearTimeout(deadline));
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on('data', bytes => {
      stdout += String(bytes);
      if (stdout.startsWith('ready\n')) resolve();
    });
    child.on('error', reject);
    child.on('close', () => { if (!stdout.startsWith('ready\n')) reject(new Error('worker unavailable')); });
  });
  child.stderr.on('data', bytes => { stderr += String(bytes); });
  const done = once(child, 'close').then(([code]) => {
    assert.equal(stderr, '');
    return { code, reserved: stdout.split('\n')[1] === 'true' };
  });
  return { ready, done, go: () => child.stdin.end('reserve\n') };
}
async function runWorker(home: string, at: number, abrupt = false) {
  const w = worker(home, at, abrupt);
  await w.ready; w.go(); return await w.done;
}

test('one reservation per slot, even across fresh invocations', t => {
  const home = fixture(t);
  assert.equal(reserveRuntimeSwitchSlot(home, now), true);
  assert.equal(reserveRuntimeSwitchSlot(home, now + 1000), false);
  assert.equal(reserveRuntimeSwitchSlot(home, now + SLOT), true);
});
test('ordinary process exit and restart preserve the consumed reservation', async t => {
  const home = fixture(t);
  assert.deepEqual(await runWorker(home, now), { code: 0, reserved: true });
  assert.deepEqual(await runWorker(home, now), { code: 0, reserved: false });
  assert.deepEqual(await runWorker(home, now + SLOT), { code: 0, reserved: true });
});
test('two synthetic processes compete in the same slot, exactly one reserves', async t => {
  const home = fixture(t);
  const a = worker(home, now), b = worker(home, now);
  await Promise.all([a.ready, b.ready]); a.go(); b.go();
  const results = await Promise.all([a.done, b.done]);
  assert.deepEqual(results.map(r => r.code), [0,0]);
  assert.equal(results.filter(r => r.reserved).length, 1);
  assert.equal(readdirSync(join(home, 'runtime-switch-slots')).length, 1);
});
test('nonzero process exit leaves the spent reservation intact', async t => {
  const home = fixture(t);
  assert.deepEqual(await runWorker(home, now, true), {code:17,reserved:true});
  assert.deepEqual(await runWorker(home, now), {code:0,reserved:false});
});
test('invalid clock fails closed without creating the reservation folder', t => {
  const home = fixture(t);
  for (const at of [NaN, Infinity, -1, 0.2, Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(reserveRuntimeSwitchSlot(home, at), false);
  }
  assert.deepEqual(readdirSync(home), []);
});
test('unavailable reservation folder refuses rather than permitting a switch', t => {
  const home = fixture(t);
  writeFileSync(join(home, 'runtime-switch-slots'), 'not a directory');
  assert.equal(reserveRuntimeSwitchSlot(home, now), false);
});
test('separate synthetic homes maintain separate reservations', t => {
  const first = fixture(t), second = fixture(t);
  assert.equal(reserveRuntimeSwitchSlot(first, now), true);
  assert.equal(reserveRuntimeSwitchSlot(second, now), true);
});
test('a previously spent slot remains spent after the fixture clock returns to it', t => {
  const home = fixture(t);
  assert.equal(reserveRuntimeSwitchSlot(home, now), true);
  assert.equal(reserveRuntimeSwitchSlot(home, now + SLOT), true);
  assert.equal(reserveRuntimeSwitchSlot(home, now), false);
});
