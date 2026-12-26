/**
 * `sample` on a site with the viewer's own key: `OA_SAMPLE` and `OA_SAMPLE_ENDPOINTS` read once, the startup line, the
 * app origin's `connect-src` (widened to the endpoints, never for an artifact's own origins) and the boot's
 * `cloud.sample`.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it, test } from 'node:test';
import { pageCsp, sampleConnectSrc } from '../src/core/app/security.ts';
import { ConfigError, parseConfig, sampleSummary } from '../src/core/config.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtFrameClient } from '../src/node/frames.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

const KEY = 'k'.repeat(32);
const parse = (env: Record<string, string>) => parseConfig({ OA_SIGNING_KEYS: KEY, ...env });
const fails = (env: Record<string, string>, variable: string, pattern?: RegExp): void => {
  assert.throws(
    () => parse(env),
    (error: unknown) => error instanceof ConfigError && error.variable === variable && (!pattern || pattern.test(error.message)),
  );
};
const connectSrc = (csp: string): string => /connect-src ([^;]*)/.exec(csp)?.[1] ?? '';

test('OA_SAMPLE: viewer-key by default, off, nothing else', () => {
  assert.deepEqual(parse({}).sample, { mode: 'viewer-key' });
  assert.deepEqual(parse({ OA_SAMPLE: 'OFF' }).sample, { mode: 'off' });
  assert.deepEqual(parse({ OA_SAMPLE: 'viewer-key' }).sample, { mode: 'viewer-key' });
  fails({ OA_SAMPLE: 'server' }, 'OA_SAMPLE', /viewer-key or off/);
  // Off ignores the list.
  assert.deepEqual(parse({ OA_SAMPLE: 'off', OA_SAMPLE_ENDPOINTS: 'https://api.example.com' }).sample, { mode: 'off' });
});

test('OA_SAMPLE_ENDPOINTS: origins, normalised and once each', () => {
  const sample = parse({ OA_SAMPLE_ENDPOINTS: ' https://API.Example.com/ , https://models.example.net,https://api.example.com' }).sample;
  assert.deepEqual(sample, { mode: 'viewer-key', endpoints: ['https://api.example.com', 'https://models.example.net'] });
  fails({ OA_SAMPLE_ENDPOINTS: ' , ' }, 'OA_SAMPLE_ENDPOINTS', /no origin/);
  fails({ OA_SAMPLE_ENDPOINTS: 'not a url' }, 'OA_SAMPLE_ENDPOINTS');
  fails({ OA_SAMPLE_ENDPOINTS: 'https://api.example.com/v1' }, 'OA_SAMPLE_ENDPOINTS', /origin only/);
});

test('the startup line says how sample is answered', () => {
  assert.equal(sampleSummary({ mode: 'viewer-key' }), 'models: viewer key (any https endpoint)');
  assert.equal(sampleSummary(undefined), 'models: viewer key (any https endpoint)');
  assert.equal(sampleSummary({ mode: 'viewer-key', endpoints: ['https://a.example.com'] }), 'models: viewer key (https://a.example.com)');
  assert.equal(sampleSummary({ mode: 'off' }), 'models: off (OA_SAMPLE=off)');
});

test("connect-src: the listed endpoints, else https (and this computer's http), nothing when off", async () => {
  assert.equal(sampleConnectSrc({ appOrigin: 'https://a.example.com', sample: { mode: 'off' } }), '');
  assert.equal(sampleConnectSrc({ appOrigin: 'https://a.example.com', sample: { mode: 'viewer-key', endpoints: ['https://api.example.com', 'https://m.example.net'] } }), 'https://api.example.com https://m.example.net');
  assert.equal(sampleConnectSrc({ appOrigin: 'https://a.example.com', sample: { mode: 'viewer-key' } }), 'https: http://localhost:* http://127.0.0.1:*');
  // A CSP source cannot be an IPv6 address: a browser ignores one and warns in the console on every page.
  assert.doesNotMatch(sampleConnectSrc({ appOrigin: 'https://a.example.com' }), /\[/);
  assert.equal(sampleConnectSrc({ appOrigin: 'http://localhost:4900', sample: { mode: 'viewer-key' } }), 'https: http:');
  const config = { appOrigin: 'https://a.example.com', contentOrigin: 'https://{id}.content.example.net' };
  assert.match(connectSrc(await pageCsp('', { ...config, sample: { mode: 'viewer-key', endpoints: ['https://api.example.com'] } }, 'art_0123456789')), /'self' https:\/\/art-0123456789\.content\.example\.net wss:\/\/art-0123456789\.content\.example\.net https:\/\/api\.example\.com$/);
  assert.equal(connectSrc(await pageCsp('', { ...config, sample: { mode: 'off' } }, 'art_0123456789')), "'self' https://art-0123456789.content.example.net wss://art-0123456789.content.example.net");
  assert.equal(connectSrc(await pageCsp('', { ...config, sample: { mode: 'off' } })), "'self'");
});

describe('the boot says how sample is answered', () => {
  const boots: Record<string, TestApp> = {};
  before(async () => {
    boots.on = await makeApp();
    boots.listed = await makeApp({ env: { OA_SAMPLE_ENDPOINTS: 'https://api.example.com' } });
    boots.off = await makeApp({ env: { OA_SAMPLE: 'off' } });
  });
  after(async () => {
    for (const app of Object.values(boots)) await app.close();
  });

  const bootOf = async (app: TestApp): Promise<{ html: string; csp: string }> => {
    const person = await app.person('Ada');
    const board = await app.artifact(person.user, { title: 'Ask' });
    const response = await app.fetch(`/a/${board.id}`, { cookie: person.cookie });
    return { html: await response.text(), csp: response.headers.get('content-security-policy') ?? '' };
  };

  it('viewer-key, with or without a list; nothing when off', async () => {
    const on = await bootOf(boots.on!);
    assert.match(on.html, /"sample":\{"mode":"viewer-key"\}/);
    assert.match(connectSrc(on.csp), / https: http:$/);
    const listed = await bootOf(boots.listed!);
    assert.match(listed.html, /"sample":\{"mode":"viewer-key","endpoints":\["https:\/\/api\.example\.com"\]\}/);
    assert.match(connectSrc(listed.csp), / https:\/\/api\.example\.com$/);
    const off = await bootOf(boots.off!);
    assert.doesNotMatch(off.html, /"sample":/);
    assert.doesNotMatch(connectSrc(off.csp), /https:/);
  });
});

test("the page frame's sample.js, mcp.js, mcp-shell.js and dev-tasks.js are among the client files the Node site serves", () => {
  const dir = mkdtempSync(join(tmpdir(), 'oa-client-'));
  try {
    writeFileSync(join(dir, 'sample.js'), '/* sample */');
    assert.ok(builtFrameClient(dir).file('sample.js'), 'served at /_runtime/open-artifacts-sample.js');
    assert.equal(builtFrameClient(dir).file('other.js'), null);
    // A page's connector scripts load as sample's do: a declared `mcp` meets its `server_not_connected`, not a 404.
    writeFileSync(join(dir, 'mcp.js'), '/* mcp */');
    writeFileSync(join(dir, 'mcp-shell.js'), '/* mcp-shell */');
    writeFileSync(join(dir, 'dev-tasks.js'), '/* dev-tasks */');
    assert.ok(builtFrameClient(dir).file('mcp.js'), 'served at /_runtime/open-artifacts-mcp.js');
    assert.ok(builtFrameClient(dir).file('mcp-shell.js'), "served to the frame's inner shell");
    assert.ok(builtFrameClient(dir).file('dev-tasks.js'), "served to the frame's inner shell");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
