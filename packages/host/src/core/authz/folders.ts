/**
 * Who may do what with a library folder on the site, and what a folder gives what is in it.
 *
 * - {@link folderRoles}: a person's role on a folder. The tree's owner and site admins are `owner`; anyone else gets
 *   the highest that the folder and every folder it is in give them: an unexpired share that names them (as an
 *   artifact's grant does, and only while the site lets things be shared with its kind of people: `OA_SHARE_PEOPLE`,
 *   `config.sharePeople`), or a link of that folder they opened while signed in, while the link is on and the
 *   folder's general access is `link` (capped at the site's `linkMaxRole`). A guest of a folder's link (someone not
 *   signed in who opened it under a name) has that link's role, capped the same way, on that folder and on every
 *   folder in it, while guests are on (`OA_GUESTS`), the link is on and the folder's general access is `link`. Guests
 *   of an artifact's link and anonymous visitors have no role on any folder.
 * - What is in a folder inherits the role on it (`explainedRole`'s `folder` option in `roles.ts`); the tree's owner
 *   is an editor of the artifacts others put in their folders.
 * - {@link folderViews}: the folders a person sees, as `GET folders` lists them on a site.
 * - The checks of a folder write ({@link checkFolderCreate}, {@link checkFolderOwner}, {@link checkArtifactMove},
 *   {@link checkFolderMove}) and what a move changes ({@link movePreview}).
 *
 * Pure over rows the caller loads (`Catalog.listFoldersWithAccess`, `folderAccessFor`, `folderChainsAccess`): nothing
 * here reads the database. No Node APIs.
 */

import { FOLDER_ERRORS, folderInstructionsOf, type AppliedFolderInstructions, type FolderCan, type FolderMovePreview, type FolderView } from '@openartifactsai/protocol';
import type { FolderFacts, FolderGrantRecord, FolderGuestRecord, FolderRow, ListedFolder } from '../catalog/folders.ts';
import { sha256Hex } from '../crypto.ts';
import { httpError } from '../http.ts';
import type { ArtifactRole, HostConfig, Principal, ShareRole, UserPrincipal } from '../types.ts';
import { capRole, grantMatches, peopleKindOn } from './roles.ts';

const RANK: Record<ArtifactRole, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

/** A person's role on a folder, what gave it, and the folder it came from (itself or one it is in). */
export interface ExplainedFolderRole {
  role: ArtifactRole | null;
  reason: string;
  /** The folder whose owner, share or link gave the role; null without one. */
  from: string | null;
}

/** Everything a folder allows its owner (a site admin is the owner of every folder). */
export const OWNER_FOLDER_CAN: readonly FolderCan[] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename', 'share'];
/** What an editor may do with someone else's folder: put an artifact in it, make a folder in it. */
export const EDITOR_FOLDER_CAN: readonly FolderCan[] = ['add_artifact', 'add_child'];

/** What a role allows with a folder: all for its owner, putting things in it for an editor, nothing for the rest. */
export function folderCan(role: ArtifactRole | null | undefined): FolderCan[] {
  if (role === 'owner') return [...OWNER_FOLDER_CAN];
  if (role === 'editor') return [...EDITOR_FOLDER_CAN];
  return [];
}

