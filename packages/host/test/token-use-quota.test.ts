import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalog, isD1WriteQuotaError } from '../src/core/catalog/catalog.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const quota = new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow.");

test('recognizes only the D1 daily row write limit error', () => {
  assert.equal(isD1WriteQuotaError(quota), true);
  assert.equal(isD1WriteQuotaError(new Error('D1_ERROR: no such table: agent_tokens')), false);
  assert.equal(isD1WriteQuotaError(new Error('SQLITE_BUSY')), false);
  assert.equal(isD1WriteQuotaError("D1_ERROR: Your account has exceeded D1's free tier daily row write limit."), false);
});

test('marking a token used is best-effort only when the write quota is spent', async (t) => {
  const driver = openSqlite(':memory:');
  t.after(() => driver.close());
  const catalog = await Catalog.open(driver, { signingKeys: ['k'.repeat(32)], now: () => new Date('2026-12-12T00:00:00Z') });
  const run = driver.run.bind(driver);
  let failure: Error | undefined;
  driver.run = async (sql, params) => {
    if (failure && sql.includes('UPDATE agent_tokens SET used_at')) throw failure;
    return run(sql, params);
  };
  assert.equal(await catalog.markAgentTokenUsedBestEffort('missing'), true);
  failure = quota;
  assert.equal(await catalog.markAgentTokenUsedBestEffort('missing'), false);
  await assert.rejects(catalog.markAgentTokenUsed('missing'), /daily row write limit/);
  failure = new Error('D1_ERROR: network connection lost');
  await assert.rejects(catalog.markAgentTokenUsedBestEffort('missing'), /network connection lost/);
});
