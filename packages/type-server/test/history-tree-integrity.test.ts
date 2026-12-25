/**
 * Verifies that version history file endpoints (`_api/history/tree/...` and
 * `_api/history/file`) serve exact verified bytes (including 0-byte files),
 * return `404` only for absent versions/paths, and return `409 unavailable`
 * when a recorded object is missing from disk or fails SHA-256 verification.
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { HistoryListing } from '@openartifactsai/runtime/capabilities';
import { SHA_HEADER } from '@openartifactsai/runtime/http-api';
import { createTypeServer, sha256, type TypeServer } from '../src/index.ts';

async function until(ready: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe('History tree and file integrity', () => {
  let dir: string;
  let server: TypeServer;
  const tokensText = ':root{--brand:red}\n';
  const tokensBytes = Buffer.from(tokensText);
  const tokensSha = sha256(tokensBytes);
  const emptyBytes = Buffer.alloc(0);
  const emptySha = sha256(emptyBytes);

  const list = async (page: string): Promise<HistoryListing> => (await (await fetch(new URL('_api/history', page))).json()) as HistoryListing;

  async function openSample(name: string): Promise<{ root: string; page: string }> {
    const root = join(dir, name);
    const project = join(root, 'project');
    await mkdir(join(project, 'ds'), { recursive: true });
    await writeFile(join(project, 'ds', 'tokens.css'), tokensBytes);
    await writeFile(join(project, 'empty.css'), emptyBytes);
    const page = (await server.open({ root, type: 'design', title: name })).url;
    await until(async () => (await list(page)).versions.length === 1);
    return { root, page };
  }

  async function assertUnavailable(res: Response): Promise<void> {
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code?: string };
    assert.equal(body.code, 'unavailable');
  }

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-history-integrity-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'design'), { recursive: true });
    await writeFile(join(assets, 'editors', 'design', 'index.html'), '<!doctype html>');
    await writeFile(join(assets, 'support.js'), '');
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, viewerName: 'Ada', downloadsDir: join(dir, 'downloads') });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('serves exact verified bytes including 0-byte files and returns 404 for absent paths or versions', async () => {
    const { page } = await openSample('Valid');

    const treeTokens = await fetch(new URL('_api/history/tree/1/project/ds/tokens.css', page));
    assert.equal(treeTokens.status, 200);
    assert.equal(treeTokens.headers.get(SHA_HEADER), tokensSha);
    assert.deepEqual(Buffer.from(await treeTokens.arrayBuffer()), tokensBytes);

    const treeEmpty = await fetch(new URL('_api/history/tree/1/project/empty.css', page));
    assert.equal(treeEmpty.status, 200);
    assert.equal(treeEmpty.headers.get(SHA_HEADER), emptySha);
    assert.deepEqual(Buffer.from(await treeEmpty.arrayBuffer()), emptyBytes);

    const fileTokens = await fetch(new URL('_api/history/file?n=1&path=project/ds/tokens.css', page));
    assert.equal(fileTokens.status, 200);
    assert.equal(fileTokens.headers.get(SHA_HEADER), tokensSha);
    assert.deepEqual(Buffer.from(await fileTokens.arrayBuffer()), tokensBytes);

    assert.equal((await fetch(new URL('_api/history/tree/1/project/missing.css', page))).status, 404);
    assert.equal((await fetch(new URL('_api/history/file?n=1&path=project/missing.css', page))).status, 404);
    assert.equal((await fetch(new URL('_api/history/tree/99/project/ds/tokens.css', page))).status, 404);
    assert.equal((await fetch(new URL('_api/history/file?n=99&path=project/ds/tokens.css', page))).status, 404);
  });

  it('returns 409 unavailable when a recorded history object is missing from disk', async () => {
    const { root, page } = await openSample('MissingObject');
    await unlink(join(root, 'history', 'objects', tokensSha));

    await assertUnavailable(await fetch(new URL('_api/history/tree/1/project/ds/tokens.css', page)));
    await assertUnavailable(await fetch(new URL('_api/history/file?n=1&path=project/ds/tokens.css', page)));
  });

  it('returns 409 unavailable when a recorded history object fails SHA-256 verification', async () => {
    const { root, page } = await openSample('CorruptObject');
    await writeFile(join(root, 'history', 'objects', tokensSha), Buffer.from(':root{--brand:tampered}\n'));

    await assertUnavailable(await fetch(new URL('_api/history/tree/1/project/ds/tokens.css', page)));
    await assertUnavailable(await fetch(new URL('_api/history/file?n=1&path=project/ds/tokens.css', page)));
    assert.equal((await fetch(new URL('_api/history/tree/1/project/empty.css', page))).status, 200);
  });
});
