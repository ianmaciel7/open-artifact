/**
 * The Library API on the host (`/api/open-artifacts.*`), as the Shell and the home page call it: the person's
 * artifacts with their role on each, rename and per-person pins, trash and restore, the archive, an uploaded
 * archive as a new artifact (decision 21), the Shell's boot, and Ask (a request into the owner's outbox).
 */

import { isHostedFileCopyType } from '@openartifactsai/protocol';
import { ARCHIVE_CONTENT_TYPE, askRequestText, type ArtifactDetail, type AskRequest, type CloudAskAnswer, type UpdateArtifactRequest, type WakeRequestItem } from '@openartifactsai/protocol';
import { newArtifactId, purgeArtifact } from '../catalog/catalog.ts';
import { NATIVE_TAR_PACKED_BYTES } from '@openartifactsai/protocol/tar';
import { importPrivateArchive, requirePrivateArchiveFolder, validateArchiveImportFields } from './archive-import.ts';
import { randomId, sha256Hex } from '../crypto.ts';
import { loadPrincipal, principalRef, type PrincipalRef } from '../authz/access.ts';
import { checkArtifactMove, folderRoles } from '../authz/folders.ts';
import { folderAsker, folderRoleOf } from './folders.ts';
import { effectiveRole, roleAtLeast } from '../authz/roles.ts';
import { httpError, json, readBody, readJson, type Router } from '../http.ts';
import type { ArtifactRole, ArtifactRow } from '../types.ts';
import type { GrantSubjectQuery } from '../catalog/catalog.ts';
import { emitEvent, eventBase, guards } from '../plugins/hooks.ts';
import { userInfo } from '../plugins/registry.ts';
import { IMPORT_MAX_BYTES, type AppCtx } from './services.ts';
import { emptyTrash, previewTrashEmpty, type TrashEmptyDeps } from './trash-empty.ts';
import { allInOrder, artifactView, artifactViewFor, cloudAgent, noArtifact, personOf, reach, shellBoot, signedIn, visit } from './views.ts';

/** Cap on a Library write's JSON body. */
export const LIBRARY_BODY_BYTES = 64 * 1024;
/** Longest title. */
export const MAX_TITLE = 200;

const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });
const refused = (message: string): Error => httpError('not_granted', message, { status: 403 });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** What Empty trash needs of the app (`trash-empty.ts`). */
export function trashEmptyDeps(ctx: AppCtx): TrashEmptyDeps {
  return {
    catalog: ctx.catalog,
    now: () => ctx.now(),
    log: (line) => ctx.log(line),
    ...(ctx.plugins ? { plugins: ctx.plugins } : {}),
    ...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
    ...(ctx.removeArtifact ? { removeArtifact: (id: string) => ctx.removeArtifact!(id) } : {}),
    gone: (id) => {
      ctx.access.invalidate(id);
      ctx.events.emit('artifact-changed', { id });
      ctx.events.emit('access-changed', { id });
    },
  };
}

/** The `id` of a JSON write body. */
async function bodyWithId<T extends { id: string }>(request: Request): Promise<T> {
  const body = await readJson<unknown>(request, LIBRARY_BODY_BYTES);
  if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('The body is {id, …}.');
  return body as unknown as T;
}

/** Whether the role may download the folder or export: anyone but a viewer, a viewer when the owner allows it. */
export function mayExport(role: ArtifactRole, artifact: Pick<ArtifactRow, 'settings'>): boolean {
  return role !== 'viewer' || artifact.settings.viewersCanExport;
}

/** Whether the role may ask the owner's agent: the owner, an editor when the owner allows it. */
export function mayAsk(role: ArtifactRole, artifact: Pick<ArtifactRow, 'settings'>): boolean {
  return role === 'owner' || (role === 'editor' && artifact.settings.editorsCanAskAgent);
}

/**
 * The artifacts a person (or their agent) can open, each with their role on it, the person's pin and whether it is
 * shared: what `AccessCache.role` answers row by row, worked out from one read ({@link Catalog.listArtifactsWithAccess})
 * so the number of queries does not grow with the list. The principal is loaded as the catalog has it now (decision
 * 15); `query` names who the grants are matched against. Without `trashed`, trashed artifacts are left out. Each
 * comes with the library folder it is in (`folderId`) when the person has a role on that folder, else `null`: an
 * artifact shared with them by itself is at their top level.
 */
