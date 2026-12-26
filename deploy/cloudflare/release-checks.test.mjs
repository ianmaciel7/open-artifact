import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { releaseCheckState, releaseDeadline, waitForReleaseChecks } from './release-checks.mjs';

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
  for (const conclusion of ['skipped', 'neutral', 'cancelled', 'failure', 'timed_out', 'action_required', 'stale', null]) {
    await assert.rejects(releaseCheckState(fake(valid, { ...valid, conclusion }), 'example/repo', sha), /Required workflow/);
  }
});

test('refuses check results for a different commit or event', async () => {
  await assert.rejects(releaseCheckState(fake(valid, { ...valid, head_sha: 'b'.repeat(40) }), 'example/repo', sha), /exact main commit/);
  await assert.rejects(releaseCheckState(fake({ ...valid, event: 'pull_request' }, valid), 'example/repo', sha), /exact main commit/);
  await assert.rejects(releaseCheckState(fake({ ...valid, head_branch: 'issue/1-x' }, valid), 'example/repo', sha), /exact main commit/);
});

const MINUTE = 60_000;
const pending = { ...valid, status: 'in_progress', conclusion: null };

/**
 * The gate against a GitHub that answers `answer(call, minutes)`: a run, a status with headers, or an Error to throw.
 * Time passes only while the gate sleeps, so a wait of minutes takes no time here.
 */
async function gate(answer, minutes = 10) {
  let time = 1_800_000_000_000;
  const start = time;
  let calls = 0;
  const seen = { calls: 0, waits: [], minutes: 0, passed: false, error: null };
  try {
    await waitForReleaseChecks({
      repo: 'example/repo',
      sha,
      deadline: start + minutes * MINUTE,
      now: () => time,
      sleep: async ms => {
        seen.waits.push(ms);
        time += ms;
      },
      fetch: async () => {
        const reply = answer(++calls, (time - start) / MINUTE, time);
        if (reply instanceof Error) throw reply;
        if (typeof reply.http === 'number') return new Response('{}', { status: reply.http, headers: reply.headers });
        return Response.json({ workflow_runs: [reply] });
      },
      log: () => undefined,
    });
    seen.passed = true;
  } catch (error) {
    seen.error = error;
  }
  return Object.assign(seen, { calls, minutes: (time - start) / MINUTE });
}

test('a lookup GitHub refuses for a moment is tried again, then passes', async () => {
  for (const trouble of [{ http: 403 }, { http: 429 }, { http: 500 }, { http: 503 }, new TypeError('fetch failed')]) {
    const seen = await gate(call => (call <= 2 ? trouble : valid));
    assert.equal(seen.error, null, String(trouble.http ?? trouble));
    assert.equal(seen.passed, true);
    assert.equal(seen.calls, 4);
  }
});

test('waits as long as GitHub asks', async () => {
  const after = await gate(call => (call === 1 ? { http: 429, headers: { 'retry-after': '90' } } : valid));
  assert.deepEqual([after.passed, after.waits], [true, [90_000]]);
  const reset = await gate((call, _, time) => (call === 1 ? { http: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(time / 1000 + 120) } } : valid));
  assert.deepEqual([reset.passed, reset.waits], [true, [121_000]]);
});

test('refuses when GitHub stays unreadable, and never waits past the deadline', async () => {
  for (const trouble of [{ http: 429 }, { http: 502 }, new TypeError('fetch failed')]) {
    const seen = await gate(() => trouble);
    assert.equal(seen.passed, false);
    assert.match(seen.error.message, /could not be read before the deadline .*nothing will be activated/);
    assert.ok(seen.minutes > 5 && seen.minutes <= 10, seen.minutes + ' minutes');
  }
  const long = await gate(() => ({ http: 403, headers: { 'retry-after': '3600' } }));
  assert.equal(long.passed, false);
  assert.deepEqual(long.waits, []);
});

test('any other refusal by GitHub ends the release at once', async () => {
  for (const http of [400, 401, 404, 422]) {
    const seen = await gate(() => ({ http }));
    assert.match(seen.error.message, new RegExp('lookup failed: ' + http));
    assert.deepEqual(seen.waits, []);
  }
});

test('waits for checks that are running, and looks once more at the deadline', async () => {
  assert.equal((await gate((_, minutes) => (minutes < 9.9 ? pending : valid))).passed, true);
  const never = await gate(() => pending);
  assert.equal(never.passed, false);
  assert.match(never.error.message, /did not finish in time/);
  assert.equal(never.minutes, 10);
});

test('the look at the deadline has time to be answered', async t => {
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  await gate(() => pending);
  assert.equal(timeouts[0], 30_000);
  assert.equal(timeouts.at(-1), 10_000);
});

test('a check that ends badly while the gate waits is refused', async () => {
  for (const conclusion of ['cancelled', 'failure', 'skipped', 'timed_out', 'action_required']) {
    const seen = await gate((_, minutes) => (minutes < 3 ? pending : { ...valid, conclusion }));
    assert.equal(seen.passed, false);
    assert.match(seen.error.message, new RegExp('ended with ' + conclusion));
  }
});

test('a build that reaches the gate after its deadline still looks once', async () => {
  assert.equal((await gate(() => valid, -1)).passed, true);
  const late = await gate(() => pending, -1);
  assert.deepEqual([late.passed, late.calls, late.waits], [false, 2, []]);
});

test('the longest wait stays under the 60 requests an hour GitHub allows without a token', async () => {
  const seen = await gate(() => pending, 17.5);
  assert.ok(seen.calls < 60, seen.calls + ' requests');
});

test('the wait is counted from the start of the build, which Cloudflare ends at 20 minutes', () => {
  const start = 1_800_000_000_000;
  for (const reached of [2, 8, 12, 17]) assert.equal(releaseDeadline(start, start + reached * MINUTE), start + 17.5 * MINUTE);
  // A checkout time that cannot be this build's.
  for (const wrong of [-5, 25, 60 * 24]) assert.equal(releaseDeadline(start, start + wrong * MINUTE), start + (wrong + 8) * MINUTE);
});

// The gate above needs both workflows to succeed for the exact commit. On 26 December 2026 nothing was published for
// hours: a newer push cancelled the Windows run of each commit, and the Linux run waited behind the one before it.
test('a push to main is checked on its own: no other commit cancels its run or keeps it waiting', () => {
  for (const file of ['ci.yml', 'ci-windows.yml']) {
    const text = readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8');
    const block = /^concurrency:\n((?:[ \t]+.*\n|\n)+)/m.exec(text)?.[1] ?? '';
    const group = /^\s+group:\s*(.+)$/m.exec(block)?.[1] ?? '';
    const cancel = /^\s+cancel-in-progress:\s*(.+)$/m.exec(block)?.[1] ?? '';
    // Runs of one group wait for each other, and GitHub drops the older one that waits: a push needs its commit in the group.
    assert.match(group, /github\.event_name == 'push' && github\.sha/, file + ': the group of a push must name its commit');
    assert.equal(cancel, "${{ github.event_name == 'pull_request' }}", file + ': only a pull request replaces its older run');
  }
});
