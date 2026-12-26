import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { OpenArtifactsError } from '@openartifactsai/protocol';
import { AGENT_REFRESH_REPLAY_MS, Catalog, newArtifactId, normalizeUserCode } from '../src/core/catalog/catalog.ts';
import { MIGRATIONS, migrate } from '../src/core/catalog/schema.ts';
import { sha256Hex } from '../src/core/crypto.ts';
import { McpStore } from '../src/core/mcp/store.ts';
import { openSqlite, type SqliteDriver } from '../src/node/sqlite.ts';

const KEYS = ['k'.repeat(32)];
let dir: string;
let driver: SqliteDriver;
let catalog: Catalog;
let clock = new Date('2026-01-01T00:00:00.000Z');
const advance = (ms: number): void => {
  clock = new Date(clock.getTime() + ms);
};
const HOUR = 3600_000;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'open-artifacts-host-catalog-'));
  driver = openSqlite(join(dir, 'catalog.db'));
  catalog = await Catalog.open(driver, { signingKeys: KEYS, now: () => clock });
});

after(async () => {
  driver.close();
  await rm(dir, { recursive: true, force: true });
});

async function owner(name = 'Owner'): Promise<string> {
  return (await catalog.createUser({ name, email: `${name.toLowerCase()}-${Math.random().toString(36).slice(2)}@example.com`, emailVerified: true })).id;
}

test('migrations are idempotent and recorded', async () => {
  assert.deepEqual(await migrate(driver), []);
  assert.deepEqual(await migrate(driver), []);
  const rows = await driver.all<{ version: number }>('SELECT version FROM schema_migrations');
  assert.deepEqual(rows.map((r) => r.version), MIGRATIONS.map((m) => m.version));
  const mode = await driver.get<{ journal_mode: string }>('PRAGMA journal_mode');
  assert.equal(mode?.journal_mode, 'wal');
});

test("the upkeep's list of trashed artifacts reads the partial index, not the whole table", async () => {
  const plan = await driver.all<{ detail: string }>('EXPLAIN QUERY PLAN SELECT * FROM artifacts WHERE trashed_at IS NOT NULL AND trashed_at < ? ORDER BY trashed_at, id LIMIT ?', ['2026-01-01T00:00:00.000Z', 100]);
  const details = plan.map((row) => row.detail).join('\n');
  assert.match(details, /USING INDEX artifacts_trashed/, details);
  assert.doesNotMatch(details, /TEMP B-TREE/, details);
});

test('a failing batch rolls back every statement', async () => {
  await assert.rejects(driver.batch([{ sql: "INSERT INTO site (key, value) VALUES ('rb', '1')" }, { sql: 'INSERT INTO no_such_table VALUES (1)' }]));
  assert.equal(await catalog.getSite('rb'), undefined);
});

test('users: create, find, list, update, site role, disable', async () => {
  const ada = await catalog.createUser({ name: 'Ada', email: 'Ada@Example.com', emailVerified: true });
  assert.match(ada.id, /^usr_/);
  assert.equal(ada.email, 'ada@example.com');
  assert.equal(ada.siteRole, 'member');
  assert.deepEqual(await catalog.getUser(ada.id), ada);
  assert.equal((await catalog.findUserByEmail('ADA@example.com'))?.id, ada.id);
  assert.ok((await catalog.listUsers()).some((u) => u.id === ada.id));
  assert.equal((await catalog.updateUser(ada.id, { name: 'Ada L.', avatar: 'https://x/a.png' }))?.name, 'Ada L.');
  assert.equal(await catalog.setSiteRole(ada.id, 'admin'), true);
  assert.equal((await catalog.getUser(ada.id))?.siteRole, 'admin');
  await assert.rejects(catalog.createUser({ name: 'Dup', email: 'ada@example.com' }), 'emails are unique');

  const { token } = await catalog.createSession({ userId: ada.id, ttlMs: HOUR });
  const agent = await catalog.issueAgentToken({ userId: ada.id, label: 'CC', scopes: ['artifacts'], accessTtlMs: HOUR });
  await catalog.disableUser(ada.id);
  assert.ok((await catalog.getUser(ada.id))?.disabledAt);
  assert.equal(await catalog.findSession(token), undefined);
  assert.equal(await catalog.findAgentTokenByAccess(agent.accessToken), undefined);
});

test('identities link and find', async () => {
  const id = await owner('Ident');
  const linked = await catalog.linkIdentity('oidc:google', 'sub-1', id);
  assert.deepEqual(linked, { provider: 'oidc:google', subject: 'sub-1', userId: id, createdAt: clock.toISOString() });
  assert.deepEqual(await catalog.findIdentity('oidc:google', 'sub-1'), linked);
  assert.equal(await catalog.findIdentity('github', 'sub-1'), undefined);
  assert.equal((await catalog.listIdentities(id)).length, 1);
});

test('sessions: create, find valid, touch, expire, revoke', async () => {
  const id = await owner('Sess');
  const { token, session } = await catalog.createSession({ userId: id, ttlMs: HOUR, userAgent: 'test' });
  assert.equal(session.idHash, await sha256Hex(token));
  assert.equal((await catalog.findSession(token))?.userId, id);
  assert.equal(await catalog.findSession('wrong'), undefined);
  advance(HOUR / 2);
  await catalog.touchSession(session.idHash, HOUR);
  advance(HOUR * 0.9);
  assert.ok(await catalog.findSession(token), 'rolling expiry kept it alive');
  advance(HOUR);
  assert.equal(await catalog.findSession(token), undefined, 'expired');
  assert.equal(await catalog.purgeExpiredSessions() >= 1, true);

  const a = await catalog.createSession({ userId: id, ttlMs: HOUR });
  const b = await catalog.createSession({ userId: id, ttlMs: HOUR });
  assert.equal((await catalog.listSessions(id)).length, 2);
  assert.equal(await catalog.revokeSession(a.session.idHash), true);
  assert.equal(await catalog.findSession(a.token), undefined);
  assert.ok(await catalog.findSession(b.token));
  assert.equal(await catalog.revokeUserSessions(id), 1);
  assert.equal(await catalog.findSession(b.token), undefined);
});

