import { findArchiveImport, markArchiveImportCommitted, releaseUnpublishedArchiveImport, reserveArchiveImport, validArchiveImportKey, type ArchiveImportIntent, type ArchiveImportReservation } from '../catalog/archive-imports.ts';
import { newArtifactId } from '../catalog/catalog.ts';
import { sha256Hex } from '../crypto.ts';
import { httpError, type BaseCtx } from '../http.ts';
import { emitEvent, eventBase, guards } from '../plugins/hooks.ts';
import type { AgentPrincipal, ArtifactRow, UserPrincipal } from '../types.ts';
import { folderRoleOf } from './folders.ts';
import type { AppServices } from './services.ts';

export type ArchiveImportServices = Pick<AppServices, 'events' | 'typeInfo' | 'removeArtifact'> & {
  /** Bytes already bounded by the entry point. The platform validates paths, payload and installed type markers. */
  unpack(id: string, bytes: Uint8Array, format: ArchiveImportIntent['format']): Promise<{ type: string; title: string }>;
};

export function validateArchiveImportFields(expected: string | null, key: string | null): void {
  if (expected !== null && !/^[0-9a-f]{64}$/i.test(expected)) throw httpError('invalid_argument', 'The expected archive SHA-256 must be 64 hexadecimal characters.');
  if (key !== null && !validArchiveImportKey(key)) throw httpError('invalid_argument', 'The idempotency key must be 8–128 ASCII letters, numbers or ._:-.');
}

/** Fail before reading a remote attachment if the requested destination is not a private folder the caller owns. */
export async function requirePrivateArchiveFolder(ctx: BaseCtx, principal: AgentPrincipal | UserPrincipal, folderId: string | null): Promise<void> {
  if (folderId === null) return;
  const owner = principal.kind === 'agent' ? principal.user.id : principal.id;
  const target = await folderRoleOf(ctx, principal, folderId);
  if (!target.folder || !target.role) throw httpError('not_found', 'No such library folder.', { status: 404 });
  if (target.folder.ownerUser !== owner || target.facts.folders.some((f) => f.generalAccess !== 'restricted') || target.facts.grants.length) {
    throw httpError('not_granted', 'Choose a private library folder you own.', { status: 403 });
  }
}

const pending = (retryAfterMs: number): Error => httpError('conflict', 'This import is still in progress under the same idempotency key. No second artifact was created.', {
  status: 409, fix: `Retry with the same idempotency key in ${Math.max(1, Math.ceil(retryAfterMs / 1000))} seconds.`,
});

/** A committed import, replayed only while it is still the caller's, untrashed, in the requested folder and type. */
async function committedImport(ctx: BaseCtx, owner: string, artifactId: string, folderId: string | null, requireType: string | undefined): Promise<ArtifactRow> {
  const prior = await ctx.catalog.getArtifact(artifactId);
  if (!prior) throw httpError('conflict', 'The artifact this import key made was deleted. No second artifact was created; use a new key to import again.', { status: 409 });
  if (prior.ownerUser !== owner || prior.trashedAt !== null || await ctx.catalog.artifactFolderId(prior.id) !== folderId) {
    throw httpError('conflict', 'The original import is no longer in the chosen folder. No second artifact was created.', { status: 409 });
  }
  if (requireType && prior.type !== requireType) throw httpError('conflict', 'The original import is a different artifact type.', { status: 409 });
  return prior;
}

/**
 * The canonical request's status before any bytes are read: with its SHA-256 and key, a committed import is replayed
 * (no download, no unpack), a conflicting or live pending key is refused. Null when the request should go ahead.
 * The destination is checked first, as for an import.
 */
export async function replayArchiveImport(
  ctx: BaseCtx,
  principal: AgentPrincipal | UserPrincipal,
  input: { folderId: string | null; expected: string; key: string; requireType?: string; requestedTitle?: string },
): Promise<{ row: ArtifactRow; digest: string; replayed: true } | null> {
  validateArchiveImportFields(input.expected, input.key);
  await requirePrivateArchiveFolder(ctx, principal, input.folderId);
  const owner = principal.kind === 'agent' ? principal.user.id : principal.id;
  const sha256 = input.expected.toLowerCase();
  const status = await findArchiveImport(ctx.catalog.driver, owner, input.key, { folderId: input.folderId, sha256, requestedType: input.requireType, requestedTitle: input.requestedTitle }, ctx.now());
  if (status.kind === 'none') return null;
  if (status.kind === 'conflict') throw httpError('conflict', 'This import key belongs to a different archive or destination.', { status: 409 });
  if (status.kind === 'pending') throw pending(status.retryAfterMs);
  return { row: await committedImport(ctx, owner, status.artifactId, input.folderId, input.requireType), digest: sha256, replayed: true };
}

