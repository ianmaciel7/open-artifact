/**
 * Who may compare and sync an installed design system's copy from the page (`_api/design/system-copy`, #73): the
 * route reads a folder outside the artifact (the system's source on this computer), so only the design's owner,
 * locally, gets it. A viewer's page has no `systemCopy` store and is refused without the copy changing; another
 * type is refused; a hosted server turns the route off (hosting.test.ts).
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeApiLike, type TypeServer } from '../src/index.ts';

const OLD = JSON.stringify({ color: { tokens: [{ name: 'brand', value: '#111111' }] } });
const NEW = JSON.stringify({ color: { tokens: [{ name: 'brand', value: '#222222' }] } });

describe('the page’s design system copy route', () => {
  let dir: string;
  let server: TypeServer;
  let readOnly = false;
  const daemon = {
    artifact: async () => ({ read_only: readOnly }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
  } as unknown as TypeApiLike;

  const post = (page: string, body: unknown): Promise<Response> =>
    fetch(new URL('_api/design/system-copy', page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const stores = async (page: string): Promise<Record<string, unknown>> => ((await (await fetch(new URL('_api/session', page))).json()) as { stores: Record<string, unknown> }).stores;
  const copy = (name: string): Promise<string> => readFile(join(dir, name, 'project', 'ds', 'acme', 'tokens.json'), 'utf8');

  /** A design whose `acme` copy is behind the system in `<dir>/Acme`. */
  async function design(name: string): Promise<string> {
    const root = join(dir, name);
    await mkdir(join(root, 'project', 'ds', 'acme'), { recursive: true });
    const canvas = { title: name, designSystems: [{ title: 'Acme', namespace: 'acme', artifact: join(dir, 'Acme'), version: null, copiedAt: '2026-12-01T00:00:00Z' }] };
    await writeFile(join(root, 'project', 'canvas.json'), JSON.stringify(canvas));
    await writeFile(join(root, 'project', 'ds', 'acme', 'tokens.json'), OLD);
    return root;
  }

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-system-copy-'));
    const assets = join(dir, 'assets');
    for (const type of ['design', 'sheets']) {
      await mkdir(join(assets, 'editors', type), { recursive: true });
      await writeFile(join(assets, 'editors', type, 'index.html'), `<!doctype html><title>${type}</title>`);
    }
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    await mkdir(join(dir, 'Acme', 'project'), { recursive: true });
    await writeFile(join(dir, 'Acme', 'project', 'design-system.json'), JSON.stringify({ title: 'Acme', namespace: 'Acme' }));
    await writeFile(join(dir, 'Acme', 'project', 'tokens.json'), NEW);
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads'), daemon });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('the owner’s page compares the copy with its source and syncs it', async () => {
    const opened = await server.open({ id: 'art_copy1', root: await design('Owner'), type: 'design', title: 'Owner' });
    assert.equal((await stores(opened.url)).systemCopy, true);
    const status = await post(opened.url, { namespace: 'acme', action: 'status' });
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { state: 'behind', changed: 1, removed: 0 });
    assert.equal(await copy('Owner'), OLD, 'a status changes nothing');
    const sync = await post(opened.url, { namespace: 'acme', action: 'sync' });
    assert.equal(sync.status, 200);
    assert.equal(await copy('Owner'), NEW);
    assert.deepEqual(await (await post(opened.url, { namespace: 'acme', action: 'status' })).json(), { state: 'current', changed: 0, removed: 0 });
  });

  it('a page served as a viewer’s has no systemCopy store, and its status and sync are refused without reading the source', async () => {
    readOnly = true;
    try {
      const opened = await server.open({ id: 'art_copy2', root: await design('Viewer'), type: 'design', title: 'Viewer' });
      assert.equal((await stores(opened.url)).systemCopy, undefined);
      for (const action of ['status', 'sync']) {
        const refused = await post(opened.url, { namespace: 'acme', action });
        assert.equal(refused.status, 403, action);
        assert.match(((await refused.json()) as { code: string }).code, /^not_(granted|writer)$/, action);
      }
      const read = await fetch(new URL('_api/design/system-copy', opened.url));
      assert.equal(read.status, 403, 'a GET is refused too');
      assert.equal(await copy('Viewer'), OLD, 'the copy is unchanged');
    } finally {
      readOnly = false;
    }
  });

  it('another type’s owner is refused, and a malformed request changes nothing', async () => {
    const root = join(dir, 'Book');
    await mkdir(root, { recursive: true });
    const sheet = await server.open({ id: 'art_copy3', root, type: 'sheets', title: 'Book' });
    assert.equal((await stores(sheet.url)).systemCopy, undefined);
    const refused = await post(sheet.url, { namespace: 'acme', action: 'sync' });
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
    const opened = await server.open({ id: 'art_copy4', root: await design('Bad'), type: 'design', title: 'Bad' });
    for (const body of [{ namespace: '../acme', action: 'sync' }, { namespace: 'acme', action: 'delete' }, { namespace: 7, action: 'sync' }]) {
      assert.equal((await post(opened.url, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(await copy('Bad'), OLD);
  });
});
