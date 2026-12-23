/**
 * Empty trash (`trash.empty`, `trash-empty.ts`) and the claim every permanent deletion takes first: the preview and its
 * plan, deleting exactly the planned artifacts (never a live one, never one added or put back since, never another
 * person's), a result per artifact with partial failures, repeating a confirmation, and a restore that comes while an
 * artifact is being deleted (by Empty trash, "Delete forever" or the trash's timer) refused instead of lost. The
 * Worker runs this suite too (`packages/host-cloudflare/test/site.test.ts`).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TrashEmptyPreview, TrashEmptyResult } from '@openartifactsai/protocol';
import { purgeExpiredTrash } from '../src/core/catalog/catalog.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

/** A removal the test holds: `release()` lets the deletion of `id` go on. */
function heldRemoval(removed: string[], hold: { id?: string; fail?: Set<string> } = {}) {
  let release: () => void = () => undefined;
  let started: () => void = () => undefined;
  const gate = new Promise<void>((done) => (release = done));
  const reached = new Promise<void>((done) => (started = done));
  return {
    remove: async (id: string): Promise<void> => {
      if (hold.fail?.has(id)) throw new Error(`disk on fire: ${id}`);
      if (id === hold.id) {
        started();
        await gate;
      }
      removed.push(id);
    },
    reached,
    release: () => release(),
  };
}

const post = (app: TestApp, path: string, cookie: string, body: unknown) => app.fetch(`/api/open-artifacts.${path}`, { cookie, body });
const preview = async (app: TestApp, cookie: string): Promise<TrashEmptyPreview> => {
  const answer = await post(app, 'trash.empty', cookie, {});
  assert.equal(answer.status, 200, await answer.clone().text());
  return (await answer.json()) as TrashEmptyPreview;
};
const confirm = (app: TestApp, cookie: string, plan: string, extra: Record<string, unknown> = { confirm: true }) => post(app, 'trash.empty', cookie, { plan, ...extra });
const trash = async (app: TestApp, cookie: string, id: string): Promise<void> => {
  assert.equal((await post(app, 'artifacts.delete', cookie, { id })).status, 200);
};

test('Empty trash: a preview, then exactly the planned artifacts of the caller, each with its result', async () => {
  const removed: string[] = [];
  const removal = heldRemoval(removed);
  const app = await makeApp({ removeArtifact: removal.remove });
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const empty = await preview(app, ada.cookie);
    assert.equal(empty.count, 0);
    assert.equal(empty.plan, '');
    assert.equal(empty.dryRun, true);

    const live = await app.artifact(ada.user, { title: 'Live' });
    const one = await app.artifact(ada.user, { title: 'One' });
    const two = await app.artifact(ada.user, { title: 'Two' });
    const bobs = await app.artifact(bob.user, { title: 'Bob’s' });
    await trash(app, ada.cookie, one.id);
    await trash(app, ada.cookie, two.id);
    await trash(app, bob.cookie, bobs.id);

    const seen = await preview(app, ada.cookie);
    assert.equal(seen.count, 2);
    assert.deepEqual(seen.items.map((i) => i.id).sort(), [one.id, two.id].sort(), 'only her own trashed ones');
    assert.ok(seen.plan && seen.digest && seen.expiresAt);
    assert.equal((await preview(app, ada.cookie)).digest, seen.digest, 'the same trash, the same digest');
    assert.equal(removed.length, 0, 'a preview deletes nothing');

    // Refused: no confirmation, not a plan, another person's plan, a guest.
    assert.equal((await confirm(app, ada.cookie, seen.plan, {})).status, 400);
    assert.equal((await confirm(app, ada.cookie, 'not-a-plan')).status, 400);
    assert.equal((await confirm(app, bob.cookie, seen.plan)).status, 403);
    assert.equal((await app.fetch('/api/open-artifacts.trash.empty', { body: {} })).status, 401);
    assert.equal(removed.length, 0);

    // Added to the trash after the preview: not in the plan, so kept.
    const later = await app.artifact(ada.user, { title: 'Later' });
    await trash(app, ada.cookie, later.id);

    const answer = await confirm(app, ada.cookie, seen.plan);
    assert.equal(answer.status, 200);
    const done = (await answer.json()) as TrashEmptyResult;
    assert.equal(done.purged, 2);
    assert.equal(done.kept, 0);
    assert.equal(done.digest, seen.digest);
    assert.deepEqual(done.results.map((r) => r.status), ['purged', 'purged']);
    assert.deepEqual(removed.sort(), [one.id, two.id].sort());
    assert.equal(await app.catalog.getArtifact(one.id), undefined);
    assert.equal(await app.catalog.getArtifact(two.id), undefined);
    assert.ok(await app.catalog.getArtifact(live.id), 'never a live artifact');
    assert.ok(await app.catalog.getArtifact(later.id), 'never one added after the preview');
    assert.ok(await app.catalog.getArtifact(bobs.id), 'never another person’s');

    // Repeating the confirmation does nothing again, and counts nothing.
    const again = (await (await confirm(app, ada.cookie, seen.plan)).json()) as TrashEmptyResult;
    assert.equal(again.purged, 0);
    assert.deepEqual(again.results.map((r) => r.status), ['gone', 'gone']);
    assert.equal(removed.length, 2);

    const audit = await app.catalog.driver.all<{ action: string }>("SELECT action FROM audit WHERE action IN ('artifact.purge', 'trash.empty')");
    assert.deepEqual(audit.map((r) => r.action).sort(), ['artifact.purge', 'artifact.purge', 'trash.empty', 'trash.empty'], 'one entry per artifact deleted, one per confirmation');
  } finally {
    await app.close();
  }
});

