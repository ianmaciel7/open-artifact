/**
 * Library folders on the site, as the Library API answers them (`/api/open-artifacts.folders*`, the same names as on
 * this computer's daemon): the folders a person sees, making, renaming, describing, pinning, deleting and moving them,
 * choosing a folder's home page, and moving an artifact into one.
 *
 * Who may do what is `authz/folders.ts`'s (`check*`, asked before the catalog writes); the tree's own rules are the
 * catalog's. A folder nobody gave the asker a role on is answered as one that does not exist (404). A move that
 * changes who can open what is moved (it joins or leaves shared folders) is answered `move_preview_required` with the
 * preview until the request confirms that preview's digest; the guard `folder.move` is asked once it is confirmed.
 *
 * After every write: `folders-changed` on the Library's event streams, and for each artifact whose access changed
 * (the catalog hands their ids back) `access-changed` and a refresh of its page connections; an artifact filed in
 * another folder comes as `artifact-changed` too.
 */

import {
  FOLDER_ERRORS,
  FOLDER_ID,
  FOLDER_LIMITS,
  folderDescription,
  folderInstructions,
  FOLDER_INSTRUCTIONS_MAX,
  LIBRARY_ROUTES,
  MOVE_REFUSAL_ERRORS,
  moveRefusal,
  type FolderMovePreview,
  type FolderView,
  type FoldersResponse,
  type FolderResponse,
  type DeleteFolderResult,
  type MoveToFolderResult,
} from '@openartifactsai/protocol';
import { loadPrincipal, principalRef } from '../authz/access.ts';
import { checkArtifactMove, checkFolderCreate, checkFolderInstructionsOwner, checkFolderMove, checkFolderOwner, folderRoles, folderViews, movePreview } from '../authz/folders.ts';
import type { GrantSubjectQuery } from '../catalog/catalog.ts';
import type { FolderFacts, FolderRow } from '../catalog/folders.ts';
import type { Authentication } from '../auth/session.ts';
import { httpError, json, readJson, type BaseCtx, type Router } from '../http.ts';
import { guards } from '../plugins/hooks.ts';
import type { ArtifactRole, ArtifactRow, Principal, UserPrincipal } from '../types.ts';
import type { AppCtx, AppServices } from './services.ts';
import { refreshArtifacts, type ShareCtx } from './share.ts';
import { live, personOf, signedIn } from './views.ts';

/**
 * What a folder write needs besides the base: what sharing needs (`ShareCtx`), and the app's access cache where there
 * is one (the Link's context has none: every cache drops an answer once the artifact's `grants_version` moves).
 */
export type FolderCtx = ShareCtx & Partial<Pick<AppServices, 'access'>>;

/** Cap on a folder write's JSON body. */
export const FOLDER_BODY_BYTES = 64 * 1024;

/** A Library API path. */
export const libraryPath = (route: string): string => `/api/open-artifacts.${route}`;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });
const noFolder = (): Error => httpError(FOLDER_ERRORS.notFound, 'No such folder, or it is not shared with you.', { status: 404 });
const NO_FACTS: FolderFacts = { folders: [], grants: [], links: [], guests: [] };

/** Who asks about folders: a signed-in person (an agent's user too), loaded as the catalog has them now. */
export interface FolderAsker {
  auth: Authentication;
  principal: Principal;
  person: UserPrincipal;
  /** Who folder shares are matched against. */
  query: GrantSubjectQuery;
}

/** What a person's shares are matched against. */
export function subjectQuery(person: UserPrincipal): GrantSubjectQuery {
  return { id: person.id, email: person.email ?? null, emailVerified: person.emailVerified === true, ...(person.groups ? { groups: person.groups } : {}) };
}

/** The signed-in asker (a 401 otherwise), their groups and site role read again as an artifact list does (decision 15). */
export async function folderAsker(request: Request, ctx: AppCtx): Promise<FolderAsker> {
  const { auth } = await signedIn(request, ctx);
  const principal = await loadPrincipal(ctx.catalog, ctx.config, principalRef(auth.principal), { groupsOf: (id) => ctx.catalog.userGroups(id) });
  const person = principal ? personOf(principal) : null;
  if (!principal || !person) throw httpError('unauthorized', 'Sign in first.', { status: 401 });
  return { auth, principal, person, query: subjectQuery(person) };
}

