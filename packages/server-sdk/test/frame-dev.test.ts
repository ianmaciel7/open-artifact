/**
 * The Dev panel: `GET /api/frame/dev/duvidas`, `POST /api/frame/dev/duvidas/answer` and `session.dev`, through the
 * frame core as a site mounts it, and the rules of dev.ts on their own.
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
 * - The owner answers an open question from the panel: `answer` and `answeredAt` are written into its document and
 *   nothing else, the question leaves the open list, and every open view that may read it hears of it. Everyone the
 *   read refuses is refused here too (403, before the body is read), and so are a snapshot's view, another origin, an
 *   artifact that does not turn the panel on, a write the `db` capability would not allow (not declared, or its rules),
 *   a question that is not there (404), a body with any other field or an answer that is not text of a fair length
 *   (400), and a question that changed since it was read or is answered already (409). No refusal writes anything.
 * - The owner writes what is wrong with the artifact (`POST /api/frame/dev/notes`), one new `dev_notes` document each,
 *   and reads the notes back with what the agent made of them (`GET`). The same viewers are refused the same way; where
 *   `db` is not declared, or its rules refuse the write, the notes are read and none is written.
 * - The owner reads the agent's work (`GET /api/frame/dev/andamento`): the `andamento` documents that are a card, by
 *   status then order, with the fields the panel shows and no other, and when an agent last read the owner's words.
 *   The Plano (`GET /api/frame/dev/plano`) is that work and the questions as one path.
 *   The same viewers are refused the same way, the db rules hide the same documents, and the read writes nothing.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { FrameCore, mountFrameCore, replyBytes, snapshotViewer } from '../src/frame/core.ts';
import type { CapabilityDecl } from '../src/frame/declaration.ts';
import { docSha256 } from '../src/frame/db.ts';
import {
  DEV_ANSWER_BODY_MAX,
  DEV_ANSWER_MAX,
  DEV_CARDS_MAX,
  DEV_CARD_DETAIL_MAX,
  DEV_CARD_TITLE_MAX,
  DEV_CARD_WHO_MAX,
  DEV_DECIDED_MAX,
  DEV_PAGE_DEFAULT,
  DEV_PAGE_MAX,
  answerAsk,
  cardsOf,
  devDeclared,
  isAnswer,
  lastRead,
  mayUseDev,
  openDuvidas,
  pageOfDuvidas,
  planOf,
} from '../src/frame/dev.ts';
import { DEV_NOTES_MAX, DEV_NOTE_BODY_MAX, DEV_NOTE_MAX, DEV_NOTE_PHOTOS_MAX, noteAsk, notesOf } from '../src/frame/dev-notes.ts';
import type { FrameEnv, FrameReply, FrameRequest, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { localUser } from '../src/frame/local.ts';
import type { DevAndamento, DevAnswered, DevDuvida, DevDuvidasPage, DevNotes, DevPlano, FrameEvent, FrameSession } from '../src/frame/wire.ts';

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
  // A site's snapshot view (a remote agent looking at the page), even one marked with the owner's word by mistake.
  snapshot: person('u_owner', 'owner', { snapshot: true, canDev: true }),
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
  /** `null`: the artifact does not declare `db` at all. */
  db?: CapabilityDecl | null;
  /** `dev` as `.artifact.json` says it; `undefined`: not declared. Default: `true`. */
  dev?: unknown;
  /** false: not a page artifact; the capabilities are its type's. */
  page?: boolean;
  /** `assets`, as declared; default: not declared. */
  assets?: CapabilityDecl;
  /** The folder of an artifact mounted before, opened again; default: a new one. */
  root?: string;
}

/** The artifact's own declaration, as `Artifact` publish's `capabilities` leaves it in `.artifact.json`. */
function declare(root: string, capabilities: Record<string, unknown>): void {
  writeFileSync(join(root, '.artifact.json'), `${JSON.stringify({ type: 'page', id: 'art_dev0000001', capabilities })}\n`);
}

const capabilitiesOf = (db: CapabilityDecl | null, dev: unknown, assets?: CapabilityDecl): Record<string, unknown> => ({ ...(db === null ? {} : { db }), user: {}, ...(assets === undefined ? {} : { assets }), ...(dev === undefined ? {} : { dev }) });

