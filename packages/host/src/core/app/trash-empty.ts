/**
 * Empty trash: the one operation the Library (`trash.empty`), the Link (`link/trash.empty`, the command line's
 * `open-artifacts trash empty`) and the agent tools (`Artifact empty_trash`) share, on the Node host and the Worker
 * alike.
 *
 * Two steps. The preview lists the caller's own trashed artifacts and gives a `plan` naming exactly those, each with
 * the `trashedAt` and `grantsVersion` it has now. The confirmation takes that plan back and deletes each one for good
 * through {@link purgeArtifact}, the same path as "Delete forever" and the trash's timer: it is claimed first with what
 * the plan saw (so one restored, sent to the trash again, someone else's, or added after the preview is kept, and a
 * restore while it is being deleted is refused instead of lost), the site's plugins are asked (`artifact.delete`,
 * permanent), its bytes go, then its rows. Each artifact has its own result; one that fails does not stop the others.
 * Repeating a confirmation is safe: what went already is `gone`, and is not counted again.
 */

import type { TrashEmptyItem, TrashEmptyItemResult, TrashEmptyPreview, TrashEmptyResult } from '@openartifactsai/protocol';
import { purgeArtifact } from '../catalog/trash.ts';
import { sha256Hex } from '../crypto.ts';
import { httpError, type BaseCtx } from '../http.ts';
import { emitEvent, eventBase, guards } from '../plugins/hooks.ts';
import type { Principal } from '../types.ts';

/** Most artifacts one plan names (a larger trash is emptied in more than one go: `more`). */
export const TRASH_EMPTY_MAX = 500;
/** How long a preview's plan may be confirmed. */
export const TRASH_PLAN_TTL_MS = 30 * 60_000;

/** What Empty trash needs of a host. */
export interface TrashEmptyDeps extends Pick<BaseCtx, 'catalog' | 'now' | 'plugins' | 'waitUntil' | 'log'> {
  /** Deletes an artifact's bytes; absent where the host cannot delete for good (501). */
  removeArtifact?: (id: string) => Promise<void>;
  /** An artifact went for good: forget cached access and tell the streams. */
  gone(id: string): void;
}

/** One planned artifact: its id, and the `trashedAt` and `grantsVersion` it had in the preview. */
type PlanEntry = [id: string, trashedAt: string, grantsVersion: number];

interface PlanBody {
  v: 1;
  owner: string;
  at: string;
  items: PlanEntry[];
}

const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });

const toBase64Url = (text: string): string => {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64Url = (text: string): string => {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
};

/** The digest of a plan's artifacts: their ids and trash times, in order (the owner's, so another's never matches). */
async function digestOf(owner: string, items: readonly PlanEntry[]): Promise<string> {
  return sha256Hex(JSON.stringify([owner, items.map(([id, trashedAt, version]) => [id, trashedAt, version])]));
}

/** The owner whose trash a principal empties: a person's own, an agent's person's; null for anyone else. */
export function trashOwnerOf(principal: Principal): string | null {
  if (principal.kind === 'user') return principal.id;
  if (principal.kind === 'agent') return principal.user.id;
  return null;
}

/** The preview: the owner's trashed artifacts (at most {@link TRASH_EMPTY_MAX}) and a plan for exactly those. */
export async function previewTrashEmpty(deps: Pick<TrashEmptyDeps, 'catalog' | 'now'>, owner: string): Promise<TrashEmptyPreview> {
  const trashed = (await deps.catalog.listArtifactsFor({ id: owner, email: null, emailVerified: false }, { trashed: true })).filter((row) => row.ownerUser === owner && row.trashedAt !== null);
  const listed = trashed.slice(0, TRASH_EMPTY_MAX);
  const entries: PlanEntry[] = listed.map((row) => [row.id, row.trashedAt!, row.grantsVersion]);
  const now = deps.now();
  const body: PlanBody = { v: 1, owner, at: now.toISOString(), items: entries };
  const items: TrashEmptyItem[] = listed.map((row) => ({ id: row.id, title: row.title, type: row.type, trashedAt: row.trashedAt! }));
  return {
    dryRun: true,
    count: items.length,
    items,
    plan: entries.length ? toBase64Url(JSON.stringify(body)) : '',
    digest: await digestOf(owner, entries),
    expiresAt: new Date(now.getTime() + TRASH_PLAN_TTL_MS).toISOString(),
    more: trashed.length > listed.length,
  };
}

/** Reads a plan back: refused when it is not one, not the owner's, or expired. */
export function readTrashPlan(plan: unknown, owner: string, now: Date): PlanEntry[] {
  if (typeof plan !== 'string' || !plan) throw invalid('plan: the plan of an Empty trash preview (call it without plan first).');
  let body: Partial<PlanBody>;
  try {
    body = JSON.parse(fromBase64Url(plan)) as Partial<PlanBody>;
  } catch {
    throw invalid('plan is not the plan of an Empty trash preview.');
  }
  if (body?.v !== 1 || typeof body.owner !== 'string' || typeof body.at !== 'string' || !Array.isArray(body.items)) throw invalid('plan is not the plan of an Empty trash preview.');
  if (body.owner !== owner) throw httpError('not_granted', 'This plan is for another person’s trash.', { status: 403 });
  const at = Date.parse(body.at);
  if (!Number.isFinite(at) || now.getTime() - at > TRASH_PLAN_TTL_MS || at - now.getTime() > 60_000) {
    throw httpError('conflict', 'This Empty trash preview has expired.', { status: 409, fix: 'Preview again (without plan), then confirm the new plan.' });
  }
  if (body.items.length > TRASH_EMPTY_MAX) throw invalid(`A plan names at most ${TRASH_EMPTY_MAX} artifacts.`);
  const seen = new Set<string>();
  return body.items.map((entry) => {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string' || !Number.isInteger(entry[2]) || seen.has(entry[0])) {
      throw invalid('plan is not the plan of an Empty trash preview.');
    }
    seen.add(entry[0]);
    return [entry[0], entry[1], entry[2]] as PlanEntry;
  });
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Deletes for good the artifacts a preview's plan names, as `principal` (their owner, or the owner's agent): each one
 * checked again, claimed, guarded and deleted on its own (module comment). 501 where the host cannot delete for good.
 */
