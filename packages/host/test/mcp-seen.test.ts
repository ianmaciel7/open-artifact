import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpStore } from '../src/core/mcp/store.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const quota = new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow.");

function fixture() {
  const driver = openSqlite(':memory:');
  driver.db.exec('CREATE TABLE mcp_seen (token_id TEXT NOT NULL, artifact_id TEXT NOT NULL, files_json TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (token_id, artifact_id))');
  let now = new Date('2026-12-12T00:00:00Z');
  let attempts = 0;
  let changes = 0;
  let failure: Error | undefined;
  const run = driver.run.bind(driver);
  driver.run = async (sql, params) => {
    attempts++;
    if (failure) throw failure;
    const result = await run(sql, params);
    changes += result.changes;
    return result;
  };
  const store = new McpStore({
    driver,
    claimOutbox: async () => false,
    claimOutboxForMcp: async () => [],
  }, () => now);
  return {
    store, driver,
    /** A read with nothing between its first look at the record and its confirmation. */
    read: async (files: Record<string, string>) => store.sawForRead('a', 'page', files, await store.seenRecord('a', 'page')),
    get attempts() { return attempts; },
    get changes() { return changes; },
    setFailure(error?: Error) { failure = error; },
    advance() { now = new Date(now.getTime() + 1000); },
  };
}

test('first sighting records feedback membership; unchanged manifests do not issue a write', async (t) => {
  const f = fixture();
  t.after(() => f.driver.close());
  assert.equal(await f.store.seen('a', 'page'), null);
  await f.store.saw('a', 'page', { b: '2', a: '1' });
  assert.deepEqual(await f.store.seen('a', 'page'), { a: '1', b: '2' });
  assert.equal(f.attempts, 1);
  f.advance();
  for (let i = 0; i < 100; i++) await f.store.saw('a', 'page', { a: '1', b: '2' });
  assert.equal(f.attempts, 1);
  assert.equal(f.changes, 1);
  assert.equal((await f.driver.get<{ seen_at: string }>('SELECT seen_at FROM mcp_seen'))?.seen_at, '2026-12-12T00:00:00.000Z');
});

test('changed, deleted and newly added files update tracking; empty manifests and tokens remain distinct', async (t) => {
  const f = fixture();
  t.after(() => f.driver.close());
  await f.store.saw('a', 'page', {});
  await f.store.saw('a', 'page', {});
  assert.equal(f.attempts, 1);
  await f.store.saw('a', 'page', { x: '1' });
  await f.store.saw('a', 'page', { x: '2' });
  await f.store.saw('a', 'page', {});
  await f.store.saw('b', 'page', {});
  assert.equal(f.changes, 5);
  assert.deepEqual(await f.store.seen('a', 'page'), {});
  assert.deepEqual(await f.store.seen('b', 'page'), {});
  assert.equal(await f.store.seen('c', 'page'), null);
});

test('concurrent sightings of the same manifest do not rewrite the same row', async (t) => {
  const f = fixture();
  t.after(() => f.driver.close());
  await Promise.all([f.store.saw('a', 'page', { x: '1' }), f.store.saw('a', 'page', { x: '1' })]);
  assert.equal(f.changes, 1);
  assert.deepEqual(await f.store.seen('a', 'page'), { x: '1' });
});

test('D1 write quota defers read tracking, preserves baseline and permits a later successful retry', async (t) => {
  const f = fixture();
  t.after(() => f.driver.close());
  f.setFailure(quota);
  assert.equal(await f.read({ x: '1' }), 'deferred');
  assert.equal(await f.store.seen('a', 'page'), null);
  await assert.rejects(f.store.saw('a', 'page', { x: '1' }), quota);
  f.setFailure();
  assert.equal(await f.read({ x: '1' }), 'tracked');
  f.setFailure(quota);
  const attempts = f.attempts;
  assert.equal(await f.read({ x: '1' }), 'tracked');
  assert.equal(f.attempts, attempts);
  assert.equal(await f.read({ x: '2' }), 'deferred');
  assert.deepEqual(await f.store.seen('a', 'page'), { x: '1' });
  f.setFailure();
  assert.equal(await f.read({ x: '2' }), 'tracked');
  assert.deepEqual(await f.store.seen('a', 'page'), { x: '2' });
});

test('unrelated database errors remain errors', async (t) => {
  const f = fixture();
  t.after(() => f.driver.close());
  const failure = new Error('database unavailable');
  f.setFailure(failure);
  await assert.rejects(f.read({}), failure);
});
