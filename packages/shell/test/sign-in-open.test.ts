/**
 * Sign-in approval pages open by themselves only when they belong to the site being signed in to (same origin, or its
 * verified `liveUrl` for live sign-in). Off-site or malformed pages are never auto-opened, while the code step still
 * keeps `verification_uri_complete` for the person to read and open themselves.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { pageOfSite } from '@openartifactsai/protocol';
import { openApprovalPage } from '../src/lib/publish.ts';

const SITE_URL = 'https://site.example';
const LIVE_URL = 'https://live.site.example';

const OFF_SITE_URLS = [
  'https://elsewhere.example/link/device?user_code=AB-12',
  'https://site.example.evil.com/link/device?user_code=AB-12',
  'http://site.example/link/device?user_code=AB-12',
  'https://site.example:8443/link/device?user_code=AB-12',
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'not a url',
];

describe('pageOfSite', () => {
  it('matches only the exact http/https origin of the target site', () => {
    assert.equal(pageOfSite(`${SITE_URL}/link/device?user_code=AB-12`, SITE_URL), true);
    assert.equal(pageOfSite('http://127.0.0.1:4900/device?code=1', 'http://127.0.0.1:4900'), true);
    for (const bad of OFF_SITE_URLS) {
      assert.equal(pageOfSite(bad, SITE_URL), false, `${bad} must not match ${SITE_URL}`);
    }
    // Non-http(s) or malformed host targets must never match opaque 'null' origins.
    assert.equal(pageOfSite('data:text/html,hi', 'data:text/plain,x'), false);
    assert.equal(pageOfSite('file:///etc/passwd', 'file:///tmp/x'), false);
    assert.equal(pageOfSite(`${SITE_URL}/link`, 'not a url'), false);
  });
});

describe('openApprovalPage', () => {
  it('opens a legitimate approval page on the target site origin', () => {
    const opened: string[] = [];
    const link = `${SITE_URL}/link/device?user_code=AB-12`;
    assert.equal(openApprovalPage({ url: SITE_URL, sync: 'snapshot', verification_uri_complete: link }, (url) => opened.push(url)), true);
    assert.deepEqual(opened, [link]);
  });

  it('does not open off-site or malformed approval pages', () => {
    for (const elsewhere of OFF_SITE_URLS) {
      const opened: string[] = [];
      assert.equal(
        openApprovalPage({ url: SITE_URL, sync: 'snapshot', verification_uri_complete: elsewhere }, (url) => opened.push(url)),
        false,
        `must not auto-open ${elsewhere}`,
      );
      assert.deepEqual(opened, []);
    }
  });

  it('allows the verified liveUrl only for live sign-in (from start or card fallback)', () => {
    const liveLink = `${LIVE_URL}/link/device?user_code=AB-12`;

    const fromStart: string[] = [];
    assert.equal(
      openApprovalPage({ url: SITE_URL, liveUrl: LIVE_URL, sync: 'live', verification_uri_complete: liveLink }, (url) => fromStart.push(url)),
      true,
    );
    assert.deepEqual(fromStart, [liveLink]);

    const fromCard: string[] = [];
    assert.equal(
      openApprovalPage({ url: SITE_URL, sync: 'live', verification_uri_complete: liveLink }, (url) => fromCard.push(url), LIVE_URL),
      true,
    );
    assert.deepEqual(fromCard, [liveLink]);

    // Live sign-in without liveUrl still blocks another origin.
    const noLive: string[] = [];
    assert.equal(openApprovalPage({ url: SITE_URL, sync: 'live', verification_uri_complete: liveLink }, (url) => noLive.push(url)), false);
    assert.deepEqual(noLive, []);

    // Snapshot sign-in must ignore liveUrl even if provided.
    const snap: string[] = [];
    assert.equal(
      openApprovalPage({ url: SITE_URL, liveUrl: LIVE_URL, sync: 'snapshot', verification_uri_complete: liveLink }, (url) => snap.push(url), LIVE_URL),
      false,
    );
    assert.deepEqual(snap, []);

    // Off-site URL is still blocked even when liveUrl is set.
    const evil: string[] = [];
    assert.equal(
      openApprovalPage(
        { url: SITE_URL, liveUrl: LIVE_URL, sync: 'live', verification_uri_complete: 'https://evil.example/link/device?user_code=AB-12' },
        (url) => evil.push(url),
        LIVE_URL,
      ),
      false,
    );
    assert.deepEqual(evil, []);
  });
});

describe('Shell sign-in auto-open sites use openApprovalPage', () => {
  it('never calls openExternal directly with verification_uri_complete in share-actions.ts or actions.ts', () => {
    const shareActions = readFileSync(new URL('../src/shell/share-actions.ts', import.meta.url), 'utf8');
    const actions = readFileSync(new URL('../src/shell/actions.ts', import.meta.url), 'utf8');
    assert.ok(!/openExternal\([^)]*verification_uri_complete/.test(shareActions), 'share-actions.ts must not call openExternal directly with verification_uri_complete');
    assert.ok(!/openExternal\([^)]*verification_uri_complete/.test(actions), 'actions.ts must not call openExternal directly with verification_uri_complete');
    // Both signInSite and addSite in share-actions.ts and signInWebShare in actions.ts guard via openApprovalPage.
    assert.equal((shareActions.match(/openApprovalPage\(/g) ?? []).length, 2, 'share-actions.ts should guard both signInSite and addSite');
    assert.equal((actions.match(/openApprovalPage\(/g) ?? []).length, 1, 'actions.ts should guard signInWebShare');
  });
});
