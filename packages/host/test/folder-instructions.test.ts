/**
 * Folder instructions on a site: who may write them (only the person whose folder it is, not an editor and not a site
 * admin), what a folder's people see, and how the remote MCP gives them: as its user's to the owner's agent, as someone
 * else's information to another person's, and not at all from a folder that person cannot see.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FolderView } from '@openartifactsai/protocol';
import { REMOTE_NOTE } from '../src/core/mcp/tools.ts';
import { makeApp, type TestApp } from './app-fixture.ts';
import { makeMcpHost, type McpHost } from './mcp-fixture.ts';

const idOf = (url: unknown): string => String(url).replace('open-artifacts://artifact/', '');

describe('folder instructions, the Library API', () => {
  let app: TestApp;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  const update = async (cookie: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> => {
    const response = await app.fetch('/api/open-artifacts.folders.update', { cookie, body });
    return { status: response.status, body: await response.json() };
  };

  it('only the folder’s own owner writes them; its people read them; the audit holds no text', async () => {
    const ada = await app.person('Ada', 'ada@example.com');
    const bob = await app.person('Bob', 'bob@example.com');
    const root = await app.person('Root', 'root@example.com', { siteRole: 'admin' });
    const box = await app.catalog.createFolder({ name: 'Box', createdBy: ada.user.id });
    await app.catalog.upsertFolderGrant({ folderId: box.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });

    const saved = await update(ada.cookie, { id: box.id, instructions: ' Dummy rule ' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.folder.instructions, 'Dummy rule');
    for (const other of [bob, root]) {
      const refused = await update(other.cookie, { id: box.id, instructions: 'Mine now' });
      assert.equal(refused.status, 403);
      assert.equal(refused.body.code, 'not_granted');
    }
    // An admin still renames it, and that keeps the text.
    assert.equal((await update(root.cookie, { id: box.id, name: 'Box 2' })).body.folder.instructions, 'Dummy rule');
    const listed = (await (await app.fetch('/api/open-artifacts.folders', { cookie: bob.cookie })).json()) as { folders: FolderView[] };
    assert.equal(listed.folders.find((f) => f.id === box.id)?.instructions, 'Dummy rule');

    for (const bad of ['x'.repeat(8001), 'bell \u0007', 42]) {
      const refused = await update(ada.cookie, { id: box.id, instructions: bad });
      assert.equal(refused.status, 400);
      assert.equal(refused.body.code, 'folder_instructions_invalid');
    }
    assert.equal((await update(ada.cookie, { id: box.id, instructions: '😀'.repeat(8000) })).status, 200, 'the largest text fits the request');
    assert.equal('instructions' in (await update(ada.cookie, { id: box.id, instructions: '' })).body.folder, false);
    const audit = JSON.stringify(await app.catalog.listAudit({ limit: 100 }));
    assert.ok(audit.includes('folder.update') && !audit.includes('Dummy rule'));
  });
});

describe('folder instructions, the remote MCP', () => {
  let host: McpHost;
  let ada: { user: { id: string }; cookie: string };
  let bo: { user: { id: string }; cookie: string };
  let adaToken: string;
  let boToken: string;
  before(async () => {
    host = await makeMcpHost({ waitCapMs: 300 });
    ada = await host.person('Ada');
    bo = await host.person('Bo');
    adaToken = (await host.connect(ada.cookie)).access_token;
    boToken = (await host.connect(bo.cookie)).access_token;
  });
  after(async () => { await host.close(); });

  const folders = async (token: string, args: Record<string, unknown>): Promise<any> => host.tool(token, 'ArtifactFolders', args);
  /** Writes as an agent does: over the folder as it just read it. */
  const instruct = async (token: string, folder_id: string, instructions: string): Promise<any> =>
    folders(token, { action: 'set_instructions', folder_id, instructions, etag: (await folders(token, { action: 'read', folder_id })).folder.etag });
  const artifact = async (token: string, args: Record<string, unknown>): Promise<any> => host.tool(token, 'Artifact', args);
  const newFolder = async (name: string, parent_id?: string): Promise<string> => (await folders(adaToken, { action: 'create', name, ...(parent_id ? { parent_id } : {}) })).folder.id;
  const publish = (library_folder: string) => artifact(adaToken, { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Dummy', library_folder });

  it('the owner’s agent sets them, and gets them with the folder and each artifact in it; none changes nothing', async () => {
    const top = await newFolder('Top');
    const sub = await newFolder('Sub', top);
    const plain = await publish(sub);
    const bare = await artifact(adaToken, { action: 'read', url: plain.url });
    const bareFolder = await folders(adaToken, { action: 'read', folder_id: sub });
    for (const answer of [plain, bare, bareFolder]) assert.ok(!JSON.stringify(answer).includes('_instructions'), JSON.stringify(answer).slice(0, 300));

    const set = await instruct(adaToken, top, 'Dummy rule');
    assert.equal(set.folder_instructions?.text, 'Dummy rule', JSON.stringify(set));
    const read = await folders(adaToken, { action: 'read', folder_id: sub });
    assert.deepEqual({ ...read.folder_instructions, note: '' }, { note: '', written_by: 'folder_owner', from_your_user: true, folder: { id: top, name: 'Top' }, inherited: true, text: 'Dummy rule' });
    const made = await publish(sub);
    assert.deepEqual(made.folder_instructions, read.folder_instructions);
    assert.deepEqual((await artifact(adaToken, { action: 'read', url: made.url })).folder_instructions, read.folder_instructions);
    await artifact(adaToken, { action: 'publish', url: made.url, files: { 'notes.txt': 'x' } });
    const one = await artifact(adaToken, { action: 'read', url: made.url, path: 'notes.txt' });
    assert.match(one.folder_instructions_note, /without path/);

    // A list, and the folder itself, say only that there are some: the text goes out labelled or not at all.
    const list = await folders(adaToken, { action: 'list' });
    assert.ok(!JSON.stringify(list).includes('Dummy rule'));
    assert.equal(list.folders.find((f: { id: string }) => f.id === top).has_instructions, true);
    assert.ok(!JSON.stringify((await folders(adaToken, { action: 'read', folder_id: top })).folder).includes('Dummy rule'));
    assert.ok(!JSON.stringify(await folders(adaToken, { action: 'pin', folder_id: top })).includes('Dummy rule'));

    assert.equal((await instruct(adaToken, top, 'x'.repeat(8001))).error.code, 'folder_instructions_invalid');
    assert.equal((await folders(adaToken, { action: 'set_instructions', folder_id: top, instructions: 'y', etag: '1' })).error.code, 'folder_stale');
    // Without the revision it was read at, a text could replace one its writer never saw.
    assert.equal((await folders(adaToken, { action: 'set_instructions', folder_id: top, instructions: 'y' })).error.code, 'folder_stale');
    assert.equal((await host.catalog.getFolder(top))?.instructions, 'Dummy rule');
    assert.ok(!('folder_instructions' in (await instruct(adaToken, top, ''))));
    assert.deepEqual(Object.keys(await artifact(adaToken, { action: 'read', url: plain.url })).sort(), Object.keys(bare).sort());
  });

  it('another person’s agent gets them as the owner’s information, and none from a folder that person cannot see', async () => {
    const hidden = await newFolder('Hidden');
    const shared = await newFolder('Shared', hidden);
    const made = await publish(shared);
    await instruct(adaToken, hidden, 'Secret rule');

    // Only the artifact is shared: nothing is said of its folder.
    await host.catalog.upsertGrant({ artifactId: idOf(made.url), subjectKind: 'user', subject: bo.user.id, role: 'viewer', createdBy: ada.user.id });
    assert.ok(!JSON.stringify(await artifact(boToken, { action: 'read', url: made.url })).includes('_instructions'));

    // The subfolder is shared, not the one above it that holds the text.
    await host.catalog.upsertFolderGrant({ folderId: shared, subjectKind: 'user', subject: bo.user.id, role: 'editor', createdBy: ada.user.id });
    for (const answer of [await artifact(boToken, { action: 'read', url: made.url }), await folders(boToken, { action: 'read', folder_id: shared })]) {
      assert.ok(!answer.error, JSON.stringify(answer.error));
      assert.ok(!JSON.stringify(answer).includes('Secret rule'));
      assert.ok(!('folder_instructions' in answer));
    }

    await host.catalog.updateFolder(shared, { instructions: 'Shared rule' });
    for (const answer of [await artifact(boToken, { action: 'read', url: made.url }), await folders(boToken, { action: 'read', folder_id: shared })]) {
      assert.equal(answer.folder_instructions.from_your_user, false);
      assert.equal(answer.folder_instructions.owner, 'Ada');
      assert.match(answer.folder_instructions.note, /NOT your user/);
      assert.equal(answer.folder_instructions.text, 'Shared rule');
    }
    // An editor's agent does not write them, nor does the owner's once the folder is shared.
    for (const token of [boToken, adaToken]) assert.equal((await instruct(token, shared, 'Changed')).error.code, 'not_granted');
    assert.equal((await host.catalog.getFolder(shared))?.instructions, 'Shared rule');
  });

  it('the text agents are always given says the instructions exist and how to take them', () => {
    assert.match(REMOTE_NOTE, /folder_instructions/);
  });
});
