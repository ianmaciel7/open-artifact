import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readListedText } from '../src/lib/listed-text.ts';

function deferredText() {
  let resolve!: (text: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

it('does not apply old bytes under the hash observed during a delayed reference read', async () => {
  let hash = 'A';
  let requests = 0;
  const old = deferredText();
  const pending = readListedText(
    () => ({ scope: null, hash, loaded: false }),
    () => ++requests === 1 ? old.promise : Promise.resolve('new reference'),
  );
  hash = 'B';
  old.resolve('old reference');
  assert.deepEqual(await pending, { text: 'new reference', hash: 'B' });
  assert.equal(requests, 2);
});

it('one read suffices for an unchanged reference', async () => {
  let requests = 0;
  const result = await readListedText(
    () => ({ scope: null, hash: 'A', loaded: false }),
    async () => { requests++; return 'reference'; },
  );
  assert.deepEqual(result, { text: 'reference', hash: 'A' });
  assert.equal(requests, 1);
});

for (const change of ['deleted', 'other-reader', 'history-version', 'history-ended'] as const) {
  it('ignores a stale response when the file is ' + change, async () => {
    let scope: unknown = 'v1';
    let hash: string | undefined = 'A';
    let loaded = false;
    const response = deferredText();
    const pending = readListedText(() => ({ scope, hash, loaded }), () => response.promise);
    if (change === 'deleted') hash = undefined;
    if (change === 'other-reader') loaded = true;
    if (change === 'history-version') scope = 'v2';
    if (change === 'history-ended') scope = null;
    response.resolve('old reference');
    assert.equal(await pending, undefined);
  });
}

it('suppresses a failed stale read but keeps a failure against the current version', async () => {
  let hash: string | undefined = 'A';
  const snapshot = () => ({ scope: null, hash, loaded: false });
  const response = deferredText();
  const stale = readListedText(snapshot, () => response.promise);
  hash = undefined;
  response.reject(new Error('not found'));
  assert.equal(await stale, undefined);

  hash = 'B';
  await assert.rejects(readListedText(snapshot, async () => { throw new Error('unavailable'); }), /unavailable/);
});

it('bounds retries when the listing never stabilizes', async () => {
  let version = 0;
  await assert.rejects(readListedText(
    () => ({ scope: null, hash: String(version), loaded: false }),
    async () => String(++version),
  ), /Reopen it to retry/);
  assert.equal(version, 3);
});
