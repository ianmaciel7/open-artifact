import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorResponse } from '../src/core/http.ts';
import { isD1QuotaError, isD1WriteQuotaError, quotaExceeded, secondsUntilQuotaReset } from '../src/core/quota.ts';

const WRITE = new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit: SQLITE_ERROR");
const READ = new Error("D1_ERROR: Your account has exceeded D1’s free tier daily row read limit");

test('D1 quota errors are recognized by their documented text, reads and writes', () => {
  assert.equal(isD1WriteQuotaError(WRITE), true);
  assert.equal(isD1WriteQuotaError(READ), false);
  assert.equal(isD1QuotaError(WRITE), true);
  assert.equal(isD1QuotaError(READ), true);
  assert.equal(isD1QuotaError(new Error('D1_ERROR: no such table: x')), false);
  assert.equal(isD1QuotaError('exceeded D1 free tier daily row write limit'), false);
});

test('D1 quota recognition checks marker order and keeps descriptions on the same line', () => {
  const description = "EXCEEDED D1'S FREE TIER DAILY ROW WRITE LIMIT";
  assert.equal(isD1WriteQuotaError(new Error("outer error\r\nd1_error:" + description)), true);
  assert.equal(isD1QuotaError(new Error(description + '\nD1_ERROR: unavailable')), false);
  assert.equal(isD1QuotaError(new Error('D1_ERROR:\n' + description)), false);
  assert.equal(isD1QuotaError(new Error(description + ' D1_ERROR: unavailable')), false);
});

test('D1 quota matching bounds description scans even with repeated markers', (t) => {
  let seed = 643;
  t.diagnostic('seed=' + seed);
  // Count the input to fixed-width description searches, independent of machine speed.
  const original = RegExp.prototype.test;
  for (let i = 0; i < 64; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const markers = 'D1_ERROR: '.repeat(1 + (seed % 256));
    const message = markers + '\n' + markers + (i % 2 ? WRITE.message : 'unknown');
    const error = new Error(message);
    for (const recognize of [isD1QuotaError, isD1WriteQuotaError]) {
      let scanned = 0;
      let unbounded = false;
      let matched: boolean;
      try {
        RegExp.prototype.test = function (this: RegExp, input: string) {
          if (this.source.includes('exceeded D1')) {
            scanned += input.length;
            unbounded ||= this.source.includes('.*') || this.source.includes('.+');
          }
          return original.call(this, input);
        };
        matched = recognize(error);
      } finally {
        RegExp.prototype.test = original;
      }
      assert.equal(matched, Boolean(i % 2));
      assert.equal(unbounded, false, 'a wildcard can rescan the suffix at every marker');
      assert.ok(scanned > 0 && scanned <= message.length, 'scan each suffix at most once');
    }
  }
});

test('the quota resets at the next 00:00 UTC', () => {
  assert.equal(secondsUntilQuotaReset(Date.parse('2026-12-12T23:59:30Z')), 30);
  assert.equal(secondsUntilQuotaReset(Date.parse('2026-12-12T00:00:00Z')), 86_400);
  const spent = quotaExceeded(Date.parse('2026-12-12T22:00:00Z'));
  assert.equal(spent.code, 'quota_exceeded');
  assert.deepEqual(spent.current, { retry_after: 7200 });
});

test('a spent D1 quota is answered 503 quota_exceeded with Retry-After, not as a bug; the details stay in the log', async () => {
  const lines: string[] = [];
  const answer = errorResponse(WRITE, (line) => lines.push(line));
  assert.equal(answer.status, 503);
  const seconds = Number(answer.headers.get('retry-after'));
  assert.ok(seconds >= 1 && seconds <= 86_400, String(seconds));
  const body = (await answer.json()) as { code: string; message: string; current: { retry_after: number } };
  assert.equal(body.code, 'quota_exceeded');
  assert.equal(body.current.retry_after, seconds);
  assert.doesNotMatch(body.message, /D1_ERROR|SQLITE/);
  assert.ok(lines.some((l) => /D1 quota spent/.test(l)));
  // Any other failure is still a generic 500 without a Retry-After.
  const bug = errorResponse(new Error('boom'));
  assert.equal(bug.status, 500);
  assert.equal(bug.headers.get('retry-after'), null);
});
