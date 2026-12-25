/**
 * `GET folders.requests` (#134, a project's overview, first step): how many requests of each artifact of a folder stand
 * in each state, for the artifacts of it that the person may ask the agent about, and nothing of the others: who gets
 * an answer, what is in it and left out of it, its pages, and that it writes nothing.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FolderView } from '@openartifactsai/protocol';
import type { FolderRequestsResponse } from '../src/core/app/folder-requests.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };

async function call(app: TestApp, route: string, cookie: string | undefined, body?: unknown): Promise<Answer> {
  const response = await app.fetch(`/api/open-artifacts.${route}`, { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { body }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function expect(answer: Answer, status: number, code?: string): Record<string, unknown> {
  assert.equal(answer.status, status, JSON.stringify(answer.body));
  if (code) assert.equal(answer.body.code, code);
  return answer.body;
}

const ZEROS = { waiting: 0, drafted: 0, taken: 0, done: 0, stopped: 0, failed: 0 };

async function counts(app: TestApp, cookie: string | undefined, query: string): Promise<FolderRequestsResponse> {
  return expect(await call(app, `folders.requests?${query}`, cookie), 200) as unknown as FolderRequestsResponse;
}

/** Ada's project: a board and a doc in it, notes in its subfolder, one trashed, one outside; requests on some. */
async function setUp(app: TestApp) {
  const ada = await app.person('Ada');
  const bob = await app.person('Bob');
  const cam = await app.person('Cam');
  const eve = await app.person('Eve');
  const project = expect(await call(app, 'folders.create', ada.cookie, { name: 'Project' }), 201).folder as FolderView;
  const inner = expect(await call(app, 'folders.create', ada.cookie, { name: 'Inner', parentId: project.id }), 201).folder as FolderView;
  const board = await app.artifact(ada.user, { title: 'Board' });
  const doc = await app.artifact(ada.user, { title: 'Doc', type: 'docs' });
  const notes = await app.artifact(ada.user, { title: 'Notes', type: 'docs' });
  const binned = await app.artifact(ada.user, { title: 'Binned' });
  const outside = await app.artifact(ada.user, { title: 'Outside' });
  for (const [id, to] of [[board.id, project.id], [doc.id, project.id], [notes.id, inner.id], [binned.id, project.id]] as const) {
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id, to }), 200);
  }
  const ask = async (id: string, text = 'Tidy it'): Promise<void> => void expect(await call(app, 'artifacts.ask', ada.cookie, { id, text }), 200);
  await ask(board.id);
  await ask(board.id, 'And the title');
  await ask(notes.id);
  await ask(binned.id);
  await ask(outside.id);
  await app.catalog.trashArtifact(binned.id);
  return { ada, bob, cam, eve, project, inner, board, doc, notes, binned, outside };
}

