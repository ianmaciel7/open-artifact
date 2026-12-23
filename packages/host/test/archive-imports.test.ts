/**
 * Private archive imports: the operation key's claim (atomic, scoped by owner, bound to the intent), its pending TTL
 * and takeover, the durable receipt, the read-only status a retry uses before downloading, and the guarded commit
 * (`importPrivateArchive`) that never publishes a partial artifact. Synthetic fixtures only. `catalog-d1.test.ts`
 * (host-cloudflare) runs this file again on D1.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { importPrivateArchive, replayArchiveImport, type ArchiveImportServices } from '../src/core/app/archive-import.ts';
import { Catalog, newArtifactId } from '../src/core/catalog/catalog.ts';
import {
  ARCHIVE_IMPORT_PENDING_TTL_MS, archiveImportKeyUsed, findArchiveImport, markArchiveImportCommitted, releaseUnpublishedArchiveImport, reserveArchiveImport,
} from '../src/core/catalog/archive-imports.ts';
import { parseConfig } from '../src/core/config.ts';
import type { BaseCtx } from '../src/core/http.ts';
import type { UserPrincipal } from '../src/core/types.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const key = 'archive-retry-01';
const intent = { folderId: null, format: 'zip', sha256: 'ab'.repeat(32) } as const;

async function withCatalog(run: (catalog: Catalog, driver: ReturnType<typeof openSqlite>) => Promise<void>): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), 'oa-archive-journal-'));
  const driver = openSqlite(join(tmp, 'catalog.db'));
  try { await run(await Catalog.open(driver, { signingKeys: ['k'.repeat(32)] }), driver); }
  finally { driver.close(); await rm(tmp, { recursive: true, force: true }); }
}

test('archive import claims are atomic, scoped by owner and bound to bytes, destination and format', () => withCatalog(async (catalog, driver) => {
  const alice = await catalog.createUser({ name: 'Alice' });
  const bob = await catalog.createUser({ name: 'Bob' });
  const first = await Promise.all([
    reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(new Date())),
    reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(new Date())),
  ]);
  const winners = first.filter((x) => x.kind === 'reserved');
  assert.equal(winners.length, 1);
  const owner = winners[0]; assert(owner && owner.kind === 'reserved');
  const claimed = owner.reservation;
  const other = first.find((x) => x.kind !== 'reserved'); assert(other && other.kind === 'pending', 'a live claim makes the other attempt wait, never unpack');
  assert.ok(other.retryAfterMs > 0 && other.retryAfterMs <= ARCHIVE_IMPORT_PENDING_TTL_MS);
  for (const change of [{ folderId: 'fld_somewhere' }, { sha256: '00'.repeat(32) }, { format: 'tar.gz' as const }]) {
    assert.equal((await reserveArchiveImport(driver, alice.id, key, { ...intent, ...change }, 'art_c')).kind, 'conflict');
  }
  assert.equal((await reserveArchiveImport(driver, bob.id, key, intent, 'art_other')).kind, 'reserved');
  await catalog.createArtifact({ id: claimed.artifactId, type: 'page', title: 'Synthetic fixture', ownerUser: alice.id });
  assert.equal(await releaseUnpublishedArchiveImport(driver, claimed), false, 'lost reply must not duplicate a committed import');
  const replay = await reserveArchiveImport(driver, alice.id, key, intent, 'art_no_duplicate');
  assert(replay.kind === 'existing');
  assert.equal(replay.reservation.artifactId, claimed.artifactId);
}));

test('safe cleanup allows retry without letting an old attempt release a newer claim', () => withCatalog(async (catalog, driver) => {
  const alice = await catalog.createUser({ name: 'Alice' });
  const first = await reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(new Date())); assert(first.kind === 'reserved');
  assert.equal(await releaseUnpublishedArchiveImport(driver, first.reservation), true);
  const second = await reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(new Date())); assert(second.kind === 'reserved');
  assert.equal(await releaseUnpublishedArchiveImport(driver, first.reservation), false);
  assert.equal((await reserveArchiveImport(driver, alice.id, key, intent, 'art_c')).kind, 'pending');
}));

test('an expired pending claim is taken over once, and the old attempt can no longer publish', () => withCatalog(async (catalog, driver) => {
  const alice = await catalog.createUser({ name: 'Alice' });
  const t0 = new Date('2026-12-01T10:00:00Z');
  const oldId = newArtifactId(t0);
  const first = await reserveArchiveImport(driver, alice.id, key, intent, oldId, t0); assert(first.kind === 'reserved');
  const early = await reserveArchiveImport(driver, alice.id, key, intent, 'art_early', new Date(t0.getTime() + ARCHIVE_IMPORT_PENDING_TTL_MS - 1000));
  assert(early.kind === 'pending'); assert.equal(early.retryAfterMs, 1000);
  const later = new Date(t0.getTime() + ARCHIVE_IMPORT_PENDING_TTL_MS);
  const [a, b] = await Promise.all([
    reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(later), later),
    reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(later), later),
  ]);
  const takers = [a, b].filter((x) => x.kind === 'reserved');
  assert.equal(takers.length, 1, 'one retry takes the expired claim');
  const taker = takers[0]; assert(taker && taker.kind === 'reserved');
  assert.equal(taker.stale, oldId);
  // The expired attempt's commit is refused in the catalog write itself.
  await assert.rejects(catalog.createArtifact({ id: oldId, type: 'page', title: 'Late', ownerUser: alice.id, importClaim: { userId: alice.id, key } }), /newer attempt/);
  assert.equal(await catalog.getArtifact(oldId), undefined);
  assert.equal(await releaseUnpublishedArchiveImport(driver, first.reservation), false, 'the old attempt cannot free the new claim');
  await catalog.createArtifact({ id: taker.reservation.artifactId, type: 'page', title: 'Synthetic', ownerUser: alice.id, importClaim: { userId: alice.id, key } });
  await markArchiveImportCommitted(driver, taker.reservation, later);
  // The receipt outlives the artifact: the key never makes a second one.
  await catalog.deleteArtifact(taker.reservation.artifactId);
  const after = new Date(later.getTime() + 10 * ARCHIVE_IMPORT_PENDING_TTL_MS);
  const replay = await reserveArchiveImport(driver, alice.id, key, intent, 'art_never', after);
  assert(replay.kind === 'existing'); assert.equal(replay.reservation.artifactId, taker.reservation.artifactId);
}));

test('the status read needs the SHA-256, matches either format and never writes', () => withCatalog(async (catalog, driver) => {
  const alice = await catalog.createUser({ name: 'Alice' });
  const t0 = new Date('2026-12-01T10:00:00Z');
  const { folderId, sha256 } = intent;
  assert.deepEqual(await findArchiveImport(driver, alice.id, key, { folderId, sha256 }, t0), { kind: 'none' });
  assert.equal(await archiveImportKeyUsed(driver, alice.id, key), false);
  const id = newArtifactId(t0);
  const claim = await reserveArchiveImport(driver, alice.id, key, { ...intent, format: 'tar.gz' }, id, t0); assert(claim.kind === 'reserved');
  assert.equal(await archiveImportKeyUsed(driver, alice.id, key), true);
  assert.equal((await findArchiveImport(driver, alice.id, key, { folderId, sha256 }, t0)).kind, 'pending');
  assert.equal((await findArchiveImport(driver, alice.id, key, { folderId, sha256: 'cd'.repeat(32) }, t0)).kind, 'conflict');
  assert.equal((await findArchiveImport(driver, alice.id, key, { folderId, sha256, requestedTitle: 'Other' }, t0)).kind, 'conflict');
  assert.equal((await findArchiveImport(driver, alice.id, key, { folderId, sha256 }, new Date(t0.getTime() + ARCHIVE_IMPORT_PENDING_TTL_MS))).kind, 'none', 'an expired claim lets the request go ahead');
  await catalog.createArtifact({ id, type: 'page', title: 'Synthetic', ownerUser: alice.id });
  assert.deepEqual(await findArchiveImport(driver, alice.id, key, { folderId, sha256: sha256.toUpperCase() }, t0), { kind: 'committed', artifactId: id });
  const bob = await catalog.createUser({ name: 'Bob' });
  assert.deepEqual(await findArchiveImport(driver, bob.id, key, { folderId, sha256 }, t0), { kind: 'none' }, 'scoped by account');
}));

/** A synthetic design-system package (tokens, Markdown and the preview source), as bytes the fake unpacker reads. */
const PACKAGE = new TextEncoder().encode(JSON.stringify({
  type: 'design-system', title: 'Synthetic M3-like kit',
  files: { 'tokens/color.json': '{"primary":"#6750A4"}', 'README.md': '# Synthetic kit\n', 'preview/index.html': '<!doctype html><title>Preview</title>' },
}));
const digestOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function importFixture(catalog: Catalog, options: { clock?: () => Date } = {}) {
  const config = parseConfig({ OA_SIGNING_KEYS: 'k'.repeat(32) });
  const user = await catalog.createUser({ name: 'Ada' });
  const principal: UserPrincipal = { kind: 'user', id: user.id, name: 'Ada', siteRole: 'member' };
  const folder = await catalog.createFolder({ name: 'Private imports', createdBy: user.id });
  const storage = new Map<string, Record<string, string>>();
  const unpacked: string[] = [];
  const logs: string[] = [];
  const ctx: BaseCtx = { config, catalog, now: options.clock ?? (() => new Date()), log: (line) => logs.push(line) };
  const unpackWith = (failAt?: 'unpack' | 'type'): ArchiveImportServices['unpack'] => async (id, bytes) => {
    unpacked.push(id);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { type: string; title: string; files: Record<string, string> };
    storage.set(id, parsed.files); // written before any failure below: the partial state to clean up
    if (failAt === 'unpack') throw new Error('synthetic unpack failure');
    return { type: failAt === 'type' ? 'not-installed' : parsed.type, title: parsed.title };
  };
  const deps: ArchiveImportServices = {
    events: { emit: () => undefined } as unknown as ArchiveImportServices['events'],
    typeInfo: (type) => (type === 'design-system' ? ({ id: type } as unknown as ReturnType<ArchiveImportServices['typeInfo']>) : null),
    removeArtifact: async (id) => { storage.delete(id); },
    unpack: unpackWith(),
  };
  return { ctx, deps, unpackWith, principal, user, folder, storage, unpacked, logs };
}