function mount(declared: Declared = {}): Mounted {
  const { db = {}, page = true, assets } = declared;
  const dev = 'dev' in declared ? declared.dev : true;
  const root = declared.root ?? mkdtempSync(join(tmpdir(), 'oa-frame-dev-'));
  if (!declared.root) roots.push(root);
  if (page) declare(root, capabilitiesOf(db, dev, assets));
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

  it('a message (`kind: "recado"`) is listed as one; any other `kind` is a question as before', () => {
    const open = openDuvidas([
      { id: 'm1', data: { order: 1, kind: 'recado', q: 'The names became icons', why: 'It can be undone.' } },
      { id: 'm2', data: { order: 2, kind: 'recado', q: 'Seen already', answer: 'Pode seguir' } },
      ...['pergunta', 'Recado', true, null].map((kind, i) => ({ id: `q${i}`, data: { order: 3 + i, kind, q: `Q ${i}` } })),
    ]);
    assert.deepEqual(open.map((d) => [d.id, d.kind]), [['m1', 'recado'], ['q0', undefined], ['q1', undefined], ['q2', undefined], ['q3', undefined]]);
    assert.equal('kind' in open[1]!, false);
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
      const stored = (core.db.readDb('duvidas') as { docs: { id: string; sha256: string; data: Record<string, unknown> }[] }).docs;
      const expected = openDuvidas(stored);
      assert.deepEqual(expected.map((d) => d.id), OPEN_IDS);

      // Each also carries its document's sha256 (the store's own, as the agent's read gives it): the owner may answer it.
      const withSha = expected.map((d) => ({ ...d, sha256: stored.find((doc) => doc.id === d.id)!.sha256 }));
      for (const d of withSha) assert.match(d.sha256, /^[0-9a-f]{64}$/);

      const whole = await duvidas(core, 'owner');
      assert.equal(whole.status, 200, whole.text);
      assert.deepEqual(whole.body, { items: withSha, total: 7, documents: 11 });

      for (const limit of [1, 2, 3, 6, 7, 8]) {
        const read = await everyPage(core, 'owner', limit);
        assert.deepEqual(read.items, withSha, `limit ${limit}`);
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
      const { sha256, ...shown } = r.body.items[0]!;
      assert.deepEqual(shown, { id: 'a', order: 1, q: 'Open', why: '', options: [], rec: null, conf: null });
      assert.equal(sha256, docSha256(core.db.readDoc('duvidas/a')), 'a digest of the document, and nothing of what it holds');
      assert.equal(r.body.items.length, 1);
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

// ---- answering from the panel -------------------------------------------------------------------------------------

const ANSWER = '/api/frame/dev/duvidas/answer';

/** A POST of `body` (an object, or the text to send as it is) to the answer route; `read` counts the bodies the core read. */
function post(who: string, body: unknown, more: { headers?: Record<string, string>; url?: string; method?: string; read?: { n: number } } = {}): FrameRequest {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    method: more.method ?? 'POST',
    url: more.url ?? ANSWER,
    headers: { origin: SHELL, 'x-viewer': who, 'content-type': 'application/json', ...more.headers },
    body: async () => {
      if (more.read) more.read.n++;
      return Buffer.from(text);
    },
  };
}

const send = (core: FrameCore, who: string, body: unknown, more: Parameters<typeof post>[2] = {}): Promise<{ status: number; body: DevAnswered & { error?: { code: string; message: string } }; text: string }> =>
  answer(core, post(who, body, more));

/** The sha256 the owner's panel was given for one question. */
async function shaOf(core: FrameCore, id: string): Promise<string> {
  const item = (await duvidas(core, 'owner')).body.items.find((d) => d.id === id);
  assert.ok(item?.sha256, `${id} is open and the owner may answer it`);
  return item.sha256;
}

const SHA_OF_NOTHING = 'a'.repeat(64);

/** What a mounted artifact with listeners looks like before a request, to tell that the request changed nothing. */
function watch(m: Mounted, who: string[] = ['owner', 'viewer']): { heard: Record<string, FrameEvent[]>; unchanged(what: string): Promise<void> } {
  const heard: Record<string, FrameEvent[]> = {};
  for (const w of who) {
    heard[w] = [];
    m.core.connect(get(w, '/api/frame/events'), `client_${w}_0001`, { send: (e) => heard[w]!.push(e), end: () => {} });
  }
  const before = filesOf(m.root);
  const events = (): number => Object.values(heard).reduce((n, list) => n + list.length, 0);
  const eventsBefore = events();
  return {
    heard,
    unchanged: async (what) => {
      // Past the core's one-second gathering of touches.
      await new Promise((r) => setTimeout(r, 1200));
      assert.deepEqual(filesOf(m.root), before, `${what}: the artifact folder is byte for byte as it was`);
      assert.deepEqual(m.touches, [], `${what}: nothing was recorded with the daemon`);
      assert.equal(events(), eventsBefore, `${what}: no event was sent`);
    },
  };
}

describe('dev.ts: the body of an answer', () => {
  const ok = { id: 'q09', answer: 'Yes', if_match: SHA_OF_NOTHING };

  it('takes {id, answer, if_match, photos?}, trims the answer, and takes no other field', () => {
    assert.deepEqual(answerAsk(ok), { id: 'q09', answer: 'Yes', ifMatch: SHA_OF_NOTHING, photos: [] });
    assert.deepEqual(answerAsk({ ...ok, answer: '  Free text,\nin two lines  ' }).answer, 'Free text,\nin two lines');
    assert.equal(answerAsk({ ...ok, answer: 'x'.repeat(DEV_ANSWER_MAX) }).answer.length, DEV_ANSWER_MAX);
    for (const extra of ['answeredAt', 'seenAt', 'result', 'mentions', 'history', 'q', 'options', 'order', 'data', 'path', 'collection', 'ifMatch']) {
      assert.throws(() => answerAsk({ ...ok, [extra]: 1 }), { code: 'invalid_argument', status: 400 }, extra);
    }
  });

  it('refuses an answer that is not text, is blank or is too long; an id that is not one; an if_match that is not a sha256', () => {
    for (const body of [null, undefined, 'text', 7, [], [ok]]) assert.throws(() => answerAsk(body), { code: 'invalid_argument' }, JSON.stringify(body));
    for (const value of [undefined, null, 0, 1, true, false, {}, [], ['Yes'], { text: 'Yes' }, '', '   ', '\n\t', 'x'.repeat(DEV_ANSWER_MAX + 1)]) {
      assert.throws(() => answerAsk({ ...ok, answer: value }), { code: 'invalid_argument' }, `answer ${String(JSON.stringify(value)).slice(0, 30)}`);
    }
    for (const id of [undefined, null, 9, '', '.', '..', 'a/b', '../x', 'duvidas/q09', 'a b', 'a\\b', 'x'.repeat(201), ['q09']]) {
      assert.throws(() => answerAsk({ ...ok, id }), { code: 'invalid_argument' }, `id ${String(JSON.stringify(id)).slice(0, 30)}`);
    }
    for (const ifMatch of [undefined, null, '*', '', 'abc', SHA_OF_NOTHING.toUpperCase(), `${SHA_OF_NOTHING}0`, 5, true]) {
      assert.throws(() => answerAsk({ ...ok, if_match: ifMatch }), { code: 'invalid_argument' }, `if_match ${JSON.stringify(ifMatch)}`);
    }
    // The refusal never repeats what was sent.
    assert.throws(() => answerAsk({ ...ok, secret_field: 'secret value' }), (e: Error) => !/secret/.test(e.message));
  });

  it('an answer of the longest length fits the body the route reads', () => {
    const photos = Array.from({ length: DEV_NOTE_PHOTOS_MAX }, () => 'a'.repeat(32));
    for (const answer of ['\u{1F600}'.repeat(DEV_ANSWER_MAX / 2), '\u0001'.repeat(DEV_ANSWER_MAX)]) {
      assert.ok(Buffer.byteLength(JSON.stringify({ id: 'x'.repeat(200), answer, if_match: SHA_OF_NOTHING, photos })) < DEV_ANSWER_BODY_MAX);
    }
  });
});

describe('POST /api/frame/dev/duvidas/answer: the owner answers an open question', () => {
  it('a body over the limit is 413, not "not JSON"; nothing is written', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const before = filesOf(m.root);
      // As the adapters refuse it: the read itself throws, before there is anything to parse.
      const over: FrameRequest = {
        ...post('owner', ''),
        body: async (limit) => {
          throw Object.assign(new Error(`The request is over ${limit} bytes.`), { code: 'too_large', status: 413 });
        },
      };
      const r = await answer(m.core, over);
      assert.equal(r.status, 413, r.text);
      assert.equal((r.body as { error: { code: string } }).error.code, 'too_large');
      assert.deepEqual(filesOf(m.root), before);
      assert.equal((await send(m.core, 'owner', '{not json')).status, 400);
    } finally {
      m.core.close();
    }
  });

  it('writes `answer` and `answeredAt` and nothing else; the question leaves the list; open views hear of it', async () => {
    const m = mount();
    const { core, root, touches } = m;
    try {
      seed(root, 'duvidas', FIXTURE);
      seed(root, 'andamento', { a1: { order: 1, status: 'voce', title: 'Not a question' } });
      const heard: Record<string, FrameEvent[]> = { owner: [], viewer: [] };
      for (const who of Object.keys(heard)) core.connect(get(who, '/api/frame/events'), `client_${who}_0001`, { send: (e) => heard[who]!.push(e), end: () => {} });
      const before = filesOf(root);
      const was = core.db.readDoc('duvidas/q07')!;

      const t0 = Date.now();
      const r = await send(core, 'owner', { id: 'q07', answer: 'B', if_match: await shaOf(core, 'q07') });
      const t1 = Date.now();
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(Object.keys(r.body).sort(), ['answeredAt', 'id']);
      assert.equal(r.body.id, 'q07');
      assert.ok(Number.isInteger(r.body.answeredAt) && r.body.answeredAt >= t0 && r.body.answeredAt <= t1, 'the server’s own clock, in milliseconds');

      // The document: the two fields, and every other one as it was (the mentions and the rest the panel never shows).
      const now = core.db.readDoc('duvidas/q07')!;
      assert.deepEqual(now, { ...was, answer: 'B', answeredAt: r.body.answeredAt });
      assert.deepEqual(Object.keys(now).sort(), [...new Set([...Object.keys(was), 'answer', 'answeredAt'])].sort());
      // No other file of the artifact changed.
      const after = filesOf(root);
      assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
      for (const name of Object.keys(before)) if (name !== 'db/duvidas/q07.json') assert.equal(after[name], before[name], name);

      // It left the open list; the collection still counts it.
      const list = await duvidas(core, 'owner');
      assert.deepEqual(list.body.items.map((d) => d.id), OPEN_IDS.filter((id) => id !== 'q07'));
      assert.equal(list.body.total, 6);
      assert.equal(list.body.documents, 11);

      // Open views that may read the document hear of it, as of any db write; the daemon records who wrote.
      for (const who of ['owner', 'viewer']) assert.deepEqual(heard[who]!.filter((e) => e.t === 'db'), [{ t: 'db', paths: ['duvidas/q07'] }], who);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      assert.equal(touches.length, 1);
      assert.match(JSON.stringify(touches[0]), /"db\/duvidas\/q07"/);
    } finally {
      core.close();
    }
  });

  it('free text is written trimmed, at any length up to the limit; a question without options is answered the same way', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const r = await send(core, 'owner', { id: 'q01', answer: '  Neither: do it another way.\nSecond line.  ', if_match: await shaOf(core, 'q01') });
      assert.equal(r.status, 200, r.text);
      assert.equal(core.db.readDoc('duvidas/q01')!.answer, 'Neither: do it another way.\nSecond line.');
      const long = 'ã'.repeat(DEV_ANSWER_MAX);
      const second = await send(core, 'owner', { id: 'q05', answer: long, if_match: await shaOf(core, 'q05') });
      assert.equal(second.status, 200, second.text);
      assert.equal(core.db.readDoc('duvidas/q05')!.answer, long);
    } finally {
      core.close();
    }
  });

  it('a text at the limit fits the store whatever its characters are; one the document has no room for is refused as too large, and nothing is written', async () => {
    assert.deepEqual([DEV_ANSWER_MAX, DEV_NOTE_MAX], [40_000, 40_000], 'one limit for both');
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', { ...FIXTURE, full: { order: 1, q: 'Full?', why: 'w'.repeat(250_000) } });
      const worst = '\u0001'.repeat(DEV_ANSWER_MAX);
      const r = await send(core, 'owner', { id: 'q05', answer: worst, if_match: await shaOf(core, 'q05') });
      assert.equal(r.status, 200, r.text);
      assert.equal(core.db.readDoc('duvidas/q05')!.answer, worst);
      const no = await send(core, 'owner', { id: 'full', answer: 'x'.repeat(DEV_ANSWER_MAX), if_match: await shaOf(core, 'full') });
      assert.deepEqual([no.status, no.body.error?.code], [409, 'too_large']);
      assert.equal('answer' in core.db.readDoc('duvidas/full')!, false);
    } finally {
      core.close();
    }
  });

  it('with `assets`: an answer holds the pictures uploaded here, which the next answer does not inherit; without, they are refused', async () => {
    const m = mount({ db: {}, assets: {} });
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const upload = async (type: string): Promise<string> => {
        const r = await answer(m.core, post('owner', `${type} bytes`, { url: `/api/frame/upload?type=${encodeURIComponent(type)}`, headers: { 'content-type': 'application/octet-stream' } }));
        assert.equal(r.status, 200, r.text);
        return r.body.result.id as string;
      };
      const photo = await upload('image/png');
      const words = await upload('text/plain');
      const before = m.core.db.readDoc('duvidas/q05');
      for (const photos of [[words], ['f'.repeat(32)]]) {
        const no = await send(m.core, 'owner', { id: 'q05', answer: 'See', if_match: await shaOf(m.core, 'q05'), photos });
        assert.deepEqual([no.status, no.body.error?.code], [400, 'photo_refused']);
      }
      for (const photos of ['x', ['../x'], Array.from({ length: DEV_NOTE_PHOTOS_MAX + 1 }, (_, i) => String(i).padStart(32, '0'))]) {
        assert.equal((await send(m.core, 'owner', { id: 'q05', answer: 'See', if_match: await shaOf(m.core, 'q05'), photos })).body.error?.code, 'invalid_argument');
      }
      assert.deepEqual(m.core.db.readDoc('duvidas/q05'), before, 'nothing written');
      const r = await send(m.core, 'owner', { id: 'q05', answer: 'See the picture', if_match: await shaOf(m.core, 'q05'), photos: [photo, photo] });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(m.core.db.readDoc('duvidas/q05'), { ...before, answer: 'See the picture', answeredAt: r.body.answeredAt, answerPhotos: [photo] });
      assert.equal((await answer(m.core, get('owner', `/_blob/${photo}`))).status, 200);
      // The agent asks again.
      m.core.db.update('duvidas/q05', { answer: null });
      const again = await send(m.core, 'owner', { id: 'q05', answer: 'Only words', if_match: await shaOf(m.core, 'q05') });
      assert.equal(again.status, 200, again.text);
      assert.deepEqual(m.core.db.readDoc('duvidas/q05')!.answerPhotos, []);
      // Where the artifact keeps no files.
      const plain = mount({ root: m.root });
      try {
        const no = await send(plain.core, 'owner', { id: 'q09', answer: 'See', if_match: await shaOf(plain.core, 'q09'), photos: [photo] });
        assert.deepEqual([no.status, no.body.error?.code], [403, 'not_granted']);
      } finally {
        plain.core.close();
      }
    } finally {
      m.core.close();
    }
  });

  it('db rules that keep `duvidas` to the owner change nothing for the owner', async () => {
    const { core, root } = mount({ db: { rules: [{ path: 'duvidas', read: 'owner', write: 'owner' }] } });
    try {
      seed(root, 'duvidas', FIXTURE);
      const heard: FrameEvent[] = [];
      core.connect(get('viewer', '/api/frame/events'), 'client_viewer_0001', { send: (e) => heard.push(e), end: () => {} });
      const r = await send(core, 'owner', { id: 'q09', answer: 'Yes', if_match: await shaOf(core, 'q09') });
      assert.equal(r.status, 200, r.text);
      assert.equal(core.db.readDoc('duvidas/q09')!.answer, 'Yes');
      assert.deepEqual(heard.filter((e) => e.t === 'db'), [], 'a viewer the rules keep the document from hears nothing of it');
    } finally {
      core.close();
    }
  });
});

