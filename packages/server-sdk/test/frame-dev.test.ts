/**
 * The Dev panel's read side (step 1): `GET /api/frame/dev/duvidas` and `session.dev`, through the frame core as a
 * site mounts it, and the rules of dev.ts on their own.
 *
 * - The panel is on only for a page artifact whose own `.artifact.json` declares `dev`: an artifact that does not (or
 *   says `dev: false`) shows nothing and refuses the read, to its owner too, and a type's declaration never turns it
 *   on. Taking the declaration away refuses the very next read.
 * - Only the artifact's owner uses it, and only on the environment's word (`FrameViewer.canDev`: a site says it of
 *   the owner of an artifact no link or public access reaches; this computer says it of its own user, never of a
 *   snapshot's visit). The owner then reads the open questions of the `duvidas` collection exactly as the store holds
 *   them: the unanswered ones, in `order` then id, the same list whether read whole or a page at a time, and a page
 *   cut from a list that changed since is refused (409) rather than repeating or passing over a question.
 * - Anyone else is refused by the server (403), not merely shown nothing: an editor (with that word or without), an
 *   owner without it (a public or link-shared artifact, a site admin), a viewer, a commenter-level
 *   viewer, a guest whatever a link gave them, an anonymous visit, the page's read-only token, and a request from
 *   another origin.
 * - The session names the panel only to the viewer whose it is, says `duvidas: true` only when the collection holds
 *   documents, and never lists `dev` among the capabilities it tells every viewer.
 * - Opening it writes nothing: no file of the artifact changes, nothing is recorded with the daemon, no event is sent.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { FrameCore, mountFrameCore, replyBytes, snapshotViewer } from '../src/frame/core.ts';
import type { CapabilityDecl } from '../src/frame/declaration.ts';
import { DEV_PAGE_DEFAULT, DEV_PAGE_MAX, devDeclared, isAnswer, mayUseDev, openDuvidas, pageOfDuvidas } from '../src/frame/dev.ts';
import type { FrameEnv, FrameReply, FrameRequest, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { localUser } from '../src/frame/local.ts';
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
  // The artifact's owner, as a site places them on an artifact no link or public access reaches.
  owner: person('u_owner', 'owner', { canDev: true }),
  // The owner's level without the environment's word: the artifact is public or shared by a link, or the viewer is a
  // site admin standing in as owner.
  ownerNoWord: person('u_owner', 'owner'),
  editor: person('u_editor', 'admin'),
  // An environment that said the word of an editor all the same: the core's own rule still keeps the panel from them.
  editorWithWord: person('u_editor2', 'admin', { canDev: true }),
  interact: person('u_interact', 'interact'),
  commenter: person('u_commenter', 'view'),
  viewer: person('u_viewer', 'view', { canComment: false }),
  // A share link that gives an editor's role to someone without an account.
  guestEditor: person('g_editor', 'admin', { guest: true }),
  // A guest is never the owner, whatever an environment says of them.
  guestWithWord: person('g_owner', 'owner', { guest: true, canDev: true }),
  // A public artifact's visitor.
  anonymous: person('anon', 'view', { guest: true, canComment: false, name: 'Anonymous' }),
  // The page's own read-only token, were it sent to the inner shell's origin.
  token: person('u_owner', 'owner', { readOnly: true, canDev: true }),
};
const REFUSED = ['ownerNoWord', 'editor', 'editorWithWord', 'interact', 'commenter', 'viewer', 'guestEditor', 'guestWithWord', 'anonymous'];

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

/** What a mounted artifact declares: its db rules, and how (or whether) it turns the Dev panel on. */
interface Declared {
  db?: CapabilityDecl;
  /** `dev` as `.artifact.json` says it; `undefined`: not declared. Default: `true`. */
  dev?: unknown;
  /** false: not a page artifact; the capabilities are its type's. */
  page?: boolean;
}

