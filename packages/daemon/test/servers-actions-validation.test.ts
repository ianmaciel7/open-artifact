/**
 * `TypeServers.actions()` must reject malformed HTTP 200 payloads instead of caching `{ actions: [] }`,
 * persist `verified: true` for validated responses, and re-fetch legacy unverified empty caches.
 */

import './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeJson } from '../src/paths.ts';
import { TypeServers, parseActionsResponse, serverFiles } from '../src/servers.ts';
import type { TypeInfo } from '../src/types.ts';

function stampOf(type: TypeInfo): string {
  const mtime = statSync(join(type.dir, 'artifact-type.json')).mtimeMs;
  return JSON.stringify([type.dir, type.version, mtime, type.entry, type.trusted]);
}

async function setup(t: TestContext, id: string, respond: () => string) {
  let hits = 0;
  const server: Server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/__open-artifacts/actions') {
      hits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(respond());
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-actions-validation-'));
  writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ name: id, version: '1.0.0' }));

  const type: TypeInfo = {
    id,
    dir,
    root: dir,
    scope: 'user',
    trusted: true,
    ownCode: false,
    network: [],
    name: id,
    title: id,
    description: '',
    summary: null,
    category: null,
    version: '1.0.0',
    uid: null,
    command: id,
    intents: [],
    when: null,
    i18n: {},
    icon: null,
    artifactTitle: null,
    templates: [],
    flags: {},
    hasSkill: false,
    skillFile: null,
    entry: { kind: 'url', url: `http://127.0.0.1:${port}/{id}`, open: false, share: false, actions: true },
    runtime: 'url',
    runnable: true,
    dependencies: [],
    detect: [],
    titleFrom: null,
    store: null,
    exports: [],
    uses: [],
    offer: null,
    openArtifacts: {},
    problems: [],
  };

  const logs: string[] = [];
  const servers = new TypeServers({
    daemonUrl: () => 'http://127.0.0.1:9',
    tokenFor: () => 'test-token',
    log: (line) => logs.push(line),
  });
  const cacheFile = serverFiles.actions(type.id);

  t.after(async () => {
    servers.closeAll();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(cacheFile, { force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    type,
    servers,
    logs,
    cacheFile,
    stamp: stampOf(type),
    hits: () => hits,
  };
}

test('parseActionsResponse strictly validates response envelope and entries', () => {
  for (const bad of [
    null,
    undefined,
    'x',
    123,
    true,
    [],
    {},
    { actions: 'x' },
    { actions: null },
    { actions: {} },
    { actions: [null] },
    { actions: [[]] },
    { actions: [123] },
    { actions: [{ name: 42 }] },
    { actions: [{ name: 'ok' }, { name: 99 }] },
    { actions: [...Array.from({ length: 100 }, (_, i) => ({ name: `a${i}` })), { name: 42 }] },
  ]) {
    assert.equal(parseActionsResponse(bad), null);
  }
  assert.deepEqual(parseActionsResponse({ actions: [] }), []);
  assert.deepEqual(
    parseActionsResponse({ actions: [{ name: 'go', title: 'Go' }, { name: 'open-artifacts.db.read' }, { name: 'b c' }] }),
    [{ name: 'go', title: 'Go' }],
  );
});

test('malformed 200 payloads return null and never write disk cache when uncached', async (t) => {
  const payloads = ['{}', 'null', '{"actions":"x"}', '{"actions":[123]}', '{"actions":[{"name":42}]}'];
  let index = 0;
  const ctx = await setup(t, 'actions-malformed-uncached', () => payloads[index++] ?? '{}');

  for (let i = 0; i < payloads.length; i += 1) {
    const out = await ctx.servers.actions(ctx.type);
    assert.equal(out, null, `payload ${payloads[i]}`);
    assert.equal(existsSync(ctx.cacheFile), false, `cache must not be written for ${payloads[i]}`);
  }
  assert.equal(ctx.hits(), payloads.length);
  assert.equal(ctx.logs.length, payloads.length);
  for (const line of ctx.logs) assert.match(line, /malformed/);
});

test('malformed 200 payload returns prior valid cache without overwriting disk cache', async (t) => {
  const ctx = await setup(t, 'actions-malformed-cached', () => '{"actions":[{"name":42}]}');
  const prior = [{ name: 'prior', title: 'Prior' }];
  // Different pid forces a re-fetch while keeping the prior valid cache as fallback.
  writeJson(ctx.cacheFile, { stamp: ctx.stamp, pid: 'stale-pid', actions: prior, verified: true });
  const before = readFileSync(ctx.cacheFile, 'utf8');

  const out = await ctx.servers.actions(ctx.type);
  assert.deepEqual(out, prior);
  assert.equal(ctx.hits(), 1);
  assert.equal(ctx.logs.length, 1);
  assert.match(ctx.logs[0]!, /malformed/);
  assert.equal(readFileSync(ctx.cacheFile, 'utf8'), before);
});

test('explicit empty actions payload returns [] and caches with verified: true', async (t) => {
  const ctx = await setup(t, 'actions-empty-verified', () => '{"actions":[]}');

  assert.deepEqual(await ctx.servers.actions(ctx.type), []);
  assert.equal(ctx.hits(), 1);
  assert.equal(ctx.logs.length, 0);
  const disk = JSON.parse(readFileSync(ctx.cacheFile, 'utf8'));
  assert.deepEqual(disk, { stamp: ctx.stamp, pid: null, actions: [], verified: true });

  assert.deepEqual(await ctx.servers.actions(ctx.type), []);
  assert.equal(ctx.hits(), 1);
});

test('pre-seeded legacy empty cache without verified is re-fetched', async (t) => {
  const ctx = await setup(t, 'actions-legacy-empty-valid', () => '{"actions":[{"name":"fresh","title":"Fresh"}]}');
  writeJson(ctx.cacheFile, { stamp: ctx.stamp, pid: null, actions: [] });

  assert.deepEqual(await ctx.servers.actions(ctx.type), [{ name: 'fresh', title: 'Fresh' }]);
  assert.equal(ctx.hits(), 1);
  const disk = JSON.parse(readFileSync(ctx.cacheFile, 'utf8'));
  assert.deepEqual(disk, { stamp: ctx.stamp, pid: null, actions: [{ name: 'fresh', title: 'Fresh' }], verified: true });
});

test('pre-seeded legacy empty cache returns null and is not overwritten when re-fetch is malformed', async (t) => {
  const ctx = await setup(t, 'actions-legacy-empty-malformed', () => '{"actions":[123]}');
  writeJson(ctx.cacheFile, { stamp: ctx.stamp, pid: null, actions: [] });
  const before = readFileSync(ctx.cacheFile, 'utf8');

  assert.equal(await ctx.servers.actions(ctx.type), null);
  assert.equal(ctx.hits(), 1);
  assert.equal(ctx.logs.length, 1);
  assert.match(ctx.logs[0]!, /malformed/);
  assert.equal(readFileSync(ctx.cacheFile, 'utf8'), before);
});

test('valid actions payload caches normally with verified: true', async (t) => {
  const ctx = await setup(t, 'actions-valid', () => '{"actions":[{"name":"go","title":"Go"}]}');

  assert.deepEqual(await ctx.servers.actions(ctx.type), [{ name: 'go', title: 'Go' }]);
  assert.equal(ctx.hits(), 1);
  assert.equal(ctx.logs.length, 0);
  const disk = JSON.parse(readFileSync(ctx.cacheFile, 'utf8'));
  assert.deepEqual(disk, { stamp: ctx.stamp, pid: null, actions: [{ name: 'go', title: 'Go' }], verified: true });

  assert.deepEqual(await ctx.servers.actions(ctx.type), [{ name: 'go', title: 'Go' }]);
  assert.equal(ctx.hits(), 1);
});
