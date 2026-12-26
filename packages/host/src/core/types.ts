/**
 * The host's shared types: who is asking (`Principal`), the deployment's
 * configuration (`HostConfig`), the SQL seam every platform implements
 * (`SqlDriver`) and the catalog's records.
 *
 * Platform neutral: no Node or DOM-only APIs.
 */

import type { ArtifactRole, ShareRole, TypesPublishPolicy } from '@openartifactsai/protocol';

export type { ArtifactRole, ShareRole };

// ---------------------------------------------------------------------------
// SQL

/** A value a statement binds or a row holds. Booleans are integers (0/1); times are ISO-8601 strings. */
export type SqlValue = string | number | null | Uint8Array;

/**
 * The database seam. Each platform supplies one (`node:sqlite`, D1, Postgres).
 * SQL uses `?` placeholders and stays in the SQLite/Postgres common subset.
 */
export interface SqlDriver {
  all<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  get<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T | undefined>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  /** Every statement in one transaction. */
  batch(statements: Array<{ sql: string; params?: SqlValue[] }>): Promise<void>;
}

/** One statement of a {@link SqlDriver.batch}. */
export interface SqlStatement {
  sql: string;
  params?: SqlValue[];
}

// ---------------------------------------------------------------------------
// Who is asking

/** A signed-in person. */
export interface UserPrincipal {
  kind: 'user';
  id: string;
  name: string;
  email?: string;
  /** Whether the identity provider vouched for `email`; email and domain grants need it. */
  emailVerified?: boolean;
  avatar?: string;
  /** Identity-provider groups, each `<provider>:<group>` (how group grants name them). */
  groups?: string[];
  siteRole: 'admin' | 'member';
}

/** Someone who joined an artifact through one of its share links. */
export interface GuestPrincipal {
  kind: 'guest';
  id: string;
  name: string;
  /** The link they joined through. */
  link: string;
  /** The artifact that link belongs to; for a guest of a folder's link, the folder's id (as {@link folder}). */
  artifact: string;
  /** Set for a guest of a folder's link: the folder, whose link's role they have on it and on all in it. */
  folder?: string;
}

/** An agent acting for a user with an agent token. */
export interface AgentPrincipal {
  kind: 'agent';
  /** The agent token's id. */
  id: string;
  user: UserPrincipal;
  label: string;
  harness?: string;
  scopes: string[];
  /** When the access token the request carried stops working (ISO), where known (remote MCP): a stream ends then. */
  accessExpiresAt?: string;
}

/** Nobody in particular: a public, read-only visit. */
export interface AnonymousPrincipal {
  kind: 'anonymous';
}

/** Who a request comes from. Never derived from the peer address. */
export type Principal = UserPrincipal | GuestPrincipal | AgentPrincipal | AnonymousPrincipal;

// ---------------------------------------------------------------------------
// Configuration

/** How people sign in. A site may enable several. */
export type AuthConfig =
  | { kind: 'owner-key' }
  | { kind: 'oidc'; id: string; name: string; issuer: string; clientId: string; clientSecret?: string; scopes?: string[] }
  | { kind: 'github'; clientId: string; clientSecret: string }
  /** People signed in by Cloudflare Access in front of the site: `teamDomain` is `https://<team>.cloudflareaccess.com`, `aud` the application's AUD tag. */
  | { kind: 'cloudflare-access'; teamDomain: string; aud: string };

/** {@link HostConfig.accountLinking}: link a new sign-in to the user with its verified e-mail address, or never. */
export type AccountLinking = 'email' | 'off';

/** Who may create an account. */
export type SignupPolicy = 'owners-only' | 'invite' | `domain:${string}` | 'open';

/** A deployment's configuration (see `parseConfig`). */
/** The site's setting for waking Claude from the artifact chat (see {@link HostConfig.chatWake}). */
export interface ChatWakeConfig {
  /** The `/fire` address of the owner's scheduled task in Claude's cloud. */
  url: string;
  /** That task's bearer token. */
  token: string;
  /** Most wakes sent in any hour, over the whole site (`OA_CHAT_WAKE_CLAUDE_PER_HOUR`, default 20). */
  perHour: number;
}