/** The same guarded store-to-catalog commit for browser uploads and explicitly selected chat attachments. */
export async function importPrivateArchive(
  ctx: BaseCtx,
  deps: ArchiveImportServices,
  principal: AgentPrincipal | UserPrincipal,
  input: {
    bytes: Uint8Array;
    format: ArchiveImportIntent['format'];
    folderId: string | null;
    expected: string | null;
    key: string | null;
    requireType?: string;
    requestedTitle?: string;
  },
): Promise<{ row: ArtifactRow; digest: string | null; replayed: boolean }> {
  const { bytes, format, folderId, expected, key } = input;
  validateArchiveImportFields(expected, key);
  await requirePrivateArchiveFolder(ctx, principal, folderId);
  if (bytes.byteLength === 0) throw httpError('invalid_argument', 'The archive is empty.');
  const digest = expected === null && key === null ? null : await sha256Hex(bytes);
  if (expected !== null && digest !== expected.toLowerCase()) throw httpError('invalid_argument', 'The archive does not match its SHA-256. Nothing was imported.');
  await guards.import(ctx, principal, { type: null, bytes: bytes.byteLength, via: 'library' });
  const owner = principal.kind === 'agent' ? principal.user.id : principal.id;
  const id = newArtifactId(ctx.now());
  let reservation: ArchiveImportReservation | undefined;
  if (key !== null && digest !== null) {
    const claim = await reserveArchiveImport(ctx.catalog.driver, owner, key, { folderId, format, sha256: digest, requestedType: input.requireType, requestedTitle: input.requestedTitle }, id, ctx.now());
    if (claim.kind === 'conflict') throw httpError('conflict', 'This import key belongs to a different archive or destination.', { status: 409 });
    if (claim.kind === 'pending') throw pending(claim.retryAfterMs);
    if (claim.kind === 'existing') return { row: await committedImport(ctx, owner, claim.reservation.artifactId, folderId, input.requireType), digest, replayed: true };
    reservation = claim.reservation;
    // An expired attempt never published (the claim says so); remove whatever it left before unpacking again.
    if (claim.stale && deps.removeArtifact && !await ctx.catalog.getArtifact(claim.stale)) {
      await deps.removeArtifact(claim.stale).catch((cleanup) => ctx.log(`archive: could not remove an expired import attempt ${claim.stale}: ${String(cleanup)}`));
    }
  }
  let imported: Awaited<ReturnType<ArchiveImportServices['unpack']>>;
  let row: ArtifactRow;
  try {
    imported = await deps.unpack(id, bytes, format);
    const title = (input.requestedTitle ?? imported.title).trim().slice(0, 200) || 'Untitled';
    if (!deps.typeInfo(imported.type)) throw httpError('unsupported', `The ${imported.type} type is not installed on this host.`, { status: 400 });
    if (input.requireType && imported.type !== input.requireType) throw httpError('invalid_argument', 'The archive is a different artifact type.');
    await guards.create(ctx, principal, { type: imported.type, title, via: 'import' });
    // Re-check owner, private ancestry and (for a keyed import) that our claim still holds, in the single catalog
    // write that makes the artifact visible.
    row = await ctx.catalog.createArtifact({ id, type: imported.type, title, ownerUser: owner, privateFolderId: folderId, ...(reservation ? { importClaim: { userId: owner, key: reservation.key } } : {}) });
  } catch (error) {
    await (async () => {
      // Never touch a published artifact after an uncertain catalog outcome.
      if (!deps.removeArtifact || await ctx.catalog.getArtifact(id)) return;
      await deps.removeArtifact(id);
      if (reservation) await releaseUnpublishedArchiveImport(ctx.catalog.driver, reservation);
    })().catch((cleanup) => ctx.log(`archive: could not remove unpublished import ${id}: ${String(cleanup)}`));
    throw error;
  }
  if (reservation) {
    // The artifact row is already the commit; the receipt outlives it. A failure here loses nothing.
    await markArchiveImportCommitted(ctx.catalog.driver, reservation, ctx.now()).catch((e) => ctx.log(`archive: could not record the import receipt for ${id}: ${String(e)}`));
  }
  await ctx.catalog.appendAudit({ actorKind: principal.kind, actorId: principal.id, artifactId: id, action: 'artifact.import',
    detail: { type: imported.type, bytes: bytes.byteLength, format, folderId, ...(digest ? { sha256: digest } : {}) } });
  deps.events.emit('artifact-changed', { id });
  emitEvent(ctx, 'artifact.created', { ...eventBase(row, principal), via: 'import' });
  return { row, digest, replayed: false };
}