export async function artifactsWithRoles(
  ctx: Pick<AppCtx, 'catalog' | 'config' | 'now'> & Partial<Pick<AppCtx, 'access' | 'plugins'>>,
  ref: PrincipalRef,
  query: GrantSubjectQuery,
  options: { trashed?: boolean } = {},
): Promise<Array<{ row: ArtifactRow; role: ArtifactRole; pinned: boolean; shared: boolean; folderId: string | null }>> {
  const [listed, principal] = await Promise.all([
    ctx.catalog.listArtifactsWithAccess(query, options),
    loadPrincipal(ctx.catalog, ctx.config, ref, { groupsOf: (id) => ctx.catalog.userGroups(id) }),
  ]);
  if (!principal) return [];
  // A plugin with `authz.role` may change each role, and one with `authz.artifacts` may add artifacts: one more
  // read for the access generation and one for the added rows, whatever the list's length.
  const access = ctx.access?.hasPluginRoles ? ctx.access : undefined;
  const rows: Array<ArtifactRow & { hasGrants: boolean; folderId?: string | null }> = [...listed.rows];
  let generation = 1;
  if (ctx.plugins || access) {
    const [stamp, extra] = await Promise.all([
      access ? ctx.catalog.accessStamp() : undefined,
      ctx.plugins?.hasArtifactsHook && !options.trashed ? ctx.plugins.extraArtifacts(principal) : [],
    ]);
    if (stamp) generation = stamp.generation;
    const listedIds = new Set(rows.map((row) => row.id));
    const missing = extra.filter((id) => !listedIds.has(id));
    if (missing.length > 0) {
      for (const row of (await ctx.catalog.getArtifacts(missing)).values()) rows.push({ ...row, hasGrants: true }); // a plugin shares it
    }
  }
  const now = ctx.now();
  // The person's role on each folder, worked out once a folder from the same read.
  const folderRole = folderRoles(principal, listed.folders, ctx.config, now);
  const out: Array<{ row: ArtifactRow; role: ArtifactRole; pinned: boolean; shared: boolean; folderId: string | null }> = [];
  for (const { hasGrants, folderId: filedIn, ...row } of rows) {
    // Shared through a link the person opened (decision 20): only while that link still works.
    const userLinks = listed.guests.filter((guest) => guest.artifactId === row.id).map((guest) => guest.linkId);
    const links = userLinks.length > 0 ? listed.links.filter((link) => link.artifactId === row.id) : [];
    const folder = filedIn ? folderRole(filedIn) : null;
    const hostRole = effectiveRole(principal, row, listed.grants, ctx.config, { links, userLinks, now, folder });
    if (!options.trashed && row.trashedAt !== null) continue;
    const role = access ? await access.pluginRole(principal, row, hostRole ?? null, generation) : hostRole;
    if (!role) continue;
    out.push({ row, role, pinned: listed.pins.has(row.id), shared: row.generalAccess !== 'restricted' || hasGrants, folderId: folder?.role ? filedIn! : null });
  }
  if (rows.length > listed.rows.length) out.sort((a, b) => (a.row.updatedAt < b.row.updatedAt ? 1 : a.row.updatedAt > b.row.updatedAt ? -1 : 0));
  return out;
}