describe('POST /api/frame/dev/duvidas/answer: the server refuses everyone but the owner', () => {
  it('an editor, an owner without the environment’s word, a viewer, a commenter, a guest and an anonymous visit get 403, their body unread', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const sha = await shaOf(m.core, 'q09');
      const w = watch(m);
      const told = new Set<string>();
      for (const who of REFUSED) {
        // A good answer, a broken one and no JSON at all: the refusal is the same, and comes before any of it is read.
        for (const body of [{ id: 'q09', answer: 'Yes', if_match: sha }, { id: 'nope', answer: 5, extra: true }, '{not json']) {
          const read = { n: 0 };
          const r = await send(m.core, who, body, { read });
          assert.equal(r.status, 403, who);
          assert.equal(r.body.error?.code, 'forbidden', who);
          assert.equal(read.n, 0, `${who}: the body was not read`);
          assert.doesNotMatch(r.text, /First|q09|answer|if_match|sha/i, `${who}: nothing of the questions or of what the route takes`);
          told.add(r.text);
        }
      }
      assert.equal(told.size, 1, 'every refusal says the same: not which rule refused');
      assert.equal(told.has((await duvidas(m.core, 'editor')).text), true, 'and the same as the read’s');
      await w.unchanged('refused viewers');
    } finally {
      m.core.close();
    }
  });

  it('the page’s read-only token, a snapshot’s view and a request from another origin are refused before the route', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const body = { id: 'q09', answer: 'Yes', if_match: await shaOf(m.core, 'q09') };
      const w = watch(m);
      for (const who of ['token', 'snapshot']) {
        const read = { n: 0 };
        const r = await send(m.core, who, body, { read });
        assert.equal(r.status, 403, who);
        assert.equal(read.n, 0, `${who}: the body was not read`);
        assert.doesNotMatch(r.text, /answeredAt/, who);
      }
      for (const origin of [PAGE, 'https://elsewhere.example.test', 'null']) {
        const r = await send(m.core, 'owner', body, { headers: { origin } });
        assert.equal(r.status, 403, origin);
      }
      // No Origin header: a cross-site request is still told apart.
      const crossSite = await answer(m.core, { ...post('owner', body), headers: { 'x-viewer': 'owner', 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' } });
      assert.equal(crossSite.status, 403);
      await w.unchanged('token, snapshot and other origins');
    } finally {
      m.core.close();
    }
  });

  it('only a POST of JSON writes: a GET, a PUT, a DELETE and a form are refused, and a GET with the answer in its address too', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const sha = await shaOf(m.core, 'q09');
      const body = { id: 'q09', answer: 'Yes', if_match: sha };
      const w = watch(m);
      for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
        const r = await send(m.core, 'owner', body, { method });
        assert.ok(r.status === 404 || r.status === 405, `${method} → ${r.status}`);
      }
      const inAddress = await send(m.core, 'owner', '', { method: 'GET', url: `${ANSWER}?id=q09&answer=Yes&if_match=${sha}` });
      assert.ok(inAddress.status === 404 || inAddress.status === 405, `GET with a query → ${inAddress.status}`);
      for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data']) {
        const r = await send(m.core, 'owner', body, { headers: { 'content-type': type } });
        assert.equal(r.status, 415, type);
      }
      await w.unchanged('other methods and content types');
    } finally {
      m.core.close();
    }
  });

  it('an artifact that does not turn the panel on refuses its owner too (403), whatever its `duvidas` holds', async () => {
    for (const declared of [{ dev: undefined }, { dev: false }, { page: false, dev: true }] as Declared[]) {
      const m = mount(declared);
      try {
        seed(m.root, 'duvidas', FIXTURE);
        const w = watch(m);
        const read = { n: 0 };
        const r = await send(m.core, 'owner', { id: 'q09', answer: 'Yes', if_match: docSha256(m.core.db.readDoc('duvidas/q09')) }, { read });
        assert.equal(r.status, 403, JSON.stringify(declared));
        assert.equal(r.body.error?.code, 'forbidden');
        assert.equal(read.n, 0);
        await w.unchanged(JSON.stringify(declared));
      } finally {
        m.core.close();
      }
    }
  });

  it('taking the declaration away refuses the very next answer', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const body = { id: 'q09', answer: 'Yes', if_match: await shaOf(m.core, 'q09') };
      declare(m.root, capabilitiesOf({}, undefined));
      const r = await send(m.core, 'owner', body);
      assert.equal(r.status, 403, r.text);
      assert.equal(m.core.db.readDoc('duvidas/q09')!.answer, undefined);
    } finally {
      m.core.close();
    }
  });
});

describe('POST /api/frame/dev/duvidas/answer: never more than the db capability would let the viewer write', () => {
  it('an artifact that does not declare `db`: the questions are shown without a sha256, and an answer is refused (403 not_granted)', async () => {
    const m = mount({ db: null });
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const list = await duvidas(m.core, 'owner');
      assert.equal(list.body.total, 7);
      for (const item of list.body.items) assert.equal('sha256' in item, false, `${item.id}: nothing to answer with`);
      const w = watch(m);
      const r = await send(m.core, 'owner', { id: 'q09', answer: 'Yes', if_match: docSha256(m.core.db.readDoc('duvidas/q09')) });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.body.error?.code, 'not_granted');
      await w.unchanged('db not declared');
    } finally {
      m.core.close();
    }
  });

  it('db rules that let the owner read `duvidas` and nobody write it: shown without a sha256, and an answer is refused', async () => {
    // `write: "self"` on the prefix of a {self} rule: nobody writes a document there that is not their own.
    const rules = [{ path: 'duvidas', read: 'view', write: 'self' }, { path: 'duvidas/{self}', read: 'view', write: 'view' }];
    const m = mount({ db: { rules } });
    try {
      seed(m.root, 'duvidas', FIXTURE);
      assert.equal(m.core.mayDb(VIEWERS.owner!, ['duvidas', 'q09'], 'read'), true, 'the fixture: the owner reads it');
      assert.equal(m.core.mayDb(VIEWERS.owner!, ['duvidas', 'q09'], 'write'), false, 'the fixture: and may not write it');
      const list = await duvidas(m.core, 'owner');
      assert.equal(list.body.total, 7);
      for (const item of list.body.items) assert.equal('sha256' in item, false, item.id);
      const w = watch(m);
      const r = await send(m.core, 'owner', { id: 'q09', answer: 'Yes', if_match: docSha256(m.core.db.readDoc('duvidas/q09')) });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.body.error?.code, 'not_granted');
      await w.unchanged('db rules refuse the write');
    } finally {
      m.core.close();
    }
  });
});