/** The artifact's own declaration, as `Artifact` publish's `capabilities` leaves it in `.artifact.json`. */
function declare(root: string, capabilities: Record<string, unknown>): void {
  writeFileSync(join(root, '.artifact.json'), `${JSON.stringify({ type: 'page', id: 'art_dev0000001', capabilities })}\n`);
}

const capabilitiesOf = (db: CapabilityDecl, dev: unknown): Record<string, unknown> => ({ db, user: {}, ...(dev === undefined ? {} : { dev }) });

function mount(declared: Declared = {}): Mounted {
  const { db = {}, page = true } = declared;
  const dev = 'dev' in declared ? declared.dev : true;
  const root = mkdtempSync(join(tmpdir(), 'oa-frame-dev-'));
  roots.push(root);
  if (page) declare(root, capabilitiesOf(db, dev));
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
      // Read only when the artifact is not a page: a type's declaration, the same for every artifact of the type.
      declaration: () => ({ key: 'dev', capabilities: capabilitiesOf(db, dev) as Record<string, CapabilityDecl>, monitoring: {} }),
      manifest: () => ({}),
      indexHtml: () => '<!doctype html><title>dev</title>',
      file: () => null,
    },
    client: { file: () => null },
    watch: null,
    restricted: true,
    contentSecurityPolicy: null,
    page,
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

