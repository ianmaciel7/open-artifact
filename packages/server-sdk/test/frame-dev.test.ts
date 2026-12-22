/**
 * The Dev panel's read side (step 1): `GET /api/frame/dev/duvidas` and `session.dev`, through the frame core as a
 * site mounts it, and the rules of dev.ts on their own.
 *
 * - The owner (and an editor) reads the open questions of the artifact's `duvidas` collection exactly as the store
 *   holds them: the unanswered ones, in `order` then id, the same list whether read whole or a page at a time.
 * - Anyone else is refused by the server (403), not merely shown nothing: a viewer, a commenter-level viewer, a guest
 *   with an editor's link, an anonymous visit, the page's read-only token, and a request from another origin.
 * - The session names the panel only to who may use it, and says `duvidas: true` only when the collection holds
 *   documents that viewer may read (the db rules are kept: the route shows no more than the `db` capability would).
 * - Opening it writes nothing: no file of the artifact changes, nothing is recorded with the daemon, no event is sent.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { FrameCore, mountFrameCore, replyBytes } from '../src/frame/core.ts';
import type { CapabilityDecl } from '../src/frame/declaration.ts';
import { DEV_PAGE_DEFAULT, DEV_PAGE_MAX, mayUseDev, openDuvidas, pageOfDuvidas } from '../src/frame/dev.ts';
import type { FrameEnv, FrameReply, FrameRequest, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import type { DevDuvida, DevDuvidasPage, FrameEvent, FrameSession } from '../src/frame/wire.ts';

const SHELL = 'https://inner.dev.example.test';
const PAGE = 'https://page.dev.example.test';

const person = (id: string, level: FrameViewer['level'], more: Partial<FrameViewer> = {}): FrameViewer => ({
  id,
  name: id,
  email: null,
  avatarUrl: null,
  color: '#785ee8',
  level,
  guest: false,
  canComment: true,
  ...more,
});

/** Who asks, by the `x-viewer` header. */
const VIEWERS: Record<string, FrameViewer> = {
  owner: person('u_owner', 'owner'),
  editor: person('u_editor', 'admin'),
  interact: person('u_interact', 'interact'),
  commenter: person('u_commenter', 'view'),
  viewer: person('u_viewer', 'view', { canComment: false }),
  // A share link that gives an editor's role to someone without an account.
  guestEditor: person('g_editor', 'admin', { guest: true }),
  // A public artifact's visitor.
  anonymous: person('anon', 'view', { guest: true, canComment: false, name: 'Anonymous' }),
  // The page's own read-only token, were it sent to the inner shell's origin.
  token: person('u_owner', 'owner', { readOnly: true }),
};
const ALLOWED = ['owner', 'editor'];
const REFUSED = ['interact', 'commenter', 'viewer', 'guestEditor', 'anonymous'];

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

interface Mounted {
  core: FrameCore;
  root: string;
  /** What the core recorded with the daemon. */
  touches: unknown[];
}

function mount(db: CapabilityDecl = {}): Mounted {
  const root = mkdtempSync(join(tmpdir(), 'oa-frame-dev-'));
  roots.push(root);
  const touches: unknown[] = [];
  const env: FrameEnv = {
    id: 'art_dev0000001',
    title: 'Dev',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: PAGE, connectSrc: [], frameSrc: PAGE },
    viewer: (req) => VIEWERS[String(req.headers['x-viewer'])]!,
    reader: () => null,
    pageOrigin: () => PAGE,
    people: () => [],
    withholdIdentity: true,
    admit: () => true,
    type: {
      label: 'dev type',
      fingerprint: () => 'fp',
      declaration: () => ({ key: 'dev', capabilities: { db, user: {} }, monitoring: {} }),
      manifest: () => ({}),
      indexHtml: () => '<!doctype html><title>dev</title>',
      file: () => null,
    },
    client: { file: () => null },
    watch: null,
    restricted: true,
    contentSecurityPolicy: null,
    page: false,
    guard: PLAIN_GUARD,
    debug: () => false,
    daemon: { available: true, touch: async (...args: unknown[]) => void touches.push(args), presence: async () => null } as never,
    agentHook: { thread: async () => ({ status: 'delivered' }) as never, request: async () => ({ status: 'delivered' }) as never },
  };
  return { core: mountFrameCore(root, env), root, touches };
}

