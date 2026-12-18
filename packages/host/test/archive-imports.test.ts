import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Catalog, newArtifactId } from '../src/core/catalog/catalog.ts';
import { releaseUnpublishedArchiveImport, reserveArchiveImport } from '../src/core/catalog/archive-imports.ts';
import { openSqlite } from '../src/node/sqlite.ts';

const key = 'archive-retry-01';
const intent = { folderId: null, format: 'zip', sha256: 'ab'.repeat(32) } as const;

test('archive import claims are atomic, scoped by owner and bound to bytes, destination and format', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'oa-archive-journal-'));
  const driver = openSqlite(join(tmp, 'catalog.db'));
  try {
    const catalog = await Catalog.open(driver, { signingKeys: ['k'.repeat(32)] });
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
    const other = first.find((x) => x.kind === 'existing'); assert(other && other.kind === 'existing');
    assert.equal(other.reservation.artifactId, claimed.artifactId);
    for (const change of [{ folderId: 'fld_somewhere' }, { sha256: '00'.repeat(32) }, { format: 'tar.gz' as const }]) {
      assert.equal((await reserveArchiveImport(driver, alice.id, key, { ...intent, ...change }, 'art_c')).kind, 'conflict');
    }
    assert.equal((await reserveArchiveImport(driver, bob.id, key, intent, 'art_other')).kind, 'reserved');
    await catalog.createArtifact({ id: claimed.artifactId, type: 'page', title: 'Synthetic fixture', ownerUser: alice.id });
    assert.equal(await releaseUnpublishedArchiveImport(driver, claimed), false, 'lost reply must not duplicate a committed import');
    const replay = await reserveArchiveImport(driver, alice.id, key, intent, 'art_no_duplicate');
    assert(replay.kind === 'existing');
    assert.equal(replay.reservation.artifactId, claimed.artifactId);
  } finally { driver.close(); await rm(tmp, { recursive: true, force: true }); }
});

test('safe cleanup allows retry without letting an old attempt release a newer claim', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'oa-archive-journal-'));
  const driver = openSqlite(join(tmp, 'catalog.db'));
  try {
    const catalog = await Catalog.open(driver, { signingKeys: ['k'.repeat(32)] });
    const alice = await catalog.createUser({ name: 'Alice' });
    const first = await reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(new Date())); assert(first.kind === 'reserved');
    assert.equal(await releaseUnpublishedArchiveImport(driver, first.reservation), true);
    const second = await reserveArchiveImport(driver, alice.id, key, intent, newArtifactId(new Date())); assert(second.kind === 'reserved');
    assert.equal(await releaseUnpublishedArchiveImport(driver, first.reservation), false);
    assert.equal((await reserveArchiveImport(driver, alice.id, key, intent, 'art_c')).kind, 'existing');
  } finally { driver.close(); await rm(tmp, { recursive: true, force: true }); }
});