test("folders.requests: the owner's counts for the folder and the folders in it; not the trash, not elsewhere; no ids or texts", async () => {
  const app = await makeApp();
  try {
    const { ada, project, inner, board, doc, notes } = await setUp(app);
    const answer = await counts(app, ada.cookie, `id=${project.id}`);
    assert.equal(answer.folderId, project.id);
    assert.ok(!Number.isNaN(Date.parse(answer.at)));
    assert.equal(answer.next, undefined);
    const expected = [
      { id: board.id, folderId: project.id, counts: { ...ZEROS, waiting: 2 } },
      { id: doc.id, folderId: project.id, counts: ZEROS },
      { id: notes.id, folderId: inner.id, counts: { ...ZEROS, waiting: 1 } },
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    assert.deepEqual(answer.artifacts, expected);
    const text = JSON.stringify(answer);
    assert.doesNotMatch(text, /Tidy it|And the title|ask_/, 'no request text or id');
    // The subfolder alone.
    assert.deepEqual((await counts(app, ada.cookie, `id=${inner.id}`)).artifacts, [{ id: notes.id, folderId: inner.id, counts: { ...ZEROS, waiting: 1 } }]);
    const response = await app.fetch(`/api/open-artifacts.folders.requests?id=${project.id}`, { cookie: ada.cookie });
    assert.equal(response.headers.get('cache-control'), 'no-store');
  } finally {
    await app.close();
  }
});

test('folders.requests: an editor only while the owner lets editors ask, a viewer never; a stranger and someone not signed in learn nothing', async () => {
  const app = await makeApp();
  try {
    const { ada, bob, cam, eve, project, board } = await setUp(app);
    expect(await call(app, 'folder.share', ada.cookie, { id: project.id, members: { [`user:${bob.user.id}`]: 'editor', [`user:${cam.user.id}`]: 'viewer' } }), 200);
    assert.deepEqual((await counts(app, bob.cookie, `id=${project.id}`)).artifacts, [], 'the owner does not let editors ask: none, and no count of them');
    assert.deepEqual((await counts(app, cam.cookie, `id=${project.id}`)).artifacts, []);
    await app.catalog.setArtifactSettings(board.id, { editorsCanAskAgent: true });
    app.ctx.access.invalidate(board.id);
    assert.deepEqual((await counts(app, bob.cookie, `id=${project.id}`)).artifacts, [{ id: board.id, folderId: project.id, counts: { ...ZEROS, waiting: 2 } }]);
    assert.deepEqual((await counts(app, cam.cookie, `id=${project.id}`)).artifacts, [], 'a viewer still none');

    // As a folder nobody shared with them does not exist: the same answer as one that is not there.
    const stranger = expect(await call(app, `folders.requests?id=${project.id}`, eve.cookie), 404, 'not_found');
    const nowhere = expect(await call(app, 'folders.requests?id=fld_0000000000nothere0000', eve.cookie), 404, 'not_found');
    assert.deepEqual(stranger, nowhere);
    expect(await call(app, `folders.requests?id=${project.id}`, undefined), 401);

    // Unshared, the editor is a stranger again.
    expect(await call(app, 'folder.share', ada.cookie, { id: project.id, members: { [`user:${bob.user.id}`]: null } }), 200);
    expect(await call(app, `folders.requests?id=${project.id}`, bob.cookie), 404, 'not_found');
  } finally {
    await app.close();
  }
});

test('folders.requests: in pages of at most 50, by id; a bad limit or cursor is refused; nothing is written', async () => {
  const app = await makeApp();
  try {
    const { ada, project, board, doc, notes } = await setUp(app);
    const ids = [board.id, doc.id, notes.id].sort();
    const first = await counts(app, ada.cookie, `id=${project.id}&limit=2`);
    assert.deepEqual(first.artifacts.map((a) => a.id), ids.slice(0, 2));
    assert.equal(first.next, ids[1]);
    const second = await counts(app, ada.cookie, `id=${project.id}&limit=2&after=${first.next}`);
    assert.deepEqual(second.artifacts.map((a) => a.id), ids.slice(2));
    assert.equal(second.next, undefined);
    assert.equal((await counts(app, ada.cookie, `id=${project.id}&limit=50`)).artifacts.length, 3);
    for (const bad of ['limit=0', 'limit=51', 'limit=two', 'limit=', 'limit=1.5', 'after=nope']) {
      expect(await call(app, `folders.requests?id=${project.id}&${bad}`, ada.cookie), 400, 'invalid_argument');
    }

    // A row past its time is not counted and is left in place: the read deletes nothing.
    const db = app.catalog.driver;
    await db.run("UPDATE request_states SET state = 'taken', state_at = '2000-01-01T00:00:00.000Z' WHERE artifact_id = ?", [notes.id]);
    const before = await db.all('SELECT * FROM request_states ORDER BY artifact_id, request_id');
    const audit = (await app.catalog.listAudit({})).length;
    const answer = await counts(app, ada.cookie, `id=${project.id}`);
    assert.deepEqual(answer.artifacts.find((a) => a.id === notes.id)?.counts, ZEROS);
    assert.deepEqual(await db.all('SELECT * FROM request_states ORDER BY artifact_id, request_id'), before, 'no row deleted or changed');
    assert.equal((await app.catalog.listAudit({})).length, audit, 'and nothing audited');
  } finally {
    await app.close();
  }
});

/** Moves a folder where the move changes who may open it: the preview is asked for first, then confirmed. */
async function moveFolder(app: TestApp, cookie: string | undefined, id: string, to: string | null): Promise<void> {
  const move = { kind: 'folder', id, to };
  const preview = expect(await call(app, 'folders.move', cookie, move), 409, 'move_preview_required').preview as { digest: string };
  expect(await call(app, 'folders.move', cookie, { ...move, confirm: preview.digest }), 200);
}

test('folders.requests: renaming a folder keeps what it holds; moving a subfolder out and back works the access out again', async () => {
  const app = await makeApp();
  try {
    const { ada, bob, project, inner, board, doc, notes } = await setUp(app);
    expect(await call(app, 'folder.share', ada.cookie, { id: project.id, members: { [`user:${bob.user.id}`]: 'editor' } }), 200);
    await app.catalog.setArtifactSettings(notes.id, { editorsCanAskAgent: true });
    app.ctx.access.invalidate(notes.id);
    // No invalidate from here on: the moves themselves have to drop the role the access cache holds.
    const bobOnNotes = async (): Promise<string | undefined> => (await app.ctx.access.role(notes.id, { kind: 'user', id: bob.user.id }))?.role;
    const notesRow = { id: notes.id, folderId: inner.id, counts: { ...ZEROS, waiting: 1 } };
    assert.equal(await bobOnNotes(), 'editor');
    assert.deepEqual((await counts(app, bob.cookie, `id=${project.id}`)).artifacts, [notesRow]);
    assert.deepEqual((await counts(app, bob.cookie, `id=${inner.id}`)).artifacts, [notesRow]);

    const adaBefore = (await counts(app, ada.cookie, `id=${project.id}`)).artifacts;
    const renamed = expect(await call(app, 'folders.update', ada.cookie, { id: project.id, name: 'Renamed', etag: project.etag }), 200).folder as FolderView;
    assert.deepEqual([renamed.id, renamed.name], [project.id, 'Renamed']);
    assert.deepEqual((await counts(app, ada.cookie, `id=${project.id}`)).artifacts, adaBefore);
    assert.deepEqual((await counts(app, bob.cookie, `id=${project.id}`)).artifacts, [notesRow]);

    await moveFolder(app, ada.cookie, inner.id, null);
    assert.equal(await bobOnNotes(), undefined);
    const left = [
      { id: board.id, folderId: project.id, counts: { ...ZEROS, waiting: 2 } },
      { id: doc.id, folderId: project.id, counts: ZEROS },
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    assert.deepEqual((await counts(app, ada.cookie, `id=${project.id}`)).artifacts, left);
    assert.deepEqual((await counts(app, ada.cookie, `id=${inner.id}`)).artifacts, [notesRow]);
    assert.deepEqual((await counts(app, bob.cookie, `id=${project.id}`)).artifacts, []);
    expect(await call(app, `folders.requests?id=${inner.id}`, bob.cookie), 404, 'not_found');

    await moveFolder(app, ada.cookie, inner.id, project.id);
    assert.equal(await bobOnNotes(), 'editor');
    assert.deepEqual((await counts(app, ada.cookie, `id=${project.id}`)).artifacts, adaBefore);
    assert.deepEqual((await counts(app, bob.cookie, `id=${project.id}`)).artifacts, [notesRow]);
    assert.deepEqual((await counts(app, bob.cookie, `id=${inner.id}`)).artifacts, [notesRow]);
  } finally {
    await app.close();
  }
});