describe('dev.ts: where the Dev panel is on, and who may use it', () => {
  it('only the owner, on the environment’s word; never an editor, a guest or the read-only token', () => {
    assert.equal(mayUseDev(VIEWERS.owner!), true);
    for (const who of [...REFUSED, 'token']) assert.equal(mayUseDev(VIEWERS[who]!), false, who);
  });

  it('this computer’s own viewer is the owner, with the word: nobody else reaches this computer’s own view', () => {
    assert.equal(localUser().level, 'owner');
    assert.equal(localUser().canDev, true);
    assert.equal(mayUseDev(localUser()), true);
    // The page's read-only token is never the owner's panel, on this computer either, nor is a snapshot's view, even
    // one an environment marked with the owner's word by mistake.
    assert.equal(mayUseDev({ ...localUser(), readOnly: true }), false);
    assert.equal(mayUseDev({ ...localUser(), snapshot: true }), false);
    assert.equal(mayUseDev(snapshotViewer()), false);
  });

  it('a declaration turns it on with `dev: true` or its options, and with nothing else', () => {
    for (const capabilities of [{ dev: true }, { dev: {} }, { db: true, dev: { anything: 1 } }]) assert.equal(devDeclared(capabilities), true, JSON.stringify(capabilities));
    for (const capabilities of [{}, { db: true }, { dev: false }, { dev: 'yes' }, { dev: 1 }, { dev: null }, { dev: [] }, { Dev: true }, null, undefined]) {
      assert.equal(devDeclared(capabilities as never), false, JSON.stringify(capabilities));
    }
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

  it('pages by the last question read, within one revision of the list', () => {
    const open = openDuvidas(docs);
    const first = pageOfDuvidas(open, { limit: 3 });
    assert.deepEqual(first.items.map((d) => d.id), ['q05', 'q09', 'q01']);
    assert.equal(first.total, 7);
    assert.ok(first.next_cursor);
    const second = pageOfDuvidas(openDuvidas([...docs].reverse()), { limit: 3, cursor: first.next_cursor });
    assert.deepEqual(second.items.map((d) => d.id), ['q02', 'q07', 'q10']);
    const third = pageOfDuvidas(open, { limit: 3, cursor: second.next_cursor });
    assert.deepEqual(third.items.map((d) => d.id), ['q11']);
    assert.equal(third.next_cursor, undefined, 'the last page names no next one');
    // A field the panel does not show changes nothing it is shown: the pages go on.
    const unseen = openDuvidas(docs.map((d) => (d.id === 'q09' ? { id: d.id, data: { ...(d.data as object), mentions: ['@y'], seenAt: 9 } } : d)));
    assert.deepEqual(pageOfDuvidas(unseen, { limit: 3, cursor: first.next_cursor }).items.map((d) => d.id), ['q02', 'q07', 'q10']);
  });

  it('a list that changed between two reads refuses the next page (409) rather than repeat or skip a question', () => {
    const at = (rows: Record<string, number>): DevDuvida[] => openDuvidas(Object.entries(rows).map(([id, order]) => ({ id, data: { order, q: `Q ${id}` } })));
    // a=1, b=2, c=3; the first page is a. Then a moves to 5 and b to 0: by order and id alone, the next page would be
    // c, a (a twice, b never).
    const first = pageOfDuvidas(at({ a: 1, b: 2, c: 3 }), { limit: 1 });
    assert.deepEqual(first.items.map((d) => d.id), ['a']);
    assert.throws(() => pageOfDuvidas(at({ a: 5, b: 0, c: 3 }), { limit: 2, cursor: first.next_cursor }), { code: 'stale_cursor', status: 409 });
    // So does every other change a viewer could see, before the cursor or after it.
    const open = openDuvidas(docs);
    const cursor = pageOfDuvidas(open, { limit: 3 }).next_cursor;
    const changed: [string, { id: string; data: unknown }[]][] = [
      ['answered before the cursor', docs.filter((d) => d.id !== 'q01')],
      ['added before the cursor', [...docs, { id: 'q00', data: { order: 0, q: 'New, before everything' } }]],
      ['added after the cursor', [...docs, { id: 'q99', data: { order: 99, q: 'New, last' } }]],
      ['answered after the cursor', docs.map((d) => (d.id === 'q11' ? { id: d.id, data: { ...(d.data as object), answer: 'Sim' } } : d))],
      ['edited', docs.map((d) => (d.id === 'q10' ? { id: d.id, data: { ...(d.data as object), q: 'Reworded' } } : d))],
    ];
    for (const [what, later] of changed) assert.throws(() => pageOfDuvidas(openDuvidas(later), { limit: 3, cursor }), { code: 'stale_cursor', status: 409 }, what);
    // Read again from the top, the new list pages as any other.
    const again = openDuvidas(changed[0]![1]);
    assert.deepEqual(pageOfDuvidas(again, { limit: 3 }).items.map((d) => d.id), ['q05', 'q09', 'q02']);
  });

  it('a question is answered by text that is not blank, a boolean or a finite number; anything else leaves it open', () => {
    for (const value of ['Sim', ' x ', true, false, 0, 1, -2.5]) assert.equal(isAnswer(value), true, JSON.stringify(value));
    for (const value of [undefined, null, '', '   ', '\n\t', NaN, Infinity, {}, [], ['Sim'], { text: 'Sim' }]) assert.equal(isAnswer(value), false, String(JSON.stringify(value)));
    const open = openDuvidas(
      Object.entries({ none: undefined, nul: null, empty: '', blank: '  ', obj: {}, list: [], no: false, zero: 0, yes: 'Sim' }).map(([id, answer], i) => ({
        id,
        data: { order: i, q: `Q ${id}`, ...(answer === undefined ? {} : { answer }) },
      })),
    );
    assert.deepEqual(open.map((d) => d.id), ['none', 'nul', 'empty', 'blank', 'obj', 'list']);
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
    // `[order, id]` alone (a cursor of no revision) is not one either.
    for (const cursor of ['3', 'not a cursor', Buffer.from('{"a":1}').toString('base64url'), Buffer.from('["x","y"]').toString('base64url'), Buffer.from('[1,"q09"]').toString('base64url'), Buffer.from('[1,"q09","bad rev!"]').toString('base64url')]) {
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

describe('GET /api/frame/dev/duvidas: a list that changes while it is read', () => {
  it('a question moved between two pages refuses the next one (409 stale_cursor); read again, the list is whole and once', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', { a: { order: 1, q: 'A' }, b: { order: 2, q: 'B' }, c: { order: 3, q: 'C' } });
      const first = await duvidas(core, 'owner', '?limit=1');
      assert.deepEqual(first.body.items.map((d) => d.id), ['a']);
      seed(root, 'duvidas', { a: { order: 5, q: 'A' }, b: { order: 0, q: 'B' } });
      const next = await duvidas(core, 'owner', `?limit=2&cursor=${encodeURIComponent(first.body.next_cursor!)}`);
      assert.equal(next.status, 409, next.text);
      assert.equal(next.body.error?.code, 'stale_cursor');
      assert.doesNotMatch(next.text, /"items"/, 'no page with it');
      const read = await everyPage(core, 'owner', 1);
      assert.deepEqual(read.items.map((d) => d.id), ['b', 'c', 'a']);
      // The refusal is only for whose panel it is: anyone else is told 403 first, of no list at all.
      assert.equal((await duvidas(core, 'editor', `?cursor=${encodeURIComponent(first.body.next_cursor!)}`)).status, 403);
    } finally {
      core.close();
    }
  });
});

describe('GET /api/frame/dev/duvidas: the server refuses everyone else', () => {
  it('an editor gets 403 and no question, with the environment’s word or without it', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      for (const who of ['editor', 'editorWithWord']) {
        const r = await duvidas(core, who);
        assert.equal(r.status, 403, who);
        assert.equal(r.body.error?.code, 'forbidden', who);
        assert.equal('dev' in (await sessionOf(core, who)), false, `${who}: no button either`);
      }
      assert.equal((await duvidas(core, 'owner')).body.total, 7, 'the owner of the same artifact reads them');
    } finally {
      core.close();
    }
  });

  it('an owner without the environment’s word (a public or link-shared artifact, a site admin) gets 403', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const r = await duvidas(core, 'ownerNoWord');
      assert.equal(r.status, 403);
      assert.equal(r.body.error?.code, 'forbidden');
      assert.equal('dev' in (await sessionOf(core, 'ownerNoWord')), false);
    } finally {
      core.close();
    }
  });

  it('a viewer, a commenter, an interact-level viewer, a guest whatever it was given and an anonymous visit get 403 and no question', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const told = new Set<string>();
      for (const who of REFUSED) {
        for (const query of ['', '?limit=1', '?limit=abc']) {
          const r = await duvidas(core, who, query);
          assert.equal(r.status, 403, `${who}${query}`);
          assert.equal(r.body.error?.code, 'forbidden', who);
          assert.doesNotMatch(r.text, /Third|First|Second|Last|items|total|documents/, `${who}: nothing of the questions, not even how many`);
          told.add(r.text);
        }
      }
      assert.equal(told.size, 1, 'every refusal says the same: not which rule refused');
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

  it('db rules that keep `duvidas` to the owner change nothing for the owner, and open it to nobody else', async () => {
    const { core, root } = mount({ db: { rules: [{ path: 'duvidas', read: 'owner', write: 'owner' }] } });
    try {
      seed(root, 'duvidas', FIXTURE);
      assert.equal((await duvidas(core, 'owner')).body.total, 7);
      assert.equal((await sessionOf(core, 'owner')).dev?.duvidas, true);
      assert.equal((await duvidas(core, 'editorWithWord')).status, 403);
    } finally {
      core.close();
    }
  });
});

describe('the Dev panel is on only for an artifact that turns it on', () => {
  /** The owner sees nothing of the panel and the read is refused, in the words every refusal has. */
  async function off(core: FrameCore, why: string): Promise<void> {
    const session = await sessionOf(core, 'owner');
    assert.equal('dev' in session, false, `${why}: the session names no panel, so the shell shows no button`);
    const r = await duvidas(core, 'owner');
    assert.equal(r.status, 403, why);
    assert.equal(r.body.error?.code, 'forbidden', why);
    assert.doesNotMatch(r.text, /Third|First|items|total|documents/, why);
  }

  it('an artifact that does not declare `dev` shows nothing, to its owner too, whatever its `duvidas` holds', async () => {
    const { core, root } = mount({ dev: undefined });
    try {
      seed(root, 'duvidas', FIXTURE);
      await off(core, 'not declared');
    } finally {
      core.close();
    }
  });

  it('`dev: false`, and a value that is neither true nor options, are off', async () => {
    for (const dev of [false, 'yes', 1, null]) {
      const { core, root } = mount({ dev });
      try {
        seed(root, 'duvidas', FIXTURE);
        await off(core, `dev: ${JSON.stringify(dev)}`);
      } finally {
        core.close();
      }
    }
  });

  it('a type’s declaration never turns it on: that would be every artifact of the type', async () => {
    const { core, root } = mount({ page: false, dev: true });
    try {
      seed(root, 'duvidas', FIXTURE);
      await off(core, 'a type that declares dev');
    } finally {
      core.close();
    }
  });

  it('declared with options is on, as with true', async () => {
    const { core, root } = mount({ dev: {} });
    try {
      seed(root, 'duvidas', FIXTURE);
      assert.deepEqual((await sessionOf(core, 'owner')).dev, { duvidas: true });
      assert.equal((await duvidas(core, 'owner')).body.total, 7);
    } finally {
      core.close();
    }
  });

  it('taking the declaration away refuses the very next read and tells open shells; putting it back brings the panel back', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const heard: FrameEvent[] = [];
      core.connect(get('owner', '/api/frame/events'), 'client_owner_0001', { send: (e) => heard.push(e), end: () => {} });
      assert.equal((await duvidas(core, 'owner')).status, 200);

      // No watcher here (as on a site): the route reads the declaration as it is now.
      declare(root, capabilitiesOf({}, undefined));
      const refused = await duvidas(core, 'owner');
      assert.equal(refused.status, 403, refused.text);
      assert.ok(heard.some((e) => e.t === 'rewired'), 'open shells are told to read their session again');
      await off(core, 'the declaration was taken away');
      assert.equal(core.db.listCollection('duvidas').length, 11, 'the page and its documents are as they were');

      declare(root, capabilitiesOf({}, true));
      assert.deepEqual((await sessionOf(core, 'owner')).dev, { duvidas: true });
      assert.equal((await duvidas(core, 'owner')).body.total, 7);
    } finally {
      core.close();
    }
  });
});