/** Writes documents straight into the artifact's folder, as an agent's `ArtifactData` write leaves them. */
function seed(root: string, collection: string, docs: Record<string, unknown>): void {
  const dir = join(root, 'db', collection);
  mkdirSync(dir, { recursive: true });
  for (const [id, data] of Object.entries(docs)) writeFileSync(join(dir, `${id}.json`), `${JSON.stringify(data)}\n`);
}

function get(who: string, url: string, headers: Record<string, string> = {}): FrameRequest {
  return { method: 'GET', url, headers: { origin: SHELL, 'x-viewer': who, ...headers }, body: async () => new Uint8Array(0) };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function answer(core: FrameCore, req: FrameRequest): Promise<{ status: number; body: any; text: string }> {
  const r = (await core.request(req)) as FrameReply;
  const text = Buffer.from(replyBytes(r.body) ?? new Uint8Array(0)).toString('utf8');
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // a plain-text refusal
  }
  return { status: r.status, body, text };
}

const duvidas = (core: FrameCore, who: string, query = ''): Promise<{ status: number; body: DevDuvidasPage & { error?: { code: string } }; text: string }> =>
  answer(core, get(who, `/api/frame/dev/duvidas${query}`));
const sessionOf = async (core: FrameCore, who: string): Promise<FrameSession> => (await answer(core, get(who, '/api/frame/session'))).body as FrameSession;