describe('POST /api/frame/dev/duvidas/answer: what it takes, and on which document', () => {
  it('a question that is not in `duvidas` is 404; a document of another collection cannot be named', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      seed(m.root, 'andamento', { a1: { order: 1, q: 'Looks like a question', status: 'voce' } });
      const w = watch(m);
      const missing = await send(m.core, 'owner', { id: 'q99', answer: 'Yes', if_match: SHA_OF_NOTHING });
      assert.equal(missing.status, 404, missing.text);
      assert.equal(missing.body.error?.code, 'not_found');
      // The id is one segment of `duvidas`: a1 of `andamento` is not found there, and no path leads to it.
      const other = docSha256(m.core.db.readDoc('andamento/a1'));
      assert.equal((await send(m.core, 'owner', { id: 'a1', answer: 'Yes', if_match: other })).status, 404);
      for (const id of ['../andamento/a1', 'andamento/a1', '..', 'duvidas/q09', '/q09']) {
        const r = await send(m.core, 'owner', { id, answer: 'Yes', if_match: other });
        assert.equal(r.status, 400, id);
        assert.equal(r.body.error?.code, 'invalid_argument', id);
      }
      await w.unchanged('missing and misnamed documents');
      assert.equal(existsNew(m.root), false, 'no document was made');
    } finally {
      m.core.close();
    }
  });

  it('any field but id, answer and if_match is refused (400), `answeredAt` included: nothing is written', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const ok = { id: 'q09', answer: 'Yes', if_match: await shaOf(m.core, 'q09') };
      const w = watch(m);
      for (const extra of [{ answeredAt: 1 }, { seenAt: 0 }, { result: 'done' }, { mentions: ['@x'] }, { q: 'Reworded' }, { options: [] }, { order: 0 }, { data: { secret: 1 } }, { path: 'andamento/a1' }]) {
        const r = await send(m.core, 'owner', { ...ok, ...extra });
        assert.equal(r.status, 400, JSON.stringify(extra));
        assert.equal(r.body.error?.code, 'invalid_argument', JSON.stringify(extra));
      }
      await w.unchanged('extra fields');
    } finally {
      m.core.close();
    }
  });

  it('an answer that is not text, is blank or is too long, an if_match that is not a sha256, and a body that is not JSON are refused (400)', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const sha = await shaOf(m.core, 'q09');
      const w = watch(m);
      const bodies: unknown[] = [
        ...[5, true, null, {}, ['Yes'], '', '   ', 'x'.repeat(DEV_ANSWER_MAX + 1)].map((value) => ({ id: 'q09', answer: value, if_match: sha })),
        { id: 'q09', if_match: sha },
        ...[undefined, null, '*', 'abc', sha.toUpperCase()].map((ifMatch) => ({ id: 'q09', answer: 'Yes', ...(ifMatch === undefined ? {} : { if_match: ifMatch }) })),
        { answer: 'Yes', if_match: sha },
        '{not json',
        '[]',
        '"Yes"',
        '',
      ];
      for (const body of bodies) {
        const r = await send(m.core, 'owner', body);
        assert.equal(r.status, 400, String(JSON.stringify(body)).slice(0, 60));
        assert.equal(r.body.error?.code, 'invalid_argument');
      }
      await w.unchanged('bad bodies');
    } finally {
      m.core.close();
    }
  });

  it('a question that changed since it was read is refused (409) and left as it is; read again, it is answered', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const old = await shaOf(m.core, 'q09');
      // The agent rewords the question after the panel read it.
      seed(m.root, 'duvidas', { q09: { ...(FIXTURE.q09 as object), q: 'First, reworded', options: ['Sim', 'Não'] } });
      const w = watch(m);
      const stale = await send(m.core, 'owner', { id: 'q09', answer: 'Yes', if_match: old });
      assert.equal(stale.status, 409, stale.text);
      assert.equal(stale.body.error?.code, 'conflict');
      assert.doesNotMatch(stale.text, /reworded|Sim/, 'the refusal carries nothing of the document');
      await w.unchanged('a stale version');

      const fresh = await shaOf(m.core, 'q09');
      assert.notEqual(fresh, old);
      assert.equal((await send(m.core, 'owner', { id: 'q09', answer: 'Sim', if_match: fresh })).status, 200);
      assert.equal(m.core.db.readDoc('duvidas/q09')!.answer, 'Sim');
    } finally {
      m.core.close();
    }
  });

  it('a question answered already is refused (409), by the version it has now too: one answer never lands on another', async () => {
    const m = mount();
    try {
      seed(m.root, 'duvidas', FIXTURE);
      const sha = await shaOf(m.core, 'q09');
      const first = await send(m.core, 'owner', { id: 'q09', answer: 'Yes', if_match: sha });
      assert.equal(first.status, 200, first.text);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      m.touches.length = 0;
      const w = watch(m);
      // The same press again (a second tab, a double click): the version it read is gone.
      const again = await send(m.core, 'owner', { id: 'q09', answer: 'No', if_match: sha });
      assert.equal(again.status, 409);
      // With the document's version as it is now: it is not open, so it takes no answer.
      for (const id of ['q09', 'q03', 'q04', 'q08']) {
        const r = await send(m.core, 'owner', { id, answer: 'No', if_match: docSha256(m.core.db.readDoc(`duvidas/${id}`)) });
        assert.equal(r.status, 409, id);
        assert.equal(r.body.error?.code, 'conflict', id);
      }
      await w.unchanged('answered and not-a-question documents');
      assert.equal(m.core.db.readDoc('duvidas/q09')!.answer, 'Yes');
    } finally {
      m.core.close();
    }
  });
});

/** Whether the store holds a document the fixtures did not seed. */
function existsNew(root: string): boolean {
  const seeded = new Set([...Object.keys(FIXTURE).map((id) => `db/duvidas/${id}.json`), 'db/andamento/a1.json']);
  return Object.keys(filesOf(root)).some((name) => name.startsWith('db/') && name.endsWith('.json') && !seeded.has(name));
}

// ---- the agent's work (Andamento), read only ------------------------------------------------------------------------

const andamento = (core: FrameCore, who: string, more: { headers?: Record<string, string>; method?: string } = {}): Promise<{ status: number; body: DevAndamento & { error?: { code: string } }; text: string }> =>
  answer(core, { ...get(who, '/api/frame/dev/andamento', more.headers), method: more.method ?? 'GET' });

/** Work as an agent leaves it: cards of each status, out of order, and documents that are no card. */
const WORK: Record<string, unknown> = {
  w01: { order: 2, status: 'fazendo', title: 'Build the list', detail: 'Half way.', who: 'agent-a', updatedAt: 1_700_000_000_000 },
  w02: { order: 1, status: 'feito', title: 'Draft the plan', who: 'agent-b', updatedAt: 1_600_000_000_000 },
  w03: { order: 9, status: 'voce', title: 'Pick a colour', detail: 'Two choices wait.', mark: { v: 'ok', at: 5 }, seenAt: 7, result: 'kept from the panel' },
  w04: { order: 1, status: 'fila', title: 'Write the tests' },
  w05: { order: 1, status: 'fazendo', title: 'Wire the button', updatedAt: 'yesterday' },
  w06: { status: 'voce', title: '  Read the draft  ', who: 7, detail: null },
  // No card: no title, a blank one, a status that is not one of the four, none, and what is not an object.
  x01: { order: 0, status: 'fazendo' },
  x02: { order: 0, status: 'fazendo', title: '   ' },
  x03: { order: 0, status: 'done', title: 'Another vocabulary' },
  x04: { order: 0, title: 'No status' },
  x05: ['fazendo', 'A list'],
  x06: { order: 0, status: ['voce'], title: 'A status that is a list' },
};
const WORK_ORDER = ['w06', 'w03', 'w05', 'w01', 'w04', 'w02'];

