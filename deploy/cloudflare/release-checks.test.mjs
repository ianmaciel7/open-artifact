import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { listMarkers, markerRef, missingMarkers, releaseCheckState, releaseDeadline, waitForReleaseChecks } from './release-checks.mjs';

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
const other = 'b'.repeat(40);
const line = (system, object = sha) => object + '\t' + markerRef(system, sha) + '\n';
const both = line('linux') + line('windows');
const spent = { http: 403, headers: { 'x-ratelimit-remaining': '0' } };
/** What `listMarkers` throws when git gives no answer, from a git that finds no repository. */
const unreadable = await listMarkers({ url: pathToFileURL(join(tmpdir(), 'no-such-repository-' + process.pid)).href, sha, timeout: 30_000 }).then(assert.fail, error => error);

/**
 * The gate against markers that read `markers(minutes)` (a listing, or an Error to throw) and an API that answers
 * `api(call, minutes)`: a run, a status with headers, or an Error to throw. By default there are no markers, and the API
 * refuses for ever. Time passes only while the gate sleeps, so a wait of minutes takes no time here.
 */
async function gate({ markers = () => '', api = () => spent, minutes = 10 }) {
  let time = 1_800_000_000_000;
  const start = time;
  const elapsed = () => (time - start) / MINUTE;
  const seen = { apiCalls: [], timeouts: [], log: [], source: null, error: null };
  try {
    seen.source = await waitForReleaseChecks({
      repo: 'example/repo',
      sha,
      deadline: start + minutes * MINUTE,
      now: () => time,
      sleep: async ms => {
        time += ms;
      },
      list: async ({ url, timeout }) => {
        assert.equal(url, 'https://github.com/example/repo');
        seen.timeouts.push(timeout);
        const reply = markers(elapsed());
        if (reply instanceof Error) throw reply;
        return reply;
      },
      fetch: async () => {
        seen.apiCalls.push(elapsed());
        const reply = api(seen.apiCalls.length, elapsed(), time);
        if (reply instanceof Error) throw reply;
        if (typeof reply.http === 'number') return new Response('{}', { status: reply.http, headers: reply.headers });
        return Response.json({ workflow_runs: [reply] });
      },
      log: text => seen.log.push(text),
    });
  } catch (error) {
    seen.error = error;
  }
  return Object.assign(seen, { minutes: elapsed() });
}

// Issue 364: nine of eleven production builds stopped because the API answered 403 until the deadline.
test('both markers are enough while the GitHub API refuses every request', async () => {
  for (const trouble of [spent, { http: 403 }, { http: 429, headers: { 'retry-after': '3600' } }, { http: 404 }, { http: 503 }, new TypeError('fetch failed')]) {
    const seen = await gate({ markers: () => both, api: () => trouble });
    assert.equal(seen.error, null);
    assert.deepEqual([seen.source, seen.minutes], ['release markers', 0]);
    // The checks end after the build has reached the gate, with the API refusing all along.
    const later = await gate({ markers: minutes => (minutes < 6 ? '' : both), api: () => trouble });
    assert.equal(later.error, null);
    assert.equal(later.source, 'release markers');
  }
});

test('waits for a missing marker, and names it when it never comes', async () => {
  for (const [present, missing] of [['linux', 'windows'], ['windows', 'linux']]) {
    const seen = await gate({ markers: minutes => (minutes < 3 ? line(present) : both) });
    assert.deepEqual([seen.error, seen.source, seen.minutes], [null, 'release markers', 3]);
    const never = await gate({ markers: () => line(present) });
    assert.equal(never.source, null);
    assert.equal(never.minutes, 10);
    assert.ok(never.error.message.includes('missing ' + markerRef(missing, sha) + ';'), never.error.message);
    assert.match(never.error.message, /HTTP 403, this address used up its hourly requests.*nothing will be activated/);
  }
});

test('refuses a marker that points at another commit, whatever the API says', async () => {
  const seen = await gate({ markers: () => line('linux') + line('windows', other), api: () => valid });
  assert.match(seen.error.message, /points at another commit; nothing will be activated/);
  assert.equal(seen.minutes, 0);
});

test('counts a marker only under its exact name', () => {
  assert.deepEqual(missingMarkers(both.replaceAll('\n', '\r\n'), sha), []);
  assert.deepEqual(missingMarkers('', sha), [markerRef('linux', sha), markerRef('windows', sha)]);
  const decoys = [sha + '\trefs/heads/' + markerRef('linux', sha), sha + '\t' + markerRef('linux', other), sha + '\t' + markerRef('linux', sha) + '-x'];
  assert.deepEqual(missingMarkers(decoys.join('\n') + '\n' + line('windows'), sha), [markerRef('linux', sha)]);
  assert.throws(() => missingMarkers(both, 'main'), /exact deployment commit/);
});

test('markers that cannot be read are asked for again, and are never a pass', async () => {
  const seen = await gate({ markers: minutes => (minutes < 2 ? unreadable : both) });
  assert.deepEqual([seen.error, seen.source, seen.minutes], [null, 'release markers', 2]);
  const never = await gate({ markers: () => unreadable });
  assert.equal(never.source, null);
  assert.equal(never.minutes, 10);
  assert.match(never.error.message, /release markers: could not be read \(git failed.*nothing will be activated/);
});

test('the GitHub API passes only on its own complete answer', async () => {
  assert.equal((await gate({ api: () => valid })).source, 'GitHub API');
  assert.equal((await gate({ markers: () => unreadable, api: (_, minutes) => (minutes < 5 ? pending : valid) })).source, 'GitHub API');
  // One workflow known from each source, or one of the two lookups refused, is not a pass.
  assert.equal((await gate({ markers: () => line('linux'), api: call => (call % 2 ? valid : spent) })).source, null);
  const never = await gate({ api: () => pending });
  assert.match(never.error.message, /GitHub API: not finished\); nothing will be activated/);
});