/** A folder, the facts of its chain (everyone's shares and links on it), and the principal's role on it. */
export async function folderRoleOf(ctx: BaseCtx, principal: Principal, id: string): Promise<{ folder: FolderRow | undefined; role: ArtifactRole | null; facts: FolderFacts }> {
  if (!FOLDER_ID.test(id)) return { folder: undefined, role: null, facts: NO_FACTS };
  const facts = await ctx.catalog.folderChainsAccess([id]);
  const folder = facts.folders.find((row) => row.id === id);
  const role = folder ? folderRoles(principal, facts, ctx.config, ctx.now())(id).role : null;
  return { folder, role, facts };
}

/** Whether a folder is shared by itself: any share, or an open link while its general access is `link`. */
export function sharedHere(facts: FolderFacts, folder: FolderRow): boolean {
  return facts.grants.some((grant) => grant.folderId === folder.id) || (folder.generalAccess === 'link' && facts.links.some((link) => link.folderId === folder.id && link.enabled));
}

/**
 * One folder as `GET folders` would list it for the asker (its path up to the highest folder they may see), or null
 * when they have no role on it. Read from its chain, so a site admin's view of anyone's folder works too.
 */
export async function folderViewFor(ctx: BaseCtx, asker: Pick<FolderAsker, 'principal' | 'person'>, id: string): Promise<FolderView | null> {
  if (!FOLDER_ID.test(id)) return null;
  const facts = await ctx.catalog.folderChainsAccess([id]);
  if (!facts.folders.some((row) => row.id === id)) return null;
  const [pins, owners] = await Promise.all([ctx.catalog.folderPinsOf(asker.person.id), ctx.catalog.getUsers([...new Set(facts.folders.map((row) => row.ownerUser))])]);
  const listed = { ...facts, folders: facts.folders.map((row) => ({ ...row, sharedHere: sharedHere(facts, row) })), pins };
  return folderViews(asker.principal, listed, owners, ctx.config, ctx.now()).find((view) => view.id === id) ?? null;
}

/**
 * After a write that changed who may open these artifacts (a subtree of any size): their cached roles are forgotten,
 * their open pages work their roles out again ({@link refreshArtifacts}: one platform call for all of them where the
 * platform has one, `refreshAccessMany`), and the event streams hear `access-changed` for each.
 */
export async function accessChanged(ctx: FolderCtx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  for (const id of ids) ctx.access?.invalidate(id);
  await refreshArtifacts(ctx, ids);
}

/** A folder write's JSON body, an object. */
async function folderBody(request: Request): Promise<Record<string, unknown>> {
  const body = await readJson<unknown>(request, FOLDER_BODY_BYTES);
  if (!isRecord(body)) throw invalid('The body is a JSON object.');
  return body;
}

/** A folder id a body names (`key`), a string; a malformed one is answered as a folder that does not exist. */
function idIn(body: Record<string, unknown>, key = 'id'): string {
  const value = body[key];
  if (typeof value !== 'string' || !value) throw invalid(`${key} is a folder's id.`);
  return value;
}

/** A target folder: a folder's id, or `null` (or absent, or empty) for the top level. */
function placeIn(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw invalid(`${key} is a folder's id or null.`);
  return value;
}

/** The 409 of a move that needs (another) confirmation, with what it changes. */
function previewRefusal(code: string, message: string, preview: FolderMovePreview): Response {
  return json({ code, message, preview }, { status: 409 });
}

/**
 * The description, instructions and home page a folder write asks for, checked (undefined when it asks for none): the
 * description as {@link folderDescription} keeps it (`folder_description_invalid` otherwise; empty clears it), the
 * home an artifact directly in the folder, outside the trash, that the asker may open (`folder_home_invalid`
 * otherwise), or `null` to clear it.
 */
export async function folderPageChange(ctx: BaseCtx & Pick<AppServices, 'access'>, principal: Principal, folder: FolderRow, body: { description?: unknown; instructions?: unknown; home?: unknown }): Promise<{ description?: string | null; instructions?: string | null; home?: string | null } | undefined> {
  if (body.description === undefined && body.instructions === undefined && body.home === undefined) return undefined;
  const change: { description?: string | null; instructions?: string | null; home?: string | null } = {};
  if (body.description !== undefined) {
    if (typeof body.description !== 'string') throw httpError(FOLDER_ERRORS.descriptionInvalid, 'description is plain text.', { status: 400 });
    const checked = folderDescription(body.description);
    if ('problem' in checked) {
      throw httpError(FOLDER_ERRORS.descriptionInvalid, checked.problem === 'too_long' ? 'The description is too long.' : 'The description holds a character plain text cannot.', { status: 400 });
    }
    change.description = checked.description || null;
  }
  if (body.instructions !== undefined) change.instructions = folderInstructionsChange(body.instructions);
  if (body.home !== undefined) {
    if (body.home !== null && typeof body.home !== 'string') throw httpError(FOLDER_ERRORS.homeInvalid, "home is an artifact's id or null.", { status: 400 });
    if (body.home !== null) {
      const access = live(await ctx.access.role(body.home, principalRef(principal)));
      if (!access || (await ctx.catalog.artifactFolderId(body.home)) !== folder.id) {
        throw httpError(FOLDER_ERRORS.homeInvalid, 'The home page is an artifact directly in the folder, outside the trash, that you can open.', { status: 400 });
      }
    }
    change.home = body.home;
  }
  return change;
}

