/**
 * One reservation per account and import intent (the operation key). The catalog artifact row is the commit record;
 * `committed_at` keeps the receipt after that row is gone, so a key never makes a second artifact.
 *
 * A claim is pending until its artifact is committed. A pending claim older than {@link ARCHIVE_IMPORT_PENDING_TTL_MS}
 * (a crashed or abandoned attempt) may be taken over by a retry of the same intent; the old attempt can then no longer
 * publish, because the catalog write is conditional on the claim (`Catalog.createArtifact`'s `importClaim`).
 */
import { sha256Hex } from '../crypto.ts';
import type { SqlDriver } from './driver.ts';

/** How long a pending claim holds its key against a retry. Imports are at most a few MiB and take seconds. */
export const ARCHIVE_IMPORT_PENDING_TTL_MS = 10 * 60_000;

export interface ArchiveImportIntent {
  folderId: string | null;
  format: 'zip' | 'tar.gz';
  sha256: string;
  requestedType?: string;
  requestedTitle?: string;
}

export interface ArchiveImportReservation {
  userId: string;
  key: string;
  fingerprint: string;
  artifactId: string;
}

export type ArchiveImportClaim =
  /** Ours to unpack. `stale`: an expired attempt's artifact id, never published, whose storage the caller removes. */
  | { kind: 'reserved'; reservation: ArchiveImportReservation; stale?: string }
  /** Committed: replay this artifact. */
  | { kind: 'existing'; reservation: ArchiveImportReservation }
  /** Another attempt holds the key; retry after this long. */
  | { kind: 'pending'; retryAfterMs: number }
  | { kind: 'conflict' };

/** What a key already holds, read without the archive's bytes (see {@link findArchiveImport}). */
export type ArchiveImportStatus =
  | { kind: 'none' }
  | { kind: 'committed'; artifactId: string }
  | { kind: 'pending'; retryAfterMs: number }
  | { kind: 'conflict' };

interface ClaimRow { fingerprint: string; artifact_id: string; claimed_at: string | null; committed_at: string | null; published: number }

export function validArchiveImportKey(key: string): boolean {
  return /^[A-Za-z0-9._:-]{8,128}$/.test(key);
}

function fingerprintOf(intent: ArchiveImportIntent): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify([
    intent.folderId, intent.format, intent.sha256.toLowerCase(), intent.requestedType ?? null, intent.requestedTitle ?? null,
  ])));
}

function readClaim(driver: SqlDriver, userId: string, key: string): Promise<ClaimRow | undefined> {
  return driver.get<ClaimRow>(
    `SELECT r.fingerprint, r.artifact_id, r.claimed_at, r.committed_at, EXISTS (SELECT 1 FROM artifacts a WHERE a.id = r.artifact_id) AS published
     FROM archive_import_requests r WHERE r.user_id = ? AND r.request_key = ?`,
    [userId, key],
  );
}

/** Milliseconds left before a pending claim expires; 0 when it has (a claim from before claimed_at existed has). */
function pendingLeft(row: ClaimRow, now: Date): number {
  const claimed = row.claimed_at ? Date.parse(row.claimed_at) : NaN;
  if (!Number.isFinite(claimed)) return 0;
  // Clamped: another isolate's clock (or a call that began a moment earlier) may run behind the claim's.
  return Math.min(ARCHIVE_IMPORT_PENDING_TTL_MS, Math.max(0, claimed + ARCHIVE_IMPORT_PENDING_TTL_MS - now.getTime()));
}

const committed = (row: ClaimRow): boolean => row.committed_at !== null || Number(row.published) === 1;

