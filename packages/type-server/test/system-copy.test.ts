/**
 * The design page's Sync of an installed design system (`_api/design/system-copy`):
 * `status` names the source folder it would copy from and a token for it and
 * the changes it would copy, and `sync` copies only while the source folder
 * and those changes are still the ones the token names.
 */

import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';
import { syncSystems, syncToken } from '../src/ds-sync.ts';

interface Status {
  state: string;
  changed: number;
  removed: number;
  source?: string;
  sourceTitle?: string;
  sourceToken?: string;
  invalid?: string[];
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

  const copied = (file = 'tokens.json'): Promise<string> => readFile(join(root, 'project', 'ds', 'acme', file), 'utf8');
  const canvasJson = (): Promise<string> => readFile(join(root, 'project', 'canvas.json'), 'utf8');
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
    await writeFiles(acme, { 'project/design-system.json': '{"v":1,"title":"Acme Brand"}', 'project/tokens.json': '{"color":"acme-new"}', 'project/tokens.css': ':root{--color:old}' });
    await writeFiles(other, { 'project/design-system.json': '{"v":1,"title":"Other System"}', 'project/tokens.json': '{"color":"other"}' });
    await writeFiles(join(root, 'project'), { 'ds/acme/tokens.json': '{"color":"old"}', 'ds/acme/tokens.css': ':root{--color:old}' });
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

  it('copies nothing when the same source gains another changed file after status', async () => {
    const { body } = await call({ action: 'status' });
    assert.equal(body.changed, 1);
    const before = await canvasJson();
    await writeFile(join(acme, 'project', 'tokens.css'), ':root{--color:acme-new}');
    const sync = await call({ action: 'sync', sourceToken: body.sourceToken });
    assert.equal(sync.status, 409);
    assert.equal(sync.body.code, 'conflict');
    assert.equal(await copied(), '{"color":"old"}');
    assert.equal(await copied('tokens.css'), ':root{--color:old}');
    assert.equal(await canvasJson(), before, 'the record is not stamped either');
    const again = await call({ action: 'status' });
    assert.equal(again.body.changed, 2, 'a new check shows both changes');
    assert.notEqual(again.body.sourceToken, body.sourceToken);
  });

  it('copies nothing when a confirmed file changes again after status', async () => {
    const { body } = await call({ action: 'status' });
    await writeFile(join(acme, 'project', 'tokens.json'), '{"color":"acme-newer"}');
    const sync = await call({ action: 'sync', sourceToken: body.sourceToken });
    assert.equal(sync.status, 409);
    assert.equal(await copied(), '{"color":"old"}');
  });

  it('a copy that is in step has no invalid list', async () => {
    const { body } = await call({ action: 'status' });
    assert.equal('invalid' in body, false, 'a status of a source that parses is as it was');
  });

  it('a source .json that does not parse holds the sync: status names it, and a sync copies nothing', async () => {
    await writeFile(join(acme, 'project', 'tokens.json'), '{"color":');
    await writeFile(join(acme, 'project', 'tokens.css'), ':root{--color:acme-new}');
    const before = await canvasJson();
    const { status, body } = await call({ action: 'status' });
    assert.equal(status, 200);
    assert.equal(body.state, 'behind');
    assert.equal(body.changed, 2);
    assert.deepEqual(body.invalid, ['tokens.json']);
    const sync = await call({ action: 'sync', sourceToken: body.sourceToken });
    assert.equal(sync.status, 200);
    assert.equal(sync.body.state, 'behind', 'nothing was copied, so the copy is still behind');
    assert.equal(sync.body.changed, 2);
    assert.deepEqual(sync.body.invalid, ['tokens.json']);
    assert.equal(await copied(), '{"color":"old"}');
    assert.equal(await copied('tokens.css'), ':root{--color:old}', 'not even the file that parses');
    assert.equal(await canvasJson(), before, 'the record is not stamped');
    await writeFile(join(acme, 'project', 'tokens.json'), '{"color":"acme-fixed"}');
    const again = await call({ action: 'status' });
    assert.equal('invalid' in again.body, false, 'once the source parses, the hold is gone');
    const done = await call({ action: 'sync', sourceToken: again.body.sourceToken });
    assert.equal(done.body.state, 'current');
    assert.equal(await copied(), '{"color":"acme-fixed"}');
  });

