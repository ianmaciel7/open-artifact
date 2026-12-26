/**
 * The catalog: the site's records (users, sessions, artifacts, who may open
 * them, links and guests, agent tokens, device and OAuth codes, the outbox
 * to agents, the audit log and site settings) over a {@link SqlDriver}.
 *
 * - Secrets (session ids, link tokens, guest secrets, agent and refresh
 *   tokens, device and OAuth codes) are generated here, handed back in clear
 *   once, and stored as SHA-256 hex. A link's token is also stored encrypted
 *   (`token_enc`) so {@link Catalog.linkToken} can show it again.
 * - Every change to who may open an artifact (grants, general access, links,
 *   guests, trash) raises its `grants_version` in the same transaction, which
 *   invalidates the page tokens signed before.
 * - Times are ISO-8601 strings from the `now` clock given to the constructor.
 */

import {
  ARTIFACT_ID,
  FOLDER_ERRORS,
  PROJECT_ERRORS,
  PROJECT_KIND_DEFAULT,
  PROJECT_VIEW_DEFAULT,
  type ProjectKind,
  type ProjectView,
  FOLDER_LIMITS,
  FOLDER_NOTES_KEPT,
  NO_FOLDER_NOTE,
  MOVE_REFUSAL_ERRORS,
  folderLevel,
  folderName,
  isRequestSettled,
  REQUEST_STATES,
  moveRefusal,
  wakeItemsOf,
  type ArtifactRequest,
  type FolderLimits,
  type RequestState,
  type WakeItemIds,
} from '@openartifactsai/protocol';
import { decryptString, encryptString, hmacSign, randomBytes, randomId, randomToken, sha256Hex } from '../crypto.ts';
import { httpError } from '../http.ts';
import { isD1WriteQuotaError } from '../quota.ts';
import type {
  AgentTokenRecord,
  ArtifactRow,
  ArtifactSettings,
  AuditRecord,
  DeviceClient,
  DeviceCodeRecord,
  DeviceCodeStatus,
  GeneralAccess,
  GrantRecord,
  GrantSubjectKind,
  GuestRecord,
  IdentityRecord,
  LinkRecord,
  OAuthClientRecord,
  OAuthCodeRecord,
  OutboxRecord,
  SessionRecord,
  ShareRole,
  SiteRole,
  SqlDriver,
  SqlStatement,
  SqlValue,
  UserRecord,
} from '../types.ts';
import {
  GUEST_LINK_COLUMNS,
  SHARED_HERE,
  SUBTREE_IDS,
  bumpSubtree,
  chainCte,
  folderGrantMatch,
  guestsAndLinks,
  newFolderId,
  newFolderNoteId,
  reachCte,
  toFolder,
  toFolderGrant,
  toFolderGuest,
  toFolderLink,
  toFolderNote,
  type FolderAccess,
  type FolderAccessChange,
  type FolderDbRow,
  type FolderFacts,
  type FolderGrantRecord,
  type FolderGrantRow,
  type FolderGuestLinkRow,
  type FolderGuestRecord,
  type FolderLinkRecord,
  type FolderLinkRow,
  type FolderNoteRecord,
  type FolderNoteRow,
  type FolderRow,
  type ListedFolder,
  type ProjectDbRow,
  type ProjectRecord,
  toProject,
} from './folders.ts';
import { migrate } from './schema.ts';

export * from './folders.ts';

/** The AES-GCM purpose label link tokens are encrypted under. */
const LINK_TOKEN_PURPOSE = 'link-token';

/**
 * How long after a refresh the refresh token it replaced still answers, with the same new tokens: two requests that
 * refresh at once, or a retry after the answer was lost, then both get the tokens instead of revoking them.
 */
export const AGENT_REFRESH_REPLAY_MS = 60_000;

/** Whole seconds an access token still works (at least 1), for the `expires_in` of tokens given again. */
export function accessSecondsLeft(accessExpiresAt: string, now: Date): number {
  return Math.max(1, Math.round((Date.parse(accessExpiresAt) - now.getTime()) / 1000));
}
/** Settings a new artifact starts with. */
export const DEFAULT_ARTIFACT_SETTINGS: ArtifactSettings = { viewersCanExport: true, editorsCanAskAgent: false };
/** The `site` key of the site epoch. */
const EPOCH_KEY = 'epoch';
/** The `site` key of the plugins' access generation (see {@link Catalog.accessStamp}). */
const ACCESS_GENERATION_KEY = 'plugins.access_generation';
/** The last outbox id handed out (migration 11); ids never come back, even after their rows are deleted. */
const OUTBOX_SEQ_KEY = 'outbox.seq';

/** How long the site goes on saying that a request is done, stopped or failed, ms. */
const REQUEST_SAID_MS = 10 * 60_000;
/** After how long a request that was taken or drafted, and not heard of since, is no longer listed, ms. */
const REQUEST_GONE_MS = 2 * 60 * 60_000;
/** Most requests and threads of one wake the site follows. */
const REQUEST_MAX_PER_WAKE = 50;
/** Most artifacts {@link Catalog.requestCountsOf} counts in one read (its parameters stay under D1's 100). */
export const REQUEST_COUNTS_MAX = 50;

interface RequestStateRow {
  kind: string;
  request_id: string;
  state: string;
  sent_at: string;
  state_at: string;
}

/** Who to match grants against: a user's id, verified email and groups. */
export interface GrantSubjectQuery {
  id: string;
  email?: string | null;
  emailVerified?: boolean;
  /** `<provider>:<group>` each. */
  groups?: readonly string[];
}

export interface CatalogOptions {
  /** HMAC secrets of the site (`HostConfig.signingKeys`); the first encrypts link tokens. */
  signingKeys: readonly string[];
  /** The clock. */
  now?: () => Date;
}

// ---------------------------------------------------------------------------
// Row shapes (snake_case, as stored)

interface UserRow {
  id: string;
  name: string;
  email: string | null;
  email_verified: number;
  avatar: string | null;
  site_role: string;
  created_at: string;
  disabled_at: string | null;
}
interface IdentityRow {
  provider: string;
  subject: string;
  user_id: string;
  created_at: string;
}
interface SessionRow {
  id_hash: string;
  user_id: string;
  created_at: string;
  seen_at: string;
  expires_at: string;
  user_agent: string | null;
  provider: string | null;
  subject: string | null;
  per_request: number | null;
}
interface ArtifactDbRow {
  id: string;
  type: string;
  type_release: string | null;
  title: string;
  owner_user: string;
  workspace_id: string | null;
  general_access: string;
  settings_json: string;
  grants_version: number;
  created_at: string;
  updated_at: string;
  trashed_at: string | null;
}
interface GrantRow {
  artifact_id: string;
  subject_kind: string;
  subject: string;
  role: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
}
interface LinkRow {
  id: string;
  artifact_id: string;
  role: string;
  token_enc: string;
  enabled: number;
  created_at: string;
}
interface GuestRow {
  id: string;
  link_id: string;
  artifact_id: string;
  name: string;
  joined_at: string;
  seen_at: string | null;
  user_id: string | null;
}
interface AgentTokenRow {
  id: string;
  user_id: string;
  label: string;
  harness: string | null;
  scopes: string;
  created_at: string;
  access_expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  token_hash?: string;
  refresh_hash?: string;
  rotated_at?: string | null;
}
interface DeviceCodeRow {
  device_code_hash: string;
  user_code: string;
  client_json: string;
  status: string;
  user_id: string | null;
  created_at: string;
  expires_at: string;
  poll_interval: number;
  last_polled_at: string | null;
}
interface OAuthClientRow {
  id: string;
  metadata_url: string | null;
  name: string;
  redirect_uris: string;
  created_at: string;
}
interface OAuthCodeRow {
  client_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  scopes: string;
  resource: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}
