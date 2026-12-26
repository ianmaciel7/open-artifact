import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newIdCode } from '../src/agent/recording.ts';

test('sheet codes discard incomplete alphabet ranges and refill to ten letters', t => {
  let calls = 0;
  t.mock.method(crypto, 'getRandomValues', (bytes: Uint8Array) =>
    ++calls === 1 ? bytes.fill(233).fill(234, 8) : bytes.fill(0));
  assert.equal(newIdCode(), 'zzzzzzzzaa');
  assert.equal(calls, 2);
});
