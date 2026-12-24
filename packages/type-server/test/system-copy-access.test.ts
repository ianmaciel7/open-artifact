/**
 * Who may compare and sync an installed design system's copy from the page (`_api/design/system-copy`, #73): the
 * route reads a folder outside the artifact (the system's source on this computer), so only the design's owner,
 * locally, gets it. A viewer's page, and a guest who joined as an editor, a commenter or a viewer, has no
 * `systemCopy` store and is refused without the source being read or the copy changing; another type is refused; a
 * hosted server turns the route off (hosting.test.ts).
 *
 * The role is read at open and kept for reads; a request that writes a design system (this route, or any write a
 * Design System's page makes) asks the daemon again first. So an artifact that turns read-only while its page is open
 * (a newer type release wrote it, `release-guard.ts`) has its next sync or save refused at once, with the refusal a
 * viewer gets, while its reads go on with the role they had and an editor who still may write writes as before.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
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
  /** How many times the server asked the daemon whether an artifact is read-only. */
  let asked = 0;
  const secret = 'test-secret';
  const daemon = {
    artifact: async () => {
      asked++;
      return { read_only: readOnly };
    },
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
  } as unknown as TypeApiLike;

  /** A guest's request (`x-test-guest`: not from this computer), with their session cookie. */
  const as = (cookie: string | undefined, init: RequestInit = {}): RequestInit =>
    cookie === undefined ? init : { ...init, redirect: 'manual', headers: { 'x-test-guest': '1', cookie, ...((init.headers as Record<string, string>) ?? {}) } };
  const post = (page: string, body: unknown, cookie?: string): Promise<Response> =>
    fetch(new URL('_api/design/system-copy', page), as(cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  const stores = async (page: string, cookie?: string): Promise<Record<string, unknown>> =>
    ((await (await fetch(new URL('_api/session', page), as(cookie))).json()) as { stores: Record<string, unknown> }).stores;
  const publish = (page: string, files: Record<string, unknown>, cookie?: string): Promise<Response> =>
    fetch(new URL('_api/publish', page), as(cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client: 'page', files }) }));
  const role = async (page: string, cookie?: string): Promise<string> =>
    ((await (await fetch(new URL('_api/session', page), as(cookie))).json()) as { viewer: { role: string } }).viewer.role;
  const copy = (name: string): Promise<string> => readFile(join(dir, name, 'project', 'ds', 'acme', 'tokens.json'), 'utf8');

  /**
   * How many times `run` reads the system's source folder (`<dir>/Acme`) through `node:fs`, the module `ds-sync.ts`
   * compares and copies with. The owner's status counts its reads, so a count of 0 elsewhere is not a counter that
   * sees nothing.
   */
  async function sourceReads(run: () => Promise<void>): Promise<number> {
    const sources = [join(dir, 'Acme'), join(fs.realpathSync(dir), 'Acme')];
    let reads = 0;
    const names = ['readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'realpathSync', 'copyFileSync', 'existsSync', 'openSync'] as const;
    const table = fs as unknown as Record<string, (...args: unknown[]) => unknown>;
    const originals = names.map((name) => [name, table[name]!] as const);
    for (const [name, original] of originals) {
      const counted = function (this: unknown, ...args: unknown[]): unknown {
        const path = args[0];
        if ((typeof path === 'string' || path instanceof URL) && sources.some((source) => String(path instanceof URL ? path.pathname : path).startsWith(source))) reads++;
        return original.apply(this, args);
      };
      Object.assign(counted, original);
      table[name] = counted;
    }
    syncBuiltinESMExports();
    try {
      await run();
    } finally {
      for (const [name, original] of originals) table[name] = original;
      syncBuiltinESMExports();
    }
    return reads;
  }

  /** The cookie of a guest who joined the artifact `id` (served at `page`) by its `role` link. */
  async function joinAs(page: string, id: string, role: 'editor' | 'commenter' | 'viewer'): Promise<string> {
    const share = await fetch(new URL('/__open-artifacts/share', page), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id, lan: true }),
    });
    assert.equal(share.status, 200);
    const view = (await share.json()) as { links: Record<string, { url: string }> };
    const joined = await fetch(view.links[role]!.url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'x-test-guest': '1', 'content-type': 'application/x-www-form-urlencoded' },
      body: `name=${role}`,
    });
    const cookie = joined.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie, `${role} joined`);
    return cookie;
  }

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
    for (const type of ['design', 'design-system', 'sheets']) {
      await mkdir(join(assets, 'editors', type), { recursive: true });
      await writeFile(join(assets, 'editors', type, 'index.html'), `<!doctype html><title>${type}</title>`);
    }
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    await mkdir(join(dir, 'Acme', 'project'), { recursive: true });
    await writeFile(join(dir, 'Acme', 'project', 'design-system.json'), JSON.stringify({ title: 'Acme', namespace: 'Acme' }));
    await writeFile(join(dir, 'Acme', 'project', 'tokens.json'), NEW);
    server = createTypeServer({
      assetsDir: assets,
      secret,
      idleMs: 0,
      downloadsDir: join(dir, 'downloads'),
      daemon,
      lanAddresses: () => [],
      isLocal: (req) => req.headers['x-test-guest'] === undefined,
    });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('the owner’s page compares the copy with its source and syncs it', async () => {
    const opened = await server.open({ id: 'art_copy1', root: await design('Owner'), type: 'design', title: 'Owner' });
    assert.equal((await stores(opened.url)).systemCopy, true);
    let status: { state: string; changed: number; removed: number; source?: string; sourceTitle?: string; sourceToken?: string } | undefined;
    const reads = await sourceReads(async () => {
      const answer = await post(opened.url, { namespace: 'acme', action: 'status' });
      assert.equal(answer.status, 200);
      status = (await answer.json()) as typeof status;
    });
    assert.ok(reads > 0, 'a status reads the source (and the counter sees it)');
    assert.deepEqual({ state: status!.state, changed: status!.changed, removed: status!.removed }, { state: 'behind', changed: 1, removed: 0 });
    assert.equal(status!.source, fs.realpathSync(join(dir, 'Acme')));
    assert.equal(status!.sourceTitle, 'Acme');
    assert.equal(typeof status!.sourceToken, 'string');
    assert.equal(await copy('Owner'), OLD, 'a status changes nothing');
    assert.equal((await post(opened.url, { namespace: 'acme', action: 'sync' })).status, 409, 'a sync names the changes it was shown');
    assert.equal(await copy('Owner'), OLD);
    const sync = await post(opened.url, { namespace: 'acme', action: 'sync', sourceToken: status!.sourceToken });
    assert.equal(sync.status, 200);
    assert.equal(await copy('Owner'), NEW);
    const after = (await (await post(opened.url, { namespace: 'acme', action: 'status' })).json()) as { state: string; changed: number; removed: number };
    assert.deepEqual({ state: after.state, changed: after.changed, removed: after.removed }, { state: 'current', changed: 0, removed: 0 });
  });

  it('a page served as a viewer’s has no systemCopy store, and its status and sync are refused without reading the source', async () => {
    readOnly = true;
    try {
      const opened = await server.open({ id: 'art_copy2', root: await design('Viewer'), type: 'design', title: 'Viewer' });
      assert.equal((await stores(opened.url)).systemCopy, undefined);
      const reads = await sourceReads(async () => {
        for (const action of ['status', 'sync']) {
          const refused = await post(opened.url, { namespace: 'acme', action, sourceToken: 'x' });
          assert.equal(refused.status, 403, action);
          assert.match(((await refused.json()) as { code: string }).code, /^not_(granted|writer)$/, action);
        }
        const read = await fetch(new URL('_api/design/system-copy', opened.url));
        assert.equal(read.status, 403, 'a GET is refused too');
      });
      assert.equal(reads, 0, 'the source is not read');
      assert.equal(await copy('Viewer'), OLD, 'the copy is unchanged');
    } finally {
      readOnly = false;
    }
  });

  for (const role of ['editor', 'commenter', 'viewer'] as const) {
    it(`a guest who joined as ${role === 'editor' ? 'an' : 'a'} ${role} has no systemCopy store, and is refused without reading the source`, async () => {
      const opened = await server.open({ id: `art_copy_${role}`, root: await design(`Guest-${role}`), type: 'design', title: `Guest ${role}` });
      const cookie = await joinAs(opened.url, opened.id, role);
      assert.equal((await stores(opened.url, cookie)).systemCopy, undefined);
      const reads = await sourceReads(async () => {
        for (const action of ['status', 'sync']) {
          const refused = await post(opened.url, { namespace: 'acme', action, sourceToken: 'x' }, cookie);
          assert.equal(refused.status, 403, `${role} ${action}`);
          assert.match(((await refused.json()) as { code: string }).code, /^not_(granted|writer)$/, `${role} ${action}`);
        }
        const read = await fetch(new URL('_api/design/system-copy', opened.url), as(cookie));
        assert.equal(read.status, 403, `${role}: a GET is refused too`);
      });
      assert.equal(reads, 0, 'the source is not read');
      assert.equal(await copy(`Guest-${role}`), OLD, 'the copy is unchanged');
    });
  }

  it('a page that turns read-only while open: its next sync is refused at once, and reads keep the role they had', async () => {
    const opened = await server.open({ id: 'art_copy_flip', root: await design('Flip'), type: 'design', title: 'Flip' });
    try {
      const shown = (await (await post(opened.url, { namespace: 'acme', action: 'status' })).json()) as { state: string; sourceToken?: string };
      assert.equal(shown.state, 'behind');
      assert.equal(typeof shown.sourceToken, 'string');
      // A newer type release writes it while the page is open: nothing reopens it.
      readOnly = true;
      const before = asked;
      const listed = await fetch(new URL('_api/files', opened.url));
      assert.equal(listed.status, 200, 'a read still works');
      assert.equal(await role(opened.url), 'owner', 'a read keeps the role the page opened with');
      assert.equal(asked, before, 'a read does not ask the daemon again');
      const reads = await sourceReads(async () => {
        const refused = await post(opened.url, { namespace: 'acme', action: 'sync', sourceToken: shown.sourceToken });
        assert.equal(refused.status, 403, 'the sync is refused at once');
        assert.equal(((await refused.json()) as { code: string }).code, 'not_writer');
      });
      assert.ok(asked > before, 'the sync asked the daemon again');
      assert.equal(reads, 0, 'the source is not read');
      assert.equal(await copy('Flip'), OLD, 'the copy is unchanged');
      // From then on the page is a viewer's: it still reads.
      assert.equal((await fetch(new URL('_api/files', opened.url))).status, 200, 'a read after the refusal still works');
      assert.equal(await role(opened.url), 'viewer');
    } finally {
      readOnly = false;
    }
  });

  it('a page that stays writable: the owner’s sync asks again and goes through', async () => {
    const opened = await server.open({ id: 'art_copy_kept', root: await design('Kept'), type: 'design', title: 'Kept' });
    const shown = (await (await post(opened.url, { namespace: 'acme', action: 'status' })).json()) as { sourceToken?: string };
    const before = asked;
    const sync = await post(opened.url, { namespace: 'acme', action: 'sync', sourceToken: shown.sourceToken });
    assert.equal(sync.status, 200, await sync.text());
    assert.ok(asked > before, 'the sync asked the daemon again');
    assert.equal(await copy('Kept'), NEW);
  });

  it('a Design System that turns read-only while open: an editor’s save is refused at once, a read still works', async () => {
    const root = join(dir, 'System');
    await mkdir(join(root, 'project'), { recursive: true });
    await writeFile(join(root, 'project', 'design-system.json'), JSON.stringify({ title: 'System', namespace: 'System' }));
    const opened = await server.open({ id: 'art_system_flip', root, type: 'design-system', title: 'System' });
    const cookie = await joinAs(opened.url, opened.id, 'editor');
    const note = (text: string) => ({ 'project/notes.md': { content: text } });
    try {
      // Still writable: the editor writes, and each save asks the daemon again.
      let before = asked;
      const saved = await publish(opened.url, note('one'), cookie);
      assert.equal(saved.status, 200, await saved.text());
      assert.ok(asked > before, 'a save asked the daemon again');
      assert.equal(await readFile(join(root, 'project', 'notes.md'), 'utf8'), 'one');
      // Read-only while the page is open.
      readOnly = true;
      before = asked;
      const read = await fetch(new URL('_api/file?path=project/notes.md', opened.url), as(cookie));
      assert.equal(read.status, 200, 'a read still works');
      assert.equal(await read.text(), 'one');
      assert.equal(asked, before, 'a read does not ask the daemon again');
      for (const who of [cookie, undefined]) {
        const refused = await publish(opened.url, note('two'), who);
        assert.equal(refused.status, 403, who ? 'the editor’s save is refused' : 'the owner’s save is refused');
        assert.equal(((await refused.json()) as { code: string }).code, 'not_writer');
      }
      assert.equal(await readFile(join(root, 'project', 'notes.md'), 'utf8'), 'one', 'the file is unchanged');
      assert.equal((await fetch(new URL('_api/file?path=project/notes.md', opened.url), as(cookie))).status, 200, 'a read after the refusal still works');
      // Updated again (the daemon says writable): the next save goes through without a reopen.
      readOnly = false;
      const again = await publish(opened.url, note('three'), cookie);
      assert.equal(again.status, 200, await again.text());
      assert.equal(await readFile(join(root, 'project', 'notes.md'), 'utf8'), 'three');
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
