/**
 * Page artifacts in an artifact's object (`frames.ts`, `room.ts`, `room-host.ts`): the Node site's scenarios
 * (`packages/host/test/page-frames.test.ts`) on the Cloudflare pieces. Each artifact is an {@link ArtifactRoom} on the
 * SQLite file system, its people decided by {@link createProductRoomHost} over the catalog on the fake D1, the `page`
 * type from the build's table, the frame client's files from a fake assets binding.
 *
 * - the dispatch: `/page/<token>/` on the content host is the inner shell, a page host is the page, a socket answers
 *   with the inner shell's subprotocol;
 * - each role's level; one page host per principal (a share link's guest too), kept in the object's index;
 * - what a page host's holder cannot do: call the API, read another artifact, keep reading after access went or the
 *   epoch moved; the opaque part as a token opens nothing;
 * - a snapshot token (a remote agent's look): nobody at `view`, writes and the socket refused, on a page host of its own
 *   that ends with the token, and only while who asked for it may edit;
 * - the Worker's calls: actions, capabilities, writes handed to the open core, connections and refresh, stats, idle
 *   close, import by the marker, create, title, destroy (the index with it);
 * - no pages: nothing of the above (a page host is not routed here, the import refuses a page).
 *
 * `node:fs` is aliased to this package's file system as in `room-host.test.ts`.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installedTypeCsp } from '@openartifactsai/protocol';
import { tarGz } from '../../server-sdk/test/tar-fixture.ts';
import { testStorage, type TestStorage } from './sqlite.ts';
import { fakeD1 } from './d1-fake.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = join(here, '../../..');
const fsDir = join(repo, 'packages/host-cloudflare/src/fs/');
const repoUrl = pathToFileURL(repo).href;
const fsDirUrl = pathToFileURL(fsDir).href;
const editors = join(repo, 'dist/server');
const pageType = join(repo, 'artifact-types/page');

/** Why the room's scenarios do not run here, or false. */
const POSIX_ROOM = process.platform === 'win32' ? "the room's file system is POSIX, as in workerd, while the host code it runs (files.ts, the type server, the archive) joins paths with node:path, which is win32 on Windows" : false;

registerHooks({
  resolve(specifier, context, next) {
    // Matched on URLs, whose separator is `/` on every platform.
    const parent = context.parentURL ?? '';
    const aliased = parent.startsWith(repoUrl) && !parent.startsWith(fsDirUrl) && !parent.includes('/node_modules/') && !parent.includes('/packages/wasm-sheets/') && !parent.includes('/host-cloudflare/test/');
    if (aliased && (specifier === 'node:fs' || specifier === 'fs')) return { url: pathToFileURL(join(fsDir, 'index.ts')).href, shortCircuit: true };
    if (aliased && (specifier === 'node:fs/promises' || specifier === 'fs/promises')) return { url: pathToFileURL(join(fsDir, 'promises.ts')).href, shortCircuit: true };
    return next(specifier, context);
  },
});

type Host = typeof import('@openartifactsai/host');
type Rooms = typeof import('../src/room.ts');
type RoomHosts = typeof import('../src/room-host.ts');
type Frames = typeof import('../src/frames.ts');
type D1 = typeof import('../src/d1.ts');
type Archive = typeof import('@openartifactsai/type-server');
let core: Host;
let rooms: Rooms;
let roomHosts: RoomHosts;
let frames: Frames;
let d1: D1;
let archive: Archive;

const KEYS = ['p'.repeat(40)];
const CLIENT = ['runtime.js', 'imports.js', 'shell.js', 'comments.js', 'shell.css', 'comments.css', 'shell.html'];

/** The build's frame table for the tests: the real `page` type, a synthetic client under a versioned path. */
function frameBuild(): import('../src/frames.ts').FrameBuild {
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(pageType, path)] = readFileSync(path).toString('base64');
    }
  };
  walk(join(pageType, 'artifact-type'));
  return {
    types: [{ id: 'page', label: 'artifact-types/page', fingerprint: 'test0000test0000', manifest: JSON.parse(readFileSync(join(pageType, 'artifact-type.json'), 'utf8')), skill: 'Write index.html.', indexHtml: null, files, page: true }],
    client: { base: '/_open-artifacts/frame/test0000test0000/', files: CLIENT },
  };
}