test('a workflow that ended badly stops the release at once, even with both markers', async () => {
  for (const conclusion of ['cancelled', 'failure', 'skipped', 'timed_out', 'action_required']) {
    const failed = { ...valid, conclusion };
    for (const markers of [() => '', () => both, () => unreadable]) {
      const seen = await gate({ markers, api: () => failed });
      assert.match(seen.error?.message ?? '', new RegExp('ended with ' + conclusion));
      assert.equal(seen.minutes, 0);
    }
    // The other lookup of the same look was refused.
    assert.match((await gate({ api: call => (call === 1 ? spent : failed) })).error.message, new RegExp('ended with ' + conclusion));
    const waiting = await gate({ api: (_, minutes) => (minutes < 3 ? pending : failed) });
    assert.match(waiting.error.message, new RegExp('ended with ' + conclusion));
    assert.ok(waiting.minutes < 5);
  }
});

test('leaves the API alone for as long as it asks', async () => {
  const after = await gate({ api: call => (call <= 2 ? { http: 429, headers: { 'retry-after': '90' } } : valid) });
  assert.equal(after.source, 'GitHub API');
  assert.ok(after.apiCalls[2] >= 1.5, after.apiCalls.join());
  const reset = await gate({ api: (call, _, time) => (call <= 2 ? { http: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(time / 1000 + 120) } } : valid) });
  assert.ok(reset.apiCalls[2] >= 2, reset.apiCalls.join());
  // Even a wait of zero is not a reason to ask without pause.
  assert.ok((await gate({ api: () => ({ http: 429, headers: { 'retry-after': '0' } }), minutes: 17.5 })).apiCalls.length < 60);
});

test('the longest wait stays under the 60 requests an hour GitHub allows without a token', async () => {
  const seen = await gate({ api: () => pending, minutes: 17.5 });
  assert.ok(seen.apiCalls.length > 2 && seen.apiCalls.length < 60, seen.apiCalls.length + ' requests');
});

test('looks once more at the deadline, with time to be answered', async () => {
  assert.equal((await gate({ markers: minutes => (minutes < 9.99 ? '' : both) })).source, 'release markers');
  const never = await gate({});
  assert.equal(never.timeouts[0], 30_000);
  assert.equal(never.timeouts.at(-1), 10_000);
});

test('a build that reaches the gate after its deadline still looks once', async () => {
  assert.equal((await gate({ markers: () => both, minutes: -1 })).source, 'release markers');
  const late = await gate({ minutes: -1 });
  assert.deepEqual([late.source, late.timeouts.length, late.minutes], [null, 1, 0]);
});

test('says what it waits for once, not at every look', async () => {
  const seen = await gate({ markers: minutes => (minutes < 5 ? line('linux') : both) });
  assert.equal(seen.log.length, 2);
});

test('reads real markers from a real repository with git', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'oa-markers-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  const tree = git('write-tree');
  const [first, second] = ['one', 'two'].map(message => git('commit-tree', tree, '-m', message));
  const missing = async () => missingMarkers(await listMarkers({ url: pathToFileURL(folder).href, sha: first, timeout: 30_000 }), first);
  // A branch whose full name ends with the marker's: git lists it too.
  git('update-ref', 'refs/heads/' + markerRef('linux', first), first);
  git('update-ref', markerRef('windows', second), second);
  assert.deepEqual(await missing(), [markerRef('linux', first), markerRef('windows', first)]);
  git('update-ref', markerRef('linux', first), first);
  assert.deepEqual(await missing(), [markerRef('windows', first)]);
  git('update-ref', markerRef('windows', first), second);
  await assert.rejects(missing(), /points at another commit/);
  git('update-ref', markerRef('windows', first), first);
  assert.deepEqual(await missing(), []);
});

test('each workflow writes the marker the gate reads, and only after its tests passed on a push to main', () => {
  for (const [file, system, needs] of [['ci.yml', 'linux', 'check'], ['ci-windows.yml', 'windows', 'check-windows']]) {
    const workflow = readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    const [tests, marker] = workflow.split('\n  release-marker:\n');
    assert.ok(tests.includes('\n  ' + needs + ':\n'), file);
    // The write token belongs to this job alone.
    assert.ok(!/:\s*write/.test(tests), file);
    assert.ok(marker.includes('\n    permissions:\n      contents: write\n'), file);
    assert.ok(!marker.includes('uses:') && !marker.includes('npm'), file);
    assert.ok(marker.startsWith('    needs: ' + needs + '\n'), file);
    // No always(), failure() or cancelled(): the job runs only when the tests succeeded.
    assert.ok(marker.includes("\n    if: github.event_name == 'push' && github.ref == 'refs/heads/main' && github.repository == 'ianmaciel7/open-artifact'\n"), file);
    assert.ok(marker.includes('\n          REF: ' + markerRef(system, '${{ github.sha }}') + '\n'), file);
  }
});

test('the wait is counted from the start of the build, which Cloudflare ends at 20 minutes', () => {
  const start = 1_800_000_000_000;
  for (const reached of [2, 8, 12, 17]) assert.equal(releaseDeadline(start, start + reached * MINUTE), start + 17.5 * MINUTE);
  // A checkout time that cannot be this build's.
  for (const wrong of [-5, 25, 60 * 24]) assert.equal(releaseDeadline(start, start + wrong * MINUTE), start + (wrong + 8) * MINUTE);
});