test('artifacts: create, get, list owned and shared, touch, trash and restore, access, settings', async () => {
  const me = await owner('Me');
  const other = await owner('Other');
  const mine = await catalog.createArtifact({ type: 'design', title: 'Mine', ownerUser: me });
  assert.match(mine.id, /^art_[0-9a-z]{25}$/);
  assert.equal(mine.generalAccess, 'restricted');
  assert.equal(mine.grantsVersion, 1);
  assert.deepEqual(mine.settings, { viewersCanExport: true, editorsCanAskAgent: false });
  await assert.rejects(catalog.createArtifact({ id: 'bad', type: 'design', title: 'x', ownerUser: me }), (e: unknown) => e instanceof OpenArtifactsError && e.code === 'invalid_argument');

  const theirs = await catalog.createArtifact({ type: 'slides', title: 'Theirs', ownerUser: other });
  const hidden = await catalog.createArtifact({ type: 'slides', title: 'Hidden', ownerUser: other });
  const viaDomain = await catalog.createArtifact({ type: 'docs', title: 'Domain', ownerUser: other });
  await catalog.upsertGrant({ artifactId: theirs.id, subjectKind: 'user', subject: me, role: 'editor', createdBy: other });
  await catalog.upsertGrant({ artifactId: viaDomain.id, subjectKind: 'domain', subject: 'Example.com', role: 'viewer', createdBy: other });
  const meUser = (await catalog.getUser(me))!;

  advance(1000);
  await catalog.touchArtifact(theirs.id, { title: 'Theirs, renamed' });
  const listed = await catalog.listArtifactsFor({ id: me, email: meUser.email, emailVerified: true });
  assert.deepEqual(listed.map((a) => a.title).sort(), ['Domain', 'Mine', 'Theirs, renamed'], 'owned, user grant, domain grant');
  assert.ok(!listed.some((a) => a.id === hidden.id));
  assert.equal(listed[0]!.id, theirs.id, 'most recently updated first');
  const unverified = await catalog.listArtifactsFor({ id: me, email: meUser.email, emailVerified: false });
  assert.ok(!unverified.some((a) => a.id === viaDomain.id), 'domain needs a verified email');

  assert.equal(await catalog.trashArtifact(mine.id), true);
  assert.equal(await catalog.trashArtifact(mine.id), false, 'already trashed');
  assert.ok(!(await catalog.listArtifactsFor({ id: me })).some((a) => a.id === mine.id));
  assert.deepEqual((await catalog.listArtifactsFor({ id: me }, { trashed: true })).map((a) => a.id), [mine.id]);
  assert.equal(await catalog.restoreArtifact(mine.id), true);
  assert.equal((await catalog.getArtifact(mine.id))?.trashedAt, null);

  assert.equal((await catalog.setGeneralAccess(mine.id, 'public'))?.generalAccess, 'public');
  assert.deepEqual((await catalog.setArtifactSettings(mine.id, { editorsCanAskAgent: true }))?.settings, { viewersCanExport: true, editorsCanAskAgent: true });
  assert.equal(await catalog.setArtifactOwner(mine.id, other), true);
  assert.equal((await catalog.getArtifact(mine.id))?.ownerUser, other);

  await catalog.deleteArtifact(hidden.id);
  assert.equal(await catalog.getArtifact(hidden.id), undefined);
});

test('grants_version rises with every change to who may access, and only then', async () => {
  const me = await owner('Ver');
  const art = await catalog.createArtifact({ type: 'design', title: 'V', ownerUser: me });
  const version = async (): Promise<number> => (await catalog.getArtifact(art.id))!.grantsVersion;
  let v = await version();
  const expectBump = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
    await fn();
    const next = await version();
    assert.equal(next, v + 1, what);
    v = next;
  };
  const expectSame = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
    await fn();
    assert.equal(await version(), v, what);
  };
  await expectBump('upsert grant', () => catalog.upsertGrant({ artifactId: art.id, subjectKind: 'email', subject: 'X@Y.com', role: 'viewer', createdBy: me }));
  await expectBump('change grant', () => catalog.upsertGrant({ artifactId: art.id, subjectKind: 'email', subject: 'x@y.com', role: 'editor', createdBy: me }));
  assert.deepEqual((await catalog.listGrants(art.id)).map((g) => [g.subject, g.role]), [['x@y.com', 'editor']]);
  await expectBump('remove grant', () => catalog.removeGrant(art.id, 'email', 'X@y.com'));
  assert.deepEqual(await catalog.listGrants(art.id), []);
  await expectBump('general access', () => catalog.setGeneralAccess(art.id, 'link'));
  const { link } = await (async () => {
    let out!: Awaited<ReturnType<Catalog['createLink']>>;
    await expectBump('create link', async () => (out = await catalog.createLink(art.id, 'editor')));
    return out;
  })();
  await expectBump('disable link', () => catalog.setLinkEnabled(link.id, false));
  await expectBump('reset link', () => catalog.resetLink(link.id));
  const { guest } = await catalog.joinGuest(link.id, 'G');
  assert.equal(await version(), v, 'joining does not change who may access');
  await expectBump('guest role', () => catalog.setGuestRole(guest.id, 'viewer'));
  await expectBump('remove guest', () => catalog.removeGuest(guest.id));
  await expectBump('trash', () => catalog.trashArtifact(art.id));
  await expectBump('restore', () => catalog.restoreArtifact(art.id));
  await expectBump('owner', () => catalog.setArtifactOwner(art.id, me));
  await expectBump('explicit bump', () => catalog.bumpGrantsVersion(art.id));
  await expectSame('settings', () => catalog.setArtifactSettings(art.id, { viewersCanExport: false }));
  await expectSame('touch', () => catalog.touchArtifact(art.id, { title: 'New' }));
});

test('grants matching a user, expiry respected', async () => {
  const me = (await catalog.createUser({ name: 'Match', email: 'match@team.org', emailVerified: true })).id;
  const other = await owner('Granter');
  const a = await catalog.createArtifact({ type: 'design', title: 'A', ownerUser: other });
  const b = await catalog.createArtifact({ type: 'design', title: 'B', ownerUser: other });
  const c = await catalog.createArtifact({ type: 'design', title: 'C', ownerUser: other });
  await catalog.upsertGrant({ artifactId: a.id, subjectKind: 'group', subject: 'oidc:okta:design', role: 'commenter', createdBy: other });
  await catalog.upsertGrant({ artifactId: b.id, subjectKind: 'email', subject: 'match@team.org', role: 'viewer', createdBy: other, expiresAt: new Date(clock.getTime() + HOUR).toISOString() });
  await catalog.upsertGrant({ artifactId: c.id, subjectKind: 'domain', subject: 'team.org', role: 'viewer', createdBy: other });
  const who = { id: me, email: 'match@team.org', emailVerified: true, groups: ['oidc:okta:design'] };
  assert.deepEqual((await catalog.grantsMatching(who)).map((g) => g.artifactId).sort(), [a.id, b.id, c.id].sort());
  advance(2 * HOUR);
  assert.deepEqual((await catalog.grantsMatching(who)).map((g) => g.artifactId).sort(), [a.id, c.id].sort(), 'the expired email grant is gone');
  assert.deepEqual((await catalog.grantsMatching({ id: me })).map((g) => g.artifactId), []);
});

test('links: one per role, token once, find by token, enable, reset drops guests, read back the token', async () => {
  const me = await owner('Links');
  const art = await catalog.createArtifact({ type: 'design', title: 'L', ownerUser: me });
  const { link, token } = await catalog.createLink(art.id, 'commenter');
  assert.match(link.id, /^lnk_/);
  assert.equal(link.enabled, true);
  await assert.rejects(catalog.createLink(art.id, 'commenter'), (e: unknown) => e instanceof OpenArtifactsError && e.code === 'conflict');
  assert.equal((await catalog.findLinkByToken(token))?.id, link.id);
  assert.equal(await catalog.findLinkByToken('nope'), undefined);
  assert.equal(await catalog.linkToken(link.id), token);
  assert.equal((await catalog.setLinkEnabled(link.id, false))?.enabled, false);
  assert.equal((await catalog.findLinkByToken(token))?.enabled, false, 'found even when off (the caller decides)');

  const { guest, secret } = await catalog.joinGuest(link.id, 'Guest');
  assert.equal((await catalog.findGuestBySecret(secret))?.id, guest.id);
  const reset = await catalog.resetLink(link.id);
  assert.ok(reset);
  assert.notEqual(reset.token, token);
  assert.equal(reset.link.id, link.id, 'same link, new token');
  assert.equal(await catalog.findLinkByToken(token), undefined, 'old token dead');
  assert.equal((await catalog.findLinkByToken(reset.token))?.id, link.id);
  assert.equal(await catalog.linkToken(link.id), reset.token);
  assert.equal(await catalog.findGuestBySecret(secret), undefined, 'guests of the old token are gone');
  assert.deepEqual(await catalog.listGuests(art.id), []);

  // A rotated key list still reads the token; a foreign one does not.
  assert.equal(await new Catalog(driver, { signingKeys: ['n'.repeat(32), ...KEYS] }).linkToken(link.id), reset.token);
  assert.equal(await new Catalog(driver, { signingKeys: ['n'.repeat(32)] }).linkToken(link.id), null);
  assert.equal((await catalog.listLinks(art.id)).length, 1);
});

