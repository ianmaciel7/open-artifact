/**
 * A project as the remote MCP gives it: `ArtifactFolders` read shows it to the people in it and to nobody else, and
 * nothing in the tool marks one.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { makeMcpHost, type McpHost } from './mcp-fixture.ts';

type Person = Awaited<ReturnType<McpHost['person']>>;

describe('a project, the remote MCP', () => {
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
  const read = (token: string, folder_id: string) => folders(token, { action: 'read', folder_id });
  const make = async (name: string, parent_id?: string): Promise<string> => (await folders(adaToken, { action: 'create', name, ...(parent_id ? { parent_id } : {}) })).folder.id;

  it('read gives the project to its owner’s agent, and a plain folder adds nothing', async () => {
    const top = await make('Top');
    const sub = await make('Sub', top);
    assert.ok(!('project' in (await read(adaToken, top))));
    const marked = await host.catalog.markProject({ folderId: top, owner: ada.user.id, kind: 'spec_first', view: 'board' });
    const { project } = await read(adaToken, top);
    assert.deepEqual(project, { id: marked.id, folder_id: top, kind: 'spec_first', view: 'board', etag: String(marked.etag), created_at: marked.createdAt, updated_at: marked.updatedAt, role: 'owner' });
    assert.ok(!('project' in (await read(adaToken, sub))), 'a folder inside it is not the project');
    await host.catalog.archiveProject(top, ada.user.id);
    assert.ok((await read(adaToken, top)).project.archived_at);
  });

  it('a person a share names is in it with that role; a site admin is not, by being one', async () => {
    const top = await make('Shared');
    await host.catalog.markProject({ folderId: top, owner: ada.user.id });
    assert.equal((await read(boToken, top)).error.code, 'not_found');
    await host.catalog.upsertFolderGrant({ folderId: top, subjectKind: 'user', subject: bo.user.id, role: 'commenter', createdBy: ada.user.id });
    assert.equal((await read(boToken, top)).project.role, 'commenter');
    assert.equal((await read(rootToken, top)).error.code, 'not_found');
    await host.catalog.removeFolderGrant(top, 'user', bo.user.id);
    assert.equal((await read(boToken, top)).error.code, 'not_found', 'each read asks again');
  });

  it('the tool has no action that marks a project', async () => {
    const top = await make('Unmarked');
    for (const action of ['mark_project', 'set_project']) assert.ok((await folders(adaToken, { action, folder_id: top })).error);
    assert.equal(await host.catalog.getProject(top), undefined);
  });
});
