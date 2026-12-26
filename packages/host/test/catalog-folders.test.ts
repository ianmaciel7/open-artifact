/**
 * Migration 14 (library folders) over a catalog at version 13: the tables come, the artifacts, shares, links and their
 * members already there stay as they were, every artifact is at the top level, and nothing about who may open them
 * changes.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { effectiveRole } from '../src/core/authz/roles.ts';
import { Catalog } from '../src/core/catalog/catalog.ts';
import { MIGRATIONS, migrate } from '../src/core/catalog/schema.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const KEYS = ['k'.repeat(32)];
const CONFIG = { linkMaxRole: 'editor' as const, publicAccess: false };

test('migration 14 comes on a catalog at 13 and leaves its artifacts, shares and links as they were', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-host-folders-migration-'));
  const driver = openSqlite(join(dir, 'catalog.db'));
  try {
    await migrate(driver, MIGRATIONS.filter((m) => m.version <= 13));
    const old = new Catalog(driver, { signingKeys: KEYS });
    const ada = await old.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true });
    const bob = await old.createUser({ name: 'Bob', email: 'bob@example.com', emailVerified: true });
    // At 13 the row has no folder column: insert it as a catalog of that version would.
    await driver.run(
      "INSERT INTO artifacts (id, type, title, owner_user, general_access, settings_json, grants_version, created_at, updated_at) VALUES ('art_migrated0000000001', 'whiteboard', 'Old', ?, 'link', '{}', 3, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
      [ada.id],
    );
    await old.upsertGrant({ artifactId: 'art_migrated0000000001', subjectKind: 'user', subject: bob.id, role: 'commenter', createdBy: ada.id });
    const { link } = await old.createLink('art_migrated0000000001', 'viewer');
    const before = await old.getArtifact('art_migrated0000000001');

    assert.deepEqual(await migrate(driver), [14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33]);
    assert.deepEqual(await migrate(driver), [], 'once');
    const catalog = new Catalog(driver, { signingKeys: KEYS });
    assert.deepEqual(await catalog.getArtifact('art_migrated0000000001'), before);
    assert.equal(await catalog.artifactFolderId('art_migrated0000000001'), null);
    assert.equal((await catalog.listGrants('art_migrated0000000001')).length, 1);
    assert.equal((await catalog.listLinks('art_migrated0000000001'))[0]?.id, link.id);
    for (const table of ['folders', 'folder_grants', 'folder_links', 'folder_guests', 'folder_pins']) {
      assert.deepEqual(await driver.all(`SELECT * FROM ${table}`), [], table);
    }

    // Bob's list and role read as before: no folder anywhere.
    const listed = await catalog.listArtifactsWithAccess({ id: bob.id, email: bob.email, emailVerified: true });
    assert.deepEqual(listed.rows.map((r) => [r.id, r.folderId]), [['art_migrated0000000001', null]]);
    assert.deepEqual(listed.folders, { folders: [], grants: [], links: [], guests: [] });
    const principal = { kind: 'user' as const, id: bob.id, name: 'Bob', email: 'bob@example.com', emailVerified: true, siteRole: 'member' as const };
    assert.equal(effectiveRole(principal, listed.rows[0]!, listed.grants, CONFIG), 'commenter');
    assert.deepEqual((await catalog.listArtifactsFor({ id: bob.id })).map((r) => r.id), ['art_migrated0000000001']);

    // And the new tables take folders.
    const folder = await catalog.createFolder({ name: 'Kept', createdBy: ada.id });
    await catalog.moveArtifactToFolder('art_migrated0000000001', folder.id);
    assert.equal(await catalog.artifactFolderId('art_migrated0000000001'), folder.id);
  } finally {
    driver.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// These checks exercise the real Catalog methods rather than a mock or a hand-written copy of their SQL.
test('private MCP folder writes preserve placement and refuse stale, shared or nonempty destinations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oa-private-folder-check-'));
  const driver = openSqlite(join(dir, 'catalog.db'));
  try {
    await migrate(driver);
    const catalog = new Catalog(driver, { signingKeys: KEYS });
    const ada = await catalog.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true });
    const bob = await catalog.createUser({ name: 'Bob', email: 'bob@example.com', emailVerified: true });
    const root = await catalog.createFolder({ name: 'Root', createdBy: ada.id }, { privateParent: true });
    const child = await catalog.createFolder({ name: 'Child', parentId: root.id, createdBy: ada.id }, { privateParent: true });
    const sibling = await catalog.createFolder({ name: 'Sibling', createdBy: ada.id }, { privateParent: true });
    const row = await catalog.createArtifact({ type: 'page', title: 'Private artifact', ownerUser: ada.id, privateFolderId: child.id });
    assert.equal(await catalog.artifactFolderId(row.id), child.id);
    const rootArtifact = await catalog.createArtifact({ type: 'page', title: 'Root artifact', ownerUser: ada.id });
    assert.equal(await catalog.artifactFolderId(rootArtifact.id), null);
    await catalog.upsertFolderGrant({ folderId: root.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    await assert.rejects(catalog.createFolder({ name: 'Unsafe', parentId: child.id, createdBy: ada.id }, { privateParent: true }), { code: 'conflict' });
    await assert.rejects(catalog.createArtifact({ type: 'page', title: 'Unsafe', ownerUser: ada.id, privateFolderId: child.id }), { code: 'conflict' });
    await assert.rejects(catalog.moveArtifactToFolder(rootArtifact.id, child.id, { from: null, privateOwner: ada.id }), { code: 'conflict' });
    await assert.rejects(catalog.moveArtifactToFolder(row.id, null, { from: child.id, privateOwner: ada.id }), { code: 'conflict' });
    await assert.rejects(catalog.moveFolder(child.id, sibling.id, { from: root.id, privateOwner: ada.id, etag: String(child.etag) }), { code: 'conflict' });
    assert.equal(await catalog.artifactFolderId(row.id), child.id);
    assert.equal(await catalog.artifactFolderId(rootArtifact.id), null);
    const moved = await catalog.moveArtifactToFolder(rootArtifact.id, sibling.id, { from: null, privateOwner: ada.id });
    assert.equal(moved.folderId, sibling.id);
    await assert.rejects(catalog.moveArtifactToFolder(rootArtifact.id, null, { from: child.id, privateOwner: ada.id }), { code: 'moved_elsewhere' });
    await assert.rejects(catalog.deleteEmptyPrivateFolder(sibling.id, ada.id, String(sibling.etag)), { code: 'conflict' });
    await catalog.trashArtifact(rootArtifact.id);
    await assert.rejects(catalog.deleteEmptyPrivateFolder(sibling.id, ada.id, String(sibling.etag)), { code: 'conflict' });
    const empty = await catalog.createFolder({ name: 'Empty', createdBy: ada.id }, { privateParent: true });
    const renamed = await catalog.updateFolder(empty.id, { name: 'Renamed' }, { etag: String(empty.etag) });
    await assert.rejects(catalog.deleteEmptyPrivateFolder(empty.id, ada.id, String(empty.etag)), { code: 'conflict' });
    await catalog.deleteEmptyPrivateFolder(empty.id, ada.id, String(renamed.etag));
    assert.equal(await catalog.getFolder(empty.id), undefined);
  } finally {
    driver.close();
    await rm(dir, { recursive: true, force: true });
  }
});
