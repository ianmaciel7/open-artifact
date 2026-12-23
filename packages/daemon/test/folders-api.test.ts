/**
 * The Library API's folder routes (`folders`, `folders.create|update|delete|move`): answers, refusals and their HTTP
 * statuses, the events, and the artifact side: `folderId` in lists, `artifacts.create` into a folder, a copy filed
 * beside its original, and a move that is not an edit.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import {
  FOLDER_LIMITS,
  type ArtifactView,
  type DaemonState,
  type DeleteFolderResult,
  type FolderResponse,
  type FoldersResponse,
  type LibraryEvent,
  type MoveToFolderResult,
} from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const home = tempDir('open-artifacts-folders-ws-');
const events: LibraryEvent[] = [];
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
  const broadcast = daemon.broadcast.bind(daemon);
  daemon.broadcast = (event) => {
    events.push(event);
    broadcast(event);
  };
});

after(() => daemon.close());

async function post<T>(name: string, body: unknown, headers: Record<string, string> = { origin: state.url }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function get<T>(name: string): Promise<T> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`);
  assert.equal(response.status, 200);
  return (await response.json()) as T;
}

/**
 * The library changes a call says, as `folders/changed` or `artifacts/changed:<id>`: not a file write an artifact's
 * watcher reports (`paths`), which comes when a page settles, not from the call.
 */
async function eventsOf(work: () => Promise<unknown>): Promise<string[]> {
  const from = events.length;
  await work();
  return events.slice(from).flatMap((event) => {
    if (event.type === 'folders/changed') return [event.type];
    if (event.type === 'artifacts/changed' && !event.paths?.length) return [`${event.type}:${event.id}`];
    return [];
  });
}

