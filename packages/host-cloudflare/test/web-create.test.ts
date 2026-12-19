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

test('web copy exposes copyAllTypes and supports owner-only idempotent copy across all types', async () => {
  const app = await makeApp({ frames: {
    types: [{ id: 'page', label: 'page', fingerprint: 'test0000test0000', manifest: { title: 'Page', description: 'Free page', intents: ['page'] }, skill: 'Write index.html.', indexHtml: null, files: {}, page: true }],
    client: { base: '/_open-artifacts/frame/test0000test0000/', files: [] },
  } });
  try {
    const { cookie, user } = await app.person('Ada');
    const other = await app.person('Bob');
    const source = await app.artifact(user, { type: 'page', title: 'Source' });
    const docs = await app.artifact(user, { type: 'docs', title: 'Doc source' });
    const sheets = await app.artifact(user, { type: 'sheets', title: 'Sheet source' });
    const custom = await app.artifact(user, { type: 'poll-kit', title: 'Poll source' });
    const badType = await app.artifact(user, { type: '../evil', title: 'Bad type' });
    const privateFolder = await app.catalog.createFolder({ name: 'Template', parentId: null, createdBy: user.id });
    const foreign = await app.catalog.createFolder({ name: 'Foreign', parentId: null, createdBy: other.user.id });
    const capability = await app.fetch('/api/open-artifacts.artifacts.creatable', { cookie });
    assert.deepEqual(await capability.json().then((d: Record<string, unknown>) => ({ copyPages: d.copyPages, copyPortableArtifacts: d.copyPortableArtifacts, copyAllTypes: d.copyAllTypes })), {
      copyPages: true,
      copyPortableArtifacts: true,
      copyAllTypes: true,
    });
    const route = '/api/open-artifacts.artifacts.copy';
    const body = { id: source.id, title: 'Copy', folderId: privateFolder.id, copyKey: 'web-copy-test-01' };
    assert.equal((await app.fetch(route, { body })).status, 401);
    assert.equal((await app.fetch(route, { cookie, origin: 'https://other.test', body })).status, 403);
    assert.equal((await app.fetch(route, { cookie: other.cookie, body })).status, 404);
    assert.equal((await app.fetch(route, { cookie, body: { ...body, id: badType.id } })).status, 400);
    assert.equal((await app.fetch(route, { cookie, body: { ...body, folderId: foreign.id } })).status, 404);
    assert.equal(app.created.length, 0);
    const answer = await app.fetch(route, { cookie, body });
    assert.equal(answer.status, 200, await answer.clone().text());
    const copy = await answer.json() as { id: string; title: string; folderId: string; role: string };
    assert.notEqual(copy.id, source.id);
    assert.equal(copy.title, 'Copy');
    assert.equal(copy.role, 'owner');
    assert.equal(copy.folderId, privateFolder.id);
    assert.equal(app.created.length, 1);
    assert.deepEqual(app.created[0]!.body, { source: source.id, title: 'Copy' });
    const retry = await app.fetch(route, { cookie, body });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json() as { id: string }).id, copy.id);
    assert.equal(app.created.length, 1);
    const row = await app.catalog.getArtifact(copy.id);
    assert.equal(row?.generalAccess, 'restricted');
    assert.equal((await app.catalog.getArtifact(source.id))?.title, 'Source');
    for (const [item, label] of [[docs, 'Doc copy'], [sheets, 'Sheet copy'], [custom, 'Custom copy']] as const) {
      const res = await app.fetch(route, { cookie, body: { ...body, id: item.id, title: label } });
      assert.equal(res.status, 200, await res.clone().text());
      const copied = await res.json() as { id: string };
      assert.equal((await app.catalog.getArtifact(copied.id))?.type, item.type);
    }
  } finally { await app.close(); }
});