test('the same operation key and SHA-256 make one artifact, replayed without unpacking or downloading again', () => withCatalog(async (catalog) => {
  const f = await importFixture(catalog);
  const expected = digestOf(PACKAGE);
  const request = { bytes: PACKAGE, format: 'zip' as const, folderId: f.folder.id, expected, key: 'ds-import-0001' };
  const settled = await Promise.allSettled([importPrivateArchive(f.ctx, f.deps, f.principal, request), importPrivateArchive(f.ctx, f.deps, f.principal, request)]);
  const created = settled.flatMap((r) => (r.status === 'fulfilled' && !r.value.replayed ? [r.value] : []));
  assert.equal(created.length, 1, 'two concurrent calls create one artifact');
  const first = created[0]!;
  for (const r of settled) {
    // The other call either replays the same artifact or is told the import is still in progress.
    if (r.status === 'fulfilled') assert.equal(r.value.row.id, first.row.id);
    else assert.match(String(r.reason), /still in progress/);
  }
  assert.equal(f.unpacked.length, 1, 'a concurrent duplicate never unpacks');
  assert.equal(first.replayed, false);
  assert.equal(first.digest, expected);
  assert.deepEqual(f.storage.get(first.row.id), { 'tokens/color.json': '{"primary":"#6750A4"}', 'README.md': '# Synthetic kit\n', 'preview/index.html': '<!doctype html><title>Preview</title>' });
  const again = await importPrivateArchive(f.ctx, f.deps, f.principal, request);
  assert.equal(again.replayed, true); assert.equal(again.row.id, first.row.id);
  // The status read: no bytes at all (a retry whose attachment link expired).
  const status = await replayArchiveImport(f.ctx, f.principal, { folderId: f.folder.id, expected, key: request.key });
  assert.equal(status?.row.id, first.row.id);
  assert.equal(f.unpacked.length, 1);
  assert.equal((await catalog.listArtifactSummaries({ owner: f.user.id, limit: 10 })).length, 1);
  await assert.rejects(replayArchiveImport(f.ctx, f.principal, { folderId: f.folder.id, expected: '0'.repeat(64), key: request.key }), /different archive/);
  assert.equal(await replayArchiveImport(f.ctx, f.principal, { folderId: f.folder.id, expected, key: 'ds-import-unused' }), null);
}));