test('guests: join, find, seen, set role moves links, remove', async () => {
  const me = await owner('Guests');
  const art = await catalog.createArtifact({ type: 'design', title: 'G', ownerUser: me });
  const editor = await catalog.createLink(art.id, 'editor');
  await assert.rejects(catalog.joinGuest('lnk_missing', 'x'), (e: unknown) => e instanceof OpenArtifactsError && e.code === 'not_found');
  const { guest, secret } = await catalog.joinGuest(editor.link.id, 'Bo');
  assert.equal(guest.artifactId, art.id);
  assert.equal(guest.seenAt, null);
  await catalog.seeGuest(guest.id);
  assert.equal((await catalog.getGuest(guest.id))?.seenAt, clock.toISOString());

  const moved = await catalog.setGuestRole(guest.id, 'viewer');
  const viewerLink = (await catalog.listLinks(art.id)).find((l) => l.role === 'viewer');
  assert.ok(viewerLink, 'the viewer link was created');
  assert.equal(viewerLink.enabled, false, 'created off');
  assert.equal(moved?.linkId, viewerLink.id);
  assert.equal((await catalog.findGuestBySecret(secret))?.linkId, viewerLink.id, 'the secret still works');
  assert.equal((await catalog.setGuestRole(guest.id, 'editor'))?.linkId, editor.link.id, 'back to the existing editor link');
  assert.equal(await catalog.removeGuest(guest.id), true);
  assert.equal(await catalog.removeGuest(guest.id), false);
  assert.equal(await catalog.findGuestBySecret(secret), undefined);
});

test('agent tokens: issue, find, expire, rotate once, revoke, list', async () => {
  const me = await owner('Agent');
  const issued = await catalog.issueAgentToken({ userId: me, label: 'Claude Code', harness: 'claude-code', scopes: ['artifacts', 'link'], accessTtlMs: HOUR });
  assert.match(issued.accessToken, /^oa_at_/);
  assert.match(issued.refreshToken, /^oa_rt_/);
  assert.deepEqual(issued.token.scopes, ['artifacts', 'link']);
  assert.equal((await catalog.findAgentTokenByAccess(issued.accessToken))?.id, issued.token.id);
  assert.equal(await catalog.findAgentTokenByAccess(issued.refreshToken), undefined);
  assert.equal((await catalog.findAgentTokenByRefresh(issued.refreshToken))?.id, issued.token.id);
  await catalog.markAgentTokenUsed(issued.token.id);
  assert.equal((await catalog.getAgentToken(issued.token.id))?.usedAt, clock.toISOString());

  advance(2 * HOUR);
  assert.equal(await catalog.findAgentTokenByAccess(issued.accessToken), undefined, 'access expired');
  const rotated = await catalog.rotateAgentToken(issued.refreshToken, HOUR);
  assert.ok(rotated);
  assert.equal(rotated.token.id, issued.token.id);
  assert.equal((await catalog.findAgentTokenByAccess(rotated.accessToken))?.id, issued.token.id);
  assert.equal(await catalog.rotateAgentToken(issued.refreshToken, HOUR), undefined, 'a refresh token works once');
  assert.equal(await catalog.findAgentTokenByRefresh(issued.refreshToken), undefined);

  assert.equal(await catalog.revokeAgentToken(issued.token.id), true);
  assert.equal(await catalog.findAgentTokenByAccess(rotated.accessToken), undefined);
  assert.equal(await catalog.rotateAgentToken(rotated.refreshToken, HOUR), undefined);
  const list = await catalog.listAgentTokens(me);
  assert.equal(list.length, 1);
  assert.ok(list[0]!.revokedAt);
});

test('agent tokens: the refresh token just replaced gives the same tokens for a minute', async () => {
  const me = await owner('Replay');
  const issued = await catalog.issueAgentToken({ userId: me, label: 'laptop', harness: null, scopes: ['link'], accessTtlMs: HOUR });
  assert.equal(await catalog.replayAgentTokenRotation(issued.refreshToken), undefined, 'nothing to give before a rotation');
  const rotated = await catalog.rotateAgentToken(issued.refreshToken, HOUR);
  assert.ok(rotated);
  advance(AGENT_REFRESH_REPLAY_MS - 1);
  const again = await catalog.replayAgentTokenRotation(issued.refreshToken);
  assert.equal(again?.refreshToken, rotated.refreshToken);
  assert.equal(again?.accessToken, rotated.accessToken);
  assert.equal(again?.token.id, issued.token.id);
  assert.equal(await catalog.replayAgentTokenRotation(rotated.refreshToken), undefined, 'only the replaced one');
  advance(1);
  assert.equal(await catalog.replayAgentTokenRotation(issued.refreshToken), undefined, 'the minute is over');

  // Refreshed again: the token before is spent even inside the minute.
  const next = await catalog.rotateAgentToken(rotated.refreshToken, HOUR);
  assert.ok(next);
  assert.equal(await catalog.replayAgentTokenRotation(issued.refreshToken), undefined);
  assert.equal((await catalog.replayAgentTokenRotation(rotated.refreshToken))?.refreshToken, next.refreshToken);
  // A new first key keeps the old one after it: the rotation made with the old one is still given.
  const newKey = await Catalog.open(driver, { signingKeys: ['n'.repeat(40), ...KEYS], now: () => clock });
  assert.equal((await newKey.replayAgentTokenRotation(rotated.refreshToken))?.refreshToken, next.refreshToken);
  // Without the key it was made with, nothing is given.
  const otherKeys = await Catalog.open(driver, { signingKeys: ['n'.repeat(40)], now: () => clock });
  assert.equal(await otherKeys.replayAgentTokenRotation(rotated.refreshToken), undefined);
  await catalog.revokeAgentToken(issued.token.id);
  assert.equal(await catalog.replayAgentTokenRotation(rotated.refreshToken), undefined, 'revoked');
});

