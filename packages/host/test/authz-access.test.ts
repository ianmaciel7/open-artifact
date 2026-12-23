import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccessCache, currentRole, principalRef, privateOwnerLookup, type PrincipalRef } from '../src/core/authz/access.ts';
import { Catalog } from '../src/core/catalog/catalog.ts';
import { HostEvents } from '../src/core/events.ts';
import type { HostConfig } from '../src/core/types.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const KEYS = ['k'.repeat(40)];
const config: Pick<HostConfig, 'owners' | 'linkMaxRole' | 'publicAccess'> = { owners: ['root@example.com'], linkMaxRole: 'editor', publicAccess: true };

async function setup() {
  const driver = openSqlite(':memory:');
  const catalog = await Catalog.open(driver, { signingKeys: KEYS });
  const ada = await catalog.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true });
  const eve = await catalog.createUser({ name: 'Eve' });
  const cam = await catalog.createUser({ name: 'Cam', email: 'cam@example.com', emailVerified: true });
  const una = await catalog.createUser({ name: 'Una', email: 'una@example.com', emailVerified: false });
  const root = await catalog.createUser({ name: 'Root', email: 'root@example.com', emailVerified: true });
  const art = await catalog.createArtifact({ type: 'whiteboard', title: 'Retro', ownerUser: ada.id, generalAccess: 'link' });
  return { driver, catalog, ada, eve, cam, una, root, art };
}

test('currentRole loads the principal again and applies the role table', async () => {
  const { catalog, ada, eve, cam, una, root, art } = await setup();
  const now = new Date();
  const role = async (kind: 'user' | 'guest' | 'agent' | 'anonymous', id: string) => (await currentRole(catalog, config, art.id, { kind, id }, now))?.role ?? null;
  assert.equal(await role('user', ada.id), 'owner');
  assert.equal(await role('user', root.id), 'owner', 'a site owner by OA_OWNERS (verified email)');
  assert.equal(await role('user', eve.id), null);
  await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
  assert.equal(await role('user', eve.id), 'editor');
  await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'email', subject: 'cam@example.com', role: 'commenter', createdBy: ada.id });
  await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'email', subject: 'una@example.com', role: 'commenter', createdBy: ada.id });
  assert.equal(await role('user', cam.id), 'commenter');
  assert.equal(await role('user', una.id), null, 'an unverified email matches no grant');
  assert.equal(await role('user', 'usr_missing'), null);

  // A guest through a link, while general access lets links count.
  const { link } = await catalog.createLink(art.id, 'commenter');
  const { guest } = await catalog.joinGuest(link.id, 'Gus');
  assert.equal(await role('guest', guest.id), 'commenter');
  await catalog.setGeneralAccess(art.id, 'restricted');
  assert.equal(await role('guest', guest.id), null);
  assert.equal(await role('user', eve.id), 'editor', 'people added by name keep access');
  await catalog.setGeneralAccess(art.id, 'public');
  assert.equal(await role('anonymous', 'anonymous'), 'viewer');
  await catalog.setGeneralAccess(art.id, 'link');
  assert.equal(await role('anonymous', 'anonymous'), null);

  // An agent has its user's role while its token is not revoked.
  const { token } = await catalog.issueAgentToken({ userId: eve.id, label: 'Claude Code', scopes: [], accessTtlMs: 60_000 });
  const agent = await currentRole(catalog, config, art.id, { kind: 'agent', id: token.id }, now);
  assert.equal(agent?.role, 'editor');
  assert.equal(agent?.principal.kind, 'agent');
  await catalog.revokeAgentToken(token.id);
  assert.equal(await role('agent', token.id), null);

  // A disabled user has no access, even as owner.
  await catalog.disableUser(ada.id);
  assert.equal(await role('user', ada.id), null);
  assert.equal(await currentRole(catalog, config, 'art_0000000000aaaa', { kind: 'user', id: eve.id }, now), null, 'no such artifact');
});