describe('session.dev: who is told of the panel, and when its button shows', () => {
  it('only the owner with the environment’s word, and only when the collection holds documents', async () => {
    const { core, root } = mount();
    try {
      // No `duvidas` collection: no button, for anyone.
      seed(root, 'andamento', { a1: { order: 1, status: 'voce', title: 'Other collections do not count' } });
      assert.deepEqual((await sessionOf(core, 'owner')).dev, { duvidas: false });
      for (const who of REFUSED) assert.equal('dev' in (await sessionOf(core, who)), false, who);

      // Every question answered: the collection has documents, so the button shows (and the panel says none is open).
      seed(root, 'duvidas', { a: { order: 1, q: 'Done', answer: 'Yes' } });
      assert.deepEqual((await sessionOf(core, 'owner')).dev, { duvidas: true });
      for (const who of REFUSED) assert.equal('dev' in (await sessionOf(core, who)), false, `${who}: told nothing, documents or not`);
    } finally {
      core.close();
    }
  });

  it('the capabilities a session lists never name `dev`: no viewer learns the artifact has the panel on', async () => {
    const { core } = mount();
    try {
      for (const who of ['owner', 'editor', 'viewer', 'anonymous']) {
        const session = await sessionOf(core, who);
        assert.deepEqual(Object.keys(session.capabilities).sort(), ['db', 'user'], who);
        assert.equal(session.grants.includes('dev'), false, `${who}: nor is it a capability of the page`);
      }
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