test('device codes: create, find, poll, approve, consume once, deny, expire', async () => {
  const me = await owner('Device');
  const started = await catalog.createDeviceCode({ client: { name: 'open-artifacts', version: '0.12.3' }, ttlMs: 10 * 60_000, interval: 5 });
  assert.match(started.userCode, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  assert.equal(started.record.status, 'pending');
  assert.equal(normalizeUserCode(started.userCode.toLowerCase().replace('-', ' ')), started.userCode);
  assert.equal(normalizeUserCode('AAAA-AAAA'), null);
  assert.equal((await catalog.findDeviceCodeByUserCode(started.userCode.toLowerCase()))?.deviceCodeHash, started.record.deviceCodeHash);
  assert.equal((await catalog.findDeviceCodeByDeviceCode(started.deviceCode))?.userCode, started.userCode);

  assert.equal((await catalog.recordDevicePoll(started.deviceCode))?.lastPolledAt, null);
  assert.equal((await catalog.recordDevicePoll(started.deviceCode))?.lastPolledAt, clock.toISOString());
  assert.equal(await catalog.consumeDeviceCode(started.deviceCode), undefined, 'not approved yet');
  assert.equal(await catalog.approveDeviceCode(started.userCode, me), true);
  assert.equal(await catalog.denyDeviceCode(started.userCode), false, 'already decided');
  const consumed = await catalog.consumeDeviceCode(started.deviceCode);
  assert.equal(consumed?.status, 'consumed');
  assert.equal(consumed?.userId, me);
  assert.equal(await catalog.consumeDeviceCode(started.deviceCode), undefined, 'once');

  const denied = await catalog.createDeviceCode({ client: { name: 'x' }, ttlMs: 60_000, interval: 5 });
  assert.equal(await catalog.denyDeviceCode(denied.userCode), true);
  assert.equal((await catalog.findDeviceCodeByDeviceCode(denied.deviceCode))?.status, 'denied');

  const late = await catalog.createDeviceCode({ client: { name: 'x' }, ttlMs: 60_000, interval: 5 });
  advance(2 * 60_000);
  assert.equal(await catalog.approveDeviceCode(late.userCode, me), false, 'expired');
  assert.equal(await catalog.findDeviceCodeByUserCode(late.userCode), undefined);
  assert.ok((await catalog.expireDeviceCodes()) >= 2);
  assert.equal(await catalog.findDeviceCodeByDeviceCode(late.deviceCode), undefined);
});

test('OAuth clients and codes: create, find, consume once, expiry', async () => {
  const me = await owner('OAuth');
  const client = await catalog.createOAuthClient({ name: 'claude.ai', redirectUris: ['https://claude.ai/cb'], metadataUrl: 'https://claude.ai/meta.json' });
  assert.deepEqual(await catalog.getOAuthClient(client.id), client);
  assert.deepEqual(client.redirectUris, ['https://claude.ai/cb']);
  const { code, record } = await catalog.createOAuthCode({ clientId: client.id, userId: me, redirectUri: 'https://claude.ai/cb', codeChallenge: 'abc', scopes: ['mcp'], ttlMs: 60_000 });
  assert.equal(record.usedAt, null);
  const used = await catalog.consumeOAuthCode(code);
  assert.equal(used?.userId, me);
  assert.deepEqual(used?.scopes, ['mcp']);
  assert.equal(await catalog.consumeOAuthCode(code), undefined, 'once');
  const late = await catalog.createOAuthCode({ clientId: client.id, userId: me, redirectUri: 'https://claude.ai/cb', codeChallenge: 'abc', scopes: [], ttlMs: 60_000 });
  advance(2 * 60_000);
  assert.equal(await catalog.consumeOAuthCode(late.code), undefined, 'expired');
});

test('outbox: append, list after a cursor, deliver, ack', async () => {
  const me = await owner('Outbox');
  const other = await owner('Else');
  const art = newArtifactId(clock);
  const first = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { threads: [1] } });
  const second = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'files', payload: { paths: ['a'] } });
  await catalog.appendOutbox({ artifactId: art, toUser: other, kind: 'wake', payload: null });
  assert.ok(second.id > first.id);
  assert.deepEqual((await catalog.listOutbox(me)).map((e) => e.id), [first.id, second.id]);
  assert.deepEqual((await catalog.listOutbox(me, first.id)).map((e) => e.kind), ['files']);
  assert.deepEqual((await catalog.listOutbox(me))[0]!.payload, { threads: [1] });
  await catalog.markOutboxDelivered([first.id]);
  assert.ok((await catalog.listOutbox(me))[0]!.deliveredAt, 'delivered stays listed until acked');
  assert.equal(await catalog.ackOutbox(other, [first.id]), 0, 'only the recipient acks');
  assert.equal(await catalog.ackOutbox(me, [first.id, second.id]), 2);
  assert.deepEqual(await catalog.listOutbox(me), []);
  assert.equal(await catalog.ackOutbox(me, []), 0);
});

// 2026-11-28: deleting an artifact deleted its outbox rows and the next id came from MAX(id) again, at or below the
// cursor a Link had saved, so the message was never sent.
test('outbox: ids keep increasing after an artifact and its rows are deleted', async () => {
  const me = await owner('Purge');
  const gone = newArtifactId(clock);
  const first = await catalog.appendOutbox({ artifactId: gone, toUser: me, kind: 'files', payload: { paths: ['x'] } });
  await catalog.ackOutbox(me, [first.id]);
  const cursor = first.id;
  await catalog.deleteArtifact(gone);
  const second = await catalog.appendOutbox({ artifactId: newArtifactId(clock), toUser: me, kind: 'wake', payload: { requests: [{ text: 'hi' }] } });
  assert.ok(second.id > cursor);
  assert.deepEqual((await catalog.listOutbox(me, cursor)).map((e) => e.id), [second.id]);
});

test('outbox: the first message behind a cursor that was never sent', async () => {
  const me = await owner('Behind');
  const art = newArtifactId(clock);
  const sent = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'files', payload: { paths: ['a'] } });
  const unsent = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'files', payload: { paths: ['b'] } });
  const acked = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'files', payload: { paths: ['c'] } });
  await catalog.markOutboxDelivered([sent.id]);
  await catalog.ackOutbox(me, [acked.id]);
  assert.equal(await catalog.firstUnsentOutbox(me, acked.id), unsent.id);
  assert.equal(await catalog.firstUnsentOutbox(me, sent.id), undefined, 'only at or below the cursor');
  await catalog.ackOutbox(me, [unsent.id]);
  assert.equal(await catalog.firstUnsentOutbox(me, acked.id), undefined, 'acknowledged ones are done');
});

test('migration 11 starts outbox ids after the largest one there', async () => {
  const dir2 = await mkdtemp(join(tmpdir(), 'open-artifacts-host-outbox-seq-'));
  const old = openSqlite(join(dir2, 'catalog.db'));
  try {
    await migrate(old, MIGRATIONS.filter((m) => m.version < 11));
    for (const id of [3, 7]) await old.run("INSERT INTO outbox (id, artifact_id, to_user, kind, payload_json, created_at) VALUES (?, 'art_x', 'usr_x', 'files', 'null', '2026-01-01T00:00:00.000Z')", [id]);
    assert.deepEqual(await migrate(old), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33]);
    const next = await new Catalog(old, { signingKeys: KEYS }).appendOutbox({ artifactId: 'art_x', toUser: 'usr_x', kind: 'files', payload: null });
    assert.equal(next.id, 8);
  } finally {
    old.close();
    await rm(dir2, { recursive: true, force: true });
  }
});