/** The instructions a write asks for as they are kept (`null`, or empty, clears them), or `folder_instructions_invalid`. */
export function folderInstructionsChange(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw httpError(FOLDER_ERRORS.instructionsInvalid, 'instructions is plain text.', { status: 400 });
  const checked = folderInstructions(value);
  if ('problem' in checked) {
    throw httpError(FOLDER_ERRORS.instructionsInvalid, checked.problem === 'too_long' ? `The instructions are too long: at most ${FOLDER_INSTRUCTIONS_MAX} characters.` : 'The instructions hold a character plain text cannot.', { status: 400 });
  }
  return checked.instructions || null;
}

/** Registers the folder routes of the Library API. */
export function folderRoutes(router: Router<AppCtx>): void {
  registerFolderRoutes(router, folderAsker);
}

export type FolderRouteActor = Omit<FolderAsker, 'auth'> & { auth?: Pick<Authentication, 'setCookie'> };

/** Shared native handlers. The MCP supplies its already-authenticated, scoped agent principal. */
export function registerFolderRoutes<C extends FolderCtx & Pick<AppServices, 'access'>>(router: Router<C>, ask: (request: Request, ctx: C) => Promise<FolderRouteActor>): void {
  router.get(libraryPath(LIBRARY_ROUTES.folders), async (request, ctx) => {
    const asker = await ask(request, ctx);
    const listed = await ctx.catalog.listFoldersWithAccess(asker.query);
    const others = [...new Set(listed.folders.map((row) => row.ownerUser))].filter((id) => id !== asker.person.id);
    const owners = others.length > 0 ? await ctx.catalog.getUsers(others) : new Map();
    const answer: FoldersResponse = { folders: folderViews(asker.principal, listed, owners, ctx.config, ctx.now()), limits: { ...FOLDER_LIMITS } };
    return json(answer, asker.auth?.setCookie ? { headers: { 'set-cookie': asker.auth.setCookie } } : {});
  });

  router.post(libraryPath(LIBRARY_ROUTES.foldersCreate), async (request, ctx) => {
    const body = await folderBody(request);
    const parentId = placeIn(body, 'parentId');
    const asker = await ask(request, ctx);
    // A folder made in someone else's folder: they must have given the asker `add_child` (an editor's).
    if (parentId !== null) checkFolderCreate(parentId, (await folderRoleOf(ctx, asker.principal, parentId)).role);
    const made = await ctx.catalog.createFolder({ name: body.name, parentId, createdBy: asker.person.id });
    await ctx.catalog.appendAudit({ actorKind: asker.principal.kind === 'agent' ? 'agent' : 'user', actorId: asker.principal.kind === 'agent' ? asker.principal.id : asker.person.id, action: 'folder.create', detail: { folder: made.id, parent: parentId, owner: made.ownerUser } });
    ctx.events.emit('folders-changed', { id: made.id });
    const folder = await folderViewFor(ctx, asker, made.id);
    if (!folder) throw noFolder();
    const answer: FolderResponse = { folder };
    return json(answer, { status: 201 });
  });

  router.post(libraryPath(LIBRARY_ROUTES.foldersUpdate), async (request, ctx) => {
    const body = await folderBody(request);
    const id = idIn(body);
    if (body.pinned !== undefined && typeof body.pinned !== 'boolean') throw invalid('pinned is true or false.');
    const asker = await ask(request, ctx);
    const { folder, role } = await folderRoleOf(ctx, asker.principal, id);
    if (!folder || !role) throw noFolder();
    let changed = false;
    if (body.instructions !== undefined) checkFolderInstructionsOwner(folder, asker.person.id);
    const page = await folderPageChange(ctx, asker.principal, folder, body);
    if (body.name !== undefined || page) {
      // Renaming, the description and the home page are the owner's; pinning is each person's own (any role).
      checkFolderOwner(role);
      const updated = await ctx.catalog.updateFolder(id, { ...(body.name !== undefined ? { name: body.name } : {}), ...page }, { etag: body.etag });
      if (updated.etag !== folder.etag) {
        changed = true;
        if (updated.name !== folder.name) await ctx.catalog.appendAudit({ actorKind: asker.principal.kind === 'agent' ? 'agent' : 'user', actorId: asker.principal.kind === 'agent' ? asker.principal.id : asker.person.id, action: 'folder.rename', detail: { folder: id, from: folder.name, to: updated.name } });
        if (updated.description !== folder.description || updated.instructions !== folder.instructions || updated.homeArtifact !== folder.homeArtifact) {
          await ctx.catalog.appendAudit({ actorKind: asker.principal.kind === 'agent' ? 'agent' : 'user', actorId: asker.principal.kind === 'agent' ? asker.principal.id : asker.person.id, action: 'folder.update', detail: { folder: id, description: updated.description !== folder.description, ...(updated.instructions !== folder.instructions ? { instructions: true } : {}), home: updated.homeArtifact } });
        }
      }
    } else if (body.etag !== undefined) {
      // A pin with an `etag` is refused, as a rename would be, when the folder changed since.
      await ctx.catalog.updateFolder(id, {}, { etag: body.etag });
    }
    if (typeof body.pinned === 'boolean') {
      await ctx.catalog.setFolderPinned(asker.person.id, id, body.pinned);
      changed = true;
    }
    if (changed) ctx.events.emit('folders-changed', { id });
    const view = await folderViewFor(ctx, asker, id);
    if (!view) throw noFolder();
    const answer: FolderResponse = { folder: view };
    return json(answer);
  });

  router.post(libraryPath(LIBRARY_ROUTES.foldersDelete), async (request, ctx) => {
    const body = await folderBody(request);
    const id = idIn(body);
    if (body.contents !== undefined && body.contents !== 'up') throw invalid("contents is 'up' (move what it holds up a level) or absent.");
    const asker = await ask(request, ctx);
    const { folder, role } = await folderRoleOf(ctx, asker.principal, id);
    if (!folder) throw noFolder();
    checkFolderOwner(role);
    const { moved, affected } = await ctx.catalog.deleteFolder(id, { etag: body.etag, contents: body.contents });
    await ctx.catalog.appendAudit({ actorKind: asker.principal.kind === 'agent' ? 'agent' : 'user', actorId: asker.principal.kind === 'agent' ? asker.principal.id : asker.person.id, action: 'folder.delete', detail: { folder: id, name: folder.name, owner: folder.ownerUser, moved, artifacts: affected.length } });
    ctx.events.emit('folders-changed', { id });
    // What it held lost what this folder gave; those filed in it are now in its parent.
    await accessChanged(ctx, affected);
    for (const artifactId of affected) ctx.events.emit('artifact-changed', { id: artifactId });
    const answer: DeleteFolderResult = { moved };
    return json(answer);
  });

  router.post(libraryPath(LIBRARY_ROUTES.foldersMove), async (request, ctx) => {
    const body = await folderBody(request);
    const kind = body.kind;
    if (kind !== 'artifact' && kind !== 'folder') throw invalid("kind is 'artifact' or 'folder'.");
    const id = idIn(body);
    const to = placeIn(body, 'to');
    const from = body.from === undefined ? undefined : placeIn(body, 'from');
    if (body.confirm !== undefined && typeof body.confirm !== 'string') throw invalid("confirm is the preview's digest.");
    const confirm = body.confirm as string | undefined;
    const asker = await ask(request, ctx);

    /**
     * Refuses a move that changes who may open it until the request confirms this preview (the answer to send), and
     * asks the guard once it does; null when it may go ahead, with the preview of a move that changes anything.
     */
    const confirmed = async (facts: FolderFacts, input: { owner: string; current: string | null }, artifact?: ArtifactRow): Promise<{ refusal: Response | null; preview: FolderMovePreview | null }> => {
      const { preview, changes } = await movePreview(facts, { kind, id, owner: input.owner, from: input.current, to }, ctx.now(), ctx.config);
      if (!changes) return { refusal: null, preview: null };
      if (confirm === undefined) return { refusal: previewRefusal(FOLDER_ERRORS.movePreviewRequired, 'Moving it changes who can open it: confirm the preview.', preview), preview };
      if (confirm !== preview.digest) return { refusal: previewRefusal(FOLDER_ERRORS.movePreviewStale, 'Who can open it changed since the preview: confirm this one.', preview), preview };
      await guards.folderMove(ctx, asker.principal, artifact, { kind, id, from: input.current, to, gains: preview.gains, loses: preview.loses, via: 'site' });
      return { refusal: null, preview };
    };
    /** The audit entry of a move that changed who may open it. */
    const audited = async (current: string | null, preview: FolderMovePreview | null): Promise<void> => {
      if (!preview) return;
      await ctx.catalog.appendAudit({ actorKind: asker.principal.kind === 'agent' ? 'agent' : 'user', actorId: asker.principal.kind === 'agent' ? asker.principal.id : asker.person.id, artifactId: kind === 'artifact' ? id : null, action: 'folder.move', detail: { kind, id, from: current, to, gains: preview.gains, loses: preview.loses } });
    };

    if (kind === 'artifact') {
      // Only an artifact the asker may open now, outside the trash; anything else is one that does not exist.
      const access = live(await ctx.access.role(id, principalRef(asker.principal)));
      const current = access ? await ctx.catalog.artifactFolderId(id) : undefined;
      const facts = await ctx.catalog.folderChainsAccess([current, to].filter((folder): folder is string => typeof folder === 'string' && FOLDER_ID.test(folder)));
      const toRole = to !== null && facts.folders.some((row) => row.id === to) ? folderRoles(asker.principal, facts, ctx.config, ctx.now())(to).role : null;
      checkArtifactMove({ role: access?.role ?? null, to, toRole });
      const here = current ?? null;
      if (from !== undefined && from !== here) throw httpError(FOLDER_ERRORS.movedElsewhere, 'It was moved elsewhere since.', { status: 409, current: here });
      const { refusal, preview } = to !== here ? await confirmed(facts, { owner: access!.artifact.ownerUser, current: here }, access!.artifact) : { refusal: null, preview: null };
      if (refusal) return refusal;
      const result = await ctx.catalog.moveArtifactToFolder(id, to, from === undefined ? {} : { from });
      if (result.moved) {
        await audited(here, preview);
        await accessChanged(ctx, result.affected);
        ctx.events.emit('artifact-changed', { id });
      }
      const answer: MoveToFolderResult = { kind: 'artifact', id, folderId: result.folderId };
      return json(answer);
    }

    const facts = await ctx.catalog.folderChainsAccess([id, ...(to !== null && FOLDER_ID.test(to) ? [to] : [])]);
    const folder = FOLDER_ID.test(id) ? facts.folders.find((row) => row.id === id) : undefined;
    const target = to === null ? null : facts.folders.find((row) => row.id === to);
    const resolve = folderRoles(asker.principal, facts, ctx.config, ctx.now());
    if (!folder) throw noFolder();
    if (target === undefined) throw noFolder();
    checkFolderMove({ role: resolve(id).role, folder, to: target, toRole: target ? resolve(target.id).role : null });
    // Its parent now (a parent that is gone is the top level, as the catalog has it).
    const here = folder.parentId !== null && facts.folders.some((row) => row.id === folder.parentId) ? folder.parentId : null;
    if (from !== undefined && from !== here) throw httpError(FOLDER_ERRORS.movedElsewhere, 'It was moved elsewhere since.', { status: 409, current: here });
    let preview: FolderMovePreview | null = null;
    if (to !== here) {
      // The tree's own rules first (cycles, depth, how many), so a move that cannot happen is not asked to be confirmed.
      const problem = moveRefusal(await ctx.catalog.listFoldersOf(folder.ownerUser), FOLDER_LIMITS, { kind: 'folder', id }, to);
      if (problem && problem !== 'here') throw httpError(MOVE_REFUSAL_ERRORS[problem], `The folder cannot move there (${problem.replace('_', ' ')}).`, { status: 409 });
      const asked = await confirmed(facts, { owner: folder.ownerUser, current: here });
      if (asked.refusal) return asked.refusal;
      preview = asked.preview;
    }
    const result = await ctx.catalog.moveFolder(id, to, from === undefined ? {} : { from });
    if (result.moved) {
      await audited(here, preview);
      ctx.events.emit('folders-changed', { id });
      await accessChanged(ctx, result.affected);
    }
    const view = await folderViewFor(ctx, asker, id);
    if (!view) throw noFolder();
    const answer: MoveToFolderResult = { kind: 'folder', id, folderId: view.parentId, folder: view };
    return json(answer);
  });
}
