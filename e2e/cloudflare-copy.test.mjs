// Product Worker under local wrangler dev: D1 catalog, real room calls and a SQLite Durable Object per artifact.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { importArchive } from '../packages/type-server/src/archive.ts';
import { buildWorkers, freePort, startWrangler, wranglerMissing, zipFolder } from './lib/cloudflare.mjs';
import { removeTmp, tmpDir } from './lib/target.mjs';

const API = '/api/open-artifacts.';
const FILE = 'project/assets/fixture.bin';
const BYTES = Buffer.from([0, 255, 128, 13, 10, 65, 1]);
const markerOf = async folder => JSON.parse(await fs.readFile(path.join(folder, '.artifact.json'), 'utf8'));

describe('cloudflare: native hosted copies preserve text and binary files', { skip: wranglerMissing() }, () => {
  let worker, origin, cookie, work, folder;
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
        OA_SIGNING_KEYS: randomBytes(32).toString('hex'),
      },
      ready: async url => (await fetch(url + '/__open-artifacts/health')).ok,
    });
    const signIn = await fetch(origin + '/auth/owner-key', {
      method: 'POST', redirect: 'manual',
      headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ key }),
    });
    assert.equal(signIn.status, 303);
    cookie = signIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    assert.ok(cookie, 'local fixture owner received a session');
    ({ folder } = await json(await post('folders.create', { name: 'Copy destination', parentId: null }), 201));
  });

  after(async () => {
    await worker?.stop();
    removeTmp();
  });

  for (const [type, textPath] of [['page', 'index.html'], ['design-system', 'project/design-system.json']]) {
    it(`copies a ${type} into the same private folder on retry, without changing the source`, async () => {
      const scaffold = await json(await post('artifacts.create', { type, title: 'Fixture template' }), 200);
      const seed = path.join(work, type + '-seed');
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
      const body = { id: source.id, title: `${type} copy`, folderId: folder.id, copyKey: 'native-hosted-copy-fixture' };
      const copy = await json(await post('artifacts.copy', body), 200);
      assert.notEqual(copy.id, source.id);
      assert.equal(copy.type, type);
      assert.equal(copy.title, body.title);
      assert.equal(copy.folderId, folder.id);
      assert.equal(copy.role, 'owner');
      assert.equal((await json(await post('artifacts.copy', body), 200)).id, copy.id);

      const copied = path.join(work, type + '-copy');
      assert.equal((await importArchive(await download(copy.id), copied, options)).type, type);
      assert.deepEqual(await fs.readFile(path.join(copied, FILE)), BYTES);
      assert.deepEqual(await fs.readFile(path.join(copied, textPath)), await fs.readFile(path.join(seed, textPath)));
      assert.equal((await markerOf(copied)).id, copy.id);
      assert.equal((await markerOf(copied)).title, body.title);
      assert.deepEqual(await download(source.id), sourceBefore);
    });
  }
});