test('a stream\'s outbox queries read the index of messages not yet acknowledged', async () => {
  const dir2 = await mkdtemp(join(tmpdir(), 'open-artifacts-host-outbox-plan-'));
  const db = openSqlite(join(dir2, 'catalog.db'));
  try {
    await migrate(db);
    const plans = [
      'SELECT MIN(id) AS n FROM outbox WHERE to_user = ? AND id <= ? AND delivered_at IS NULL AND acked_at IS NULL',
      'SELECT * FROM outbox WHERE to_user = ? AND id <= ? AND delivered_at IS NULL AND acked_at IS NULL ORDER BY id LIMIT ?',
      'SELECT * FROM outbox WHERE to_user = ? AND acked_at IS NULL AND id > ? ORDER BY id LIMIT ?',
    ];
    for (const sql of plans) {
      const plan = await db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ['usr_x', 5, 10].slice(0, (sql.match(/\?/g) ?? []).length));
      assert.ok(plan.some((row) => row.detail.includes('outbox_pending')), `${sql}: ${plan.map((row) => row.detail).join('; ')}`);
    }
  } finally {
    db.close();
    await rm(dir2, { recursive: true, force: true });
  }
});

// 2026-12-03 (#120): a page on the site had no way to learn what became of a request it sent to the owner's agent.
// The site keeps where each one stands, by id, written where its outbox row is.
test('requests: a wake\'s requests wait, an MCP call takes them, the owner\'s computer says the rest', async () => {
  const me = await owner('Asked');
  const other = await owner('Stranger');
  const art = (await catalog.createArtifact({ type: 'whiteboard', title: 'Asked', ownerUser: me })).id;
  const states = async (): Promise<string[]> => (await catalog.requestsOf(art)).map((r) => `${r.kind} ${r.id} ${r.state}`);

  const first = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'r1', text: 'One' }, { text: 'no id: not followed' }], threads: [{ id: 't1' }] } });
  advance(1000);
  const second = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'r2', text: 'Two' }] } });
  await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'files', payload: { paths: ['a'], requests: [{ id: 'not-a-wake' }] } });
  assert.deepEqual(await states(), ['request r1 waiting', 'thread t1 waiting', 'request r2 waiting']);

  // An MCP call takes the first wake: its agent reads it in that call's answer.
  assert.equal(await catalog.claimOutbox(first.id, me, 'mcp'), true);
  assert.deepEqual(await states(), ['request r1 taken', 'thread t1 taken', 'request r2 waiting']);
  // What the owner's computer reports changes only what went to it: not what an MCP call took, not rows the site
  // does not have, and nothing for someone who does not own the artifact.
  const report = [
    { artifactId: art, id: 'r1', kind: 'request' as const, state: 'done' as const },
    { artifactId: art, id: 'r2', kind: 'request' as const, state: 'taken' as const },
    { artifactId: art, id: 'made-up', kind: 'request' as const, state: 'done' as const },
  ];
  assert.deepEqual(await catalog.reportRequests(other, report), []);
  assert.deepEqual((await catalog.reportRequests(me, report)).map((r) => r.id), ['r2']);
  assert.deepEqual(await states(), ['request r1 taken', 'thread t1 taken', 'request r2 taken']);
  assert.deepEqual(await catalog.reportRequests(me, report), [], 'said again: nothing changes');
  // Put back, taken again, done.
  await catalog.reportRequests(me, [{ artifactId: art, id: 'r2', kind: 'request', state: 'waiting' }]);
  assert.deepEqual(await states(), ['request r1 taken', 'thread t1 taken', 'request r2 waiting']);
  await catalog.reportRequests(me, [{ artifactId: art, id: 'r2', kind: 'request', state: 'done' }]);

  // Done is said for ten minutes; what was taken and never heard of again is listed for two hours.
  advance(9 * 60_000);
  assert.deepEqual(await states(), ['request r1 taken', 'thread t1 taken', 'request r2 done']);
  advance(2 * 60_000);
  assert.deepEqual(await states(), ['request r1 taken', 'thread t1 taken']);
  advance(2 * HOUR);
  assert.deepEqual(await states(), []);
  assert.equal((await driver.all('SELECT 1 FROM request_states WHERE artifact_id = ?', [art])).length, 0, 'and their rows are gone');
  void second;
});

test('requests: a computer that does not report leaves no row behind; one that does keeps it; an artifact takes its rows with it', async () => {
  const me = await owner('Acker');
  const art = (await catalog.createArtifact({ type: 'whiteboard', title: 'Acked', ownerUser: me })).id;
  const older = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'old', text: 'To an older computer' }] } });
  const newer = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'new', text: 'To one that reports' }] } });
  await catalog.claimOutbox(older.id, me, 'link');
  await catalog.claimOutbox(newer.id, me, 'link');
  assert.deepEqual((await catalog.requestsOf(art)).map((r) => r.state), ['waiting', 'waiting'], 'sent to a computer is not yet taken by a session');
  await catalog.ackOutbox(me, [older.id]);
  await catalog.ackOutbox(me, [newer.id], { follows: true });
  assert.deepEqual((await catalog.requestsOf(art)).map((r) => r.id), ['new']);
  // The same id sent again waits again.
  await catalog.reportRequests(me, [{ artifactId: art, id: 'new', kind: 'request', state: 'done' }]);
  await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'new', text: 'Again' }] } });
  assert.deepEqual((await catalog.requestsOf(art)).map((r) => `${r.id} ${r.state}`), ['new waiting']);
  // Several wakes one MCP call takes.
  const many = await catalog.claimOutboxForMcp((await catalog.listOutbox(me)).map((row) => row.id), me);
  assert.equal(many.length, 1);
  assert.deepEqual((await catalog.requestsOf(art)).map((r) => `${r.id} ${r.state}`), ['new taken']);
  await catalog.deleteArtifact(art);
  assert.deepEqual(await catalog.requestsOf(art), []);
});

// 2026-12-23 (#134): a project's overview counts what its artifacts sent to the owner's agent. `requestsOf` deletes the
// rows past their time as it reads; the count is a read only, and counts what `requestsOf` would list.
test('requests: counted for many artifacts in one read, as requestsOf lists them, without writing', async () => {
  const me = await owner('Counted');
  const busy = (await catalog.createArtifact({ type: 'whiteboard', title: 'Busy', ownerUser: me })).id;
  const quiet = (await catalog.createArtifact({ type: 'whiteboard', title: 'Quiet', ownerUser: me })).id;
  const first = await catalog.appendOutbox({ artifactId: busy, toUser: me, kind: 'wake', payload: { requests: [{ id: 'c1', text: 'One' }, { id: 'c2', text: 'Two' }], threads: [{ id: 'ct' }] } });
  await catalog.appendOutbox({ artifactId: busy, toUser: me, kind: 'wake', payload: { requests: [{ id: 'c3', text: 'Three' }] } });
  await catalog.claimOutbox(first.id, me, 'mcp');
  const zeros = { waiting: 0, drafted: 0, taken: 0, done: 0, stopped: 0, failed: 0 };
  const rows = async (): Promise<number> => (await driver.all('SELECT 1 FROM request_states WHERE artifact_id = ?', [busy])).length;

  // No write of any kind while counting.
  const writes: string[] = [];
  const { run, batch } = driver;
  driver.run = async (sql, params) => (writes.push(sql), run.call(driver, sql, params));
  driver.batch = async (statements) => (writes.push(...statements.map((s) => s.sql)), batch.call(driver, statements));
  try {
    const counted = await catalog.requestCountsOf([busy, quiet, busy, 'art_0000000000nothere0000']);
    assert.deepEqual([...counted.keys()], [busy, quiet, 'art_0000000000nothere0000'], 'each artifact once, in the order asked');
    assert.deepEqual(counted.get(busy), { ...zeros, taken: 3, waiting: 1 });
    assert.deepEqual(counted.get(quiet), zeros);
    assert.deepEqual(counted.get('art_0000000000nothere0000'), zeros);
    assert.deepEqual(await catalog.requestCountsOf([]), new Map());

    // Past its time a row is no longer counted, and the count leaves it where it is.
    advance(2 * HOUR + 1);
    assert.deepEqual((await catalog.requestCountsOf([busy])).get(busy), { ...zeros, waiting: 1 });
    assert.deepEqual(writes, []);
  } finally {
    driver.run = run;
    driver.batch = batch;
  }
  assert.equal(await rows(), 4, 'the count deleted nothing');
  // requestsOf lists the same, and drops what is past its time.
  assert.deepEqual((await catalog.requestsOf(busy)).map((r) => `${r.id} ${r.state}`), ['c3 waiting']);
  assert.equal(await rows(), 1);
  await assert.rejects(catalog.requestCountsOf(Array.from({ length: 51 }, (_, i) => `art_${String(i).padStart(22, '0')}`)), /at most 50/);
});