test('a SHA-256 mismatch, a refused folder and a failed unpack publish nothing and leave no partial files', () => withCatalog(async (catalog) => {
  const f = await importFixture(catalog);
  const base = { bytes: PACKAGE, format: 'zip' as const, folderId: f.folder.id, expected: digestOf(PACKAGE), key: 'ds-import-0002' };
  await assert.rejects(importPrivateArchive(f.ctx, f.deps, f.principal, { ...base, expected: 'f'.repeat(64) }), /does not match its SHA-256/);
  const stranger = await catalog.createUser({ name: 'Bo' });
  const theirs = await catalog.createFolder({ name: 'Not yours', createdBy: stranger.id });
  await assert.rejects(importPrivateArchive(f.ctx, f.deps, f.principal, { ...base, folderId: theirs.id }), (e: { status?: number }) => e.status === 404 || e.status === 403);
  await assert.rejects(replayArchiveImport(f.ctx, f.principal, { folderId: theirs.id, expected: base.expected, key: base.key }), (e: { status?: number }) => e.status === 404 || e.status === 403);
  await assert.rejects(importPrivateArchive(f.ctx, f.deps, f.principal, { ...base, folderId: 'fld_missing00000000000000' }), (e: { status?: number }) => e.status === 404);
  assert.equal(f.unpacked.length, 0, 'refused before unpacking');
  for (const failAt of ['unpack', 'type'] as const) {
    await assert.rejects(importPrivateArchive(f.ctx, { ...f.deps, unpack: f.unpackWith(failAt) }, f.principal, base));
    assert.equal(f.storage.size, 0, `${failAt}: the unpacked storage is removed`);
  }
  assert.equal(f.unpacked.length, 2);
  assert.equal((await catalog.listArtifactSummaries({ owner: f.user.id, limit: 10 })).length, 0);
  // The failed attempts released the key: the same request now succeeds once.
  const ok = await importPrivateArchive(f.ctx, f.deps, f.principal, base);
  assert.equal(ok.replayed, false);
  assert.equal((await catalog.listArtifactSummaries({ owner: f.user.id, limit: 10 })).length, 1);
}));