test('Empty trash keeps what was restored or sent to the trash again since the preview, and says why', async () => {
  const removed: string[] = [];
  const app = await makeApp({ removeArtifact: heldRemoval(removed).remove });
  try {
    const ada = await app.person('Ada');
    const back = await app.artifact(ada.user, { title: 'Put back' });
    const again = await app.artifact(ada.user, { title: 'Trashed again' });
    const gone = await app.artifact(ada.user, { title: 'Goes' });
    for (const a of [back, again, gone]) await trash(app, ada.cookie, a.id);
    const seen = await preview(app, ada.cookie);
    assert.equal((await post(app, 'artifacts.restore', ada.cookie, { id: back.id })).status, 200);
    assert.equal((await post(app, 'artifacts.restore', ada.cookie, { id: again.id })).status, 200);
    await trash(app, ada.cookie, again.id);

    const done = (await (await confirm(app, ada.cookie, seen.plan)).json()) as TrashEmptyResult;
    const byId = new Map(done.results.map((r) => [r.id, r.status]));
    assert.equal(byId.get(back.id), 'conflict');
    assert.equal(byId.get(again.id), 'conflict', 'a new trip to the trash is not the one previewed');
    assert.equal(byId.get(gone.id), 'purged');
    assert.equal(done.purged, 1);
    assert.equal(done.kept, 2);
    assert.deepEqual(removed, [gone.id]);
    assert.equal((await app.catalog.getArtifact(back.id))?.trashedAt, null);
    assert.ok((await app.catalog.getArtifact(again.id))?.trashedAt);
  } finally {
    await app.close();
  }
});

test('a restore while Empty trash deletes the artifact is refused (409), never lost, and no restore event is sent', async () => {
  const removed: string[] = [];
  let removal = heldRemoval(removed);
  const app = await makeApp({ removeArtifact: (id) => removal.remove(id) });
  try {
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user, { title: 'Board' });
    await trash(app, ada.cookie, board.id);
    removal = heldRemoval(removed, { id: board.id });
    const seen = await preview(app, ada.cookie);
    const emptying = confirm(app, ada.cookie, seen.plan);
    await removal.reached;
    const restore = await post(app, 'artifacts.restore', ada.cookie, { id: board.id });
    assert.equal(restore.status, 409, 'claimed: its files may already be going');
    assert.ok((await app.catalog.getArtifact(board.id))?.trashedAt, 'still in the trash');
    removal.release();
    const done = (await (await emptying).json()) as TrashEmptyResult;
    assert.deepEqual(done.results.map((r) => r.status), ['purged']);
    assert.equal(await app.catalog.getArtifact(board.id), undefined);
    const restores = await app.catalog.driver.all("SELECT id FROM audit WHERE action = 'artifact.restore'");
    assert.equal(restores.length, 0, 'the refused restore is not audited');
  } finally {
    await app.close();
  }
});

test('"Delete forever" takes the same claim: a restore during it is refused, one before it keeps the artifact', async () => {
  const removed: string[] = [];
  let removal = heldRemoval(removed);
  const app = await makeApp({ removeArtifact: (id) => removal.remove(id) });
  try {
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user, { title: 'Board' });
    await trash(app, ada.cookie, board.id);
    removal = heldRemoval(removed, { id: board.id });
    const purging = post(app, 'artifacts.purge', ada.cookie, { id: board.id });
    await removal.reached;
    assert.equal((await post(app, 'artifacts.restore', ada.cookie, { id: board.id })).status, 409);
    removal.release();
    assert.equal((await purging).status, 200);
    assert.equal(await app.catalog.getArtifact(board.id), undefined);
    // Restoring what is not in the trash says so, and changes nothing.
    const live = await app.artifact(ada.user, { title: 'Live' });
    assert.equal((await post(app, 'artifacts.restore', ada.cookie, { id: live.id })).status, 409);
  } finally {
    await app.close();
  }
});