const fetched: string[] = [];
const assets = {
  async fetch(request: Request): Promise<Response> {
    const path = decodeURIComponent(new URL(request.url).pathname);
    fetched.push(path);
    const client = /^\/_open-artifacts\/frame\/test0000test0000\/(.+)$/.exec(path);
    if (client) {
      const name = client[1]!;
      if (!CLIENT.includes(name)) return new Response(null, { status: 404 });
      return new Response(name === 'shell.html' ? '<!doctype html><title>inner shell</title><script src="./shell.js"></script>' : `/* ${name} */`);
    }
    const file = join(editors, path.replace(/^\/_open-artifacts\//, ''));
    if (!file.startsWith(editors) || !existsSync(file) || statSync(file).isDirectory()) return new Response(null, { status: 404 });
    return new Response(readFileSync(file));
  },
};

function sockets() {
  const made: Array<{ sent: string[]; closed: number | null; listeners: Record<string, Array<(e: unknown) => void>> }> = [];
  const pair = () => {
    const record = { sent: [] as string[], closed: null as number | null, listeners: {} as Record<string, Array<(e: unknown) => void>> };
    made.push(record);
    const server = {
      accept() {},
      send(message: string | ArrayBuffer | ArrayBufferView) {
        record.sent.push(typeof message === 'string' ? message : Buffer.from(message as ArrayBuffer).toString('utf8'));
      },
      close(code?: number) {
        record.closed = code ?? 1000;
      },
      addEventListener(type: string, listener: (e: unknown) => void) {
        (record.listeners[type] ??= []).push(listener);
      },
    };
    return [{ client: true }, server] as unknown as [unknown, import('../src/bridge/ws.ts').WorkersWebSocket];
  };
  return { made, pair };
}

async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

interface Answer {
  status: number;
  headers: Headers;
  body: string;
}

describe('page artifacts in an artifact\'s object', { skip: POSIX_ROOM }, () => {
  let config: import('@openartifactsai/host').HostConfig;
  let catalog: import('@openartifactsai/host').Catalog;
  const emitted: Array<{ name: string; payload: unknown }> = [];
  const hub = {
    async emit(name: string, payload: unknown) {
      emitted.push({ name, payload });
    },
    async online() {
      return false;
    },
  };
  type Principal = import('@openartifactsai/host').Principal;
  type ArtifactRow = import('@openartifactsai/host').ArtifactRow;
  type ArtifactRole = import('@openartifactsai/host').ArtifactRole;
  type UserRecord = import('@openartifactsai/host').UserRecord;
  let ada: UserRecord, bob: UserRecord, cam: UserRecord, eve: UserRecord;
  let page: ArtifactRow, other: ArtifactRow, board: ArtifactRow;
  let guest: Principal;

  interface Live {
    room: InstanceType<Rooms['ArtifactRoom']>;
    host: import('../src/room-host.ts').ProductRoomHost;
    ws: ReturnType<typeof sockets>;
    storage: TestStorage;
  }
  const live = new Map<string, Live>();
  let pagesOn: { types: import('../src/frames.ts').RoomFrameTypes; network: 'self' };

  const objectOf = async (artifact: ArtifactRow, files?: Record<string, string>, options: { pages?: boolean; idleCloseMs?: number } = {}): Promise<Live> => {
    const known = live.get(artifact.id);
    if (known) return known;
    const ws = sockets();
    let room: InstanceType<Rooms['ArtifactRoom']> | null = null;
    const host = roomHosts.createProductRoomHost({ config, catalog, hub, rootOf: (id) => room!.rootOf(id), ...(options.pages === false ? {} : { pages: pagesOn }) });
    const storage = testStorage();
    room = new rooms.ArtifactRoom({ storage, id: { toString: () => artifact.id, name: artifact.id } }, { ASSETS: assets }, {
      host: host.host,
      pair: ws.pair,
      upgraded: (_client, headers) => new Response(null, { status: 204, headers: { 'x-upgraded': '1', ...(headers ?? {}) } }),
      log: () => undefined,
      ...(options.idleCloseMs !== undefined ? { idleCloseMs: options.idleCloseMs } : {}),
    });
    if (files) await room.seed(artifact.id, files);
    const made = { room, host, ws, storage };
    live.set(artifact.id, made);
    return made;
  };
  const pageFiles = (artifact: ArtifactRow, text: string): Record<string, string> => ({
    '.artifact.json': JSON.stringify({ type: 'page', id: artifact.id, capabilities: { db: true, comments: true } }),
    'index.html': `<!doctype html><title>${artifact.title}</title><script src="app.js"></script>`,
    'app.js': `/* ${text} */`,
  });

  const user = (record: UserRecord): Principal => ({ kind: 'user', id: record.id, name: record.name, siteRole: record.siteRole });
  const contentHost = (id: string): string => new URL(core.contentOriginOf(config, id)).host;
  /** A request to the artifact's object, on any host (the Worker sends it with the artifact named). */
  const at = async (artifact: ArtifactRow, host: string, path: string, headers: Record<string, string> = {}, init: { method?: string; body?: string } = {}): Promise<Answer> => {
    const { room } = await objectOf(artifact);
    const answer = await room.fetch(new Request(`http://${host}${path}`, { method: init.method ?? 'GET', headers: { [rooms.ARTIFACT_HEADER]: artifact.id, ...headers }, ...(init.body ? { body: init.body } : {}) }));
    return { status: answer.status, headers: answer.headers, body: await answer.text() };
  };
  const shellPath = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole, claims: Partial<import('@openartifactsai/host').PageTokenClaims> = {}): Promise<string> => {
    const token = await core.signPageToken({ ...core.pageTokenClaims({ artifact: artifact.id, principal, role, grantsVersion: artifact.grantsVersion, epoch: await catalog.siteEpoch(), now: new Date() }), ...claims }, KEYS);
    return `/page/${encodeURIComponent(token)}/`;
  };
  /** A snapshot's shell path, as the site's MCP makes it. */
  const snapshotPath = async (artifact: ArtifactRow, principal: Principal, ttlSeconds?: number): Promise<string> =>
    `/page/${encodeURIComponent(await core.signPageToken(core.snapshotTokenClaims({ artifact: artifact.id, principal, grantsVersion: artifact.grantsVersion, epoch: await catalog.siteEpoch(), now: new Date(), ...(ttlSeconds ? { ttlSeconds } : {}) }), KEYS))}/`;
  /** Both addresses of a snapshot of `page`, read: the shell's and the page's. */
  const both = async (path: string, host: string, ver: string): Promise<number[]> => [(await at(page, contentHost(page.id), `${path}api/frame/session`)).status, (await at(page, host, `/_f/${ver}/app.js`)).status];
  const openSnapshot = async (path: string): Promise<{ host: string; ver: string }> => {
    const answer = await at(page, contentHost(page.id), `${path}api/frame/session`);
    assert.equal(answer.status, 200, answer.body);
    const session = JSON.parse(answer.body) as Record<string, any>;
    return { host: new URL(session.contentOrigin as string).host, ver: String(session.ver) };
  };
  const sessionOf = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole): Promise<Record<string, any>> => {
    const answer = await at(artifact, contentHost(artifact.id), `${await shellPath(artifact, principal, role)}api/frame/session`);
    assert.equal(answer.status, 200, answer.body);
    return JSON.parse(answer.body) as Record<string, any>;
  };
  const pageHostFor = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole): Promise<{ host: string; ver: string }> => {
    const session = await sessionOf(artifact, principal, role);
    return { host: new URL(session.contentOrigin as string).host, ver: String(session.ver) };
  };

  before(async () => {
    core = await import('@openartifactsai/host');
    rooms = await import('../src/room.ts');
    roomHosts = await import('../src/room-host.ts');
    frames = await import('../src/frames.ts');
    d1 = await import('../src/d1.ts');
    archive = await import('@openartifactsai/type-server');
    config = {
      appOrigin: 'http://localhost:8787',
      contentOrigin: 'http://{id}.content.localhost:8787',
      signingKeys: KEYS,
      auth: [{ kind: 'owner-key' }],
      owners: [],
      signup: 'invite',
      linkMaxRole: 'editor',
      publicAccess: true,
    };
    pagesOn = { types: frames.bundledFrameTypes(frameBuild(), (request) => assets.fetch(request)), network: 'self' };
    const driver = d1.d1Driver(fakeD1());
    await d1.ensureMigrated(driver, {});
    catalog = new core.Catalog(driver, { signingKeys: KEYS });
    ada = await catalog.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true });
    bob = await catalog.createUser({ name: 'Bob' });
    cam = await catalog.createUser({ name: 'Cam' });
    eve = await catalog.createUser({ name: 'Eve' });
    page = await catalog.createArtifact({ type: 'page', title: 'Poll', ownerUser: ada.id, generalAccess: 'link' });
    other = await catalog.createArtifact({ type: 'page', title: 'Other', ownerUser: ada.id });
    board = await catalog.createArtifact({ type: 'whiteboard', title: 'Board', ownerUser: ada.id });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: cam.id, role: 'commenter', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
    const { link } = await catalog.createLink(page.id, 'commenter');
    const joined = (await catalog.joinGuest(link.id, 'Gus')).guest;
    guest = { kind: 'guest', id: joined.id, name: joined.name, link: joined.linkId, artifact: page.id };
    page = (await catalog.getArtifact(page.id))!;
    await objectOf(page, pageFiles(page, 'poll'));
    await objectOf(other, pageFiles(other, 'secret'));
  });

  after(async () => {
    for (const { room } of live.values()) await room.destroy().catch(() => undefined);
  });

  it('dispatches /page/<token>/ to the inner shell, with a CSP that frames page hosts only; no slash → 302', async () => {
    const path = await shellPath(page, user(ada), 'owner');
    const shell = await at(page, contentHost(page.id), path);
    assert.equal(shell.status, 200, shell.body);
    assert.match(shell.body, /inner shell/);
    assert.match(shell.headers.get('content-security-policy') ?? '', /frame-src[^;]*http:\/\/\*\.content\.localhost:8787/);
    assert.equal(shell.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(shell.headers.get('cache-control'), 'no-store');
    const bare = await at(page, contentHost(page.id), path.slice(0, -1));
    assert.equal(bare.status, 302);
    assert.equal(bare.headers.get('location'), `${path.split('/')[2]}/`);
    // The client's files came from the versioned assets path, once per isolate.
    assert.ok(fetched.includes('/_open-artifacts/frame/test0000test0000/runtime.js'));
    const script = await at(page, contentHost(page.id), `${path}shell.js`);
    assert.equal(script.body, '/* shell.js */');
  });

  it("says in Server-Timing how long each phase of a page's answer took, names and durations only (#285)", async () => {
    const PHASES = ['enter', 'boot', 'place', 'open', 'answer', 'total'];
    const phasesOf = (answer: Answer): string[] => {
      const header = answer.headers.get('server-timing');
      assert.ok(header, `a Server-Timing header (HTTP ${answer.status})`);
      const entries = header.split(', ');
      for (const entry of entries) assert.match(entry, /^[a-z][a-z0-9-]*;dur=\d+(\.\d)?$/, entry);
      return entries.map((entry) => entry.split(';')[0]!);
    };
    const path = await shellPath(page, user(ada), 'owner');
    // The inner shell's document, one of its files, and its session: each through the artifact's object.
    for (const rest of ['', 'shell.js', 'api/frame/session']) {
      const answer = await at(page, contentHost(page.id), `${path}${rest}`);
      assert.equal(answer.status, 200, answer.body);
      assert.deepEqual(phasesOf(answer), PHASES, rest || 'the document');
    }
    // The page's own files, on its page host.
    const { host, ver } = await pageHostFor(page, user(bob), 'viewer');
    const file = await at(page, host, `/_f/${ver}/app.js`);
    assert.equal(file.status, 200, file.body);
    assert.deepEqual(phasesOf(file), PHASES);
    // A refusal says nothing about how long finding out took; nor does the redirect to the trailing slash.
    const refused = await at(page, contentHost(page.id), '/page/not-a-token/shell.js');
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get('server-timing'), null);
    const bare = await at(page, contentHost(page.id), path.slice(0, -1));
    assert.equal(bare.status, 302);
    assert.equal(bare.headers.get('server-timing'), null);
  });

  it('gives each role its level; one page host per principal, a guest\'s too, kept in the object\'s index', async () => {
    const levels: Array<[Principal, ArtifactRole, boolean, boolean, boolean]> = [
      [user(ada), 'owner', true, true, true],
      [user(eve), 'editor', false, true, true],
      [user(cam), 'commenter', false, false, true],
      [user(bob), 'viewer', false, false, false],
      [guest, 'commenter', false, false, true],
    ];
    const hosts = new Set<string>();
    for (const [who, role, owner, edits, comments] of levels) {
      const session = await sessionOf(page, who, role);
      assert.equal(session.me.isOwner, owner, role);
      assert.equal('outsideLinks' in session, false, 'the site\'s own page type: links open in a new tab');
      assert.equal(session.me.canEdit, edits, role);
      assert.equal(session.comments.available, comments, role);
      assert.deepEqual(session.outerOrigins, [config.appOrigin]);
      const host = new URL(session.contentOrigin as string).host;
      assert.equal(core.pageHostOf(config, host)?.id, page.id);
      assert.equal(host.includes('v1.'), false);
      hosts.add(host);
    }
    assert.equal(hosts.size, 5, 'one page host per principal');
    const { storage } = live.get(page.id)!;
    const rows = storage.db.prepare(`SELECT kind, id FROM ${frames.PAGE_HOSTS_TABLE}`).all() as Array<{ kind: string; id: string }>;
    assert.equal(rows.length, 5);
    assert.ok(rows.some((r) => r.kind === 'guest' && r.id === (guest as { id: string }).id), 'the guest\'s page host is kept');
    // The token's role is a hint: a viewer's token with an editor role claimed is still a viewer's level.
    assert.equal((await sessionOf(page, user(bob), 'editor')).me.canEdit, false);
  });

  it('the Dev panel: the artifact\'s own owner alone, only where the artifact declares it, never with a link or public access', async () => {
    const made = await catalog.createArtifact({ type: 'page', title: 'Dev', ownerUser: ada.id });
    const { room, host: roomHost } = await objectOf(made, {
      '.artifact.json': JSON.stringify({ type: 'page', id: made.id, capabilities: { db: true, dev: true } }),
      'index.html': '<!doctype html><title>Dev</title>',
      'db/duvidas/q1.json': JSON.stringify({ order: 1, q: 'Which one?', why: 'To go on.', options: ['A', 'B'], rec: 1, conf: 'certo', answer: '' }),
      'db/duvidas/q2.json': JSON.stringify({ order: 2, q: 'Done already', answer: 'Yes' }),
    });
    await catalog.upsertGrant({ artifactId: made.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: made.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    const sid = await catalog.createUser({ name: 'Sid', siteRole: 'admin' });

    // The artifact as the catalog has it now; a sharing change reaches the object as a refresh, which forgets at once.
    const now = async (): Promise<ArtifactRow> => (await catalog.getArtifact(made.id))!;
    const shared = (): void => roomHost.invalidate(made.id);
    const session = async (principal: Principal, role: ArtifactRole): Promise<Record<string, any>> => sessionOf(await now(), principal, role);
    const read = async (principal: Principal, role: ArtifactRole): Promise<Answer> => {
      const artifact = await now();
      return at(artifact, contentHost(made.id), `${await shellPath(artifact, principal, role)}api/frame/dev/duvidas`);
    };
    const readWork = async (principal: Principal, role: ArtifactRole): Promise<Answer> => {
      const artifact = await now();
      return at(artifact, contentHost(made.id), `${await shellPath(artifact, principal, role)}api/frame/dev/andamento`);
    };
    /** The sha256 the owner last read the open question with. */
    let sha = '';
    /** An answer to the open question, sent to the inner shell's own origin as its panel sends it. */
    const write = async (principal: Principal, role: ArtifactRole, text: string): Promise<Answer> => {
      const artifact = await now();
      return at(artifact, contentHost(made.id), `${await shellPath(artifact, principal, role)}api/frame/dev/duvidas/answer`, { origin: core.contentOriginOf(config, made.id), 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ id: 'q1', answer: text, if_match: sha }) });
    };
    /** The owner's notes, read, or one written (`text`), as the panel does it. */
    const notes = async (principal: Principal, role: ArtifactRole, text?: string): Promise<Answer> => {
      const artifact = await now();
      const path = `${await shellPath(artifact, principal, role)}api/frame/dev/notes`;
      if (text === undefined) return at(artifact, contentHost(made.id), path);
      return at(artifact, contentHost(made.id), path, { origin: core.contentOriginOf(config, made.id), 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ text }) });
    };
    /** The owner is offered the panel and reads the one open question. */
    const on = async (why: string): Promise<void> => {
      assert.deepEqual((await session(user(ada), 'owner')).dev, { duvidas: true }, why);
      const answer = await read(user(ada), 'owner');
      assert.equal(answer.status, 200, `${why}: ${answer.body}`);
      const { items, ...counts } = JSON.parse(answer.body);
      // `db` is declared, so the owner may answer: the question carries the version an answer is written over.
      const [{ sha256, ...question }] = items;
      assert.match(sha256, /^[0-9a-f]{64}$/, why);
      sha = sha256;
      // The agent's work is the owner's to read too (none was written here).
      const work = await readWork(user(ada), 'owner');
      assert.equal(work.status, 200, `${why}: ${work.body}`);
      assert.deepEqual(JSON.parse(work.body), { items: [], total: 0, counts: { voce: 0, fazendo: 0, fila: 0, feito: 0 }, documents: 0, read: null }, why);
      assert.deepEqual({ items: [question, ...items.slice(1)], ...counts }, { items: [{ id: 'q1', order: 1, q: 'Which one?', why: 'To go on.', options: ['A', 'B'], rec: 1, conf: 'certo' }], total: 1, documents: 2 }, why);
    };
    /** Someone is told nothing of the panel, and the read is refused with nothing of the questions in it. */
    const off = async (principal: Principal, role: ArtifactRole, why: string): Promise<void> => {
      const seen = await session(principal, role);
      assert.equal('dev' in seen, false, `${why}: the session names no panel`);
      assert.equal('dev' in seen.capabilities, false, `${why}: nor the declaration`);
      const answer = await read(principal, role);
      assert.equal(answer.status, 403, `${why}: ${answer.body}`);
      assert.doesNotMatch(answer.body, /Which one|items|total|documents/, why);
      // Nor the agent's work.
      const work = await readWork(principal, role);
      assert.equal(work.status, 403, `${why}: ${work.body}`);
      assert.doesNotMatch(work.body, /items|total|documents/, why);
      // Nor may they answer it, with the version its owner last read: refused the same way, and (the owner's next
      // read still finds the question open) nothing is written.
      const written = await write(principal, role, 'B');
      assert.equal(written.status, 403, `${why}: ${written.body}`);
      assert.doesNotMatch(written.body, /Which one|answeredAt/, why);
      // Nor read or write its owner's notes.
      for (const refused of [await notes(principal, role), await notes(principal, role, 'Not theirs')]) {
        assert.equal(refused.status, 403, `${why}: ${refused.body}`);
        assert.doesNotMatch(refused.body, /"open"|"id"|createdAt/, why);
      }
    };

    await on('the owner of a restricted artifact that declares dev');
    // Only the owner: not an editor, not a viewer, and not a site admin, whom the site gives the owner role.
    await off(user(eve), 'editor', 'an editor');
    await off(user(bob), 'viewer', 'a viewer');
    assert.equal((await session(user(sid), 'owner')).me.isOwner, true, 'a site admin is an owner to the page');
    await off(user(sid), 'owner', 'a site admin who does not own the artifact');
    await on('sharing it by name changed nothing for the owner');

    // Only where the artifact declares it.
    assert.equal(await room.setCapabilities({ db: true }), true);
    await off(user(ada), 'owner', 'the artifact does not declare dev');
    assert.equal(await room.setCapabilities({ db: true, dev: true }), true);
    await on('declared again');

    // Never on an artifact a link or public access reaches: not for its owner either.
    for (const general of ['public', 'link'] as const) {
      await catalog.setGeneralAccess(made.id, general);
      shared();
      await off(user(ada), 'owner', `general access ${general}: the owner`);
      await off(user(eve), 'editor', `general access ${general}: an editor`);
    }
    await catalog.setGeneralAccess(made.id, 'public');
    shared();
    await off({ kind: 'anonymous' }, 'viewer', 'a public artifact\'s visitor');
    await catalog.setGeneralAccess(made.id, 'restricted');
    shared();
    await on('restricted again');

    // Nor in a folder a link opens, at any depth above it.
    const outer = await catalog.createFolder({ name: 'Outer', createdBy: ada.id });
    const inner = await catalog.createFolder({ name: 'Inner', parentId: outer.id, createdBy: ada.id });
    await catalog.moveArtifactToFolder(made.id, inner.id);
    shared();
    await on('in restricted folders');
    await catalog.setFolderGeneralAccess(outer.id, 'link');
    shared();
    await off(user(ada), 'owner', 'a folder above it is shared by a link');
    await catalog.setFolderGeneralAccess(outer.id, 'restricted');
    shared();
    await on('the folder is restricted again');

    // The page's own host reads files only: the route is not there.
    const { host } = await pageHostFor(await now(), user(ada), 'owner');
    const fromPage = await at(await now(), host, '/api/frame/dev/duvidas');
    assert.ok(fromPage.status >= 400, `the page host answered ${fromPage.status}`);
    assert.doesNotMatch(fromPage.body, /Which one/);

    // After every refusal above the question is as it was. Its owner answers it, and it leaves the list.
    await on('before the owner answers');
    const answered = await write(user(ada), 'owner', 'B');
    assert.equal(answered.status, 200, answered.body);
    assert.deepEqual(Object.keys(JSON.parse(answered.body) as object).sort(), ['answeredAt', 'id']);
    assert.deepEqual(JSON.parse((await read(user(ada), 'owner')).body), { items: [], total: 0, documents: 2 });
    // The same answer again: the version it was read with is gone.
    assert.equal((await write(user(ada), 'owner', 'A')).status, 409);

    // No refused note was written. The owner writes one, and reads it back.
    assert.deepEqual(JSON.parse((await notes(user(ada), 'owner')).body), { open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos: false });
    const noted = await notes(user(ada), 'owner', 'The title overlaps the menu');
    assert.equal(noted.status, 200, noted.body);
    const mine = JSON.parse((await notes(user(ada), 'owner')).body) as { open: { id: string; text: string; status: string }[] };
    assert.deepEqual(mine.open.map((n) => [n.id, n.text, n.status]), [[(JSON.parse(noted.body) as { id: string }).id, 'The title overlaps the menu', 'new']]);
  });

  it('with OA_PAGE_CDN_ORIGINS the page host lets scripts, stylesheets and fonts load from them, and nothing more', async () => {
    const cdn = ['https://cdn.jsdelivr.net'];
    const kept = config;
    config = { ...config, pageCdnOrigins: cdn };
    try {
      const loading = await catalog.createArtifact({ type: 'page', title: 'Three', ownerUser: ada.id });
      await objectOf(loading, { '.artifact.json': JSON.stringify({ type: 'page', id: loading.id }), 'index.html': '<!doctype html><title>Three</title>', 'app.js': '/* three */' });
      const { host, ver } = await pageHostFor(loading, user(ada), 'owner');
      const script = await at(loading, host, `/_f/${ver}/app.js`);
      assert.equal(script.status, 200, script.body);
      assert.equal(script.headers.get('content-security-policy'), installedTypeCsp([], cdn));
    } finally {
      config = kept;
    }
  });

  it("sample: the viewer's Shell answers it (OA_SAMPLE=viewer-key, the default); with OA_SAMPLE=off it is not served", async () => {
    const files = (artifact: ArtifactRow): Record<string, string> => ({
      '.artifact.json': JSON.stringify({ type: 'page', id: artifact.id, capabilities: { sample: {} } }),
      'index.html': '<!doctype html><title>Ask</title>',
    });
    const asking = await catalog.createArtifact({ type: 'page', title: 'Ask', ownerUser: ada.id });
    await objectOf(asking, files(asking));
    const on = await sessionOf(asking, user(ada), 'owner');
    assert.equal(on.sampleBy, 'shell');
    assert.ok((on.grants as string[]).includes('sample'));
    const kept = config;
    config = { ...config, sample: { mode: 'off' } };
    try {
      const quiet = await catalog.createArtifact({ type: 'page', title: 'Quiet', ownerUser: ada.id });
      await objectOf(quiet, files(quiet));
      const off = await sessionOf(quiet, user(ada), 'owner');
      assert.equal(off.sampleBy, undefined);
      assert.equal((off.grants as string[]).includes('sample'), false);
      assert.ok(off.stubs.sample, 'sample answers as not served');
    } finally {
      config = kept;
    }
  });

  it('serves the page on its page host, read only, with the network policy\'s CSP; a guest\'s page host works after the object forgot it', async () => {
    const { host, ver } = await pageHostFor(page, user(bob), 'viewer');
    const index = await at(page, host, '/');
    assert.equal(index.status, 302);
    assert.equal(index.headers.get('location'), `/_f/${ver}/`);
    const script = await at(page, host, `/_f/${ver}/app.js`);
    assert.equal(script.status, 200, script.body);
    assert.equal(script.body, '/* poll */');
    assert.equal(script.headers.get('content-security-policy'), installedTypeCsp([]));
    const runtime = await at(page, host, '/_runtime/open-artifacts-frame.js');
    assert.equal(runtime.status, 200);
    // A new instance of the object on the same storage (an eviction, then a request): it reads the index from its
    // storage, so the guest's page host (which the catalog cannot work out again) still opens. It serves from now on.
    const guestHost = await pageHostFor(page, guest, 'commenter');
    const { storage } = live.get(page.id)!;
    const ws = sockets();
    let again: InstanceType<Rooms['ArtifactRoom']> | null = null;
    const host2 = roomHosts.createProductRoomHost({ config, catalog, hub, rootOf: (id) => again!.rootOf(id), pages: pagesOn });
    again = new rooms.ArtifactRoom({ storage, id: { toString: () => page.id, name: page.id } }, { ASSETS: assets }, {
      host: host2.host,
      pair: ws.pair,
      upgraded: (_client, headers) => new Response(null, { status: 204, headers: { 'x-upgraded': '1', ...(headers ?? {}) } }),
      log: () => undefined,
    });
    live.set(page.id, { room: again, host: host2, ws, storage });
    const answer = await at(page, guestHost.host, `/_f/${guestHost.ver}/app.js`);
    assert.equal(answer.status, 200, answer.body);
  });

  it('a page host cannot reach the API or another artifact; the opaque part is no page token', async () => {
    const ownerPath = await shellPath(page, user(ada), 'owner');
    const { host, ver } = await pageHostFor(page, user(ada), 'owner');
    for (const path of [`${ownerPath}api/frame/session`, '/api/frame/session', ownerPath]) {
      const answer = await at(page, host, path);
      assert.ok(answer.status >= 400, `${path} → ${answer.status}`);
      assert.equal(answer.body.includes('"grants"'), false);
    }
    assert.equal((await at(page, host, `/_f/${ver}/x`, { upgrade: 'websocket' })).status, 403, 'no socket on a page host');
    // Its opaque part under the other artifact's id label: nobody's (sent to that artifact's object).
    const opaque = core.pageHostOf(config, host)!.opaque;
    const forged = new URL(core.pageOriginOf(config, other.id, opaque)).host;
    assert.equal((await at(other, forged, `/_f/${ver}/app.js`)).status, 403);
    // A page host sent to another artifact's object (a Worker mistake): refused, not served from that object.
    assert.equal((await at(other, host, `/_f/${ver}/app.js`)).status, 403);
    assert.equal((await at(page, contentHost(page.id), `/page/${opaque}/api/frame/session`)).status, 403);
    // Another artifact's token on this content host.
    assert.equal((await at(page, contentHost(page.id), `${await shellPath(other, user(ada), 'owner')}api/frame/session`)).status, 403);
    // Someone with no access.
    const stranger = await catalog.createUser({ name: 'Zed' });
    assert.equal((await at(page, contentHost(page.id), `${await shellPath(page, user(stranger), 'viewer')}api/frame/session`)).status, 403);
  });

  it('a snapshot token opens the page as nobody at view, on its own page host, and writes nothing', async () => {
    const own = await pageHostFor(page, user(ada), 'owner');
    const ownerPath = await shellPath(page, user(ada), 'owner');
    const cap = async (path: string, name: string, method: string, args: unknown): Promise<any> => JSON.parse((await at(page, contentHost(page.id), `${path}api/frame/cap`, { origin: core.contentOriginOf(config, page.id), 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ cap: name, method, args: [args], client: '' }) })).body);
    assert.deepEqual(await cap(ownerPath, 'db', 'set', { path: 'votes/a', data: { n: 1 } }), { result: {} });
    const path = await snapshotPath(page, user(ada));
    const shell = await at(page, contentHost(page.id), path);
    assert.equal(shell.status, 200, shell.body);
    const answer = await at(page, contentHost(page.id), `${path}api/frame/session`);
    assert.equal(answer.status, 200, answer.body);
    const session = JSON.parse(answer.body) as Record<string, any>;
    assert.deepEqual([session.me.id, session.me.canEdit, session.snapshot, session.events], ['snapshot', false, true, false]);
    assert.equal(answer.body.includes(ada.id) || /Ada/.test(answer.body), false, 'not who asked for it');
    const host = new URL(session.contentOrigin as string).host;
    assert.notEqual(host, own.host);
    const script = await at(page, host, `/_f/${session.ver}/app.js`);
    assert.equal(script.body, '/* poll */');
    for (const reply of [shell, answer, script]) {
      assert.equal(reply.headers.get('cache-control'), 'no-store');
      assert.match(reply.headers.get('x-robots-tag') ?? '', /noindex/);
    }
    const { room } = live.get(page.id)!;
    const before = await room.manifest();
    assert.equal((await cap(path, 'db', 'get', { path: 'votes/a' })).result.data.n, 1);
    for (const [name, method, args] of [['db', 'set', { path: 'votes/a', data: { n: 2 } }], ['artifact', 'publish', { files: { 'index.html': { text: 'x' } } }], ['comments', 'create', { text: 'hi' }], ['room', 'broadcast', { topic: 't', data: 1 }]] as const) assert.ok((await cap(path, name, method, args)).error, `${name}.${method}`);
    for (const name of ['upload?type=image/gif', 'agent', 'activity', 'sample', 'mcp/call']) {
      assert.equal((await at(page, contentHost(page.id), `${path}api/frame/${name}`, { origin: core.contentOriginOf(config, page.id), 'content-type': 'application/json' }, { method: 'POST', body: '{}' })).status, 403, name);
    }
    assert.equal((await at(page, contentHost(page.id), `${path}api/frame/events?c=client-1234`, { upgrade: 'websocket', connection: 'Upgrade', origin: core.contentOriginOf(config, page.id) })).status, 403, 'no socket');
    assert.equal((await at(page, contentHost(page.id), `${path}api/frame/events?c=client-1234`)).status, 403, 'no event stream');
    assert.deepEqual(await room.manifest(), before);
    assert.equal((await cap(ownerPath, 'db', 'get', { path: 'votes/a' })).result.data.n, 1);
    // Another artifact: by its token, or by its page host's opaque part under the other's name.
    assert.equal((await at(other, contentHost(other.id), `${path}api/frame/session`)).status, 403);
    const forged = new URL(core.pageOriginOf(config, other.id, core.pageHostOf(config, host)!.opaque)).host;
    assert.equal((await at(other, forged, `/_f/${session.ver}/app.js`)).status, 403);
  });

  it('a snapshot token ends at its expiry and with its maker\'s edit access, on both addresses; a viewer\'s opens nothing', async () => {
    for (const who of [bob, cam]) assert.equal((await at(page, contentHost(page.id), `${await snapshotPath(page, user(who))}api/frame/session`)).status, 403);
    const short = await snapshotPath(page, user(ada), 6);
    const opened = await openSnapshot(short);
    assert.deepEqual(await both(short, opened.host, opened.ver), [200, 200]);
    const table = (): number => Number((live.get(page.id)!.storage.db.prepare(`SELECT count(*) AS n FROM ${frames.SNAPSHOT_HOSTS_TABLE} WHERE exp <= ?`).get(Math.floor(Date.now() / 1000)) as { n: number }).n);
    await new Promise((done) => setTimeout(done, 6100));
    assert.deepEqual(await both(short, opened.host, opened.ver), [403, 403]);
    assert.ok(table() >= 1);
    const kim = await catalog.createUser({ name: 'Kim' });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: kim.id, role: 'editor', createdBy: ada.id });
    const path = await snapshotPath(page, user(kim));
    const hers = await openSnapshot(path);
    assert.equal(table(), 0, 'the ones that ended went with the next one made');
    assert.deepEqual(await both(path, hers.host, hers.ver), [200, 200]);
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: kim.id, role: 'viewer', createdBy: ada.id });
    // The site tells the room of every sharing change; what it is not told of, it forgets within ACCESS_MAX_AGE_MS.
    await live.get(page.id)!.host.refresh(live.get(page.id)!.room, page.id);
    assert.deepEqual(await both(path, hers.host, hers.ver), [403, 403]);
    await catalog.removeGrant(page.id, 'user', kim.id);
  });

  it('a new site epoch ends a snapshot address', async () => {
    const path = await snapshotPath(page, user(ada));
    const opened = await openSnapshot(path);
    assert.deepEqual(await both(path, opened.host, opened.ver), [200, 200]);
    await catalog.bumpSiteEpoch();
    live.get(page.id)!.host.invalidate(page.id);
    assert.deepEqual(await both(path, opened.host, opened.ver), [403, 403]);
    const next = await snapshotPath(page, user(ada));
    const reopened = await openSnapshot(next);
    assert.notEqual(reopened.host, opened.host);
    assert.deepEqual(await both(next, reopened.host, reopened.ver), [200, 200]);
  });

  it('a snapshot token ends with the agent token that asked for it', async () => {
    const issued = await catalog.issueAgentToken({ userId: ada.id, label: 'Agent', scopes: ['artifacts.read'], accessTtlMs: 3600_000 });
    const agent = { kind: 'agent', id: issued.token.id, label: 'Agent' } as Principal;
    const path = await snapshotPath(page, agent);
    const opened = await openSnapshot(path);
    assert.deepEqual(await both(path, opened.host, opened.ver), [200, 200]);
    await catalog.revokeAgentToken(issued.token.id);
    // A revocation is not a sharing change: the room forgets its cached answer within 2 s; here at once.
    live.get(page.id)!.host.invalidate(page.id);
    assert.deepEqual(await both(path, opened.host, opened.ver), [403, 403]);
  });

  it('opens a socket with the inner shell\'s subprotocol; refresh ends it when the role moved, and the page host reads nothing after', async () => {
    const path = await shellPath(page, user(cam), 'commenter');
    const { host, ver } = await pageHostFor(page, user(cam), 'commenter');
    const { room, host: roomHost, ws } = live.get(page.id)!;
    const answer = await at(page, contentHost(page.id), `${path}api/frame/events?c=client-1234`, { upgrade: 'websocket', connection: 'Upgrade', origin: core.contentOriginOf(config, page.id) });
    assert.equal(answer.headers.get('x-upgraded'), '1', answer.body);
    assert.equal(answer.headers.get('sec-websocket-protocol'), 'baoyu-sse');
    const socket = ws.made.at(-1)!;
    await until(() => socket.sent.length > 0);
    assert.ok(room.connected().some((ref) => ref.id === cam.id));
    assert.ok((await room.stats()).connections >= 1);
    assert.equal((await room.stats()).open >= 1, true);
    await catalog.removeGrant(page.id, 'user', cam.id);
    const { dropped } = await roomHost.refresh(room, page.id);
    assert.equal(dropped, 1);
    assert.equal(socket.closed, 4001);
    assert.equal(room.connected().some((ref) => ref.id === cam.id), false);
    assert.equal((await at(page, host, `/_f/${ver}/app.js`)).status, 403);
  });

  it('a new site epoch retires every page host', async () => {
    const { host, ver } = await pageHostFor(page, user(eve), 'editor');
    assert.equal((await at(page, host, `/_f/${ver}/app.js`)).status, 200);
    await catalog.bumpSiteEpoch();
    live.get(page.id)!.host.invalidate(page.id);
    assert.equal((await at(page, host, `/_f/${ver}/app.js`)).status, 403);
    const fresh = await pageHostFor(page, user(eve), 'editor');
    assert.notEqual(fresh.host, host);
    assert.equal((await at(page, fresh.host, `/_f/${fresh.ver}/app.js`)).status, 200);
  });

  it('keeps a page’s tasks: the owner changes them, a viewer without comments learns nothing, an agent as the Worker says', async () => {
    const made = await catalog.createArtifact({ type: 'page', title: 'Tasks', ownerUser: ada.id });
    const { room } = await objectOf(made, { '.artifact.json': JSON.stringify({ type: 'page', id: made.id, capabilities: {} }), 'index.html': '<!doctype html><title>Tasks</title>' });
    await catalog.upsertGrant({ artifactId: made.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: made.id, subjectKind: 'user', subject: cam.id, role: 'commenter', createdBy: ada.id });
    const ask = async (who: Principal, role: ArtifactRole, body?: unknown, query = ''): Promise<Answer> => {
      const path = `${await shellPath(made, who, role)}api/frame/tasks${query}`;
      return body ? at(made, contentHost(made.id), path, { origin: core.contentOriginOf(config, made.id), 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify(body) }) : at(made, contentHost(made.id), path);
    };
    const by = { kind: 'agent', id: 'agt_1', name: 'Desk', via: 'site', user: 'Ada' };
    await room.action('open-artifacts.tasks.create', { title: 'Trocar o topo', by, declared: 'Bot' });
    await room.action('open-artifacts.tasks.comment', { task: 'T-1', text: 'Comecei', by });
    const done = await ask(user(ada), 'owner', { op: 'finish', task: 'T-1', text: 'Vi, ficou bom' });
    assert.equal(done.status, 200, done.body);
    const { task } = JSON.parse(done.body);
    assert.deepEqual(task.history.map((e: { who: { kind: string }; after: { state: string } | null }) => [e.who.kind, e.after?.state]), [['agent', 'aberta'], ['agent', undefined], ['agent', 'fazendo'], ['owner', 'feita']]);
    const listed = await ask(user(cam), 'commenter', undefined, '?all=1');
    assert.deepEqual([listed.status, JSON.parse(listed.body).tasks.length, JSON.parse(listed.body).can_write], [200, 1, false]);
    assert.equal((await ask(user(cam), 'commenter', { op: 'reopen', task: 'T-1' })).status, 403);
    assert.equal((await ask(user(bob), 'viewer')).status, 403);
    await assert.rejects(room.action('open-artifacts.tasks.create', { title: 'Sem autor' }), (error: { code?: string }) => error.code === 'invalid_argument');
    await assert.rejects(room.writeFiles([{ path: '_tasks.json', content: Buffer.from('{}').toString('base64') }], 'test'));
    assert.equal(((await room.action('open-artifacts.tasks.list', { task: 'T-1' })) as { task: { state: string } }).task.state, 'feita');
  });

  it('runs the frame actions for the Worker; an unknown one is unknown_action', async () => {
    const { room } = live.get(page.id)!;
    const info = (await room.action('info', {})) as Record<string, unknown>;
    assert.ok(info && typeof info === 'object');
    await assert.rejects(room.action('nope', {}), (error: { code?: string; status?: number }) => error.code === 'unknown_action' && error.status === 404);
  });

  it('capabilities: read, set (the marker and the open core), unchanged is no change, too large and a non-page refused', async () => {
    const { room } = live.get(page.id)!;
    assert.deepEqual(await room.capabilities(), { db: true, comments: true });
    assert.equal(await room.setCapabilities({ db: true, identity: true }), true);
    assert.equal(await room.setCapabilities({ db: true, identity: true }), false);
    const read = await room.readFile('.artifact.json');
    const saved = JSON.parse(Buffer.from(read!.bytes).toString('utf8')) as { type: string; capabilities: unknown };
    assert.equal(saved.type, 'page');
    assert.deepEqual(saved.capabilities, { db: true, identity: true });
    // Nothing said of comments: whoever may comment still does, a viewer does not, and the page's script gets none.
    for (const [who, role, comments] of [[ada, 'owner', true], [eve, 'editor', true], [bob, 'viewer', false]] as const) {
      const session = await sessionOf(page, user(who), role);
      assert.equal(session.comments.available, comments, role);
      assert.equal(session.grants.includes('comments'), false, role);
    }
    assert.equal(await room.setCapabilities({ db: true, comments: false }), true);
    assert.equal((await sessionOf(page, user(ada), 'owner')).comments.available, false, 'the open core read the new declaration');
    await assert.rejects(room.setCapabilities({ big: 'x'.repeat(70 * 1024) }), (error: { code?: string }) => error.code === 'too_large');
    const boardRoom = (await objectOf(board, { '.artifact.json': JSON.stringify({ type: 'whiteboard', id: board.id }) })).room;
    assert.equal(await boardRoom.capabilities(), null);
    await assert.rejects(boardRoom.setCapabilities({ db: true }), (error: { code?: string }) => error.code === 'invalid_argument');
    await room.setCapabilities({ db: true, comments: true });
  });

  it('hands a write the Worker made to the open core (no watcher); the page hears the new version', async () => {
    const { room } = live.get(page.id)!;
    const before = String((await sessionOf(page, user(ada), 'owner')).ver);
    const [result] = await room.writeFiles([{ path: 'app.js', content: Buffer.from('/* poll 2 */').toString('base64') } as never], 'agent');
    assert.ok(result);
    const after = String((await sessionOf(page, user(ada), 'owner')).ver);
    assert.notEqual(after, before, 'the open core saw the write');
    const { host } = await pageHostFor(page, user(ada), 'owner');
    assert.equal((await at(page, host, `/_f/${after}/app.js`)).body, '/* poll 2 */');
  });

  it('copies a file-backed Design System with an independent typed marker', async () => {
    const original = await catalog.createArtifact({ type: 'design-system', title: 'System source', ownerUser: ada.id });
    const destination = await catalog.createArtifact({ type: 'design-system', title: 'System copy', ownerUser: ada.id });
    const { room: from } = await objectOf(original);
    const { room: to } = await objectOf(destination);
    await from.create(original);
    const sourceMarker = (await from.readFile('.artifact.json'))!;
    const sourceManifest = await from.manifest();
    assert.ok(sourceManifest['project/design-system.json']);
    const result = await to.copyPageFrom(destination.id, destination.title, from, 'design-system');
    const copied = await to.manifest();
    assert.equal(result.files, Object.keys(sourceManifest).length - 1);
    assert.deepEqual(copied['project/design-system.json'], sourceManifest['project/design-system.json']);
    assert.deepEqual(JSON.parse(new TextDecoder().decode((await to.readFile('.artifact.json'))!.bytes)), {
      type: 'design-system', id: destination.id, title: destination.title, release: null,
    });
    assert.deepEqual((await from.readFile('.artifact.json'))!.bytes, sourceMarker.bytes);
  });

  it('copies Page text and binary content without copying history, comments or capabilities', async () => {
    const original = await catalog.createArtifact({ type: 'page', title: 'Copy source', ownerUser: ada.id });
    const destination = await catalog.createArtifact({ type: 'page', title: 'Copy destination', ownerUser: ada.id });
    const { room: from } = await objectOf(original);
    const { room: to } = await objectOf(destination);
    await from.seed(original.id, {
      ...pageFiles(original, 'copy test'),
      'assets/binary.bin': new Uint8Array([0, 255, 128, 1]),
      'comments.json': '[]',
      'history/old.txt': 'old',
    });
    const result = await to.copyPageFrom(destination.id, destination.title, from);
    const before = await from.manifest();
    const after = await to.manifest();
    assert.equal(result.files, 3);
    for (const path of ['index.html', 'app.js', 'assets/binary.bin']) assert.deepEqual(after[path], before[path]);
    assert.ok(!after['comments.json'] && !after['history/old.txt']);
    assert.deepEqual(await to.capabilities(), {});
    assert.equal(JSON.parse(new TextDecoder().decode((await to.readFile('.artifact.json'))!.bytes)).id, destination.id);
    await assert.rejects(to.copyPageFrom(destination.id, destination.title, from), /has a folder already/);
    assert.deepEqual(await to.manifest(), after);
  });

  it('copies a Preview-sized static Page (333 files, >78 MB) without an archive buffer', async () => {
    const original = await catalog.createArtifact({ type: 'page', title: 'Large copy source', ownerUser: ada.id });
    const destination = await catalog.createArtifact({ type: 'page', title: 'Large copy destination', ownerUser: ada.id });
    const { room: from } = await objectOf(original);
    const { room: to } = await objectOf(destination);
    const files: Record<string, string | Uint8Array> = pageFiles(original, 'large fixture');
    // 3 initial files, 13 large binaries and 317 small assets = 333 files.
    const binary = new Uint8Array(6 * 1024 * 1024);
    for (let i = 0; i < binary.length; i++) binary[i] = i % 251;
    for (let i = 0; i < 13; i++) files[`assets/large-${i}.bin`] = binary;
    for (let i = 0; i < 317; i++) files[`assets/small-${i}.txt`] = `fixture ${i}`;
    await from.seed(original.id, files);
    const before = await from.manifest();
    assert.equal(Object.keys(before).length, 333);
    const result = await to.copyPageFrom(destination.id, destination.title, from);
    const after = await to.manifest();
    assert.equal(result.files, 332);
    assert.ok(result.bytes > 78_000_000);
    assert.equal(Object.keys(after).length, 333);
    for (const [path, entry] of Object.entries(before)) {
      if (path !== '.artifact.json') assert.deepEqual(after[path], entry, path);
    }
    assert.notEqual(after['.artifact.json']?.etag, before['.artifact.json']?.etag);
    assert.deepEqual(await from.manifest(), before);
  });

  it('refuses changed sources before publishing a destination folder', async () => {
    const original = await catalog.createArtifact({ type: 'page', title: 'Changing source', ownerUser: ada.id });
    const destination = await catalog.createArtifact({ type: 'page', title: 'Unpublished copy', ownerUser: ada.id });
    const { room: from } = await objectOf(original, pageFiles(original, 'first'));
    const { room: to } = await objectOf(destination);
    let reads = 0;
    const changing = {
      manifest: () => from.manifest(),
      async readFile(path: string) {
        if (++reads === 2) await from.writeFiles([{ path, content: 'Y2hhbmdlZA==' }], 'test');
        return from.readFile(path);
      },
    };
    await assert.rejects(to.copyPageFrom(destination.id, destination.title, changing), /source changed/i);
    await assert.rejects(to.manifest(), /no folder/);
    await to.copyPageFrom(destination.id, destination.title, from);
    assert.deepEqual((await to.manifest())['app.js'], (await from.manifest())['app.js']);
  });

  it('copies all 9 native types and custom published SiteTypes with sanitization, _blobs integrity, and fresh doc/sheet ids', async () => {
    const blobBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 255]);
    const blobId = '0123456789abcdef0123456789abcdef';
    const cases: Array<{
      type: string;
      seed: (id: string) => Record<string, string | Uint8Array>;
      verify: (from: InstanceType<Rooms['ArtifactRoom']>, to: InstanceType<Rooms['ArtifactRoom']>, dest: ArtifactRow) => Promise<void>;
    }> = [
      {
        type: 'page',
        seed: (id) => ({
          '.artifact.json': JSON.stringify({ type: 'page', id, capabilities: { db: true, sample: true } }),
          'index.html': '<!doctype html><title>Page Source</title><p>Hello</p>',
          'app.js': 'console.log(1);',
          [`_blobs/${blobId}.png`]: blobBytes,
          [`_blobs/${blobId}.json`]: JSON.stringify({ type: 'image/png' }),
          'comments.json': '[{"id":"c1"}]',
          'history/1.json': '{"v":1}',
        }),
        verify: async (from, to, dest) => {
          const copied = await to.manifest();
          const before = await from.manifest();
          assert.deepEqual(copied[`_blobs/${blobId}.png`], before[`_blobs/${blobId}.png`]);
          assert.deepEqual(copied[`_blobs/${blobId}.json`], before[`_blobs/${blobId}.json`]);
          assert.deepEqual(Uint8Array.from((await to.readFile(`_blobs/${blobId}.png`))!.bytes), blobBytes);
          assert.equal(copied['comments.json'], undefined);
          assert.equal(copied['history/1.json'], undefined);
          assert.deepEqual(await to.capabilities(), {});
          assert.equal(JSON.parse(new TextDecoder().decode((await to.readFile('.artifact.json'))!.bytes)).id, dest.id);
        },
      },
      ...(['design', 'design-system', 'slides'] as const).map((type) => ({
        type,
        seed: (id: string): Record<string, string | Uint8Array> => ({
          '.artifact.json': JSON.stringify({ type, id, title: `${type} src`, release: null }),
          'project/main.json': JSON.stringify({ kind: type }),
          [`_blobs/${blobId}.bin`]: blobBytes,
          'comments.json': '[]',
          'history/v1.json': '{}',
        }),
        verify: async (from: InstanceType<Rooms['ArtifactRoom']>, to: InstanceType<Rooms['ArtifactRoom']>, dest: ArtifactRow) => {
          const copied = await to.manifest();
          assert.deepEqual(Uint8Array.from((await to.readFile(`_blobs/${blobId}.bin`))!.bytes), blobBytes);
          assert.deepEqual(copied['project/main.json'], (await from.manifest())['project/main.json']);
          assert.equal(copied['comments.json'], undefined);
          assert.equal(copied['history/v1.json'], undefined);
          assert.deepEqual(JSON.parse(new TextDecoder().decode((await to.readFile('.artifact.json'))!.bytes)), {
            type,
            id: dest.id,
            title: dest.title,
            release: null,
          });
        },
      })),
      ...(['whiteboard', 'data', 'motion'] as const).map((type) => ({
        type,
        seed: (id: string): Record<string, string | Uint8Array> => ({
          '.artifact.json': JSON.stringify({ type, id, title: `${type} src`, release: null }),
          'db/content/item.json': JSON.stringify({ ok: true, type }),
          'db/board/claim-agent1.json': JSON.stringify({ holder: 'agent' }),
          'db/board/timer.json': JSON.stringify({ running: true }),
          'db/data/users/ada/private.json': JSON.stringify({ secret: 1 }),
          [`_blobs/${blobId}.png`]: blobBytes,
          'comments.json': '[]',
          'history/v1.json': '{}',
        }),
        verify: async (from: InstanceType<Rooms['ArtifactRoom']>, to: InstanceType<Rooms['ArtifactRoom']>, dest: ArtifactRow) => {
          const copied = await to.manifest();
          assert.deepEqual(copied['db/content/item.json'], (await from.manifest())['db/content/item.json']);
          assert.deepEqual(Uint8Array.from((await to.readFile(`_blobs/${blobId}.png`))!.bytes), blobBytes);
          assert.equal(copied['db/board/claim-agent1.json'], undefined);
          assert.equal(copied['db/board/timer.json'], undefined);
          assert.equal(copied['db/data/users/ada/private.json'], undefined);
          assert.equal(copied['comments.json'], undefined);
          assert.equal(copied['history/v1.json'], undefined);
          assert.equal(JSON.parse(new TextDecoder().decode((await to.readFile('.artifact.json'))!.bytes)).id, dest.id);
        },
      })),
      {
        type: 'docs',
        seed: (id) => ({
          '.artifact.json': JSON.stringify({ type: 'docs', id, title: 'Docs src', release: null }),
          'doc/doc.json': JSON.stringify({
            format: 'open-artifacts-docs',
            version: 1,
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Docs src',
            created: '2025-01-01T00:00:00.000Z',
            updated: '2025-01-02T00:00:00.000Z',
            head: 3,
            tabs: { t1: { name: 'Intro', order: 'a0', node: 'n1' } },
            enums: {},
            deleted: { old_tab: { name: 'Old', order: 'a1', deletedAt: '2025-01-02T00:00:00.000Z' } },
            locked: { by: { id: 'u1', name: 'Ada' }, at: '2025-01-02T00:00:00.000Z' },
          }),
          'doc/tabs/t1.json': JSON.stringify({ rev: 1, blocks: [{ id: 'b1', type: 'paragraph', inline: [{ ch: 'H' }, { ch: 'i' }] }] }),
          'doc/.sessions.json': JSON.stringify({ s1: { nextId: 4 } }),
          'doc/history/t1/1.json': JSON.stringify({ at: '2025-01-01T00:00:00.000Z' }),
          'doc/tabs/.deleted/old_tab.json': JSON.stringify({ rev: 1, blocks: [] }),
          'doc/.people.json': JSON.stringify({ u1: 'Ada' }),
          [`_blobs/${blobId}.png`]: blobBytes,
          'comments.json': '[]',
        }),
        verify: async (from, to, dest) => {
          const copied = await to.manifest();
          const before = await from.manifest();
          assert.deepEqual(copied['doc/tabs/t1.json'], before['doc/tabs/t1.json']);
          assert.deepEqual(copied['doc/.sessions.json'], before['doc/.sessions.json']);
          assert.deepEqual(Uint8Array.from((await to.readFile(`_blobs/${blobId}.png`))!.bytes), blobBytes);
          assert.equal(copied['doc/history/t1/1.json'], undefined);
          assert.equal(copied['doc/tabs/.deleted/old_tab.json'], undefined);
          assert.equal(copied['doc/.people.json'], undefined);
          assert.equal(copied['comments.json'], undefined);
          const docJson = JSON.parse(new TextDecoder().decode((await to.readFile('doc/doc.json'))!.bytes)) as Record<string, unknown>;
          assert.match(String(docJson.id), /^[0-9a-f-]{36}$/);
          assert.notEqual(docJson.id, '11111111-1111-4111-8111-111111111111');
          assert.equal(docJson.name, dest.title);
          assert.notEqual(docJson.created, '2025-01-01T00:00:00.000Z');
          assert.notEqual(docJson.updated, '2025-01-02T00:00:00.000Z');
          assert.equal('deleted' in docJson, false);
          assert.equal('locked' in docJson, false);
        },
      },
      {
        type: 'sheets',
        seed: (id) => ({
          '.artifact.json': JSON.stringify({ type: 'sheets', id, title: 'Sheets src', release: null }),
          'sheet/sheet.json': JSON.stringify({
            id: '22222222-2222-4222-8222-222222222222',
            createdAt: '2025-01-01T00:00:00.000Z',
            title: 'Sheets src',
          }),
          'sheet/edits.jsonl': '{"revision":1,"v":1,"base":0,"ops":[],"by":"owner","at":"2025-01-01T00:00:00.000Z"}\n',
          'sheet/widgets/w1.json': JSON.stringify({ id: 'w1', pub: 1 }),
          'sheet/imports/data.xlsx': blobBytes,
          'sheet/tables/t1.json': JSON.stringify({ rows: [[1, 2]] }),
          'sheet/version-names.json': JSON.stringify({ '1': 'Baseline' }),
          'sheet/refreshes.jsonl': '{"at":"2025-01-01T00:00:00.000Z","ok":true}\n',
          'comments.json': '[]',
        }),
        verify: async (from, to, dest) => {
          const copied = await to.manifest();
          const before = await from.manifest();
          for (const p of ['sheet/edits.jsonl', 'sheet/widgets/w1.json', 'sheet/imports/data.xlsx', 'sheet/tables/t1.json', 'sheet/version-names.json', 'sheet/refreshes.jsonl']) {
            assert.deepEqual(copied[p], before[p], p);
          }
          assert.equal(copied['comments.json'], undefined);
          const sheetJson = JSON.parse(new TextDecoder().decode((await to.readFile('sheet/sheet.json'))!.bytes)) as Record<string, unknown>;
          assert.match(String(sheetJson.id), /^[0-9a-f-]{36}$/);
          assert.notEqual(sheetJson.id, '22222222-2222-4222-8222-222222222222');
          assert.notEqual(sheetJson.createdAt, '2025-01-01T00:00:00.000Z');
          assert.equal(sheetJson.title, dest.title);
        },
      },
      {
        type: 'poll-kit',
        seed: (id) => ({
          '.artifact.json': JSON.stringify({
            type: 'poll-kit',
            id,
            title: 'Poll src',
            release: null,
            typeUid: 'uid_poll_123',
            typeSource: 'https://site.test/t/poll-kit',
            secretToken: 'should-not-copy',
          }),
          'poll.json': JSON.stringify({ question: 'Lunch?' }),
          [`_blobs/${blobId}.json`]: JSON.stringify({ type: 'application/json' }),
          'comments.json': '[]',
        }),
        verify: async (from, to, dest) => {
          const copied = await to.manifest();
          assert.deepEqual(copied['poll.json'], (await from.manifest())['poll.json']);
          assert.deepEqual(copied[`_blobs/${blobId}.json`], (await from.manifest())[`_blobs/${blobId}.json`]);
          assert.equal(copied['comments.json'], undefined);
          const marker = JSON.parse(new TextDecoder().decode((await to.readFile('.artifact.json'))!.bytes)) as Record<string, unknown>;
          assert.deepEqual(marker, {
            type: 'poll-kit',
            id: dest.id,
            title: dest.title,
            release: null,
            typeUid: 'uid_poll_123',
            typeSource: 'https://site.test/t/poll-kit',
          });
        },
      },
    ];

    for (const c of cases) {
      const original = await catalog.createArtifact({ type: c.type, title: `Source ${c.type}`, ownerUser: ada.id });
      const destination = await catalog.createArtifact({ type: c.type, title: `Copied ${c.type}`, ownerUser: ada.id });
      const { room: from } = await objectOf(original);
      const { room: to } = await objectOf(destination);
      await from.seed(original.id, c.seed(original.id));
      const result = await to.copyPageFrom(destination.id, destination.title, from, c.type);
      assert.ok(result.files >= 1, c.type);
      await c.verify(from, to, destination);
    }

    // Concurrent edit to a docs tab causes 409 conflict and leaves no destination folder.
    const docsSrc = await catalog.createArtifact({ type: 'docs', title: 'Concurrent docs', ownerUser: ada.id });
    const docsDst = await catalog.createArtifact({ type: 'docs', title: 'Concurrent docs copy', ownerUser: ada.id });
    const { room: fromDocs } = await objectOf(docsSrc);
    const { room: toDocs } = await objectOf(docsDst);
    await fromDocs.seed(docsSrc.id, {
      '.artifact.json': JSON.stringify({ type: 'docs', id: docsSrc.id, title: 'Concurrent docs', release: null }),
      'doc/doc.json': JSON.stringify({ format: 'open-artifacts-docs', version: 1, id: '33333333-3333-4333-8333-333333333333', name: 'Concurrent docs', created: '2025-01-01T00:00:00.000Z', updated: '2025-01-01T00:00:00.000Z', head: 1, tabs: {}, enums: {} }),
      'doc/tabs/t1.json': JSON.stringify({ rev: 1, blocks: [] }),
    });
    let manifestReads = 0;
    const raceSource = {
      async manifest() {
        const m = await fromDocs.manifest();
        if (++manifestReads === 2) {
          m['doc/tabs/t1.json'] = { ...m['doc/tabs/t1.json']!, etag: '0'.repeat(64) };
        }
        return m;
      },
      readFile: (path: string) => fromDocs.readFile(path),
    };
    await assert.rejects(toDocs.copyPageFrom(docsDst.id, docsDst.title, raceSource, 'docs'), /source changed/i);
    await assert.rejects(toDocs.manifest(), /no folder/);
  });

  it('copies the assets of a whiteboard, a design and a page with their bytes and ids, without the source\'s uploader claims', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7, 8, 9]);
    const sha = createHash('sha256');
    const assetId = sha.update(png).digest('hex').slice(0, 32);
    const legacyId = 'ef'.repeat(16);
    const plainId = 'ab'.repeat(16);
    const decoder = new TextDecoder();
    const claimed = `${JSON.stringify({ contentType: 'image/png', sizeBytes: png.byteLength, createdAt: '2026-12-01T00:00:00.000Z', uploaders: ['user-a', 'user-b'] })}\n`;
    const legacy = `${JSON.stringify({ contentType: 'image/png', sizeBytes: 1, createdAt: '2026-12-02T00:00:00.000Z', uploader: 'user-c' })}\n`;
    const plain = `${JSON.stringify({ contentType: 'image/png', sizeBytes: 1, createdAt: '2026-12-03T00:00:00.000Z' })}\n`;
    for (const type of ['whiteboard', 'design', 'page']) {
      const original = await catalog.createArtifact({ type, title: `Assets ${type}`, ownerUser: ada.id });
      const destination = await catalog.createArtifact({ type, title: `Assets ${type} copy`, ownerUser: ada.id });
      const { room: from } = await objectOf(original);
      const { room: to } = await objectOf(destination);
      await from.seed(original.id, {
        ...(type === 'page' ? pageFiles(original, 'assets') : { '.artifact.json': JSON.stringify({ type, id: original.id, title: original.title, release: null }), 'db/content/item.json': '{"image":"/_blob/' + assetId + '"}' }),
        [`_blobs/${assetId}`]: png,
        [`_blobs/${assetId}.json`]: claimed,
        [`_blobs/${legacyId}`]: new Uint8Array([1]),
        [`_blobs/${legacyId}.json`]: legacy,
        [`_blobs/${plainId}`]: new Uint8Array([2]),
        [`_blobs/${plainId}.json`]: plain,
      });
      const before = await from.manifest();
      await to.copyPageFrom(destination.id, destination.title, from, type);
      const copied = await to.manifest();
      const recordOf = async (room: typeof to, id: string): Promise<Record<string, unknown>> => JSON.parse(decoder.decode((await room.readFile(`_blobs/${id}.json`))!.bytes));
      // Same ids and bytes (content-addressed), so references keep rendering.
      for (const id of [assetId, legacyId, plainId]) assert.deepEqual(copied[`_blobs/${id}`], before[`_blobs/${id}`], `${type} ${id}`);
      assert.deepEqual(Uint8Array.from((await to.readFile(`_blobs/${assetId}`))!.bytes), png);
      // No uploader claim travels; every other field does.
      assert.deepEqual(await recordOf(to, assetId), { contentType: 'image/png', sizeBytes: png.byteLength, createdAt: '2026-12-01T00:00:00.000Z' });
      assert.deepEqual(await recordOf(to, legacyId), { contentType: 'image/png', sizeBytes: 1, createdAt: '2026-12-02T00:00:00.000Z' });
      // A record with no claim is copied byte for byte.
      assert.deepEqual(copied[`_blobs/${plainId}.json`], before[`_blobs/${plainId}.json`]);
      // The source is untouched.
      assert.deepEqual(await from.manifest(), before);
      assert.deepEqual((await recordOf(from, assetId)).uploaders, ['user-a', 'user-b']);
    }
  });

  it('takes the title from <title>, scaffolds a new page, and imports a page archive by its marker only when pages run', async () => {
    const { room } = live.get(page.id)!;
    assert.equal(await room.contentTitle('page'), 'Poll');
    const fresh = await catalog.createArtifact({ type: 'page', title: 'New', ownerUser: ada.id });
    const made = await objectOf(fresh);
    await made.room.create({ id: fresh.id, type: 'page', title: 'New' });
    const marker = JSON.parse(Buffer.from((await made.room.readFile('.artifact.json'))!.bytes).toString('utf8')) as Record<string, unknown>;
    assert.deepEqual(marker, { type: 'page', id: fresh.id, title: 'New', release: null, capabilities: {} });
    // An export of the page, imported into a new artifact's object.
    const zip = new Uint8Array(await new Response(await room.archive({ folder: 'Poll' })).arrayBuffer());
    const copy = await catalog.createArtifact({ type: 'page', title: 'Copy', ownerUser: ada.id });
    const into = await objectOf(copy);
    assert.deepEqual(await into.room.importArtifact(zip, { id: copy.id }), { type: 'page', title: 'Poll' });
    const nopages = await catalog.createArtifact({ type: 'page', title: 'No', ownerUser: ada.id });
    const plain = await objectOf(nopages, undefined, { pages: false });
    await assert.rejects(plain.room.importArtifact(zip, { id: nopages.id }), /not an artifact/);
    await assert.rejects(plain.room.create({ id: nopages.id, type: 'page', title: 'No' }), /Unknown type/);
    assert.ok(archive.importArchive);
  });

  it('passes TAR.GZ from the Worker client to the room import and preserves exact file bytes', async () => {
    const rich = await catalog.createArtifact({ type: 'page', title: 'TAR.GZ import', ownerUser: ada.id });
    const { room } = await objectOf(rich);
    const { RoomClient, handleRoomCall } = await import('../src/room-calls.ts');
    const client = new RoomClient({ fetch: (request) => handleRoomCall(room, { refresh: async () => ({ dropped: 0 }) }, request) }, rich.id);
    const binary = Buffer.from([0, 255, 9, 3]);
    const packed = tarGz([
      ['Fixture/.artifact.json', '{"type":"page","release":null}'],
      ['Fixture/index.html', '<title>Native TAR page</title>'],
      ['Fixture/photo.bin', binary],
    ]);
    assert.deepEqual(await client.importArtifact(packed, true), { type: 'page', title: 'Native TAR page' });
    assert.deepEqual(Buffer.from((await room.readFile('photo.bin'))!.bytes), binary);
  });

  it('without pages, a page path and a page host are not the frame core\'s', async () => {
    const nopages = await catalog.createArtifact({ type: 'page', title: 'Off', ownerUser: ada.id });
    await objectOf(nopages, pageFiles(nopages, 'off'), { pages: false });
    const answer = await at(nopages, contentHost(nopages.id), `${await shellPath(nopages, user(ada), 'owner')}api/frame/session`);
    assert.notEqual(answer.status, 200);
    assert.equal(answer.body.includes('"contentOrigin"'), false);
  });

  it('closes the core when nothing is open for idleCloseMs, and opens it again with nothing lost', async () => {
    const quiet = await catalog.createArtifact({ type: 'page', title: 'Quiet', ownerUser: ada.id });
    const { room } = await objectOf(quiet, pageFiles(quiet, 'quiet'), { idleCloseMs: 100 });
    assert.equal((await at(quiet, contentHost(quiet.id), `${await shellPath(quiet, user(ada), 'owner')}api/frame/session`)).status, 200);
    assert.equal((await room.stats()).open, 1);
    await until(async () => (await room.stats()).open === 0);
    assert.equal((await at(quiet, contentHost(quiet.id), `${await shellPath(quiet, user(ada), 'owner')}api/frame/session`)).status, 200);
  });

  it('destroy drops the page hosts\' index with the rest; the page host reads nothing after', async () => {
    const { host, ver } = await pageHostFor(other, user(ada), 'owner');
    const { room, storage } = live.get(other.id)!;
    assert.equal((await at(other, contentHost(other.id), `${await snapshotPath(other, user(ada))}api/frame/session`)).status, 200);
    assert.equal((storage.db.prepare(`SELECT COUNT(*) AS n FROM ${frames.PAGE_HOSTS_TABLE}`).get() as { n: number }).n, 1);
    await room.destroy();
    for (const table of [frames.PAGE_HOSTS_TABLE, frames.SNAPSHOT_HOSTS_TABLE]) assert.equal(storage.db.prepare(`SELECT name FROM sqlite_master WHERE name = ?`).get(table), undefined, table);
    assert.equal((await at(other, host, `/_f/${ver}/app.js`)).status, 403);
  });
});
