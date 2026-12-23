/**
 * The Artifacts page's routes against a fake daemon: the Library API calls they make with the token, a restarted
 * daemon found again, and the page's shapes they answer with.
 */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { DshRoute } from '../src/server/dsh.ts';
import { pageView, registerRoutes } from '../src/server/routes.ts';
import { PATHS, ROUTE_BASE } from '../src/shared/routes.ts';

const TOKEN = 'secret';

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  auth: string | undefined;
  type: string | undefined;
  body: Buffer;
}

const artifact = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  root: `/work/${id}`,
  type: 'design',
  typeTitle: 'Design',
  title: `Artifact ${id}`,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-02T10:00:00.000Z',
  openedAt: '2026-11-03T10:00:00.000Z',
  view_url: `http://127.0.0.1:4100/a/${id}/`,
  ...over,
});

let server: Server;
let base = '';
let seen: Seen[] = [];
/** What the fake daemon answers a path with; the default is a 404 `not_found`. */
let answers: Record<string, (seen: Seen) => { status?: number; json?: unknown; body?: string | Buffer; type?: string }> = {};

const read = (request: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (c: Buffer) => chunks.push(c));
    request.on('end', () => resolve(Buffer.concat(chunks)));
  });

before(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    const entry: Seen = {
      method: request.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      auth: request.headers.authorization,
      type: request.headers['content-type'],
      body: await read(request),
    };
    seen.push(entry);
    if (entry.auth !== `Bearer ${TOKEN}`) {
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'unauthorized', message: 'Bad token.' }));
      return;
    }
    const answer = answers[url.pathname]?.(entry) ?? { status: 404, json: { code: 'not_found', message: 'No such thing.' } };
    if (answer.type === 'text/event-stream') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(answer.body ?? '');
      setTimeout(() => response.end(), 20);
      return;
    }
    const body = answer.json !== undefined ? JSON.stringify(answer.json) : (answer.body ?? '');
    response.writeHead(answer.status ?? 200, { 'content-type': answer.type ?? 'application/json' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  seen = [];
  answers = {};
});

/** The routes, registered against a daemon handing out these states in turn (the last one repeats). */
function routesWith(...tokens: string[]) {
  const routes = new Map<string, DshRoute>();
  let found = 0;
  registerRoutes(
    { register: (route) => routes.set(route.path, route) },
    { daemon: async () => ({ url: base, token: tokens[Math.min(found++, tokens.length - 1)]! }) },
  );
  const call = (path: string, init: RequestInit & { query?: Record<string, string> } = {}) => {
    const route = routes.get(path);
    assert.ok(route, `no route ${path}`);
    const url = new URL(`http://app.local${path}`);
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
    return route.fetch(new Request(url, init));
  };
  return { routes, call, found: () => found };
}

