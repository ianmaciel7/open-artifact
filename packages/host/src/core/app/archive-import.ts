import { releaseUnpublishedArchiveImport, reserveArchiveImport, validArchiveImportKey, type ArchiveImportIntent, type ArchiveImportReservation } from '../catalog/archive-imports.ts';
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
    const claim = await reserveArchiveImport(ctx.catalog.driver, owner, key, { folderId, format, sha256: digest, requestedType: input.requireType, requestedTitle: input.requestedTitle }, id);
    if (claim.kind === 'conflict') throw httpError('conflict', 'This import key belongs to a different archive or destination.', { status: 409 });
    if (claim.kind === 'existing') {
      const prior = await ctx.catalog.getArtifact(claim.reservation.artifactId);
      if (!prior) throw httpError('conflict', 'This import is pending or unavailable. No second artifact was created.', { status: 409 });
      if (prior.ownerUser !== owner || prior.trashedAt !== null || await ctx.catalog.artifactFolderId(prior.id) !== folderId) {
        throw httpError('conflict', 'The original import is no longer in the chosen folder. No second artifact was created.', { status: 409 });
      }
      if (input.requireType && prior.type !== input.requireType) throw httpError('conflict', 'The original import is a different artifact type.');
      return { row: prior, digest, replayed: true };
    }
    reservation = claim.reservation;
  }
  let imported: Awaited<ReturnType<ArchiveImportServices['unpack']>>;
  let row: ArtifactRow;
  try {
    imported = await deps.unpack(id, bytes, format);
    const title = (input.requestedTitle ?? imported.title).trim().slice(0, 200) || 'Untitled';
    if (!deps.typeInfo(imported.type)) throw httpError('unsupported', `The ${imported.type} type is not installed on this host.`, { status: 400 });
    if (input.requireType && imported.type !== input.requireType) throw httpError('invalid_argument', 'The archive is a different artifact type.');
    await guards.create(ctx, principal, { type: imported.type, title, via: 'import' });
    // Re-check owner and private ancestry in the single catalog write that makes the artifact visible.
    row = await ctx.catalog.createArtifact({ id, type: imported.type, title, ownerUser: owner, privateFolderId: folderId });
  } catch (error) {
    await (async () => {
      // Never touch a published artifact after an uncertain catalog outcome.
      if (!deps.removeArtifact || await ctx.catalog.getArtifact(id)) return;
      await deps.removeArtifact(id);
      if (reservation) await releaseUnpublishedArchiveImport(ctx.catalog.driver, reservation);
    })().catch((cleanup) => ctx.log(`archive: could not remove unpublished import ${id}: ${String(cleanup)}`));
    throw error;
  }
  await ctx.catalog.appendAudit({ actorKind: principal.kind, actorId: principal.id, artifactId: id, action: 'artifact.import',
    detail: { type: imported.type, bytes: bytes.byteLength, format, folderId, ...(digest ? { sha256: digest } : {}) } });
  deps.events.emit('artifact-changed', { id });
  emitEvent(ctx, 'artifact.created', { ...eventBase(row, principal), via: 'import' });
  return { row, digest, replayed: false };
}
