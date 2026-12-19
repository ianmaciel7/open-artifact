/** One reservation per account and import intent. The catalog artifact row is the commit record. */
import { sha256Hex } from '../crypto.ts';
import type { SqlDriver } from './driver.ts';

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
  | { kind: 'reserved' | 'existing'; reservation: ArchiveImportReservation }
  | { kind: 'conflict' };

export function validArchiveImportKey(key: string): boolean {
  return /^[A-Za-z0-9._:-]{8,128}$/.test(key);
}

/** Reserve before unpacking. An existing reservation must never start a second unpack. */
export async function reserveArchiveImport(
  driver: SqlDriver,
  userId: string,
  key: string,
  intent: ArchiveImportIntent,
  candidateId: string,
): Promise<ArchiveImportClaim> {
  if (!validArchiveImportKey(key)) throw new TypeError('Invalid archive import key.');
  const fingerprint = await sha256Hex(new TextEncoder().encode(JSON.stringify([
    intent.folderId, intent.format, intent.sha256.toLowerCase(), intent.requestedType ?? null, intent.requestedTitle ?? null,
  ])));
  const inserted = await driver.run(
    'INSERT INTO archive_import_requests (user_id, request_key, fingerprint, artifact_id) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, request_key) DO NOTHING',
    [userId, key, fingerprint, candidateId],
  );
  if (inserted.changes === 1) return { kind: 'reserved', reservation: { userId, key, fingerprint, artifactId: candidateId } };
  const prior = await driver.get<{ fingerprint: string; artifact_id: string }>(
    'SELECT fingerprint, artifact_id FROM archive_import_requests WHERE user_id = ? AND request_key = ?',
    [userId, key],
  );
  if (!prior || prior.fingerprint !== fingerprint) return { kind: 'conflict' };
  return { kind: 'existing', reservation: { userId, key, fingerprint, artifactId: prior.artifact_id } };
}

/**
 * Release only our claim, only after the caller confirms that unpacked storage is absent.
 * A catalog row is a committed import even if the HTTP reply was lost; never free its key.
 */
export async function releaseUnpublishedArchiveImport(driver: SqlDriver, r: ArchiveImportReservation): Promise<boolean> {
  const result = await driver.run(
    'DELETE FROM archive_import_requests WHERE user_id = ? AND request_key = ? AND fingerprint = ? AND artifact_id = ? AND NOT EXISTS (SELECT 1 FROM artifacts WHERE id = ?)',
    [r.userId, r.key, r.fingerprint, r.artifactId, r.artifactId],
  );
  return result.changes === 1;
}