test('partial failure: the others go, the failed one stays in the trash (no restore, as its files may be partly gone), a retry finishes it', async () => {
  const removed: string[] = [];
  const fail = new Set<string>();
  const app = await makeApp({ removeArtifact: heldRemoval(removed, { fail }).remove });
  try {
    const ada = await app.person('Ada');
    const ok = await app.artifact(ada.user, { title: 'Fine' });
    const bad = await app.artifact(ada.user, { title: 'Stuck' });
    await trash(app, ada.cookie, ok.id);
    await trash(app, ada.cookie, bad.id);
    fail.add(bad.id);
    const done = (await (await confirm(app, ada.cookie, (await preview(app, ada.cookie)).plan)).json()) as TrashEmptyResult;
    const byId = new Map(done.results.map((r) => [r.id, r]));
    assert.equal(byId.get(ok.id)?.status, 'purged');
    assert.equal(byId.get(bad.id)?.status, 'failed');
    assert.match(byId.get(bad.id)?.message ?? '', /disk on fire/);
    assert.equal(done.failed, 1);
    assert.ok((await app.catalog.getArtifact(bad.id))?.trashedAt);
    assert.equal((await post(app, 'artifacts.restore', ada.cookie, { id: bad.id })).status, 409);

    fail.clear();
    const retry = (await (await confirm(app, ada.cookie, (await preview(app, ada.cookie)).plan)).json()) as TrashEmptyResult;
    assert.deepEqual(retry.results.map((r) => [r.id, r.status]), [[bad.id, 'purged']], 'a failed claim is taken over at once');
    assert.equal(await app.catalog.getArtifact(bad.id), undefined);
  } finally {
    await app.close();
  }
});

test('the trash timer: a restore before its claim keeps the artifact and is not counted; one during it is refused', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const kept = await app.artifact(ada.user, { title: 'Put back in time' });
    const held = await app.artifact(ada.user, { title: 'Held' });
    for (const a of [kept, held]) {
      await app.catalog.trashArtifact(a.id);
      await app.catalog.driver.run('UPDATE artifacts SET trashed_at = ? WHERE id = ?', ['2026-01-01T00:00:00.000Z', a.id]);
    }
    const removed: string[] = [];
    const listTrashedBefore = app.catalog.listTrashedBefore.bind(app.catalog);
    // The list is read, then the person restores one before the timer reaches it.
    app.catalog.listTrashedBefore = async (cutoff, limit) => {
      const rows = await listTrashedBefore(cutoff, limit);
      await app.catalog.restoreArtifact(kept.id);
      return rows;
    };
    const removal = heldRemoval(removed, { id: held.id });
    const purged: string[] = [];
    const run = purgeExpiredTrash(app.catalog, removal.remove, { days: 30, now: new Date('2026-03-01T00:00:00.000Z'), onPurged: (a) => purged.push(a.id) });
    await removal.reached;
    await assert.rejects(app.catalog.restoreArtifact(held.id), (error: { code?: string }) => error.code === 'conflict');
    removal.release();
    assert.equal(await run, 1, 'only what it deleted is counted');
    assert.deepEqual(purged, [held.id]);
    assert.deepEqual(removed, [held.id]);
    assert.equal((await app.catalog.getArtifact(kept.id))?.trashedAt, null, 'the restored one is kept');
    assert.equal(await app.catalog.getArtifact(held.id), undefined);
  } finally {
    await app.close();
  }
});

test('a host that cannot delete for good answers 501 to a confirmation, and its preview still deletes nothing', async (t) => {
  const app = await makeApp();
  try {
    // The Worker always deletes for good (its rooms do): only the Node fixture can leave it out.
    if ('site' in app) return t.skip('the Worker always deletes for good');
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user, { title: 'Board' });
    await trash(app, ada.cookie, board.id);
    const seen = await preview(app, ada.cookie);
    assert.equal(seen.count, 1);
    assert.equal((await confirm(app, ada.cookie, seen.plan)).status, 501);
    assert.ok(await app.catalog.getArtifact(board.id));
  } finally {
    await app.close();
  }
});

test('an expired plan is refused (409): preview again', async () => {
  const removed: string[] = [];
  const app = await makeApp({ removeArtifact: heldRemoval(removed).remove });
  try {
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user, { title: 'Board' });
    await trash(app, ada.cookie, board.id);
    const seen = await preview(app, ada.cookie);
    const body = JSON.parse(Buffer.from(seen.plan, 'base64url').toString('utf8')) as { at: string };
    body.at = '2020-01-01T00:00:00.000Z';
    const stale = Buffer.from(JSON.stringify(body)).toString('base64url');
    assert.equal((await confirm(app, ada.cookie, stale)).status, 409);
    assert.equal(removed.length, 0);
  } finally {
    await app.close();
  }
});
