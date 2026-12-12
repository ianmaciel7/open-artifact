import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { processIsAlive, procStatHasExited } from '../src/daemon.ts';

test('Linux proc stat distinguishes an unreaped exit from running, sleeping and stopped processes', () => {
  for (const state of ['Z', 'X']) assert.equal(procStatHasExited(`123 (name with ) and spaces) ${state} 1 123 123`), true);
  for (const state of ['R', 'S', 'D', 'T', 't', 'I']) assert.equal(procStatHasExited(`123 (name with ) and spaces) ${state} 1 123 123`), false);
  assert.equal(procStatHasExited('malformed'), false);
});

test('process liveness accepts a live process, rejects invalid PIDs, and observes a real child exit', async () => {
  assert.equal(processIsAlive(process.pid), true);
  for (const pid of [0, -1, NaN, 1.5]) assert.equal(processIsAlive(pid), false);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const exited = once(child, 'exit');
  try {
    await once(child, 'spawn');
    assert.ok(child.pid);
    assert.equal(processIsAlive(child.pid), true);
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
  assert.equal(processIsAlive(child.pid!), false);
});