  it('copies exactly the files the confirmed status listed', async () => {
    const [diff] = syncSystems(root, 'design', { namespace: 'acme', check: true });
    assert.deepEqual(diff?.changed, ['tokens.json']);
    const { body } = await call({ action: 'status' });
    assert.equal(body.sourceToken, syncToken(diff!), 'status gives the token of what it compared');
    const [result] = syncSystems(root, 'design', { namespace: 'acme', sourceToken: body.sourceToken });
    assert.deepEqual(result?.copied, ['tokens.json']);
    assert.equal(await copied(), '{"color":"acme-new"}');
    assert.equal(await copied('tokens.css'), ':root{--color:old}');
  });

  it('refuses an incomplete comparison without changing files or their provenance', async () => {
    // Both the copy and its source are local fictitious folders. Test a nested directory
    // so the traversal must carry the same limit through recursive calls.
    const copy = join(root, 'project', 'ds', 'acme');
    const extra = join(copy, 'fixtures');
    await mkdir(extra, { recursive: true });
    try {
      for (let n = 0; n < 1998; n++) await writeFile(join(extra, `note-${n}.txt`), 'kept');
      const exact = syncSystems(root, 'design', { namespace: 'acme', check: true });
      assert.equal(exact[0]?.unrecorded.length, 1998, 'exactly 2000 files is allowed');
      await writeFile(join(extra, 'retired.txt'), 'original note');
      const record = await canvasJson();
      const index = JSON.parse(record);
      index.designSystems[0].files = ['tokens.json', 'fixtures/retired.txt'];
      await writeFile(join(root, 'project', 'canvas.json'), JSON.stringify(index));
      const before = await canvasJson();
      for (const check of [true, false]) {
        assert.throws(() => syncSystems(root, 'design', { namespace: 'acme', check }), /more than 2000 files/);
        assert.equal(await canvasJson(), before, 'the source provenance is not rewritten');
        assert.equal(await copied(), '{"color":"old"}', 'changed source must not overwrite the copy');
        assert.equal(await readFile(join(extra, 'retired.txt'), 'utf8'), 'original note');
      }
    } finally {
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('refuses oversized files on either side without copying other changes or stamping the record', async () => {
    const tooLarge = 64 * 1024 * 1024 + 1;
    const copyFile = join(root, 'project', 'ds', 'acme', 'oversized.bin');
    const sourceFile = join(acme, 'project', 'oversized.bin');
    const before = await canvasJson();
    try {
      for (const side of ['copy', 'source'] as const) {
        await writeFile(copyFile, '');
        await writeFile(sourceFile, '');
        await truncate(side === 'copy' ? copyFile : sourceFile, tooLarge);
        for (const check of [true, false]) {
          assert.throws(
            () => syncSystems(root, 'design', { namespace: 'acme', check }),
            new RegExp(`Design system ${side} file oversized\\.bin is larger than 64 MiB`),
          );
          assert.equal(await canvasJson(), before, 'the record is not stamped');
          assert.equal(await copied(), '{"color":"old"}', 'other changed files must not be copied');
          assert.equal(await copied('tokens.css'), ':root{--color:old}');
        }
      }
    } finally {
      await rm(copyFile, { force: true });
      await rm(sourceFile, { force: true });
    }
  });

  it('takes the token over the bytes a sync compared and would write, when it is given them', async () => {
    const [diff] = syncSystems(root, 'design', { namespace: 'acme', check: true });
    const confirmed = syncToken(diff!);
    const compared = new Map([['tokens.json', Buffer.from('{"color":"acme-new"}')]]);
    await writeFile(join(acme, 'project', 'tokens.json'), '{"color":"acme-newer"}');
    assert.notEqual(syncToken(diff!), confirmed, 'read again, the source changed');
    assert.equal(syncToken(diff!, compared), confirmed, 'the bytes compared are the ones confirmed');
    assert.notEqual(syncToken(diff!, new Map([['tokens.json', Buffer.from('{"color":"acme-newer"}')]])), confirmed);
  });
});
