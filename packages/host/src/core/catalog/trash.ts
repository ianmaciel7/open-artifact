/**
 * Permanent deletion of trashed artifacts: by their owner (`artifacts.purge`) and on a timer, once they have been in
 * the trash `OA_TRASH_DAYS` days (default {@link DEFAULT_TRASH_DAYS}; `0` keeps them until their owner purges them).
 * The catalog rows go after the platform has deleted the bytes (`removeArtifact`), so a failed deletion is retried.
 */

import { ConfigError } from '../config.ts';
import type { Catalog } from './catalog.ts';
import type { ArtifactRow } from '../types.ts';

/** Days an artifact stays in the trash before the upkeep deletes it for good. */
export const DEFAULT_TRASH_DAYS = 30;
/** Most artifacts one upkeep run deletes (the next run takes the rest). */
export const TRASH_PURGE_BATCH = 50;

/** `OA_TRASH_DAYS`: whole days from 0 (never purge on a timer) to 3650; default {@link DEFAULT_TRASH_DAYS}. */
export function parseTrashDays(env: Record<string, string | undefined>): number {
  const text = env.OA_TRASH_DAYS?.trim();
  if (!text) return DEFAULT_TRASH_DAYS;
  const days = Number(text);
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw new ConfigError('OA_TRASH_DAYS', `must be a whole number of days from 0 to 3650 (0: never purge on a timer), not ${text}.`);
  return days;
}

/** How a permanent deletion of one artifact ended. */
export type PurgeOutcome =
  /** Deleted for good: its files, then its catalog rows, with an audit entry. */
  | { status: 'purged'; artifact: ArtifactRow }
  /** Not there any more (deleted already, or never there): nothing was done, and nothing is counted. */
  | { status: 'gone' }
  /**
   * Not the trashed artifact the caller meant any more (restored, trashed again, someone else's) or claimed by another
   * deletion: nothing was done.
   */
  | { status: 'conflict'; artifact: ArtifactRow };

/**
 * Deletes one trashed artifact for good: claims it ({@link Catalog.claimPurge}, so a restore meanwhile is refused and
 * never lost), removes its bytes (`removeArtifact`), then its catalog rows while the claim still holds, with an audit
 * entry. `expect` binds it to what the caller saw (its owner, its `trashedAt` and `grantsVersion`). A failure gives the
 * claim back for a retry (not for a restore: its files may be partly gone) and is thrown. The caller has checked who
 * may.
 */
export async function purgeArtifact(
  catalog: Catalog,
  removeArtifact: (id: string) => Promise<void>,
  input: {
    id: string;
    actor: { kind: 'user' | 'system' | 'agent'; id?: string };
    reason: 'owner' | 'expired' | 'empty_trash';
    expect?: { owner?: string; trashedAt?: string; grantsVersion?: number };
  },
): Promise<PurgeOutcome> {
  const artifact = await catalog.getArtifact(input.id);
  if (!artifact) return { status: 'gone' };
  const token = await catalog.claimPurge(input.id, input.expect ?? {});
  if (!token) {
    const now = await catalog.getArtifact(input.id);
    return now ? { status: 'conflict', artifact: now } : { status: 'gone' };
  }
  try {
    await removeArtifact(input.id);
    if (!(await catalog.deleteArtifact(input.id, { claim: token }))) {
      const now = await catalog.getArtifact(input.id);
      return now ? { status: 'conflict', artifact: now } : { status: 'gone' };
    }
  } catch (error) {
    await catalog.retryPurge(input.id, token).catch(() => undefined);
    throw error;
  }
  await catalog.appendAudit({
    actorKind: input.actor.kind,
    ...(input.actor.id ? { actorId: input.actor.id } : {}),
    artifactId: input.id,
    action: 'artifact.purge',
    detail: { reason: input.reason, title: artifact.title, type: artifact.type, owner: artifact.ownerUser, trashedAt: artifact.trashedAt },
  });
  return { status: 'purged', artifact };
}

/**
 * Deletes the artifacts trashed more than `days` days ago (at most {@link TRASH_PURGE_BATCH} a run); answers how many
 * went. `days` 0 does nothing. One that fails is logged and left for the next run; one restored after the list was
 * read is kept (each is claimed with the `trashedAt` the list read). `onPurged` hears each one deleted (the hosts tell
 * the plugins: `artifact.deleted`, reason `expired`).
 */
export async function purgeExpiredTrash(
  catalog: Catalog,
  removeArtifact: (id: string) => Promise<void>,
  options: { days: number; now?: Date; log?: (line: string) => void; limit?: number; onPurged?: (artifact: ArtifactRow) => void },
): Promise<number> {
  if (!(options.days > 0)) return 0;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - options.days * 24 * 3600_000).toISOString();
  let purged = 0;
  for (const artifact of await catalog.listTrashedBefore(cutoff, options.limit ?? TRASH_PURGE_BATCH)) {
    try {
      const outcome = await purgeArtifact(catalog, removeArtifact, {
        id: artifact.id,
        actor: { kind: 'system' },
        reason: 'expired',
        expect: { trashedAt: artifact.trashedAt!, grantsVersion: artifact.grantsVersion },
      });
      if (outcome.status !== 'purged') continue;
      purged++;
      options.onPurged?.(artifact);
    } catch (error) {
      options.log?.(`trash: deleting ${artifact.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return purged;
}
