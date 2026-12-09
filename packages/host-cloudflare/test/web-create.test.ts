import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeApp } from './site-app-fixture.ts';

test('web creation requires a session and validates types and folder access before scaffolding', async () => {
  const app = await makeApp();
  try {
    const { cookie, user } = await app.person('Ada');
    assert.equal((await app.fetch('/api/open-artifacts.artifacts.creatable')).status, 401);
    assert.equal((await app.fetch('/api/open-artifacts.artifacts.create', { body: { type: 'docs' } })).status, 401);
    const listed = await app.fetch('/api/open-artifacts.artifacts.creatable', { cookie });
    assert.equal(listed.status, 200);
    const { types } = await listed.json() as { types: Array<{ id: string }> };
    assert.ok(types.length > 0);
    assert.equal((await app.fetch('/api/open-artifacts.artifacts.create', { cookie, body: { type: 'missing' } })).status, 400);
    assert.equal((await app.fetch('/api/open-artifacts.artifacts.create', { cookie, body: { type: types[0]!.id, folderId: 'fld_aaaaaaaaaa' } })).status, 404);
    assert.equal(app.created.length, 0);
    const created = await app.fetch('/api/open-artifacts.artifacts.create', { cookie, body: { type: types[0]!.id, title: 'My artifact' } });
    assert.equal(created.status, 200, await created.clone().text());
    const artifact = await created.json() as { id: string; title: string; role: string };
    assert.equal(artifact.title, 'My artifact');
    assert.equal(artifact.role, 'owner');
    assert.equal((await app.catalog.getArtifact(artifact.id))!.ownerUser, user.id);
    assert.equal(app.created.length, 1);
    const crossOrigin = await app.fetch('/api/open-artifacts.artifacts.create', { cookie, origin: 'https://other.test', body: { type: types[0]!.id } });
    assert.equal(crossOrigin.status, 403);
    const folderResponse = await app.fetch('/api/open-artifacts.folders.create', { cookie, body: { name: 'Work', parentId: null } });
    assert.equal(folderResponse.status, 201);
    const { folder } = await folderResponse.json() as { folder: { id: string } };
    const inFolder = await app.fetch('/api/open-artifacts.artifacts.create', { cookie, body: { type: types[0]!.id, folderId: folder.id } });
    assert.equal(inFolder.status, 200, await inFolder.clone().text());
    assert.equal((await inFolder.json() as { folderId: string }).folderId, folder.id);
    const stranger = await app.person('Bob');
    assert.equal((await app.fetch('/api/open-artifacts.artifacts.create', { cookie: stranger.cookie, body: { type: types[0]!.id, folderId: folder.id } })).status, 404);
    assert.equal(app.created.length, 2);
  } finally { await app.close(); }
});