/** Registers the Library routes. */
export function libraryRoutes(router: Router<AppCtx>): void {
  router.get('/api/open-artifacts.artifacts.creatable', async (request, ctx) => {
    await signedIn(request, ctx);
    return json({ types: (ctx.creation?.types() ?? []).map((type) => ({ ...type, enabled: true, runnable: true })), ...(ctx.copyPage && ctx.removeArtifact ? { copyPages: true, copyPortableArtifacts: true, copyAllTypes: true } : {}) });
  });

  router.post('/api/open-artifacts.artifacts.create', async (request, ctx) => {
    const { principal, person } = await folderAsker(request, ctx);
    if (!ctx.creation) throw httpError('unsupported', 'This host does not offer web creation.', { status: 404 });
    const body = await readJson<unknown>(request, LIBRARY_BODY_BYTES);
    if (!isRecord(body) || typeof body.type !== 'string') throw invalid('Choose an installed artifact type.');
    const type = ctx.creation.types().find((item) => item.id === body.type);
    if (!type) throw invalid('This artifact type is not available on this host.');
    if (body.title !== undefined && typeof body.title !== 'string') throw invalid('title must be a string.');
    if (body.folderId !== undefined && body.folderId !== null && typeof body.folderId !== 'string') throw invalid('folderId must be a string or null.');
    const folderId = typeof body.folderId === 'string' ? body.folderId : null;
    if (folderId !== null) {
      const target = await folderRoleOf(ctx, principal, folderId);
      checkArtifactMove({ role: 'owner', to: folderId, toRole: target.role });
    }
    const title = (typeof body.title === 'string' ? body.title.trim() : '') || type.title;
    if (title.length > MAX_TITLE) throw invalid('The title is too long.');
    await guards.create(ctx, principal, { type: type.id, title, via: 'library' });
    const id = newArtifactId(ctx.now());
    await ctx.creation.scaffold({ id, type: type.id, title });
    const row = await ctx.catalog.createArtifact({ id, type: type.id, title, ownerUser: person.id, folderId });
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: person.id, artifactId: id, action: 'artifact.create', detail: { type: type.id, via: 'library' } });
    emitEvent(ctx, 'artifact.created', { ...eventBase(row, principal), via: 'library' });
    ctx.events.emit('artifact-changed', { id });
    return json(await artifactViewFor(ctx, row, 'owner', person));
  });

  // A native file-backed copy uses the same internal, manifest-verified room transfer as hosted MCP.
  // The destination is not published until the transfer and access checks succeed.
  router.post('/api/open-artifacts.artifacts.copy', async (request, ctx) => {
    const { principal, person } = await folderAsker(request, ctx);
    const copyPage = ctx.copyPage;
    const removeArtifact = ctx.removeArtifact;
    if (!copyPage || !removeArtifact) throw httpError('unsupported', 'This host does not offer file-backed artifact copy.', { status: 404 });
    const body = await bodyWithId<{ id: string; title?: unknown; folderId?: unknown; copyKey?: unknown }>(request);
    const { access } = await reach(request, ctx, body.id);
    const artifact = access.artifact;
    if (access.role !== 'owner' || artifact.ownerUser !== person.id) throw refused('Only the actual owner can copy an artifact.');
    if (!isHostedFileCopyType(artifact.type)) throw invalid('This type does not offer hosted file-backed copy.');
    if (typeof body.copyKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.copyKey)) throw invalid('A valid copy key is required.');
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > MAX_TITLE) throw invalid('Choose a nonempty title of at most 200 characters.');
    if (body.folderId !== null && (typeof body.folderId !== 'string' || !body.folderId)) throw invalid('Choose a library folder or the library root.');
    const title = body.title.trim();
    const folderId = body.folderId;
    if (folderId !== null) {
      const target = await folderRoleOf(ctx, principal, folderId);
      if (!target.folder || !target.role) throw httpError('not_found', 'No such library folder.', { status: 404 });
      if (target.folder.ownerUser !== person.id || target.facts.folders.some((f) => f.generalAccess !== 'restricted') || target.facts.grants.length) {
        throw refused('Choose a private library folder you own.');
      }
    }
    const keyHash = await sha256Hex(JSON.stringify([artifact.type === 'page' ? 'web-page-copy-v1' : 'web-native-copy-v1', person.id, artifact.id, body.copyKey, title, folderId]));
    const id = artifact.id.slice(0, 13) + keyHash.slice(0, 16);
    if (id === artifact.id) throw httpError('conflict', 'Copy identity collided.', { status: 409 });
    const existing = await ctx.catalog.getArtifact(id);
    if (existing) {
      if (existing.ownerUser !== person.id || existing.type !== artifact.type || existing.trashedAt !== null) throw httpError('conflict', 'The copy identity is already in use.', { status: 409 });
      return json(await artifactViewFor(ctx, existing, 'owner', person));
    }
    await guards.export(ctx, principal, artifact, { format: 'zip' });
    await guards.create(ctx, principal, { type: artifact.type, title, via: 'library' });
    const result = await copyPage({ source: artifact.id, id, title, ...(artifact.type === 'page' ? {} : { type: artifact.type }) });
    let row: ArtifactRow;
    try {
      const current = await reach(request, ctx, artifact.id);
      if (current.access.role !== 'owner' || current.access.artifact.ownerUser !== person.id || current.access.artifact.grantsVersion !== artifact.grantsVersion) {
        throw httpError('conflict', 'The source access changed while copying.', { status: 409 });
      }
      row = await ctx.catalog.createArtifact({ id, type: artifact.type, title, ownerUser: person.id, privateFolderId: folderId });
    } catch (error) {
      if (!(await ctx.catalog.getArtifact(id))) await removeArtifact(id).catch((cleanup) => ctx.log(`library: could not remove unpublished copy ${id}: ${String(cleanup)}`));
      throw error;
    }
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: person.id, artifactId: id, action: 'artifact.copy', detail: { source: artifact.id, folderId, ...result } });
    emitEvent(ctx, 'artifact.created', { ...eventBase(row, principal), via: 'library' });
    ctx.events.emit('artifact-changed', { id });
    return json(await artifactViewFor(ctx, row, 'owner', person));
  });

  router.get('/api/open-artifacts.artifacts', async (request, ctx) => {
    const { auth, person } = await signedIn(request, ctx);
    const trashed = new URL(request.url).searchParams.get('trashed') === '1';
    const query = { id: person.id, email: person.email ?? null, emailVerified: person.emailVerified === true, ...(person.groups ? { groups: person.groups } : {}) };
    const artifacts = (await artifactsWithRoles(ctx, principalRef(auth.principal), query, { trashed })).map(({ row, role, pinned, shared, folderId }) => artifactView(ctx, row, role, { pinned, shared, folderId }));
    const headers = auth.setCookie ? { 'set-cookie': auth.setCookie } : undefined;
    return json({ artifacts }, headers ? { headers } : {});
  });

  router.get('/api/open-artifacts.artifact', async (request, ctx) => {
    const id = new URL(request.url).searchParams.get('id') ?? '';
    const { access, principal } = await reach(request, ctx, id);
    // Independent reads, asked for together. Where what its pages sent to the owner's agent stands: the Ask pane
    // follows its own requests by id.
    const [view, requests, agent] = await allInOrder([
      artifactViewFor(ctx, access.artifact, access.role, personOf(principal)),
      mayAsk(access.role, access.artifact) ? ctx.catalog.requestsOf(id) : Promise.resolve([]),
      cloudAgent(ctx, access.artifact.ownerUser),
    ] as const);
    // The folder's size is the platform's; the catalog does not keep it.
    const detail: ArtifactDetail = { ...view, bytes: 0, agent, ...(requests.length ? { requests } : {}) };
    return json(detail);
  });

  router.get('/api/open-artifacts.artifacts.boot', async (request, ctx) => {
    const id = new URL(request.url).searchParams.get('id') ?? '';
    const { access } = await reach(request, ctx, id);
    return json(await shellBoot(ctx, access.artifact, access.principal, access.role));
  });

  router.post('/api/open-artifacts.artifacts.update', async (request, ctx) => {
    const body = await bodyWithId<UpdateArtifactRequest>(request);
    const { access, principal } = await reach(request, ctx, body.id);
    const person = personOf(principal);
    if (body.title !== undefined) {
      if (typeof body.title !== 'string') throw invalid('title is a string.');
      if (!roleAtLeast(access.role, 'editor')) throw refused('Only its owner and editors rename an artifact.');
      const title = body.title.trim().slice(0, MAX_TITLE);
      if (!title) throw invalid('The title is empty.');
      if (title !== access.artifact.title) {
        await ctx.catalog.touchArtifact(access.artifact.id, { title });
        ctx.events.emit('artifact-changed', { id: access.artifact.id });
        emitEvent(ctx, 'artifact.changed', { ...eventBase({ ...access.artifact, title }, principal), changes: { title } });
      }
    }
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== 'boolean') throw invalid('pinned is true or false.');
      if (!person) throw refused('Sign in to pin an artifact.');
      await ctx.catalog.setPinned(person.id, access.artifact.id, body.pinned);
    }
    const row = (await ctx.catalog.getArtifact(access.artifact.id)) ?? access.artifact;
    return json(await artifactViewFor(ctx, row, access.role, person));
  });

  router.post('/api/open-artifacts.artifacts.delete', async (request, ctx) => {
    const body = await bodyWithId<{ id: string }>(request);
    const { access, principal } = await reach(request, ctx, body.id);
    if (access.role !== 'owner' || principal.kind !== 'user') throw refused('Only its owner deletes an artifact.');
    await guards.delete(ctx, principal, access.artifact, { permanent: false });
    await ctx.catalog.trashArtifact(access.artifact.id);
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: principal.id, artifactId: access.artifact.id, action: 'artifact.trash' });
    await ctx.refreshAccess(access.artifact.id);
    ctx.events.emit('artifact-changed', { id: access.artifact.id });
    ctx.events.emit('access-changed', { id: access.artifact.id });
    emitEvent(ctx, 'artifact.trashed', eventBase(access.artifact, principal));
    // In the trash, not gone: the folder stays (there is no folder path to show on a host).
    return json({ deleted: access.artifact.id, folderKept: '' });
  });

  router.post('/api/open-artifacts.artifacts.restore', async (request, ctx) => {
    const body = await bodyWithId<{ id: string }>(request);
    const seen = await visit(request, ctx, body.id);
    // The owner still has a trashed artifact (and nobody else does).
    if (!seen.access || seen.access.role !== 'owner' || seen.principal.kind !== 'user') throw noArtifact(seen.principal);
    // Refused (409) while a permanent deletion holds it; false when it is not in the trash (any more): nothing changed.
    if (!(await ctx.catalog.restoreArtifact(seen.access.artifact.id))) throw httpError('conflict', 'The artifact is not in the trash.', { status: 409 });
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: seen.principal.id, artifactId: seen.access.artifact.id, action: 'artifact.restore' });
    await ctx.refreshAccess(seen.access.artifact.id);
    ctx.events.emit('artifact-changed', { id: seen.access.artifact.id });
    ctx.events.emit('access-changed', { id: seen.access.artifact.id });
    emitEvent(ctx, 'artifact.restored', eventBase(seen.access.artifact, seen.principal));
    const row = (await ctx.catalog.getArtifact(seen.access.artifact.id)) ?? seen.access.artifact;
    return json(await artifactViewFor(ctx, row, 'owner', seen.principal));
  });

  router.post('/api/open-artifacts.artifacts.purge', async (request, ctx) => {
    const body = await bodyWithId<{ id: string }>(request);
    const seen = await visit(request, ctx, body.id);
    // Only the owner, and only from the trash: deleting for good is the second step.
    if (!seen.access || seen.access.role !== 'owner' || seen.principal.kind !== 'user') throw noArtifact(seen.principal);
    if (seen.access.artifact.trashedAt === null) throw httpError('conflict', 'Move the artifact to the trash before deleting it for good.', { status: 409 });
    if (!ctx.removeArtifact) throw httpError('unsupported', 'This host cannot delete artifacts for good.', { status: 501 });
    const id = seen.access.artifact.id;
    await guards.delete(ctx, seen.principal, seen.access.artifact, { permanent: true });
    // Claimed with what was checked above: a restore since then keeps it (409), and a restore from now on is refused.
    const seenRow = seen.access.artifact;
    const outcome = await purgeArtifact(ctx.catalog, (artifactId) => ctx.removeArtifact!(artifactId), {
      id,
      actor: { kind: 'user', id: seen.principal.id },
      reason: 'owner',
      expect: { owner: seenRow.ownerUser, trashedAt: seenRow.trashedAt ?? undefined, grantsVersion: seenRow.grantsVersion },
    });
    if (outcome.status === 'gone') throw httpError('not_found', 'The artifact is not there any more.', { status: 404 });
    if (outcome.status === 'conflict') throw httpError('conflict', 'The artifact was restored or is being deleted already.', { status: 409 });
    // The object or folder is gone: forget cached answers rather than asking it to refresh.
    ctx.access.invalidate(id);
    ctx.events.emit('artifact-changed', { id });
    ctx.events.emit('access-changed', { id });
    emitEvent(ctx, 'artifact.deleted', { ...eventBase(seen.access.artifact, seen.principal), reason: 'owner' });
    return json({ purged: id });
  });

  router.post('/api/open-artifacts.trash.empty', async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    const body = await readJson<unknown>(request, LIBRARY_BODY_BYTES);
    if (!isRecord(body)) throw invalid('The body is {plan?, confirm?}.');
    const trash = trashEmptyDeps(ctx);
    if (body.plan === undefined) return json(await previewTrashEmpty(trash, person.id));
    return json(await emptyTrash(trash, person, { plan: body.plan, confirm: body.confirm }));
  });

  router.get('/api/open-artifacts.artifact.archive', async (request, ctx) => {
    const id = new URL(request.url).searchParams.get('id') ?? '';
    const { access, principal } = await reach(request, ctx, id);
    if (!mayExport(access.role, access.artifact)) throw refused('The owner does not let viewers download this artifact.');
    await guards.export(ctx, principal, access.artifact, { format: 'zip' });
    return ctx.archive(access.artifact.id, request.method === 'HEAD' ? 'HEAD' : 'GET', { forOthers: access.role !== 'owner' });
  });

  router.post('/api/open-artifacts.artifacts.import', async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const tarGzip = type === 'application/gzip' || type === 'application/x-gzip';
    if (!tarGzip && type !== ARCHIVE_CONTENT_TYPE && type !== 'application/x-zip-compressed') {
      throw httpError('invalid_argument', 'Send a native ZIP (application/zip) or TAR.GZ (application/gzip) artifact archive.', { status: 415 });
    }
    const query = new URL(request.url).searchParams;
    const folderId = query.get('folderId');
    if (folderId !== null && (!folderId || query.getAll('folderId').length !== 1)) throw invalid('Choose one library folder or omit folderId for the library root.');
    await requirePrivateArchiveFolder(ctx, person, folderId);
    const expected = request.headers.get('x-open-artifacts-sha256');
    const key = request.headers.get('idempotency-key');
    validateArchiveImportFields(expected, key);
    const maxBytes = ctx.importMaxBytes ?? IMPORT_MAX_BYTES;
    const bytes = await readBody(request, tarGzip ? Math.min(maxBytes, NATIVE_TAR_PACKED_BYTES) : maxBytes);
    const { row, digest, replayed } = await importPrivateArchive(ctx, {
      events: ctx.events, typeInfo: ctx.typeInfo, removeArtifact: ctx.removeArtifact,
      unpack: (id, payload, format) => ctx.importArchive(id, payload, format === 'tar.gz'),
    }, person, { bytes, format: tarGzip ? 'tar.gz' : 'zip', folderId, expected, key });
    return json(await artifactViewFor(ctx, row, 'owner', person), { status: replayed ? 200 : 201, headers: {
      ...(digest ? { 'x-open-artifacts-sha256': digest } : {}),
      ...(replayed ? { 'x-open-artifacts-import-replayed': 'true' } : {}),
    } });
  });

  router.post('/api/open-artifacts.artifacts.ask', async (request, ctx) => {
    const body = await bodyWithId<AskRequest>(request);
    const { access, principal } = await reach(request, ctx, body.id);
    if (!mayAsk(access.role, access.artifact)) throw refused(access.role === 'editor' ? 'The owner does not let editors ask their agent.' : 'Only its owner and editors ask the agent.');
    const text = askRequestText(body.text);
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : undefined;
    await guards.ask(ctx, principal, access.artifact, { text, ...(label ? { label } : {}) });
    const sentAt = ctx.now().toISOString();
    const requestItem: WakeRequestItem = { id: randomId('ask', 8), text, sentAt, ...(label ? { label } : {}) };
    const person = personOf(principal);
    const from = { name: person?.name ?? 'Guest', role: access.role };
    emitEvent(ctx, 'agent.requested', { ...eventBase(access.artifact, principal), owner: access.artifact.ownerUser, text, ...(label ? { label } : {}) });
    if (ctx.plugins) {
      // A plugin with `wake.deliver` may hand the request on itself (a chat bot, a queue): then no outbox entry.
      const owner = await ctx.catalog.getUser(access.artifact.ownerUser);
      const delivered = owner
        ? await ctx.plugins.deliverWake({ artifact: access.artifact, owner: userInfo(owner), payload: { kind: 'wake', requests: [{ ...requestItem, sentAt }] }, from: { ...from, ...(person ? { userId: person.id } : {}) } })
        : false;
      if (delivered) {
        const answer: CloudAskAnswer = { via: 'link', status: 'delivered', id: requestItem.id };
        return json(answer);
      }
    }
    await ctx.catalog.appendOutbox({
      artifactId: access.artifact.id,
      toUser: access.artifact.ownerUser,
      kind: 'wake',
      // The Ask pane sends only what the person typed: all of it is their own words (`wake.request.parts`).
      payload: { requests: [{ ...requestItem, userText: text }], from },
    });
    ctx.events.emit('outbox', { userId: access.artifact.ownerUser });
    // Kept in the outbox either way; a connected computer is told at once (the outbox event above reaches its stream).
    const online = await Promise.resolve(ctx.linkOnline?.(access.artifact.ownerUser) ?? false).catch(() => false);
    const answer: CloudAskAnswer = { via: 'link', status: online ? 'delivered' : 'inbox', id: requestItem.id };
    return json(answer);
  });
}