/** The signed-in person a principal acts for: an agent's user; nobody for a link guest or an anonymous visitor. */
function personOf(principal: Principal): UserPrincipal | null {
  if (principal.kind === 'agent') return principal.user;
  return principal.kind === 'user' ? principal : null;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

/** The site configuration a folder role depends on: the cap on links, and the kinds of people a share may name. */
export type FolderRoleConfig = Pick<HostConfig, 'linkMaxRole' | 'sharePeople'> & Partial<Pick<HostConfig, 'guests'>>;

/**
 * A folder link guest's role on a folder: the link's (capped) when the folder is the guest's or in it, guests are
 * on, the link is on and is the guest's folder's, and that folder's general access is `link`.
 */
function guestFolderRole(principal: GuestPrincipalOfFolder, byId: ReadonlyMap<string, FolderRow>, links: ReadonlyMap<string, { folderId: string; role: ShareRole; enabled: boolean }>, config: FolderRoleConfig, folderId: string | null | undefined): ExplainedFolderRole {
  const none: ExplainedFolderRole = { role: null, reason: 'the folder is not the one whose link they opened, nor in it', from: null };
  if (config.guests === false) return { role: null, reason: 'guests are off on this site (OA_GUESTS=false)', from: null };
  const seen = new Set<string>();
  for (let node = folderId ? byId.get(folderId) : undefined; node && !seen.has(node.id); node = node.parentId ? byId.get(node.parentId) : undefined) {
    seen.add(node.id);
    if (node.id !== principal.folder) continue;
    const link = links.get(principal.link);
    if (!link || !link.enabled || link.folderId !== node.id) return { role: null, reason: 'the folder link they opened is off or gone', from: null };
    if (node.generalAccess !== 'link') return { role: null, reason: `folder "${node.name}" is restricted`, from: null };
    const role = capRole(link.role, config.linkMaxRole);
    return { role, reason: `a guest of a link of folder "${node.name}" (${role})`, from: node.id };
  }
  return none;
}

type GuestPrincipalOfFolder = Extract<Principal, { kind: 'guest' }> & { folder: string };

/**
 * The person's role on any folder of `facts`, worked out once a folder (a list asks for many): `resolve(id)`. A folder
 * `facts` does not hold (gone, or never loaded) gives no role, and neither does a folder above it on its chain.
 */
export function folderRoles(principal: Principal, facts: FolderFacts, config: FolderRoleConfig, now: Date = new Date()): (folderId: string | null | undefined) => ExplainedFolderRole {
  const person = personOf(principal);
  const at = now.toISOString();
  const byId = new Map<string, FolderRow>();
  for (const folder of facts.folders) if (!byId.has(folder.id)) byId.set(folder.id, folder);
  const grants = groupBy(facts.grants, (grant) => grant.folderId);
  const links = new Map(facts.links.map((link) => [link.id, link]));
  const guests = groupBy(
    facts.guests.filter((guest) => person && guest.userId === person.id),
    (guest) => guest.folderId,
  );
  if (principal.kind === 'guest' && principal.folder) {
    const guest = principal as GuestPrincipalOfFolder;
    return (folderId) => guestFolderRole(guest, byId, links, config, folderId);
  }
  const memo = new Map<string, ExplainedFolderRole>();
  const none: ExplainedFolderRole = { role: null, reason: 'no share or link of the folder, or of a folder it is in, gives a role', from: null };

  /** What the folder gives by itself (its shares and the links of it the person opened). */
  const own = (folder: FolderRow, user: UserPrincipal): ExplainedFolderRole => {
    let best: ExplainedFolderRole = none;
    const better = (role: ShareRole | null, reason: string): void => {
      if (role && (!best.role || RANK[role] > RANK[best.role])) best = { role, reason, from: folder.id };
    };
    for (const grant of grants.get(folder.id) ?? ([] as FolderGrantRecord[])) {
      if (grant.expiresAt !== null && grant.expiresAt <= at) continue;
      // A share with a kind of people the site has turned off is kept but gives nothing, here or below.
      if (!peopleKindOn(config, grant.subjectKind)) continue;
      if (grantMatches(grant, user)) better(grant.role, `a share of folder "${folder.name}" with ${grant.subjectKind} ${grant.subject} (${grant.role}${grant.expiresAt ? `, until ${grant.expiresAt}` : ''})`);
    }
    // A folder's link counts only while it is on and the folder's general access is `link`, as an artifact's does.
    if (folder.generalAccess === 'link') {
      for (const guest of guests.get(folder.id) ?? ([] as FolderGuestRecord[])) {
        const link = links.get(guest.linkId);
        if (!link || !link.enabled || link.folderId !== folder.id) continue;
        const role = capRole(link.role, config.linkMaxRole);
        better(role, `a link of folder "${folder.name}" they opened (${role})`);
      }
    }
    return best;
  };

  return (folderId) => {
    if (!person) return { role: null, reason: 'only a signed-in person has a role on a folder', from: null };
    const folder = folderId ? byId.get(folderId) : undefined;
    if (!folder) return none;
    // One tree, one owner: the folder's owner owns every folder above it too.
    if (folder.ownerUser === person.id) return { role: 'owner', reason: `the owner of folder "${folder.name}"`, from: folder.id };
    if (person.siteRole === 'admin') return { role: 'owner', reason: 'a site admin (owner of every folder)', from: folder.id };
    const kept = memo.get(folder.id);
    if (kept) return kept;
    // The chain from this folder up, each once (bad data with a cycle stops where it comes round).
    const chain: FolderRow[] = [];
    const seen = new Set<string>();
    for (let node: FolderRow | undefined = folder; node && !seen.has(node.id); node = node.parentId ? byId.get(node.parentId) : undefined) {
      seen.add(node.id);
      // A folder above that is worked out already ends the walk: what is below takes its answer.
      if (memo.has(node.id) && node !== folder) break;
      chain.push(node);
    }
    // From the top down: each folder's role is the higher of its own and its parent's (the nearer one on a tie).
    const top = chain[chain.length - 1]!;
    let above = top.parentId && memo.has(top.parentId) && top.parentId !== top.id ? memo.get(top.parentId)! : none;
    for (let i = chain.length - 1; i >= 0; i--) {
      const here = own(chain[i]!, person);
      const result = here.role && (!above.role || RANK[here.role] >= RANK[above.role]) ? here : above;
      memo.set(chain[i]!.id, result);
      above = result;
    }
    return memo.get(folder.id)!;
  };
}

/** The person's role on one folder (see {@link folderRoles}). */
export function folderRole(principal: Principal, folderId: string, facts: FolderFacts, config: FolderRoleConfig, now: Date = new Date()): ArtifactRole | null {
  return folderRoles(principal, facts, config, now)(folderId).role;
}

/**
 * The instructions that apply in a folder for this principal, with the id of the owner who wrote them: its own, else the
 * nearest folder's above. The walk stops at the first folder they have no role on, so the text of a folder they cannot
 * see is never given; `null` when none apply or the folder itself is not theirs to see. `facts` holds its chain.
 */
export function folderInstructionsFor(principal: Principal, folderId: string, facts: FolderFacts, config: FolderRoleConfig, now: Date = new Date()): (AppliedFolderInstructions & { ownerUser: string }) | null {
  const resolve = folderRoles(principal, facts, config, now);
  const applied = folderInstructionsOf(facts.folders.filter((folder) => resolve(folder.id).role !== null), folderId);
  const from = applied && facts.folders.find((folder) => folder.id === applied.folder.id);
  return applied && from ? { ...applied, ownerUser: from.ownerUser } : null;
}

/**
 * The folders a person sees, as a site's `GET folders` lists them (`Catalog.listFoldersWithAccess` read for them, the
 * owners' names from `Catalog.getUsers`): those they have a role on, each with that role, what it allows, its owner
 * when it is someone else's tree, whether it or a folder it is in is shared, and their own pin. A folder whose parent
 * they cannot see is at their top level (`parentId` null), and a path goes up only as far as they can see.
 */
export function folderViews(
  principal: Principal,
  listed: FolderFacts & { folders: readonly ListedFolder[]; pins: ReadonlySet<string> },
  owners: ReadonlyMap<string, { name: string }>,
  config: FolderRoleConfig,
  now: Date = new Date(),
): FolderView[] {
  const person = personOf(principal);
  if (!person) return [];
  const resolve = folderRoles(principal, listed, config, now);
  const byId = new Map<string, ListedFolder>();
  for (const folder of listed.folders) if (!byId.has(folder.id)) byId.set(folder.id, folder);
  const roles = new Map<string, ArtifactRole>();
  for (const folder of byId.values()) {
    const role = resolve(folder.id).role;
    if (role) roles.set(folder.id, role);
  }
  const visibleParent = (folder: FolderRow): string | null => (folder.parentId !== null && folder.parentId !== folder.id && roles.has(folder.parentId) ? folder.parentId : null);
  const out: FolderView[] = [];
  for (const folder of byId.values()) {
    const role = roles.get(folder.id);
    if (!role) continue;
    const path: { id: string; name: string }[] = [];
    const seen = new Set<string>([folder.id]);
    for (let at = visibleParent(folder); at !== null && !seen.has(at); ) {
      seen.add(at);
      const parent = byId.get(at)!;
      path.unshift({ id: parent.id, name: parent.name });
      at = visibleParent(parent);
    }
    let shared = false;
    const walked = new Set<string>();
    for (let at: ListedFolder | undefined = folder; at && !walked.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
      walked.add(at.id);
      if (at.sharedHere) {
        shared = true;
        break;
      }
    }
    out.push({
      id: folder.id,
      name: folder.name,
      parentId: visibleParent(folder),
      path,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt,
      pinned: listed.pins.has(folder.id),
      etag: String(folder.etag),
      shared,
      can: folderCan(role),
      role,
      ...(folder.description ? { description: folder.description } : {}),
      ...(folder.instructions ? { instructions: folder.instructions } : {}),
      home: folder.homeArtifact,
      ...(folder.ownerUser !== person.id ? { owner: { id: folder.ownerUser, name: owners.get(folder.ownerUser)?.name ?? '' } } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The checks of a folder write (each throws the refusal the route answers with)

const noFolder = (): Error => httpError(FOLDER_ERRORS.notFound, 'No such folder.', { status: 404 });
const closed = (message: string): Error => httpError(FOLDER_ERRORS.closed, message, { status: 409 });
const notGranted = (message: string): Error => httpError('not_granted', message, { status: 403 });

/** Making a folder in `parentId` (`null`: the person's own top level): the parent must take folders (`add_child`). */
export function checkFolderCreate(parentId: string | null, parentRole: ArtifactRole | null): void {
  if (parentId === null) return;
  if (!parentRole) throw noFolder();
  if (!folderCan(parentRole).includes('add_child')) throw closed('That folder does not take new folders from you.');
}

/** Renaming, deleting or sharing a folder: its owner's (or a site admin's). Pinning needs only a role. */
export function checkFolderOwner(role: ArtifactRole | null): void {
  if (!role) throw noFolder();
  if (role !== 'owner') throw notGranted('Only its owner changes a folder.');
}

/**
 * Writing a folder's instructions: only the person whose folder it is. Not a site admin, whose role on it is `owner` too:
 * agents are told that the folder's owner wrote them, and the owner's own agent takes them as its user's.
 */
export function checkFolderInstructionsOwner(folder: FolderRow, personId: string): void {
  if (folder.ownerUser !== personId) throw notGranted("Only the folder's own owner writes its instructions.");
}

/**
 * Writing a folder's hand-off note and reading its earlier ones: the person whose folder it is, by the same rule and for
 * the same reason. Reading the current one needs a role on the folder, no more.
 */
export function checkFolderNoteOwner(folder: FolderRow, role: ArtifactRole | null, personId: string): void {
  if (!role) throw noFolder();
  if (folder.ownerUser !== personId) throw notGranted("Only the folder's own owner, and agents working for them, write its hand-off note and read the earlier ones.");
}

/**
 * Moving an artifact to `to` (`null`: its owner's top level): only the artifact's owner moves it (`role` is the
 * person's on the artifact), and the target must take artifacts from them (`add_artifact`).
 */
export function checkArtifactMove(input: { role: ArtifactRole | null; to: string | null; toRole: ArtifactRole | null }): void {
  if (!input.role) throw httpError(FOLDER_ERRORS.notFound, 'No such artifact.', { status: 404 });
  if (input.role !== 'owner') throw notGranted('Only its owner moves an artifact.');
  if (input.to === null) return;
  if (!input.toRole) throw noFolder();
  if (!folderCan(input.toRole).includes('add_artifact')) throw closed('That folder does not take artifacts from you.');
}

/**
 * Moving a folder to `to` (`null`: the top level of its tree): only its owner moves it, and only within that tree;
 * someone else's folder takes no folder (`folder_closed`). The tree's own rules (depth, cycles, how many) are the
 * catalog's (`Catalog.moveFolder`).
 */
export function checkFolderMove(input: { role: ArtifactRole | null; folder: FolderRow; to: FolderRow | null; toRole: ArtifactRole | null }): void {
  if (!input.role) throw noFolder();
  if (input.role !== 'owner') throw notGranted('Only its owner moves a folder.');
  if (input.to === null) return;
  if (!input.toRole) throw noFolder();
  if (input.to.ownerUser !== input.folder.ownerUser) throw closed("Someone else's folder takes no folder.");
}

// ---------------------------------------------------------------------------
// What a move changes

/** Who reaches what is in a folder through it and the folders it is in: people (`kind:subject`) and open link ids. */
function reachOf(facts: FolderFacts, start: string | null, at: string, config: Pick<HostConfig, 'sharePeople'>): { people: Set<string>; links: Set<string> } {
  const people = new Set<string>();
  const links = new Set<string>();
  if (start === null) return { people, links };
  const byId = new Map(facts.folders.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  for (let folder = byId.get(start); folder && !seen.has(folder.id); folder = folder.parentId ? byId.get(folder.parentId) : undefined) {
    seen.add(folder.id);
    // The tree's owner edits what is put in it.
    people.add(`user:${folder.ownerUser}`);
    for (const grant of facts.grants) {
      if (grant.folderId !== folder.id || !peopleKindOn(config, grant.subjectKind)) continue;
      if (grant.expiresAt === null || grant.expiresAt > at) people.add(`${grant.subjectKind}:${grant.subject}`);
    }
    if (folder.generalAccess !== 'link') continue;
    const open = new Set(facts.links.filter((link) => link.folderId === folder!.id && link.enabled).map((link) => link.id));
    for (const id of open) links.add(id);
    for (const guest of facts.guests) if (guest.folderId === folder.id && open.has(guest.linkId)) people.add(`user:${guest.userId}`);
  }
  return { people, links };
}

const minus = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>): T[] => [...a].filter((item) => !b.has(item));

/**
 * What moving an artifact or a folder from `from` to `to` (folder ids; `null`: the top level) changes about who can
 * open it through folders: the people and open links of the new chain that the old one lacks (`gains`) and the other
 * way round (`loses`), its owner never counted; whether that changes anything (`changes`: a move that does needs
 * the person's confirmation); and a digest of those facts (the folders' names included), stable while they stay.
 * `facts` holds both chains (`Catalog.folderChainsAccess([from, to])`). Shares of the artifact itself, and of the
 * moved folder and what is in it, go with it and are not counted, and so are shares with a kind of people the site has
 * turned off (`config.sharePeople`), which give nothing.
 */
export async function movePreview(
  facts: FolderFacts,
  input: { kind: 'artifact' | 'folder'; id: string; owner: string; from: string | null; to: string | null },
  now: Date = new Date(),
  config: Pick<HostConfig, 'sharePeople'> = {},
): Promise<{ preview: FolderMovePreview; changes: boolean }> {
  const at = now.toISOString();
  const before = reachOf(facts, input.from, at, config);
  const after = reachOf(facts, input.to, at, config);
  for (const side of [before, after]) side.people.delete(`user:${input.owner}`);
  const gained = minus(after.people, before.people).sort();
  const lost = minus(before.people, after.people).sort();
  const linksGained = minus(after.links, before.links).sort();
  const linksLost = minus(before.links, after.links).sort();
  const nameOf = (id: string | null): string | null => (id === null ? null : (facts.folders.find((folder) => folder.id === id)?.name ?? null));
  const from = nameOf(input.from);
  const to = nameOf(input.to);
  const digest = await sha256Hex(JSON.stringify(['folder-move-preview', 1, input.kind, input.id, input.from, input.to, from, to, gained, lost, linksGained, linksLost]));
  const preview: FolderMovePreview = {
    gains: { people: gained.length, link: linksGained.length > 0 },
    loses: { people: lost.length, link: linksLost.length > 0 },
    from,
    to,
    digest,
  };
  return { preview, changes: gained.length > 0 || lost.length > 0 || linksGained.length > 0 || linksLost.length > 0 };
}