export async function emptyTrash(deps: TrashEmptyDeps, principal: Principal, input: { plan: unknown; confirm: unknown }): Promise<TrashEmptyResult> {
  const owner = trashOwnerOf(principal);
  if (!owner) throw httpError('not_granted', 'Sign in to empty your trash.', { status: 403 });
  if (input.confirm !== true) throw invalid('Deleting for good cannot be undone: pass confirm: true with the plan of a preview.');
  const entries = readTrashPlan(input.plan, owner, deps.now());
  const removeArtifact = deps.removeArtifact;
  if (!removeArtifact) throw httpError('unsupported', 'This host cannot delete artifacts for good.', { status: 501 });
  const digest = await digestOf(owner, entries);
  const results: TrashEmptyItemResult[] = [];
  for (const [id, trashedAt, grantsVersion] of entries) {
    const row = await deps.catalog.getArtifact(id);
    // Only what is still the owner's, in the trash, as the preview saw it.
    if (!row || row.ownerUser !== owner) {
      results.push({ id, title: row && row.ownerUser === owner ? row.title : '', status: 'gone' });
      continue;
    }
    if (row.trashedAt === null || row.trashedAt !== trashedAt || row.grantsVersion !== grantsVersion) {
      results.push({ id, title: row.title, status: 'conflict', message: row.trashedAt === null ? 'It was restored since the preview.' : 'It changed since the preview.' });
      continue;
    }
    try {
      await guards.delete(deps, principal, row, { permanent: true });
    } catch (error) {
      results.push({ id, title: row.title, status: 'refused', message: messageOf(error) });
      continue;
    }
    try {
      const outcome = await purgeArtifact(deps.catalog, removeArtifact, {
        id,
        actor: { kind: principal.kind === 'agent' ? 'agent' : 'user', id: principal.kind === 'agent' ? principal.id : owner },
        reason: 'empty_trash',
        expect: { owner, trashedAt, grantsVersion },
      });
      if (outcome.status === 'purged') {
        results.push({ id, title: row.title, status: 'purged' });
        deps.gone(id);
        emitEvent(deps, 'artifact.deleted', { ...eventBase(row, principal), reason: 'owner' });
      } else if (outcome.status === 'gone') {
        results.push({ id, title: row.title, status: 'gone' });
      } else {
        results.push({ id, title: row.title, status: 'conflict', message: outcome.artifact.trashedAt === null ? 'It was restored since the preview.' : 'Another deletion of it is under way, or it changed since the preview.' });
      }
    } catch (error) {
      deps.log(`trash: emptying, deleting ${id} failed: ${messageOf(error)}`);
      results.push({ id, title: row.title, status: 'failed', message: messageOf(error) });
    }
  }
  const purged = results.filter((r) => r.status === 'purged').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const kept = results.filter((r) => r.status !== 'purged' && r.status !== 'gone').length;
  await deps.catalog.appendAudit({
    actorKind: principal.kind === 'agent' ? 'agent' : 'user',
    actorId: principal.kind === 'agent' ? principal.id : owner,
    action: 'trash.empty',
    detail: { owner, digest, planned: entries.length, purged, kept, failed },
  });
  return { dryRun: false, digest, purged, kept, failed, results };
}
