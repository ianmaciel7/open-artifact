/**
 * A project of the site (`projects.ts` in the protocol) as an answer gives it: read by the people in it, the same for
 * an agent (`ArtifactFolders` read) and, later, a person's page.
 *
 * Every read works out again who is in the project ({@link projectRole}): a guest of the folder's link, a person who
 * only opened that link and a site admin by being one may open the folder and still get no project here.
 */

import type { Project } from '@openartifactsai/protocol';
import { projectRole } from '../authz/index.ts';
import type { ProjectRecord } from '../catalog/folders.ts';
import type { BaseCtx } from '../http.ts';
import type { ArtifactRole, Principal } from '../types.ts';
import { folderRoleOf } from './folders.ts';

/** A project as answers hold it. */
export const projectAnswer = (record: ProjectRecord): Project => ({
  id: record.id,
  folder_id: record.folderId,
  kind: record.kind,
  view: record.view,
  etag: String(record.etag),
  created_at: record.createdAt,
  updated_at: record.updatedAt,
  ...(record.archivedAt ? { archived_at: record.archivedAt } : {}),
});

/**
 * The project the folder is, with the principal's role in it; null when the folder is not a project or they are not in
 * it (the two are not told apart).
 */
export async function projectFor(ctx: BaseCtx, principal: Principal, folderId: string): Promise<{ project: Project; role: ArtifactRole } | null> {
  const record = await ctx.catalog.getProject(folderId);
  if (!record) return null;
  const { folder, facts } = await folderRoleOf(ctx, principal, folderId);
  const role = folder ? projectRole(principal, folder, facts.grants, ctx.config, ctx.now()) : null;
  return role ? { project: projectAnswer(record), role } : null;
}