test('a crashed attempt expires with its TTL: the retry removes its leftovers and imports once', () => withCatalog(async (catalog, driver) => {
  let now = new Date('2026-12-01T10:00:00Z');
  const f = await importFixture(catalog, { clock: () => now });
  const request = { bytes: PACKAGE, format: 'zip' as const, folderId: f.folder.id, expected: digestOf(PACKAGE), key: 'ds-import-0003' };
  // A process that claimed the key, unpacked, then died before its catalog write.
  const crashedId = newArtifactId(now);
  const claim = await reserveArchiveImport(driver, f.user.id, request.key, { folderId: f.folder.id, format: 'zip', sha256: request.expected }, crashedId, now);
  assert.equal(claim.kind, 'reserved');
  f.storage.set(crashedId, { 'README.md': 'half' });
  await assert.rejects(importPrivateArchive(f.ctx, f.deps, f.principal, request), /still in progress/);
  await assert.rejects(replayArchiveImport(f.ctx, f.principal, { folderId: f.folder.id, expected: request.expected, key: request.key }), /still in progress/);
  now = new Date(now.getTime() + ARCHIVE_IMPORT_PENDING_TTL_MS + 1);
  const done = await importPrivateArchive(f.ctx, f.deps, f.principal, request);
  assert.equal(done.replayed, false);
  assert.notEqual(done.row.id, crashedId);
  assert.equal(f.storage.has(crashedId), false, "the expired attempt's leftovers are removed");
  assert.equal(await catalog.getArtifact(crashedId), undefined);
  assert.equal((await importPrivateArchive(f.ctx, f.deps, f.principal, request)).row.id, done.row.id);
  assert.equal(f.unpacked.length, 1);
}));