/** Every page of the open questions, read `limit` at a time. */
async function everyPage(core: FrameCore, who: string, limit: number): Promise<{ items: DevDuvida[]; pages: number; total: number }> {
  const items: DevDuvida[] = [];
  let cursor: string | undefined;
  let total = 0;
  let pages = 0;
  do {
    const r = await duvidas(core, who, `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.items.length <= limit, 'a page holds at most its limit');
    items.push(...r.body.items);
    total = r.body.total;
    cursor = r.body.next_cursor;
    pages++;
    assert.ok(pages < 50, 'the pages end');
  } while (cursor);
  return { items, pages, total };
}

/** A fixture with every kind of document: open ones out of order, ties, answered, empty and odd ones. */
const FIXTURE: Record<string, unknown> = {
  q07: { order: 3, q: 'Third by order, first of a tie', why: 'Because of the tie.', options: ['A', 'B', 'C'], rec: 1, conf: 'provavel', answer: '', mentions: ['@x'] },
  q02: { order: 3, q: 'Third by order, second of a tie (by id)', options: ['Only'], rec: 0, conf: 'certo', answer: null },
  q09: { order: 1, q: 'First', why: 'It comes first.', options: ['Yes', 'No'], rec: 0, conf: 'chute' },
  q01: { order: 2, q: 'Second', why: '', options: [], rec: null },
  q05: { q: 'No order: sorts as 0, before every numbered one', options: ['x', 'y'], rec: 7 },
  q03: { order: 0.5, q: 'Answered already', answer: 'Yes', answeredAt: 1, options: ['Yes'], rec: 0 },
  q04: { order: 0.6, q: '', why: 'No question in it.' },
  q06: { order: 0.7, q: '   ', why: 'Only spaces.' },
  q08: { order: 0.8, why: 'No q at all.' },
  q10: { order: 4, q: 'Options that are not all text keep no recommendation', options: ['ok', 5, null], rec: 0, conf: 42 },
  q11: { order: 5, q: 'Last', why: 'It closes the list.', options: ['Sim', 'Não', 'Depois'], rec: 2, conf: 'certo', seenAt: 3, result: null },
};
/** The open ones, in the order the panel lists them. */
const OPEN_IDS = ['q05', 'q09', 'q01', 'q02', 'q07', 'q10', 'q11'];

describe('dev.ts: who may use the Dev panel', () => {
  it('the owner and editors with an account; never a guest, never the read-only token', () => {
    for (const who of ALLOWED) assert.equal(mayUseDev(VIEWERS[who]!), true, who);
    for (const who of [...REFUSED, 'token']) assert.equal(mayUseDev(VIEWERS[who]!), false, who);
  });
});

describe('dev.ts: the open questions and their pages', () => {
  const docs = Object.entries(FIXTURE).map(([id, data]) => ({ id, data }));

  it('keeps the unanswered questions, in order then id, with the fields the panel shows and no other', () => {
    const open = openDuvidas(docs);
    assert.deepEqual(open.map((d) => d.id), OPEN_IDS);
    assert.deepEqual(open.find((d) => d.id === 'q07'), { id: 'q07', order: 3, q: 'Third by order, first of a tie', why: 'Because of the tie.', options: ['A', 'B', 'C'], rec: 1, conf: 'provavel' });
    assert.deepEqual(open.find((d) => d.id === 'q05'), { id: 'q05', order: 0, q: 'No order: sorts as 0, before every numbered one', why: '', options: ['x', 'y'], rec: null, conf: null });
    assert.deepEqual(open.find((d) => d.id === 'q10'), { id: 'q10', order: 4, q: 'Options that are not all text keep no recommendation', why: '', options: ['ok'], rec: null, conf: null });
    for (const d of open) assert.deepEqual(Object.keys(d).sort(), ['conf', 'id', 'options', 'order', 'q', 'rec', 'why']);
  });

  it('is the same list whatever order the documents come in', () => {
    assert.deepEqual(openDuvidas([...docs].reverse()), openDuvidas(docs));
  });

  it('pages by the last question read, so a change between two reads neither repeats nor hides one', () => {
    const open = openDuvidas(docs);
    const first = pageOfDuvidas(open, { limit: 3 });
    assert.deepEqual(first.items.map((d) => d.id), ['q05', 'q09', 'q01']);
    assert.equal(first.total, 7);
    assert.ok(first.next_cursor);
    // The first page's last question is answered, and a new one comes in before it, between the two reads.
    const later = openDuvidas([...docs.filter((d) => d.id !== 'q01'), { id: 'q00', data: { order: 0, q: 'New, before everything' } }]);
    const second = pageOfDuvidas(later, { limit: 3, cursor: first.next_cursor });
    assert.deepEqual(second.items.map((d) => d.id), ['q02', 'q07', 'q10']);
    const third = pageOfDuvidas(later, { limit: 3, cursor: second.next_cursor });
    assert.deepEqual(third.items.map((d) => d.id), ['q11']);
    assert.equal(third.next_cursor, undefined, 'the last page names no next one');
  });

  it('a page that ends exactly at the end names no next one; no limit is the default', () => {
    const open = openDuvidas(docs);
    assert.equal(pageOfDuvidas(open, { limit: 7 }).next_cursor, undefined);
    assert.equal(pageOfDuvidas(open).items.length, 7);
    const many = openDuvidas(Array.from({ length: DEV_PAGE_DEFAULT + 5 }, (_, i) => ({ id: `d${String(i).padStart(3, '0')}`, data: { order: i, q: `Q${i}` } })));
    assert.equal(pageOfDuvidas(many).items.length, DEV_PAGE_DEFAULT);
    assert.equal(pageOfDuvidas(many, { limit: String(DEV_PAGE_MAX) }).items.length, DEV_PAGE_DEFAULT + 5);
  });

  it('refuses a limit or a cursor that is not one', () => {
    const open = openDuvidas(docs);
    for (const limit of [0, -1, DEV_PAGE_MAX + 1, 1.5, 'x', '1e2', '99999']) assert.throws(() => pageOfDuvidas(open, { limit }), { code: 'invalid_argument' }, `limit ${limit}`);
    for (const cursor of ['3', 'not a cursor', Buffer.from('{"a":1}').toString('base64url'), Buffer.from('["x","y"]').toString('base64url')]) {
      assert.throws(() => pageOfDuvidas(open, { cursor }), { code: 'invalid_argument' }, `cursor ${cursor}`);
    }
  });
});

describe('GET /api/frame/dev/duvidas: the owner reads what the store holds', () => {
  it('the same open questions as the db, in order, whole or a page at a time', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      seed(root, 'andamento', { a1: { order: 1, status: 'voce', title: 'Not a question' } });
      // What the store itself answers (the agent's read), filtered and ordered as the panel does.
      const stored = (core.db.readDb('duvidas') as { docs: { id: string; data: Record<string, unknown> }[] }).docs;
      const expected = openDuvidas(stored);
      assert.deepEqual(expected.map((d) => d.id), OPEN_IDS);

      const whole = await duvidas(core, 'owner');
      assert.equal(whole.status, 200, whole.text);
      assert.deepEqual(whole.body, { items: expected, total: 7, documents: 11 });

      for (const limit of [1, 2, 3, 6, 7, 8]) {
        const read = await everyPage(core, 'owner', limit);
        assert.deepEqual(read.items, expected, `limit ${limit}`);
        assert.equal(read.total, 7);
        assert.equal(read.pages, Math.ceil(7 / limit), `limit ${limit}: no empty last page`);
      }
      // An editor reads the same.
      assert.deepEqual((await duvidas(core, 'editor')).body, whole.body);
    } finally {
      core.close();
    }
  });

  it('never carries an answer, a mention or any other field of a document', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', { a: { order: 1, q: 'Open', answer: '', mentions: ['@someone'], secret: 'kept', history: [{ at: 1 }] } });
      const r = await duvidas(core, 'owner');
      assert.deepEqual(r.body.items, [{ id: 'a', order: 1, q: 'Open', why: '', options: [], rec: null, conf: null }]);
      assert.doesNotMatch(r.text, /someone|kept|history|answer/);
    } finally {
      core.close();
    }
  });

  it('answers an empty list when every question is answered, and when there is no collection', async () => {
    const { core, root } = mount();
    try {
      assert.deepEqual((await duvidas(core, 'owner')).body, { items: [], total: 0, documents: 0 });
      seed(root, 'duvidas', { a: { order: 1, q: 'Done', answer: 'Yes' } });
      assert.deepEqual((await duvidas(core, 'owner')).body, { items: [], total: 0, documents: 1 });
    } finally {
      core.close();
    }
  });

  it('refuses a limit or a cursor that is not one (400), and is a GET only', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      for (const query of ['?limit=0', '?limit=abc', `?limit=${DEV_PAGE_MAX + 1}`, '?cursor=12', '?cursor=%20']) {
        const r = await duvidas(core, 'owner', query);
        assert.equal(r.status, 400, query);
        assert.equal(r.body.error?.code, 'invalid_argument', query);
      }
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const r = await answer(core, { ...get('owner', '/api/frame/dev/duvidas'), method, headers: { origin: SHELL, 'x-viewer': 'owner', 'content-type': 'application/json' }, body: async () => Buffer.from('{}') });
        assert.ok(r.status === 404 || r.status === 405, `${method} → ${r.status}`);
      }
    } finally {
      core.close();
    }
  });
});

describe('GET /api/frame/dev/duvidas: the server refuses everyone else', () => {
  it('a viewer, a commenter, an interact-level viewer, a guest with an editor link and an anonymous visit get 403 and no question', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      for (const who of REFUSED) {
        for (const query of ['', '?limit=1', '?limit=abc']) {
          const r = await duvidas(core, who, query);
          assert.equal(r.status, 403, `${who}${query}`);
          assert.equal(r.body.error?.code, 'forbidden', who);
          assert.doesNotMatch(r.text, /Third|First|Second|Last|items|total|documents/, `${who}: nothing of the questions, not even how many`);
        }
      }
    } finally {
      core.close();
    }
  });

  it('the page’s read-only token and a request from another origin are refused before the route', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const token = await duvidas(core, 'token');
      assert.equal(token.status, 403);
      assert.doesNotMatch(token.text, /Third|items/);
      for (const origin of [PAGE, 'https://elsewhere.example.test', 'null']) {
        const r = await answer(core, get('owner', '/api/frame/dev/duvidas', { origin }));
        assert.equal(r.status, 403, origin);
        assert.doesNotMatch(r.text, /Third|items/, origin);
      }
      // No Origin header: a cross-site fetch is still told apart.
      const crossSite = await answer(core, { method: 'GET', url: '/api/frame/dev/duvidas', headers: { 'x-viewer': 'owner', 'sec-fetch-site': 'cross-site' }, body: async () => new Uint8Array(0) });
      assert.equal(crossSite.status, 403);
    } finally {
      core.close();
    }
  });

  it('keeps the db rules: an editor the rules keep out of `duvidas` reads none of it', async () => {
    const { core, root } = mount({ rules: [{ path: 'duvidas', read: 'owner', write: 'owner' }] });
    try {
      seed(root, 'duvidas', FIXTURE);
      assert.deepEqual((await duvidas(core, 'editor')).body, { items: [], total: 0, documents: 0 });
      assert.equal((await sessionOf(core, 'editor')).dev?.duvidas, false, 'no button for that editor');
      assert.equal((await duvidas(core, 'owner')).body.total, 7);
      assert.equal((await sessionOf(core, 'owner')).dev?.duvidas, true);
    } finally {
      core.close();
    }
  });
});

describe('session.dev: who is told of the panel, and when its button shows', () => {
  it('only the owner and editors, and only when the collection holds documents', async () => {
    const { core, root } = mount();
    try {
      // No `duvidas` collection: no button, for anyone.
      seed(root, 'andamento', { a1: { order: 1, status: 'voce', title: 'Other collections do not count' } });
      for (const who of ALLOWED) assert.deepEqual((await sessionOf(core, who)).dev, { duvidas: false }, who);
      for (const who of REFUSED) assert.equal('dev' in (await sessionOf(core, who)), false, who);

      // Every question answered: the collection has documents, so the button shows (and the panel says none is open).
      seed(root, 'duvidas', { a: { order: 1, q: 'Done', answer: 'Yes' } });
      for (const who of ALLOWED) assert.deepEqual((await sessionOf(core, who)).dev, { duvidas: true }, who);
      for (const who of REFUSED) assert.equal('dev' in (await sessionOf(core, who)), false, `${who}: told nothing, documents or not`);
    } finally {
      core.close();
    }
  });
});

/** Every file under a folder: its path, size, time and bytes. */
function filesOf(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out[`${name}/`] = 'dir';
        walk(path, name);
      } else {
        const st = statSync(path);
        out[name] = `${st.size}:${st.mtimeMs}:${readFileSync(path).toString('base64')}`;
      }
    }
  };
  walk(root, '');
  return out;
}

describe('opening the Dev panel writes nothing', () => {
  it('no file changes, nothing is recorded with the daemon, and no event is sent', async () => {
    const { core, root, touches } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const heard: Record<string, FrameEvent[]> = { owner: [], viewer: [] };
      for (const who of Object.keys(heard)) core.connect(get(who, '/api/frame/events'), `client_${who}_0001`, { send: (e) => heard[who]!.push(e), end: () => {} });
      const sent = (): number => heard.owner!.length + heard.viewer!.length;
      const before = filesOf(root);
      const eventsBefore = sent();

      // What the inner shell does to show the button and open the panel, as the owner; then the refused ones.
      for (let i = 0; i < 3; i++) {
        await sessionOf(core, 'owner');
        await everyPage(core, 'owner', 2);
        await duvidas(core, 'owner', '?limit=1');
      }
      for (const who of REFUSED) await duvidas(core, who);
      await sessionOf(core, 'viewer');
      // Past the core's one-second gathering of touches.
      await new Promise((r) => setTimeout(r, 1200));

      assert.deepEqual(filesOf(root), before, 'the artifact folder is byte for byte and time for time as it was');
      assert.deepEqual(touches, [], 'nothing was recorded with the daemon');
      assert.equal(sent(), eventsBefore, 'no event was sent to any connection');
    } finally {
      core.close();
    }
  });
});
