/**
 * Projects in the catalog (migration 33): a record of its own that points at the top-level folder its owner marked.
 * Who marks, that marking is idempotent and goes only over the project it read, that a folder that is a project is
 * neither deleted nor nested, and that an earlier database gains the table without a change to any row it had.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { FOLDER_ERRORS, PROJECT_ERRORS, PROJECT_KINDS, PROJECT_VIEWS, projectKind, projectView } from '@openartifactsai/protocol';
import { Catalog } from '../src/core/catalog/catalog.ts';
import { MIGRATIONS, migrate } from '../src/core/catalog/schema.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const refused = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

describe('projects in the catalog', () => {
  let catalog: Catalog;
  let owner: string;
  let other: string;
  const driver = openSqlite(':memory:');
  before(async () => {
    catalog = await Catalog.open(driver, { signingKeys: ['k'.repeat(32)] });
    owner = (await catalog.createUser({ name: 'Ada' })).id;
    other = (await catalog.createUser({ name: 'Bo' })).id;
  });
  after(() => driver.close());
  const folder = async (parentId: string | null = null, createdBy = owner): Promise<string> => (await catalog.createFolder({ name: `F${Math.random()}`, parentId, createdBy })).id;

  it('the kinds and views are closed lists', () => {
    for (const kind of PROJECT_KINDS) assert.equal(projectKind(kind), kind);
    for (const view of PROJECT_VIEWS) assert.equal(projectView(view), view);
    for (const bad of ['', 'Free', 'kanban', 1, null, undefined]) {
      assert.equal(projectKind(bad), undefined);
      assert.equal(projectView(bad), undefined);
    }
  });

  it('a folder is no project until its owner marks it; marking again writes nothing', async () => {
    const id = await folder();
    assert.equal(await catalog.getProject(id), undefined);
    const made = await catalog.markProject({ folderId: id, owner });
    assert.deepEqual({ folderId: made.folderId, kind: made.kind, view: made.view, etag: made.etag, archivedAt: made.archivedAt, createdBy: made.createdBy }, { folderId: id, kind: 'free', view: 'list', etag: 1, archivedAt: null, createdBy: owner });
    assert.match(made.id, /^prj_/);
    assert.deepEqual(await catalog.markProject({ folderId: id, owner }), made);
    assert.deepEqual(await catalog.markProject({ folderId: id, owner, kind: 'free', view: 'list' }), made);
    const changed = await catalog.markProject({ folderId: id, owner, kind: 'docs', view: 'board', etag: '1' });
    assert.deepEqual({ id: changed.id, kind: changed.kind, view: changed.view, etag: changed.etag }, { id: made.id, kind: 'docs', view: 'board', etag: 2 });
    assert.deepEqual((await catalog.getProjects([id, await folder()])).get(id), changed);
  });

  it('only the folder’s own owner marks, archives and takes the mark off', async () => {
    const id = await folder();
    await assert.rejects(catalog.markProject({ folderId: id, owner: other }), refused(FOLDER_ERRORS.notFound));
    await assert.rejects(catalog.markProject({ folderId: 'fld_0000000000nothere', owner }), refused(FOLDER_ERRORS.notFound));
    assert.equal(await catalog.getProject(id), undefined);
    await catalog.markProject({ folderId: id, owner });
    await assert.rejects(catalog.archiveProject(id, other), refused(FOLDER_ERRORS.notFound));
    await assert.rejects(catalog.removeProject(id, other), refused(FOLDER_ERRORS.notFound));
    assert.equal((await catalog.getProject(id))?.archivedAt, null);
  });

  it('only a folder at the top level is a project, and a project stays there', async () => {
    const top = await folder();
    const inner = await folder(top);
    await assert.rejects(catalog.markProject({ folderId: inner, owner }), refused(PROJECT_ERRORS.notTopLevel));
    const project = await folder();
    await catalog.markProject({ folderId: project, owner });
    await assert.rejects(catalog.moveFolder(project, top), refused(PROJECT_ERRORS.folderIsProject));
    assert.equal((await catalog.getFolder(project))?.parentId, null);
    assert.equal((await catalog.moveFolder(project, null)).moved, false, 'staying at the top is no move');
    // A folder moves into a project as into any folder.
    assert.equal((await catalog.moveFolder(inner, project)).moved, true);
  });

  it('a write goes only over the project it read', async () => {
    const id = await folder();
    await catalog.markProject({ folderId: id, owner });
    await assert.rejects(catalog.markProject({ folderId: id, owner, kind: 'docs', etag: '7' }), refused(PROJECT_ERRORS.stale));
    await assert.rejects(catalog.archiveProject(id, owner, { etag: '7' }), refused(PROJECT_ERRORS.stale));
    await assert.rejects(catalog.removeProject(id, owner, { etag: '7' }), refused(PROJECT_ERRORS.stale));
    assert.equal((await catalog.getProject(id))?.kind, 'free');
  });

  it('an edit of a project that was taken off never makes one, nor lands on the one that replaced it', async () => {
    const id = await folder();
    const first = await catalog.markProject({ folderId: id, owner });
    await catalog.removeProject(id, owner);
    await assert.rejects(catalog.markProject({ folderId: id, owner, kind: 'docs', etag: String(first.etag) }), refused(PROJECT_ERRORS.stale));
    await assert.rejects(catalog.markProject({ folderId: id, owner, kind: 'docs', id: first.id }), refused(PROJECT_ERRORS.stale));
    assert.equal(await catalog.getProject(id), undefined);
    const second = await catalog.markProject({ folderId: id, owner });
    assert.notEqual(second.id, first.id);
    assert.equal(second.etag, first.etag, 'a new project starts at the same etag: the id tells them apart');
    const old = { etag: String(first.etag), id: first.id };
    await assert.rejects(catalog.markProject({ folderId: id, owner, kind: 'docs', ...old }), refused(PROJECT_ERRORS.stale));
    await assert.rejects(catalog.archiveProject(id, owner, old), refused(PROJECT_ERRORS.stale));
    await assert.rejects(catalog.removeProject(id, owner, old), refused(PROJECT_ERRORS.stale));
    assert.deepEqual(await catalog.getProject(id), second);
    assert.equal((await catalog.markProject({ folderId: id, owner, kind: 'docs', etag: String(second.etag), id: second.id })).kind, 'docs');
  });

  it('an archived project is kept, and marking it again takes it out of the archive', async () => {
    const id = await folder();
    const made = await catalog.markProject({ folderId: id, owner, kind: 'spec_first' });
    const archived = await catalog.archiveProject(id, owner, { etag: made.etag });
    assert.ok(archived.archivedAt);
    assert.equal(archived.etag, 2);
    assert.deepEqual(await catalog.archiveProject(id, owner), archived);
    const back = await catalog.markProject({ folderId: id, owner });
    assert.deepEqual({ id: back.id, kind: back.kind, archivedAt: back.archivedAt, etag: back.etag }, { id: made.id, kind: 'spec_first', archivedAt: null, etag: 3 });
    await assert.rejects(catalog.archiveProject(await folder(), owner), refused(PROJECT_ERRORS.notFound));
  });

  it('a folder that is a project is not deleted, archived or not, until the mark is taken off', async () => {
    const id = await folder();
    await catalog.markProject({ folderId: id, owner });
    const etag = String((await catalog.getFolder(id))!.etag);
    await assert.rejects(catalog.deleteFolder(id), refused(PROJECT_ERRORS.folderIsProject));
    await assert.rejects(catalog.deleteFolder(id, { contents: 'up' }), refused(PROJECT_ERRORS.folderIsProject));
    await assert.rejects(catalog.deleteEmptyPrivateFolder(id, owner, etag), refused('conflict'));
    await catalog.archiveProject(id, owner);
    await assert.rejects(catalog.deleteFolder(id), refused(PROJECT_ERRORS.folderIsProject));
    await assert.rejects(catalog.deleteEmptyPrivateFolder(id, owner, etag), refused('conflict'));
    assert.ok(await catalog.getFolder(id));
    await catalog.removeProject(id, owner);
    assert.equal(await catalog.getProject(id), undefined);
    await catalog.deleteFolder(id);
    assert.equal(await catalog.getFolder(id), undefined);
  });

  it('a mark grants nothing: the folder’s sharing and its row stay as they were', async () => {
    const id = await folder();
    const before = await catalog.getFolder(id);
    await catalog.markProject({ folderId: id, owner, kind: 'docs' });
    assert.deepEqual(await catalog.getFolder(id), before);
    assert.deepEqual(await catalog.listFolderGrants(id), []);
  });

  it('a person’s projects are listed across their folders, and nobody else’s', async () => {
    const mine = await folder();
    const theirs = await folder(null, other);
    await catalog.markProject({ folderId: mine, owner });
    await catalog.markProject({ folderId: theirs, owner: other });
    const listed = (await catalog.listProjectsOf(owner)).map((project) => project.folderId);
    assert.ok(listed.includes(mine));
    assert.ok(!listed.includes(theirs));
    assert.deepEqual((await catalog.listProjectsOf(other)).map((project) => project.folderId), [theirs]);
  });

  it('of many marks at once, one project is made', async () => {
    const id = await folder();
    const made = await Promise.all(Array.from({ length: 8 }, () => catalog.markProject({ folderId: id, owner })));
    assert.equal(new Set(made.map((project) => project.id)).size, 1);
    assert.equal(Number((await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM projects WHERE folder_id = ?', [id]))?.n), 1);
  });
});

describe('the projects migration', () => {
  it('adds the table to a database without it, and changes no folder', async () => {
    const driver = openSqlite(':memory:');
    try {
      const before33 = MIGRATIONS.filter((migration) => migration.version < 33);
      assert.ok(before33.length > 0);
      assert.deepEqual(
        await migrate(driver, before33),
        before33.map((migration) => migration.version).sort((a, b) => a - b),
      );
      await driver.run("INSERT INTO folders (id, owner_user, created_by, name, parent_id, created_at, updated_at) VALUES ('fld_a', 'usr_a', 'usr_a', 'A', NULL, 't', 't')");
      const before = await driver.all('SELECT * FROM folders');
      assert.deepEqual(await migrate(driver), [33]);
      assert.deepEqual(await driver.all('SELECT * FROM folders'), before);
      assert.deepEqual(await driver.all('SELECT * FROM projects'), []);
      assert.deepEqual(await migrate(driver), []);
    } finally {
      driver.close();
    }
  });
});
