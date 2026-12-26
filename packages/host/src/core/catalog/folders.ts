/**
 * Library folders on the site (migrations 14 and 15): the records, their rows as stored, and the SQL the catalog's folder
 * queries share.
 *
 * Every person has their own tree; a tree has one owner (`owner_user` of every folder in it), and a folder an editor
 * makes in someone else's folder is that tree owner's (`created_by` says who made it). Who may open a folder is kept
 * in tables shaped as the artifact's (`folder_grants`, `folder_links`, `folder_guests`), and whatever is inside a
 * folder, at any depth, inherits it (`authz/folders.ts`).
 *
 * The tree is walked in SQL with `WITH RECURSIVE` over ids, never with a list of ids bound one parameter each: a
 * statement's parameters stay the same however large a tree or subtree is (D1 binds at most 100).
 *
 * Pure: no Node APIs.
 */

import type { GrantSubjectKind, ShareRole, SqlStatement, SqlValue } from '../types.ts';
import { randomBytes } from '../crypto.ts';
import { PROJECT_KIND_DEFAULT, PROJECT_VIEW_DEFAULT, projectKind, projectView, type ProjectKind, type ProjectView } from '@openartifactsai/protocol';

/** Who may open a folder besides its shares: nobody else (`restricted`), or whoever opens one of its links (`link`). */
export type FolderAccess = 'restricted' | 'link';

/** One folder as the catalog keeps it. */
export interface FolderRow {
  id: string;
  /** The tree's owner: the same for every folder of a tree. */
  ownerUser: string;
  /** Who made it (an editor of the parent, or the owner). */
  createdBy: string;
  name: string;
  /** `null` at the top level of its owner's tree. */
  parentId: string | null;
  generalAccess: FolderAccess;
  /** Plain text shown on the folder's page; `null` for none. */
  description: string | null;
  /** Its owner's instructions for what is in it (`folder-instructions.ts`); `null` for none of its own. */
  instructions: string | null;
  /** The artifact its page opens on (one directly in it); `null`: the listing. */
  homeArtifact: string | null;
  /** The key a computer put it under through the Link (`link.folders`); `null` for a folder made on the site. */
  linkKey: string | null;
  /**
   * One more on every write of this row (name, description, place, general access; not its shares and links, which
   * are rows of their own): what `etag` in a request is checked against.
   */
  etag: number;
  createdAt: string;
  updatedAt: string;
}

/** A folder share with a user, an email, a domain or a group (as an artifact's {@link GrantRecord}). */
export interface FolderGrantRecord {
  folderId: string;
  subjectKind: GrantSubjectKind;
  subject: string;
  role: ShareRole;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
}

/** One share link of a folder (at most one per role). */
export interface FolderLinkRecord {
  id: string;
  folderId: string;
  role: ShareRole;
  enabled: boolean;
  createdAt: string;
}

/** A signed-in person who opened a folder's link: the link's role counts for them while it works (decision 20). */
export interface FolderGuestRecord {
  linkId: string;
  folderId: string;
  userId: string;
  joinedAt: string;
}

/**
 * What working out roles from folders needs: the folders (at least every one on the chains asked about), the shares
 * and links on them, and the folder links the person opened.
 */
export interface FolderFacts {
  folders: readonly FolderRow[];
  grants: readonly FolderGrantRecord[];
  links: readonly FolderLinkRecord[];
  guests: readonly FolderGuestRecord[];
}

/** One hand-off note of a folder as the catalog keeps it (`folder-notes.ts` in the protocol). */
export interface FolderNoteRecord {
  id: string;
  folderId: string;
  /** Null: the note was cleared here. */
  text: string | null;
  /** The person whose account wrote it: the folder's owner. */
  authorUser: string;
  /** The connected app that wrote it for them; null for a note sent from a linked computer (`via: 'link'`). */
  agent: string | null;
  via: 'mcp' | 'link';
  writtenAt: string;
}

/** A folder in a person's list, with whether it is shared by itself (a share, or an open link while `link`). */
export type ListedFolder = FolderRow & { sharedHere: boolean };

/** What a write that changes who may open what hands back: the artifacts whose `grants_version` it raised. */
export interface FolderAccessChange {
  /** Their ids (trashed ones included): send each `access-changed` and refresh its connections. */
  affected: string[];
}

// ---------------------------------------------------------------------------
// Rows as stored

