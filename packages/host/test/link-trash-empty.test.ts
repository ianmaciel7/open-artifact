/**
 * The Link's `trash.empty` (what `open-artifacts trash empty` reaches on a site): `hello` says `features.trash`, the
 * same preview and plan as the Library's, only the token user's own trashed artifacts, and republishing an artifact
 * the person unpublished takes the same claim as a permanent deletion.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINK_API_PREFIX, LINK_ROUTES, type LinkHello, type TrashEmptyPreview, type TrashEmptyResult } from '@openartifactsai/protocol';
import { makeLinkHost } from './link-fixture.ts';

const url = (name: string): string => `${LINK_API_PREFIX}${name}`;

test('link trash.empty: a preview, then only the planned trashed artifacts of the token user', async (t) => {
  const host = await makeLinkHost();
  t.after(() => host.close());
  const { user: ada } = await host.person('Ada');
  const { user: bob } = await host.person('Bob');
  const token = await host.token(ada);
  const bobToken = await host.token(bob);
  const hello = (await (await host.fetch(url(LINK_ROUTES.hello), { token: token.access })).json()) as LinkHello;
  assert.equal(hello.features?.trash, 1);

  const live = await host.artifact(ada, { 'index.html': 'live' });
  const old = await host.artifact(ada, { 'index.html': 'old' });
  const bobs = await host.artifact(bob, { 'index.html': 'bob' });
  await host.catalog.trashArtifact(old.id);
  await host.catalog.trashArtifact(bobs.id);

  const post = (access: string, body: unknown) => host.fetch(url(LINK_ROUTES.trashEmpty), { method: 'POST', token: access, body });
  assert.equal((await host.fetch(url(LINK_ROUTES.trashEmpty), { method: 'POST', body: {} })).status, 401);
  const preview = (await (await post(token.access, {})).json()) as TrashEmptyPreview;
  assert.deepEqual(preview.items.map((i) => i.id), [old.id]);
  assert.equal(host.removed.length, 0);
  assert.equal((await post(bobToken.access, { plan: preview.plan, confirm: true })).status, 403, 'another person’s plan');
  assert.equal((await post(token.access, { plan: preview.plan })).status, 400, 'confirm: true is needed');

  const done = (await (await post(token.access, { plan: preview.plan, confirm: true })).json()) as TrashEmptyResult;
  assert.equal(done.purged, 1);
  assert.deepEqual(host.removed, [old.id]);
  assert.equal(await host.catalog.getArtifact(old.id), undefined);
  assert.ok(await host.catalog.getArtifact(live.id));
  assert.ok(await host.catalog.getArtifact(bobs.id));
});

test('republishing an unpublished artifact while it is claimed for deletion is a conflict; a restore during the replace is refused', async (t) => {
  const host = await makeLinkHost();
  t.after(() => host.close());
  const { user: ada } = await host.person('Ada');
  const token = await host.token(ada);
  const id = 'art_claimedrepub01';
  const zip = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
  const publish = () => host.fetch(`${url('import')}?id=${id}`, { method: 'POST', token: token.access, body: zip({ title: 'V', files: { 'index.html': 'v' } }), headers: { 'content-type': 'application/zip' } });
  assert.equal((await publish()).status, 201);
  await host.catalog.trashArtifact(id);
  // Another deletion holds it: the publish does not replace it under that deletion.
  const claim = await host.catalog.claimPurge(id);
  assert.ok(claim);
  assert.equal((await publish()).status, 409);
  assert.ok((await host.catalog.getArtifact(id))?.trashedAt);
  await assert.rejects(host.catalog.restoreArtifact(id), (error: { code?: string }) => error.code === 'conflict');
  // Given back for a retry (a failed deletion): the publish takes it over and replaces it.
  await host.catalog.retryPurge(id, claim!);
  assert.equal((await publish()).status, 201);
  const row = await host.catalog.getArtifact(id);
  assert.equal(row?.trashedAt, null);
  assert.equal(await host.catalog.purgeClaimOf(id), null, 'the new artifact carries no claim');
});
