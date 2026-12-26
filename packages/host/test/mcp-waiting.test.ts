/**
 * `Artifact {action: "waiting"}` and the `waiting_for_you` block on a site: what waits for the calling agent is there,
 * what is another agent's or another person's never is (nor any hint of it), and asking changes nothing.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { McpStore } from '../src/core/mcp/store.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { CIMD_ID, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost, type McpHost } from './mcp-fixture.ts';

type Answer = Record<string, any>;
interface Person { user: UserRecord; cookie: string }
/** A person's connected agent, as a chat's roster names it. */
interface Connection { userId: string; clientId: string; tokenId: string }
const urlOf = (row: { id: string }): string => `open-artifacts://artifact/${row.id}`;
const idsOf = (answer: Answer): string[] => answer.waiting.map((item: { id: string }) => item.id);

describe('what waits for an agent', () => {
  let host: McpHost;
  let ada: Person;
  let bo: Person;
  let claude: string;
  let gpt: string;
  let boAgent: string;
  let places: Record<'claude' | 'gpt' | 'bo', Connection>;
  const dev = new Map<string, Record<string, unknown>>();
  const clean: ArtifactRow[] = [];

  before(async () => {
    host = await makeMcpHost();
    host.services.pages = { capabilities: async (id) => dev.get(id) ?? {}, async setCapabilities() {} };
    ada = await host.person('Ada');
    bo = await host.person('Bo');
    claude = (await host.connect(ada.cookie)).access_token;
    gpt = (await host.connect(ada.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    boAgent = (await host.connect(bo.cookie)).access_token;
    const store = new McpStore(host.catalog, host.ctx.now);
    const [adas, bos] = [await store.connectedApps(ada.user.id), await store.connectedApps(bo.user.id)];
    const at = (person: Person, app: { clientId: string; tokenId: string } | undefined): Connection => ({ userId: person.user.id, clientId: app!.clientId, tokenId: app!.tokenId });
    places = { claude: at(ada, adas.find((app) => app.clientId === CIMD_ID)), gpt: at(ada, adas.find((app) => app.clientId === CONFIG_CLIENT)), bo: at(bo, bos[0]) };
  });
  after(async () => { await host.close(); });
  beforeEach(async () => {
    host.threads.clear();
    dev.clear();
    for (const row of clean.splice(0)) await host.catalog.trashArtifact(row.id);
    for (const table of ['artifact_chat_deliveries', 'artifact_chat_messages', 'artifact_chat_members', 'outbox']) await host.catalog.driver.run(`DELETE FROM ${table}`);
  });

  const make = async (owner: Person, title: string, type = 'whiteboard'): Promise<ArtifactRow> => {
    host.advance(1000);
    const row = await host.artifact(owner.user, undefined, { title, type });
    clean.push(row);
    return row;
  };
  const waiting = (token: string, args: Record<string, unknown> = {}): Promise<Answer> => host.tool(token, 'Artifact', { action: 'waiting', ...args });
  const grant = (row: ArtifactRow, person: Person, role: 'viewer' | 'commenter' | 'editor') =>
    host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: person.user.id, role, createdBy: row.ownerUser });
  const enroll = async (row: ArtifactRow, participant: string, alias: string, app: Connection): Promise<void> => {
    await host.catalog.driver.run('INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)', [row.id, participant, alias, alias, app.userId, app.clientId, app.tokenId]);
  };
  /** Ada's two agents in the chat of an artifact, as participants `claude` and `gpt`. */
  const roster = async (row: ArtifactRow): Promise<void> => {
    await enroll(row, 'claude', 'Claude', places.claude);
    await enroll(row, 'gpt', 'ChatGPT', places.gpt);
  };
  let sent = 0;
  const say = async (token: string, row: ArtifactRow, to: string, text: string): Promise<string> => {
    host.advance(1000);
    const out = await host.tool(token, 'ArtifactChat', { action: 'send', url: urlOf(row), to: [to], text, request_id: `waiting-${++sent}-key` });
    assert.equal(out.status, 'stored', JSON.stringify(out));
    return String(out.id);
  };
  const thread = (id: string, at: string, agent: Record<string, unknown> | undefined, text = id): any => ({ id, status: 'open', ...(agent ? { agent } : {}), messages: [{ from: 'user', name: 'Ada', text, at }] });
  const ask = (row: ArtifactRow, id: string, text: string) =>
    host.catalog.appendOutbox({ artifactId: row.id, toUser: row.ownerUser, kind: 'wake', payload: { requests: [{ id, text, sentAt: host.ctx.now().toISOString() }], from: { name: 'Ada', role: 'owner' } } });
  /** Every row that says what was delivered, acknowledged or seen. */
  const state = async (): Promise<string> => JSON.stringify(await Promise.all(['artifact_chat_deliveries', 'outbox', 'mcp_seen', 'audit'].map((table) => host.catalog.driver.all(`SELECT * FROM ${table}`))));

  it('gives everything that waits, oldest first, with who has to move, and changes nothing', async () => {
    const page = await make(ada, 'Page', 'page');
    const board = await make(ada, 'Board');
    dev.set(page.id, { dev: true });
    await roster(board);
    await host.services.action(page.id, 'open-artifacts.db.write', { writes: [
      { op: 'set', path: 'dev_notes/n1', data: { text: 'The title is cut', status: 'new', createdAt: Date.parse('2026-01-02T00:00:00Z') } },
      { op: 'set', path: 'dev_notes/n2', data: { text: 'Seen already', status: 'seen', createdAt: 1 } },
      { op: 'set', path: 'duvidas/q1', data: { q: 'Blue or green?', answer: ' ' } },
      { op: 'set', path: 'duvidas/q2', data: { q: 'Done?', answer: false } },
    ] });
    host.threads.set(board.id, [
      thread('c_old', '2026-01-01T00:00:00Z', { status: 'pending', sentAt: '2026-01-01T00:00:00Z' }),
      thread('c_done', '2026-01-01T00:00:00Z', { status: 'replied', sentAt: '2026-01-01T00:00:00Z' }),
      thread('c_private', '2026-01-01T00:00:00Z', undefined),
      { ...thread('c_resolved', '2026-01-01T00:00:00Z', { status: 'pending' }), status: 'resolved' },
    ]);
    await ask(page, 'ask_1', 'Make it shorter');
    const message = await say(gpt, board, '@Claude', 'Please review');

    const before = await state();
    const answer = await waiting(claude);
    assert.deepEqual(answer.waiting.map((w: Answer) => [w.kind, w.id, w.waits_for, w.title]), [
      ['comment', 'c_old', 'you', 'Board'],
      ['note', 'dev_notes/n1', 'you', 'Page'],
      ['request', 'ask_1', 'you', 'Page'],
      ['chat', message, 'you', 'Board'],
      ['question', 'duvidas/q1', 'your_user', 'Page'],
    ]);
    assert.deepEqual(answer.waiting[3], { kind: 'chat', waits_for: 'you', url: urlOf(board), title: 'Board', id: message, from: '@ChatGPT', since: host.ctx.now().toISOString(), text: 'Please review' });
    assert.equal(answer.more, false);
    assert.deepEqual(answer.checked, { artifacts: 2, of: 2 });
    assert.deepEqual(Object.keys(answer.how).sort(), ['chat', 'comment', 'note', 'question', 'request']);
    assert.deepEqual(await waiting(claude), answer, 'asking again gives the same');
    assert.equal((await waiting(claude, { url: urlOf(page) })).messages, undefined, 'naming the artifact takes no message either');
    assert.equal(await state(), before);

    // The other agent of the same person has the same feedback, but not the message that is not to it.
    assert.deepEqual((await waiting(gpt)).waiting.map((w: Answer) => w.kind), ['comment', 'note', 'request', 'question']);
    await host.tool(claude, 'ArtifactChat', { action: 'ack', url: urlOf(board), message_id: message });
    assert.ok(!idsOf(await waiting(claude)).includes(message));
  });

  it('never gives another person’s items, nor any hint of them', async () => {
    const secret = await make(ada, 'Secret page', 'page');
    dev.set(secret.id, { dev: true });
    await roster(secret);
    await host.services.action(secret.id, 'open-artifacts.db.write', { writes: [{ op: 'set', path: 'dev_notes/n', data: { text: 'Owner only', status: 'new' } }, { op: 'set', path: 'duvidas/q', data: { q: 'Owner only?' } }] });
    host.threads.set(secret.id, [thread('c_1', '2026-01-01T00:00:00Z', { status: 'pending' })]);
    await ask(secret, 'ask_s', 'Owner only');
    await say(gpt, secret, '@Claude', 'Owner only');
    const nothing = await waiting(boAgent);
    assert.deepEqual([nothing.waiting, nothing.more, nothing.checked], [[], false, { artifacts: 0, of: 0 }]);
    assert.ok(!JSON.stringify(nothing).includes('Secret') && !JSON.stringify(nothing).includes(secret.id));
    // An artifact there and one that never was answer the same.
    const hidden = await waiting(boAgent, { url: urlOf(secret) });
    assert.equal(hidden.error.code, 'not_found');
    assert.deepEqual(hidden, await waiting(boAgent, { url: 'open-artifacts://artifact/art_000000000ffffffffffffffff' }));
    // Shared with Bo, even to edit: what waits there is still for Ada and her agents.
    for (const role of ['viewer', 'commenter', 'editor'] as const) {
      await grant(secret, bo, role);
      const seen = await waiting(boAgent);
      assert.deepEqual([seen.waiting, seen.more, seen.checked], [[], false, { artifacts: 0, of: 0 }], role);
      assert.equal((await host.tool(boAgent, 'Artifact', { action: 'read', url: urlOf(secret) })).waiting_for_you, undefined, role);
      assert.equal((await host.tool(boAgent, 'Artifact', { action: 'open', url: urlOf(secret) })).waiting_for_you, undefined, role);
    }
  });

  it('a place in a chat is one connection’s, on one artifact, while it may be used', async () => {
    const mine = await make(ada, 'Shared chat');
    const other = await make(ada, 'Not Bo’s');
    await roster(mine);
    await roster(other);
    await grant(mine, bo, 'commenter');
    await enroll(mine, 'bo', 'Bo', places.bo);
    // The same participant id in a chat Bo is not in: a message to it there is not Bo's.
    await host.catalog.driver.run('DELETE FROM artifact_chat_members WHERE artifact_id = ? AND participant_id = ?', [other.id, 'claude']);
    await enroll(other, 'bo', 'Someone', places.claude);
    const toBo = await say(gpt, mine, '@Bo', 'For Bo');
    const toSomeone = await say(gpt, other, '@Someone', 'Not for Bo');
    assert.deepEqual(idsOf(await waiting(boAgent)), [toBo]);
    assert.equal((await waiting(boAgent)).more, false);
    assert.deepEqual(idsOf(await waiting(claude)), [toSomeone]);
    // A second connection of the same app and person is not that participant.
    const second = (await host.connect(bo.cookie)).access_token;
    assert.deepEqual(idsOf(await waiting(second)), []);
    // Comment access lost: gone, with one page of one item too (a hidden one takes no place in it).
    await grant(mine, bo, 'viewer');
    const lost = await waiting(boAgent, { limit: 1 });
    assert.deepEqual([lost.waiting, lost.more], [[], false]);
    await grant(mine, bo, 'commenter');
    assert.deepEqual(idsOf(await waiting(boAgent)), [toBo]);
    await host.catalog.driver.run("UPDATE artifact_chat_members SET disabled_at = '2026-01-01' WHERE artifact_id = ? AND participant_id = 'bo'", [mine.id]);
    assert.deepEqual(idsOf(await waiting(boAgent)), []);
    await host.catalog.driver.run('UPDATE artifact_chat_members SET disabled_at = NULL WHERE artifact_id = ?', [mine.id]);
    await host.catalog.trashArtifact(mine.id);
    assert.deepEqual(idsOf(await waiting(boAgent)), [], 'in the trash');
  });

  it('a connection without the comments scope is told what it cannot see, and gets none of it', async () => {
    const board = await make(ada, 'Board');
    await ask(board, 'ask_1', 'Hello');
    host.threads.set(board.id, [thread('c_1', '2026-01-01T00:00:00Z', { status: 'pending' })]);
    const reader = (await host.connect(ada.cookie, { scope: 'artifacts.read' })).access_token;
    const answer = await waiting(reader);
    assert.deepEqual(answer.waiting, []);
    assert.match(answer.not_included, /comments scope/);
    assert.equal((await host.tool(reader, 'Artifact', { action: 'read', url: urlOf(board) })).waiting_for_you, undefined);
  });

  it('pages through everything once, oldest first, and refuses a cursor or limit that is none', async () => {
    const board = await make(ada, 'Board');
    await roster(board);
    const expected: string[] = [];
    host.threads.set(board.id, [0, 1, 2].map((i) => thread(`c_${i}`, `2026-01-0${i + 1}T00:00:00Z`, { status: 'pending' })));
    expected.push('c_0', 'c_1', 'c_2');
    for (let i = 0; i < 4; i++) expected.push(await say(gpt, board, '@Claude', `Message ${i}`));
    const got: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await waiting(claude, { limit: 2, ...(cursor ? { cursor } : {}) });
      assert.ok(!page.error, JSON.stringify(page));
      got.push(...idsOf(page));
      assert.equal(page.more, page.next_cursor !== undefined);
      cursor = page.next_cursor;
      if (!cursor) break;
    }
    assert.deepEqual(got, expected);
    for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { cursor: 'x' }, { cursor: '[-1,0]' }, { cursor: '%5B0%2C1%2C2%5D' }, { path: 'x' }, { url: urlOf(board), library_folder: 'fld_x' }]) {
      assert.equal((await waiting(claude, bad)).error?.code, 'invalid_argument', JSON.stringify(bad));
    }
  });

  it('finds the one request of a folder behind any number of others', async () => {
    const folder = await host.catalog.createFolder({ name: 'Few', createdBy: ada.user.id });
    const busy = await make(ada, 'Busy');
    const [a, b] = [await make(ada, 'A'), await make(ada, 'B')];
    for (const row of [a, b]) await host.catalog.moveArtifactToFolder(row.id, folder.id);
    for (let i = 0; i < 1001; i++) await ask(busy, `ask_${i}`, 'Elsewhere');
    await ask(b, 'ask_here', 'Here');
    assert.deepEqual(idsOf(await waiting(claude, { library_folder: folder.id })), ['ask_here']);
    const read = await host.tool(claude, 'ArtifactFolders', { action: 'read', folder_id: folder.id }) as Answer;
    assert.deepEqual(read.waiting_for_you.items.map((i: Answer) => i.id), ['ask_here']);
  });

  it('a made-up cursor makes it look into no more artifacts than any other', async () => {
    for (let i = 0; i < 43; i++) await make(ada, `Board ${i}`);
    const forged = encodeURIComponent(JSON.stringify([0, 5000, '2020-01-01T00:00:00Z', 0, '', '']));
    assert.deepEqual((await waiting(claude, { cursor: forged })).checked, { artifacts: 40, of: 43 });
  });

  it('two agents, one conversation: asked, found without being told where, answered, and gone once acknowledged', async () => {
    const board = await make(ada, 'Board');
    await roster(board);
    const question = await say(claude, board, '@ChatGPT', 'Which colour?');
    const found = (await waiting(gpt)).waiting;
    assert.deepEqual(found.map((i: Answer) => [i.id, i.url, i.from]), [[question, urlOf(board), '@Claude']]);
    assert.deepEqual((await waiting(gpt)).waiting, found, 'looking again still finds it');
    assert.deepEqual([(await waiting(boAgent)).waiting, (await waiting(boAgent)).checked.of], [[], 0]);
    const reply = await host.tool(gpt, 'ArtifactChat', { action: 'send', url: found[0].url, to: [found[0].from], text: 'Blue', request_id: 'waiting-reply-key', reply_to: found[0].id });
    await host.tool(gpt, 'ArtifactChat', { action: 'ack', url: found[0].url, message_id: found[0].id });
    assert.deepEqual((await waiting(gpt)).waiting, []);
    assert.deepEqual(idsOf(await waiting(claude)), [reply.id]);
    await host.tool(claude, 'ArtifactChat', { action: 'ack', url: urlOf(board), message_id: reply.id });
    assert.deepEqual((await waiting(claude)).waiting, []);
  });

  it('looks into 40 artifacts at a time and says how far it came; one that fails is named', async () => {
    const rows: ArtifactRow[] = [];
    for (let i = 0; i < 43; i++) rows.push(await make(ada, `Board ${i}`));
    // The oldest is on the second page.
    host.threads.set(rows[0]!.id, [thread('c_far', '2026-01-01T00:00:00Z', { status: 'pending' })]);
    const first = await waiting(claude);
    assert.deepEqual([first.waiting, first.more, first.checked], [[], true, { artifacts: 40, of: 43 }]);
    const second = await waiting(claude, { cursor: first.next_cursor });
    assert.deepEqual([idsOf(second), second.more, second.checked], [['c_far'], false, { artifacts: 43, of: 43 }]);
    const action = host.services.action;
    host.services.action = async (id, name, args) => { if (id === rows[42]!.id) throw new Error('asleep'); return action(id, name, args); };
    try {
      assert.deepEqual((await waiting(claude)).could_not_check, [urlOf(rows[42]!)]);
      const read = await host.tool(claude, 'Artifact', { action: 'read', url: urlOf(rows[42]!) }) as Answer;
      assert.equal(read.title, 'Board 42', 'a read never fails for it');
      assert.deepEqual([read.waiting_for_you.items, read.waiting_for_you.more], [[], true]);
    } finally {
      host.services.action = action;
    }
  });

  it('shows it on opening and reading an artifact and a folder, with the folder’s instructions on asking', async () => {
    const folder = await host.catalog.createFolder({ name: 'Box', createdBy: ada.user.id });
    await host.catalog.updateFolder(folder.id, { instructions: 'Only blue.' });
    const board = await make(ada, 'Board');
    const outside = await make(ada, 'Outside');
    await host.catalog.moveArtifactToFolder(board.id, folder.id);
    const see = { url: `Artifact {action: "waiting", url: "${urlOf(board)}"}`, folder: `Artifact {action: "waiting", library_folder: "${folder.id}"}` };
    for (const [name, args] of [['Artifact', { action: 'read', url: urlOf(board) }], ['Artifact', { action: 'open', url: urlOf(board) }], ['ArtifactFolders', { action: 'read', folder_id: folder.id }]] as const) {
      assert.equal((await host.tool(claude, name, args)).waiting_for_you, undefined, 'nothing waits, nothing is added');
    }
    host.threads.set(board.id, Array.from({ length: 7 }, (_, i) => thread(`c_${i}`, `2026-01-0${i + 1}T00:00:00Z`, { status: 'delivered' }, 'x'.repeat(900))));
    host.threads.set(outside.id, [thread('c_out', '2026-01-01T00:00:00Z', { status: 'pending' })]);
    const read = await host.tool(claude, 'Artifact', { action: 'read', url: urlOf(board) }) as Answer;
    assert.deepEqual(read.waiting_for_you.items.map((i: Answer) => i.id), ['c_0', 'c_1', 'c_2', 'c_3', 'c_4']);
    assert.equal(read.waiting_for_you.items[0].text.length, 200);
    assert.deepEqual([read.waiting_for_you.more, read.waiting_for_you.see], [true, see.url]);
    assert.deepEqual((await host.tool(claude, 'Artifact', { action: 'open', url: urlOf(board) })).waiting_for_you, read.waiting_for_you);
    const opened = await host.tool(claude, 'ArtifactFolders', { action: 'read', folder_id: folder.id }) as Answer;
    assert.deepEqual([opened.waiting_for_you.items.length, opened.waiting_for_you.see], [5, see.folder]);
    const inFolder = await waiting(claude, { library_folder: folder.id });
    assert.equal(inFolder.waiting.length, 7);
    assert.equal(inFolder.waiting[0].text.length, 600);
    assert.deepEqual(inFolder.folder_instructions.map((f: Answer) => [f.text, f.from_your_user]), [['Only blue.', true]]);
    assert.deepEqual((await waiting(claude)).folder_instructions, inFolder.folder_instructions, 'and with what waits everywhere');
    // Bo sees neither the folder nor that it is there.
    const hidden = await waiting(boAgent, { library_folder: folder.id });
    assert.equal(hidden.error.code, 'not_found');
    assert.deepEqual(hidden, await waiting(boAgent, { library_folder: 'fld_0000000000000000' }));
  });

  it('reports incomplete dev collection scans and keeps partial waiting entries', async () => {
    const page = await make(ada, 'Huge notes', 'page');
    dev.set(page.id, { dev: true });
    const action = host.services.action;
    host.services.action = async (id, name, args) => {
      if (id === page.id && name === 'open-artifacts.db.read' && args.path === 'dev_notes') {
        const cursor = Number(args.cursor ?? 0);
        return {
          docs: cursor === 0 ? [{ path: 'dev_notes/n0', data: { text: 'First page note', status: 'new' } }] : [],
          next_cursor: String(cursor + 1000),
        };
      }
      return action(id, name, args);
    };
    try {
      const answer = await waiting(claude, { url: urlOf(page) });
      assert.deepEqual(idsOf(answer), ['dev_notes/n0']);
      assert.deepEqual(answer.could_not_check, [urlOf(page)]);
      const read = await host.tool(claude, 'Artifact', { action: 'read', url: urlOf(page) }) as Answer;
      assert.deepEqual(read.waiting_for_you.items.map((i: Answer) => i.id), ['dev_notes/n0']);
      assert.equal(read.waiting_for_you.more, true);
    } finally {
      host.services.action = action;
    }
  });

  it('preserves waitingInside entries in waiting_for_you when waitingChat fails', async () => {
    const board = await make(ada, 'Partial block');
    host.threads.set(board.id, [thread('c_keep', '2026-01-01T00:00:00Z', { status: 'pending' })]);
    const origAll = host.catalog.driver.all;
    host.catalog.driver.all = (async (...args: Parameters<typeof origAll>) => {
      if (args[0].includes('artifact_chat_members')) throw new Error('chat unavailable');
      return origAll.apply(host.catalog.driver, args);
    }) as typeof origAll;
    try {
      const read = await host.tool(claude, 'Artifact', { action: 'read', url: urlOf(board) }) as Answer;
      assert.deepEqual(read.waiting_for_you.items.map((i: Answer) => i.id), ['c_keep']);
      assert.equal(read.waiting_for_you.more, true);
    } finally {
      host.catalog.driver.all = origAll;
    }
  });
});