export interface FolderDbRow {
  id: string;
  owner_user: string;
  created_by: string;
  name: string;
  parent_id: string | null;
  general_access: string;
  description: string | null;
  instructions?: string | null;
  home_artifact?: string | null;
  link_key?: string | null;
  etag: number;
  created_at: string;
  updated_at: string;
}
export interface FolderGrantRow {
  folder_id: string;
  subject_kind: string;
  subject: string;
  role: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
}
export interface FolderLinkRow {
  id: string;
  folder_id: string;
  role: string;
  enabled: number;
  created_at: string;
}
/** A person's folder-link row with the link it names (one query reads both). */
export interface FolderGuestLinkRow {
  link_id: string;
  folder_id: string;
  user_id: string;
  joined_at: string;
  l_folder: string | null;
  l_role: string | null;
  l_enabled: number | null;
  l_created_at: string | null;
}

export const toFolder = (r: FolderDbRow): FolderRow => ({
  id: r.id,
  ownerUser: r.owner_user,
  createdBy: r.created_by,
  name: r.name,
  parentId: r.parent_id,
  generalAccess: r.general_access === 'link' ? 'link' : 'restricted',
  description: r.description,
  instructions: r.instructions ?? null,
  homeArtifact: r.home_artifact ?? null,
  linkKey: r.link_key ?? null,
  etag: Number(r.etag),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export interface FolderNoteRow {
  id: string;
  folder_id: string;
  text: string | null;
  author_user: string;
  agent: string | null;
  via: string;
  written_at: string;
}
export const toFolderNote = (r: FolderNoteRow): FolderNoteRecord => ({ id: r.id, folderId: r.folder_id, text: r.text, authorUser: r.author_user, agent: r.agent, via: r.via === 'link' ? 'link' : 'mcp', writtenAt: r.written_at });
export const toFolderGrant = (r: FolderGrantRow): FolderGrantRecord => ({
  folderId: r.folder_id,
  subjectKind: r.subject_kind as GrantSubjectKind,
  subject: r.subject,
  role: r.role as ShareRole,
  createdBy: r.created_by,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});
export const toFolderLink = (r: FolderLinkRow): FolderLinkRecord => ({ id: r.id, folderId: r.folder_id, role: r.role as ShareRole, enabled: Number(r.enabled) === 1, createdAt: r.created_at });
export const toFolderGuest = (r: { link_id: string; folder_id: string; user_id: string; joined_at: string }): FolderGuestRecord => ({ linkId: r.link_id, folderId: r.folder_id, userId: r.user_id, joinedAt: r.joined_at });

/** The guests and links of {@link FolderGuestLinkRow}s (a link once, however many rows name it). */
export function guestsAndLinks(rows: readonly FolderGuestLinkRow[]): { guests: FolderGuestRecord[]; links: FolderLinkRecord[] } {
  const links = new Map<string, FolderLinkRecord>();
  for (const r of rows) {
    if (r.l_role === null || r.l_folder === null || links.has(r.link_id)) continue;
    links.set(r.link_id, { id: r.link_id, folderId: r.l_folder, role: r.l_role as ShareRole, enabled: Number(r.l_enabled) === 1, createdAt: r.l_created_at ?? '' });
  }
  return { guests: rows.map(toFolderGuest), links: [...links.values()] };
}

/** The columns of a {@link FolderGuestLinkRow} over `folder_guests fg LEFT JOIN folder_links fl`. */
export const GUEST_LINK_COLUMNS = 'fg.link_id, fg.folder_id, fg.user_id, fg.joined_at, fl.folder_id AS l_folder, fl.role AS l_role, fl.enabled AS l_enabled, fl.created_at AS l_created_at';

// ---------------------------------------------------------------------------
// SQL shared by the folder queries

/** Who to match folder shares against (as `GrantSubjectQuery` in `catalog.ts`). */
export interface FolderSubjectQuery {
  id: string;
  email?: string | null;
  emailVerified?: boolean;
  groups?: readonly string[];
}

/**
 * Folder shares that match a person, unexpired: `WHERE` text over `folder_grants` and its parameters. Always five
 * parameters (the groups go as one JSON array), so a statement that holds it twice still binds few.
 */
export function folderGrantMatch(who: FolderSubjectQuery, now: string): { where: string; params: SqlValue[] } {
  const email = who.email && who.emailVerified ? who.email.trim().toLowerCase() : null;
  const domain = email ? email.slice(email.lastIndexOf('@') + 1) || null : null;
  return {
    where:
      "(expires_at IS NULL OR expires_at > ?) AND ((subject_kind = 'user' AND subject = ?) OR (subject_kind = 'email' AND subject = ?) OR (subject_kind = 'domain' AND subject = ?) OR (subject_kind = 'group' AND subject IN (SELECT value FROM json_each(?))))",
    // A null email or domain matches nothing (`= NULL` is never true).
    params: [now, who.id, email, domain, JSON.stringify(who.groups ?? [])],
  };
}

/**
 * The CTE `oa_reach(id)`: every folder in which the person may have a role, and every folder inside one: their own,
 * the ones shared with them, the ones whose link they opened. Whether a share or link still gives a role (an expired
 * share is left out here; a link turned off is not) is `authz/folders.ts`'s to say.
 */
export function reachCte(who: FolderSubjectQuery, now: string): { sql: string; params: SqlValue[] } {
  const match = folderGrantMatch(who, now);
  return {
    sql: `oa_reach(id) AS (SELECT id FROM folders WHERE owner_user = ? OR id IN (SELECT folder_id FROM folder_grants WHERE ${match.where}) OR id IN (SELECT folder_id FROM folder_guests WHERE user_id = ?) UNION SELECT f.id FROM folders f JOIN oa_reach r ON f.parent_id = r.id)`,
    params: [who.id, ...match.params, who.id],
  };
}

/** `SELECT id …` of a folder and every folder inside it, one parameter (the folder's id). `UNION` walks a cycle once. */
export const SUBTREE_IDS = 'WITH RECURSIVE oa_sub(id) AS (SELECT ? UNION SELECT f.id FROM folders f JOIN oa_sub s ON f.parent_id = s.id) SELECT id FROM oa_sub';

/** The statement that invalidates the page tokens of every artifact in a folder, at any depth. */
export function bumpSubtree(folderId: string): SqlStatement {
  return { sql: `UPDATE artifacts SET grants_version = grants_version + 1 WHERE folder_id IN (${SUBTREE_IDS})`, params: [folderId] };
}

/**
 * The CTE `oa_chain(id, n)`: from the folder(s) `seed` selects (`id, 0` each), up through each parent (`n` counts the
 * steps). A parent that names no folder ends the chain there, as the top level would; bad data with a cycle stops
 * after 64 steps (a tree is 8 deep).
 */
export function chainCte(seed: string): string {
  return `oa_chain(id, n) AS (${seed} UNION ALL SELECT f.parent_id, c.n + 1 FROM oa_chain c JOIN folders f ON f.id = c.id WHERE f.parent_id IS NOT NULL AND c.n < 64)`;
}

/** Whether a folder is shared by itself: a share (any), or an open link while its general access is `link`. */
export const SHARED_HERE =
  "(EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = folders.id) OR (folders.general_access = 'link' AND EXISTS (SELECT 1 FROM folder_links l WHERE l.folder_id = folders.id AND l.enabled = 1))) AS oa_shared";

/** A new folder id: `fld_` + base36 time + 16 hex digits (an artifact id's suffix). */
export const newFolderId = (now: Date = new Date()): string => newId('fld_', now);

/** A new hand-off note's id, `fnt_` and the same. */
export const newFolderNoteId = (now: Date = new Date()): string => newId('fnt_', now);

function newId(prefix: string, now: Date): string {
  const time = now.getTime().toString(36).padStart(9, '0');
  let hex = '';
  for (const byte of randomBytes(8)) hex += byte.toString(16).padStart(2, '0');
  return `${prefix}${time}${hex}`;
}

// ---------------------------------------------------------------------------
// Projects (migration 33)

/** A project as the catalog keeps it: the record that points at the top-level folder its owner marked. */
export interface ProjectRecord {
  id: string;
  folderId: string;
  kind: ProjectKind;
  view: ProjectView;
  createdBy: string;
  etag: number;
  createdAt: string;
  updatedAt: string;
  /** Set while archived. */
  archivedAt: string | null;
}
export interface ProjectDbRow {
  id: string;
  folder_id: string;
  kind: string;
  view: string;
  created_by: string;
  etag: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}
/** A stored kind or view this release does not know (a later one wrote it) reads as the default. */
export const toProject = (r: ProjectDbRow): ProjectRecord => ({
  id: r.id,
  folderId: r.folder_id,
  kind: projectKind(r.kind) ?? PROJECT_KIND_DEFAULT,
  view: projectView(r.view) ?? PROJECT_VIEW_DEFAULT,
  createdBy: r.created_by,
  etag: Number(r.etag),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  archivedAt: r.archived_at ?? null,
});