test('outbox: wakes an MCP connection takes as events, in one claim, are its log in the order it took them', async () => {
  const me = await owner('Events');
  const store = new McpStore(catalog, () => clock);
  const seen = (await catalog.createArtifact({ type: 'whiteboard', title: 'Seen', ownerUser: me })).id;
  const later = (await catalog.createArtifact({ type: 'whiteboard', title: 'Later', ownerUser: me })).id;
  await store.saw('tok_a', seen, {});
  const early = await catalog.appendOutbox({ artifactId: later, toUser: me, kind: 'wake', payload: { requests: [{ id: 'early', text: 'e' }] } });
  advance(1000);
  const mine = await catalog.appendOutbox({ artifactId: seen, toUser: me, kind: 'wake', payload: { requests: [{ id: 'mine', text: 'm' }] } });
  // Only the artifact the connection touched; another token touched none.
  assert.deepEqual((await store.claimableWakes(me, 'tok_a', { limit: 10 })).map((r) => r.id), [mine.id]);
  assert.deepEqual(await store.claimableWakes(me, 'tok_b', { limit: 10 }), []);
  assert.deepEqual((await store.claimableWakes(me, 'tok_a', { since: new Date(clock.getTime() + 1).toISOString(), limit: 10 })).map((r) => r.id), []);
  assert.deepEqual(await store.eventsHead('tok_a'), { seq: 0, id: 0 });
  const before = await store.eventsSeqNow();
  const seq = await store.nextEventsSeq();
  assert.equal(seq, before + 1);
  assert.deepEqual(await store.claimWakesAsEvents([mine.id], me, 'tok_a', seq), [mine.id]);
  // One claim: taken for every other way, and the request is taken.
  assert.equal(await catalog.claimOutbox(mine.id, me, 'link'), false);
  assert.deepEqual(await store.claimWakesAsEvents([mine.id], me, 'tok_b', seq), []);
  assert.deepEqual(await catalog.claimOutboxForMcp([mine.id], me), []);
  assert.equal((await catalog.requestsOf(seen)).find((r) => r.id === 'mine')?.state, 'taken');
  // The older wake, taken later in a second claim, comes after it.
  await store.saw('tok_a', later, {});
  const seq2 = await store.nextEventsSeq();
  assert.deepEqual(await store.claimWakesAsEvents([early.id], me, 'tok_a', seq2), [early.id]);
  assert.deepEqual(await store.eventsHead('tok_a'), { seq: seq2, id: early.id });
  const log = await store.replayWakes('tok_a', { seq: 0, id: 0 }, { limit: 10 });
  assert.deepEqual(log.map((r) => [r.id, r.eventsSeq]), [[mine.id, seq], [early.id, seq2]]);
  assert.deepEqual((await store.replayWakes('tok_a', { seq, id: mine.id }, { limit: 10 })).map((r) => r.id), [early.id]);
  assert.deepEqual(await store.replayWakes('tok_b', { seq: 0, id: 0 }, { limit: 10 }), []);
  assert.equal(await store.olderWakesAfter('tok_a', { seq: 0, id: 0 }, new Date(clock.getTime() - 500).toISOString()), true);
  assert.equal(await store.olderWakesAfter('tok_a', { seq, id: mine.id }, new Date(clock.getTime() - 500).toISOString()), true);
  assert.equal(await store.olderWakesAfter('tok_a', { seq: seq2, id: early.id }, clock.toISOString()), false);
  assert.equal(await store.eventsSeqNow(), seq2);
});

test('mcp_seen: a read confirms its file list only over the record it started from', async () => {
  const me = await owner('Seen');
  const store = new McpStore(catalog, () => clock);
  const art = (await catalog.createArtifact({ type: 'whiteboard', title: 'Seen once', ownerUser: me })).id;
  const none = await store.seenRecord('tok_s', art);
  assert.deepEqual(none, { raw: null, files: null });
  assert.equal(await store.sawForRead('tok_s', art, { a: '1' }, none), 'tracked');
  // Another call recorded first: a read that started with no record, or with an older one, leaves it.
  assert.equal(await store.sawForRead('tok_s', art, { a: '0' }, none), 'superseded');
  const first = await store.seenRecord('tok_s', art);
  await store.saw('tok_s', art, { a: '3' });
  assert.equal(await store.sawForRead('tok_s', art, { a: '2' }, first), 'superseded');
  assert.deepEqual(await store.seen('tok_s', art), { a: '3' });
  // From the current record it is written; another token's record is its own.
  await store.saw('tok_t', art, { a: '3' });
  const current = await store.seenRecord('tok_s', art);
  assert.equal(await store.sawForRead('tok_s', art, { a: '4', b: '1' }, current), 'tracked');
  assert.deepEqual(await store.seen('tok_s', art), { a: '4', b: '1' });
  assert.deepEqual(await store.seen('tok_t', art), { a: '3' });
  // A record that cannot be read is replaced, and one deleted meanwhile does not come back.
  await catalog.driver.run('UPDATE mcp_seen SET files_json = ? WHERE token_id = ?', ['not json', 'tok_s']);
  const broken = await store.seenRecord('tok_s', art);
  assert.deepEqual(broken, { raw: 'not json', files: null });
  assert.equal(await store.sawForRead('tok_s', art, { a: '5' }, broken), 'tracked');
  const last = await store.seenRecord('tok_s', art);
  await catalog.driver.run('DELETE FROM mcp_seen WHERE token_id = ?', ['tok_s']);
  assert.equal(await store.sawForRead('tok_s', art, { a: '6' }, last), 'superseded');
  assert.equal(await store.seen('tok_s', art), null);
});