describe('routes', () => {
  it('registers every page path under the base, buffered', () => {
    const { routes } = routesWith(TOKEN);
    // The host.open, shell-command, updates and changelog routes come with what they need only.
    const host: string[] = [PATHS.hostOpens, PATHS.hostOpened, PATHS.shellCommand, PATHS.updates, PATHS.changelog];
    assert.deepEqual([...routes.keys()].sort(), Object.values(PATHS).filter((p) => !host.includes(p)).sort());
    for (const route of routes.values()) {
      assert.ok(route.path.startsWith(ROUTE_BASE));
      assert.equal(route.requestBody, 'buffered');
    }
  });

  it('lists the library in the page shape, with the types a new session can make', async () => {
    answers['/api/open-artifacts.artifacts'] = () => ({
      json: {
        artifacts: [
          artifact('a1', { owner: { harness: 'dsh', session: 's1', live: true, status: 'running' }, pinned: true, thumbnail: '/api/open-artifacts.artifacts.thumbnail?id=a1&v=7' }),
          artifact('a2', { owner: { harness: 'other', session: 'x', live: false }, typeMissing: true }),
        ],
      },
    });
    answers['/api/open-artifacts.types'] = () => ({
      json: {
        types: [
          { id: 'design', title: 'Design', description: 'Canvas' },
          { id: 'off', title: 'Off', enabled: false },
          { id: 'broken', title: 'Broken', problems: ['bad'] },
          { id: 'hidden', title: 'Hidden', shadowedBy: 'design' },
        ],
      },
    });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.list);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = (await response.json()) as { artifacts: ReturnType<typeof pageView>[]; types: unknown[] };
    assert.deepEqual(body.types, [{ id: 'design', title: 'Design', description: 'Canvas' }]);
    const [a1, a2] = body.artifacts;
    assert.equal(a1!.sessionId, 's1');
    assert.equal(a1!.ownerStatus, 'running');
    assert.equal(a1!.pinned, true);
    assert.equal(a1!.thumbnail, '7');
    assert.equal(a1!.viewUrl, 'http://127.0.0.1:4100/a/a1/');
    assert.equal(a2!.sessionId, '', "another harness's session is not one the page can open");
    assert.equal(a2!.ownerStatus, 'offline');
    assert.equal(a2!.openable, false);
    assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN}`));
  });

  it('finds a restarted daemon again when the old token is refused', async () => {
    answers['/api/open-artifacts.artifacts'] = () => ({ json: { artifacts: [] } });
    answers['/api/open-artifacts.types'] = () => ({ json: { types: [] } });
    const { call, found } = routesWith('stale', TOKEN);
    const response = await call(PATHS.list);
    assert.equal(response.status, 200);
    assert.equal(found(), 2);
    // Found again, the daemon is kept: the next call goes straight through.
    seen = [];
    await call(PATHS.list);
    assert.equal(found(), 2);
    assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN}`));
  });

  it("answers a daemon error with its words, its code and the code's status", async () => {
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.update, { method: 'POST', query: { id: 'zz' }, body: JSON.stringify({ title: 'New' }) });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'No such thing.', code: 'not_found' });
  });

  it('imports from a link: only the url goes to artifacts.import, and the copy comes back in the page shape', async () => {
    const link = 'https://openartifacts.net/a/abcdefghij0123456789/copy';
    answers['/api/open-artifacts.artifacts.import'] = () => ({ status: 201, json: { ...artifact('copy1', { type: 'slides' }), files: 2, bytes: 10, copied_from: link } });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.importLink, { method: 'POST', body: JSON.stringify({ url: link, folder: '/etc', name: 'x' }) });
    assert.equal(response.status, 200);
    const made = (await response.json()) as ReturnType<typeof pageView>;
    assert.equal(made.id, 'copy1');
    assert.equal(made.type, 'slides');
    assert.equal(made.sessionId, '');
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.method, 'POST');
    assert.equal(seen[0]!.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(JSON.parse(seen[0]!.body.toString()), { url: link });
    assert.equal('notes' in made, false, 'no notes when the daemon sent none');
  });

  it("imports a claude.ai canvas: the daemon's notes come back beside the copy", async () => {
    const link = 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2#page-dcb81aee8d83';
    const note = 'An upload the canvas names is no longer on claude.ai, so the copy shows it missing: /_blob/gone_1.';
    answers['/api/open-artifacts.artifacts.import'] = () => ({
      status: 201,
      json: { ...artifact('canvas1', { type: 'design' }), files: 4, bytes: 900, copied_from: 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2', notes: [note] },
    });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.importLink, { method: 'POST', body: JSON.stringify({ url: link }) });
    assert.equal(response.status, 200);
    const made = (await response.json()) as ReturnType<typeof pageView> & { notes?: string[] };
    assert.equal(made.id, 'canvas1');
    assert.equal(made.type, 'design');
    assert.deepEqual(made.notes, [note]);
    assert.deepEqual(JSON.parse(seen[0]!.body.toString()), { url: link });
  });

  it("answers a failed import with the daemon's code and status, and refuses a call with no url", async () => {
    answers['/api/open-artifacts.artifacts.import'] = () => ({ status: 403, json: { code: 'copy_not_allowed', message: 'No copies.', fix: 'Ask the owner.' } });
    const { call } = routesWith(TOKEN);
    const refused = await call(PATHS.importLink, { method: 'POST', body: JSON.stringify({ url: 'https://openartifacts.net/a/abcdefghij0123456789' }) });
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: 'No copies.', code: 'copy_not_allowed' });
    seen = [];
    const empty = await call(PATHS.importLink, { method: 'POST', body: JSON.stringify({ url: 7 }) });
    assert.equal(empty.status, 400);
    assert.equal(((await empty.json()) as { code: string }).code, 'invalid_argument');
    assert.equal(seen.length, 0);
  });

  it('opens without the daemon showing it itself, and answers with the session to show it in', async () => {
    answers['/api/open-artifacts.artifacts.open'] = () => ({ json: { view_url: 'http://127.0.0.1:4100/a/a1/?t=1' } });
    answers['/api/open-artifacts.artifact'] = () => ({ json: artifact('a1', { owner: { harness: 'dsh', session: 's1' } }) });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.open, { method: 'POST', query: { id: 'a1' } });
    assert.deepEqual(await response.json(), { url: 'http://127.0.0.1:4100/a/a1/?t=1', sessionId: 's1', title: 'Artifact a1' });
    const open = seen.find((s) => s.path === '/api/open-artifacts.artifacts.open')!;
    assert.deepEqual(JSON.parse(open.body.toString()), { id: 'a1', host: false });
    assert.deepEqual(seen.find((s) => s.path === '/api/open-artifacts.artifact')!.query, { id: 'a1' });
  });

  it('passes only the fields a page may change', async () => {
    answers['/api/open-artifacts.artifacts.update'] = (s) => ({ json: artifact('a1', JSON.parse(s.body.toString())) });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.update, { method: 'POST', query: { id: 'a1' }, body: JSON.stringify({ pinned: true, title: 7, root: '/etc' }) });
    assert.equal(((await response.json()) as { pinned: boolean }).pinned, true);
    assert.deepEqual(JSON.parse(seen[0]!.body.toString()), { id: 'a1', pinned: true });
  });

  it('deletes and restores by the trash entry', async () => {
    answers['/api/open-artifacts.artifacts.delete'] = () => ({ json: { deleted: 'trash-1', folderKept: '' } });
    answers['/api/open-artifacts.artifacts.restore'] = (s) => ({ json: artifact('a1', { restoredFrom: JSON.parse(s.body.toString()).id }) });
    const { call } = routesWith(TOKEN);
    const deleted = await call(PATHS.delete, { method: 'POST', query: { id: 'a1' } });
    assert.deepEqual(await deleted.json(), { trash: 'trash-1', path: '' });
    const restored = await call(PATHS.restore, { method: 'POST', query: { trash: 'trash-1' } });
    assert.equal(((await restored.json()) as { id: string }).id, 'a1');
    assert.deepEqual(JSON.parse(seen[1]!.body.toString()), { id: 'trash-1' });
  });

  it('duplicates an artifact with optional name and folderId and returns pageView with 201', async () => {
    answers['/api/open-artifacts.artifacts.duplicate'] = (s) => {
      const sent = JSON.parse(s.body.toString()) as { id: string; name?: string; folderId?: string | null };
      return {
        status: 201,
        json: artifact('a1-copy', {
          title: sent.name ?? 'Copy of Artifact a1',
          folderId: sent.folderId ?? null,
        }),
      };
    };
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.duplicate, {
      method: 'POST',
      query: { id: 'a1' },
      body: JSON.stringify({ name: 'Custom Copy', folderId: 'fld_aaaaaaaaaa' }),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { id: string; title: string; folderId: string | null };
    assert.equal(body.id, 'a1-copy');
    assert.equal(body.title, 'Custom Copy');
    assert.equal(body.folderId, 'fld_aaaaaaaaaa');
    assert.deepEqual(JSON.parse(seen[0]!.body.toString()), { id: 'a1', name: 'Custom Copy', folderId: 'fld_aaaaaaaaaa' });

    const toRoot = await call(PATHS.duplicate, {
      method: 'POST',
      query: { id: 'a1' },
      body: JSON.stringify({ folderId: null }),
    });
    assert.equal(toRoot.status, 201);
    assert.deepEqual(JSON.parse(seen[1]!.body.toString()), { id: 'a1', folderId: null });
  });

  it('saves a thumbnail as JPEG bytes and answers with its version', async () => {
    answers['/api/open-artifacts.artifacts.thumbnail'] = (s) =>
      s.method === 'POST' ? { json: { thumbnail: `/api/open-artifacts.artifacts.thumbnail?id=${s.query.id}&v=${s.query.v}` } } : { status: 404, json: {} };
    const { call } = routesWith(TOKEN);
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const response = await call(PATHS.thumbnail, { method: 'POST', query: { id: 'a1', v: '42' }, body: bytes });
    assert.deepEqual(await response.json(), { thumbnail: '42' });
    assert.equal(seen[0]!.type, 'image/jpeg');
    assert.deepEqual([...seen[0]!.body], [...bytes]);
    assert.deepEqual(seen[0]!.query, { id: 'a1', v: '42' });
    // None taken yet.
    const missing = await call(PATHS.thumbnail, { query: { id: 'a1', v: '42' } });
    assert.equal(missing.status, 404);
  });

  it('serves a thumbnail with its type', async () => {
    answers['/api/open-artifacts.artifacts.thumbnail'] = () => ({ body: Buffer.from([1, 2, 3]), type: 'image/jpeg' });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.thumbnail, { query: { id: 'a1', v: '1' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
  });

  it("streams the daemon's library events", async () => {
    const event = `data: ${JSON.stringify({ type: 'artifacts/changed' })}\n\n`;
    answers['/api/open-artifacts.events'] = () => ({ type: 'text/event-stream', body: event });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.events);
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    assert.equal(await response.text(), event);
  });
});