test('group grants count when the host says which groups a user is in', async () => {
  const { catalog, ada, eve, art } = await setup();
  await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'group', subject: 'google:eng', role: 'viewer', createdBy: ada.id });
  assert.equal(await currentRole(catalog, config, art.id, { kind: 'user', id: eve.id }, new Date()), null);
  const access = await currentRole(catalog, config, art.id, { kind: 'user', id: eve.id }, new Date(), { groupsOf: async () => ['google:eng'] });
  assert.equal(access?.role, 'viewer');
});

test('principalRef names each kind as a page token does', () => {
  assert.deepEqual(principalRef({ kind: 'anonymous' }), { kind: 'anonymous', id: 'anonymous' });
  assert.deepEqual(principalRef({ kind: 'guest', id: 'gst_1', name: 'G', link: 'l', artifact: 'a' }), { kind: 'guest', id: 'gst_1' });
});

test('AccessCache follows grant changes made through any Catalog, without invalidate', async () => {
  const { driver, catalog, ada, eve, art } = await setup();
  // Another Catalog object over the same database: what the app layer's sharing routes use.
  const other = new Catalog(driver, { signingKeys: KEYS });
  const cache = new AccessCache(catalog, config);
  const eveRef = { kind: 'user' as const, id: eve.id };
  assert.equal(await cache.role(art.id, eveRef), null);
  await other.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
  assert.equal((await cache.role(art.id, eveRef))?.role, 'editor');
  await other.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: eve.id, role: 'viewer', createdBy: ada.id });
  assert.equal((await cache.role(art.id, eveRef))?.role, 'viewer');
  await other.removeGrant(art.id, 'user', eve.id);
  assert.equal(await cache.role(art.id, eveRef), null);
  // The answer carries the fresh row and the epoch.
  const owner = await cache.role(art.id, { kind: 'user', id: ada.id });
  assert.equal(owner?.role, 'owner');
  assert.equal(owner?.epoch, 1);
  await other.bumpSiteEpoch();
  assert.equal((await cache.role(art.id, { kind: 'user', id: ada.id }))?.epoch, 2);
  await other.trashArtifact(art.id);
  assert.equal((await cache.role(art.id, { kind: 'user', id: ada.id }))?.artifact.trashedAt !== null, true);
});

test('AccessCache keeps answers at most maxAgeMs, and no later than a grant expiry', async () => {
  const { catalog, ada, eve, art } = await setup();
  let clock = Date.now();
  const cache = new AccessCache(catalog, config, { now: () => new Date(clock), maxAgeMs: 5_000 });
  const eveRef = { kind: 'user' as const, id: eve.id };
  await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id, expiresAt: new Date(clock + 2_000).toISOString() });
  assert.equal((await cache.role(art.id, eveRef))?.role, 'editor');
  // A change that does not move grants_version (the user disabled) shows once the answer is too old.
  await catalog.disableUser(eve.id);
  assert.equal((await cache.role(art.id, eveRef))?.role, 'editor', 'kept');
  clock += 2_001;
  assert.equal(await cache.role(art.id, eveRef), null, 'the grant expired and the answer with it');
  cache.invalidate();
  assert.equal(await cache.role(art.id, eveRef), null);
});