export interface HostConfig {
  /** Origin of the Shell, home, auth, Library API, Link API and `/mcp`, e.g. `https://artifacts.example.com`. */
  appOrigin: string;
  /** Origin template of an artifact's content host, with `{id}` where the host label goes. */
  contentOrigin: string;
  /** HMAC secrets. The first signs; all verify. */
  signingKeys: string[];
  /**
   * The built-in sign-in methods (`OA_AUTH`). Empty (`OA_AUTH=[]`): none, so people sign in only through plugins
   * (`auth.signIn`, `auth.authenticate`); a site where no running plugin offers either is a configuration error.
   */
  auth: AuthConfig[];
  /**
   * `OA_ACCOUNT_LINKING`: whether a sign-in whose verified e-mail address an existing user has signs in as that user
   * (`email`, the default) or only the same provider and subject finds a user (`off`). Absent reads as `email`.
   */
  accountLinking?: AccountLinking;
  /** Site admins, by (lower-case) email. */
  owners: string[];
  signup: SignupPolicy;
  /** The highest role a link guest may hold. */
  linkMaxRole: ShareRole;
  /** Whether `general_access = 'public'` takes effect on this site. */
  publicAccess: boolean;
  /**
   * `OA_SITE_NAME`: what the site is called in a client's list of sites and on its Share panel (its discovery
   * document, `GET /.well-known/open-artifacts`). Absent: the app origin's host.
   */
  siteName?: string;
  /** `OA_SITE_ICON`: an `https` address of a picture for it. Absent: none. */
  siteIcon?: string;
  /**
   * `OA_CHAT_WAKE_CLAUDE_URL` with `OA_CHAT_WAKE_CLAUDE_TOKEN`: where the site wakes Claude when a directed chat
   * message addresses a participant its artifact's owner chose to have woken (`mcp/chat-wake.ts`). Absent: no wake
   * is offered, queued or sent. The token is a secret: it is sent to that URL only and never logged.
   */
  chatWake?: ChatWakeConfig;
  /**
   * Why waking Claude is off although some of its settings are present (one of the two missing, a wrong address or
   * token, a bad limit). The site runs without it and logs this line at start; it never holds the token.
   */
  chatWakeProblem?: string;
  /**
   * `OA_MCP_EVENTS` names `webhook`: a connection can subscribe to `artifact.chat_message`, so the owner may choose
   * the `webhook` route for a chat participant (`mcp/chat-wake.ts`). Set by `parseConfig`.
   */
  chatWakeWebhook?: boolean;
  /** The owner-key sign-in secret (`OA_OWNER_KEY`); without it the host generates one and keeps only its hash. */
  ownerKey?: string;
  /** The name the owner-key user is created with (`OA_OWNER_NAME`, default `Owner`). */
  ownerName?: string;
  /**
   * `OA_CONTENT_SAME_SITE`: the content origin may be on the app origin's registrable domain (one domain for both).
   * Absent means two sites, which `parseConfig` enforces. What it weakens is in `docs/hosting.md`.
   */
  contentSameSite?: boolean;
  /**
   * `OA_TYPES_PUBLISH`: who may publish artifact types to the site (`off`, `admins`, `members`). Absent reads as
   * `admins`; `parseConfig` always sets it, and to `off` with `contentSameSite`.
   */
  typesPublish?: TypesPublishPolicy;
  /**
   * `OA_SAMPLE` and `OA_SAMPLE_ENDPOINTS`: how a page's `sample` is answered here. `viewer-key` (the default): with
   * the viewer's own API key, which the browser keeps and sends only to the endpoint entered (`endpoints`: the origins
   * one may enter; absent: any https origin). `off`: `sample` is not available. Absent reads as `viewer-key`.
   */
  sample?: SiteSampleSetting;
  /**
   * `OA_PAGE_CDN_ORIGINS`: https origins a page artifact may load scripts, stylesheets and fonts from (a CDN), on top
   * of what `OA_PAGE_NETWORK` allows. Never added to what a page may fetch, frame or post a form to. Absent: none.
   */
  pageCdnOrigins?: string[];
  /**
   * `OA_GUESTS`: whether a share link lets in someone who is not signed in, by the name they give (a guest). `false`:
   * a link works only for people signed in to the site (someone else is sent to sign in first), and the guests who
   * joined before get nothing any more. Absent reads as on.
   */
  guests?: boolean;
  /**
   * `OA_SHARE_PEOPLE`: the kinds of people an artifact may be shared with by name. `email` covers
   * a person named by their address and a person with an account here (a `user` grant); `domain` everyone with a
   * verified address at a domain; `group` a sign-in group. A kind that is off is refused when sharing, left out of
   * the discovery document, and an existing grant of it is kept (listed, removable) but gives no role while it is
   * off. Absent reads as all three; empty: nobody can be named.
   */
  sharePeople?: SharePeopleKind[];
}

