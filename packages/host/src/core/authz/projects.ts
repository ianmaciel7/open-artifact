/**
 * Who is in a project (`projects.ts` in the protocol), and as what. Pure over the rows, as `roles.ts` is.
 *
 * What hangs from a project (its tasks, memory and conversations, to come) is for the people in it, and that is
 * narrower than who may open the folder:
 *
 * - The folder's own owner is the project's owner.
 * - A person a share of that folder names (by user, email, domain or group, while the site has that kind on and the
 *   share has not run out) is in it with the share's role.
 * - A link gives nothing here: neither a guest of the folder's link nor a signed-in person who only opened it is in
 *   the project, though both may open the folder and what is in it.
 * - A site admin is the owner of every folder for upkeep, and is in no project by that: only by a share that names them,
 *   or as the folder's own owner.
 * - An agent is in a project as the person it acts for; its scopes narrow it later, at the tool.
 *
 * A project is a top-level folder, so no folder above it gives a role.
 */

import type { FolderGrantRecord, FolderRow } from '../catalog/folders.ts';
import type { ArtifactRole, HostConfig, Principal, UserPrincipal } from '../types.ts';
import { grantMatches, maxRole, peopleKindOn } from './roles.ts';

/** The person a principal acts for; null for a link's guest and for nobody in particular. */
function personOf(principal: Principal): UserPrincipal | null {
  return principal.kind === 'user' ? principal : principal.kind === 'agent' ? principal.user : null;
}

/**
 * The principal's role in the project `folder` is, or null when they are not in it. `grants` are that folder's shares
 * (others are passed over).
 */
export function projectRole(principal: Principal, folder: Pick<FolderRow, 'id' | 'ownerUser'>, grants: readonly FolderGrantRecord[], config: Pick<HostConfig, 'sharePeople'>, now: Date = new Date()): ArtifactRole | null {
  const person = personOf(principal);
  if (!person) return null;
  if (folder.ownerUser === person.id) return 'owner';
  const at = now.toISOString();
  return maxRole(
    ...grants
      .filter((grant) => grant.folderId === folder.id && (grant.expiresAt === null || grant.expiresAt > at) && peopleKindOn(config, grant.subjectKind) && grantMatches(grant, person))
      .map((grant) => grant.role),
  );
}
