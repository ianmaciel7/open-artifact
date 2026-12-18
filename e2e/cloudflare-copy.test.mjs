// Product Worker under local wrangler dev: D1 catalog, real room calls and a SQLite Durable Object per artifact.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { importArchive } from '../packages/type-server/src/archive.ts';
import { buildWorkers, freePort, startWrangler, wranglerMissing, zipFolder } from './lib/cloudflare.mjs';
import { CLIENT, connect, ownerSession } from './lib/mcp-host.mjs';
import { removeTmp, tmpDir } from './lib/target.mjs';

const API = '/api/open-artifacts.';
const FILE = 'project/assets/fixture.bin';
const BYTES = Buffer.from([0, 255, 128, 13, 10, 65, 1]);
const markerOf = async folder => JSON.parse(await fs.readFile(path.join(folder, '.artifact.json'), 'utf8'));

describe('cloudflare: native hosted copies preserve text and binary files', { skip: wranglerMissing() }, () => {
  let worker, origin, cookie, session, work, folder;
  const headers = contentType => ({ cookie, origin, 'sec-fetch-site': 'same-origin', 'content-type': contentType });
  const post = (route, body) => fetch(origin + API + route, {
    method: 'POST', headers: headers('application/json'), body: JSON.stringify(body),
  });
  async function json(response, status) {
    const text = await response.text();
    assert.equal(response.status, status, text);
    return JSON.parse(text);
  }
  async function download(id) {
    const response = await fetch(`${origin}${API}artifact.archive?id=${id}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/zip/);
    return new Uint8Array(await response.arrayBuffer());
  }

  async function mcpCopyClient() {
    const token = await connect(origin, session);
    const version = '2025-11-25';
    const mcpHeaders = {
      authorization: `Bearer ${token}`, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', 'mcp-protocol-version': version,
    };
    let id = 0;
    const send = (method, params = {}, notification = false) => fetch(`${origin}/mcp`, {
      method: 'POST', headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id: ++id }), method, params }),
    });
    const rpc = async (method, params) => {
      const answer = await json(await send(method, params), 200);
      assert.ok(answer.result && !answer.error, JSON.stringify(answer));
      return answer.result;
    };
    const initialized = await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'copy-e2e', version: '1' } });
    assert.equal(initialized.protocolVersion, version);
    assert.equal((await send('notifications/initialized', {}, true)).status, 202);
    return async args => {
      const result = await rpc('tools/call', { name: 'Artifact', arguments: args });
      assert.ok(!result.isError, JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
  }

  before(async () => {
    buildWorkers();
    work = tmpDir('cloudflare-copy-fixtures');
    const port = await freePort();
    origin = `http://localhost:${port}`;
    const key = randomBytes(24).toString('hex');
    worker = await startWrangler({
      port, state: tmpDir('cloudflare-copy-state'),
      vars: {
        OA_APP_ORIGIN: origin,
        OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
        OA_OWNER_KEY: key,
        OA_OAUTH_CLIENTS: JSON.stringify([CLIENT]),
        OA_SIGNING_KEYS: randomBytes(32).toString('hex'),
      },
      ready: async url => (await fetch(url + '/__open-artifacts/health')).ok,
    });
    session = await ownerSession(origin, key);
    cookie = `oa_session=${session}`;
    ({ folder } = await json(await post('folders.create', { name: 'Copy destination', parentId: null }), 201));
  });

  after(async () => {
    await worker?.stop();
    removeTmp();
  });

  for (const [type, textPath, transport] of [
    ['page', 'index.html', 'web API'],
    ['design-system', 'project/design-system.json', 'web API'],
    ['design-system', 'project/design-system.json', 'MCP'],
  ]) {
    it(`copies a ${type} via ${transport} into the same private folder on retry, without changing the source`, async () => {
      const scaffold = await json(await post('artifacts.create', { type, title: 'Fixture template' }), 200);
      const suffix = transport === 'MCP' ? 'mcp' : 'web';
      const seed = path.join(work, `${type}-${suffix}-seed`);
      const options = { markerTypes: ['page'] };
      assert.equal((await importArchive(await download(scaffold.id), seed, options)).type, type);
      if (type === 'page') await fs.writeFile(path.join(seed, textPath), '<!doctype html><title>Copy fixture</title><p>Olá!</p>');
      await fs.mkdir(path.join(seed, 'project/assets'), { recursive: true });
      await fs.writeFile(path.join(seed, FILE), BYTES);
      const archived = await fetch(origin + API + 'artifacts.import', {
        method: 'POST', headers: headers('application/zip'), body: await zipFolder(seed),
      });
      const source = await json(archived, 201);
      const sourceBefore = await download(source.id);
      const title = `${type} copy via ${transport}`;
      const key = 'native-hosted-copy-fixture';
      let id;
      if (transport === 'MCP') {
        const copyViaMcp = await mcpCopyClient();
        const args = {
          action: 'copy', url: `open-artifacts://artifact/${source.id}`,
          title, library_folder: folder.id, copy_key: key,
        };
        const copy = await copyViaMcp(args);
        assert.equal(copy.copied, true);
        assert.equal(copy.library_folder, folder.id);
        const match = /^open-artifacts:\/\/artifact\/(art_[a-z0-9]+)$/.exec(copy.url);
        assert.ok(match, `expected a native artifact URL, got ${copy.url}`);
        id = match[1];
        const retry = await copyViaMcp(args);
        assert.equal(retry.url, copy.url);
        assert.equal(retry.reused, true);
        assert.equal(retry.library_folder, folder.id);
      } else {
        const body = { id: source.id, title, folderId: folder.id, copyKey: key };
        const copy = await json(await post('artifacts.copy', body), 200);
        assert.equal(copy.type, type);
        assert.equal(copy.title, title);
        assert.equal(copy.folderId, folder.id);
        assert.equal(copy.role, 'owner');
        assert.equal((await json(await post('artifacts.copy', body), 200)).id, copy.id);
        id = copy.id;
      }
      assert.notEqual(id, source.id);

      const copied = path.join(work, `${type}-${suffix}-copy`);
      assert.equal((await importArchive(await download(id), copied, options)).type, type);
      assert.deepEqual(await fs.readFile(path.join(copied, FILE)), BYTES);
      assert.deepEqual(await fs.readFile(path.join(copied, textPath)), await fs.readFile(path.join(seed, textPath)));
      assert.equal((await markerOf(copied)).id, id);
      assert.equal((await markerOf(copied)).title, title);
      assert.deepEqual(await download(source.id), sourceBefore);
    });
  }
});