test('outbox: a webhook subscription reserves wakes, confirms, declines and gives them back; one delivery at a time', async () => {
  const me = await owner('Hooks');
  const store = new McpStore(catalog, () => clock);
  const art = (await catalog.createArtifact({ type: 'whiteboard', title: 'Hooked', ownerUser: me })).id;
  await store.saw('tok_h', art, {});
  const iso = (offset = 0): string => new Date(clock.getTime() + offset).toISOString();
  const sub = { id: 'sub_test', tokenId: 'tok_h', userId: me, name: 'artifact.feedback', arguments: {}, url: 'https://hooks.example/in', secretEnc: 'sealed', previousSecretEnc: null, previousUntil: null, expiresAt: iso(HOUR), verifiedAt: iso() };
  await store.putWebhookSubscription(sub);
  assert.equal((await store.webhookSubscriptionOf('tok_h', 'artifact.feedback'))?.id, 'sub_test');
  assert.deepEqual((await store.activeWebhookSubscriptions([me])).map((s) => s.id), ['sub_test']);
  assert.deepEqual(await store.activeWebhookSubscriptions([]), []);

  const one = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'h1', text: '1' }] } });
  const two = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'h2', text: '2' }] } });
  const three = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'h3', text: '3' }] } });
  assert.deepEqual((await store.reservableWakes(sub, 10)).map((r) => r.id), [one.id, two.id, three.id]);
  // A Link takes the third first: it is not reserved.
  assert.equal(await catalog.claimOutbox(three.id, me, 'link'), true);
  const seq = await store.nextEventsSeq();
  assert.deepEqual(await store.reserveWakes(sub, [one.id, two.id, three.id], seq, iso()), [one.id, two.id]);
  // Reserved: taken for every other taker, but no event of the log and its request still waiting.
  assert.equal(await catalog.claimOutbox(one.id, me, 'link'), false);
  assert.deepEqual(await catalog.claimOutboxForMcp([one.id], me), []);
  assert.deepEqual(await store.reservableWakes(sub, 10), []);
  assert.deepEqual(await store.replayWakes('tok_h', { seq: 0, id: 0 }, { limit: 10 }), []);
  assert.deepEqual(await store.eventsHead('tok_h'), { seq: 0, id: 0 });
  assert.equal(await store.olderWakesAfter('tok_h', { seq: 0, id: 0 }, iso(1)), false);
  assert.equal((await catalog.requestsOf(art)).find((r) => r.id === 'h1')?.state, 'waiting');
  assert.deepEqual(await store.webhookBacklogStart('sub_test'), { seq, id: one.id - 1 });

  // Only the first is due (one at a time, in order); a lease holds it, and a second lease of the same attempt fails.
  let due = await store.dueWebhookDeliveries(10);
  assert.deepEqual(due.map((d) => d.outboxId), [one.id]);
  assert.match(due[0]!.id, /^msg_[0-9a-f]{32}$/);
  assert.equal(await store.nextWebhookDue(), Date.parse(due[0]!.dueAt));
  assert.equal(await store.leaseWebhookDelivery(due[0]!, iso(60_000)), true);
  assert.equal(await store.leaseWebhookDelivery(due[0]!, iso(60_000)), false);
  assert.deepEqual(await store.dueWebhookDeliveries(10), [], 'leased: the next waits');
  // A failure: due again later, the subscription notes it.
  await store.retryWebhookDelivery({ ...due[0]!, attempts: 1 }, iso(10_000), 'http_5xx');
  assert.equal((await store.webhookSubscription('sub_test'))?.lastError, 'http_5xx');
  assert.equal(await store.nextWebhookDue(), clock.getTime() + 10_000);
  advance(10_000);
  due = await store.dueWebhookDeliveries(10);
  assert.equal(due[0]!.attempts, 1);
  // Confirmed: in the log, its request taken; the next is due.
  assert.deepEqual(await store.confirmWebhookDelivery(due[0]!, 'tok_h'), [{ artifactId: art, kind: 'request', id: 'h1' }]);
  assert.equal((await catalog.requestsOf(art)).find((r) => r.id === 'h1')?.state, 'taken');
  assert.deepEqual(await store.eventsHead('tok_h'), { seq, id: one.id });
  assert.deepEqual((await store.replayWakes('tok_h', { seq: 0, id: 0 }, { limit: 10 })).map((r) => r.id), [one.id]);
  const sub2 = await store.webhookSubscription('sub_test');
  assert.equal(sub2?.lastError, null);
  assert.equal(sub2?.lastDeliveryAt, clock.toISOString());
  due = await store.dueWebhookDeliveries(10);
  assert.deepEqual(due.map((d) => d.outboxId), [two.id]);
  // Declined (a 410): back in the outbox for others, and never reserved by this subscription again.
  await store.declineWebhookDelivery(due[0]!);
  assert.ok((await catalog.listOutbox(me)).some((r) => r.id === two.id));
  assert.deepEqual(await store.reservableWakes(sub, 10), []);
  assert.deepEqual(await store.dueWebhookDeliveries(10), []);
  assert.equal(await store.nextWebhookDue(), null);

  // A replay of the log: a delivery that reserves nothing, and is confirmed without taking anything.
  await store.queueReplays(sub, [one.id], iso());
  due = await store.dueWebhookDeliveries(10);
  assert.deepEqual(
    due.map((d) => [d.outboxId, d.replay]),
    [[one.id, true]],
  );
  assert.deepEqual(await store.confirmWebhookDelivery(due[0]!, 'tok_h'), []);

  // Suspending gives back what is reserved and not confirmed; a refresh makes it active again.
  const four = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'h4', text: '4' }] } });
  assert.deepEqual(await store.reserveWakes(sub, [four.id], await store.nextEventsSeq(), iso()), [four.id]);
  await store.suspendWebhookSubscription('sub_test', 'timeout');
  assert.ok((await catalog.listOutbox(me)).some((r) => r.id === four.id));
  const suspended = await store.webhookSubscription('sub_test');
  assert.equal(suspended?.active, false);
  assert.equal(suspended?.failedSince, clock.toISOString());
  assert.deepEqual(await store.activeWebhookSubscriptions(null).then((s) => s.filter((x) => x.id === 'sub_test')), []);
  assert.deepEqual(await store.dueWebhookDeliveries(10), []);
  await store.putWebhookSubscription({ ...sub, expiresAt: iso(HOUR) });
  assert.equal((await store.webhookSubscription('sub_test'))?.active, true);
  // Deleting it (unsubscribed, revoked, expired) gives back its reservations; an artifact deleted takes its deliveries.
  assert.deepEqual(await store.reserveWakes(sub, [four.id], await store.nextEventsSeq(), iso()), [four.id]);
  advance(HOUR + 1);
  assert.deepEqual((await store.expiredWebhookSubscriptions()).map((s) => s.id), ['sub_test']);
  await store.deleteWebhookSubscription('sub_test');
  assert.equal(await store.webhookSubscription('sub_test'), undefined);
  assert.ok((await catalog.listOutbox(me)).some((r) => r.id === four.id));
  await store.putWebhookSubscription({ ...sub, id: 'sub_gone', expiresAt: iso(HOUR) });
  assert.deepEqual(await store.reserveWakes({ ...sub, id: 'sub_gone' }, [four.id], await store.nextEventsSeq(), iso()), [four.id]);
  await catalog.deleteArtifact(art);
  assert.deepEqual(await store.dueWebhookDeliveries(10), []);
  await store.deleteWebhookSubscription('sub_gone');
});

