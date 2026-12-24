/**
 * Library folders on the site, over the catalog (Node's SQLite here, D1 when the Cloudflare suite runs this file):
 * the tree's rules and one owner a tree, deleting with what a folder holds moved up, a person's role on a folder, what
 * an artifact inherits from the folder it is in, which artifacts a folder write invalidates, the move checks and what
 * a move's preview counts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOLDER_LIMITS, type ArtifactView, type FolderView } from '@openartifactsai/protocol';
import { loadPrincipal } from '../src/core/authz/access.ts';
import { explainAccess } from '../src/core/authz/explain.ts';
import { checkArtifactMove, checkFolderCreate, checkFolderMove, checkFolderOwner, folderRole, folderViews, movePreview } from '../src/core/authz/folders.ts';
import type { Principal, UserRecord } from '../src/core/types.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

/** Asserts a promise (or a call) is refused with this code (and HTTP status). */
async function refused(run: Promise<unknown> | (() => unknown), code: string, status?: number): Promise<void> {
  const call = typeof run === 'function' ? async () => run() : () => run;
  await assert.rejects(call, (error: { code?: string; status?: number }) => {
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

async function principalOf(app: TestApp, user: UserRecord): Promise<Principal> {
  return (await loadPrincipal(app.catalog, app.config, { kind: 'user', id: user.id }, { groupsOf: (id) => app.catalog.userGroups(id) }))!;
}

const queryOf = (user: UserRecord) => ({ id: user.id, email: user.email, emailVerified: user.emailVerified });

/** The folders a person sees, as a site's `GET folders` would list them. */
async function foldersOf(app: TestApp, user: UserRecord): Promise<FolderView[]> {
  const listed = await app.catalog.listFoldersWithAccess(queryOf(user));
  const owners = await app.catalog.getUsers(listed.folders.map((folder) => folder.ownerUser));
  // Folders made in the same millisecond have no order of their own: shallow ones first, then by name.
  return folderViews(await principalOf(app, user), listed, owners, app.config).sort((a, b) => a.path.length - b.path.length || a.name.localeCompare(b.name));
}

/** A person's role on a folder, from the facts of its chain. */
async function roleOn(app: TestApp, user: UserRecord | Principal, folderId: string): Promise<string | null> {
  const principal = 'kind' in user ? user : await principalOf(app, user);
  return folderRole(principal, folderId, await app.catalog.folderChainsAccess([folderId]), app.config);
}

async function artifactRole(app: TestApp, artifactId: string, user: UserRecord): Promise<string | null> {
  return (await app.ctx.access.role(artifactId, { kind: 'user', id: user.id }))?.role ?? null;
}

async function list(app: TestApp, cookie: string): Promise<ArtifactView[]> {
  const response = await app.fetch('/api/open-artifacts.artifacts', { cookie });
  assert.equal(response.status, 200, await response.clone().text());
  return ((await response.json()) as { artifacts: ArtifactView[] }).artifacts;
}

async function versions(app: TestApp, ids: readonly string[]): Promise<number[]> {
  const rows = await app.catalog.getArtifacts(ids);
  return ids.map((id) => rows.get(id)!.grantsVersion);
}

test('the tree: names, levels, how many, cycles, etag and from, and one owner a tree', async () => {
  const app = await makeApp();
  try {
    const ada = (await app.person('Ada')).user;
    const bob = (await app.person('Bob')).user;
    const cy = (await app.person('Cy')).user;

    const plans = await app.catalog.createFolder({ name: '  Plans  ', createdBy: ada.id });
    assert.equal(plans.name, 'Plans');
    assert.equal(plans.ownerUser, ada.id);
    assert.equal(plans.parentId, null);
    assert.equal(plans.etag, 1);
    assert.match(plans.id, /^fld_[0-9a-z]{10,40}$/);
    await refused(app.catalog.createFolder({ name: '   ', createdBy: ada.id }), 'folder_name_invalid', 400);
    await refused(app.catalog.createFolder({ name: 'a\u0007b', createdBy: ada.id }), 'folder_name_invalid', 400);
    await refused(app.catalog.createFolder({ name: 'x'.repeat(201), createdBy: ada.id }), 'folder_name_invalid', 400);
    await refused(app.catalog.createFolder({ name: 'Lost', parentId: 'fld_nosuchfolder0000', createdBy: ada.id }), 'not_found', 404);

    // Eight levels, not nine.
    const levels = [plans];
    for (let i = 2; i <= FOLDER_LIMITS.depth; i++) levels.push(await app.catalog.createFolder({ name: `Level ${i}`, parentId: levels.at(-1)!.id, createdBy: ada.id }));
    await refused(app.catalog.createFolder({ name: 'Level 9', parentId: levels.at(-1)!.id, createdBy: ada.id }), 'folder_depth_limit', 409);
    assert.deepEqual((await app.catalog.folderChain(levels.at(-1)!.id)).map((f) => f.name), [...levels].reverse().map((f) => f.name));
    assert.equal((await app.catalog.folderSubtree(plans.id)).length, 8);

    // Cycles, and a tree too deep to fit under another folder.
    await refused(app.catalog.moveFolder(plans.id, plans.id), 'folder_cycle', 409);
    await refused(app.catalog.moveFolder(plans.id, levels[3]!.id), 'folder_cycle', 409);
    const other = await app.catalog.createFolder({ name: 'Other', createdBy: ada.id });
    await refused(app.catalog.moveFolder(plans.id, other.id), 'folder_depth_limit', 409);
    assert.equal((await app.catalog.moveFolder(levels[1]!.id, plans.id)).moved, false, 'already there');

    // Smaller limits: children in one folder (or the top level), and folders in all, counted per tree owner.
    const limits = { ...FOLDER_LIMITS, depth: 3, folders: 4, children: 2 };
    const t1 = await app.catalog.createFolder({ name: 'T1', createdBy: cy.id }, { limits });
    const t2 = await app.catalog.createFolder({ name: 'T2', createdBy: cy.id }, { limits });
    await refused(app.catalog.createFolder({ name: 'T3', createdBy: cy.id }, { limits }), 'folder_full', 409);
    const c1 = await app.catalog.createFolder({ name: 'C1', parentId: t1.id, createdBy: cy.id }, { limits });
    const g1 = await app.catalog.createFolder({ name: 'G1', parentId: c1.id, createdBy: cy.id }, { limits });
    await refused(app.catalog.createFolder({ name: 'C2', parentId: t2.id, createdBy: cy.id }, { limits }), 'folder_limit', 409);
    await refused(app.catalog.moveFolder(c1.id, t2.id, { limits: { ...limits, depth: 2 } }), 'folder_depth_limit', 409);
    await refused(app.catalog.createFolder({ name: 'GG', parentId: g1.id, createdBy: cy.id }, { limits: { ...limits, folders: 10 } }), 'folder_depth_limit', 409);
    // Someone else's folders do not count against Cy's.
    assert.ok(await app.catalog.createFolder({ name: 'Mine', createdBy: bob.id }, { limits }));

    // One owner a tree: a folder Bob makes in Ada's folder is Ada's; Bob made it.
    const bobs = await app.catalog.createFolder({ name: 'By Bob', parentId: other.id, createdBy: bob.id });
    assert.equal(bobs.ownerUser, ada.id);
    assert.equal(bobs.createdBy, bob.id);
    // Someone else's folder takes no folder.
    const bobTop = await app.catalog.createFolder({ name: 'Bob top', createdBy: bob.id });
    await refused(app.catalog.moveFolder(bobTop.id, other.id), 'folder_closed', 409);
    await refused(app.catalog.moveFolder(bobs.id, bobTop.id), 'folder_closed', 409);

    // Rename: etag and time move; the same name changes nothing; a stale etag is refused.
    const renamed = await app.catalog.updateFolder(other.id, { name: 'Others' }, { etag: '1' });
    assert.equal(renamed.name, 'Others');
    assert.equal(renamed.etag, 2);
    assert.equal((await app.catalog.updateFolder(other.id, { name: ' Others ' })).etag, 2);
    await refused(app.catalog.updateFolder(other.id, { name: 'Again' }, { etag: '1' }), 'folder_stale', 409);
    await refused(app.catalog.updateFolder(other.id, { name: '' }), 'folder_name_invalid', 400);
    await refused(app.catalog.updateFolder('fld_nosuchfolder0000', { name: 'x' }), 'not_found', 404);

    // Moves: `from` must be where it is; filing an artifact keeps its time.
    await refused(app.catalog.moveFolder(bobs.id, null, { from: null }), 'moved_elsewhere', 409);
    const moved = await app.catalog.moveFolder(bobs.id, null, { from: other.id });
    assert.equal(moved.moved, true);
    assert.equal(moved.folder.parentId, null);
    assert.equal(moved.folder.etag, 2);
    const board = await app.artifact(ada, { title: 'Board' });
    await refused(app.catalog.moveArtifactToFolder(board.id, other.id, { from: plans.id }), 'moved_elsewhere', 409);
    await refused(app.catalog.moveArtifactToFolder(board.id, 'fld_nosuchfolder0000'), 'not_found', 404);
    await refused(app.catalog.moveArtifactToFolder('art_nosuchartifact00', other.id), 'not_found', 404);
    assert.deepEqual((await app.catalog.moveArtifactToFolder(board.id, other.id, { from: null })).folderId, other.id);
    assert.equal((await app.catalog.moveArtifactToFolder(board.id, other.id)).moved, false);
    assert.equal(await app.catalog.artifactFolderId(board.id), other.id);
    assert.equal((await app.catalog.getArtifact(board.id))!.updatedAt, board.updatedAt, 'filing is not an edit');

    // Pins are per person and not a change of the folder.
    await app.catalog.setFolderPinned(bob.id, other.id, true);
    assert.deepEqual([...(await app.catalog.folderPinsOf(bob.id))], [other.id]);
    assert.deepEqual([...(await app.catalog.folderPinsOf(ada.id))], []);
    assert.equal((await app.catalog.getFolder(other.id))!.etag, 2);
    await app.catalog.setFolderPinned(bob.id, other.id, false);
    assert.equal((await app.catalog.folderPinsOf(bob.id)).size, 0);
  } finally {
    await app.close();
  }
});

test('deleting: only an empty folder, or with what it holds moved up a level (to the top, back to its owners)', async () => {
  const app = await makeApp();
  try {
    const ada = (await app.person('Ada')).user;
    const bob = (await app.person('Bob')).user;
    const a = await app.catalog.createFolder({ name: 'A', createdBy: ada.id });
    const b = await app.catalog.createFolder({ name: 'B', parentId: a.id, createdBy: ada.id });
    const c = await app.catalog.createFolder({ name: 'C', parentId: b.id, createdBy: ada.id });
    const x = await app.artifact(ada, { title: 'X' });
    const y = await app.artifact(bob, { title: 'Y' });
    const gone = await app.artifact(ada, { title: 'Trashed' });
    await app.catalog.moveArtifactToFolder(x.id, b.id);
    await app.catalog.moveArtifactToFolder(y.id, a.id);
    await app.catalog.moveArtifactToFolder(gone.id, c.id);
    await app.catalog.trashArtifact(gone.id);
    await app.catalog.upsertFolderGrant({ folderId: b.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    await app.catalog.createFolderLink(b.id, 'viewer');
    await app.catalog.setFolderPinned(bob.id, b.id, true);

    await refused(app.catalog.deleteFolder(b.id), 'folder_not_empty', 409);
    await refused(app.catalog.deleteFolder(b.id, { contents: 'up', etag: '7' }), 'folder_stale', 409);
    // A trashed artifact alone does not keep a folder: C holds only one.
    const emptied = await app.catalog.deleteFolder(c.id, { etag: '1' });
    assert.deepEqual(emptied.moved, { artifacts: 0, folders: 0 });
    assert.equal(await app.catalog.artifactFolderId(gone.id), b.id, 'the trashed one went up, naming no folder that is gone');

    const c2 = await app.catalog.createFolder({ name: 'C2', parentId: b.id, createdBy: ada.id });
    const result = await app.catalog.deleteFolder(b.id, { contents: 'up' });
    assert.deepEqual(result.moved, { artifacts: 1, folders: 1 });
    assert.deepEqual([...result.affected].sort(), [x.id, gone.id].sort());
    assert.equal(await app.catalog.getFolder(b.id), undefined);
    assert.equal((await app.catalog.getFolder(c2.id))!.parentId, a.id);
    assert.equal((await app.catalog.getFolder(c2.id))!.etag, 2);
    assert.equal(await app.catalog.artifactFolderId(x.id), a.id);
    assert.deepEqual(await app.catalog.listFolderGrants(b.id), []);
    assert.deepEqual(await app.catalog.listFolderLinks(b.id), []);
    assert.equal((await app.catalog.folderPinsOf(bob.id)).size, 0);

    // At the top level, artifacts go back to their owners' own top level.
    const top = await app.catalog.deleteFolder(a.id, { contents: 'up' });
    assert.deepEqual(top.moved, { artifacts: 2, folders: 1 });
    assert.equal(await app.catalog.artifactFolderId(x.id), null);
    assert.equal(await app.catalog.artifactFolderId(y.id), null);
    assert.equal((await app.catalog.getFolder(c2.id))!.parentId, null);

    // The parent cannot take more folders than it may hold.
    const limits = { ...FOLDER_LIMITS, children: 2 };
    const p = await app.catalog.createFolder({ name: 'P', createdBy: bob.id });
    await app.catalog.createFolder({ name: 'Q', createdBy: bob.id });
    await app.catalog.createFolder({ name: 'P1', parentId: p.id, createdBy: bob.id });
    await app.catalog.createFolder({ name: 'P2', parentId: p.id, createdBy: bob.id });
    await refused(app.catalog.deleteFolder(p.id, { contents: 'up', limits }), 'folder_full', 409);
  } finally {
    await app.close();
  }
});

test("a person's role on a folder: owner, admin, the highest share on it or above, not an expired one, a link they opened while it works", async () => {
  const app = await makeApp({ env: { OA_LINK_MAX_ROLE: 'commenter' } });
  try {
    const ada = (await app.person('Ada')).user;
    const bob = (await app.person('Bob')).user;
    const cam = (await app.person('Cam', 'cam@team.example')).user;
    const dan = (await app.person('Dan')).user;
    const eli = (await app.person('Eli', 'eli@corp.example')).user;
    const fay = (await app.person('Fay')).user;
    const root = (await app.person('Root', 'root@example.com', { siteRole: 'admin' })).user;
    await app.catalog.setUserGroups(fay.id, 'oidc', ['oidc:design']);
    const top = await app.catalog.createFolder({ name: 'Top', createdBy: ada.id });
    const mid = await app.catalog.createFolder({ name: 'Mid', parentId: top.id, createdBy: ada.id });
    const leaf = await app.catalog.createFolder({ name: 'Leaf', parentId: mid.id, createdBy: ada.id });

    assert.equal(await roleOn(app, ada, leaf.id), 'owner');
    assert.equal(await roleOn(app, root, leaf.id), 'owner', 'a site admin');
    assert.equal(await roleOn(app, bob, leaf.id), null);
    assert.equal(await roleOn(app, { kind: 'anonymous' }, leaf.id), null);
    assert.equal(await roleOn(app, { kind: 'guest', id: 'gst_x', name: 'G', link: 'lnk_x', artifact: 'art_x' }, leaf.id), null);

    // A share on a folder above counts below; the highest wins; an expired one does not count.
    await app.catalog.upsertFolderGrant({ folderId: top.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    assert.equal(await roleOn(app, bob, leaf.id), 'viewer');
    await app.catalog.upsertFolderGrant({ folderId: mid.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
    await app.catalog.upsertFolderGrant({ folderId: leaf.id, subjectKind: 'user', subject: bob.id, role: 'commenter', createdBy: ada.id });
    assert.equal(await roleOn(app, bob, leaf.id), 'editor');
    assert.equal(await roleOn(app, bob, top.id), 'viewer');
    await app.catalog.upsertFolderGrant({ folderId: top.id, subjectKind: 'user', subject: dan.id, role: 'editor', createdBy: ada.id, expiresAt: '2000-01-01T00:00:00.000Z' });
    assert.equal(await roleOn(app, dan, leaf.id), null, 'expired');
    // By verified email, by its domain, by group.
    await app.catalog.upsertFolderGrant({ folderId: mid.id, subjectKind: 'email', subject: 'CAM@team.example', role: 'commenter', createdBy: ada.id });
    await app.catalog.upsertFolderGrant({ folderId: leaf.id, subjectKind: 'domain', subject: 'corp.example', role: 'viewer', createdBy: ada.id });
    await app.catalog.upsertFolderGrant({ folderId: top.id, subjectKind: 'group', subject: 'oidc:design', role: 'editor', createdBy: ada.id });
    assert.equal(await roleOn(app, cam, leaf.id), 'commenter');
    assert.equal(await roleOn(app, cam, top.id), null);
    assert.equal(await roleOn(app, eli, leaf.id), 'viewer');
    assert.equal(await roleOn(app, eli, mid.id), null);
    assert.equal(await roleOn(app, fay, leaf.id), 'editor');

    // A link Dan opened: only while it is on and the folder's access is `link`, capped at the site's maximum.
    const { link } = await app.catalog.createFolderLink(top.id, 'editor');
    await app.catalog.joinFolderGuest(link.id, dan.id);
    assert.equal(await roleOn(app, dan, leaf.id), null, 'the folder is restricted');
    await app.catalog.setFolderGeneralAccess(top.id, 'link');
    assert.equal(await roleOn(app, dan, leaf.id), 'commenter', 'capped at OA_LINK_MAX_ROLE');
    assert.equal((await app.catalog.joinFolderGuest(link.id, dan.id)).affected.length, 0, 'opening it again changes nothing');
    await app.catalog.setFolderLinkEnabled(link.id, false);
    assert.equal(await roleOn(app, dan, leaf.id), null, 'the link is off');
    await app.catalog.setFolderLinkEnabled(link.id, true);
    assert.equal(await roleOn(app, dan, leaf.id), 'commenter');
    await app.catalog.setFolderGeneralAccess(top.id, 'restricted');
    assert.equal(await roleOn(app, dan, leaf.id), null, 'restricted again');
    await app.catalog.setFolderGeneralAccess(top.id, 'link');
    const reset = await app.catalog.resetFolderLink(link.id);
    assert.ok(reset && reset.token && (await app.catalog.findFolderLinkByToken(reset.token))?.id === link.id);
    assert.equal(await app.catalog.folderLinkToken(link.id), reset.token);
    assert.equal(await roleOn(app, dan, leaf.id), null, 'a reset link forgets who opened it');

    // The list a person sees: their role, what it allows, the owner, shared, and a path only as high as they see.
    const bobs = await foldersOf(app, bob);
    assert.deepEqual(bobs.map((f) => [f.name, f.role, f.parentId, f.path.map((p) => p.name)]), [
      ['Top', 'viewer', null, []],
      ['Mid', 'editor', top.id, ['Top']],
      ['Leaf', 'editor', mid.id, ['Top', 'Mid']],
    ]);
    assert.deepEqual(bobs[0]!.can, []);
    assert.deepEqual(bobs[2]!.can, ['add_artifact', 'add_child']);
    assert.deepEqual(bobs[0]!.owner, { id: ada.id, name: 'Ada' });
    assert.ok(bobs.every((f) => f.shared));
    const cams = await foldersOf(app, cam);
    assert.deepEqual(cams.map((f) => [f.name, f.parentId, f.path]), [
      ['Mid', null, []],
      ['Leaf', mid.id, [{ id: mid.id, name: 'Mid' }]],
    ]);
    const adas = await foldersOf(app, ada);
    assert.deepEqual(adas.map((f) => [f.name, f.role, f.owner]), [
      ['Top', 'owner', undefined],
      ['Mid', 'owner', undefined],
      ['Leaf', 'owner', undefined],
    ]);
    assert.ok(adas[0]!.can.includes('share'));
    const plain = await app.catalog.createFolder({ name: 'Plain', createdBy: ada.id });
    await app.catalog.setFolderPinned(ada.id, plain.id, true);
    const own = (await foldersOf(app, ada)).find((f) => f.id === plain.id)!;
    assert.deepEqual([own.shared, own.pinned, own.etag], [false, true, '1']);
    assert.deepEqual(await foldersOf(app, dan), []);
  } finally {
    await app.close();
  }
});

test('what is in a folder inherits it: in a shared folder a viewer opens it, moved out they cannot; the tree owner edits what others put there; the trash keeps none', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const cam = await app.person('Cam');
    const shared = await app.catalog.createFolder({ name: 'Shared', createdBy: ada.user.id });
    const inner = await app.catalog.createFolder({ name: 'Inner', parentId: shared.id, createdBy: ada.user.id });
    const hidden = await app.catalog.createFolder({ name: 'Hidden', createdBy: ada.user.id });
    await app.catalog.upsertFolderGrant({ folderId: shared.id, subjectKind: 'user', subject: bob.user.id, role: 'viewer', createdBy: ada.user.id });
    const plan = await app.artifact(ada.user, { title: 'Plan' });
    assert.equal(await artifactRole(app, plan.id, bob.user), null);
    assert.equal((await list(app, bob.cookie)).length, 0);

    const v0 = (await app.catalog.getArtifact(plan.id))!.grantsVersion;
    await app.catalog.moveArtifactToFolder(plan.id, inner.id);
    assert.equal((await app.catalog.getArtifact(plan.id))!.grantsVersion, v0 + 1);
    assert.equal(await artifactRole(app, plan.id, bob.user), 'viewer');
    const seen = await list(app, bob.cookie);
    assert.deepEqual(seen.map((v) => [v.title, v.role]), [['Plan', 'viewer']]);

    // The reason names the folder.
    const why = await explainAccess({ catalog: app.catalog, config: app.config }, plan.id, 'bob@example.com');
    assert.equal(why?.role, 'viewer');
    assert.match(why!.host.reason, /folder "Shared"/);

    // Bob, an editor of the folder, files his own artifact there: Ada (the tree's owner) edits it; Bob owns it.
    await app.catalog.upsertFolderGrant({ folderId: shared.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
    const notes = await app.artifact(bob.user, { title: 'Notes' });
    await app.catalog.moveArtifactToFolder(notes.id, shared.id);
    assert.equal(await artifactRole(app, notes.id, ada.user), 'editor');
    assert.equal(await artifactRole(app, notes.id, bob.user), 'owner');
    assert.match((await explainAccess({ catalog: app.catalog, config: app.config }, notes.id, 'ada@example.com'))!.host.reason, /owner of folder "Shared"/);

    // A share of the artifact itself still counts, and the higher one wins.
    await app.catalog.upsertGrant({ artifactId: plan.id, subjectKind: 'user', subject: cam.user.id, role: 'commenter', createdBy: ada.user.id });
    assert.equal(await artifactRole(app, plan.id, cam.user), 'commenter');

    // The lists: the same roles as the per-artifact lookup; the folder only when the person sees it.
    const secret = await app.artifact(ada.user, { title: 'Secret' });
    await app.catalog.moveArtifactToFolder(secret.id, hidden.id);
    await app.catalog.upsertGrant({ artifactId: secret.id, subjectKind: 'user', subject: cam.user.id, role: 'viewer', createdBy: ada.user.id });
    for (const person of [ada, bob, cam]) {
      const views = await list(app, person.cookie);
      for (const view of views) assert.equal(view.role, await artifactRole(app, view.id, person.user), `${person.user.name}: ${view.title}`);
    }
    const listed = async (person: typeof ada) => {
      const rows = await (await import('../src/core/app/library.ts')).artifactsWithRoles(app.ctx, { kind: 'user', id: person.user.id }, queryOf(person.user));
      return Object.fromEntries(rows.map((r) => [r.row.title, r.folderId]));
    };
    assert.deepEqual(await listed(ada), { Plan: inner.id, Notes: shared.id, Secret: hidden.id });
    assert.deepEqual(await listed(bob), { Plan: inner.id, Notes: shared.id });
    assert.deepEqual(await listed(cam), { Plan: null, Secret: null }, 'shared by itself: at their top level');
    const forBob = await app.catalog.listArtifactsFor(queryOf(bob.user));
    assert.deepEqual(forBob.map((r) => r.title).sort(), ['Notes', 'Plan']);

    // In the trash, only its owner reaches it, folder or not.
    await app.catalog.trashArtifact(plan.id);
    assert.equal(await artifactRole(app, plan.id, bob.user), null);
    assert.equal(await artifactRole(app, plan.id, ada.user), 'owner');
    await app.catalog.restoreArtifact(plan.id);
    assert.equal(await artifactRole(app, plan.id, bob.user), 'editor');

    // Moved out, Bob cannot open it any more.
    await app.catalog.moveArtifactToFolder(plan.id, null);
    assert.equal(await artifactRole(app, plan.id, bob.user), null);
    assert.equal((await list(app, bob.cookie)).some((v) => v.id === plan.id), false);
    // The share taken away: not even Bob's list holds what is in the folder.
    await app.catalog.removeFolderGrant(shared.id, 'user', bob.user.id);
    assert.deepEqual((await list(app, bob.cookie)).map((v) => v.title), ['Notes']);
  } finally {
    await app.close();
  }
});

test("a folder write raises grants_version of what is in its subtree, nothing else, and says which", async () => {
  const app = await makeApp();
  try {
    const ada = (await app.person('Ada')).user;
    const bob = (await app.person('Bob')).user;
    const a = await app.catalog.createFolder({ name: 'A', createdBy: ada.id });
    const b = await app.catalog.createFolder({ name: 'B', parentId: a.id, createdBy: ada.id });
    const c = await app.catalog.createFolder({ name: 'C', createdBy: ada.id });
    const inA = await app.artifact(ada, { title: 'in A' });
    const inB = await app.artifact(ada, { title: 'in B' });
    const inC = await app.artifact(ada, { title: 'in C' });
    const out = await app.artifact(ada, { title: 'outside' });
    await app.catalog.moveArtifactToFolder(inA.id, a.id);
    await app.catalog.moveArtifactToFolder(inB.id, b.id);
    await app.catalog.moveArtifactToFolder(inC.id, c.id);
    const all = [inA.id, inB.id, inC.id, out.id];
    const sorted = (ids: readonly string[]) => [...ids].sort();
    const step = async (run: () => Promise<{ affected: string[] } | undefined>, expect: string[], what: string) => {
      const before = await versions(app, all);
      const answer = await run();
      assert.deepEqual(sorted(answer!.affected), sorted(expect), what);
      const after = await versions(app, all);
      assert.deepEqual(after.map((v, i) => v - before[i]!), all.map((id) => (expect.includes(id) ? 1 : 0)), what);
    };
    await step(() => app.catalog.upsertFolderGrant({ folderId: b.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id }), [inB.id], 'a share of B');
    await step(() => app.catalog.upsertFolderGrant({ folderId: a.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id }), [inA.id, inB.id], 'a share of A');
    await step(() => app.catalog.removeFolderGrant(a.id, 'user', bob.id), [inA.id, inB.id], 'a share of A taken away');
    await step(() => app.catalog.setFolderGeneralAccess(a.id, 'link'), [inA.id, inB.id], 'general access');
    const made = await app.catalog.createFolderLink(c.id, 'viewer');
    assert.deepEqual(made.affected, [inC.id]);
    await step(async () => app.catalog.setFolderLinkEnabled(made.link.id, false), [inC.id], 'the link off');
    await step(async () => app.catalog.joinFolderGuest(made.link.id, bob.id), [inC.id], 'a person opens the link');
    await step(async () => app.catalog.removeFolderGuest(made.link.id, bob.id), [inC.id], 'their link taken away');
    await step(async () => app.catalog.resetFolderLink(made.link.id), [inC.id], 'the link reset');
    await step(() => app.catalog.moveFolder(b.id, c.id), [inB.id], 'B moved into C');
    await step(() => app.catalog.moveArtifactToFolder(out.id, a.id), [out.id], 'an artifact filed in A');
    await step(() => app.catalog.deleteFolder(c.id, { contents: 'up' }), [inC.id, inB.id], 'C deleted with what it holds');
    assert.deepEqual(sorted(await app.catalog.folderSubtreeArtifacts(a.id)), sorted([inA.id, out.id]));
  } finally {
    await app.close();
  }
});

test('the checks of a folder write: who may make, change and move what, and where', async () => {
  const folder = { id: 'fld_aaaaaaaaaaaa', ownerUser: 'usr_ada', createdBy: 'usr_ada', name: 'F', parentId: null, generalAccess: 'restricted' as const, description: null, instructions: null, homeArtifact: null, linkKey: null, etag: 1, createdAt: '', updatedAt: '' };
  const theirs = { ...folder, id: 'fld_bbbbbbbbbbbb', ownerUser: 'usr_bob', createdBy: 'usr_bob' };

  checkFolderCreate(null, null);
  checkFolderCreate(folder.id, 'editor');
  await refused(() => checkFolderCreate(folder.id, 'commenter'), 'folder_closed', 409);
  await refused(() => checkFolderCreate(folder.id, null), 'not_found', 404);

  checkFolderOwner('owner');
  await refused(() => checkFolderOwner('editor'), 'not_granted', 403);
  await refused(() => checkFolderOwner(null), 'not_found', 404);

  checkArtifactMove({ role: 'owner', to: null, toRole: null });
  checkArtifactMove({ role: 'owner', to: folder.id, toRole: 'editor' });
  await refused(() => checkArtifactMove({ role: 'editor', to: null, toRole: null }), 'not_granted', 403);
  await refused(() => checkArtifactMove({ role: 'owner', to: folder.id, toRole: 'viewer' }), 'folder_closed', 409);
  await refused(() => checkArtifactMove({ role: 'owner', to: folder.id, toRole: null }), 'not_found', 404);
  await refused(() => checkArtifactMove({ role: null, to: null, toRole: null }), 'not_found', 404);

  checkFolderMove({ role: 'owner', folder, to: null, toRole: null });
  checkFolderMove({ role: 'owner', folder, to: { ...folder, id: 'fld_cccccccccccc' }, toRole: 'owner' });
  await refused(() => checkFolderMove({ role: 'editor', folder, to: null, toRole: null }), 'not_granted', 403);
  await refused(() => checkFolderMove({ role: 'owner', folder, to: theirs, toRole: 'editor' }), 'folder_closed', 409);
  await refused(() => checkFolderMove({ role: 'owner', folder, to: theirs, toRole: null }), 'not_found', 404);
});

test("a move's preview: the people and links gained and lost through folders, and a digest that moves with them", async () => {
  const app = await makeApp();
  try {
    const ada = (await app.person('Ada')).user;
    const bob = (await app.person('Bob')).user;
    const dan = (await app.person('Dan')).user;
    const team = await app.catalog.createFolder({ name: 'Team', createdBy: ada.id });
    const inTeam = await app.catalog.createFolder({ name: 'Inside', parentId: team.id, createdBy: ada.id });
    const open = await app.catalog.createFolder({ name: 'Open', createdBy: ada.id });
    const quiet = await app.catalog.createFolder({ name: 'Quiet', createdBy: ada.id });
    await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
    await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'domain', subject: 'example.org', role: 'viewer', createdBy: ada.id });
    await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: dan.id, role: 'editor', createdBy: ada.id, expiresAt: '2000-01-01T00:00:00.000Z' });
    await app.catalog.setFolderGeneralAccess(open.id, 'link');
    const { link } = await app.catalog.createFolderLink(open.id, 'viewer');
    await app.catalog.joinFolderGuest(link.id, dan.id);
    const board = await app.artifact(ada, { title: 'Board' });

    const preview = async (what: { kind: 'artifact' | 'folder'; id: string; owner: string }, from: string | null, to: string | null) =>
      movePreview(await app.catalog.folderChainsAccess([from, to].filter((id): id is string => id !== null)), { ...what, from, to });
    const art = { kind: 'artifact' as const, id: board.id, owner: ada.id };

    const into = await preview(art, null, inTeam.id);
    assert.deepEqual({ ...into.preview, digest: undefined }, { gains: { people: 2, link: false }, loses: { people: 0, link: false }, from: null, to: 'Inside', digest: undefined });
    assert.equal(into.changes, true);
    assert.match(into.preview.digest, /^[0-9a-f]{64}$/);
    assert.equal((await preview(art, null, inTeam.id)).preview.digest, into.preview.digest, 'stable while nothing changes');

    const across = await preview(art, inTeam.id, open.id);
    assert.deepEqual({ ...across.preview, digest: undefined }, { gains: { people: 1, link: true }, loses: { people: 2, link: false }, from: 'Inside', to: 'Open', digest: undefined });
    assert.deepEqual((await preview(art, open.id, null)).preview.loses, { people: 1, link: true });

    // Within the same shared folder, or between unshared ones: nobody gains or loses.
    assert.equal((await preview(art, team.id, inTeam.id)).changes, false);
    assert.equal((await preview(art, null, quiet.id)).changes, false);
    // Moving a folder: its own shares go with it; only the chains above count.
    const folderMove = await preview({ kind: 'folder', id: quiet.id, owner: ada.id }, null, team.id);
    assert.deepEqual(folderMove.preview.gains, { people: 2, link: false });

    // Someone else's artifact into Ada's folder: Ada, the tree's owner, gains it; its own owner is not counted.
    const bobs = await app.artifact(bob, { title: 'Bob' });
    assert.deepEqual((await preview({ kind: 'artifact', id: bobs.id, owner: bob.id }, null, open.id)).preview.gains, { people: 2, link: true });

    // The facts change, so does the digest: a new share, a renamed folder.
    await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'email', subject: 'eve@example.com', role: 'viewer', createdBy: ada.id });
    const more = await preview(art, null, inTeam.id);
    assert.equal(more.preview.gains.people, 3);
    assert.notEqual(more.preview.digest, into.preview.digest);
    await app.catalog.updateFolder(inTeam.id, { name: 'Renamed' });
    const renamed = await preview(art, null, inTeam.id);
    assert.equal(renamed.preview.to, 'Renamed');
    assert.notEqual(renamed.preview.digest, more.preview.digest);
  } finally {
    await app.close();
  }
});