describe('dev.ts: the agent’s work and its last read', () => {
  const docsOf = (docs: Record<string, unknown>): { id: string; data: unknown }[] => Object.entries(docs).map(([id, data]) => ({ id, data }));

  it('keeps the documents that are a card, by status (with the owner first, done last), then order, then id', () => {
    const out = cardsOf(docsOf(WORK));
    assert.deepEqual(out.items.map((c) => c.id), WORK_ORDER);
    assert.equal(out.total, 6);
    for (const [status, n] of Object.entries(out.counts)) assert.equal(n, out.items.filter((c) => c.status === status).length, status);
    assert.deepEqual(out.items[3], { id: 'w01', order: 2, status: 'fazendo', title: 'Build the list', detail: 'Half way.', who: 'agent-a', updatedAt: 1_700_000_000_000 });
    // What the agent did not write, or wrote as something else, is '' or null; the title is trimmed.
    assert.deepEqual(out.items[0], { id: 'w06', order: 0, status: 'voce', title: 'Read the draft', detail: '', who: '', updatedAt: null });
    assert.equal(out.items[2]!.updatedAt, null);
    // The same whatever order the store lists them in.
    assert.deepEqual(cardsOf(docsOf(WORK).reverse()).items, out.items);
  });

  it('carries only the fields the panel shows, and cuts long texts', () => {
    const out = cardsOf(docsOf({ a: { status: 'voce', title: 't'.repeat(999), detail: 'd'.repeat(9999), who: 'w'.repeat(999), mark: { v: 'ok' }, seenAt: 1, result: 'r', secret: 's' } }));
    assert.deepEqual(Object.keys(out.items[0]!).sort(), ['detail', 'id', 'order', 'status', 'title', 'updatedAt', 'who']);
    assert.equal(out.items[0]!.title.length, DEV_CARD_TITLE_MAX);
    assert.equal(out.items[0]!.detail.length, DEV_CARD_DETAIL_MAX);
    assert.equal(out.items[0]!.who.length, DEV_CARD_WHO_MAX);
  });

  it('gives at most DEV_CARDS_MAX cards, what waits for the owner first, and still counts them all', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < DEV_CARDS_MAX + 30; i++) many[`d${String(i).padStart(4, '0')}`] = { order: i, status: 'feito', title: `Done ${i}` };
    many.mine = { order: 999, status: 'voce', title: 'Waits for the owner' };
    const out = cardsOf(docsOf(many));
    assert.equal(out.items.length, DEV_CARDS_MAX);
    assert.equal(out.total, DEV_CARDS_MAX + 31);
    assert.deepEqual(out.counts, { voce: 1, fazendo: 0, fila: 0, feito: DEV_CARDS_MAX + 30 }, 'each status is counted whole too');
    assert.equal(out.items[0]!.id, 'mine');
  });

  it('the last read is {at, by} only when the document holds a time', () => {
    assert.deepEqual(lastRead({ at: 1_700_000_000_000, by: 'agent-a', extra: 'x' }), { at: 1_700_000_000_000, by: 'agent-a' });
    assert.deepEqual(lastRead({ at: 5 }), { at: 5, by: '' });
    assert.equal(lastRead({ at: 5, by: 'w'.repeat(999) })!.by.length, DEV_CARD_WHO_MAX);
    for (const data of [null, undefined, 'text', 7, [], {}, { by: 'agent-a' }, { at: 'now' }, { at: 0 }, { at: -1 }, { at: Number.NaN }]) assert.equal(lastRead(data), null, JSON.stringify(data));
  });
});

describe('GET /api/frame/dev/andamento: the owner reads the agent’s work', () => {
  it('the cards in order, the count of documents, and the last read; nothing else of a document', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'andamento', WORK);
      seed(root, 'meta', { leitura: { at: 1_700_000_100_000, by: 'agent-a' }, other: { secret: 'never read' } });
      seed(root, 'duvidas', FIXTURE);
      const r = await andamento(core, 'owner');
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(Object.keys(r.body).sort(), ['counts', 'documents', 'items', 'read', 'total']);
      assert.deepEqual(r.body.items.map((c) => c.id), WORK_ORDER);
      assert.equal(r.body.total, 6);
      // Every document of the collection the store lists (it lists no file that is not a JSON object: x05).
      assert.equal(r.body.documents, 11);
      assert.deepEqual(r.body.read, { at: 1_700_000_100_000, by: 'agent-a' });
      assert.doesNotMatch(r.text, /mark|seenAt|result|kept from the panel|never read|Another vocabulary|First/, 'no other field, no other document, no other collection');
    } finally {
      core.close();
    }
  });

  it('no `andamento` and no `meta/leitura`: an empty answer, not an error', async () => {
    const { core, root } = mount();
    try {
      seed(root, 'duvidas', FIXTURE);
      const r = await andamento(core, 'owner');
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.body, { items: [], total: 0, counts: { voce: 0, fazendo: 0, fila: 0, feito: 0 }, documents: 0, read: null });
    } finally {
      core.close();
    }
  });

  it('reading it writes nothing: no file changes, nothing is recorded with the daemon, no event is sent', async () => {
    const m = mount();
    try {
      seed(m.root, 'andamento', WORK);
      seed(m.root, 'meta', { leitura: { at: 5, by: 'agent-a' } });
      const w = watch(m);
      for (let i = 0; i < 3; i++) assert.equal((await andamento(m.core, 'owner')).status, 200);
      await w.unchanged('reading the work');
    } finally {
      m.core.close();
    }
  });

  it('db rules hide the same documents the db capability would: a card the owner may not read is not shown, nor the last read', async () => {
    // A {self} rule: under `andamento`, each viewer reads only the document named by their own id.
    const m = mount({ db: { rules: [{ path: 'andamento', read: 'self', write: 'self' }, { path: 'andamento/{self}', read: 'view', write: 'view' }, { path: 'meta', read: 'self', write: 'self' }, { path: 'meta/{self}', read: 'view', write: 'view' }] } });
    try {
      seed(m.root, 'andamento', { ...WORK, u_owner: { status: 'voce', title: 'The owner’s own' } });
      seed(m.root, 'meta', { leitura: { at: 5, by: 'agent-a' } });
      assert.equal(m.core.mayDb(VIEWERS.owner!, ['andamento', 'w01'], 'read'), false, 'the fixture: the rules keep w01 from the owner');
      assert.equal(m.core.mayDb(VIEWERS.owner!, ['meta', 'leitura'], 'read'), false, 'the fixture: and the last read');
      const r = await andamento(m.core, 'owner');
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.body.items.map((c) => c.id), ['u_owner']);
      assert.deepEqual([r.body.total, r.body.documents, r.body.read], [1, 1, null]);
      assert.doesNotMatch(r.text, /Build the list|agent-a/);
    } finally {
      m.core.close();
    }
  });
});

describe('GET /api/frame/dev/andamento: the server refuses everyone but the owner', () => {
  it('an editor, an owner without the environment’s word, a viewer, a commenter, a guest and an anonymous visit get the questions’ own 403', async () => {
    const m = mount();
    try {
      seed(m.root, 'andamento', WORK);
      seed(m.root, 'meta', { leitura: { at: 5, by: 'agent-a' } });
      seed(m.root, 'duvidas', FIXTURE);
      const w = watch(m);
      const told = new Set<string>();
      for (const who of REFUSED) {
        const r = await andamento(m.core, who);
        assert.equal(r.status, 403, who);
        assert.equal(r.body.error?.code, 'forbidden', who);
        assert.doesNotMatch(r.text, /Build the list|agent-a|items|total|documents|read"/, `${who}: nothing of the work`);
        told.add(r.text);
      }
      assert.equal(told.size, 1, 'every refusal says the same');
      assert.equal(told.has((await duvidas(m.core, 'editor')).text), true, 'and the same as the questions’');
      await w.unchanged('refused viewers');
    } finally {
      m.core.close();
    }
  });

  it('the page’s read-only token, a snapshot’s view and another origin are refused before the route', async () => {
    const m = mount();
    try {
      seed(m.root, 'andamento', WORK);
      for (const who of ['token', 'snapshot']) {
        const r = await andamento(m.core, who);
        assert.equal(r.status, 403, who);
        assert.doesNotMatch(r.text, /Build the list/, who);
      }
      for (const origin of [PAGE, 'https://elsewhere.example.test', 'null']) {
        const r = await andamento(m.core, 'owner', { headers: { origin } });
        assert.equal(r.status, 403, origin);
        assert.doesNotMatch(r.text, /Build the list/, origin);
      }
    } finally {
      m.core.close();
    }
  });

  it('an artifact that does not turn the panel on refuses its owner too; and it is a GET only', async () => {
    for (const declared of [{ dev: undefined }, { dev: false }, { page: false, dev: true }] as Declared[]) {
      const m = mount(declared);
      try {
        seed(m.root, 'andamento', WORK);
        const r = await andamento(m.core, 'owner');
        assert.equal(r.status, 403, JSON.stringify(declared));
        assert.doesNotMatch(r.text, /Build the list/);
      } finally {
        m.core.close();
      }
    }
    const m = mount();
    try {
      seed(m.root, 'andamento', WORK);
      const w = watch(m);
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
        const r = await answer(m.core, { ...post('owner', { id: 'w01', status: 'feito' }, { url: '/api/frame/dev/andamento' }), method });
        assert.ok(r.status >= 400, `${method} → ${r.status}`);
        assert.doesNotMatch(r.text, /Build the list/, method);
      }
      await w.unchanged('other methods');
      // Taking the declaration away refuses the very next read.
      declare(m.root, capabilitiesOf({}, undefined));
      assert.equal((await andamento(m.core, 'owner')).status, 403);
    } finally {
      m.core.close();
    }
  });
});

// ---- the plan (Plano), read only -------------------------------------------------------------------------------------