interface OutboxRow {
  id: number;
  artifact_id: string;
  to_user: string;
  kind: string;
  payload_json: string;
  created_at: string;
  delivered_at: string | null;
  acked_at: string | null;
}
interface AuditRow {
  id: string;
  at: string;
  actor_kind: string;
  actor_id: string | null;
  artifact_id: string | null;
  action: string;
  detail_json: string | null;
  ip: string | null;
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

const toUser = (r: UserRow): UserRecord => ({
  id: r.id,
  name: r.name,
  email: r.email,
  emailVerified: Number(r.email_verified) === 1,
  avatar: r.avatar,
  siteRole: r.site_role === 'admin' ? 'admin' : 'member',
  createdAt: r.created_at,
  disabledAt: r.disabled_at,
});
const toIdentity = (r: IdentityRow): IdentityRecord => ({ provider: r.provider, subject: r.subject, userId: r.user_id, createdAt: r.created_at });
const toSession = (r: SessionRow): SessionRecord => ({ idHash: r.id_hash, userId: r.user_id, createdAt: r.created_at, seenAt: r.seen_at, expiresAt: r.expires_at, userAgent: r.user_agent, provider: r.provider ?? null, subject: r.subject ?? null, perRequest: Number(r.per_request ?? 0) === 1 });
const toArtifact = (r: ArtifactDbRow): ArtifactRow => ({
  id: r.id,
  type: r.type,
  typeRelease: r.type_release,
  title: r.title,
  ownerUser: r.owner_user,
  workspaceId: r.workspace_id,
  generalAccess: (['restricted', 'link', 'public'].includes(r.general_access) ? r.general_access : 'restricted') as GeneralAccess,
  settings: { ...DEFAULT_ARTIFACT_SETTINGS, ...parseJson<Partial<ArtifactSettings>>(r.settings_json, {}) },
  grantsVersion: Number(r.grants_version),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  trashedAt: r.trashed_at,
});
const toGrant = (r: GrantRow): GrantRecord => ({
  artifactId: r.artifact_id,
  subjectKind: r.subject_kind as GrantSubjectKind,
  subject: r.subject,
  role: r.role as ShareRole,
  createdBy: r.created_by,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});
const toLink = (r: LinkRow): LinkRecord => ({ id: r.id, artifactId: r.artifact_id, role: r.role as ShareRole, enabled: Number(r.enabled) === 1, createdAt: r.created_at });
const toGuest = (r: GuestRow): GuestRecord => ({ id: r.id, linkId: r.link_id, artifactId: r.artifact_id, name: r.name, joinedAt: r.joined_at, seenAt: r.seen_at, userId: r.user_id ?? null });
const toAgentToken = (r: AgentTokenRow): AgentTokenRecord => ({
  id: r.id,
  userId: r.user_id,
  label: r.label,
  harness: r.harness,
  scopes: parseJson<string[]>(r.scopes, []),
  createdAt: r.created_at,
  accessExpiresAt: r.access_expires_at,
  usedAt: r.used_at,
  revokedAt: r.revoked_at,
});
const toDeviceCode = (r: DeviceCodeRow): DeviceCodeRecord => ({
  deviceCodeHash: r.device_code_hash,
  userCode: r.user_code,
  client: parseJson<DeviceClient>(r.client_json, { name: 'unknown' }),
  status: r.status as DeviceCodeStatus,
  userId: r.user_id,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  interval: Number(r.poll_interval),
  lastPolledAt: r.last_polled_at,
});
const toOAuthClient = (r: OAuthClientRow): OAuthClientRecord => ({ id: r.id, metadataUrl: r.metadata_url, name: r.name, redirectUris: parseJson<string[]>(r.redirect_uris, []), createdAt: r.created_at });
const toOAuthCode = (r: OAuthCodeRow): OAuthCodeRecord => ({
  clientId: r.client_id,
  userId: r.user_id,
  redirectUri: r.redirect_uri,
  codeChallenge: r.code_challenge,
  scopes: parseJson<string[]>(r.scopes, []),
  resource: r.resource,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  usedAt: r.used_at,
});
const toOutbox = (r: OutboxRow): OutboxRecord => ({
  id: Number(r.id),
  artifactId: r.artifact_id,
  toUser: r.to_user,
  kind: r.kind,
  payload: parseJson<unknown>(r.payload_json, null),
  createdAt: r.created_at,
  deliveredAt: r.delivered_at,
  ackedAt: r.acked_at,
});
const toAudit = (r: AuditRow): AuditRecord => ({
  id: r.id,
  at: r.at,
  actorKind: r.actor_kind as AuditRecord['actorKind'],
  actorId: r.actor_id,
  artifactId: r.artifact_id,
  action: r.action,
  detail: parseJson<unknown>(r.detail_json, null),
  ip: r.ip,
});

/** A new artifact id in the daemon's format: `art_` + base36 time + 16 hex digits. */
export function newArtifactId(now: Date = new Date()): string {
  const time = now.getTime().toString(36).padStart(9, '0');
  let hex = '';
  for (const byte of randomBytes(8)) hex += byte.toString(16).padStart(2, '0');
  return `art_${time}${hex}`;
}

/** Revoking an agent grant ends its artifact chat memberships too, keeping their messages (owner rows have no client). */
const DISABLE_CHAT_GRANT = "UPDATE artifact_chat_members SET disabled_at = ? WHERE grant_id = ? AND client_id <> '' AND disabled_at IS NULL";
const DISABLE_CHAT_USER_GRANTS = "UPDATE artifact_chat_members SET disabled_at = ? WHERE user_id = ? AND client_id <> '' AND disabled_at IS NULL";
// The same for the account conversations' rosters (migration 28): every row there is an agent's grant.
const DISABLE_CONVERSATION_GRANT = 'UPDATE account_conversation_members SET disabled_at = ? WHERE grant_id = ? AND disabled_at IS NULL';
const DISABLE_CONVERSATION_USER_GRANTS = 'UPDATE account_conversation_members SET disabled_at = ? WHERE user_id = ? AND disabled_at IS NULL';
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

/** A device sign-in code a person types, `XXXX-XXXX` (consonants only, so no words and no 0/O, 1/I). */
function newUserCode(): string {
  let out = '';
  while (out.length < 8) {
    for (const byte of randomBytes(16)) {
      // Rejection sampling keeps every letter equally likely.
      if (byte >= 240 || out.length >= 8) continue;
      out += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
    }
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** A typed user code in the stored form (`bcdf ghjk` → `BCDF-GHJK`), or `null`. */
export function normalizeUserCode(text: string): string | null {
  const letters = text.toUpperCase().replace(/[^A-Z]/g, '');
  if (letters.length !== 8 || [...letters].some((c) => !USER_CODE_ALPHABET.includes(c))) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The stored subject of a grant (emails and domains lower case). */
function normalizeSubject(kind: GrantSubjectKind, subject: string): string {
  return kind === 'email' || kind === 'domain' ? subject.trim().toLowerCase() : subject;
}

/** The statement that invalidates an artifact's page tokens. */
export { isD1WriteQuotaError };

/** How long a permanent deletion's claim holds before a later deletion may take it over (`Catalog.claimPurge`). */
export const PURGE_CLAIM_STALE_MS = 10 * 60_000;

/** A restore refused because a permanent deletion has claimed the artifact. */
function purgeInProgress(): Error {
  return httpError('conflict', 'This artifact is being deleted for good, so it can no longer be restored.', {
    status: 409,
    fix: 'Delete it forever (or empty the trash) again to finish deleting it.',
  });
}

function bump(artifactId: string): SqlStatement {
  return { sql: 'UPDATE artifacts SET grants_version = grants_version + 1 WHERE id = ?', params: [artifactId] };
}

/** SQL `IN (?, ?, …)` placeholders. */
function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/** Grants that match a user: `WHERE` text and its parameters (expiry included). */
function grantMatch(who: GrantSubjectQuery, now: string): { where: string; params: SqlValue[] } {
  const terms = ["(subject_kind = 'user' AND subject = ?)"];
  const params: SqlValue[] = [who.id];
  if (who.email && who.emailVerified) {
    const email = normalizeEmail(who.email);
    terms.push("(subject_kind = 'email' AND subject = ?)");
    params.push(email);
    const domain = email.slice(email.lastIndexOf('@') + 1);
    if (domain) {
      terms.push("(subject_kind = 'domain' AND subject = ?)");
      params.push(domain);
    }
  }
  if (who.groups && who.groups.length > 0) {
    terms.push(`(subject_kind = 'group' AND subject IN (${placeholders(who.groups.length)}))`);
    params.push(...who.groups);
  }
  return { where: `(expires_at IS NULL OR expires_at > ?) AND (${terms.join(' OR ')})`, params: [now, ...params] };
}

/** A folder write refused: 400 for a name, 404 for something missing, 409 for the rest (as the daemon answers). */
function folderRefused(code: string, message: string, current?: unknown): Error {
  const status = code === FOLDER_ERRORS.nameInvalid ? 400 : code === FOLDER_ERRORS.notFound ? 404 : 409;
  return httpError(code, message, { status, ...(current !== undefined ? { current } : {}) });
}

function folderNameRefused(problem: string): Error {
  const what = problem === 'empty' ? 'empty' : problem === 'too_long' ? `longer than ${FOLDER_LIMITS.name} characters` : 'made with control or invisible characters';
  return folderRefused(FOLDER_ERRORS.nameInvalid, `A folder name cannot be ${what}.`);
}

function folderStale(folder: FolderRow): Error {
  return folderRefused(FOLDER_ERRORS.stale, 'The folder changed since it was read: read it again.', { etag: String(folder.etag) });
}

function movedElsewhere(now: string | null): Error {
  return folderRefused(FOLDER_ERRORS.movedElsewhere, `It is not where the request says: it is ${now === null ? 'at the top level' : `in ${now}`} now.`, { folderId: now });
}

function moveRefusedMessage(refusal: string, limits: FolderLimits): string {
  switch (refusal) {
    case 'self':
    case 'inside':
      return 'A folder cannot go into itself or a folder inside it.';
    case 'too_deep':
      return `Folders go ${limits.depth} levels deep at most.`;
    case 'full':
      return `That folder holds ${limits.children} folders, as many as it can.`;
    default:
      return 'That folder does not take it.';
  }
}

/** A project write refused: 404 for none, 409 for the rest. */
function projectRefused(code: string, message: string, current?: unknown): Error {
  return httpError(code, message, { status: code === PROJECT_ERRORS.notFound ? 404 : 409, ...(current !== undefined ? { current } : {}) });
}

/** Whether a request's `etag` (a string, or a number from a careless caller) is not the folder's. */
function staleEtag(folder: FolderRow, etag: unknown): boolean {
  return etag !== undefined && etag !== null && String(etag) !== String(folder.etag);
}

/** The same for a project's `etag`. */
function staleProject(project: ProjectRecord, etag: unknown): boolean {
  return etag !== undefined && etag !== null && String(etag) !== String(project.etag);
}

/** A folder's parent in its tree, or `null` at the top level or when the parent is gone (or is itself). */
function parentIn(byId: ReadonlyMap<string, FolderRow>, folder: FolderRow): string | null {
  const parent = folder.parentId;
  return parent !== null && parent !== folder.id && byId.has(parent) ? parent : null;
}

/** Folder rows of a chain query, each once, in the order read. */
function chainRows(rows: readonly FolderDbRow[]): FolderRow[] {
  const seen = new Set<string>();
  const out: FolderRow[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(toFolder(row));
  }
  return out;
}

/** The site's records. Create with {@link Catalog.open} (which migrates) or `new Catalog` on a migrated database. */
export class Catalog {
  readonly driver: SqlDriver;
  readonly #keys: readonly string[];
  readonly #now: () => Date;

  constructor(driver: SqlDriver, options: CatalogOptions) {
    if (options.signingKeys.length === 0) throw new TypeError('The catalog needs at least one signing key.');
    this.driver = driver;
    this.#keys = options.signingKeys;
    this.#now = options.now ?? (() => new Date());
  }

  /** Migrates the database, then returns a catalog over it. */
  static async open(driver: SqlDriver, options: CatalogOptions): Promise<Catalog> {
    await migrate(driver);
    return new Catalog(driver, options);
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now().getTime() + offsetMs).toISOString();
  }

  // -------------------------------------------------------------------------
  // Users

  async createUser(input: { id?: string; name: string; email?: string | null; emailVerified?: boolean; avatar?: string | null; siteRole?: SiteRole }): Promise<UserRecord> {
    const id = input.id ?? randomId('usr');
    const email = input.email ? normalizeEmail(input.email) : null;
    await this.driver.run('INSERT INTO users (id, name, email, email_verified, avatar, site_role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id,
      input.name,
      email,
      input.emailVerified ? 1 : 0,
      input.avatar ?? null,
      input.siteRole ?? 'member',
      this.#iso(),
    ]);
    return (await this.getUser(id))!;
  }

  async getUser(id: string): Promise<UserRecord | undefined> {
    const row = await this.driver.get<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
    return row && toUser(row);
  }

  /**
   * Several users by id, in one query however many (the ids go as one JSON parameter, so no limit on bound
   * parameters applies): id → user; unknown ids are left out.
   */
  async getUsers(ids: readonly string[]): Promise<Map<string, UserRecord>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.driver.all<UserRow>('SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(unique)]);
    return new Map(rows.map((row) => [row.id, toUser(row)]));
  }

  async findUserByEmail(email: string): Promise<UserRecord | undefined> {
    const row = await this.driver.get<UserRow>('SELECT * FROM users WHERE email = ?', [normalizeEmail(email)]);
    return row && toUser(row);
  }

  async listUsers(): Promise<UserRecord[]> {
    return (await this.driver.all<UserRow>('SELECT * FROM users ORDER BY created_at, id')).map(toUser);
  }

  /** Changes a user's name, email, verification or avatar (fields left out stay). */
  async updateUser(id: string, patch: { name?: string; email?: string | null; emailVerified?: boolean; avatar?: string | null }): Promise<UserRecord | undefined> {
    const sets: string[] = [];
    const params: SqlValue[] = [];
    if (patch.name !== undefined) sets.push('name = ?'), params.push(patch.name);
    if (patch.email !== undefined) sets.push('email = ?'), params.push(patch.email ? normalizeEmail(patch.email) : null);
    if (patch.emailVerified !== undefined) sets.push('email_verified = ?'), params.push(patch.emailVerified ? 1 : 0);
    if (patch.avatar !== undefined) sets.push('avatar = ?'), params.push(patch.avatar);
    if (sets.length > 0) await this.driver.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
    return this.getUser(id);
  }

  async setSiteRole(id: string, role: SiteRole): Promise<boolean> {
    return (await this.driver.run('UPDATE users SET site_role = ? WHERE id = ?', [role, id])).changes === 1;
  }

  /** How many users the site has (disabled ones included). */
  async countUsers(): Promise<number> {
    return Number((await this.driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM users'))?.n ?? 0);
  }

  /** A user's identity-provider groups, each `<provider>:<group>`. */
  async userGroups(id: string): Promise<string[]> {
    const row = await this.driver.get<{ groups_json: string | null }>('SELECT groups_json FROM users WHERE id = ?', [id]);
    return parseJson<string[]>(row?.groups_json ?? null, []);
  }

  /** Replaces the groups one provider reported for a user (`groups` already `<provider>:<group>`), keeping other providers' groups. */
  async setUserGroups(id: string, provider: string, groups: readonly string[]): Promise<string[]> {
    const prefix = `${provider}:`;
    const kept = (await this.userGroups(id)).filter((group) => !group.startsWith(prefix));
    const next = [...new Set([...kept, ...groups])].sort();
    await this.driver.run('UPDATE users SET groups_json = ? WHERE id = ?', [next.length > 0 ? JSON.stringify(next) : null, id]);
    return next;
  }

  /** Disables a user and ends their sessions and agent tokens. */
  async disableUser(id: string): Promise<void> {
    const now = this.#iso();
    await this.driver.batch([
      { sql: 'UPDATE users SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL', params: [now, id] },
      { sql: 'DELETE FROM sessions WHERE user_id = ?', params: [id] },
      { sql: 'UPDATE agent_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', params: [now, id] },
      { sql: DISABLE_CHAT_USER_GRANTS, params: [now, id] },
      { sql: DISABLE_CONVERSATION_USER_GRANTS, params: [now, id] },
    ]);
  }

  // -------------------------------------------------------------------------
  // Identities

  /** Binds an external account to a user (rebinding it if it was bound elsewhere). */
  async linkIdentity(provider: string, subject: string, userId: string): Promise<IdentityRecord> {
    await this.driver.run('INSERT INTO identities (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (provider, subject) DO UPDATE SET user_id = excluded.user_id', [
      provider,
      subject,
      userId,
      this.#iso(),
    ]);
    return (await this.findIdentity(provider, subject))!;
  }

  async findIdentity(provider: string, subject: string): Promise<IdentityRecord | undefined> {
    const row = await this.driver.get<IdentityRow>('SELECT * FROM identities WHERE provider = ? AND subject = ?', [provider, subject]);
    return row && toIdentity(row);
  }

  async listIdentities(userId: string): Promise<IdentityRecord[]> {
    return (await this.driver.all<IdentityRow>('SELECT * FROM identities WHERE user_id = ? ORDER BY created_at', [userId])).map(toIdentity);
  }

  // -------------------------------------------------------------------------
  // Sessions

  /** Starts a session; `token` (the cookie value) is returned only here. */
  async createSession(input: {
    userId: string;
    ttlMs: number;
    userAgent?: string | null;
    /** The provider that signed the person in, and the subject it named (see {@link SessionRecord.provider}). */
    provider?: string | null;
    subject?: string | null;
    perRequest?: boolean;
  }): Promise<{ token: string; session: SessionRecord }> {
    const token = randomToken(32);
    const idHash = await sha256Hex(token);
    const now = this.#iso();
    await this.driver.run('INSERT INTO sessions (id_hash, user_id, created_at, seen_at, expires_at, user_agent, provider, subject, per_request) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      idHash,
      input.userId,
      now,
      now,
      this.#iso(input.ttlMs),
      input.userAgent ?? null,
      input.provider ?? null,
      input.subject ?? null,
      input.perRequest ? 1 : 0,
    ]);
    return { token, session: (await this.#sessionByHash(idHash))! };
  }

  async #sessionByHash(idHash: string): Promise<SessionRecord | undefined> {
    const row = await this.driver.get<SessionRow>('SELECT * FROM sessions WHERE id_hash = ?', [idHash]);
    return row && toSession(row);
  }

  /** The unexpired session of a cookie value whose user is not disabled. */
  async findSession(token: string): Promise<SessionRecord | undefined> {
    const row = await this.driver.get<SessionRow>(
      'SELECT s.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL',
      [await sha256Hex(token), this.#iso()],
    );
    return row && toSession(row);
  }

  /** Marks a session seen and extends it to `ttlMs` from now (rolling expiry). */
  async touchSession(idHash: string, ttlMs: number): Promise<void> {
    await this.driver.run('UPDATE sessions SET seen_at = ?, expires_at = ? WHERE id_hash = ?', [this.#iso(), this.#iso(ttlMs), idHash]);
  }

  async listSessions(userId: string): Promise<SessionRecord[]> {
    return (await this.driver.all<SessionRow>('SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY seen_at DESC', [userId, this.#iso()])).map(toSession);
  }

  async revokeSession(idHash: string): Promise<boolean> {
    return (await this.driver.run('DELETE FROM sessions WHERE id_hash = ?', [idHash])).changes === 1;
  }

  async revokeUserSessions(userId: string): Promise<number> {
    return (await this.driver.run('DELETE FROM sessions WHERE user_id = ?', [userId])).changes;
  }

  /** Ends every session and agent token of a user (the account stays): how many of each ended. */
  async endUserSessions(userId: string): Promise<{ sessions: number; tokens: number }> {
    // Tokens first: a token cannot mint a session, so nothing comes back between the two.
    const now = this.#iso();
    const tokens = (await this.driver.run('UPDATE agent_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [now, userId])).changes;
    await this.driver.batch([
      { sql: DISABLE_CHAT_USER_GRANTS, params: [now, userId] },
      { sql: DISABLE_CONVERSATION_USER_GRANTS, params: [now, userId] },
    ]);
    const sessions = (await this.driver.run('DELETE FROM sessions WHERE user_id = ?', [userId])).changes;
    return { sessions, tokens };
  }

  /** Deletes expired sessions; returns how many. */
  async purgeExpiredSessions(): Promise<number> {
    return (await this.driver.run('DELETE FROM sessions WHERE expires_at <= ?', [this.#iso()])).changes;
  }

  // -------------------------------------------------------------------------
  // Artifacts

  async createArtifact(input: {
    id?: string;
    type: string;
    typeRelease?: string | null;
    title: string;
    ownerUser: string;
    workspaceId?: string | null;
    /** An explicitly selected, private folder owned by ownerUser. Checked again in the INSERT. */
    privateFolderId?: string | null;
    /** Web Library placement, authorized by the native route before calling this method. */
    folderId?: string | null;
    generalAccess?: GeneralAccess;
    settings?: Partial<ArtifactSettings>;
    /**
     * A private archive import's claim (`archive-imports.ts`): the row is published only while that claim still names
     * this id, so an attempt whose expired claim a retry took over can never publish a second artifact for the key.
     */
    importClaim?: { userId: string; key: string };
  }): Promise<ArtifactRow> {
    const id = input.id ?? newArtifactId(this.#now());
    if (!ARTIFACT_ID.test(id)) throw httpError('invalid_argument', `Not an artifact id: ${id}`);
    const now = this.#iso();
    if (input.privateFolderId !== undefined && input.folderId !== undefined) throw httpError('invalid_argument', 'Use only one folder placement option.');
    const folderId = input.privateFolderId ?? input.folderId ?? null;
    // File the artifact in the same statement that publishes its catalog row. Refuse a folder
    // deleted, transferred, or shared while the platform was preparing the content.
    const inserted = await this.driver.run(
      `WITH RECURSIVE ${chainCte('SELECT ?, 0')}
       INSERT INTO artifacts (id, type, type_release, title, owner_user, workspace_id, general_access, settings_json, grants_version, created_at, updated_at, folder_id)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?
       WHERE (? IS NULL OR (
         EXISTS (SELECT 1 FROM folders WHERE id = ?)
         AND (? = 0 OR NOT EXISTS (
           SELECT 1 FROM oa_chain c LEFT JOIN folders f ON f.id = c.id
           WHERE f.id IS NULL OR f.owner_user <> ? OR f.general_access <> 'restricted'
             OR EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = f.id)
         ))
       ))
       AND (? IS NULL OR EXISTS (SELECT 1 FROM archive_import_requests WHERE user_id = ? AND request_key = ? AND artifact_id = ?))`,
      [
        folderId,
        id,
        input.type,
        input.typeRelease ?? null,
        input.title,
        input.ownerUser,
        input.workspaceId ?? null,
        input.generalAccess ?? 'restricted',
        JSON.stringify({ ...DEFAULT_ARTIFACT_SETTINGS, ...input.settings }),
        now,
        now,
        folderId,
        folderId,
        folderId,
        input.privateFolderId !== undefined ? 1 : 0,
        input.ownerUser,
        input.importClaim ? 1 : null,
        input.importClaim?.userId ?? null,
        input.importClaim?.key ?? null,
        id,
      ],
    );
    if (inserted.changes !== 1) {
      if (input.importClaim) {
        const claim = await this.driver.get('SELECT 1 AS held FROM archive_import_requests WHERE user_id = ? AND request_key = ? AND artifact_id = ?', [input.importClaim.userId, input.importClaim.key, id]);
        if (!claim) throw httpError('conflict', 'A newer attempt with the same import key took over this import. No second artifact was created.', { status: 409 });
      }
      if (input.privateFolderId !== undefined) throw httpError('conflict', 'The destination folder is no longer private, owned by you, and present.', { status: 409 });
      throw httpError('not_found', 'The destination folder no longer exists.');
    }
    return (await this.getArtifact(id))!;
  }

  /**
   * Artifacts outside the trash in id order, `after` an id, at most `limit`, only `owner`'s when given: one indexed
   * query (the primary key, or `artifacts_owner`). Plugins' `ctx.host.artifacts.list`.
   */
  async listArtifactSummaries(options: { owner?: string; after?: string; limit: number }): Promise<Array<{ id: string; title: string; type: string; owner: string; updatedAt: string }>> {
    const where = ['trashed_at IS NULL'];
    const params: SqlValue[] = [];
    if (options.owner) where.push('owner_user = ?'), params.push(options.owner);
    if (options.after) where.push('id > ?'), params.push(options.after);
    const rows = await this.driver.all<{ id: string; title: string; type: string; owner_user: string; updated_at: string }>(
      `SELECT id, title, type, owner_user, updated_at FROM artifacts WHERE ${where.join(' AND ')} ORDER BY id LIMIT ?`,
      [...params, options.limit],
    );
    return rows.map((r) => ({ id: r.id, title: r.title, type: r.type, owner: r.owner_user, updatedAt: r.updated_at }));
  }

  /** How many artifacts a user owns outside the trash. */
  async countOwnedArtifacts(userId: string): Promise<number> {
    return Number((await this.driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM artifacts WHERE owner_user = ? AND trashed_at IS NULL', [userId]))?.n ?? 0);
  }

  async getArtifact(id: string): Promise<ArtifactRow | undefined> {
    const row = await this.driver.get<ArtifactDbRow>('SELECT * FROM artifacts WHERE id = ?', [id]);
    return row && toArtifact(row);
  }

  /** Several artifacts by id, in one query (as {@link getUsers}): id → row; unknown ids are left out. */
  async getArtifacts(ids: readonly string[]): Promise<Map<string, ArtifactRow>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.driver.all<ArtifactDbRow>('SELECT * FROM artifacts WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(unique)]);
    return new Map(rows.map((row) => [row.id, toArtifact(row)]));
  }

  /** A user's own artifacts outside the trash, most recently updated first: one query on `artifacts_owner` (a Link's list). */
  async listOwnedArtifacts(userId: string): Promise<ArtifactRow[]> {
    const rows = await this.driver.all<ArtifactDbRow>('SELECT * FROM artifacts WHERE owner_user = ? AND trashed_at IS NULL ORDER BY updated_at DESC, id', [userId]);
    return rows.map(toArtifact);
  }

  /**
   * The artifacts a user sees in their library: the ones they own plus the
   * ones an unexpired user, verified-email, domain or group grant shares with
   * them (not public access), plus the ones they opened through a share link
   * while signed in (decision 20: whether that link still works is the
   * caller's to check, with the role), plus the ones in a folder they may have
   * a role in (their own tree, a folder shared with them or whose link they
   * opened, and every folder inside one; again the role is the caller's to
   * work out), most recently updated first.
   * `trashed: true` lists their own trashed artifacts instead.
   */
  async listArtifactsFor(user: GrantSubjectQuery, options: { trashed?: boolean } = {}): Promise<ArtifactRow[]> {
    if (options.trashed) {
      const rows = await this.driver.all<ArtifactDbRow>('SELECT * FROM artifacts WHERE owner_user = ? AND trashed_at IS NOT NULL ORDER BY trashed_at DESC', [user.id]);
      return rows.map(toArtifact);
    }
    const now = this.#iso();
    const match = grantMatch(user, now);
    const reach = reachCte(user, now);
    const rows = await this.driver.all<ArtifactDbRow>(
      `WITH RECURSIVE ${reach.sql} SELECT * FROM artifacts WHERE trashed_at IS NULL AND (owner_user = ? OR id IN (SELECT artifact_id FROM grants WHERE ${match.where}) OR id IN (SELECT artifact_id FROM guests WHERE user_id = ?) OR folder_id IN (SELECT id FROM oa_reach)) ORDER BY updated_at DESC, id`,
      [...reach.params, user.id, ...match.params, user.id],
    );
    return rows.map(toArtifact);
  }

  /**
   * {@link listArtifactsFor} with what working out the person's role on each needs, in a fixed number of queries
   * (five, however many artifacts and folders): the rows (each with whether it has any grant, for the Library's
   * "shared" flag, and the folder it is in); the grants that name this person, on artifacts and on folders; their
   * link-guest rows, on artifacts and on folders, each with the link it names; their pins; and the folders they may
   * have a role in (with every folder inside one). Shares and links of artifacts and of folders come back from one
   * query each because they have one shape: the list costs what it did before folders. Subqueries rather than id
   * lists, so the number of bound parameters does not grow with the list (D1 allows 100).
   */
  async listArtifactsWithAccess(
    user: GrantSubjectQuery,
    options: { trashed?: boolean } = {},
  ): Promise<{
    rows: Array<ArtifactRow & { hasGrants: boolean; folderId: string | null }>;
    grants: GrantRecord[];
    guests: GuestRecord[];
    links: LinkRecord[];
    pins: Set<string>;
    folders: FolderFacts & { folders: ListedFolder[] };
  }> {
    const now = this.#iso();
    const match = grantMatch(user, now);
    const reach = reachCte(user, now);
    const hasGrants = 'EXISTS (SELECT 1 FROM grants g WHERE g.artifact_id = artifacts.id) AS oa_has_grants';
    type Row = ArtifactDbRow & { oa_has_grants: number; folder_id: string | null };
    const rows = options.trashed
      ? await this.driver.all<Row>(`SELECT artifacts.*, ${hasGrants} FROM artifacts WHERE owner_user = ? AND trashed_at IS NOT NULL ORDER BY trashed_at DESC`, [user.id])
      : await this.driver.all<Row>(
          `WITH RECURSIVE ${reach.sql} SELECT artifacts.*, ${hasGrants} FROM artifacts WHERE trashed_at IS NULL AND (owner_user = ? OR id IN (SELECT artifact_id FROM grants WHERE ${match.where}) OR id IN (SELECT artifact_id FROM guests WHERE user_id = ?) OR folder_id IN (SELECT id FROM oa_reach)) ORDER BY updated_at DESC, id`,
          [...reach.params, user.id, ...match.params, user.id],
        );
    const folderMatch = folderGrantMatch(user, now);
    type SharedGrantRow = GrantRow & { oa_on: 'artifact' | 'folder' };
    type SharedGuestRow = GuestRow & { oa_on: 'artifact' | 'folder'; l_target: string | null; l_role: string | null; l_enabled: number | null; l_created_at: string | null };
    const [grants, guests, pins, folders] = await Promise.all([
      this.driver.all<SharedGrantRow>(
        `SELECT 'artifact' AS oa_on, artifact_id, subject_kind, subject, role, created_by, created_at, expires_at FROM grants WHERE ${match.where} UNION ALL SELECT 'folder', folder_id, subject_kind, subject, role, created_by, created_at, expires_at FROM folder_grants WHERE ${folderMatch.where} ORDER BY oa_on, created_at, subject_kind, subject`,
        [...match.params, ...folderMatch.params],
      ),
      this.driver.all<SharedGuestRow>(
        `SELECT 'artifact' AS oa_on, g.id AS id, g.link_id AS link_id, g.artifact_id AS artifact_id, g.name AS name, g.joined_at AS joined_at, g.seen_at AS seen_at, g.user_id AS user_id, l.artifact_id AS l_target, l.role AS l_role, l.enabled AS l_enabled, l.created_at AS l_created_at FROM guests g LEFT JOIN links l ON l.id = g.link_id WHERE g.user_id = ? UNION ALL SELECT 'folder', NULL, fg.link_id, fg.folder_id, NULL, fg.joined_at, NULL, fg.user_id, fl.folder_id, fl.role, fl.enabled, fl.created_at FROM folder_guests fg LEFT JOIN folder_links fl ON fl.id = fg.link_id WHERE fg.user_id = ? ORDER BY oa_on, joined_at, id`,
        [user.id, user.id],
      ),
      this.pinnedBy(user.id),
      this.driver.all<FolderDbRow & { oa_shared: number }>(`WITH RECURSIVE ${reach.sql} SELECT folders.*, ${SHARED_HERE} FROM folders WHERE id IN (SELECT id FROM oa_reach) ORDER BY created_at, id`, reach.params),
    ]);
    const artifactGuests = guests.filter((row) => row.oa_on === 'artifact');
    const folderGuests = guests.filter((row) => row.oa_on === 'folder');
    // The links the person opened (one each, however many rows name it): all that a role from a link reads.
    const links = new Map<string, LinkRecord>();
    for (const row of artifactGuests) {
      if (row.l_role === null || row.l_target === null || links.has(row.link_id)) continue;
      links.set(row.link_id, { id: row.link_id, artifactId: row.l_target, role: row.l_role as ShareRole, enabled: Number(row.l_enabled) === 1, createdAt: row.l_created_at ?? '' });
    }
    const opened = guestsAndLinks(folderGuests.map((row) => ({ link_id: row.link_id, folder_id: row.artifact_id, user_id: row.user_id!, joined_at: row.joined_at, l_folder: row.l_target, l_role: row.l_role, l_enabled: row.l_enabled, l_created_at: row.l_created_at })));
    return {
      rows: rows.map((row) => ({ ...toArtifact(row), hasGrants: Number(row.oa_has_grants) === 1, folderId: row.folder_id ?? null })),
      grants: grants.filter((row) => row.oa_on === 'artifact').map(toGrant),
      guests: artifactGuests.map(toGuest),
      links: [...links.values()],
      pins,
      folders: {
        folders: folders.map((row) => ({ ...toFolder(row), sharedHere: Number(row.oa_shared) === 1 })),
        grants: grants.filter((row) => row.oa_on === 'folder').map((row) => toFolderGrant({ ...row, folder_id: row.artifact_id })),
        links: opened.links,
        guests: opened.guests,
      },
    };
  }

  /** Records an edit: `updated_at` now, and the title and type release when given. */
  async touchArtifact(id: string, patch: { title?: string; typeRelease?: string | null } = {}): Promise<ArtifactRow | undefined> {
    const sets = ['updated_at = ?'];
    const params: SqlValue[] = [this.#iso()];
    if (patch.title !== undefined) sets.push('title = ?'), params.push(patch.title);
    if (patch.typeRelease !== undefined) sets.push('type_release = ?'), params.push(patch.typeRelease);
    await this.driver.run(`UPDATE artifacts SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
    return this.getArtifact(id);
  }

  /** Moves an artifact to the trash (only its owner and admins may open it there); false when missing or already there. */
  async trashArtifact(id: string): Promise<boolean> {
    const artifact = await this.getArtifact(id);
    if (!artifact || artifact.trashedAt !== null) return false;
    // A folder whose home page it was goes back to its listing (restoring it does not make it the home again).
    await this.driver.batch([{ sql: 'UPDATE artifacts SET trashed_at = ? WHERE id = ?', params: [this.#iso(), id] }, bump(id), { sql: 'UPDATE folders SET home_artifact = NULL, etag = etag + 1 WHERE home_artifact = ?', params: [id] }]);
    return true;
  }

  /**
   * Takes an artifact out of the trash, back into the folder it was in; false when missing or not trashed. With
   * `privateOwner`, only when that owner owns it and its folder chain is still theirs, restricted and granted to no one,
   * checked in the same statement that restores it: a folder shared while the artifact sat in the trash would otherwise
   * show it to new people. Refused (409 `conflict`) while a permanent deletion has claimed it ({@link claimPurge}): the
   * deletion may already have removed its files, and it would delete the restored artifact anyway.
   */
  async restoreArtifact(id: string, options: { privateOwner?: string } = {}): Promise<boolean> {
    const artifact = await this.getArtifact(id);
    if (!artifact || artifact.trashedAt === null) return false;
    if (options.privateOwner !== undefined) {
      const updated = await this.driver.run(
        `WITH RECURSIVE ${chainCte('SELECT folder_id, 0 FROM artifacts WHERE id = ? AND folder_id IS NOT NULL')}
         UPDATE artifacts SET trashed_at = NULL, grants_version = grants_version + 1
         WHERE id = ? AND owner_user = ? AND trashed_at IS NOT NULL AND purge_claim IS NULL
           AND NOT EXISTS (SELECT 1 FROM oa_chain c LEFT JOIN folders f ON f.id = c.id
             WHERE f.id IS NULL OR f.owner_user <> ? OR f.general_access <> 'restricted'
               OR EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = f.id))`,
        [id, id, options.privateOwner, options.privateOwner],
      );
      if (updated.changes === 1) return true;
      const now = await this.getArtifact(id);
      if (!now || now.trashedAt === null) return false;
      if (await this.purgeClaimOf(id)) throw purgeInProgress();
      throw httpError('not_granted', 'Its folder is no longer private, so restoring it would show it to more people.', {
        status: 403,
        fix: 'Restore it from the Library, where the owner sees who will get access.',
      });
    }
    // One conditional statement (it raises `grants_version` as `bump` does): a deletion that claimed it in between wins.
    const updated = await this.driver.run('UPDATE artifacts SET trashed_at = NULL, grants_version = grants_version + 1 WHERE id = ? AND trashed_at IS NOT NULL AND purge_claim IS NULL', [id]);
    if (updated.changes === 1) return true;
    const now = await this.getArtifact(id);
    if (!now || now.trashedAt === null) return false;
    throw purgeInProgress();
  }

  /**
   * Claims a trashed artifact for permanent deletion: answers the claim's token, or null when it is not (or no longer)
   * that artifact in the trash. `expect` binds the claim to what the caller saw: its owner, the `trashedAt` and
   * `grantsVersion` of the trashed artifact it planned to delete (a restore and a new trip to the trash change both,
   * so a plan made before them deletes nothing). One claim at a time; a claim older than {@link PURGE_CLAIM_STALE_MS},
   * or one given back with {@link retryPurge} after a failure, may be taken over by a later deletion. While claimed,
   * {@link restoreArtifact} is refused.
   */
  async claimPurge(id: string, expect: { owner?: string; trashedAt?: string; grantsVersion?: number } = {}): Promise<string | null> {
    const token = randomId('pc', 16);
    const where = ['id = ?', 'trashed_at IS NOT NULL', '(purge_claim IS NULL OR purge_claimed_at < ?)'];
    const params: SqlValue[] = [token, this.#iso(), id, this.#iso(-PURGE_CLAIM_STALE_MS)];
    if (expect.owner !== undefined) where.push('owner_user = ?'), params.push(expect.owner);
    if (expect.trashedAt !== undefined) where.push('trashed_at = ?'), params.push(expect.trashedAt);
    if (expect.grantsVersion !== undefined) where.push('grants_version = ?'), params.push(expect.grantsVersion);
    const claimed = await this.driver.run(`UPDATE artifacts SET purge_claim = ?, purge_claimed_at = ? WHERE ${where.join(' AND ')}`, params);
    return claimed.changes === 1 ? token : null;
  }

  /**
   * After a deletion failed: the claim stays (its files may be partly gone, so it is not restored), but the next
   * deletion may take it over at once.
   */
  async retryPurge(id: string, token: string): Promise<void> {
    await this.driver.run("UPDATE artifacts SET purge_claimed_at = '' WHERE id = ? AND purge_claim = ?", [id, token]);
  }

  /** The permanent deletion claiming an artifact now (its token and when), or null. */
  async purgeClaimOf(id: string): Promise<{ token: string; claimedAt: string } | null> {
    const row = await this.driver.get<{ purge_claim: string | null; purge_claimed_at: string | null }>('SELECT purge_claim, purge_claimed_at FROM artifacts WHERE id = ?', [id]);
    return row?.purge_claim ? { token: row.purge_claim, claimedAt: row.purge_claimed_at ?? '' } : null;
  }

  /** Trashed artifacts whose `trashed_at` is before `cutoff` (ISO), oldest first, at most `limit`. */
  async listTrashedBefore(cutoff: string, limit = 100): Promise<ArtifactRow[]> {
    const rows = await this.driver.all<ArtifactDbRow>('SELECT * FROM artifacts WHERE trashed_at IS NOT NULL AND trashed_at < ? ORDER BY trashed_at, id LIMIT ?', [cutoff, limit]);
    return rows.map(toArtifact);
  }

  /**
   * Deletes an artifact's record with its grants, links, guests, pins, outbox entries (and the webhook deliveries of
   * them still to make) and what MCP agents saw of it (its files are the caller's). With `claim`, only while that
   * permanent deletion still holds it ({@link claimPurge}), every statement checked in the same transaction; answers
   * whether the record went.
   */
  async deleteArtifact(id: string, options: { claim?: string } = {}): Promise<boolean> {
    const statements: SqlStatement[] = [
      { sql: 'DELETE FROM guests WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM links WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM grants WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM mcp_event_deliveries WHERE outbox_id IN (SELECT id FROM outbox WHERE artifact_id = ?)', params: [id] },
      { sql: 'DELETE FROM outbox WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM request_states WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM pins WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM mcp_seen WHERE artifact_id = ?', params: [id] },
      { sql: 'UPDATE folders SET home_artifact = NULL, etag = etag + 1 WHERE home_artifact = ?', params: [id] },
      { sql: 'DELETE FROM artifact_chat_deliveries WHERE message_id IN (SELECT id FROM artifact_chat_messages WHERE artifact_id = ?)', params: [id] },
      { sql: 'DELETE FROM artifact_chat_messages WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM artifact_chat_members WHERE artifact_id = ?', params: [id] },
      { sql: 'DELETE FROM artifacts WHERE id = ?', params: [id] },
    ];
    const claim = options.claim;
    await this.driver.batch(
      claim === undefined
        ? statements
        : statements.map((st) => ({ sql: `${st.sql} AND EXISTS (SELECT 1 FROM artifacts oa_c WHERE oa_c.id = ? AND oa_c.purge_claim = ?)`, params: [...(st.params ?? []), id, claim] })),
    );
    return (await this.getArtifact(id)) === undefined;
  }

  async setGeneralAccess(id: string, access: GeneralAccess): Promise<ArtifactRow | undefined> {
    await this.driver.batch([{ sql: 'UPDATE artifacts SET general_access = ? WHERE id = ?', params: [access, id] }, bump(id)]);
    return this.getArtifact(id);
  }

  /** Merges settings (does not change who may access, so page tokens stay valid). */
  async setArtifactSettings(id: string, patch: Partial<ArtifactSettings>): Promise<ArtifactRow | undefined> {
    const current = await this.getArtifact(id);
    if (!current) return undefined;
    await this.driver.run('UPDATE artifacts SET settings_json = ? WHERE id = ?', [JSON.stringify({ ...current.settings, ...patch }), id]);
    return this.getArtifact(id);
  }

  /** Hands an artifact to another user; false when it is missing. */
  async setArtifactOwner(id: string, userId: string): Promise<boolean> {
    if (!(await this.getArtifact(id))) return false;
    await this.driver.batch([{ sql: 'UPDATE artifacts SET owner_user = ? WHERE id = ?', params: [userId, id] }, bump(id)]);
    return true;
  }

  /** Invalidates the artifact's page tokens; returns the new version (undefined when it is missing). */
  async bumpGrantsVersion(id: string): Promise<number | undefined> {
    const statement = bump(id);
    await this.driver.run(statement.sql, statement.params);
    return (await this.getArtifact(id))?.grantsVersion;
  }

  // -------------------------------------------------------------------------
  // Grants

  async listGrants(artifactId: string): Promise<GrantRecord[]> {
    return (await this.driver.all<GrantRow>('SELECT * FROM grants WHERE artifact_id = ? ORDER BY created_at, subject_kind, subject', [artifactId])).map(toGrant);
  }

  /** Adds a grant or changes its role and expiry. */
  async upsertGrant(input: { artifactId: string; subjectKind: GrantSubjectKind; subject: string; role: ShareRole; createdBy: string; expiresAt?: string | null }): Promise<GrantRecord> {
    const subject = normalizeSubject(input.subjectKind, input.subject);
    await this.driver.batch([
      {
        sql: 'INSERT INTO grants (artifact_id, subject_kind, subject, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (artifact_id, subject_kind, subject) DO UPDATE SET role = excluded.role, expires_at = excluded.expires_at',
        params: [input.artifactId, input.subjectKind, subject, input.role, input.createdBy, this.#iso(), input.expiresAt ?? null],
      },
      bump(input.artifactId),
    ]);
    const row = await this.driver.get<GrantRow>('SELECT * FROM grants WHERE artifact_id = ? AND subject_kind = ? AND subject = ?', [input.artifactId, input.subjectKind, subject]);
    return toGrant(row!);
  }

  async removeGrant(artifactId: string, subjectKind: GrantSubjectKind, subject: string): Promise<void> {
    await this.driver.batch([
      { sql: 'DELETE FROM grants WHERE artifact_id = ? AND subject_kind = ? AND subject = ?', params: [artifactId, subjectKind, normalizeSubject(subjectKind, subject)] },
      bump(artifactId),
    ]);
  }

  /** The unexpired grants, across artifacts, that match a user (by id, verified email and its domain, groups). */
  async grantsMatching(user: GrantSubjectQuery): Promise<GrantRecord[]> {
    const match = grantMatch(user, this.#iso());
    return (await this.driver.all<GrantRow>(`SELECT * FROM grants WHERE ${match.where} ORDER BY artifact_id`, match.params)).map(toGrant);
  }

  // -------------------------------------------------------------------------
  // Links

  async listLinks(artifactId: string): Promise<LinkRecord[]> {
    return (await this.driver.all<LinkRow>('SELECT * FROM links WHERE artifact_id = ? ORDER BY created_at, role', [artifactId])).map(toLink);
  }

  async getLink(id: string): Promise<LinkRecord | undefined> {
    const row = await this.driver.get<LinkRow>('SELECT * FROM links WHERE id = ?', [id]);
    return row && toLink(row);
  }

  async #linkStatement(id: string, artifactId: string, role: ShareRole, enabled: boolean): Promise<{ token: string; statement: SqlStatement }> {
    const token = randomToken(24);
    return {
      token,
      statement: {
        sql: 'INSERT INTO links (id, artifact_id, role, token_hash, token_enc, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        params: [id, artifactId, role, await sha256Hex(token), await encryptString(token, this.#keys, LINK_TOKEN_PURPOSE), enabled ? 1 : 0, this.#iso()],
      },
    };
  }

  /** Creates the artifact's link for a role (`conflict` when it has one); the clear token comes back here and from {@link linkToken}. */
  async createLink(artifactId: string, role: ShareRole, options: { enabled?: boolean } = {}): Promise<{ link: LinkRecord; token: string }> {
    if (await this.driver.get('SELECT id FROM links WHERE artifact_id = ? AND role = ?', [artifactId, role])) {
      throw httpError('conflict', `The artifact already has a ${role} link.`, { fix: 'Reset it to get a new address.' });
    }
    const id = randomId('lnk');
    const { token, statement } = await this.#linkStatement(id, artifactId, role, options.enabled ?? true);
    await this.driver.batch([statement, bump(artifactId)]);
    return { link: (await this.getLink(id))!, token };
  }

  /** The link a clear token opens (enabled or not). */
  async findLinkByToken(token: string): Promise<LinkRecord | undefined> {
    const row = await this.driver.get<LinkRow>('SELECT * FROM links WHERE token_hash = ?', [await sha256Hex(token)]);
    return row && toLink(row);
  }

  async setLinkEnabled(id: string, enabled: boolean): Promise<LinkRecord | undefined> {
    const link = await this.getLink(id);
    if (!link) return undefined;
    await this.driver.batch([{ sql: 'UPDATE links SET enabled = ? WHERE id = ?', params: [enabled ? 1 : 0, id] }, bump(link.artifactId)]);
    return this.getLink(id);
  }

  /** Gives a link a new token; the old token stops working and the guests who joined through it are removed. */
  async resetLink(id: string): Promise<{ link: LinkRecord; token: string } | undefined> {
    const link = await this.getLink(id);
    if (!link) return undefined;
    const token = randomToken(24);
    await this.driver.batch([
      { sql: 'UPDATE links SET token_hash = ?, token_enc = ? WHERE id = ?', params: [await sha256Hex(token), await encryptString(token, this.#keys, LINK_TOKEN_PURPOSE), id] },
      { sql: 'DELETE FROM guests WHERE link_id = ?', params: [id] },
      bump(link.artifactId),
    ]);
    return { link: (await this.getLink(id))!, token };
  }

  /** A link's clear token, decrypted (null when no signing key opens it, e.g. after every old key was dropped). */
  async linkToken(id: string): Promise<string | null> {
    const row = await this.driver.get<{ token_enc: string }>('SELECT token_enc FROM links WHERE id = ?', [id]);
    return row ? decryptString(row.token_enc, this.#keys, LINK_TOKEN_PURPOSE) : null;
  }

  // -------------------------------------------------------------------------
  // Guests

  /** Someone joins through a link under a name; `secret` (their credential) is returned only here. */
  async joinGuest(linkId: string, name: string): Promise<{ guest: GuestRecord; secret: string }> {
    const link = await this.getLink(linkId);
    if (!link) throw httpError('not_found', 'No such link.');
    const id = randomId('gst');
    const secret = randomToken(32);
    await this.driver.run('INSERT INTO guests (id, link_id, artifact_id, name, secret_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      linkId,
      link.artifactId,
      name,
      await sha256Hex(secret),
      this.#iso(),
    ]);
    return { guest: (await this.getGuest(id))!, secret };
  }

  /**
   * A signed-in user opens a share link (decision 20): they get a guest row with their user id and no secret anyone
   * holds, so the link's role counts for them while the link works, and resetting or turning off the link takes it
   * away. Opening the same link again returns their row. Raises the artifact's `grants_version` (their role changed).
   */
  async joinUserGuest(linkId: string, userId: string, name: string): Promise<GuestRecord> {
    const link = await this.getLink(linkId);
    if (!link) throw httpError('not_found', 'No such link.');
    const kept = await this.driver.get<GuestRow>('SELECT * FROM guests WHERE link_id = ? AND user_id = ?', [linkId, userId]);
    if (kept) return toGuest(kept);
    const id = randomId('gst');
    await this.driver.batch([
      {
        sql: 'INSERT INTO guests (id, link_id, artifact_id, name, secret_hash, joined_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        // Nobody holds this secret: the row is found by user id, never by a cookie.
        params: [id, linkId, link.artifactId, name, await sha256Hex(randomToken(32)), this.#iso(), userId],
      },
      bump(link.artifactId),
    ]);
    return (await this.getGuest(id))!;
  }

  /** The guest rows a signed-in user holds through share links, on one artifact or on all. */
  async listUserGuests(userId: string, artifactId?: string): Promise<GuestRecord[]> {
    const rows = artifactId
      ? await this.driver.all<GuestRow>('SELECT * FROM guests WHERE user_id = ? AND artifact_id = ? ORDER BY joined_at, id', [userId, artifactId])
      : await this.driver.all<GuestRow>('SELECT * FROM guests WHERE user_id = ? ORDER BY joined_at, id', [userId]);
    return rows.map(toGuest);
  }

  async getGuest(id: string): Promise<GuestRecord | undefined> {
    const row = await this.driver.get<GuestRow>('SELECT * FROM guests WHERE id = ?', [id]);
    return row && toGuest(row);
  }

  async findGuestBySecret(secret: string): Promise<GuestRecord | undefined> {
    const row = await this.driver.get<GuestRow>('SELECT * FROM guests WHERE secret_hash = ?', [await sha256Hex(secret)]);
    return row && toGuest(row);
  }

  async listGuests(artifactId: string): Promise<GuestRecord[]> {
    return (await this.driver.all<GuestRow>('SELECT * FROM guests WHERE artifact_id = ? ORDER BY joined_at, id', [artifactId])).map(toGuest);
  }

  async seeGuest(id: string): Promise<void> {
    await this.driver.run('UPDATE guests SET seen_at = ? WHERE id = ?', [this.#iso(), id]);
  }

  /** Changes a guest's role by moving them to the artifact's link for that role (created, disabled, when missing). */
  async setGuestRole(id: string, role: ShareRole): Promise<GuestRecord | undefined> {
    const guest = await this.getGuest(id);
    if (!guest) return undefined;
    const statements: SqlStatement[] = [];
    let target = (await this.driver.get<{ id: string }>('SELECT id FROM links WHERE artifact_id = ? AND role = ?', [guest.artifactId, role]))?.id;
    if (!target) {
      target = randomId('lnk');
      statements.push((await this.#linkStatement(target, guest.artifactId, role, false)).statement);
    }
    statements.push({ sql: 'UPDATE guests SET link_id = ? WHERE id = ?', params: [target, id] }, bump(guest.artifactId));
    await this.driver.batch(statements);
    return this.getGuest(id);
  }

  async removeGuest(id: string): Promise<boolean> {
    const guest = await this.getGuest(id);
    if (!guest) return false;
    await this.driver.batch([{ sql: 'DELETE FROM guests WHERE id = ?', params: [id] }, bump(guest.artifactId)]);
    return true;
  }

  // -------------------------------------------------------------------------
  // Pins (per person)

  /** Pins or unpins an artifact for one person. */
  async setPinned(userId: string, artifactId: string, pinned: boolean): Promise<void> {
    if (pinned) await this.driver.run('INSERT INTO pins (user_id, artifact_id, pinned_at) VALUES (?, ?, ?) ON CONFLICT (user_id, artifact_id) DO NOTHING', [userId, artifactId, this.#iso()]);
    else await this.driver.run('DELETE FROM pins WHERE user_id = ? AND artifact_id = ?', [userId, artifactId]);
  }

  /** The ids of the artifacts a person pinned. */
  async pinnedBy(userId: string): Promise<Set<string>> {
    const rows = await this.driver.all<{ artifact_id: string }>('SELECT artifact_id FROM pins WHERE user_id = ?', [userId]);
    return new Set(rows.map((r) => r.artifact_id));
  }

  // -------------------------------------------------------------------------
  // Library folders (`folders.ts`)
  //
  // The catalog keeps the tree's rules (names, depth, how many, cycles, one owner a tree, `etag` and `from`); who may
  // do what is `authz/folders.ts`'s. Every write that changes who may open what raises the `grants_version` of each
  // artifact it reaches in the same batch, with one statement over the subtree, and hands their ids back. A folder's
  // `etag` moves with its own row (name, description, place, general access), not with its shares and links, which
  // are rows of their own: sharing a folder does not make a rename someone has open stale.

  async getFolder(id: string): Promise<FolderRow | undefined> {
    const row = await this.driver.get<FolderDbRow>('SELECT * FROM folders WHERE id = ?', [id]);
    return row && toFolder(row);
  }

  /** Every folder of a person's own tree, oldest first. */
  async listFoldersOf(ownerUser: string): Promise<FolderRow[]> {
    return (await this.driver.all<FolderDbRow>('SELECT * FROM folders WHERE owner_user = ? ORDER BY created_at, id', [ownerUser])).map(toFolder);
  }

  /**
   * Other people's folders a person may have a role in: shared with them, or whose link they opened, and every folder
   * inside one. Whether a link still works is the caller's to check (`authz/folders.ts`).
   */
  async listFoldersSharedWith(user: GrantSubjectQuery): Promise<FolderRow[]> {
    const reach = reachCte(user, this.#iso());
    const rows = await this.driver.all<FolderDbRow>(`WITH RECURSIVE ${reach.sql} SELECT * FROM folders WHERE id IN (SELECT id FROM oa_reach) AND owner_user <> ? ORDER BY created_at, id`, [...reach.params, user.id]);
    return rows.map(toFolder);
  }

  /** The folder and the folders it is in, from it up to the top level; empty when there is no such folder. */
  async folderChain(id: string): Promise<FolderRow[]> {
    const rows = await this.driver.all<FolderDbRow>(`WITH RECURSIVE ${chainCte('SELECT ?, 0')} SELECT folders.* FROM oa_chain JOIN folders ON folders.id = oa_chain.id ORDER BY oa_chain.n`, [id]);
    return chainRows(rows);
  }

  /** The folder and every folder inside it, at any depth. */
  async folderSubtree(id: string): Promise<FolderRow[]> {
    return (await this.driver.all<FolderDbRow>(`SELECT * FROM folders WHERE id IN (${SUBTREE_IDS}) ORDER BY created_at, id`, [id])).map(toFolder);
  }

  /** The ids of the artifacts in the folder or any folder inside it (trashed ones too). */
  async folderSubtreeArtifacts(id: string): Promise<string[]> {
    return (await this.driver.all<{ id: string }>(`SELECT id FROM artifacts WHERE folder_id IN (${SUBTREE_IDS}) ORDER BY id`, [id])).map((row) => row.id);
  }

  /** The folder an artifact is filed in (`null` at the top level, or in a folder that is gone); undefined without the artifact. */
  async artifactFolderId(artifactId: string): Promise<string | null | undefined> {
    const row = await this.driver.get<{ folder_id: string | null; live: string | null }>('SELECT a.folder_id, f.id AS live FROM artifacts a LEFT JOIN folders f ON f.id = a.folder_id WHERE a.id = ?', [artifactId]);
    return row ? (row.live ?? null) : undefined;
  }

  /**
   * The folders a person sees in their library and what their role on each needs, in four queries however many: the
   * folders they may have a role in (their own tree, folders shared with them or whose link they opened, and every
   * folder inside one; each with whether it is shared by itself), the folder shares that name them, the folder links
   * they opened with those links, and their folder pins.
   */
  async listFoldersWithAccess(user: GrantSubjectQuery): Promise<FolderFacts & { folders: ListedFolder[]; pins: Set<string> }> {
    const now = this.#iso();
    const reach = reachCte(user, now);
    const match = folderGrantMatch(user, now);
    const [folders, grants, opened, pins] = await Promise.all([
      this.driver.all<FolderDbRow & { oa_shared: number }>(`WITH RECURSIVE ${reach.sql} SELECT folders.*, ${SHARED_HERE} FROM folders WHERE id IN (SELECT id FROM oa_reach) ORDER BY created_at, id`, reach.params),
      this.driver.all<FolderGrantRow>(`SELECT * FROM folder_grants WHERE ${match.where} ORDER BY created_at, subject_kind, subject`, match.params),
      this.driver.all<FolderGuestLinkRow>(`SELECT ${GUEST_LINK_COLUMNS} FROM folder_guests fg LEFT JOIN folder_links fl ON fl.id = fg.link_id WHERE fg.user_id = ? ORDER BY fg.joined_at, fg.link_id`, [user.id]),
      this.folderPinsOf(user.id),
    ]);
    return {
      folders: folders.map((row) => ({ ...toFolder(row), sharedHere: Number(row.oa_shared) === 1 })),
      grants: grants.map(toFolderGrant),
      ...guestsAndLinks(opened),
      pins,
    };
  }

  /**
   * What a person's role on one artifact needs from folders: the folder it is in (`null`: none, or one that is gone)
   * and that folder's chain up to the top level, with the shares on the chain that name the person and the chain's
   * links they opened. One query when the artifact is in no folder, three when it is.
   */
  async folderAccessFor(artifactId: string, user: GrantSubjectQuery): Promise<{ folderId: string | null; facts: FolderFacts }> {
    const rows = await this.driver.all<FolderDbRow>(
      `WITH RECURSIVE ${chainCte('SELECT folder_id, 0 FROM artifacts WHERE id = ? AND folder_id IS NOT NULL')} SELECT folders.* FROM oa_chain JOIN folders ON folders.id = oa_chain.id ORDER BY oa_chain.n`,
      [artifactId],
    );
    const folders = chainRows(rows);
    if (folders.length === 0) return { folderId: null, facts: { folders: [], grants: [], links: [], guests: [] } };
    const ids = JSON.stringify(folders.map((folder) => folder.id));
    const match = folderGrantMatch(user, this.#iso());
    const [grants, opened] = await Promise.all([
      this.driver.all<FolderGrantRow>(`SELECT * FROM folder_grants WHERE folder_id IN (SELECT value FROM json_each(?)) AND ${match.where} ORDER BY created_at, subject_kind, subject`, [ids, ...match.params]),
      this.driver.all<FolderGuestLinkRow>(
        `SELECT ${GUEST_LINK_COLUMNS} FROM folder_guests fg LEFT JOIN folder_links fl ON fl.id = fg.link_id WHERE fg.user_id = ? AND fg.folder_id IN (SELECT value FROM json_each(?)) ORDER BY fg.joined_at, fg.link_id`,
        [user.id, ids],
      ),
    ]);
    // The chain's first folder is the artifact's only when it is still there (a chain query starts at a live folder).
    return { folderId: folders[0]!.id, facts: { folders, grants: grants.map(toFolderGrant), ...guestsAndLinks(opened) } };
  }

  /**
   * Everything about who may open what is in the given folders, through their chains: the folders on the chains and
   * every share, link and link member on them (not only one person's). For a move's preview and a folder's share
   * panel; four queries however many folders.
   */
  async folderChainsAccess(startIds: readonly string[]): Promise<FolderFacts> {
    const starts = [...new Set(startIds)];
    if (starts.length === 0) return { folders: [], grants: [], links: [], guests: [] };
    const rows = await this.driver.all<FolderDbRow>(`WITH RECURSIVE ${chainCte('SELECT value, 0 FROM json_each(?)')} SELECT folders.* FROM oa_chain JOIN folders ON folders.id = oa_chain.id ORDER BY oa_chain.n`, [JSON.stringify(starts)]);
    const folders = chainRows(rows);
    if (folders.length === 0) return { folders: [], grants: [], links: [], guests: [] };
    const ids = JSON.stringify(folders.map((folder) => folder.id));
    const inChain = 'folder_id IN (SELECT value FROM json_each(?))';
    const [grants, links, guests] = await Promise.all([
      this.driver.all<FolderGrantRow>(`SELECT * FROM folder_grants WHERE ${inChain} ORDER BY created_at, subject_kind, subject`, [ids]),
      this.driver.all<FolderLinkRow>(`SELECT * FROM folder_links WHERE ${inChain} ORDER BY created_at, role`, [ids]),
      this.driver.all<{ link_id: string; folder_id: string; user_id: string; joined_at: string }>(`SELECT * FROM folder_guests WHERE ${inChain} ORDER BY joined_at, link_id`, [ids]),
    ]);
    return { folders, grants: grants.map(toFolderGrant), links: links.map(toFolderLink), guests: guests.map(toFolderGuest) };
  }

  /**
   * A new folder named `name` in `parentId` (`null`: the top level of `createdBy`'s own tree). A folder made in
   * someone else's folder is that tree owner's, as are the limits it counts against. Refused, in this order: a name
   * that cannot be a folder's (`folder_name_invalid`), no such parent (`not_found`), the tree holds `limits.folders`
   * (`folder_limit`), the parent holds `limits.children` (`folder_full`), the parent is `limits.depth` deep
   * (`folder_depth_limit`). Whether the person may make a folder there is the caller's to check (`add_child`).
   */
  async createFolder(input: { name: unknown; parentId?: string | null; createdBy: string; description?: string | null; linkKey?: string | null }, options: { limits?: FolderLimits; privateParent?: boolean } = {}): Promise<FolderRow> {
    const limits = options.limits ?? FOLDER_LIMITS;
    const checked = folderName(typeof input.name === 'string' ? input.name : '');
    if ('problem' in checked) throw folderNameRefused(checked.problem);
    const parentId = input.parentId ?? null;
    const parent = parentId === null ? undefined : await this.getFolder(parentId);
    if (parentId !== null && !parent) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(parentId)} to make it in.`);
    const owner = parent?.ownerUser ?? input.createdBy;
    if (options.privateParent && owner !== input.createdBy) throw httpError('not_granted', 'Only your private folders may be used here.');
    const tree = await this.listFoldersOf(owner);
    const byId = new Map(tree.map((folder) => [folder.id, folder]));
    if (tree.length >= limits.folders) throw folderRefused(FOLDER_ERRORS.limit, `The library holds ${limits.folders} folders, as many as it can.`);
    if (tree.filter((folder) => parentIn(byId, folder) === parentId).length >= limits.children) {
      throw folderRefused(FOLDER_ERRORS.full, `${parentId === null ? 'The top level' : 'That folder'} holds ${limits.children} folders, as many as it can.`);
    }
    if (parentId !== null && folderLevel(tree, parentId) >= limits.depth) throw folderRefused(FOLDER_ERRORS.depthLimit, `Folders go ${limits.depth} levels deep at most.`);
    const id = newFolderId(this.#now());
    const now = this.#iso();
    const values: SqlValue[] = [
      id,
      owner,
      input.createdBy,
      checked.name,
      parentId,
      'restricted',
      input.description ?? null,
      input.linkKey ?? null,
      now,
      now,
    ];
    if (options.privateParent) {
      const snapshot = JSON.stringify(tree.map((f) => [f.id, f.etag]));
      const result = await this.driver.run(`WITH RECURSIVE ${chainCte('SELECT ?, 0')}
        INSERT INTO folders (id, owner_user, created_by, name, parent_id, general_access, description, link_key, etag, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?
        WHERE (? IS NULL OR NOT EXISTS (SELECT 1 FROM oa_chain c LEFT JOIN folders f ON f.id = c.id WHERE f.id IS NULL OR f.owner_user <> ? OR f.general_access <> 'restricted' OR EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = f.id)))
        AND (SELECT COUNT(*) FROM folders WHERE owner_user = ?) = json_array_length(?)
        AND NOT EXISTS (SELECT 1 FROM json_each(?) s LEFT JOIN folders f ON f.id = json_extract(s.value, '$[0]') WHERE f.id IS NULL OR f.etag <> json_extract(s.value, '$[1]'))`, [parentId, ...values, parentId, owner, owner, snapshot, snapshot]);
      if (result.changes !== 1) throw httpError('conflict', 'The destination or folder tree changed. Read again.', { status: 409 });
    } else await this.driver.run('INSERT INTO folders (id, owner_user, created_by, name, parent_id, general_access, description, link_key, etag, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)', values);
    return (await this.getFolder(id))!;
  }

  /**
   * Renames a folder or changes its description, instructions or home page: `etag` one more, `updated_at` now. With `etag`, refused
   * (`folder_stale`) when the folder changed since; nothing to change answers the folder as it is, unwritten. Whether
   * `home` may be its home (an artifact directly in it, outside the trash, that the person may open) is the caller's
   * to check.
   */
  async updateFolder(id: string, change: { name?: unknown; description?: string | null; instructions?: string | null; home?: string | null }, options: { etag?: unknown } = {}): Promise<FolderRow> {
    const folder = await this.getFolder(id);
    if (!folder) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(id)}.`);
    let name = folder.name;
    if (change.name !== undefined) {
      const checked = folderName(typeof change.name === 'string' ? change.name : '');
      if ('problem' in checked) throw folderNameRefused(checked.problem);
      name = checked.name;
    }
    if (staleEtag(folder, options.etag)) throw folderStale(folder);
    const description = change.description === undefined ? folder.description : change.description;
    const instructions = change.instructions === undefined ? folder.instructions : change.instructions;
    const home = change.home === undefined ? folder.homeArtifact : change.home;
    if (name === folder.name && description === folder.description && instructions === folder.instructions && home === folder.homeArtifact) return folder;
    // `AND etag = ?`: a write that came in since the read above makes this one stale rather than lost.
    const { changes } = await this.driver.run('UPDATE folders SET name = ?, description = ?, instructions = ?, home_artifact = ?, etag = etag + 1, updated_at = ? WHERE id = ? AND etag = ?', [
      name,
      description,
      instructions,
      home,
      this.#iso(),
      id,
      folder.etag,
    ]);
    const now = await this.getFolder(id);
    if (!now) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(id)}.`);
    if (changes === 0) throw folderStale(now);
    return now;
  }

  /** A folder's hand-off note now; undefined when it has none (never one, or it was cleared). Who may read it is the caller's to check. */
  async getFolderNote(folderId: string): Promise<(FolderNoteRecord & { text: string }) | undefined> {
    const [latest] = await this.listFolderNotes(folderId, 1);
    return latest && latest.text !== null ? { ...latest, text: latest.text } : undefined;
  }

  /** The hand-off notes of a folder that are kept, newest first, clearings included. */
  async listFolderNotes(folderId: string, limit: number = FOLDER_NOTES_KEPT): Promise<FolderNoteRecord[]> {
    return (await this.driver.all<FolderNoteRow>('SELECT * FROM folder_notes WHERE folder_id = ? ORDER BY seq DESC LIMIT ?', [folderId, limit])).map(toFolderNote);
  }

  /**
   * Writes a folder's hand-off note (`text` null clears it) when `follows` is the note there now (`NO_FOLDER_NOTE`:
   * none is), and only as the folder's owner. Both are conditions of the one INSERT, so of two writes that follow the
   * same note, on whatever server, one is made and the other answers `null`. Clearing where there is none is
   * the caller's to pass over. The oldest notes beyond `FOLDER_NOTES_KEPT` go.
   */
  async writeFolderNote(input: { folderId: string; follows: string; text: string | null; authorUser: string; agent?: string | null; via: 'mcp' | 'link' }): Promise<FolderNoteRecord | null> {
    const note: FolderNoteRecord = {
      id: newFolderNoteId(this.#now()),
      folderId: input.folderId,
      text: input.text,
      authorUser: input.authorUser,
      agent: input.agent ?? null,
      via: input.via,
      writtenAt: this.#iso(),
    };
    const { changes } = await this.driver.run(
      `INSERT INTO folder_notes (id, folder_id, seq, text, author_user, agent, via, written_at)
       SELECT ?, f.id, COALESCE((SELECT MAX(n.seq) FROM folder_notes n WHERE n.folder_id = f.id), 0) + 1, ?, ?, ?, ?, ?
       FROM folders f WHERE f.id = ? AND f.owner_user = ?
       AND COALESCE((SELECT CASE WHEN n.text IS NULL THEN ? ELSE n.id END FROM folder_notes n WHERE n.folder_id = f.id ORDER BY n.seq DESC LIMIT 1), ?) = ?`,
      [note.id, note.text, note.authorUser, note.agent, note.via, note.writtenAt, note.folderId, note.authorUser, NO_FOLDER_NOTE, NO_FOLDER_NOTE, input.follows],
    );
    if (changes !== 1) return null;
    // The note is written: one more kept than wanted, should this fail, goes with the next write.
    await this.driver
      .run('DELETE FROM folder_notes WHERE folder_id = ? AND seq <= (SELECT MAX(seq) FROM folder_notes WHERE folder_id = ?) - ?', [note.folderId, note.folderId, FOLDER_NOTES_KEPT])
      .catch(() => undefined);
    return note;
  }

  /** The folder of a person's tree a computer put there under `key` (`link.folders`). */
  async findFolderByLinkKey(ownerUser: string, key: string): Promise<FolderRow | undefined> {
    const row = await this.driver.get<FolderDbRow>('SELECT * FROM folders WHERE owner_user = ? AND link_key = ?', [ownerUser, key]);
    return row && toFolder(row);
  }

  /** Sets or forgets the key a computer put a folder under (not a change people see: its `etag` stays). */
  async setFolderLinkKey(id: string, key: string | null): Promise<void> {
    await this.driver.run('UPDATE folders SET link_key = ? WHERE id = ?', [key, id]);
  }

  /** The artifacts in a folder or any folder inside it, outside the trash, each with the folder it is directly in. */
  async folderSubtreeContents(id: string): Promise<Array<ArtifactRow & { folderId: string }>> {
    const rows = await this.driver.all<ArtifactDbRow & { folder_id: string }>(`SELECT * FROM artifacts WHERE folder_id IN (${SUBTREE_IDS}) AND trashed_at IS NULL ORDER BY title, id`, [id]);
    return rows.map((row) => ({ ...toArtifact(row), folderId: row.folder_id }));
  }

  /** Pins or unpins a folder for one person (not a change of the folder: its `etag` stays). */
  async setFolderPinned(userId: string, folderId: string, pinned: boolean): Promise<void> {
    if (pinned) await this.driver.run('INSERT INTO folder_pins (user_id, folder_id, pinned_at) VALUES (?, ?, ?) ON CONFLICT (user_id, folder_id) DO NOTHING', [userId, folderId, this.#iso()]);
    else await this.driver.run('DELETE FROM folder_pins WHERE user_id = ? AND folder_id = ?', [userId, folderId]);
  }

  /** The ids of the folders a person pinned. */
  async folderPinsOf(userId: string): Promise<Set<string>> {
    const rows = await this.driver.all<{ folder_id: string }>('SELECT folder_id FROM folder_pins WHERE user_id = ?', [userId]);
    return new Set(rows.map((r) => r.folder_id));
  }

  // Projects (migration 33, `projects.ts` in the protocol). A project is a record that points at a top-level folder of
  // its owner's tree; only that owner writes it (the caller passes who asks, and a folder that is not theirs answers
  // as one that is not there). Who may read it is the caller's to check (`authz/projects.ts`).

  /** The project a folder is, archived or not; undefined for a folder that is none, or that is gone. */
  async getProject(folderId: string): Promise<ProjectRecord | undefined> {
    const row = await this.driver.get<ProjectDbRow>('SELECT p.* FROM projects p JOIN folders f ON f.id = p.folder_id WHERE p.folder_id = ?', [folderId]);
    return row && toProject(row);
  }

  /** The projects among these folders, by folder id (one query; folders that are none are absent). */
  async getProjects(folderIds: readonly string[]): Promise<Map<string, ProjectRecord>> {
    const found = new Map<string, ProjectRecord>();
    for (let i = 0; i < folderIds.length; i += 50) {
      const part = folderIds.slice(i, i + 50);
      const rows = await this.driver.all<ProjectDbRow>(`SELECT p.* FROM projects p JOIN folders f ON f.id = p.folder_id WHERE p.folder_id IN (${part.map(() => '?').join(', ')})`, [...part]);
      for (const row of rows) found.set(row.folder_id, toProject(row));
    }
    return found;
  }

  /** Every project among `owner`'s own folders, archived ones too, oldest first: the level above one project. */
  async listProjectsOf(owner: string): Promise<ProjectRecord[]> {
    const rows = await this.driver.all<ProjectDbRow>('SELECT p.* FROM projects p JOIN folders f ON f.id = p.folder_id WHERE f.owner_user = ? ORDER BY p.created_at, p.id', [owner]);
    return rows.map(toProject);
  }

  /**
   * Marks a top-level folder of `owner`'s as a project, or changes the kind and view of the one it is (an archived one
   * is taken out of the archive). Idempotent: marking again with the same kind and view writes nothing. With `etag`
   * or `id` it is an edit of the project that was read and never makes one: refused (`project_stale`) when that
   * project has changed since, is gone, or was replaced by another (a new project starts at etag 1 again, so the
   * `id` is what tells them apart). A folder under another is refused
   * (`project_not_top_level`); so is one that is not `owner`'s (`folder_not_found`). Grants nothing.
   */
  async markProject(input: { folderId: string; owner: string; kind?: ProjectKind; view?: ProjectView; etag?: unknown; id?: string }): Promise<ProjectRecord> {
    const folder = await this.#ownFolder(input.folderId, input.owner);
    const tree = await this.listFoldersOf(folder.ownerUser);
    if (parentIn(new Map(tree.map((f) => [f.id, f])), folder) !== null) throw projectRefused(PROJECT_ERRORS.notTopLevel, 'Only a folder at the top level is a project.');
    const now = this.#iso();
    const existing = await this.getProject(folder.id);
    if (!existing) {
      if (input.etag !== undefined || input.id !== undefined) throw projectRefused(PROJECT_ERRORS.stale, 'The project that was read is not there any more.');
      // `SELECT … FROM folders`: no project of a folder deleted, handed over, or moved under a parent since the read
      // above. `ON CONFLICT`: of two marks at once one makes the project, and the other reads it below.
      await this.driver.run(
        `INSERT INTO projects (id, folder_id, kind, view, created_by, etag, created_at, updated_at, archived_at)
         SELECT ?, f.id, ?, ?, ?, 1, ?, ?, NULL FROM folders f WHERE f.id = ? AND f.owner_user = ? AND f.parent_id IS NULL
         ON CONFLICT (folder_id) DO NOTHING`,
        [randomId('prj'), input.kind ?? PROJECT_KIND_DEFAULT, input.view ?? PROJECT_VIEW_DEFAULT, input.owner, now, now, folder.id, input.owner],
      );
      const made = await this.getProject(folder.id);
      if (!made) {
        const current = await this.#ownFolder(folder.id, input.owner);
        const currentTree = await this.listFoldersOf(current.ownerUser);
        if (parentIn(new Map(currentTree.map((f) => [f.id, f])), current) !== null) {
          throw projectRefused(PROJECT_ERRORS.notTopLevel, 'Only a folder at the top level is a project.');
        }
        throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(input.folderId)}.`);
      }
      return made;
    }
    if (staleProject(existing, input.etag) || (input.id !== undefined && input.id !== existing.id)) throw projectRefused(PROJECT_ERRORS.stale, 'The project has changed since it was read.', existing.etag);
    const kind = input.kind ?? existing.kind;
    const view = input.view ?? existing.view;
    if (kind === existing.kind && view === existing.view && existing.archivedAt === null) return existing;
    return this.#writeProject(existing, 'UPDATE projects SET kind = ?, view = ?, archived_at = NULL, etag = etag + 1, updated_at = ? WHERE id = ? AND etag = ?', [kind, view, now]);
  }

  /** Archives the project `owner`'s folder is: kept and read as before. Archiving an archived one writes nothing. */
  async archiveProject(folderId: string, owner: string, options: { etag?: unknown; id?: string } = {}): Promise<ProjectRecord> {
    const existing = await this.#ownProject(folderId, owner, options.etag, options.id);
    if (existing.archivedAt !== null) return existing;
    const now = this.#iso();
    return this.#writeProject(existing, 'UPDATE projects SET archived_at = ?, etag = etag + 1, updated_at = ? WHERE id = ? AND etag = ?', [now, now]);
  }

  /**
   * Takes the project mark off `owner`'s folder; the folder and all in it stay. Nothing hangs from a project yet: what
   * comes to (tasks, memory, conversations) has this refuse while it holds any.
   */
  async removeProject(folderId: string, owner: string, options: { etag?: unknown; id?: string } = {}): Promise<void> {
    const existing = await this.#ownProject(folderId, owner, options.etag, options.id);
    const { changes } = await this.driver.run('DELETE FROM projects WHERE id = ? AND etag = ?', [existing.id, existing.etag]);
    if (changes === 0) throw projectRefused(PROJECT_ERRORS.stale, 'The project has changed since it was read.');
  }

  async #ownFolder(folderId: string, owner: string): Promise<FolderRow> {
    const folder = await this.getFolder(folderId);
    if (!folder || folder.ownerUser !== owner) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(folderId)}.`);
    return folder;
  }

  async #ownProject(folderId: string, owner: string, etag: unknown, id?: string): Promise<ProjectRecord> {
    const folder = await this.#ownFolder(folderId, owner);
    const existing = await this.getProject(folder.id);
    if (!existing) throw projectRefused(PROJECT_ERRORS.notFound, 'That folder is not a project.');
    if (staleProject(existing, etag) || (id !== undefined && id !== existing.id)) throw projectRefused(PROJECT_ERRORS.stale, 'The project has changed since it was read.', existing.etag);
    return existing;
  }

  /** `AND etag = ?`: a write that came in since the read makes this one stale rather than lost. */
  async #writeProject(existing: ProjectRecord, sql: string, params: SqlValue[]): Promise<ProjectRecord> {
    const { changes } = await this.driver.run(sql, [...params, existing.id, existing.etag]);
    const now = await this.getProject(existing.folderId);
    if (!now) throw projectRefused(PROJECT_ERRORS.notFound, 'That folder is not a project.');
    if (changes === 0) throw projectRefused(PROJECT_ERRORS.stale, 'The project has changed since it was read.', now.etag);
    return now;
  }

  /**
   * Deletes a folder with its shares, links, link members, pins and hand-off notes. Without `contents`, only one that holds no folder
   * and no artifact outside the trash (`folder_not_empty`); with `'up'`, its folders and artifacts go to its parent
   * first (at the top level, artifacts go back to their owners' own top level). Trashed artifacts in it go up too, so
   * none names a folder that is gone. No artifact is deleted either way.
   */
  async deleteFolder(id: string, options: { etag?: unknown; contents?: unknown; limits?: FolderLimits } = {}): Promise<{ moved: { artifacts: number; folders: number } } & FolderAccessChange> {
    const limits = options.limits ?? FOLDER_LIMITS;
    const folder = await this.getFolder(id);
    if (!folder) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(id)}.`);
    if (staleEtag(folder, options.etag)) throw folderStale(folder);
    if (await this.getProject(id)) throw projectRefused(PROJECT_ERRORS.folderIsProject, 'This folder is a project: archive the project, or take the mark off first.');
    const tree = await this.listFoldersOf(folder.ownerUser);
    const byId = new Map(tree.map((f) => [f.id, f]));
    const parent = parentIn(byId, folder);
    const children = tree.filter((f) => f.id !== id && parentIn(byId, f) === id);
    const filed = Number((await this.driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM artifacts WHERE folder_id = ? AND trashed_at IS NULL', [id]))?.n ?? 0);
    if (options.contents !== 'up') {
      if (children.length || filed) throw folderRefused(FOLDER_ERRORS.notEmpty, `The folder holds ${children.length} folder(s) and ${filed} artifact(s).`);
    } else if (children.length) {
      // The parent loses this folder and gains its folders.
      const there = tree.filter((f) => f.id !== id && parentIn(byId, f) === parent).length;
      if (there + children.length > limits.children) {
        throw folderRefused(FOLDER_ERRORS.full, `${parent === null ? 'The top level' : 'Its parent'} cannot take ${children.length} more folders (${limits.children} at most).`);
      }
    }
    const affected = await this.folderSubtreeArtifacts(id);
    const now = this.#iso();
    const notProject = 'NOT EXISTS (SELECT 1 FROM projects WHERE folder_id = ?)';
    const bump = bumpSubtree(id);
    await this.driver.batch([
      // First, while the subtree still hangs from this folder: everything in it loses what this folder gave.
      // Each statement checks `projects` too, so a concurrent `markProject` leaves the folder and its contents intact.
      { sql: `${bump.sql} AND ${notProject}`, params: [...(bump.params ?? []), id] },
      { sql: `UPDATE artifacts SET folder_id = ? WHERE folder_id = ? AND ${notProject}`, params: [parent, id, id] },
      { sql: `UPDATE folders SET parent_id = ?, updated_at = ?, etag = etag + 1 WHERE parent_id = ? AND id <> ? AND ${notProject}`, params: [parent, now, id, id, id] },
      { sql: `DELETE FROM folder_guests WHERE folder_id = ? AND ${notProject}`, params: [id, id] },
      { sql: `DELETE FROM guests WHERE artifact_id = ? AND ${notProject}`, params: [id, id] },
      { sql: `DELETE FROM folder_links WHERE folder_id = ? AND ${notProject}`, params: [id, id] },
      { sql: `DELETE FROM folder_grants WHERE folder_id = ? AND ${notProject}`, params: [id, id] },
      { sql: `DELETE FROM folder_pins WHERE folder_id = ? AND ${notProject}`, params: [id, id] },
      { sql: `DELETE FROM folder_notes WHERE folder_id = ? AND ${notProject}`, params: [id, id] },
      { sql: `DELETE FROM folders WHERE id = ? AND ${notProject}`, params: [id, id] },
    ]);
    if (await this.getProject(id)) throw projectRefused(PROJECT_ERRORS.folderIsProject, 'This folder is a project: archive the project, or take the mark off first.');
    return { moved: { artifacts: filed, folders: children.length }, affected };
  }

  /** MCP only: atomically delete a truly empty, private folder. Never relocate its contents. */
  async deleteEmptyPrivateFolder(id: string, owner: string, etag: string): Promise<void> {
    const deleted = await this.driver.run(`WITH RECURSIVE ${chainCte('SELECT ?, 0')}
      DELETE FROM folders WHERE id = ? AND owner_user = ? AND etag = ? AND link_key IS NULL
      AND NOT EXISTS (SELECT 1 FROM folders child WHERE child.parent_id = ?)
      AND NOT EXISTS (SELECT 1 FROM artifacts WHERE folder_id = ?)
      AND NOT EXISTS (SELECT 1 FROM folder_links WHERE folder_id = ?)
      AND NOT EXISTS (SELECT 1 FROM folder_guests WHERE folder_id = ?)
      AND NOT EXISTS (SELECT 1 FROM projects WHERE folder_id = ?)
      AND NOT EXISTS (SELECT 1 FROM oa_chain c LEFT JOIN folders f ON f.id = c.id WHERE f.id IS NULL OR f.owner_user <> ? OR f.general_access <> 'restricted' OR EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = f.id))`, [id, id, owner, etag, id, id, id, id, id, owner]);
    if (deleted.changes !== 1) throw httpError('conflict', 'The folder is not empty, is linked/shared, is a project, or changed. Nothing was deleted.', { status: 409 });
    await this.driver.batch(['folder_pins', 'folder_notes'].map((table) => ({ sql: `DELETE FROM ${table} WHERE folder_id = ?`, params: [id] })));
  }

  /**
   * Moves a folder into another of the same tree (`to`; `null`: the top level). With `from`, refused
   * (`moved_elsewhere`) when its parent now is another. Someone else's folder takes no folder (`folder_closed`): a
   * tree has one owner. `moved` is false when it was there already (nothing written).
   */
  async moveFolder(id: string, to: string | null, options: { from?: string | null; limits?: FolderLimits; privateOwner?: string; etag?: string } = {}): Promise<{ folder: FolderRow; moved: boolean } & FolderAccessChange> {
    const limits = options.limits ?? FOLDER_LIMITS;
    const folder = await this.getFolder(id);
    if (!folder) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(id)}.`);
    if (options.privateOwner !== undefined && (folder.ownerUser !== options.privateOwner || staleEtag(folder, options.etag))) throw folderStale(folder);
    const target = to === null ? null : await this.getFolder(to);
    if (to !== null && !target) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(to)} to move it to.`);
    const tree = await this.listFoldersOf(folder.ownerUser);
    const current = parentIn(new Map(tree.map((f) => [f.id, f])), folder);
    if (options.from !== undefined && options.from !== current) throw movedElsewhere(current);
    if (target && target.ownerUser !== folder.ownerUser) throw folderRefused(FOLDER_ERRORS.closed, "Someone else's folder takes no folder.");
    const nestingProject = to !== null && to !== current;
    if (nestingProject && (await this.getProject(id))) throw projectRefused(PROJECT_ERRORS.folderIsProject, 'This folder is a project, and a project stays at the top level: take the mark off first.');
    const refusal = moveRefusal(tree, limits, { kind: 'folder', id }, to);
    if (refusal === 'here') return { folder, moved: false, affected: [] };
    if (refusal) throw folderRefused(MOVE_REFUSAL_ERRORS[refusal], moveRefusedMessage(refusal, limits));
    const affected = await this.folderSubtreeArtifacts(id);
    if (options.privateOwner !== undefined) {
      const snapshot = JSON.stringify(tree.map((f) => [f.id, f.etag]));
      const roots = JSON.stringify([id, ...(to ? [to] : [])]);
      const result = await this.driver.run(`WITH RECURSIVE ${chainCte('SELECT value, 0 FROM json_each(?)')}
        UPDATE folders SET parent_id = ?, updated_at = ?, etag = etag + 1 WHERE id = ? AND owner_user = ? AND etag = ?${nestingProject ? ' AND NOT EXISTS (SELECT 1 FROM projects WHERE folder_id = ?)' : ''}
        AND NOT EXISTS (SELECT 1 FROM oa_chain c LEFT JOIN folders f ON f.id = c.id WHERE f.id IS NULL OR f.owner_user <> ? OR f.general_access <> 'restricted' OR EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = f.id))
        AND (SELECT COUNT(*) FROM folders WHERE owner_user = ?) = json_array_length(?)
        AND NOT EXISTS (SELECT 1 FROM json_each(?) s LEFT JOIN folders f ON f.id = json_extract(s.value, '$[0]') WHERE f.id IS NULL OR f.etag <> json_extract(s.value, '$[1]'))`, [roots, to, this.#iso(), id, options.privateOwner, folder.etag, ...(nestingProject ? [id] : []), options.privateOwner, options.privateOwner, snapshot, snapshot]);
      if (result.changes !== 1) {
        if (nestingProject && (await this.getProject(id))) throw projectRefused(PROJECT_ERRORS.folderIsProject, 'This folder is a project, and a project stays at the top level: take the mark off first.');
        throw httpError('conflict', 'The folder tree changed. Read again.', { status: 409 });
      }
      await this.driver.run(bumpSubtree(id).sql, bumpSubtree(id).params);
    } else {
      const bump = bumpSubtree(id);
      const guard = nestingProject ? ' AND NOT EXISTS (SELECT 1 FROM projects WHERE folder_id = ?)' : '';
      const extra = nestingProject ? [id] : [];
      await this.driver.batch([
        { sql: `UPDATE folders SET parent_id = ?, updated_at = ?, etag = etag + 1 WHERE id = ?${guard}`, params: [to, this.#iso(), id, ...extra] },
        { sql: `${bump.sql}${guard}`, params: [...(bump.params ?? []), ...extra] },
      ]);
    }
    const after = await this.getFolder(id);
    if (!after) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(id)}.`);
    if (nestingProject && after.parentId !== to && (await this.getProject(id))) {
      throw projectRefused(PROJECT_ERRORS.folderIsProject, 'This folder is a project, and a project stays at the top level: take the mark off first.');
    }
    return { folder: after, moved: true, affected };
  }

  /**
   * Files an artifact in a folder (`to`; `null`: the top level). With `from`, refused (`moved_elsewhere`) when it is
   * now in another. Only its folder changes, not its `updated_at` (its content's time). `moved` is false when it was
   * there already. Who may move it, and into which folder, is the caller's to check.
   */
  async moveArtifactToFolder(artifactId: string, to: string | null, options: { from?: string | null; privateOwner?: string } = {}): Promise<{ folderId: string | null; moved: boolean } & FolderAccessChange> {
    const current = await this.artifactFolderId(artifactId);
    if (current === undefined) throw folderRefused(FOLDER_ERRORS.notFound, `No artifact ${JSON.stringify(artifactId)}.`);
    if (to !== null && !(await this.getFolder(to))) throw folderRefused(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(to)} to move it to.`);
    if (options.from !== undefined && options.from !== current) throw movedElsewhere(current);
    if (to === current) return { folderId: current, moved: false, affected: [] };
    if (options.privateOwner !== undefined) {
      // Check both folder chains and the original location in the same statement that changes the artifact.
      const roots = JSON.stringify([current, to].filter((id) => id !== null));
      const updated = await this.driver.run(
        `WITH RECURSIVE ${chainCte('SELECT value, 0 FROM json_each(?)')}
         UPDATE artifacts SET folder_id = ?, grants_version = grants_version + 1
         WHERE id = ? AND owner_user = ? AND trashed_at IS NULL
           AND ((folder_id IS NULL AND ? IS NULL) OR folder_id = ?)
           AND NOT EXISTS (SELECT 1 FROM oa_chain c LEFT JOIN folders f ON f.id = c.id
             WHERE f.id IS NULL OR f.owner_user <> ? OR f.general_access <> 'restricted'
               OR EXISTS (SELECT 1 FROM folder_grants g WHERE g.folder_id = f.id))`,
        [roots, to, artifactId, options.privateOwner, current, current, options.privateOwner],
      );
      if (updated.changes !== 1) throw httpError('conflict', 'The artifact or its private folder chains changed. Read them again.', { status: 409 });
      await this.driver.run('UPDATE folders SET home_artifact = NULL, etag = etag + 1 WHERE home_artifact = ? AND NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.id = ? AND a.folder_id = folders.id)', [artifactId, artifactId]);
      return { folderId: to, moved: true, affected: [artifactId] };
    }
    await this.driver.batch([
      { sql: 'UPDATE artifacts SET folder_id = ? WHERE id = ?', params: [to, artifactId] },
      bump(artifactId),
      // The folder it leaves no longer opens on it.
      { sql: 'UPDATE folders SET home_artifact = NULL, etag = etag + 1 WHERE home_artifact = ?', params: [artifactId] },
    ]);
    return { folderId: to, moved: true, affected: [artifactId] };
  }

  /** A folder's general access (`restricted` or `link`); undefined when it is missing. */
  async setFolderGeneralAccess(id: string, access: FolderAccess): Promise<({ folder: FolderRow } & FolderAccessChange) | undefined> {
    if (access !== 'restricted' && access !== 'link') throw httpError('invalid_argument', 'A folder\'s access is restricted or link.', { status: 400 });
    if (!(await this.getFolder(id))) return undefined;
    const affected = await this.folderSubtreeArtifacts(id);
    await this.driver.batch([{ sql: 'UPDATE folders SET general_access = ?, etag = etag + 1 WHERE id = ?', params: [access, id] }, bumpSubtree(id)]);
    return { folder: (await this.getFolder(id))!, affected };
  }

  async listFolderGrants(folderId: string): Promise<FolderGrantRecord[]> {
    return (await this.driver.all<FolderGrantRow>('SELECT * FROM folder_grants WHERE folder_id = ? ORDER BY created_at, subject_kind, subject', [folderId])).map(toFolderGrant);
  }

  /** Shares a folder (and all in it) with someone, or changes their role and expiry. */
  async upsertFolderGrant(input: { folderId: string; subjectKind: GrantSubjectKind; subject: string; role: ShareRole; createdBy: string | null; expiresAt?: string | null }): Promise<{ grant: FolderGrantRecord } & FolderAccessChange> {
    const subject = normalizeSubject(input.subjectKind, input.subject);
    const affected = await this.folderSubtreeArtifacts(input.folderId);
    await this.driver.batch([
      {
        sql: 'INSERT INTO folder_grants (folder_id, subject_kind, subject, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (folder_id, subject_kind, subject) DO UPDATE SET role = excluded.role, expires_at = excluded.expires_at',
        params: [input.folderId, input.subjectKind, subject, input.role, input.createdBy, this.#iso(), input.expiresAt ?? null],
      },
      bumpSubtree(input.folderId),
    ]);
    const row = await this.driver.get<FolderGrantRow>('SELECT * FROM folder_grants WHERE folder_id = ? AND subject_kind = ? AND subject = ?', [input.folderId, input.subjectKind, subject]);
    return { grant: toFolderGrant(row!), affected };
  }

  async removeFolderGrant(folderId: string, subjectKind: GrantSubjectKind, subject: string): Promise<FolderAccessChange> {
    const affected = await this.folderSubtreeArtifacts(folderId);
    await this.driver.batch([
      { sql: 'DELETE FROM folder_grants WHERE folder_id = ? AND subject_kind = ? AND subject = ?', params: [folderId, subjectKind, normalizeSubject(subjectKind, subject)] },
      bumpSubtree(folderId),
    ]);
    return { affected };
  }

  async listFolderLinks(folderId: string): Promise<FolderLinkRecord[]> {
    return (await this.driver.all<FolderLinkRow>('SELECT * FROM folder_links WHERE folder_id = ? ORDER BY created_at, role', [folderId])).map(toFolderLink);
  }

  async getFolderLink(id: string): Promise<FolderLinkRecord | undefined> {
    const row = await this.driver.get<FolderLinkRow>('SELECT * FROM folder_links WHERE id = ?', [id]);
    return row && toFolderLink(row);
  }

  /** Creates the folder's link for a role (`conflict` when it has one); the clear token comes back here and from {@link folderLinkToken}. */
  async createFolderLink(folderId: string, role: ShareRole, options: { enabled?: boolean } = {}): Promise<{ link: FolderLinkRecord; token: string } & FolderAccessChange> {
    if (await this.driver.get('SELECT id FROM folder_links WHERE folder_id = ? AND role = ?', [folderId, role])) {
      throw httpError('conflict', `The folder already has a ${role} link.`, { fix: 'Reset it to get a new address.' });
    }
    const id = randomId('lnk');
    const token = randomToken(24);
    const affected = await this.folderSubtreeArtifacts(folderId);
    await this.driver.batch([
      {
        sql: 'INSERT INTO folder_links (id, folder_id, role, token_hash, token_enc, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        params: [id, folderId, role, await sha256Hex(token), await encryptString(token, this.#keys, LINK_TOKEN_PURPOSE), options.enabled === false ? 0 : 1, this.#iso()],
      },
      bumpSubtree(folderId),
    ]);
    return { link: (await this.getFolderLink(id))!, token, affected };
  }

  /** The folder link a clear token opens (enabled or not). */
  async findFolderLinkByToken(token: string): Promise<FolderLinkRecord | undefined> {
    const row = await this.driver.get<FolderLinkRow>('SELECT * FROM folder_links WHERE token_hash = ?', [await sha256Hex(token)]);
    return row && toFolderLink(row);
  }

  async setFolderLinkEnabled(id: string, enabled: boolean): Promise<({ link: FolderLinkRecord } & FolderAccessChange) | undefined> {
    const link = await this.getFolderLink(id);
    if (!link) return undefined;
    const affected = await this.folderSubtreeArtifacts(link.folderId);
    await this.driver.batch([
      { sql: 'UPDATE folder_links SET enabled = ? WHERE id = ?', params: [enabled ? 1 : 0, id] },
      bumpSubtree(link.folderId),
    ]);
    return { link: (await this.getFolderLink(id))!, affected };
  }

  /** Gives a folder link a new token; the old token stops working and the people who opened it lose what it gave. */
  async resetFolderLink(id: string): Promise<({ link: FolderLinkRecord; token: string } & FolderAccessChange) | undefined> {
    const link = await this.getFolderLink(id);
    if (!link) return undefined;
    const token = randomToken(24);
    const affected = await this.folderSubtreeArtifacts(link.folderId);
    await this.driver.batch([
      { sql: 'UPDATE folder_links SET token_hash = ?, token_enc = ? WHERE id = ?', params: [await sha256Hex(token), await encryptString(token, this.#keys, LINK_TOKEN_PURPOSE), id] },
      { sql: 'DELETE FROM folder_guests WHERE link_id = ?', params: [id] },
      { sql: 'DELETE FROM guests WHERE link_id = ?', params: [id] },
      bumpSubtree(link.folderId),
    ]);
    return { link: (await this.getFolderLink(id))!, token, affected };
  }

  /** A folder link's clear token, decrypted (null when no signing key opens it). */
  async folderLinkToken(id: string): Promise<string | null> {
    const row = await this.driver.get<{ token_enc: string }>('SELECT token_enc FROM folder_links WHERE id = ?', [id]);
    return row ? decryptString(row.token_enc, this.#keys, LINK_TOKEN_PURPOSE) : null;
  }

  /**
   * A signed-in person opens a folder's link (as {@link joinUserGuest} for an artifact's): the link's role counts for
   * them, on the folder and all in it, while the link works. Opening it again returns their row and changes nothing.
   * Anonymous visitors have no folder role.
   */
  async joinFolderGuest(linkId: string, userId: string): Promise<{ guest: FolderGuestRecord } & FolderAccessChange> {
    const link = await this.getFolderLink(linkId);
    if (!link) throw httpError('not_found', 'No such link.');
    const kept = await this.driver.get<{ link_id: string; folder_id: string; user_id: string; joined_at: string }>('SELECT * FROM folder_guests WHERE link_id = ? AND user_id = ?', [linkId, userId]);
    if (kept) return { guest: toFolderGuest(kept), affected: [] };
    const affected = await this.folderSubtreeArtifacts(link.folderId);
    const joinedAt = this.#iso();
    await this.driver.batch([
      { sql: 'INSERT INTO folder_guests (link_id, folder_id, user_id, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT (link_id, user_id) DO NOTHING', params: [linkId, link.folderId, userId, joinedAt] },
      bumpSubtree(link.folderId),
    ]);
    return { guest: { linkId, folderId: link.folderId, userId, joinedAt }, affected };
  }

  /**
   * Someone not signed in opens a folder's link under a name (as {@link joinGuest} for an artifact's): a row of
   * `guests` whose `artifact_id` is the folder's id, so the link's role counts for them on the folder and all in it
   * while the link works. `secret` (their credential) is returned only here.
   */
  async joinFolderLinkGuest(linkId: string, name: string): Promise<{ guest: GuestRecord; secret: string } & FolderAccessChange> {
    const link = await this.getFolderLink(linkId);
    if (!link) throw httpError('not_found', 'No such link.');
    const id = randomId('gst');
    const secret = randomToken(32);
    const affected = await this.folderSubtreeArtifacts(link.folderId);
    await this.driver.batch([
      { sql: 'INSERT INTO guests (id, link_id, artifact_id, name, secret_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?)', params: [id, linkId, link.folderId, name, await sha256Hex(secret), this.#iso()] },
      bumpSubtree(link.folderId),
    ]);
    return { guest: (await this.getGuest(id))!, secret, affected };
  }

  /** Takes a folder link's guest (one not signed in) away; undefined when there is no such guest of a folder. */
  async removeFolderLinkGuest(id: string): Promise<FolderAccessChange | undefined> {
    const guest = await this.getGuest(id);
    if (!guest || !guest.artifactId.startsWith('fld_')) return undefined;
    const affected = await this.folderSubtreeArtifacts(guest.artifactId);
    await this.driver.batch([{ sql: 'DELETE FROM guests WHERE id = ?', params: [id] }, bumpSubtree(guest.artifactId)]);
    return { affected };
  }

  /** The people who opened a folder's links. */
  async listFolderGuests(folderId: string): Promise<FolderGuestRecord[]> {
    return (await this.driver.all<{ link_id: string; folder_id: string; user_id: string; joined_at: string }>('SELECT * FROM folder_guests WHERE folder_id = ? ORDER BY joined_at, user_id', [folderId])).map(toFolderGuest);
  }

  /** The folder links a person opened. */
  async listUserFolderGuests(userId: string): Promise<FolderGuestRecord[]> {
    return (await this.driver.all<{ link_id: string; folder_id: string; user_id: string; joined_at: string }>('SELECT * FROM folder_guests WHERE user_id = ? ORDER BY joined_at, link_id', [userId])).map(toFolderGuest);
  }

  /** Takes away what a folder link gave one person; undefined when they had not opened it. */
  async removeFolderGuest(linkId: string, userId: string): Promise<FolderAccessChange | undefined> {
    const kept = await this.driver.get<{ folder_id: string }>('SELECT folder_id FROM folder_guests WHERE link_id = ? AND user_id = ?', [linkId, userId]);
    if (!kept) return undefined;
    const affected = await this.folderSubtreeArtifacts(kept.folder_id);
    await this.driver.batch([{ sql: 'DELETE FROM folder_guests WHERE link_id = ? AND user_id = ?', params: [linkId, userId] }, bumpSubtree(kept.folder_id)]);
    return { affected };
  }

  // -------------------------------------------------------------------------
  // Agent tokens

  /**
   * Issues an agent an access token (expiring in `accessTtlMs`) and a refresh token (expiring in `refreshTtlMs` when
   * given, else never); both clear values are returned only here.
   */
  async issueAgentToken(input: { userId: string; label: string; harness?: string | null; scopes: readonly string[]; accessTtlMs: number; refreshTtlMs?: number }): Promise<{ token: AgentTokenRecord; accessToken: string; refreshToken: string }> {
    const id = randomId('agt');
    const accessToken = `oa_at_${randomToken(32)}`;
    const refreshToken = `oa_rt_${randomToken(32)}`;
    await this.driver.run(
      'INSERT INTO agent_tokens (id, user_id, label, harness, scopes, token_hash, refresh_hash, created_at, access_expires_at, refresh_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        input.userId,
        input.label,
        input.harness ?? null,
        JSON.stringify(input.scopes),
        await sha256Hex(accessToken),
        await sha256Hex(refreshToken),
        this.#iso(),
        this.#iso(input.accessTtlMs),
        input.refreshTtlMs === undefined ? null : this.#iso(input.refreshTtlMs),
      ],
    );
    return { token: (await this.getAgentToken(id))!, accessToken, refreshToken };
  }

  async getAgentToken(id: string): Promise<AgentTokenRecord | undefined> {
    const row = await this.driver.get<AgentTokenRow>('SELECT * FROM agent_tokens WHERE id = ?', [id]);
    return row && toAgentToken(row);
  }

  /** The unrevoked, unexpired token an access token belongs to. */
  async findAgentTokenByAccess(accessToken: string): Promise<AgentTokenRecord | undefined> {
    const row = await this.driver.get<AgentTokenRow>('SELECT * FROM agent_tokens WHERE token_hash = ? AND revoked_at IS NULL AND access_expires_at > ?', [
      await sha256Hex(accessToken),
      this.#iso(),
    ]);
    return row && toAgentToken(row);
  }

  /** The unrevoked token a refresh token belongs to, while the refresh token has not run out. */
  async findAgentTokenByRefresh(refreshToken: string): Promise<AgentTokenRecord | undefined> {
    const row = await this.driver.get<AgentTokenRow>('SELECT * FROM agent_tokens WHERE refresh_hash = ? AND revoked_at IS NULL AND (refresh_expires_at IS NULL OR refresh_expires_at > ?)', [
      await sha256Hex(refreshToken),
      this.#iso(),
    ]);
    return row && toAgentToken(row);
  }

  /**
   * The token (revoked or not) whose refresh token was `refreshToken` before its last rotation: a refresh token
   * used a second time, which OAuth's security practice answers by revoking the whole token.
   */
  async findAgentTokenByReusedRefresh(refreshToken: string): Promise<AgentTokenRecord | undefined> {
    const row = await this.driver.get<AgentTokenRow>('SELECT * FROM agent_tokens WHERE prev_refresh_hash = ?', [await sha256Hex(refreshToken)]);
    return row && toAgentToken(row);
  }

  /**
   * Replaces both tokens of an agent token, given its current refresh token
   * (so a refresh token works once; the old one is remembered to detect its
   * reuse). `refreshTtlMs` restarts the refresh token's lifetime (rolling);
   * without it the lifetime is kept. Undefined when the refresh token is not
   * the current one, has run out, or the token is revoked.
   *
   * The new tokens are derived from the old refresh token with the site's
   * signing key, so {@link replayAgentTokenRotation} can give the same ones
   * again for a short while without storing them.
   */
  async rotateAgentToken(refreshToken: string, accessTtlMs: number, options: { refreshTtlMs?: number } = {}): Promise<{ token: AgentTokenRecord; accessToken: string; refreshToken: string } | undefined> {
    const { accessToken, refreshToken: nextRefresh } = await this.#rotatedTokens(refreshToken);
    const oldHash = await sha256Hex(refreshToken);
    const now = this.#iso();
    const refreshExpiry = options.refreshTtlMs === undefined ? 'refresh_expires_at' : '?';
    const { changes } = await this.driver.run(
      `UPDATE agent_tokens SET token_hash = ?, refresh_hash = ?, prev_refresh_hash = ?, rotated_at = ?, access_expires_at = ?, refresh_expires_at = ${refreshExpiry} WHERE refresh_hash = ? AND revoked_at IS NULL AND (refresh_expires_at IS NULL OR refresh_expires_at > ?)`,
      [
        await sha256Hex(accessToken),
        await sha256Hex(nextRefresh),
        oldHash,
        now,
        this.#iso(accessTtlMs),
        ...(options.refreshTtlMs === undefined ? [] : [this.#iso(options.refreshTtlMs)]),
        oldHash,
        now,
      ],
    );
    if (changes !== 1) return undefined;
    const token = await this.findAgentTokenByRefresh(nextRefresh);
    return token && { token, accessToken, refreshToken: nextRefresh };
  }

  /**
   * The tokens the last rotation gave, asked for again with the refresh token it replaced: within
   * {@link AGENT_REFRESH_REPLAY_MS} of that rotation, and only while those tokens are still the current ones (not
   * refreshed again since) and the token is not revoked. Undefined otherwise: then the refresh token is a spent one.
   * Nothing is written.
   */
  async replayAgentTokenRotation(refreshToken: string): Promise<{ token: AgentTokenRecord; accessToken: string; refreshToken: string } | undefined> {
    const row = await this.driver.get<AgentTokenRow>('SELECT * FROM agent_tokens WHERE prev_refresh_hash = ? AND revoked_at IS NULL AND (refresh_expires_at IS NULL OR refresh_expires_at > ?)', [
      await sha256Hex(refreshToken),
      this.#iso(),
    ]);
    if (!row?.rotated_at || Date.parse(row.rotated_at) + AGENT_REFRESH_REPLAY_MS <= this.#now().getTime()) return undefined;
    // The rotation may have used a key that is no longer the first one (the keys changed within the minute).
    for (const key of this.#keys) {
      const tokens = await this.#rotatedTokens(refreshToken, [key]);
      if (row.refresh_hash === (await sha256Hex(tokens.refreshToken)) && row.token_hash === (await sha256Hex(tokens.accessToken))) return { token: toAgentToken(row), ...tokens };
    }
    return undefined;
  }

  /** The tokens a rotation from `refreshToken` gives: always the same ones for the same refresh token and signing key. */
  async #rotatedTokens(refreshToken: string, keys: readonly string[] = this.#keys): Promise<{ accessToken: string; refreshToken: string }> {
    return {
      accessToken: `oa_at_${await hmacSign(`agent-token.access\n${refreshToken}`, keys)}`,
      refreshToken: `oa_rt_${await hmacSign(`agent-token.refresh\n${refreshToken}`, keys)}`,
    };
  }

  async markAgentTokenUsed(id: string): Promise<void> {
    await this.driver.run('UPDATE agent_tokens SET used_at = ? WHERE id = ?', [this.#iso(), id]);
  }

  /**
   * Marks a token used after it was already authorized; false when D1's daily row write quota refused the write. The
   * mark is bookkeeping, so a token that is valid keeps working while the quota is spent (its `used_at` only lags, which
   * never extends it). Any other failure is thrown.
   */
  async markAgentTokenUsedBestEffort(id: string): Promise<boolean> {
    try {
      await this.markAgentTokenUsed(id);
      return true;
    } catch (error) {
      if (isD1WriteQuotaError(error)) return false;
      throw error;
    }
  }

  /**
   * Revokes a token, then takes its grant out of every artifact chat and account conversation it was enrolled in (history stays). The token is
   * revoked first: chat reads check it anyway, so a failure between the two never leaves a revoked grant usable.
   */
  async revokeAgentToken(id: string): Promise<boolean> {
    const now = this.#iso();
    const revoked = (await this.driver.run('UPDATE agent_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [now, id])).changes === 1;
    if (revoked) {
      await this.driver.batch([
        { sql: DISABLE_CHAT_GRANT, params: [now, id] },
        { sql: DISABLE_CONVERSATION_GRANT, params: [now, id] },
      ]);
    }
    return revoked;
  }

  /** A user's agent tokens, revoked ones included, newest first. */
  async listAgentTokens(userId: string): Promise<AgentTokenRecord[]> {
    return (await this.driver.all<AgentTokenRow>('SELECT * FROM agent_tokens WHERE user_id = ? ORDER BY created_at DESC, id', [userId])).map(toAgentToken);
  }

  // -------------------------------------------------------------------------
  // Device codes (the Link sign-in)

  /** Starts a device sign-in; `deviceCode` (the client's secret) is returned only here. */
  async createDeviceCode(input: { client: DeviceClient; ttlMs: number; interval: number }): Promise<{ record: DeviceCodeRecord; deviceCode: string; userCode: string }> {
    const deviceCode = randomToken(32);
    const hash = await sha256Hex(deviceCode);
    for (let attempt = 0; ; attempt++) {
      const userCode = newUserCode();
      try {
        await this.driver.run(
          'INSERT INTO device_codes (device_code_hash, user_code, client_json, status, user_id, created_at, expires_at, poll_interval) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
          [hash, userCode, JSON.stringify(input.client), 'pending', this.#iso(), this.#iso(input.ttlMs), input.interval],
        );
        return { record: (await this.#deviceByHash(hash))!, deviceCode, userCode };
      } catch (error) {
        // A user code already in use: draw another.
        if (attempt >= 4) throw error;
      }
    }
  }

  async #deviceByHash(hash: string): Promise<DeviceCodeRecord | undefined> {
    const row = await this.driver.get<DeviceCodeRow>('SELECT * FROM device_codes WHERE device_code_hash = ?', [hash]);
    return row && toDeviceCode(row);
  }

  /** The unexpired sign-in a typed user code names (any spacing or case). */
  async findDeviceCodeByUserCode(userCode: string): Promise<DeviceCodeRecord | undefined> {
    const code = normalizeUserCode(userCode);
    if (!code) return undefined;
    const row = await this.driver.get<DeviceCodeRow>('SELECT * FROM device_codes WHERE user_code = ? AND expires_at > ?', [code, this.#iso()]);
    return row && toDeviceCode(row);
  }

  /** The sign-in of a device code, expired or not (the token route answers `expired_token` itself). */
  async findDeviceCodeByDeviceCode(deviceCode: string): Promise<DeviceCodeRecord | undefined> {
    return this.#deviceByHash(await sha256Hex(deviceCode));
  }

  /** Records a poll; returns the sign-in as it was before this poll (for `slow_down`). */
  async recordDevicePoll(deviceCode: string): Promise<DeviceCodeRecord | undefined> {
    const hash = await sha256Hex(deviceCode);
    const before = await this.#deviceByHash(hash);
    if (before) await this.driver.run('UPDATE device_codes SET last_polled_at = ? WHERE device_code_hash = ?', [this.#iso(), hash]);
    return before;
  }

  async #decideDevice(userCode: string, status: 'approved' | 'denied', userId: string | null): Promise<boolean> {
    const code = normalizeUserCode(userCode);
    if (!code) return false;
    const { changes } = await this.driver.run("UPDATE device_codes SET status = ?, user_id = ? WHERE user_code = ? AND status = 'pending' AND expires_at > ?", [status, userId, code, this.#iso()]);
    return changes === 1;
  }

  /** A signed-in person approves a pending sign-in for their account. */
  approveDeviceCode(userCode: string, userId: string): Promise<boolean> {
    return this.#decideDevice(userCode, 'approved', userId);
  }

  denyDeviceCode(userCode: string): Promise<boolean> {
    return this.#decideDevice(userCode, 'denied', null);
  }

  /** Takes an approved, unexpired sign-in once (the client then gets its tokens); undefined otherwise. */
  async consumeDeviceCode(deviceCode: string): Promise<DeviceCodeRecord | undefined> {
    const hash = await sha256Hex(deviceCode);
    const { changes } = await this.driver.run("UPDATE device_codes SET status = 'consumed' WHERE device_code_hash = ? AND status = 'approved' AND expires_at > ?", [hash, this.#iso()]);
    return changes === 1 ? this.#deviceByHash(hash) : undefined;
  }

  /** Deletes expired sign-ins; returns how many. */
  async expireDeviceCodes(): Promise<number> {
    return (await this.driver.run('DELETE FROM device_codes WHERE expires_at <= ?', [this.#iso()])).changes;
  }

  // -------------------------------------------------------------------------
  // OAuth (remote MCP)

  async createOAuthClient(input: { id?: string; name: string; redirectUris: readonly string[]; metadataUrl?: string | null }): Promise<OAuthClientRecord> {
    const id = input.id ?? randomId('oac');
    await this.driver.run('INSERT INTO oauth_clients (id, metadata_url, name, redirect_uris, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      input.metadataUrl ?? null,
      input.name,
      JSON.stringify(input.redirectUris),
      this.#iso(),
    ]);
    return (await this.getOAuthClient(id))!;
  }

  async getOAuthClient(id: string): Promise<OAuthClientRecord | undefined> {
    const row = await this.driver.get<OAuthClientRow>('SELECT * FROM oauth_clients WHERE id = ?', [id]);
    return row && toOAuthClient(row);
  }

  /** Issues an authorization code; the clear `code` is returned only here. */
  async createOAuthCode(input: { clientId: string; userId: string; redirectUri: string; codeChallenge: string; scopes: readonly string[]; resource?: string | null; ttlMs: number }): Promise<{ code: string; record: OAuthCodeRecord }> {
    const code = randomToken(32);
    const hash = await sha256Hex(code);
    await this.driver.run(
      'INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scopes, resource, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [hash, input.clientId, input.userId, input.redirectUri, input.codeChallenge, JSON.stringify(input.scopes), input.resource ?? null, this.#iso(), this.#iso(input.ttlMs)],
    );
    return { code, record: (await this.#oauthCodeByHash(hash))! };
  }

  async #oauthCodeByHash(hash: string): Promise<OAuthCodeRecord | undefined> {
    const row = await this.driver.get<OAuthCodeRow>('SELECT * FROM oauth_codes WHERE code_hash = ?', [hash]);
    return row && toOAuthCode(row);
  }

  /** Takes an unused, unexpired code once; undefined on the second try or after expiry. */
  async consumeOAuthCode(code: string): Promise<OAuthCodeRecord | undefined> {
    const hash = await sha256Hex(code);
    const { changes } = await this.driver.run('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?', [this.#iso(), hash, this.#iso()]);
    return changes === 1 ? this.#oauthCodeByHash(hash) : undefined;
  }

  // -------------------------------------------------------------------------
  // Outbox (messages to a user's agent, delivered over Link)

  /**
   * Queues a message for a user's agent. Ids only increase, also across deleted artifacts (whose rows go): a Link
   * keeps the last id it handled and asks for the ones after it, so an id handed out again would never reach it.
   */
  async appendOutbox(input: { artifactId: string; toUser: string; kind: string; payload: unknown }): Promise<OutboxRecord> {
    const payload = JSON.stringify(input.payload ?? null);
    const [taken] = await this.driver.all<{ value: string }>(
      "INSERT INTO site (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(site.value AS INTEGER) + 1 AS TEXT) RETURNING value",
      [OUTBOX_SEQ_KEY],
    );
    const id = Number(taken!.value);
    await this.driver.run('INSERT INTO outbox (id, artifact_id, to_user, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, input.artifactId, input.toUser, input.kind, payload, this.#iso()]);
    if (input.kind === 'wake') await this.#requestsWait(id, input.artifactId, input.payload);
    const row = await this.driver.get<OutboxRow>('SELECT * FROM outbox WHERE id = ?', [id]);
    return toOutbox(row!);
  }

  // -------------------------------------------------------------------------
  // Where requests to an owner's agent stand
  //
  // One row per request or comment thread of a wake, by its id: the one place the site keeps that state, and what
  // its pages read (`requestsOf`). It is written where the wake's outbox row is: `waiting` when the row is queued,
  // `taken` when an MCP call takes the row. A wake that goes to the owner's computer is followed there, and the
  // computer reports what becomes of it (`reportRequests`); one that does not report leaves no row
  // (`ackOutbox` without `follows`), so the site never says more than it was told.

  /** The requests and threads of a wake just queued as outbox row `outboxId` wait for the owner's agent. */
  async #requestsWait(outboxId: number, artifactId: string, payload: unknown): Promise<void> {
    const items = wakeItemsOf({ source: (payload ?? null) as WakeItemIds | null }).slice(0, REQUEST_MAX_PER_WAKE);
    if (items.length === 0) return;
    const now = this.#iso();
    await this.driver.batch(
      items.map((item) => ({
        sql: `INSERT INTO request_states (artifact_id, kind, request_id, state, sent_at, state_at, outbox_id, taker) VALUES (?, ?, ?, 'waiting', ?, ?, ?, NULL)
              ON CONFLICT (artifact_id, kind, request_id) DO UPDATE SET state = 'waiting', state_at = excluded.state_at, outbox_id = excluded.outbox_id, taker = NULL`,
        params: [artifactId, item.kind, item.id, now, now, outboxId],
      })),
    );
  }

  /**
   * Where the artifact's requests and comment threads stand, oldest first: those that wait or were taken, and those
   * settled in the last ten minutes. What was taken or drafted and not heard of for two hours is no longer listed
   * (the site is not told when an MCP caller's turn ends), and is dropped here.
   */
  async requestsOf(artifactId: string): Promise<ArtifactRequest[]> {
    // Requests sent in one millisecond keep the order they were written in (rowid), not that of their random ids; a
    // request sent again keeps both its sent_at and its rowid, so its place.
    const rows = await this.driver.all<RequestStateRow>('SELECT kind, request_id, state, sent_at, state_at FROM request_states WHERE artifact_id = ? ORDER BY sent_at, rowid', [artifactId]);
    if (rows.length === 0) return [];
    const now = this.#now().getTime();
    const kept: ArtifactRequest[] = [];
    let stale = false;
    for (const row of rows) {
      const state = row.state as RequestState;
      const since = now - Date.parse(row.state_at);
      if ((isRequestSettled(state) && since > REQUEST_SAID_MS) || ((state === 'taken' || state === 'drafted') && since > REQUEST_GONE_MS)) stale = true;
      else kept.push({ id: row.request_id, kind: row.kind === 'thread' ? 'thread' : 'request', state, at: row.sent_at });
    }
    if (stale) {
      await this.driver.run("DELETE FROM request_states WHERE artifact_id = ? AND ((state IN ('done', 'stopped', 'failed') AND state_at < ?) OR (state IN ('taken', 'drafted') AND state_at < ?))", [
        artifactId,
        this.#iso(-REQUEST_SAID_MS),
        this.#iso(-REQUEST_GONE_MS),
      ]);
    }
    return kept;
  }

  /**
   * How many of each artifact's requests and comment threads stand in each state, counted as {@link requestsOf} lists
   * them (what waits; what was taken or drafted in the last two hours; what settled in the last ten minutes), for at
   * most {@link REQUEST_COUNTS_MAX} artifacts. Only reads: a row past its time is not counted, and is left for
   * `requestsOf` to drop. Every artifact asked about has an entry, all zeros when nothing of it is listed.
   */
  async requestCountsOf(artifactIds: readonly string[]): Promise<Map<string, Record<RequestState, number>>> {
    const ids = [...new Set(artifactIds)];
    if (ids.length > REQUEST_COUNTS_MAX) throw new Error(`requestCountsOf: at most ${REQUEST_COUNTS_MAX} artifacts at a time.`);
    const counts = new Map(ids.map((id) => [id, Object.fromEntries(REQUEST_STATES.map((state) => [state, 0])) as Record<RequestState, number>]));
    if (ids.length === 0) return counts;
    const rows = await this.driver.all<{ artifact_id: string; state: string; n: number }>(
      `SELECT artifact_id, state, COUNT(*) AS n FROM request_states
       WHERE artifact_id IN (${ids.map(() => '?').join(', ')})
         AND (state = 'waiting' OR (state IN ('taken', 'drafted') AND state_at >= ?) OR (state IN ('done', 'stopped', 'failed') AND state_at >= ?))
       GROUP BY artifact_id, state`,
      [...ids, this.#iso(-REQUEST_GONE_MS), this.#iso(-REQUEST_SAID_MS)],
    );
    for (const row of rows) {
      const entry = counts.get(row.artifact_id);
      if (entry && (REQUEST_STATES as readonly string[]).includes(row.state)) entry[row.state as RequestState] += Number(row.n);
    }
    return counts;
  }

  /**
   * The owner's computer says where requests the site sent it stand. Only rows the site has, of artifacts that are
   * `ownerUser`'s, and not ones an MCP call took (those never went to a computer), change. Returns the ones that
   * changed.
   */
  async reportRequests<T extends { artifactId: string; id: string; kind: ArtifactRequest['kind']; state: RequestState }>(ownerUser: string, states: readonly T[]): Promise<T[]> {
    const now = this.#iso();
    const changed: T[] = [];
    for (const item of states) {
      const { changes } = await this.driver.run(
        `UPDATE request_states SET state = ?, state_at = ?, taker = 'link'
         WHERE artifact_id = ? AND kind = ? AND request_id = ? AND state <> ? AND (taker IS NULL OR taker = 'link')
           AND artifact_id IN (SELECT id FROM artifacts WHERE owner_user = ?)`,
        [item.state, now, item.artifactId, item.kind, item.id, item.state, ownerUser],
      );
      if (changes > 0) changed.push(item);
    }
    return changed;
  }

  /**
   * The smallest id at or below `upTo` of a user's message that was never sent nor acknowledged, if any. Such a row is
   * behind a Link's saved cursor only when its id was handed out again (before ids came from `outbox.seq`): a stream
   * starts before it so that it is sent.
   */
  async firstUnsentOutbox(toUser: string, upTo: number): Promise<number | undefined> {
    const row = await this.driver.get<{ n: number | null }>('SELECT MIN(id) AS n FROM outbox WHERE to_user = ? AND id <= ? AND delivered_at IS NULL AND acked_at IS NULL', [toUser, upTo]);
    return row?.n == null ? undefined : Number(row.n);
  }

  /**
   * A user's messages at or below `upTo` that were never sent nor acknowledged, oldest first. One lands behind a
   * stream's cursor when a later id's row was written first (two messages queued at once), or when its id was handed
   * out again before ids came from `outbox.seq`.
   */
  async listUnsentOutbox(toUser: string, upTo: number, limit = 100): Promise<OutboxRecord[]> {
    return (
      await this.driver.all<OutboxRow>('SELECT * FROM outbox WHERE to_user = ? AND id <= ? AND delivered_at IS NULL AND acked_at IS NULL ORDER BY id LIMIT ?', [toUser, upTo, limit])
    ).map(toOutbox);
  }

  /** A user's messages not yet acknowledged, after the cursor `after` (an id), oldest first. */
  async listOutbox(toUser: string, after = 0, limit = 100): Promise<OutboxRecord[]> {
    return (await this.driver.all<OutboxRow>('SELECT * FROM outbox WHERE to_user = ? AND acked_at IS NULL AND id > ? ORDER BY id LIMIT ?', [toUser, after, limit])).map(toOutbox);
  }

  /**
   * Takes one outbox row for one way of delivery, atomically: a single conditional UPDATE, whose `changes` says who
   * won (the same on SQLite and Postgres). A `wake` row reaches the owner's agent once, by a Link stream or by an MCP
   * call, never both:
   *
   * - `link`: marks it delivered (keeping the first delivery time) while it is not acknowledged. A row a Link took
   *   before (delivered, not acknowledged) is taken again, so a reconnecting stream, or a second computer of the same
   *   person, gets it again until the Link acknowledges it.
   * - `mcp`: marks it delivered and acknowledged while it is neither, so it is gone for every other taker.
   *
   * Whichever UPDATE runs first makes the other's condition false. True when this caller took the row.
   */
  async claimOutbox(id: number, toUser: string, taker: 'link' | 'mcp'): Promise<boolean> {
    const now = this.#iso();
    const { changes } =
      taker === 'link'
        ? await this.driver.run('UPDATE outbox SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND to_user = ? AND acked_at IS NULL', [now, id, toUser])
        : await this.driver.run('UPDATE outbox SET delivered_at = ?, acked_at = ? WHERE id = ? AND to_user = ? AND delivered_at IS NULL AND acked_at IS NULL', [now, now, id, toUser]);
    // An MCP call has it: its agent reads it in that call's answer.
    if (taker === 'mcp' && changes === 1) await this.driver.run("UPDATE request_states SET state = 'taken', state_at = ?, taker = 'mcp' WHERE outbox_id = ? AND state = 'waiting'", [now, id]);
    return changes === 1;
  }

  /**
   * {@link claimOutbox} with `mcp` for several rows in one statement: the ids this caller took (each is gone for every
   * other taker), in no particular order. `events`: an MCP connection takes them as events, and the same statement
   * records which agent token took them and in which claim (`events_token`, `events_seq`), so the rows are that
   * connection's event log from the moment they are taken.
   */
  async claimOutboxForMcp(ids: readonly number[], toUser: string, events?: { token: string; seq: number }): Promise<number[]> {
    if (ids.length === 0) return [];
    const now = this.#iso();
    const rows = await this.driver.all<{ id: number }>(
      `UPDATE outbox SET delivered_at = ?, acked_at = ?${events ? ', events_token = ?, events_seq = ?' : ''} WHERE to_user = ? AND delivered_at IS NULL AND acked_at IS NULL AND id IN (SELECT value FROM json_each(?)) RETURNING id`,
      [now, now, ...(events ? [events.token, events.seq] : []), toUser, JSON.stringify([...ids])],
    );
    const took = rows.map((row) => Number(row.id));
    if (took.length) await this.driver.run(`UPDATE request_states SET state = 'taken', state_at = ?, taker = 'mcp' WHERE state = 'waiting' AND outbox_id IN (${placeholders(took.length)})`, [now, ...took]);
    return took;
  }

  async markOutboxDelivered(ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.driver.run(`UPDATE outbox SET delivered_at = ? WHERE delivered_at IS NULL AND id IN (${placeholders(ids.length)})`, [this.#iso(), ...ids]);
  }

  /**
   * The user's agent confirms messages; returns how many it acknowledged (others' ids are ignored). `follows`: the
   * computer goes on to report where the requests of these messages stand ({@link reportRequests}). One that does not
   * (an older version) leaves the site knowing nothing more of them, so their rows go: a page then keeps what it
   * showed, as it did before the site followed requests.
   */
  async ackOutbox(toUser: string, ids: readonly number[], options: { follows?: boolean } = {}): Promise<number> {
    if (ids.length === 0) return 0;
    const { changes } = await this.driver.run(`UPDATE outbox SET acked_at = ? WHERE to_user = ? AND acked_at IS NULL AND id IN (${placeholders(ids.length)})`, [this.#iso(), toUser, ...ids]);
    if (!options.follows) {
      await this.driver.run(`DELETE FROM request_states WHERE state = 'waiting' AND taker IS NULL AND outbox_id IN (SELECT id FROM outbox WHERE to_user = ? AND id IN (${placeholders(ids.length)}))`, [toUser, ...ids]);
    }
    return changes;
  }

  // -------------------------------------------------------------------------
  // Audit

  async appendAudit(input: { actorKind: AuditRecord['actorKind']; actorId?: string | null; artifactId?: string | null; action: string; detail?: unknown; ip?: string | null }): Promise<AuditRecord> {
    const id = randomId('aud');
    await this.driver.run('INSERT INTO audit (id, at, actor_kind, actor_id, artifact_id, action, detail_json, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      id,
      this.#iso(),
      input.actorKind,
      input.actorId ?? null,
      input.artifactId ?? null,
      input.action,
      input.detail === undefined ? null : JSON.stringify(input.detail),
      input.ip ?? null,
    ]);
    const row = await this.driver.get<AuditRow>('SELECT * FROM audit WHERE id = ?', [id]);
    const record = toAudit(row!);
    this.onAudit?.(record);
    return record;
  }

  /**
   * Told of every audit entry once it is written (the host hands it to plugins' `audit` handlers). It must not throw
   * and must not wait: set by the host when a plugin listens, absent otherwise.
   */
  onAudit: ((record: AuditRecord) => void) | undefined;

  /** Audit entries, newest first; filtered by artifact, and before a time (exclusive) for paging. */
  /**
   * Whether an entry of `action` with exactly this `detail` was written after `since` (ISO-8601): for writing a
   * repeated entry at most once in a while. Rides the `audit_at` index, so it reads only the entries since then.
   */
  async hasAuditSince(input: { action: string; detail: unknown; since: string }): Promise<boolean> {
    const row = await this.driver.get<{ n: number }>('SELECT 1 AS n FROM audit WHERE at > ? AND action = ? AND detail_json = ? LIMIT 1', [input.since, input.action, JSON.stringify(input.detail)]);
    return row !== undefined;
  }

  /**
   * Audit entries, newest first. `before` is a time (entries strictly earlier); `after` a page's last entry
   * (`{at, id}`), so the next page neither repeats nor skips entries written in the same millisecond.
   */
  async listAudit(options: { artifactId?: string; actorId?: string; actionPrefix?: string; before?: string; after?: { at: string; id: string }; limit?: number } = {}): Promise<AuditRecord[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (options.artifactId) where.push('artifact_id = ?'), params.push(options.artifactId);
    if (options.actorId) where.push('actor_id = ?'), params.push(options.actorId);
    // A prefix by range (`auth.` → [`auth.`, `auth.\uffff`)): no LIKE, so `_` and `%` in it mean themselves.
    if (options.actionPrefix) where.push('action >= ? AND action < ?'), params.push(options.actionPrefix, `${options.actionPrefix}\uffff`);
    if (options.before) where.push('at < ?'), params.push(options.before);
    // Entries of one millisecond keep the order they were written in (rowid), so a page boundary inside one is exact.
    if (options.after) where.push('(at < ? OR (at = ? AND rowid < (SELECT rowid FROM audit WHERE id = ?)))'), params.push(options.after.at, options.after.at, options.after.id);
    const sql = `SELECT * FROM audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, rowid DESC LIMIT ?`;
    return (await this.driver.all<AuditRow>(sql, [...params, options.limit ?? 100])).map(toAudit);
  }

  // -------------------------------------------------------------------------
  // Site

  async getSite(key: string): Promise<string | undefined> {
    return (await this.driver.get<{ value: string }>('SELECT value FROM site WHERE key = ?', [key]))?.value;
  }

  async setSite(key: string, value: string): Promise<void> {
    await this.driver.run('INSERT INTO site (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
  }

  /** Sets a site value only when the key has none; true when this call set it. */
  async insertSiteIfAbsent(key: string, value: string): Promise<boolean> {
    return (await this.driver.run('INSERT INTO site (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', [key, value])).changes === 1;
  }

  async deleteSite(key: string): Promise<void> {
    await this.driver.run('DELETE FROM site WHERE key = ?', [key]);
  }

  /** The site epoch (1 until first bumped); page tokens carry it. */
  async siteEpoch(): Promise<number> {
    const value = Number(await this.getSite(EPOCH_KEY));
    return Number.isInteger(value) && value > 0 ? value : 1;
  }

  /**
   * The site epoch and the plugins' access generation, in one query. The generation moves when a plugin drops every
   * cached role answer (`ctx.host.access.invalidate()`); only a site with an `authz.role` plugin reads it.
   */
  async accessStamp(): Promise<{ epoch: number; generation: number }> {
    const rows = await this.driver.all<{ key: string; value: string }>('SELECT key, value FROM site WHERE key IN (?, ?)', [EPOCH_KEY, ACCESS_GENERATION_KEY]);
    const read = (key: string): number => {
      const value = Number(rows.find((row) => row.key === key)?.value);
      return Number.isInteger(value) && value > 0 ? value : 1;
    };
    return { epoch: read(EPOCH_KEY), generation: read(ACCESS_GENERATION_KEY) };
  }

  /** Moves the plugins' access generation on (every role answer a plugin gave is dropped everywhere). */
  async bumpAccessGeneration(): Promise<void> {
    await this.driver.run(
      "INSERT INTO site (key, value) VALUES (?, '2') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(site.value AS INTEGER) + 1 AS TEXT)",
      [ACCESS_GENERATION_KEY],
    );
  }

  /** Invalidates every page token on the site; returns the new epoch. */
  async bumpSiteEpoch(): Promise<number> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const stored = await this.getSite(EPOCH_KEY);
      const next = (await this.siteEpoch()) + 1;
      const { changes } =
        stored === undefined
          ? await this.driver.run('INSERT INTO site (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', [EPOCH_KEY, String(next)])
          : await this.driver.run('UPDATE site SET value = ? WHERE key = ? AND value = ?', [String(next), EPOCH_KEY, stored]);
      if (changes === 1) return next;
    }
    throw httpError('conflict', 'The site epoch kept changing; try again.');
  }
}

export * from './trash.ts';
