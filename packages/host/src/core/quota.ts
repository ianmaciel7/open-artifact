/**
 * Cloudflare D1's free-tier daily quotas (row reads and row writes), as a host answers them.
 *
 * A spent quota is not a bug of the host: every write (or read) of the account's D1 fails until the quota resets, at
 * 00:00 UTC. {@link errorResponse} (`http.ts`) answers such a failure 503 `quota_exceeded` with `Retry-After` (the
 * seconds until that reset), so a linked computer keeps its changes queued and tries again after the reset instead
 * of retrying every minute, and an MCP client is told when to come back.
 */

import { OpenArtifactsError } from '@openartifactsai/protocol';

function matchesD1Quota(error: unknown, quota: RegExp): boolean {
  if (!(error instanceof Error)) return false;
  // A quota description follows the D1 marker on the same line.
  for (const line of error.message.split(/[\r\n\u2028\u2029]/)) {
    const marker = /D1_ERROR:/i.exec(line);
    if (marker && quota.test(line.slice(marker.index + marker[0].length))) return true;
  }
  return false;
}

/** Whether D1 refused a write because the account's daily row write quota is spent (its documented error text). */
export function isD1WriteQuotaError(error: unknown): boolean {
  return matchesD1Quota(error, /exceeded D1['\u2019]s free tier daily row write limit/i);
}

/** Whether D1 refused a statement because a daily row quota (reads or writes) of the account is spent. */
export function isD1QuotaError(error: unknown): boolean {
  return matchesD1Quota(error, /exceeded D1['\u2019]s free tier daily row (?:read|write) limit/i);
}

/** Seconds from `now` until the next 00:00 UTC, when D1's daily quotas reset (at least 1). */
export function secondsUntilQuotaReset(now: number = Date.now()): number {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - now) / 1000));
}

/** The error a spent D1 quota is answered with: 503 `quota_exceeded`, retry after the next reset. */
export function quotaExceeded(now: number = Date.now()): OpenArtifactsError {
  const seconds = secondsUntilQuotaReset(now);
  return new OpenArtifactsError('quota_exceeded', "The site's storage quota for today is spent: it takes no changes until it resets (00:00 UTC).", {
    status: 503,
    fix: `Try again after ${new Date(now + seconds * 1000).toISOString()}. A linked computer keeps its changes and sends them then.`,
    current: { retry_after: seconds },
  });
}