test('privateOwnerLookup: the artifact\'s own owner, while no link or public access reaches it or a folder above it', async () => {
  const { catalog, ada, eve, root } = await setup();
  const now = new Date();
  const page = await catalog.createArtifact({ type: 'page', title: 'Notes', ownerUser: ada.id });
  assert.equal(page.generalAccess, 'restricted');
  let reads = 0;
  const owns = privateOwnerLookup({
    artifactFolderId: (id) => {
      reads++;
      return catalog.artifactFolderId(id);
    },
    folderChain: (id) => catalog.folderChain(id),
  });
  const accessOf = async (ref: PrincipalRef) => (await currentRole(catalog, config, page.id, ref, now))!;
  const asOwner = async (): Promise<boolean> => owns(await accessOf({ kind: 'user', id: ada.id }));

  assert.equal(await asOwner(), true, 'the owner of a restricted artifact at the top level');

  // The `owner` role is not enough: a site admin has it on every artifact, and is not this one's owner.
  const admin = await accessOf({ kind: 'user', id: root.id });
  assert.equal(admin.role, 'owner');
  assert.equal(await owns(admin), false);
  // Nor is the owner's agent token the owner.
  const { token } = await catalog.issueAgentToken({ userId: ada.id, label: 'Claude Code', scopes: [], accessTtlMs: 60_000 });
  const agent = await accessOf({ kind: 'agent', id: token.id });
  assert.equal(agent.role, 'owner');
  assert.equal(await owns(agent), false);

  // Someone added by name: not theirs, and the owner's answer does not change.
  await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
  const editor = await accessOf({ kind: 'user', id: eve.id });
  assert.equal(editor.role, 'editor');
  assert.equal(await owns(editor), false);
  assert.equal(await asOwner(), true, 'people added by name do not change it');

  // A link or public access to the artifact itself.
  for (const general of ['link', 'public'] as const) {
    await catalog.setGeneralAccess(page.id, general);
    assert.equal(await asOwner(), false, general);
  }
  await catalog.setGeneralAccess(page.id, 'restricted');
  assert.equal(await asOwner(), true, 'restricted again');

  // A folder above it, at any depth, that a link opens.
  const outer = await catalog.createFolder({ name: 'Outer', createdBy: ada.id });
  const inner = await catalog.createFolder({ name: 'Inner', parentId: outer.id, createdBy: ada.id });
  await catalog.moveArtifactToFolder(page.id, inner.id);
  assert.equal(await asOwner(), true, 'restricted folders change nothing');
  await catalog.setFolderGeneralAccess(outer.id, 'link');
  assert.equal(await asOwner(), false, 'the outer folder is shared by a link');
  await catalog.setFolderGeneralAccess(outer.id, 'restricted');
  assert.equal(await asOwner(), true);
  await catalog.setFolderGeneralAccess(inner.id, 'link');
  assert.equal(await asOwner(), false, 'the folder it is in is shared by a link');
  await catalog.moveArtifactToFolder(page.id, null);
  assert.equal(await asOwner(), true, 'moved out of it');

  // The folders are read once while who may open the artifact stays as it is.
  reads = 0;
  for (let i = 0; i < 3; i++) assert.equal(await asOwner(), true);
  assert.equal(reads, 0, 'answered from the read made after the move');
  await owns(await accessOf({ kind: 'user', id: eve.id }));
  assert.equal(reads, 0, 'nobody else\'s question reads the folders');

  // A read that fails answers no, and is made again the next time.
  let fails = true;
  const flaky = privateOwnerLookup({
    artifactFolderId: async (id) => {
      if (fails) throw new Error('the catalog is away');
      return catalog.artifactFolderId(id);
    },
    folderChain: (id) => catalog.folderChain(id),
  });
  assert.equal(await flaky(await accessOf({ kind: 'user', id: ada.id })), false);
  fails = false;
  assert.equal(await flaky(await accessOf({ kind: 'user', id: ada.id })), true);
});

test('HostEvents: typed listeners, unsubscribe, a throwing listener does not stop the rest', () => {
  const errors: string[] = [];
  const events = new HostEvents({ onError: (_error, name) => errors.push(name) });
  const seen: string[] = [];
  events.on('outbox', () => {
    throw new Error('boom');
  });
  const off = events.on('outbox', ({ userId }) => seen.push(userId));
  events.on('artifact-touched', ({ id, paths }) => seen.push(`${id}:${paths.join(',')}`));
  events.emit('outbox', { userId: 'usr_a' });
  events.emit('artifact-touched', { id: 'art_x', author: 'owner', paths: ['db/a'] });
  off();
  events.emit('outbox', { userId: 'usr_b' });
  assert.deepEqual(seen, ['usr_a', 'art_x:db/a']);
  assert.deepEqual(errors, ['outbox', 'outbox']);
  assert.equal(events.listenerCount('outbox'), 1);
  assert.equal(events.listenerCount('access-changed'), 0);
});
