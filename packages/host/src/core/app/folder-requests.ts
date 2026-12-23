/**
 * Where the requests of a folder's artifacts stand, counted: `GET /api/open-artifacts.folders.requests?id=<folder>`
 * (#134's first step towards a project's overview). A folder is the project; this reads what its artifacts' pages sent
 * to their owners' agents, without the requests themselves.
 *
 * - Who: a signed-in person with a role on the folder; a folder nobody gave them a role on is answered as one that does
 *   not exist (404), as on the other folder routes.
 * - What: the artifacts of the folder and of every folder inside it, outside the trash, that the person may ask the
 *   agent about (`mayAsk`: the owner, an editor while the owner lets editors ask), each with a role worked out as the
 *   artifact list works it out (`artifactsWithRoles`, a site plugin's roles included). Every other artifact is left out
 *   and is not counted anywhere: the answer says nothing of what the person may not read.
 * - For each, how many requests and comment threads are in each state, counted as the artifact's own
 *   `requests` lists them (`Catalog.requestCountsOf`). No ids, texts or senders. An artifact listed with all zeros is
 *   one with nothing listed now; one not listed is one the person may not ask about (or not in the folder).
 * - In pages, by artifact id: `limit` (1 to {@link FOLDER_REQUESTS_MAX}, {@link FOLDER_REQUESTS_DEFAULT} when absent)
 *   and `after` (the `next` of the page before).
 *
 * A read only: nothing is written, and a row past its time is not counted, not deleted.
 */

import { ARTIFACT_ID, type RequestState } from '@openartifactsai/protocol';
import { principalRef } from '../authz/access.ts';
import { httpError, json, type Router } from '../http.ts';
import { folderAsker, folderRoleOf, libraryPath } from './folders.ts';
import { artifactsWithRoles, mayAsk } from './library.ts';
import type { AppCtx } from './services.ts';

/** The route's name (after `/api/open-artifacts.`). */
export const FOLDER_REQUESTS_ROUTE = 'folders.requests';
/** Most artifacts in one page. */
export const FOLDER_REQUESTS_MAX = 50;
/** Artifacts in a page when `limit` is not given. */
export const FOLDER_REQUESTS_DEFAULT = 25;

/** One artifact of the folder the person may ask about, and how many of its requests are in each state. */
export interface FolderRequestCounts {
  id: string;
  folderId: string;
  counts: Record<RequestState, number>;
}

/** `GET folders.requests`'s answer. */
export interface FolderRequestsResponse {
  folderId: string;
  /** When the counts were read (ISO 8601). */
  at: string;
  /** By id. */
  artifacts: FolderRequestCounts[];
  /** The `after` of the next page; absent on the last. */
  next?: string;
}

const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });

/** `limit` as asked, or the default; a refusal for anything but a whole number from 1 to the most. */
function limitOf(value: string | null): number {
  if (value === null) return FOLDER_REQUESTS_DEFAULT;
  if (!/^\d{1,3}$/.test(value) || Number(value) < 1 || Number(value) > FOLDER_REQUESTS_MAX) throw invalid(`limit is a whole number from 1 to ${FOLDER_REQUESTS_MAX}.`);
  return Number(value);
}

/** Registers `GET folders.requests`. */
export function folderRequestsRoutes(router: Router<AppCtx>): void {
  router.get(libraryPath(FOLDER_REQUESTS_ROUTE), async (request, ctx) => {
    const params = new URL(request.url).searchParams;
    const id = params.get('id') ?? '';
    const limit = limitOf(params.get('limit'));
    const after = params.get('after');
    if (after !== null && !ARTIFACT_ID.test(after)) throw invalid('after is the next of the page before.');
    const asker = await folderAsker(request, ctx);
    const { folder, role } = await folderRoleOf(ctx, asker.principal, id);
    if (!folder || !role) throw httpError('not_found', 'No such folder, or it is not shared with you.', { status: 404 });
    const [subtree, listed] = await Promise.all([ctx.catalog.folderSubtree(folder.id), artifactsWithRoles(ctx, principalRef(asker.principal), asker.query)]);
    const inFolder = new Set(subtree.map((row) => row.id));
    const askable = listed
      .filter((item) => item.folderId !== null && inFolder.has(item.folderId) && item.row.trashedAt === null && mayAsk(item.role, item.row))
      .map((item) => ({ id: item.row.id, folderId: item.folderId! }))
      .filter((item) => after === null || item.id > after)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const page = askable.slice(0, limit);
    const at = ctx.now().toISOString();
    const counts = await ctx.catalog.requestCountsOf(page.map((item) => item.id));
    const answer: FolderRequestsResponse = {
      folderId: folder.id,
      at,
      artifacts: page.map((item) => ({ ...item, counts: counts.get(item.id)! })),
      ...(askable.length > limit ? { next: page.at(-1)!.id } : {}),
    };
    return json(answer, { headers: { 'cache-control': 'no-store', ...(asker.auth.setCookie ? { 'set-cookie': asker.auth.setCookie } : {}) } });
  });
}
