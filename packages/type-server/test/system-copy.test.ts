/**
 * The design page's Sync of an installed design system (`_api/design/system-copy`):
 * `status` names the source folder it would copy from and a token for it, and
 * `sync` copies only with the token of the source it resolves now.
 */

import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';

interface Status {
  state: string;
  changed: number;
  removed: number;
  source?: string;
  sourceTitle?: string;
  sourceToken?: string;
}

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

describe('design system copy (Theme tab Sync)', () => {
  let dir: string;
  let root: string;
  let acme: string;
  let other: string;
  let server: TypeServer;
  let page: string;

  const copied = (): Promise<string> => readFile(join(root, 'project', 'ds', 'acme', 'tokens.json'), 'utf8');
  const point = async (artifact: string): Promise<void> => {
    const file = join(root, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    canvas.designSystems = [{ title: 'Acme', namespace: 'acme', artifact, version: 1 }];
    await writeFile(file, `${JSON.stringify(canvas, null, 2)}\n`);
  };
  const call = async (body: Record<string, unknown>): Promise<{ status: number; body: Status & { code?: string } }> => {
    const res = await fetch(new URL('_api/design/system-copy', page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ namespace: 'acme', ...body }) });
    return { status: res.status, body: (await res.json()) as Status & { code?: string } };
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-system-copy-'));
    const assets = join(dir, 'assets');
    await writeFiles(assets, { 'editors/design/index.html': '<!doctype html><title>Design</title>', 'shell/index.html': '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>', 'support.js': '' });
    root = join(dir, 'Canvas');
    acme = join(dir, 'Acme');
    other = join(dir, 'Other');
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0 });
    await server.listen();
    page = (await server.open({ root, type: 'design', title: 'Canvas' })).url;
  });

  beforeEach(async () => {
    await writeFiles(acme, { 'project/design-system.json': '{"v":1,"title":"Acme Brand"}', 'project/tokens.json': '{"color":"acme-new"}' });
    await writeFiles(other, { 'project/design-system.json': '{"v":1,"title":"Other System"}', 'project/tokens.json': '{"color":"other"}' });
    await writeFiles(join(root, 'project'), { 'ds/acme/tokens.json': '{"color":"old"}' });
    await point(acme);
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('status names the source folder, its title and a token for it', async () => {
    const { status, body } = await call({ action: 'status' });
    assert.equal(status, 200);
    assert.equal(body.state, 'behind');
    assert.equal(body.changed, 1);
    assert.equal(body.source, realpathSync(acme));
    assert.equal(body.sourceTitle, 'Acme Brand');
    assert.match(body.sourceToken ?? '', /^[0-9a-f]{16,64}$/);
    assert.equal((await call({ action: 'status' })).body.sourceToken, body.sourceToken, 'the token is stable');
    await point(other);
    assert.notEqual((await call({ action: 'status' })).body.sourceToken, body.sourceToken, 'another source has another token');
  });

  it('copies nothing without the token, or with a wrong one', async () => {
    const missing = await call({ action: 'sync' });
    assert.equal(missing.status, 409);
    assert.equal(missing.body.code, 'conflict');
    const wrong = await call({ action: 'sync', sourceToken: '0'.repeat(32) });
    assert.equal(wrong.status, 409);
    assert.equal(await copied(), '{"color":"old"}');
  });

  it('copies nothing when the record names another system after status', async () => {
    const { body } = await call({ action: 'status' });
    await point(other);
    const sync = await call({ action: 'sync', sourceToken: body.sourceToken });
    assert.equal(sync.status, 409);
    assert.equal(await copied(), '{"color":"old"}');
  });

  it('copies from the source the owner confirmed', async () => {
    const { body } = await call({ action: 'status' });
    const sync = await call({ action: 'sync', sourceToken: body.sourceToken });
    assert.equal(sync.status, 200);
    assert.equal(sync.body.state, 'current');
    assert.equal(await copied(), '{"color":"acme-new"}');
  });
});