describe('folder routes', () => {
  const folder = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: `Folder ${id}`,
    parentId: null,
    path: [],
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-02T10:00:00.000Z',
    pinned: false,
    etag: '1',
    shared: false,
    can: ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'],
    ...over,
  });
  const sent = (path: string) => JSON.parse(seen.find((s) => s.path === path)!.body.toString());

  it('lists the folders in the page shape', async () => {
    answers['/api/open-artifacts.folders'] = () => ({ json: { folders: [folder('fld_aaaaaaaaaa')] } });
    const { call } = routesWith(TOKEN);
    const response = await call(PATHS.folders);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { folders: { id: string; name: string }[]; limits: object };
    assert.deepEqual(body.folders.map((f) => f.id), ['fld_aaaaaaaaaa']);
    assert.ok(body.limits);
    assert.equal(seen[0]!.auth, `Bearer ${TOKEN}`);
  });

  it('passes a folder’s instructions on', async () => {
    answers['/api/open-artifacts.folders.update'] = () => ({ json: { folder: folder('fld_bbbbbbbbbb', { instructions: 'Dummy rule' }) } });
    const answer = await routesWith(TOKEN).call(PATHS.foldersUpdate, { method: 'POST', body: JSON.stringify({ id: 'fld_bbbbbbbbbb', instructions: 'Dummy rule', root: '/x' }) });
    assert.deepEqual(sent('/api/open-artifacts.folders.update'), { id: 'fld_bbbbbbbbbb', instructions: 'Dummy rule' });
    assert.equal(((await answer.json()) as { instructions?: string }).instructions, 'Dummy rule');
  });

  it('creates, renames, deletes and moves with only the fields a page may send', async () => {
    answers['/api/open-artifacts.folders.create'] = () => ({ json: { folder: folder('fld_bbbbbbbbbb', { name: 'New' }) } });
    answers['/api/open-artifacts.folders.update'] = () => ({ json: { folder: folder('fld_bbbbbbbbbb', { name: 'Renamed', etag: '2' }) } });
    answers['/api/open-artifacts.folders.delete'] = () => ({ json: { moved: { artifacts: 2, folders: 0 } } });
    answers['/api/open-artifacts.folders.move'] = () => ({ json: { kind: 'artifact', id: 'a1', folderId: 'fld_bbbbbbbbbb' } });
    const { call } = routesWith(TOKEN);
    const post = (path: string, body: unknown) => call(path, { method: 'POST', body: JSON.stringify(body) });

    const made = await post(PATHS.foldersCreate, { name: 'New', parentId: null, evil: 1 });
    assert.equal(((await made.json()) as { name: string }).name, 'New');
    assert.deepEqual(sent('/api/open-artifacts.folders.create'), { name: 'New', parentId: null });

    const renamed = await post(PATHS.foldersUpdate, { id: 'fld_bbbbbbbbbb', name: 'Renamed', etag: '1', root: '/x' });
    assert.equal(((await renamed.json()) as { name: string }).name, 'Renamed');
    assert.deepEqual(sent('/api/open-artifacts.folders.update'), { id: 'fld_bbbbbbbbbb', name: 'Renamed', etag: '1' });

    const deleted = await post(PATHS.foldersDelete, { id: 'fld_bbbbbbbbbb', contents: 'up' });
    assert.deepEqual(await deleted.json(), { moved: { artifacts: 2, folders: 0 } });
    assert.deepEqual(sent('/api/open-artifacts.folders.delete'), { id: 'fld_bbbbbbbbbb', contents: 'up' });

    const moved = await post(PATHS.foldersMove, { kind: 'artifact', id: 'a1', to: 'fld_bbbbbbbbbb', from: null });
    assert.equal(moved.status, 200);
    assert.deepEqual(sent('/api/open-artifacts.folders.move'), { kind: 'artifact', id: 'a1', to: 'fld_bbbbbbbbbb', from: null });
  });

  it("answers a refusal with the daemon's status, code and words", async () => {
    answers['/api/open-artifacts.folders.create'] = () => ({ status: 409, json: { code: 'folder_limit', message: 'Too many folders.' } });
    answers['/api/open-artifacts.folders.move'] = () => ({ status: 409, json: { code: 'moved_elsewhere', message: 'It moved.' } });
    const { call } = routesWith(TOKEN);
    const created = await call(PATHS.foldersCreate, { method: 'POST', body: JSON.stringify({ name: 'x' }) });
    assert.equal(created.status, 409);
    assert.deepEqual(await created.json(), { error: 'Too many folders.', code: 'folder_limit' });
    const moved = await call(PATHS.foldersMove, { method: 'POST', body: JSON.stringify({ kind: 'folder', id: 'f', to: null }) });
    assert.deepEqual(await moved.json(), { error: 'It moved.', code: 'moved_elsewhere' });
    const missing = await call(PATHS.foldersUpdate, { method: 'POST', body: JSON.stringify({ id: 'fld_zzzzzzzzzz', name: 'x' }) });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, 'not_found');
  });

  it("streams the daemon's folders/changed event as it is", async () => {
    const event = `data: ${JSON.stringify({ type: 'folders/changed' })}\n\n`;
    answers['/api/open-artifacts.events'] = () => ({ type: 'text/event-stream', body: event });
    const { call } = routesWith(TOKEN);
    assert.equal(await (await call(PATHS.events)).text(), event);
  });

  it("sends a folder's description, home page, source and follow, and a move's digest and publish", async () => {
    answers['/api/open-artifacts.folders.create'] = () => ({ json: { folder: folder('fld_bbbbbbbbbb', { name: 'deck' }) } });
    answers['/api/open-artifacts.folders.update'] = () => ({ json: { folder: folder('fld_bbbbbbbbbb', { description: 'About', home: 'a1' }) } });
    answers['/api/open-artifacts.folders.move'] = () => ({ json: {} });
    const { call } = routesWith(TOKEN);
    const post = (path: string, body: unknown) => call(path, { method: 'POST', body: JSON.stringify(body) });
    await post(PATHS.foldersCreate, { name: 'deck', parentId: null, source: { kind: 'project', project: '/p' }, follow: 'suggest', artifacts: ['a1'], description: 'x', root: '/x' });
    assert.deepEqual(sent('/api/open-artifacts.folders.create'), { name: 'deck', parentId: null, description: 'x', source: { kind: 'project', project: '/p' }, follow: 'suggest', artifacts: ['a1'] });
    const updated = await post(PATHS.foldersUpdate, { id: 'fld_bbbbbbbbbb', description: 'About', home: 'a1', follow: 'auto', evil: 1 });
    assert.equal(((await updated.json()) as { home: string }).home, 'a1');
    assert.deepEqual(sent('/api/open-artifacts.folders.update'), { id: 'fld_bbbbbbbbbb', description: 'About', home: 'a1', follow: 'auto' });
    await post(PATHS.foldersMove, { kind: 'artifact', id: 'a1', to: 'fld_bbbbbbbbbb', confirm: 'd1', publish: false });
    assert.deepEqual(sent('/api/open-artifacts.folders.move'), { kind: 'artifact', id: 'a1', to: 'fld_bbbbbbbbbb', confirm: 'd1', publish: false });
  });

  it("passes a move's preview on with the daemon's code", async () => {
    const preview = { gains: { people: 0, link: false }, loses: { people: 0, link: false }, from: null, to: 'Talks', digest: 'd1', sites: [{ site: 'a', name: 'A', url: '' }] };
    answers['/api/open-artifacts.folders.move'] = () => ({ status: 409, json: { code: 'move_preview_required', message: 'Confirm.', preview } });
    const { call } = routesWith(TOKEN);
    const moved = await call(PATHS.foldersMove, { method: 'POST', body: JSON.stringify({ kind: 'artifact', id: 'a1', to: 'fld_bbbbbbbbbb' }) });
    assert.equal(moved.status, 409);
    assert.deepEqual(await moved.json(), { error: 'Confirm.', code: 'move_preview_required', preview });
  });

  it("forwards a folder's suggestions and sharing routes with their method, and nothing else", async () => {
    answers['/api/open-artifacts.folders.share.status'] = () => ({ json: { folder: folder('fld_bbbbbbbbbb'), progress: {} } });
    answers['/api/open-artifacts.folders.share'] = (s) => ({ json: { got: JSON.parse(s.body.toString()) } });
    const { call } = routesWith(TOKEN);
    const ask = (route: string, input: unknown) => call(PATHS.folderCall, { method: 'POST', query: { route }, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    const status = await ask('folders.share.status', { query: { id: 'fld_bbbbbbbbbb' } });
    assert.equal(status.status, 200);
    assert.equal(seen[0]!.method, 'GET');
    assert.deepEqual(seen[0]!.query, { id: 'fld_bbbbbbbbbb' });
    const sent = await ask('folders.share', { body: { id: 'fld_bbbbbbbbbb', site: 'a', update: true } });
    assert.deepEqual(await sent.json(), { got: { id: 'fld_bbbbbbbbbb', site: 'a', update: true } });
    assert.equal(seen[1]!.method, 'POST');
    for (const name of ['folders.delete', 'sites', 'artifacts.delete', '']) assert.equal((await ask(name, {})).status, 400, name);
    assert.equal(seen.length, 2);
  });

  it('answers POST only on the write routes', () => {
    const { routes } = routesWith(TOKEN);
    assert.deepEqual(routes.get(PATHS.folderCall)!.methods, ['POST']);
    for (const path of [PATHS.foldersCreate, PATHS.foldersUpdate, PATHS.foldersDelete, PATHS.foldersMove]) assert.deepEqual(routes.get(path)!.methods, ['POST']);
    assert.deepEqual(routes.get(PATHS.folders)!.methods, ['GET']);
  });
});