test('outbox: a webhook reservation is bound to its delivery: an old attempt never confirms a row released and taken again', async () => {
  const me = await owner('Bound');
  const store = new McpStore(catalog, () => clock);
  const art = (await catalog.createArtifact({ type: 'whiteboard', title: 'Bound', ownerUser: me })).id;
  await store.saw('tok_b1', art, {});
  await store.saw('tok_b2', art, {});
  const iso = (offset = 0): string => new Date(clock.getTime() + offset).toISOString();
  const sub = (id: string, tokenId: string) => ({ id, tokenId, userId: me, name: 'artifact.feedback', arguments: {}, url: 'https://hooks.example/in', secretEnc: 'sealed', previousSecretEnc: null, previousUntil: null, expiresAt: iso(HOUR), verifiedAt: iso() });
  const a = sub('sub_bound_a', 'tok_b1');
  const b = sub('sub_bound_b', 'tok_b2');
  await store.putWebhookSubscription(a);
  await store.putWebhookSubscription(b);
  const row = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'bound', text: 'b' }] } });
  assert.deepEqual(await store.reserveWakes(a, [row.id], await store.nextEventsSeq(), iso()), [row.id]);
  const [old] = await store.dueWebhookDeliveries(10);
  // Released (unsubscribed, no attempt under way) and reserved by another connection.
  await store.deleteWebhookSubscription(a.id);
  assert.deepEqual(await store.reserveWakes(b, [row.id], await store.nextEventsSeq(), iso()), [row.id]);
  // The old attempt's 2xx takes nothing: the row stays the other's, its request waiting.
  assert.deepEqual(await store.confirmWebhookDelivery(old!, 'tok_b1'), []);
  assert.equal((await catalog.requestsOf(art)).find((r) => r.id === 'bound')?.state, 'waiting');
  const held = await driver.get<{ events_token: string; events_pending: string }>('SELECT events_token, events_pending FROM outbox WHERE id = ?', [row.id]);
  assert.equal(held?.events_token, 'tok_b2');
  const [mine] = await store.dueWebhookDeliveries(10);
  assert.equal(held?.events_pending, mine!.id);
  // A delivery whose attempt is under way is left to its runner by a release; that runner's 2xx then takes it.
  assert.ok(await store.leaseWebhookDelivery(mine!, iso(60_000)));
  await store.deleteWebhookSubscription(b.id);
  assert.equal(await catalog.claimOutbox(row.id, me, 'link'), false, 'still held by the attempt');
  assert.deepEqual(await store.confirmWebhookDelivery({ ...mine!, attempts: 1 }, 'tok_b2'), [{ artifactId: art, kind: 'request', id: 'bound' }]);
  assert.equal((await catalog.requestsOf(art)).find((r) => r.id === 'bound')?.state, 'taken');
  // A suspended or missing subscription reserves nothing.
  await store.putWebhookSubscription(a);
  await store.suspendWebhookSubscription(a.id, 'timeout');
  const next = await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'bound2', text: 'b' }] } });
  assert.deepEqual(await store.reserveWakes(a, [next.id], await store.nextEventsSeq(), iso()), []);
  assert.deepEqual(await store.reserveWakes(b, [next.id], await store.nextEventsSeq(), iso()), []);
  assert.ok((await catalog.listOutbox(me)).some((r) => r.id === next.id));
  assert.deepEqual(await store.dueWebhookDeliveries(10), []);
  await store.deleteWebhookSubscription(a.id);
  await catalog.deleteArtifact(art);
});

// 2026-12-03: requests sent in one millisecond came back in the order of their ids, which are random, not in the
// order they were sent.
test('requests: those sent in one millisecond keep the order they were sent in, not that of their ids', async () => {
  const me = await owner('Quick');
  const art = (await catalog.createArtifact({ type: 'whiteboard', title: 'Quick', ownerUser: me })).id;
  const ids = async (): Promise<string[]> => (await catalog.requestsOf(art)).map((r) => r.id);
  for (const id of ['ask_z', 'ask_m', 'ask_a']) await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id, text: id }] } });
  await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'ask_y', text: 'y' }, { id: 'ask_b', text: 'b' }] } });
  assert.deepEqual(await ids(), ['ask_z', 'ask_m', 'ask_a', 'ask_y', 'ask_b']);
  // Sent again: it waits again where it was.
  await catalog.appendOutbox({ artifactId: art, toUser: me, kind: 'wake', payload: { requests: [{ id: 'ask_m', text: 'again' }] } });
  assert.deepEqual(await ids(), ['ask_z', 'ask_m', 'ask_a', 'ask_y', 'ask_b']);
  await catalog.deleteArtifact(art);
});

test('audit: append and list, newest first, by artifact', async () => {
  const art = newArtifactId(clock);
  await catalog.appendAudit({ actorKind: 'user', actorId: 'usr_a', artifactId: art, action: 'share.grant', detail: { role: 'editor' }, ip: '203.0.113.1' });
  advance(1000);
  await catalog.appendAudit({ actorKind: 'system', action: 'site.epoch' });
  const all = await catalog.listAudit({ limit: 2 });
  assert.deepEqual(all.map((a) => a.action), ['site.epoch', 'share.grant']);
  const scoped = await catalog.listAudit({ artifactId: art });
  assert.equal(scoped.length, 1);
  assert.deepEqual(scoped[0]!.detail, { role: 'editor' });
  assert.deepEqual((await catalog.listAudit({ before: all[0]!.at, limit: 1 })).map((a) => a.action), ['share.grant']);
});

test('site: get, set, epoch bump', async () => {
  assert.equal(await catalog.getSite('owner-key'), undefined);
  await catalog.setSite('owner-key', 'claimed');
  await catalog.setSite('owner-key', 'claimed-2');
  assert.equal(await catalog.getSite('owner-key'), 'claimed-2');
  await catalog.deleteSite('owner-key');
  assert.equal(await catalog.getSite('owner-key'), undefined);
  assert.equal(await catalog.siteEpoch(), 1);
  assert.equal(await catalog.bumpSiteEpoch(), 2);
  assert.equal(await catalog.bumpSiteEpoch(), 3);
  assert.equal(await catalog.siteEpoch(), 3);
});

test('no secret is stored in clear', async () => {
  const me = await owner('Secrets');
  const art = await catalog.createArtifact({ type: 'design', title: 'S', ownerUser: me });
  const secrets: string[] = [];
  secrets.push((await catalog.createSession({ userId: me, ttlMs: HOUR })).token);
  const { link, token } = await catalog.createLink(art.id, 'viewer');
  secrets.push(token);
  secrets.push((await catalog.joinGuest(link.id, 'G')).secret);
  const agent = await catalog.issueAgentToken({ userId: me, label: 'x', scopes: [], accessTtlMs: HOUR });
  secrets.push(agent.accessToken, agent.refreshToken);
  secrets.push((await catalog.createDeviceCode({ client: { name: 'x' }, ttlMs: HOUR, interval: 5 })).deviceCode);
  const client = await catalog.createOAuthClient({ name: 'c', redirectUris: [] });
  secrets.push((await catalog.createOAuthCode({ clientId: client.id, userId: me, redirectUri: 'https://x', codeChallenge: 'c', scopes: [], ttlMs: HOUR })).code);

  driver.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const files = (await readdir(dir)).filter((name) => name.startsWith('catalog.db'));
  const contents = (await Promise.all(files.map((name) => readFile(join(dir, name))))).map((b) => b.toString('latin1')).join('\n');
  assert.ok(contents.includes(await sha256Hex(token)), 'the scan sees the hash, so it reads the right bytes');
  for (const secret of secrets) assert.ok(!contents.includes(secret), `a secret is in the database file: ${secret.slice(0, 6)}…`);
  // Nor the token's base64url body without the agent prefixes.
  for (const secret of [agent.accessToken.slice(6), agent.refreshToken.slice(6)]) assert.ok(!contents.includes(secret));
});