describe('dev.ts: the plan, from the work and the questions', () => {
  const docsOf = (docs: Record<string, unknown>): { id: string; data: unknown }[] => Object.entries(docs).map(([id, data]) => ({ id, data }));
  const asks = docsOf({
    a1: { order: 2, q: 'Which colour?', options: ['Blue'], rec: 0 },
    a2: { order: 1, q: 'Read this', kind: 'recado' },
    b1: { order: 1, q: 'Keep it?', answer: true, answeredAt: 10 },
    b2: { order: 2, q: 'How many?', answer: 0, answeredAt: 30, mentions: ['kept from the panel'] },
    b3: { order: 3, q: 'Which name?', answer: '  Plan ' },
    x1: { answer: 'no question' },
    x2: ['a list'],
  });

  it('one point for each card, in the state its status says, from what is done to what is planned; the questions in their own', () => {
    const plan = planOf(docsOf(WORK), asks);
    assert.deepEqual(plan.nodes.map((n) => [n.key, n.state, n.title]), [
      ['trabalho:w02', 'confirmado', 'Draft the plan'],
      ['perguntas', 'duvida', 'Perguntas'],
      ['trabalho:w06', 'duvida', 'Read the draft'],
      ['trabalho:w03', 'duvida', 'Pick a colour'],
      ['trabalho:w05', 'execucao', 'Wire the button'],
      ['trabalho:w01', 'execucao', 'Build the list'],
      ['trabalho:w04', 'planejado', 'Write the tests'],
    ]);
    assert.equal(plan.openCount, 4, 'two open questions and two cards that wait');
    assert.equal(plan.left, 0);
    // A card is what its document says, and no question is put under it: none names a card.
    assert.deepEqual(plan.nodes[5], { key: 'trabalho:w01', state: 'execucao', title: 'Build the list', draft: 'Half way.', who: 'agent-a', updatedAt: 1_700_000_000_000, questions: [], asked: 0, decided: [], answered: 0 });
    const own = plan.nodes[1]!;
    assert.deepEqual(own.questions, openDuvidas(asks), 'the open ones, as the first tab has them');
    assert.deepEqual([own.asked, own.answered], [2, 3]);
    assert.deepEqual(own.decided, [
      { id: 'b2', q: 'How many?', answer: '0', answeredAt: 30 },
      { id: 'b1', q: 'Keep it?', answer: 'Sim', answeredAt: 10 },
      { id: 'b3', q: 'Which name?', answer: 'Plan', answeredAt: null },
    ]);
  });

  it('what is done last comes first among what is done, as on the board; the same whatever order the documents come in', () => {
    const cards = docsOf({ a: { order: 1, status: 'feito', title: 'A', updatedAt: 5 }, b: { order: 2, status: 'feito', title: 'B', updatedAt: 9 }, c: { order: 3, status: 'feito', title: 'C' } });
    assert.deepEqual(planOf(cards, []).nodes.map((n) => n.title), ['B', 'A', 'C']);
    assert.deepEqual(planOf([...cards].reverse(), [...asks].reverse()), planOf(cards, asks));
  });

  it('nothing stored is no point; every question answered leaves their point, confirmed; a card cannot take its name', () => {
    assert.deepEqual(planOf([], []), { nodes: [], openCount: 0, left: 0 });
    const answered = planOf([], asks.filter((d) => d.id.startsWith('b')));
    assert.deepEqual([answered.nodes.map((n) => [n.key, n.state]), answered.openCount], [[['perguntas', 'confirmado']], 0]);
    assert.deepEqual(planOf(docsOf({ perguntas: { status: 'fila', title: 'Another' } }), []).nodes.map((n) => n.key), ['trabalho:perguntas']);
  });

  it('long lists are cut, and still counted whole', () => {
    const many = (n: number, data: (i: number) => unknown): { id: string; data: unknown }[] => Array.from({ length: n }, (_, i) => ({ id: `d${String(i).padStart(4, '0')}`, data: data(i) }));
    const plan = planOf(many(DEV_CARDS_MAX + 3, () => ({ status: 'fila', title: 'T' })), [...many(DEV_PAGE_MAX + 1, () => ({ q: 'Q' })), ...many(DEV_DECIDED_MAX + 1, (i) => ({ q: 'Q', answer: `${i}` }))]);
    assert.equal(plan.left, 3);
    const own = plan.nodes[0]!;
    assert.deepEqual([own.questions.length, own.asked, own.decided.length, own.answered], [DEV_PAGE_MAX, DEV_PAGE_MAX + 1, DEV_DECIDED_MAX, DEV_DECIDED_MAX + 1]);
    assert.equal(plan.openCount, DEV_PAGE_MAX + 1);
  });

  it('a plan past the limit keeps what is done and what waits for the owner, and cuts what is planned (#373)', () => {
    const many = (n: number, prefix: string, data: (i: number) => unknown): { id: string; data: unknown }[] => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${String(i).padStart(4, '0')}`, data: data(i) }));
    const states = (plan: DevPlano): Record<string, number> => plan.nodes.reduce<Record<string, number>>((acc, n) => ({ ...acc, [n.state]: (acc[n.state] ?? 0) + 1 }), {});
    // The case the re-test reproduced: 200 queued points and one finished point.
    const queued = many(DEV_CARDS_MAX, 'q', (i) => ({ order: i, status: 'fila', title: `Queued ${i}` }));
    const one = planOf([...queued, { id: 'done', data: { status: 'feito', title: 'Finished', updatedAt: 7 } }], []);
    assert.equal(one.nodes.length, DEV_CARDS_MAX);
    assert.deepEqual(one.nodes[0]!.key, 'trabalho:done', 'what is done stays on the path, first');
    assert.equal(one.left, 1, 'one queued point is left out, and counted');
    // Some of each: everything done and everything waiting stays; only what is planned or in progress is cut.
    const mixed = planOf([
      ...many(DEV_CARDS_MAX + 1, 'q', (i) => ({ order: i, status: 'fila', title: `Queued ${i}` })),
      ...many(5, 'f', (i) => ({ order: i, status: 'fazendo', title: `Doing ${i}` })),
      ...many(3, 'd', (i) => ({ order: i, status: 'feito', title: `Done ${i}`, updatedAt: i + 1 })),
      ...many(2, 'v', (i) => ({ order: i, status: 'voce', title: `Yours ${i}` })),
    ], []);
    assert.deepEqual(states(mixed), { confirmado: 3, duvida: 2, execucao: 5, planejado: DEV_CARDS_MAX - 10 });
    assert.equal(mixed.left, 11);
    assert.deepEqual(mixed.nodes.slice(0, 3).map((n) => n.title), ['Done 2', 'Done 1', 'Done 0'], 'still the newest done first');
    assert.equal(mixed.openCount, 2);
    // More waiting for the owner than the limit: one place is kept for the newest finished point.
    const crowded = planOf([
      ...many(DEV_CARDS_MAX + 1, 'v', (i) => ({ order: i, status: 'voce', title: `Yours ${i}` })),
      ...many(2, 'd', (i) => ({ order: i, status: 'feito', title: `Done ${i}`, updatedAt: i + 1 })),
    ], []);
    assert.deepEqual(states(crowded), { confirmado: 1, duvida: DEV_CARDS_MAX - 1 });
    assert.equal(crowded.nodes[0]!.title, 'Done 1');
    assert.equal(crowded.left, 3);
    assert.equal(crowded.openCount, DEV_CARDS_MAX + 1, 'every waiting card is still counted');
    // No finished point: no place is held back for one.
    assert.deepEqual(states(planOf(many(DEV_CARDS_MAX + 1, 'v', () => ({ status: 'voce', title: 'Y' })), [])), { duvida: DEV_CARDS_MAX });
    // More finished points than the limit: the newest ones are kept.
    const done = planOf(many(DEV_CARDS_MAX + 4, 'd', (i) => ({ order: i, status: 'feito', title: `Done ${i}`, updatedAt: i + 1 })), []);
    assert.equal(done.nodes.length, DEV_CARDS_MAX);
    assert.equal(done.nodes[0]!.title, `Done ${DEV_CARDS_MAX + 3}`);
    assert.equal(done.left, 4);
  });
});

describe('GET /api/frame/dev/plano: the owner reads the plan, and nobody else', () => {
  const plano = (core: FrameCore, who: string): Promise<{ status: number; body: DevPlano & { error?: { code: string } }; text: string }> => answer(core, get(who, '/api/frame/dev/plano'));

  it('the points of what is stored, each open question with the sha256 that answers it; reading writes nothing', async () => {
    const m = mount();
    try {
      seed(m.root, 'andamento', WORK);
      seed(m.root, 'duvidas', FIXTURE);
      const w = watch(m);
      const r = await plano(m.core, 'owner');
      assert.equal(r.status, 200, r.text);
      const own = r.body.nodes.find((n) => n.key === 'perguntas')!;
      assert.deepEqual(own.questions, (await duvidas(m.core, 'owner')).body.items, 'the same questions, answerable the same way');
      assert.ok(own.questions.length && own.questions.every((q) => q.sha256));
      assert.equal(r.body.nodes.length, 7);
      assert.doesNotMatch(r.text, /mark|seenAt|result|kept from the panel|Another vocabulary/, 'no other field and no document that is no card');
      await w.unchanged('reading the plan');
    } finally {
      m.core.close();
    }
  });

  it('everyone else gets the questions’ own 403, and so does the owner of an artifact that does not turn the panel on', async () => {
    const m = mount();
    try {
      seed(m.root, 'andamento', WORK);
      const words = (await duvidas(m.core, 'editor')).text;
      for (const who of REFUSED) assert.deepEqual([(await plano(m.core, who)).status, (await plano(m.core, who)).text], [403, words], who);
      for (const who of ['token', 'snapshot']) {
        const r = await plano(m.core, who);
        assert.equal(r.status, 403, who);
        assert.doesNotMatch(r.text, /Build the list/, who);
      }
    } finally {
      m.core.close();
    }
    const off = mount({ dev: false });
    try {
      seed(off.root, 'andamento', WORK);
      assert.equal((await plano(off.core, 'owner')).status, 403);
    } finally {
      off.core.close();
    }
  });

  it('a card or a question the db rules keep from the owner is not in the plan, nor counted', async () => {
    const rules = ['andamento', 'duvidas'].flatMap((name) => [{ path: name, read: 'self', write: 'self' }, { path: `${name}/{self}`, read: 'view', write: 'view' }]);
    const m = mount({ db: { rules } as CapabilityDecl });
    try {
      seed(m.root, 'andamento', { ...WORK, u_owner: { status: 'voce', title: 'The owner’s own' } });
      seed(m.root, 'duvidas', FIXTURE);
      const r = await plano(m.core, 'owner');
      assert.deepEqual([r.body.nodes.map((n) => n.key), r.body.openCount], [['trabalho:u_owner'], 1], r.text);
    } finally {
      m.core.close();
    }
  });
});

// ---- the owner's notes ----------------------------------------------------------------------------------------------

const NOTES = '/api/frame/dev/notes';
const readNotes = (core: FrameCore, who = 'owner'): Promise<{ status: number; body: DevNotes & { error?: { code: string } }; text: string }> => answer(core, get(who, NOTES));
const sendNote = (core: FrameCore, who: string, body: unknown, more: Parameters<typeof post>[2] = {}): ReturnType<typeof answer> => answer(core, post(who, body, { url: NOTES, ...more }));
/** The owner reads `dev_notes` and nobody writes it (see the questions' own test of these rules). */
const NOTES_READ_ONLY = [{ path: 'dev_notes', read: 'view', write: 'self' }, { path: 'dev_notes/{self}', read: 'view', write: 'view' }];

describe('dev-notes.ts: a note’s body, and the notes as the panel shows them', () => {
  it('text alone, or with photos and a place; anything else is refused without repeating it', () => {
    const place = { path: '#save', x: 0.5, y: 1, label: 'button "Save"', detail: 'selector #save' };
    const id = 'a'.repeat(32);
    assert.deepEqual(noteAsk({ text: ' Broken ' }), { key: null, text: 'Broken', photos: [], place: null });
    assert.deepEqual(noteAsk({ text: 'x', photos: [id, id], place }), { key: null, text: 'x', photos: [id], place });
    assert.equal(noteAsk({ key: 'k'.repeat(32), text: 'x' }).key, 'k'.repeat(32));
    for (const key of ['short', 'K'.repeat(32), '../' + 'a'.repeat(20), 'a'.repeat(65), 7]) assert.throws(() => noteAsk({ key, text: 'x' }), { code: 'invalid_argument' }, String(key));
    assert.equal(noteAsk({ text: 'é'.repeat(DEV_NOTE_MAX) }).text.length, DEV_NOTE_MAX);
    const refused: unknown[] = [
      null,
      [],
      {},
      { text: ' ' },
      { text: 1 },
      { text: 'x'.repeat(DEV_NOTE_MAX + 1) },
      { text: 'x', status: 'fixed' },
      { text: 'x', createdAt: 1 },
      { text: 'x', photos: 'secret' },
      { text: 'x', photos: ['../secret'] },
      { text: 'x', photos: Array.from({ length: DEV_NOTE_PHOTOS_MAX + 1 }, (_, i) => String(i).padStart(32, '0')) },
      { text: 'x', place: 'secret' },
      { text: 'x', place: { ...place, x: 2 } },
      { text: 'x', place: { ...place, x: NaN } },
      { text: 'x', place: { ...place, label: '' } },
      { text: 'x', place: { ...place, path: 'p'.repeat(1001) } },
      { text: 'x', place: { ...place, secret: 1 } },
    ];
    for (const body of refused) assert.throws(() => noteAsk(body), (e: Error & { code?: string; status?: number }) => e.code === 'invalid_argument' && e.status === 400 && !/secret/.test(e.message), JSON.stringify(body)?.slice(0, 80));
  });

  it('newest first, the fixed ones apart, an unknown status is new, and only the panel’s fields', () => {
    const many = Object.fromEntries(Array.from({ length: DEV_NOTES_MAX + 5 }, (_, i) => [`m${String(i).padStart(4, '0')}`, { text: 'x', createdAt: 10 + i }]));
    const docs = Object.entries({
      a: { text: 'Old', createdAt: 1, status: 'seen', understood: ' Read ', secret: 1 },
      b: { text: 'New', createdAt: 3, status: 'whatever', photos: ['a'.repeat(32), 'nope', 4], place: { path: '#x', x: 9, label: ' Title ', detail: 5 } },
      c: { text: 'Done', createdAt: 2, status: 'fixed', done: 'Moved it', statusAt: 5 },
      d: { text: ' ' },
      e: 'not one',
    }).map(([id, data]) => ({ id, data }));
    const out = notesOf(docs);
    assert.deepEqual(out.open, [
      { id: 'b', text: 'New', photos: ['a'.repeat(32)], place: { path: '#x', x: 0.5, y: 0.5, label: 'Title', detail: '' }, status: 'new', understood: '', done: '', createdAt: 3, statusAt: null },
      { id: 'a', text: 'Old', photos: [], place: null, status: 'seen', understood: 'Read', done: '', createdAt: 1, statusAt: null },
    ]);
    assert.deepEqual(out.history.map((n) => [n.id, n.done, n.statusAt]), [['c', 'Moved it', 5]]);
    assert.deepEqual(out.total, { open: 2, history: 1 });
    const cut = notesOf(Object.entries(many).map(([id, data]) => ({ id, data })));
    assert.equal(cut.open.length, DEV_NOTES_MAX);
    assert.equal(cut.total.open, DEV_NOTES_MAX + 5);
    assert.equal(cut.open[0]!.createdAt, 10 + DEV_NOTES_MAX + 4, 'the newest are the ones kept');
  });
});

describe('the Dev panel’s notes, through the core', () => {
  it('the owner writes one, a new core on the same folder still has it, and the agent’s seen and fixed reach open views', async () => {
    const m = mount();
    try {
      assert.deepEqual((await readNotes(m.core)).body, { open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos: false });
      const w = watch(m, ['owner']);
      const before = Date.now();
      const r = await sendNote(m.core, 'owner', { text: ' The title overlaps ' });
      assert.equal(r.status, 200, r.text);
      assert.ok(r.body.createdAt >= before && r.body.createdAt <= Date.now());
      const file = join(m.root, 'db', 'dev_notes', `${r.body.id}.json`);
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { text: 'The title overlaps', photos: [], status: 'new', createdAt: r.body.createdAt }, 'the server’s fields and the owner’s words, nothing else');
      assert.ok(w.heard.owner!.some((e) => e.t === 'db' && e.paths.includes(`dev_notes/${r.body.id}`)));

      // Reloaded: another core, from the folder alone.
      const again = mount({ root: m.root });
      try {
        assert.deepEqual((await readNotes(again.core)).body.open.map((n) => [n.id, n.text, n.status]), [[r.body.id, 'The title overlaps', 'new']]);
        // The agent's writes, as its data tool makes them: the open view hears of each, and reads what it says.
        const heard: FrameEvent[] = [];
        again.core.connect(get('owner', '/api/frame/events'), 'client_owner_0002', { send: (e) => heard.push(e), end: () => {} });
        const told = (): number => heard.filter((e) => e.t === 'db' && e.paths.includes(`dev_notes/${r.body.id}`)).length;
        again.core.db.update(`dev_notes/${r.body.id}`, { status: 'seen', understood: 'The h1 covers the menu.' });
        assert.equal(told(), 1);
        const seen = (await readNotes(again.core)).body;
        assert.deepEqual(seen.open.map((n) => [n.status, n.understood]), [['seen', 'The h1 covers the menu.']]);
        again.core.db.update(`dev_notes/${r.body.id}`, { status: 'fixed', done: 'Gave the menu its own row.', statusAt: 7 });
        assert.equal(told(), 2);
        const fixed = (await readNotes(again.core)).body;
        assert.deepEqual(fixed.open, []);
        assert.deepEqual(fixed.history.map((n) => [n.text, n.status, n.understood, n.done, n.statusAt]), [['The title overlaps', 'fixed', 'The h1 covers the menu.', 'Gave the menu its own row.', 7]]);
      } finally {
        again.core.close();
      }
    } finally {
      m.core.close();
    }
  });

  it('everyone else is refused the read and the write (403, the body unread), and nothing is written', async () => {
    const m = mount();
    try {
      seed(m.root, 'dev_notes', { n1: { text: 'A private defect', createdAt: 1 } });
      const w = watch(m);
      const read = { n: 0 };
      for (const who of [...REFUSED, 'token', 'snapshot']) {
        for (const r of [await readNotes(m.core, who), await sendNote(m.core, who, { text: 'x' }, { read })]) {
          assert.equal(r.status, 403, who);
          assert.doesNotMatch(r.text, /private defect|"open"|createdAt/, who);
        }
      }
      for (const headers of [{ origin: PAGE }, { origin: 'https://elsewhere.example' }]) assert.equal((await sendNote(m.core, 'owner', { text: 'x' }, { headers, read })).status, 403);
      assert.equal((await sendNote(m.core, 'owner', { text: 'x' }, { headers: { 'content-type': 'text/plain' }, read })).status, 415);
      for (const method of ['PUT', 'DELETE']) assert.equal((await sendNote(m.core, 'owner', { text: 'x' }, { method, read })).status, 405, method);
      assert.equal(read.n, 0, 'no refused body was read');
      await w.unchanged('refused');
    } finally {
      m.core.close();
    }
  });

  it('an artifact that does not turn the panel on refuses its owner too', async () => {
    const m = mount({ dev: undefined });
    try {
      assert.equal((await readNotes(m.core)).status, 403);
      assert.equal((await sendNote(m.core, 'owner', { text: 'x' })).status, 403);
    } finally {
      m.core.close();
    }
  });

  it('without write access the notes are read, the panel is told why there is no field, and a note is refused', async () => {
    for (const [db, write] of [
      [null, 'no_db'],
      [{ rules: NOTES_READ_ONLY }, 'no_rule'],
    ] as const) {
      const m = mount({ db: db as CapabilityDecl | null });
      try {
        seed(m.root, 'dev_notes', { n1: { text: 'Seen by its owner', createdAt: 1 } });
        const list = (await readNotes(m.core)).body;
        assert.equal(list.write, write);
        assert.deepEqual(list.open.map((n) => n.text), ['Seen by its owner'], write);
        const w = watch(m);
        const r = await sendNote(m.core, 'owner', { text: 'x' });
        assert.equal(r.status, 403, write);
        assert.equal(r.body.error.code, 'not_granted', write);
        await w.unchanged(write);
      } finally {
        m.core.close();
      }
    }
  });

  it('through the page’s own db calls nobody but the owner makes, changes, removes or reads a note, whatever the rules say; the owner’s agent still writes', async () => {
    const cap = (core: FrameCore, who: string, method: string, args: unknown): ReturnType<typeof answer> => answer(core, post(who, { cap: 'db', method, args: [args] }, { url: '/api/frame/cap' }));
    const forged = { text: 'Forged', photos: [], status: 'fixed', done: 'Nothing', createdAt: 1 };
    for (const db of [{}, { rules: [{ path: 'dev_notes', read: 'view', write: 'view' }] }] as CapabilityDecl[]) {
      const m = mount({ db });
      try {
        seed(m.root, 'dev_notes', { n1: { text: 'The owner’s words', status: 'new', createdAt: 1 } });
        const path = 'dev_notes/n1';
        for (const who of ['interact', 'editor', 'editorWithWord', 'guestEditor', 'viewer']) {
          const w = watch(m);
          for (const [method, args] of [
            ['add', { path: 'dev_notes', data: forged }],
            ['set', { path: 'dev_notes/forged', data: forged }],
            ['set', { path: 'DEV_NOTES/forged', data: forged }],
            ['set', { path, data: forged }],
            ['update', { path, data: { text: 'Changed' } }],
            ['delete', { path }],
          ] as const) {
            const r = await cap(m.core, who, method, args);
            assert.match(String(r.body.error?.message), /may not write/, `${who} ${method} ${args.path}: ${r.text}`);
          }
          const read = await cap(m.core, who, 'get', { path });
          assert.ok(!read.text.includes('The owner’s words'), `${who} reads it: ${read.text}`);
          await w.unchanged(who);
        }
        // Not the fixture refusing everything: the same call elsewhere goes in.
        for (const [method, args] of [['add', { path: 'shared', data: { ok: true } }], ['set', { path: 'shared/a', data: { ok: true } }], ['update', { path: 'shared/a', data: { ok: false } }], ['delete', { path: 'shared/a' }]] as const) {
          const r = await cap(m.core, 'interact', method, args);
          assert.ok(!r.body.error, `${method}: ${r.text}`);
        }
        // The agent's data tool, and the owner, still write.
        m.core.db.writeDb([{ op: 'update', path, data: { status: 'seen', understood: 'Read' } }], { requireIfMatch: true });
        assert.ok(!(await cap(m.core, 'owner', 'update', { path, data: { text: 'Reworded' } })).body.error);
        assert.deepEqual((await readNotes(m.core)).body.open.map((n) => [n.text, n.status, n.understood]), [['Reworded', 'seen', 'Read']]);
      } finally {
        m.core.close();
      }
    }
  });

  it('sent again under its key a note is written once, also when sent twice at once or handled meanwhile; other words are refused', async () => {
    const m = mount();
    try {
      const body = { key: 'k'.repeat(32), text: 'Once' };
      const [a, b] = await Promise.all([sendNote(m.core, 'owner', body), sendNote(m.core, 'owner', body)]);
      assert.equal(a.status, 200, a.text);
      assert.deepEqual(b.body, a.body);
      m.core.db.update(`dev_notes/${a.body.id}`, { status: 'seen', understood: 'Read' });
      const kept = readFileSync(join(m.root, 'db', 'dev_notes', `${a.body.id}.json`), 'utf8');
      assert.deepEqual((await sendNote(m.core, 'owner', body)).body, a.body);
      const other = await sendNote(m.core, 'owner', { ...body, text: 'Other words' });
      assert.deepEqual([other.status, other.body.error.code], [409, 'conflict']);
      assert.equal(readFileSync(join(m.root, 'db', 'dev_notes', `${a.body.id}.json`), 'utf8'), kept, 'the agent’s words are still there');
      assert.deepEqual((await readNotes(m.core)).body.total, { open: 1, history: 0 });
      // Without a key each is its own, as before.
      await sendNote(m.core, 'owner', { text: 'Once' });
      assert.equal((await readNotes(m.core)).body.total.open, 2);
    } finally {
      m.core.close();
    }
  });

  it('db rules that keep a note from the owner keep it out of the list', async () => {
    const m = mount({ db: { rules: [{ path: 'dev_notes/{self}', read: 'view', write: 'view' }, { path: 'dev_notes', read: 'self', write: 'self' }] } });
    try {
      seed(m.root, 'dev_notes', { u_editor: { text: 'Someone’s own', createdAt: 1 } });
      assert.equal(m.core.mayDb(VIEWERS.owner!, ['dev_notes', 'u_editor'], 'read'), false, 'the fixture');
      assert.deepEqual((await readNotes(m.core)).body.total, { open: 0, history: 0 });
    } finally {
      m.core.close();
    }
  });

  it('a bad body is 400, a body over the limit 413, photos without `assets` 403, and none writes anything', async () => {
    const m = mount();
    try {
      const w = watch(m);
      for (const body of ['not json', '[]', { text: '' }, { text: 'x'.repeat(DEV_NOTE_MAX + 1) }, { text: 'x', status: 'fixed' }]) assert.equal((await sendNote(m.core, 'owner', body)).status, 400);
      assert.equal((await sendNote(m.core, 'owner', { text: 'x', photos: ['a'.repeat(32)] })).status, 403);
      const limits: number[] = [];
      const big = await answer(m.core, {
        ...post('owner', '', { url: NOTES }),
        body: async (max: number) => {
          limits.push(max);
          throw Object.assign(new Error('Over the limit.'), { code: 'too_large', status: 413 });
        },
      });
      assert.equal(big.status, 413);
      assert.deepEqual(limits, [DEV_NOTE_BODY_MAX]);
      // A note at every limit fits the body, each character written the longest way JSON has.
      const longest = JSON.stringify({ text: '\u0001'.repeat(DEV_NOTE_MAX), photos: Array.from({ length: DEV_NOTE_PHOTOS_MAX }, () => 'a'.repeat(32)), place: { path: '\u0001'.repeat(1000), x: 0.123456789012345, y: 0.123456789012345, label: '\u0001'.repeat(200), detail: '\u0001'.repeat(1500) } });
      assert.ok(Buffer.byteLength(longest) <= DEV_NOTE_BODY_MAX, `${Buffer.byteLength(longest)}`);
      await w.unchanged('refused bodies');
    } finally {
      m.core.close();
    }
  });

  it('with `assets`: a note holds the pictures uploaded here, still there in a new core, and nothing that is not a picture', async () => {
    const m = mount({ assets: {} });
    try {
      assert.equal((await readNotes(m.core)).body.photos, true);
      const upload = async (type: string, bytes: string): Promise<string> => {
        const r = await answer(m.core, post('owner', bytes, { url: `/api/frame/upload?type=${encodeURIComponent(type)}`, headers: { 'content-type': 'application/octet-stream' } }));
        assert.equal(r.status, 200, r.text);
        return r.body.result.id as string;
      };
      const photo = await upload('image/png', 'png bytes');
      const text = await upload('text/plain', 'just words');
      for (const id of [text, 'f'.repeat(32)]) {
        const no = await sendNote(m.core, 'owner', { text: 'x', photos: [id] });
        assert.deepEqual([no.status, no.body.error.code], [400, 'photo_refused']);
      }
      assert.equal((await readNotes(m.core)).body.total.open, 0, 'nothing written');
      const r = await sendNote(m.core, 'owner', { text: 'Look', photos: [photo] });
      assert.equal(r.status, 200, r.text);
      const again = mount({ root: m.root, assets: {} });
      try {
        assert.deepEqual((await readNotes(again.core)).body.open.map((n) => [n.text, n.photos]), [['Look', [photo]]]);
        assert.equal((await answer(again.core, get('owner', `/_blob/${photo}`))).status, 200);
      } finally {
        again.core.close();
      }
    } finally {
      m.core.close();
    }
  });
});