describe('settings route', () => {
  const ask = (call: ReturnType<typeof routesWith>['call'], route: string, input?: unknown, method = 'POST') =>
    call(PATHS.settings, {
      method,
      query: { route },
      headers: { 'content-type': 'application/json' },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });

  it('forwards a GET route with its query and the token', async () => {
    answers['/api/open-artifacts.grants.list'] = () => ({ json: { grants: [] } });
    const { call } = routesWith(TOKEN);
    const response = await ask(call, 'grants.list', { query: { scope: 'all', n: 3 }, body: { ignored: true } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { grants: [] });
    assert.equal(seen[0]!.method, 'GET');
    assert.deepEqual(seen[0]!.query, { scope: 'all' });
    assert.equal(seen[0]!.body.length, 0);
  });

  it('forwards a POST route with its JSON body, an empty one when none is given', async () => {
    answers['/api/open-artifacts.models.set'] = (s) => ({ json: { ok: true, got: JSON.parse(s.body.toString()) } });
    const { call } = routesWith(TOKEN);
    const response = await ask(call, 'models.set', { body: { id: 'm1' } });
    assert.deepEqual(await response.json(), { ok: true, got: { id: 'm1' } });
    assert.equal(seen[0]!.method, 'POST');
    assert.equal(seen[0]!.type, 'application/json');
    await ask(call, 'models.set');
    assert.equal(seen[1]!.body.toString(), '{}');
  });

  it('forwards the sites routes of Settings → Sharing: the list (GET) and a change (POST)', async () => {
    answers['/api/open-artifacts.sites'] = () => ({ json: { enabled: true, sites: [], defaultSite: null, autoShare: 'manual' } });
    answers['/api/open-artifacts.sites.settings'] = (s) => ({ json: { got: JSON.parse(s.body.toString()) } });
    const { call } = routesWith(TOKEN);
    const list = await ask(call, 'sites', { query: { fresh: '1' } });
    assert.equal(list.status, 200);
    assert.deepEqual(((await list.json()) as { sites: unknown[] }).sites, []);
    assert.equal(seen[0]!.method, 'GET');
    assert.deepEqual(seen[0]!.query, { fresh: '1' });
    const change = await ask(call, 'sites.settings', { body: { site: 'official', enabled: false, stopShares: true } });
    assert.deepEqual(await change.json(), { got: { site: 'official', enabled: false, stopShares: true } });
    assert.equal(seen[1]!.method, 'POST');
  });

  it('refuses a name outside the table without calling the daemon', async () => {
    const { call } = routesWith(TOKEN);
    for (const name of ['artifacts.delete', 'models.list/../x', '__proto__', 'toString', '']) {
      const response = await ask(call, name, {});
      assert.equal(response.status, 400, name);
    }
    assert.equal(seen.length, 0);
  });

  it("keeps the daemon's status and words on a failure", async () => {
    answers['/api/open-artifacts.models.test'] = () => ({ status: 400, json: { code: 'invalid_argument', message: 'No such model.' } });
    answers['/api/open-artifacts.usage.summary'] = () => ({ status: 503, json: { message: 'Busy.' } });
    const { call } = routesWith(TOKEN);
    const bad = await ask(call, 'models.test', { body: {} });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'No such model.', code: 'invalid_argument' });
    const busy = await ask(call, 'usage.summary', {});
    assert.equal(busy.status, 503);
    assert.deepEqual(await busy.json(), { error: 'Busy.' });
  });

  it('does not update the runtime: it comes with the plugin', async () => {
    const { call } = routesWith(TOKEN);
    const response = await ask(call, 'runtime.update', { body: {} });
    assert.equal(response.status, 403);
    assert.match(((await response.json()) as { error: string }).error, /plugin/);
    assert.equal(seen.length, 0);
  });

  it('answers POST only', () => {
    const { routes } = routesWith(TOKEN);
    assert.deepEqual(routes.get(PATHS.settings)!.methods, ['POST']);
  });
});
