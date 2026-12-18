import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseCheckState } from './release-checks.mjs';

const sha = 'a'.repeat(40);
const valid = { head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' };
const fake = (linux, windows, requests = []) => async path => {
  requests.push(path);
  const value = path.includes('ci-windows.yml') ? windows : linux;
  return { workflow_runs: value ? [value] : [] };
};

test('requires successful push checks for both workflows on the exact main commit', async () => {
  const requests = [];
  assert.equal(await releaseCheckState(fake(valid, valid, requests), 'example/repo', sha), true);
  assert.equal(requests.length, 2);
  for (const path of requests) {
    const q = new URL(path, 'https://api.github.com').searchParams;
    assert.equal(q.get('head_sha'), sha);
    assert.equal(q.get('branch'), 'main');
    assert.equal(q.get('event'), 'push');
  }
  assert.equal(await releaseCheckState(fake(valid, null), 'example/repo', sha), false);
  assert.equal(await releaseCheckState(fake(valid, { ...valid, status: 'in_progress' }), 'example/repo', sha), false);
});

test('never equates a skipped required check with success', async () => {
  for (const conclusion of ['skipped', 'neutral', 'cancelled', 'failure']) {
    await assert.rejects(releaseCheckState(fake(valid, { ...valid, conclusion }), 'example/repo', sha), /Required workflow/);
  }
});

test('refuses check results for a different commit or event', async () => {
  await assert.rejects(releaseCheckState(fake(valid, { ...valid, head_sha: 'b'.repeat(40) }), 'example/repo', sha), /exact main commit/);
  await assert.rejects(releaseCheckState(fake({ ...valid, event: 'pull_request' }, valid), 'example/repo', sha), /exact main commit/);
});