/** A kind of people an artifact can be shared with by name ({@link HostConfig.sharePeople}). */
export type SharePeopleKind = 'email' | 'domain' | 'group';

/** {@link HostConfig.sample}. */
export interface SiteSampleSetting {
  mode: 'viewer-key' | 'off';
  /** The endpoint origins a viewer may enter, normalised; absent: any https origin. */
  endpoints?: string[];
}

// ---------------------------------------------------------------------------
// Catalog records

export type SiteRole = 'admin' | 'member';

export interface UserRecord {
  id: string;
  name: string;
  /** Lower case. */
  email: string | null;
  emailVerified: boolean;
  avatar: string | null;
  siteRole: SiteRole;
  createdAt: string;
  disabledAt: string | null;
}

/** An external account `(provider, subject)` bound to a user. */
export interface IdentityRecord {
  provider: string;
  subject: string;
  userId: string;
  createdAt: string;
}

export interface SessionRecord {
  /** SHA-256 hex of the session id; the clear id lives only in the cookie. */
  idHash: string;
  userId: string;
  createdAt: string;
  seenAt: string;
  expiresAt: string;
  userAgent: string | null;
  /**
   * The provider that signed this session in (`password`, `github`, `cloudflare-access`, `plugin:<id>`, …) and the
   * subject it named; null for sessions from before migration 9 and ones started without a provider (an owner key).
   */
  provider: string | null;
  subject: string | null;
  /** Made from the request's own proof (a plugin's `auth.authenticate`), so asked again on each request. */
  perRequest: boolean;
}

/** An artifact's "general access" tier. */
export type GeneralAccess = 'restricted' | 'link' | 'public';

/** Per-artifact switches the owner sets in the Share panel. */
export interface ArtifactSettings {
  viewersCanExport: boolean;
  editorsCanAskAgent: boolean;
}

export interface ArtifactRow {
  id: string;
  type: string;
  typeRelease: string | null;
  title: string;
  ownerUser: string;
  workspaceId: string | null;
  generalAccess: GeneralAccess;
  settings: ArtifactSettings;
  /** Raised by every change to who may access the artifact; page tokens carry it. */
  grantsVersion: number;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

/** What a grant names. `link` access lives in `links`, `public` in `general_access`. */
export type GrantSubjectKind = 'user' | 'email' | 'domain' | 'group';

export interface GrantRecord {
  artifactId: string;
  subjectKind: GrantSubjectKind;
  /** User id, lower-case email, lower-case domain, or `<provider>:<group>`. */
  subject: string;
  role: ShareRole;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
}

/** One share link of an artifact (at most one per role). */
export interface LinkRecord {
  id: string;
  artifactId: string;
  role: ShareRole;
  enabled: boolean;
  createdAt: string;
}

export interface GuestRecord {
  id: string;
  linkId: string;
  artifactId: string;
  name: string;
  joinedAt: string;
  seenAt: string | null;
  /** Decision 20: the signed-in user who opened the link (no cookie); null for a named link guest. */
  userId: string | null;
}

export interface AgentTokenRecord {
  id: string;
  userId: string;
  label: string;
  harness: string | null;
  scopes: string[];
  createdAt: string;
  /** When the current access token stops working (the refresh token does not expire; revoke it). */
  accessExpiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
}

export type DeviceCodeStatus = 'pending' | 'approved' | 'denied' | 'consumed';

/** The client a device sign-in was started from. */
export interface DeviceClient {
  name: string;
  harness?: string;
  version?: string;
}

export interface DeviceCodeRecord {
  /** SHA-256 hex of the device code. */
  deviceCodeHash: string;
  /** What the person types, `XXXX-XXXX`. */
  userCode: string;
  client: DeviceClient;
  status: DeviceCodeStatus;
  userId: string | null;
  createdAt: string;
  expiresAt: string;
  /** Seconds the client must wait between polls. */
  interval: number;
  lastPolledAt: string | null;
}

export interface OAuthClientRecord {
  id: string;
  metadataUrl: string | null;
  name: string;
  redirectUris: string[];
  createdAt: string;
}

export interface OAuthCodeRecord {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
}

export interface OutboxRecord {
  /** Increasing; the Link `events` cursor. */
  id: number;
  artifactId: string;
  toUser: string;
  kind: string;
  payload: unknown;
  createdAt: string;
  deliveredAt: string | null;
  ackedAt: string | null;
}

export interface AuditRecord {
  id: string;
  at: string;
  actorKind: Principal['kind'] | 'system';
  actorId: string | null;
  artifactId: string | null;
  action: string;
  detail: unknown;
  ip: string | null;
}