async function folder(name: string, parentId?: string | null): Promise<FolderResponse['folder']> {
  const made = await post<FolderResponse>('folders.create', { name, ...(parentId !== undefined ? { parentId } : {}) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.folder;
}

async function artifact(title: string, folderId?: string): Promise<ArtifactView> {
  const made = await post<ArtifactView>('artifacts.create', { type: 'design', title, folder: join(home, `a-${++n}`), ...(folderId ? { folderId } : {}) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body;
}

const listed = async (id: string): Promise<ArtifactView | undefined> =>
  (await get<{ artifacts: ArtifactView[] }>('artifacts')).artifacts.find((a) => a.id === id);

test('folders: listed with the limits; made, renamed, pinned, moved and deleted, one folders/changed each', async () => {
  const empty = await get<FoldersResponse>('folders');
  assert.deepEqual(empty.limits, FOLDER_LIMITS);
  let top!: FolderResponse['folder'];
  assert.deepEqual(await eventsOf(async () => (top = await folder('Work'))), ['folders/changed']);
  assert.equal(top.etag, '1');
  assert.deepEqual(top.path, []);
  assert.equal(top.shared, false);
  assert.ok(!top.can.includes('share'));
  const child = await folder('Drafts', top.id);
  assert.deepEqual(child.path, [{ id: top.id, name: 'Work' }]);
  assert.ok((await get<FoldersResponse>('folders')).folders.some((f) => f.id === child.id && f.parentId === top.id));

  let renamed!: { status: number; body: FolderResponse };
  assert.deepEqual(await eventsOf(async () => (renamed = await post<FolderResponse>('folders.update', { id: child.id, name: 'Final', etag: '1' }))), ['folders/changed']);
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.folder.name, 'Final');
  assert.equal(renamed.body.folder.etag, '2');
  const pinned = await post<FolderResponse>('folders.update', { id: child.id, pinned: true });
  assert.equal(pinned.body.folder.pinned, true);
  assert.equal(pinned.body.folder.updatedAt, renamed.body.folder.updatedAt);
  assert.deepEqual(await eventsOf(() => post('folders.update', { id: child.id, name: ' Final ' })), [], 'nothing changed, nothing said');

  let moved!: { status: number; body: MoveToFolderResult };
  assert.deepEqual(await eventsOf(async () => (moved = await post<MoveToFolderResult>('folders.move', { kind: 'folder', id: child.id, to: null, from: top.id }))), ['folders/changed']);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.folderId, null);
  assert.equal(moved.body.folder?.parentId, null);
  assert.deepEqual(await eventsOf(() => post('folders.move', { kind: 'folder', id: child.id, to: null })), [], 'there already');

  let deleted!: { status: number; body: DeleteFolderResult };
  assert.deepEqual(await eventsOf(async () => (deleted = await post<DeleteFolderResult>('folders.delete', { id: child.id, etag: moved.body.folder!.etag }))), ['folders/changed']);
  assert.deepEqual(deleted.body, { moved: { artifacts: 0, folders: 0 } });
  assert.ok(!(await get<FoldersResponse>('folders')).folders.some((f) => f.id === child.id));
});

test('folders: each refusal has its code and status, and changes nothing', async () => {
  const a = await folder('A');
  const inner = await folder('Inner', a.id);
  const refusals: [string, unknown, string, number][] = [
    ['folders.create', { name: '  ' }, 'folder_name_invalid', 400],
    ['folders.create', { name: 'X', parentId: 'fld_0000000000nothere' }, 'not_found', 404],
    ['folders.update', { id: a.id, name: 'Late', etag: '99' }, 'folder_stale', 409],
    ['folders.update', { id: 'fld_0000000000nothere', name: 'X' }, 'not_found', 404],
    ['folders.delete', { id: a.id }, 'folder_not_empty', 409],
    ['folders.delete', { id: a.id, etag: '99', contents: 'up' }, 'folder_stale', 409],
    ['folders.move', { kind: 'folder', id: a.id, to: inner.id }, 'folder_cycle', 409],
    ['folders.move', { kind: 'folder', id: a.id, to: a.id }, 'folder_cycle', 409],
    ['folders.move', { kind: 'folder', id: inner.id, to: null, from: null }, 'moved_elsewhere', 409],
    ['folders.move', { kind: 'folder', id: inner.id, to: 'fld_0000000000nothere' }, 'not_found', 404],
    ['folders.move', { kind: 'artifact', id: 'art_0000000000000000000000000', to: a.id }, 'not_found', 404],
    ['folders.move', { kind: 'thing', id: a.id, to: null }, 'invalid_argument', 400],
  ];
  const before = JSON.stringify(await get<FoldersResponse>('folders'));
  for (const [route, body, code, status] of refusals) {
    const out = await post<{ code: string }>(route, body);
    assert.equal(out.status, status, `${route} ${JSON.stringify(body)}`);
    assert.equal(out.body.code, code, `${route} ${JSON.stringify(body)}`);
  }
  assert.equal(JSON.stringify(await get<FoldersResponse>('folders')), before);

  // Eight levels deep is as deep as it goes.
  let parent = inner.id;
  for (let level = 3; level <= FOLDER_LIMITS.depth; level++) parent = (await folder(`L${level}`, parent)).id;
  const deep = await post<{ code: string }>('folders.create', { name: 'Too deep', parentId: parent });
  assert.deepEqual([deep.status, deep.body.code], [409, 'folder_depth_limit']);
  const full = { ...FOLDER_LIMITS };
  const count = (await get<FoldersResponse>('folders')).folders.length;
  try {
    Object.assign(FOLDER_LIMITS, { children: 1 });
    const out = await post<{ code: string }>('folders.create', { name: 'Second', parentId: a.id });
    assert.deepEqual([out.status, out.body.code], [409, 'folder_full']);
    Object.assign(FOLDER_LIMITS, { children: 1000, folders: count });
    const over = await post<{ code: string }>('folders.create', { name: 'Over' });
    assert.deepEqual([over.status, over.body.code], [409, 'folder_limit']);
  } finally {
    Object.assign(FOLDER_LIMITS, full);
  }
  // A write from another origin is refused as every Library write is.
  const foreign = await post<{ code: string }>('folders.create', { name: 'Foreign' }, { origin: 'https://example.com' });
  assert.equal(foreign.status, 403);
});

test('folders: an artifact made in a folder, moved without its updatedAt changing, listed with its folderId', async () => {
  const a = await folder('Projects');
  const b = await folder('Archive');
  const missing = await post<{ code: string }>('artifacts.create', { type: 'design', title: 'Nowhere', folder: join(home, 'nowhere'), folderId: 'fld_0000000000nothere' });
  assert.deepEqual([missing.status, missing.body.code], [404, 'not_found']);
  assert.ok(!daemon.store.list().some((r) => r.title === 'Nowhere'), 'nothing made');

  const made = await artifact('Plan', a.id);
  assert.equal(made.folderId, a.id);
  assert.equal((await listed(made.id))?.folderId, a.id);
  const loose = await artifact('Loose');
  assert.equal(loose.folderId, null);

  const updatedAt = daemon.store.get(made.id)!.updatedAt;
  await new Promise((done) => setTimeout(done, 5));
  let moved!: { status: number; body: MoveToFolderResult };
  const said = await eventsOf(async () => (moved = await post<MoveToFolderResult>('folders.move', { kind: 'artifact', id: made.id, to: b.id, from: a.id })));
  assert.deepEqual(said, [`artifacts/changed:${made.id}`]);
  assert.deepEqual(moved.body, { kind: 'artifact', id: made.id, folderId: b.id });
  assert.equal(daemon.store.get(made.id)!.updatedAt, updatedAt, 'filing is not an edit');
  assert.equal((await listed(made.id))?.folderId, b.id);
  const late = await post<{ code: string }>('folders.move', { kind: 'artifact', id: made.id, to: null, from: a.id });
  assert.deepEqual([late.status, late.body.code], [409, 'moved_elsewhere']);
  assert.deepEqual(await eventsOf(() => post('folders.move', { kind: 'artifact', id: made.id, to: b.id })), [], 'there already');

  // A copy is filed beside its original.
  const copy = await post<ArtifactView>('artifacts.duplicate', { id: made.id });
  assert.equal(copy.status, 201, JSON.stringify(copy.body));
  assert.equal(copy.body.folderId, b.id);

  // Deleting the folder with what it holds: both artifacts go up, each said; the folder once.
  const up = await eventsOf(() => post('folders.delete', { id: b.id, contents: 'up' }));
  assert.deepEqual([...up].sort(), [`artifacts/changed:${copy.body.id}`, `artifacts/changed:${made.id}`, 'folders/changed'].sort());
  assert.equal((await listed(made.id))?.folderId, null);
  assert.equal(daemon.store.get(made.id)!.updatedAt, updatedAt);
});

test('folders: an artifact put back from the trash returns to its folder, or to the top level when it is gone', async () => {
  const a = await folder('Keep');
  const made = await artifact('Back', a.id);
  assert.equal((await post('artifacts.delete', { id: made.id })).status, 200);
  const back = await post<ArtifactView>('artifacts.restore', { id: made.id });
  assert.equal(back.body.folderId, a.id);
  assert.equal((await post('artifacts.delete', { id: made.id })).status, 200);
  const emptied = await post<DeleteFolderResult>('folders.delete', { id: a.id });
  assert.deepEqual(emptied.body, { moved: { artifacts: 0, folders: 0 } }, 'the trash does not count');
  const again = await post<ArtifactView>('artifacts.restore', { id: made.id });
  assert.equal(again.body.folderId, null);
  assert.equal(daemon.store.get(made.id)!.folderId, a.id, 'the record keeps it');
});

test('Artifact publish files a new artifact in the library folder library_folder names; one that is not there makes nothing', async () => {
  const caller = { harness: 'myide', session: 'folders-tool', workspace: home };
  const into = await folder('From the agent');
  const made = (await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/design', title: 'Filed by the agent', library_folder: into.id, open: 'never' }, caller)) as { url?: string; error?: unknown };
  assert.ok(made.url, JSON.stringify(made));
  const id = made.url!.replace('open-artifacts://artifact/', '');
  assert.equal(daemon.store.get(id)?.folderId, into.id);
  assert.equal(daemon.artifactView(daemon.store.get(id)!).folderId, into.id);
  assert.equal((await listed(id))?.folderId, into.id);

  const plain = (await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/design', title: 'Not filed', open: 'never' }, caller)) as { url?: string };
  const plainId = plain.url!.replace('open-artifacts://artifact/', '');
  assert.equal(daemon.store.get(plainId)?.folderId, undefined, 'without it, as before');
  assert.equal(daemon.artifactView(daemon.store.get(plainId)!).folderId, null);

  const count = daemon.store.list().length;
  for (const wrong of ['fld_0000000000nothere', 'Projects', '/tmp/somewhere', 42]) {
    const target = join(home, `refused-${++n}`);
    const refused = (await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/design', title: 'Refused', folder: target, library_folder: wrong }, caller)) as {
      url?: string;
      error?: { code: string; message: string };
    };
    assert.equal(refused.url, undefined);
    assert.equal(refused.error?.code, 'not_found', JSON.stringify(wrong));
    assert.match(refused.error!.message, /library folder/);
    assert.equal(existsSync(target), false, 'no folder made on disk');
  }
  assert.equal(daemon.store.list().length, count, 'no record made');

  // On a call that makes nothing it is ignored, as location is.
  const wrote = (await daemon.tools.call('Artifact', { action: 'publish', url: plain.url, files: { 'notes.md': 'hi' }, library_folder: 'fld_0000000000nothere' }, caller)) as { error?: unknown };
  assert.equal(wrote.error, undefined, JSON.stringify(wrote));
  assert.equal(daemon.store.get(plainId)?.folderId, undefined);
});

test('artifacts.duplicate honors custom name and optional target folderId', async () => {
  const srcFolder = await folder('DupSrc');
  const dstFolder = await folder('DupDst');
  const made = await artifact('Original Design', srcFolder.id);

  // Custom name is applied even on non-docs artifacts, and omitted folderId keeps the original folder.
  const sameFolder = await post<ArtifactView>('artifacts.duplicate', { id: made.id, name: 'Renamed Copy' });
  assert.equal(sameFolder.status, 201, JSON.stringify(sameFolder.body));
  assert.equal(sameFolder.body.title, 'Renamed Copy');
  assert.equal(sameFolder.body.folderId, srcFolder.id);

  // Explicit folderId files the duplicate into the target folder.
  const intoTarget = await post<ArtifactView>('artifacts.duplicate', { id: made.id, folderId: dstFolder.id });
  assert.equal(intoTarget.status, 201, JSON.stringify(intoTarget.body));
  assert.equal(intoTarget.body.title, 'Copy of Original Design');
  assert.equal(intoTarget.body.folderId, dstFolder.id);

  // Explicit folderId: null files the duplicate at the library root.
  const atRoot = await post<ArtifactView>('artifacts.duplicate', { id: made.id, name: 'Root Copy', folderId: null });
  assert.equal(atRoot.status, 201, JSON.stringify(atRoot.body));
  assert.equal(atRoot.body.title, 'Root Copy');
  assert.equal(atRoot.body.folderId, null);

  // Unknown folderId fails cleanly with 404 not_found without creating an artifact.
  const beforeCount = daemon.store.list().length;
  const missing = await post<{ code: string }>('artifacts.duplicate', { id: made.id, folderId: 'fld_0000000000missing' });
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
  assert.equal(missing.body.code, 'not_found');
  assert.equal(daemon.store.list().length, beforeCount);
});


test('folders.update pins references by role; the list resolves them by id after a rename and a move, and a removal changes no artifact', async () => {
  const overview = await folder('Overview');
  const away = await folder('Away');
  const spec = await artifact('Spec', overview.id);
  const plan = await artifact('Plan');
  let pinned!: { status: number; body: FolderResponse };
  const said = await eventsOf(async () => {
    pinned = await post<FolderResponse>('folders.update', { id: overview.id, etag: overview.etag, refs: [{ artifact: plan.id, role: 'validation' }, { artifact: spec.url, role: 'specification' }] });
  });
  assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
  assert.deepEqual(said, ['folders/changed']);
  assert.deepEqual(pinned.body.folder.refs?.map((r) => [r.artifact, r.role, r.state, r.title]), [
    [plan.id, 'validation', 'available', 'Plan'],
    [spec.id, 'specification', 'available', 'Spec'],
  ]);

  assert.equal((await post('artifacts.update', { id: spec.id, title: 'Spec v2' })).status, 200);
  assert.equal((await post('folders.move', { kind: 'artifact', id: spec.id, to: away.id })).status, 200);
  const listedNow = (await get<FoldersResponse>('folders')).folders.find((f) => f.id === overview.id)!;
  assert.deepEqual(listedNow.refs?.[1], { artifact: spec.id, role: 'specification', addedAt: pinned.body.folder.refs![1]!.addedAt, state: 'available', title: 'Spec v2', folderId: away.id });

  const refused = await post<{ code: string }>('folders.update', { id: overview.id, refs: [{ artifact: plan.id, role: 'boss' }] });
  assert.deepEqual([refused.status, refused.body.code], [400, 'folder_refs_invalid']);

  const record = daemon.store.get(spec.id)!;
  const removed = await post<FolderResponse>('folders.update', { id: overview.id, refs: [{ artifact: plan.id, role: 'validation' }] });
  assert.deepEqual(removed.body.folder.refs?.map((r) => r.artifact), [plan.id]);
  assert.deepEqual(daemon.store.get(spec.id), record, 'the unpinned artifact is untouched');
  assert.equal((await listed(spec.id))?.folderId, away.id);
});

test('folders.update records a checkpoint over HTTP, answers its sources as they are now, and refuses one that is not a reference', async () => {
  const overview = (await post<FolderResponse>('folders.create', { name: 'Checkpoint overview' })).body.folder;
  const spec = await artifact('Checkpoint spec');
  const other = await artifact('Not referenced');
  const pinned = await post<FolderResponse>('folders.update', { id: overview.id, etag: overview.etag, refs: [{ artifact: spec.id, role: 'specification' }] });
  assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
  const recorded = await post<FolderResponse>('folders.update', { id: overview.id, etag: pinned.body.folder.etag, checkpoint: { next: 'Open the spec.', decisions: ['Keep it small'], sources: [spec.url] } });
  assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
  assert.deepEqual(recorded.body.folder.checkpoint?.sources, [{ artifact: spec.id, role: 'specification', state: 'available', title: 'Checkpoint spec', folderId: null, revision: 'current', sinceCheckpoint: 'unchanged' }]);
  const listedNow = (await get<FoldersResponse>('folders')).folders.find((f) => f.id === overview.id)!;
  assert.equal(listedNow.checkpoint?.next, 'Open the spec.');
  assert.equal(JSON.stringify(listedNow).includes('contentPrint'), false, 'the view gives no fingerprint');
  const refused = await post<{ code: string }>('folders.update', { id: overview.id, checkpoint: { next: 'x', sources: [other.id] } });
  assert.deepEqual([refused.status, refused.body.code], [400, 'folder_checkpoint_invalid']);
});

test('folders.update checkpoint: a source is changed when a file that is not its newest goes or comes back older, and unknown when it cannot be read', async () => {
  const overview = (await post<FolderResponse>('folders.create', { name: 'Drift overview' })).body.folder;
  const spec = await artifact('Drift spec');
  const root = daemon.store.get(spec.id)!.root;
  // A (older) and B (newer), with a modification time the newest of the folder.
  writeFileSync(join(root, 'a-notes.md'), 'A');
  writeFileSync(join(root, 'b-notes.md'), 'B');
  utimesSync(join(root, 'a-notes.md'), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  utimesSync(join(root, 'b-notes.md'), new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'));
  const pinned = await post<FolderResponse>('folders.update', { id: overview.id, refs: [{ artifact: spec.id, role: 'specification' }] });
  const recorded = await post<FolderResponse>('folders.update', { id: overview.id, etag: pinned.body.folder.etag, checkpoint: { next: 'Open the spec.', sources: [spec.id] } });
  assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
  // What a view reads is kept a few seconds; each step below reads afresh, as a view does once that has passed.
  const since = async (): Promise<string | undefined> => {
    (daemon as unknown as { contentPrints: Map<string, unknown> }).contentPrints.clear();
    return (await get<FoldersResponse>('folders')).folders.find((f) => f.id === overview.id)!.checkpoint?.sources[0]?.sinceCheckpoint;
  };
  assert.equal(await since(), 'unchanged');

  rmSync(join(root, 'a-notes.md'));
  assert.equal(await since(), 'changed', 'removing a file that is not the newest is a change');
  writeFileSync(join(root, 'a-notes.md'), 'A');
  utimesSync(join(root, 'a-notes.md'), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  assert.equal(await since(), 'unchanged', 'the same files again');
  writeFileSync(join(root, 'c-notes.md'), 'C');
  utimesSync(join(root, 'c-notes.md'), new Date('2019-01-01T00:00:00Z'), new Date('2019-01-01T00:00:00Z'));
  assert.equal(await since(), 'changed', 'a new file with an older preserved time is a change');
  rmSync(join(root, 'c-notes.md'));
  renameSync(join(root, 'a-notes.md'), join(root, 'a-renamed.md'));
  assert.equal(await since(), 'changed', 'renaming a file that is not the newest is a change');
  renameSync(join(root, 'a-renamed.md'), join(root, 'a-notes.md'));
  assert.equal(await since(), 'unchanged');

  // Its folder cannot be read (here, gone): not known, though the artifact is still in the library.
  renameSync(root, `${root}-away`);
  assert.equal(await since(), 'unknown');
  renameSync(`${root}-away`, root);
  assert.equal(await since(), 'unchanged');

  // A checkpoint recorded while the folder cannot be read keeps no fingerprint: unknown once it can be read again.
  renameSync(root, `${root}-away`);
  const unread = await post<FolderResponse>('folders.update', { id: overview.id, checkpoint: { next: 'Open it later.', sources: [spec.id] } });
  assert.equal(unread.status, 200, JSON.stringify(unread.body));
  renameSync(`${root}-away`, root);
  assert.equal(await since(), 'unknown');
});