/** Reserve before unpacking. A committed or live pending reservation must never start a second unpack. */
export async function reserveArchiveImport(
  driver: SqlDriver,
  userId: string,
  key: string,
  intent: ArchiveImportIntent,
  candidateId: string,
  now: Date = new Date(),
): Promise<ArchiveImportClaim> {
  if (!validArchiveImportKey(key)) throw new TypeError('Invalid archive import key.');
  const fingerprint = await fingerprintOf(intent);
  const at = now.toISOString();
  const inserted = await driver.run(
    'INSERT INTO archive_import_requests (user_id, request_key, fingerprint, artifact_id, claimed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, request_key) DO NOTHING',
    [userId, key, fingerprint, candidateId, at],
  );
  const reservation = (artifactId: string): ArchiveImportReservation => ({ userId, key, fingerprint, artifactId });
  if (inserted.changes === 1) return { kind: 'reserved', reservation: reservation(candidateId) };
  const prior = await readClaim(driver, userId, key);
  if (!prior || prior.fingerprint !== fingerprint) return { kind: 'conflict' };
  if (committed(prior)) return { kind: 'existing', reservation: reservation(prior.artifact_id) };
  const left = pendingLeft(prior, now);
  if (left > 0) return { kind: 'pending', retryAfterMs: left };
  // Take over the expired claim, only if it is still the one we read and its artifact was never published.
  const taken = await driver.run(
    `UPDATE archive_import_requests SET artifact_id = ?, claimed_at = ?
     WHERE user_id = ? AND request_key = ? AND fingerprint = ? AND artifact_id = ? AND committed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM artifacts WHERE id = ?)`,
    [candidateId, at, userId, key, fingerprint, prior.artifact_id, prior.artifact_id],
  );
  if (taken.changes === 1) return { kind: 'reserved', reservation: reservation(candidateId), stale: prior.artifact_id };
  // Another attempt committed or took it over meanwhile: read once more.
  const again = await readClaim(driver, userId, key);
  if (!again || again.fingerprint !== fingerprint) return { kind: 'conflict' };
  if (committed(again)) return { kind: 'existing', reservation: reservation(again.artifact_id) };
  return { kind: 'pending', retryAfterMs: Math.max(1000, pendingLeft(again, now)) };
}

/**
 * What the key holds for this intent, without the archive's bytes: the caller pins the SHA-256 (the canonical
 * request) but not the format, which those bytes decide, so either format matches. Lets a retry recover a committed
 * import after the attachment's temporary download link expired, and refuses a conflicting key before anything is
 * downloaded. Read-only.
 */
export async function findArchiveImport(
  driver: SqlDriver,
  userId: string,
  key: string,
  intent: Omit<ArchiveImportIntent, 'format'>,
  now: Date = new Date(),
): Promise<ArchiveImportStatus> {
  if (!validArchiveImportKey(key)) throw new TypeError('Invalid archive import key.');
  const prior = await readClaim(driver, userId, key);
  if (!prior) return { kind: 'none' };
  const fingerprints = await Promise.all((['zip', 'tar.gz'] as const).map((format) => fingerprintOf({ ...intent, format })));
  if (!fingerprints.includes(prior.fingerprint)) return { kind: 'conflict' };
  if (committed(prior)) return { kind: 'committed', artifactId: prior.artifact_id };
  const left = pendingLeft(prior, now);
  return left > 0 ? { kind: 'pending', retryAfterMs: left } : { kind: 'none' };
}

/** Whether this account has used the key at all (for a better message when a retry cannot download again). */
export async function archiveImportKeyUsed(driver: SqlDriver, userId: string, key: string): Promise<boolean> {
  return (await readClaim(driver, userId, key)) !== undefined;
}

/** The durable receipt, written right after the artifact row that commits the import. */
export async function markArchiveImportCommitted(driver: SqlDriver, r: ArchiveImportReservation, now: Date = new Date()): Promise<void> {
  await driver.run(
    'UPDATE archive_import_requests SET committed_at = ? WHERE user_id = ? AND request_key = ? AND artifact_id = ? AND committed_at IS NULL',
    [now.toISOString(), r.userId, r.key, r.artifactId],
  );
}

/**
 * Release only our claim, only after the caller confirms that unpacked storage is absent.
 * A catalog row or receipt is a committed import even if the HTTP reply was lost; never free its key.
 */
export async function releaseUnpublishedArchiveImport(driver: SqlDriver, r: ArchiveImportReservation): Promise<boolean> {
  const result = await driver.run(
    'DELETE FROM archive_import_requests WHERE user_id = ? AND request_key = ? AND fingerprint = ? AND artifact_id = ? AND committed_at IS NULL AND NOT EXISTS (SELECT 1 FROM artifacts WHERE id = ?)',
    [r.userId, r.key, r.fingerprint, r.artifactId, r.artifactId],
  );
  return result.changes === 1;
}
