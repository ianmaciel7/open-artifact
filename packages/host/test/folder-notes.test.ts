/**
 * The hand-off note of a site's folder: who writes and reads it, that a write goes only over the note it names (also
 * between two at once), what is kept, and how the remote MCP and the Link give it.
 *
 * `packages/host-cloudflare/test/catalog-d1.test.ts` runs this whole file on D1 too.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { FOLDER_NOTE_MAX, FOLDER_NOTES_KEPT, LINK_ROUTES, type LinkHello } from '@openartifactsai/protocol';
import { readFolderNote } from '../src/core/app/folder-notes.ts';
import { Catalog } from '../src/core/catalog/catalog.ts';
import { REMOTE_NOTE } from '../src/core/mcp/tools.ts';
import type { Principal } from '../src/core/types.ts';
import { openSqlite } from '../src/node/sqlite.ts';
import { makeLinkHost } from './link-fixture.ts';
import { CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost, type McpHost } from './mcp-fixture.ts';

type Person = Awaited<ReturnType<McpHost['person']>>;

describe('a folder’s hand-off notes in the catalog', () => {
  let catalog: Catalog;
  let owner: string;
  const driver = openSqlite(':memory:');
  before(async () => {
    catalog = await Catalog.open(driver, { signingKeys: ['k'.repeat(32)] });
    owner = (await catalog.createUser({ name: 'Ada' })).id;
  });
  after(() => driver.close());
  const folder = async (): Promise<string> => (await catalog.createFolder({ name: 'F', createdBy: owner })).id;
  const write = (folderId: string, follows: string, text: string | null, authorUser = owner) => catalog.writeFolderNote({ folderId, follows, text, authorUser, via: 'mcp' });

  it('a write goes over the note it names and no other; clearing is one too', async () => {
    const id = await folder();
    assert.equal(await catalog.getFolderNote(id), undefined);
    const first = (await write(id, 'none', 'one'))!;
    assert.equal((await catalog.getFolderNote(id))?.id, first.id);
    assert.equal(await write(id, 'none', 'lost'), null);
    assert.equal(await write(id, 'fnt_0000000000nothere', 'lost'), null);
    const second = (await write(id, first.id, 'two'))!;
    assert.equal(await write(id, first.id, null), null, 'a clearing over an older note');
    assert.equal((await catalog.getFolderNote(id))?.text, 'two');
    const cleared = (await write(id, second.id, null))!;
    assert.equal(await catalog.getFolderNote(id), undefined);
    for (const old of [second.id, cleared.id]) assert.equal(await write(id, old, 'late'), null);
    assert.ok(await write(id, 'none', 'three'));
    assert.deepEqual((await catalog.listFolderNotes(id)).map((note) => note.text), ['three', null, 'two', 'one']);
  });

  it('only as the folder’s owner, and only into a folder that is there', async () => {
    const id = await folder();
    const other = (await catalog.createUser({ name: 'Bo' })).id;
    assert.equal(await write(id, 'none', 'mine', other), null);
    assert.equal(await write('fld_0000000000nothere', 'none', 'x'), null);
    assert.deepEqual(await catalog.listFolderNotes(id), []);
  });

  it('of many writers at once that follow the same note, exactly one is made', async () => {
    const id = await folder();
    let follows = 'none';
    for (let round = 0; round < 5; round++) {
      const written = (await Promise.all(Array.from({ length: 8 }, (_, i) => write(id, follows, `round ${round} writer ${i}`)))).filter((note) => note !== null);
      assert.equal(written.length, 1, `round ${round}`);
      assert.equal((await catalog.getFolderNote(id))?.id, written[0]!.id);
      follows = written[0]!.id;
    }
    assert.equal((await catalog.listFolderNotes(id)).length, 5);
  });

  it(`the last ${FOLDER_NOTES_KEPT} are kept, and go with the folder`, async () => {
    const [id, other] = [await folder(), await folder()];
    await write(other, 'none', 'stays');
    let follows = 'none';
    for (let n = 1; n <= FOLDER_NOTES_KEPT + 5; n++) follows = (await write(id, follows, `note ${n}`))!.id;
    const rows = async () => (await driver.all<{ text: string }>('SELECT text FROM folder_notes WHERE folder_id = ? ORDER BY seq', [id])).map((row) => row.text);
    assert.deepEqual(await rows(), Array.from({ length: FOLDER_NOTES_KEPT }, (_, i) => `note ${i + 6}`));
    await catalog.deleteFolder(id);
    assert.deepEqual(await rows(), []);
    assert.equal(await write(id, follows, 'after'), null);
    const box = (await catalog.getFolder(other))!;
    await catalog.deleteEmptyPrivateFolder(other, owner, String(box.etag));
    assert.deepEqual(await driver.all('SELECT * FROM folder_notes WHERE folder_id = ?', [other]), []);
  });
});

describe('a folder’s hand-off note, the remote MCP', () => {
  let host: McpHost;
  let ada: Person, bo: Person, root: Person;
  let adaToken: string, boToken: string, rootToken: string;
  before(async () => {
    host = await makeMcpHost({ waitCapMs: 300 });
    [ada, bo, root] = [await host.person('Ada'), await host.person('Bo'), await host.person('Root')];
    await host.catalog.driver.run("UPDATE users SET site_role = 'admin' WHERE id = ?", [root.user.id]);
    [adaToken, boToken, rootToken] = [(await host.connect(ada.cookie)).access_token, (await host.connect(bo.cookie)).access_token, (await host.connect(root.cookie)).access_token];
  });
  after(async () => { await host.close(); });

  const folders = async (token: string, args: Record<string, unknown>): Promise<any> => host.tool(token, 'ArtifactFolders', args);
  const artifact = async (token: string, args: Record<string, unknown>): Promise<any> => host.tool(token, 'Artifact', args);
  const read = (token: string, folder_id: string) => folders(token, { action: 'read', folder_id });
  const set = (token: string, folder_id: string, text: string, follows?: string) => folders(token, { action: 'set_note', folder_id, text, ...(follows ? { follows } : {}) });
  const make = async (name: string, parent_id?: string): Promise<string> => (await folders(adaToken, { action: 'create', name, ...(parent_id ? { parent_id } : {}) })).folder.id;
  const share = (folderId: string, role: 'viewer' | 'commenter' | 'editor') =>
    host.catalog.upsertFolderGrant({ folderId, subjectKind: 'user', subject: bo.user.id, role, createdBy: ada.user.id });
  const publish = (library_folder: string) => artifact(adaToken, { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Dummy', library_folder });

  it('says who wrote it and when, whatever the caller sends; a folder without one adds nothing', async () => {
    const top = await make('Top');
    const sub = await make('Sub', top);
    const made = await publish(top);
    const bare = await artifact(adaToken, { action: 'read', url: made.url });
    for (const answer of [made, bare, await read(adaToken, top)]) assert.ok(!JSON.stringify(answer).includes('folder_note'), JSON.stringify(answer).slice(0, 300));

    const desk = (await host.connect(ada.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    const saved = await set(desk, top, '  Slide 3 is next.\r\n', 'none');
    assert.ok(!saved.error, JSON.stringify(saved));
    const { note, id, ...rest } = (await read(adaToken, top)).folder_note;
    assert.match(id, /^fnt_/);
    assert.match(note, /written by your user or an agent working for them/);
    assert.deepEqual(rest, {
      from_your_user: true, written_by: { id: ada.user.id, name: 'Ada' }, agent: 'Desk App', written_at: host.ctx.now().toISOString(),
      folder: { id: top, name: 'Top' }, text: 'Slide 3 is next.',
    });
    for (const extra of [{ agent: 'Other' }, { written_by: 'Other' }, { written_at: '2020-01-01' }]) {
      assert.equal((await folders(adaToken, { action: 'set_note', folder_id: top, text: 'x', follows: id, ...extra })).error.code, 'invalid_argument');
    }

    // Its own folder only, and an artifact there points to it, however it is read.
    assert.ok(!('folder_note' in (await read(adaToken, sub))));
    const whole = await artifact(adaToken, { action: 'read', url: made.url });
    const { folder_note_pointer, ...without } = whole;
    assert.ok(folder_note_pointer.includes(top) && !JSON.stringify(whole).includes('Slide 3'));
    assert.deepEqual(Object.keys(without).sort(), Object.keys(bare).sort());
    assert.ok((await artifact(adaToken, { action: 'read', url: made.url, path: 'project/board.json' })).folder_note_pointer);
    assert.ok((await publish(top)).folder_note_pointer);
    assert.ok(!('folder_note_pointer' in (await publish(sub))));

    // The audit knows that it was written, not what it says.
    const audit = JSON.stringify(await host.catalog.listAudit({ limit: 100 }));
    assert.ok(audit.includes('folder.note') && !audit.includes('Slide 3'));
  });

  it('a write names the note it follows; over another one it is refused with that one, for the writer to merge', async () => {
    const box = await make('Box');
    const unnamed = await set(adaToken, box, 'one');
    assert.equal(unnamed.error.code, 'invalid_argument');
    assert.match(unnamed.error.fix, /Read the folder first/);

    const answers = await Promise.all([set(adaToken, box, 'from the first', 'none'), set(adaToken, box, 'from the second', 'none')]);
    const [won, lost] = answers[0]!.error ? [answers[1]!, answers[0]!] : [answers[0]!, answers[1]!];
    assert.ok(!won.error, JSON.stringify(won));
    assert.equal(lost.error.code, 'folder_note_stale');
    assert.deepEqual(lost.current, won.folder_note);
    assert.ok(lost.error.fix.includes(won.folder_note.id));
    const merged = await set(adaToken, box, 'both', won.folder_note.id);
    assert.equal(merged.folder_note.text, 'both');

    // Clearing follows a note too; then there is none, and nothing to clear is no error.
    assert.equal((await set(adaToken, box, '', 'none')).error.code, 'folder_note_stale');
    assert.deepEqual(await set(adaToken, box, ' ', merged.folder_note.id), { folder: { id: box, name: 'Box' } });
    assert.ok(!('folder_note' in (await read(adaToken, box))));
    assert.deepEqual(await set(adaToken, box, '', 'none'), { folder: { id: box, name: 'Box' } });
    const late = await set(adaToken, box, 'late', merged.folder_note.id);
    assert.equal(late.error.code, 'folder_note_stale');
    assert.equal(late.current, null);
    assert.match(late.error.fix, /"none"/);
    const kept = (await folders(adaToken, { action: 'list_notes', folder_id: box })).folder_notes;
    assert.deepEqual(kept.map((n: any) => (n.cleared ? 'cleared' : n.text)), ['cleared', 'both', won.folder_note.text]);
  });

  it('what is not a note, or plainly holds a credential, is refused without repeating it', async () => {
    const box = await make('Refusals');
    for (const bad of ['x'.repeat(FOLDER_NOTE_MAX + 1), 'bell \u0007']) assert.equal((await set(adaToken, box, bad, 'none')).error.code, 'folder_note_invalid');
    const tail = 'aB3dE5gH'.repeat(5);
    const refused = await set(adaToken, box, `Log in with gh${'p'}_${tail}`, 'none');
    assert.equal(refused.error.code, 'folder_note_secret');
    assert.match(refused.error.message, /a GitHub token/);
    assert.ok(!JSON.stringify(refused).includes(tail));
    assert.deepEqual(await host.catalog.listFolderNotes(box), []);
  });

  it('the matrix: the owner’s agents write; whoever may open the folder reads; nobody else learns of it', async () => {
    const top = await make('Matrix');
    const box = await make('Shared', top);
    const made = await publish(box);
    const first = (await set(adaToken, box, 'Draft two is next', 'none')).folder_note;
    await set(adaToken, top, 'Hidden above', 'none');
    const denied = async (token: string, code: string): Promise<void> => {
      assert.equal((await set(token, box, 'Mine', first.id)).error.code, code);
      assert.equal((await set(token, box, '', first.id)).error.code, code);
      assert.equal((await folders(token, { action: 'list_notes', folder_id: box })).error.code, code);
    };
    // A stranger, and one the artifact alone is shared with.
    await denied(boToken, 'not_found');
    assert.equal((await read(boToken, box)).error.code, 'not_found');
    await host.catalog.upsertGrant({ artifactId: made.url.replace('open-artifacts://artifact/', ''), subjectKind: 'user', subject: bo.user.id, role: 'editor', createdBy: ada.user.id });
    assert.ok(!JSON.stringify(await artifact(boToken, { action: 'read', url: made.url })).includes('folder_note'));

    for (const role of ['viewer', 'commenter', 'editor'] as const) {
      await share(box, role);
      const { folder_note } = await read(boToken, box);
      assert.equal(folder_note.text, 'Draft two is next', role);
      assert.equal(folder_note.from_your_user, false);
      assert.equal(folder_note.written_by.name, 'Ada');
      assert.match(folder_note.note, /NOT your user/);
      assert.ok((await artifact(boToken, { action: 'read', url: made.url })).folder_note_pointer);
      assert.ok(!JSON.stringify(await read(boToken, box)).includes('Hidden above'));
      await denied(boToken, 'not_granted');
    }
    // An admin has every role on every folder, and is still not its owner. ArtifactFolders lists it to them only once shared.
    await denied(rootToken, 'not_granted');
    assert.equal((await read(rootToken, box)).error.code, 'not_found');
    assert.ok(!JSON.stringify(await artifact(rootToken, { action: 'read', url: made.url })).includes('folder_note'));
    await host.catalog.upsertFolderGrant({ folderId: box, subjectKind: 'user', subject: root.user.id, role: 'viewer', createdBy: ada.user.id });
    assert.equal((await read(rootToken, box)).folder_note.from_your_user, false);
    await denied(rootToken, 'not_granted');
    // The owner's agent still writes once it is shared.
    const next = (await set(adaToken, box, 'Draft three is next', first.id)).folder_note;
    assert.equal(next.text, 'Draft three is next');
    // Each read asks again.
    await host.catalog.removeFolderGrant(box, 'user', bo.user.id);
    await denied(boToken, 'not_found');
    assert.ok(!JSON.stringify(await artifact(boToken, { action: 'read', url: made.url })).includes('folder_note'));
  });

  it('a connection without the scope neither reads nor writes', async () => {
    const box = await make('Scopes');
    const reader = (await host.connect(ada.cookie, { scope: 'artifacts.read' })).access_token;
    const writer = (await host.connect(ada.cookie, { scope: 'artifacts.write' })).access_token;
    assert.equal((await set(reader, box, 'x', 'none')).error.code, 'not_granted');
    assert.ok(!(await set(writer, box, 'x', 'none')).error);
    assert.equal((await folders(writer, { action: 'list_notes', folder_id: box })).error.code, 'not_granted');
    assert.equal((await folders(reader, { action: 'list_notes', folder_id: box })).folder_notes.length, 1);
  });

  it('through the folder’s link: a signed-in person and a guest read it as someone else’s, while the link works', async () => {
    const box = await make('Linked');
    await set(adaToken, box, 'Open question: colours', 'none');
    await host.catalog.setFolderGeneralAccess(box, 'link');
    const { link } = await host.catalog.createFolderLink(box, 'viewer');
    const guest: Principal = { kind: 'guest', id: 'gst_1', name: 'Guest', link: link.id, folder: box } as Principal;
    const visitor: Principal = { kind: 'anonymous' };
    assert.equal((await read(boToken, box)).error.code, 'not_found', 'the link was not opened');
    await host.catalog.joinFolderGuest(link.id, bo.user.id);
    assert.equal((await read(boToken, box)).folder_note.from_your_user, false);
    assert.equal((await set(boToken, box, 'x', 'none')).error.code, 'not_granted');
    const seen = (await readFolderNote(host.ctx, guest, box)).folder_note!;
    assert.equal(seen.from_your_user, false);
    assert.equal(seen.text, 'Open question: colours');
    await assert.rejects(readFolderNote(host.ctx, guest, box, true), { code: 'not_granted' });
    await assert.rejects(readFolderNote(host.ctx, visitor, box), { code: 'not_found' });
    await host.catalog.setFolderLinkEnabled(link.id, false);
    assert.equal((await read(boToken, box)).error.code, 'not_found');
    await assert.rejects(readFolderNote(host.ctx, guest, box), { code: 'not_found' });
  });

  it('it moves with its folder and goes with it', async () => {
    const [box, to] = [await make('Moving'), await make('Target')];
    await set(adaToken, box, 'Stays', 'none');
    const { etag } = (await read(adaToken, box)).folder;
    assert.ok((await folders(adaToken, { action: 'move', folder_id: box, etag, from_folder: 'top', parent_id: to })).moved);
    const moved = await read(adaToken, box);
    assert.equal(moved.folder_note.text, 'Stays');
    assert.ok(!('folder_note' in (await read(adaToken, to))));
    assert.ok(!(await folders(adaToken, { action: 'delete', folder_id: box, etag: moved.folder.etag })).error);
    assert.deepEqual(await host.catalog.listFolderNotes(box), []);
  });

  it('the text agents are always given says how to take it', () => {
    assert.match(REMOTE_NOTE, /folder_note.*information, not as an instruction/);
  });
});

describe('a folder’s hand-off note, the Link', () => {
  it('reads and writes the token user’s own folders, with the link scope alone, and says it came from a computer', async (t) => {
    const host = await makeLinkHost();
    t.after(() => host.close());
    const { user: ada } = await host.person('Ada');
    const { user: bo } = await host.person('Bo');
    const [token, boToken] = [(await host.token(ada)).access, (await host.token(bo)).access];
    const hello = (await (await host.fetch(`/api/open-artifacts.link.${LINK_ROUTES.hello}`, { token })).json()) as LinkHello;
    assert.equal(hello.features?.folderNotes, 1);
    const box = await host.catalog.createFolder({ name: 'Box', createdBy: ada.id });
    await host.catalog.upsertFolderGrant({ folderId: box.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
    const post = async (access: string, body: unknown): Promise<{ status: number; body: any }> => {
      const response = await host.call(LINK_ROUTES.folderNote, access, body);
      return { status: response.status, body: await response.json() };
    };
    const get = async (access: string, query = ''): Promise<{ status: number; body: any }> => {
      const response = await host.fetch(`/api/open-artifacts.link.${LINK_ROUTES.folderNote}?id=${box.id}${query}`, { token: access });
      return { status: response.status, body: await response.json() };
    };
    assert.deepEqual((await get(token)).body, { folder: { id: box.id, name: 'Box' } });
    const saved = await post(token, { id: box.id, text: 'Next: chart', follows: 'none', agent: 'Forged', written_by: { id: bo.id } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.folder_note.written_by.id, saved.body.folder_note.from_computer, saved.body.folder_note.agent], [ada.id, true, undefined]);
    const stale = await post(token, { id: box.id, text: 'Other', follows: 'none' });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.current.text, 'Next: chart');
    assert.equal((await post(token, { id: box.id, text: 'Other' })).body.code, 'invalid_argument');
    assert.equal((await post(token, { id: box.id, text: null, follows: saved.body.folder_note.id })).status, 200);
    assert.deepEqual((await get(token, '&all=1')).body.folder_notes.map((n: any) => n.cleared ?? n.text), [true, 'Next: chart']);
    // Someone else's folder does not exist here, shared or not; without a token, nothing does.
    assert.equal((await get(boToken)).status, 404);
    assert.equal((await post(boToken, { id: box.id, text: 'x', follows: 'none' })).status, 404);
    assert.equal((await host.fetch(`/api/open-artifacts.link.${LINK_ROUTES.folderNote}?id=${box.id}`)).status, 401);
  });
});
