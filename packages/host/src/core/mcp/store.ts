/**
 * What remote MCP keeps in the catalog's database beyond the catalog's own methods (migration 6): how each OAuth
 * client came to be known, which agent tokens an OAuth grant made (and for which resource), what an MCP agent last
 * saw of an artifact's files, and the claiming of wakes from the outbox, also as MCP events (migration 16: the rows a
 * connection took that way are its event log, `events.ts`), and webhook subscriptions with the deliveries still to
 * make (migration 17, `webhooks.ts`): a wake reserved for a subscription is in the log only once its endpoint confirmed
 * it (`events_pending` holds the reserving delivery's id until then), so until then no replay sends it. A reservation
 * is bound to its delivery: only that delivery confirms it, so a row released and taken again (by anyone, or by the
 * same subscription anew) is never confirmed by the old attempt. A release leaves alone a delivery whose attempt is
 * under way (`leased_until`): its runner releases or confirms it when the POST ends.
 *
 * Plain SQL over the catalog's {@link SqlDriver}, in the SQLite/Postgres common subset, like the catalog.
 */

import { isD1WriteQuotaError, type Catalog } from '../catalog/catalog.ts';
import { sha256Hex } from '../crypto.ts';
import type { OutboxRecord, SqlDriver } from '../types.ts';

/** The site counter the claims of wakes as events are numbered from (`outbox.events_seq`); numbers never come back. */
const EVENTS_SEQ_KEY = 'mcp.events.seq';

/** A place in a connection's event log: after the row `id` of the claim `seq`. `{seq: 0, id: 0}` is before all. */
export interface EventPosition {
  seq: number;
  id: number;
}

/** A wake a connection took as an event: the outbox row and its claim's number. */
export interface EventWakeRecord extends OutboxRecord {
  eventsSeq: number;
}

/** A webhook subscription (`webhooks.ts`): one agent token's, for one event name, to one URL. */
export interface WebhookSubscriptionRecord {
  id: string;
  tokenId: string;
  userId: string;
  name: string;
  arguments: Record<string, unknown>;
  url: string;
  /** The signing secret, sealed with the first signing key. */
  secretEnc: string;
  /** The secret a refresh replaced, which signs too until `previousUntil`. */
  previousSecretEnc: string | null;
  previousUntil: string | null;
  createdAt: string;
  refreshedAt: string;
  expiresAt: string;
  verifiedAt: string | null;
  /** False: suspended after a delivery's retries ran out, until a refresh. */
  active: boolean;
  lastDeliveryAt: string | null;
  lastError: string | null;
  failedSince: string | null;
}

/** A POST still to make for a subscription: a reserved wake, or (`replay`) a row of the connection's log sent again. */
export interface WebhookDeliveryRecord {
  /** The `webhook-id`. */
  id: string;
  subscriptionId: string;
  outboxId: number;
  replay: boolean;
  /** Attempts made (or started). */
  attempts: number;
  dueAt: string;
}

interface SubscriptionDbRow {
  id: string;
  token_id: string;
  user_id: string;
  name: string;
  arguments_json: string;
  url: string;
  secret_enc: string;
  previous_secret_enc: string | null;
  previous_until: string | null;
  created_at: string;
  refreshed_at: string;
  expires_at: string;
  verified_at: string | null;
  active: number;
  last_delivery_at: string | null;
  last_error: string | null;
  failed_since: string | null;
}

const toSubscription = (r: SubscriptionDbRow): WebhookSubscriptionRecord => {
  let args: Record<string, unknown> = {};
  try {
    const value = JSON.parse(r.arguments_json) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) args = value as Record<string, unknown>;
  } catch {
    args = {};
  }
  return {
    id: r.id,
    tokenId: r.token_id,
    userId: r.user_id,
    name: r.name,
    arguments: args,
    url: r.url,
    secretEnc: r.secret_enc,
    previousSecretEnc: r.previous_secret_enc,
    previousUntil: r.previous_until,
    createdAt: r.created_at,
    refreshedAt: r.refreshed_at,
    expiresAt: r.expires_at,
    verifiedAt: r.verified_at,
    active: Number(r.active) === 1,
    lastDeliveryAt: r.last_delivery_at,
    lastError: r.last_error,
    failedSince: r.failed_since,
  };
};

interface DeliveryDbRow {
  id: string;
  subscription_id: string;
  outbox_id: number;
  replay: number;
  attempts: number;
  due_at: string;
}

const toDelivery = (r: DeliveryDbRow): WebhookDeliveryRecord => ({
  id: r.id,
  subscriptionId: r.subscription_id,
  outboxId: Number(r.outbox_id),
  replay: Number(r.replay) === 1,
  attempts: Number(r.attempts),
  dueAt: r.due_at,
});

/** A new `webhook-id` in SQL (`msg_` and 32 hex digits), one per row of an `INSERT … SELECT`. */
const NEW_MESSAGE_ID = "'msg_' || lower(hex(randomblob(16)))";

/**
 * The deliveries that are next in their subscription's order (`events_seq`, then the outbox id): a subscription
 * sends one event at a time, and the next only once that one is confirmed or given up on. Declined rows (`due_at`
 * NULL) are not deliveries.
 */
const HEADS = `SELECT d.id, d.subscription_id, d.outbox_id, d.replay, d.attempts, d.due_at FROM mcp_event_deliveries d JOIN outbox o ON o.id = d.outbox_id
  WHERE d.due_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM mcp_event_deliveries e JOIN outbox p ON p.id = e.outbox_id
     WHERE e.subscription_id = d.subscription_id AND e.due_at IS NOT NULL AND (p.events_seq < o.events_seq OR (p.events_seq = o.events_seq AND p.id < o.id)))`;

interface OutboxDbRow {
  id: number;
  artifact_id: string;
  to_user: string;
  kind: string;
  payload_json: string;
  created_at: string;
  delivered_at: string | null;
  acked_at: string | null;
  events_seq?: number | null;
}

const toOutbox = (r: OutboxDbRow): OutboxRecord => {
  let payload: unknown = null;
  try {
    payload = JSON.parse(r.payload_json);
  } catch {
    payload = null;
  }
  return { id: Number(r.id), artifactId: r.artifact_id, toUser: r.to_user, kind: r.kind, payload, createdAt: r.created_at, deliveredAt: r.delivered_at, ackedAt: r.acked_at };
};

const toWake = (r: OutboxDbRow): EventWakeRecord => ({ ...toOutbox(r), eventsSeq: Number(r.events_seq ?? 0) });

/** How a client came to be known. */
export type OAuthClientKind = 'cimd' | 'dcr' | 'config';

/** An OAuth client as remote MCP knows it. */
export interface McpClientRecord {
  id: string;
  name: string;
  redirectUris: string[];
  kind: OAuthClientKind;
  /** The metadata document (`cimd`: the client id itself). */
  metadataUrl: string | null;
  /** The client's home page, when it named one. */
  clientUri: string | null;
  createdAt: string;
  /** When the metadata document was last fetched (`cimd`). */
  fetchedAt: string | null;
}

/** The OAuth grant behind an agent token. */
export interface McpGrantRecord {
  tokenId: string;
  clientId: string;
  userId: string;
  resource: string;
  createdAt: string;
}

/** One connected app as the account page lists it. */
export interface ConnectedAppRecord {
  tokenId: string;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  scopes: string[];
  createdAt: string;
  usedAt: string | null;
}

interface ClientRow {
  id: string;
  metadata_url: string | null;
  name: string;
  redirect_uris: string;
  created_at: string;
  kind: string | null;
  client_uri: string | null;
  fetched_at: string | null;
}

const parseList = (text: string): string[] => {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

const toClient = (r: ClientRow): McpClientRecord => ({
  id: r.id,
  name: r.name,
  redirectUris: parseList(r.redirect_uris),
  kind: r.kind === 'cimd' || r.kind === 'config' ? r.kind : 'dcr',
  metadataUrl: r.metadata_url,
  clientUri: r.client_uri,
  createdAt: r.created_at,
  fetchedAt: r.fetched_at,
});

/** What a token last saw of an artifact: the stored text (null: no record) and its files (null: none, or unreadable). */
export interface SeenRecord {
  raw: string | null;
  files: Record<string, string> | null;
}

function parseSeen(raw: string): Record<string, string> | null {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : null;
  } catch {
    return null;
  }
}

function sameFiles(previous: Record<string, string> | null, files: Record<string, string>): boolean {
  if (!previous) return false;
  const keys = Object.keys(files);
  return Object.keys(previous).length === keys.length && keys.every((key) => Object.hasOwn(previous, key) && previous[key] === files[key]);
}

function canonicalFiles(files: Record<string, string>): string {
  return JSON.stringify(Object.fromEntries(Object.keys(files).sort().map((key) => [key, files[key]])));
}

export class McpStore {
  readonly #driver: SqlDriver;
  readonly #catalog: Pick<Catalog, 'driver' | 'claimOutbox' | 'claimOutboxForMcp'>;
  readonly #now: () => Date;

  constructor(catalog: Pick<Catalog, 'driver' | 'claimOutbox' | 'claimOutboxForMcp'>, now: () => Date = () => new Date()) {
    this.#driver = catalog.driver;
    this.#catalog = catalog;
    this.#now = now;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now().getTime() + offsetMs).toISOString();
  }

  // ---- Clients ------------------------------------------------------------------------------------------------------

  async getClient(id: string): Promise<McpClientRecord | undefined> {
    const row = await this.#driver.get<ClientRow>('SELECT * FROM oauth_clients WHERE id = ?', [id]);
    return row && toClient(row);
  }

  /** Adds a client, or replaces what is known of it (a metadata document fetched again, a config client changed). */
  async putClient(input: { id: string; name: string; redirectUris: readonly string[]; kind: OAuthClientKind; metadataUrl?: string | null; clientUri?: string | null; fetched?: boolean }): Promise<McpClientRecord> {
    const now = this.#iso();
    await this.#driver.run(
      `INSERT INTO oauth_clients (id, metadata_url, name, redirect_uris, created_at, kind, client_uri, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET metadata_url = excluded.metadata_url, name = excluded.name, redirect_uris = excluded.redirect_uris, kind = excluded.kind, client_uri = excluded.client_uri, fetched_at = excluded.fetched_at`,
      [input.id, input.metadataUrl ?? null, input.name, JSON.stringify(input.redirectUris), now, input.kind, input.clientUri ?? null, input.fetched ? now : null],
    );
    return (await this.getClient(input.id))!;
  }

  /** How many clients registered themselves since `sinceMs` ago (the registration rate limit, across instances). */
  async registrationsSince(sinceMs: number): Promise<number> {
    const row = await this.#driver.get<{ n: number }>("SELECT COUNT(*) AS n FROM oauth_clients WHERE kind = 'dcr' AND created_at > ?", [this.#iso(-sinceMs)]);
    return Number(row?.n ?? 0);
  }

  // ---- Grants -------------------------------------------------------------------------------------------------------

  /** Records which grant an agent token came from; `code` is the authorization code it was exchanged for. */
  async addGrant(input: { tokenId: string; clientId: string; userId: string; resource: string; code?: string }): Promise<void> {
    await this.#driver.run('INSERT INTO oauth_grants (token_id, client_id, user_id, resource, created_at, code_hash) VALUES (?, ?, ?, ?, ?, ?)', [
      input.tokenId,
      input.clientId,
      input.userId,
      input.resource,
      this.#iso(),
      input.code === undefined ? null : await sha256Hex(input.code),
    ]);
  }

  /**
   * Marks a used authorization code as presented again (the first time is kept). True when the code is one this host
   * issued and someone exchanged already: then it is a replay, and the tokens issued from it are to be revoked.
   */
  async markCodeReplayed(code: string): Promise<boolean> {
    const { changes } = await this.#driver.run('UPDATE oauth_codes SET replayed_at = COALESCE(replayed_at, ?) WHERE code_hash = ? AND used_at IS NOT NULL', [this.#iso(), await sha256Hex(code)]);
    return changes === 1;
  }

  /** Whether a code was presented again after its exchange (see {@link markCodeReplayed}). */
  async codeReplayed(code: string): Promise<boolean> {
    const row = await this.#driver.get<{ replayed_at: string | null }>('SELECT replayed_at FROM oauth_codes WHERE code_hash = ?', [await sha256Hex(code)]);
    return Boolean(row?.replayed_at);
  }

  /** The agent tokens issued from an authorization code (one, unless something went wrong). */
  async tokensOfCode(code: string): Promise<string[]> {
    const rows = await this.#driver.all<{ token_id: string }>('SELECT token_id FROM oauth_grants WHERE code_hash = ?', [await sha256Hex(code)]);
    return rows.map((row) => row.token_id);
  }

  /** The grant an agent token came from; undefined for tokens OAuth did not issue (a Link's). */
  async grantOf(tokenId: string): Promise<McpGrantRecord | undefined> {
    const row = await this.#driver.get<{ token_id: string; client_id: string; user_id: string; resource: string; created_at: string }>('SELECT * FROM oauth_grants WHERE token_id = ?', [tokenId]);
    return row && { tokenId: row.token_id, clientId: row.client_id, userId: row.user_id, resource: row.resource, createdAt: row.created_at };
  }

  /** The OAuth client of a connection that may use the directed chat now: its own live, unexpired grant for `resource`, with the comments scope; else null. */
  async chatClientOf(caller: { tokenId: string; userId: string }, resource: string): Promise<string | null> {
    const row = await this.#driver.get<{ client_id: string; scopes: string }>(
      `SELECT g.client_id, t.scopes
         FROM oauth_grants g JOIN agent_tokens t ON t.id = g.token_id
        WHERE g.token_id = ? AND g.user_id = ? AND t.user_id = ?
          AND g.resource = ? AND t.revoked_at IS NULL AND t.access_expires_at > ?`,
      [caller.tokenId, caller.userId, caller.userId, resource, this.#iso()],
    );
    return row && parseList(row.scopes).includes('comments') ? row.client_id : null;
  }

  /**
   * Resolve the authenticated MCP caller to an explicit binding in a chat's
   * roster. Bindings are supplied by the server after checking conversation
   * membership, never by the client or by matching a display name.
   * Refresh of the same grant keeps its participant ID. A new grant requires explicit enrollment.
   */
  async chatParticipantForCaller(
    caller: { tokenId: string; userId: string },
    resource: string,
    roster: readonly { clientId: string; userId: string; grantId: string; participantId: string }[],
  ): Promise<string | null> {
    const clientId = await this.chatClientOf(caller, resource);
    if (clientId === null) return null;
    const matches = roster.filter((entry) => entry.clientId === clientId && entry.userId === caller.userId && entry.grantId === caller.tokenId);
    return matches.length === 1 ? matches[0]!.participantId : null;
  }

  /** A user's unrevoked OAuth grants with their clients, newest first. */
  async connectedApps(userId: string): Promise<ConnectedAppRecord[]> {
    const rows = await this.#driver.all<{ token_id: string; client_id: string; name: string | null; client_uri: string | null; scopes: string; created_at: string; used_at: string | null }>(
      `SELECT g.token_id, g.client_id, c.name, c.client_uri, t.scopes, t.created_at, t.used_at
         FROM oauth_grants g JOIN agent_tokens t ON t.id = g.token_id LEFT JOIN oauth_clients c ON c.id = g.client_id
        WHERE g.user_id = ? AND t.revoked_at IS NULL ORDER BY t.created_at DESC, g.token_id`,
      [userId],
    );
    return rows.map((r) => ({ tokenId: r.token_id, clientId: r.client_id, clientName: r.name ?? r.client_id, clientUri: r.client_uri, scopes: parseList(r.scopes), createdAt: r.created_at, usedAt: r.used_at }));
  }

  // ---- What an agent last saw ---------------------------------------------------------------------------------------

  async seen(tokenId: string, artifactId: string): Promise<Record<string, string> | null> {
    return (await this.seenRecord(tokenId, artifactId)).files;
  }

  /** `seen`, with the stored text itself (`raw`; null: no record), which `sawForRead` compares before it writes. */
  async seenRecord(tokenId: string, artifactId: string): Promise<SeenRecord> {
    const row = await this.#driver.get<{ files_json: string }>('SELECT files_json FROM mcp_seen WHERE token_id = ? AND artifact_id = ?', [tokenId, artifactId]);
    if (!row) return { raw: null, files: null };
    return { raw: row.files_json, files: parseSeen(row.files_json) };
  }

  async saw(tokenId: string, artifactId: string, files: Record<string, string>): Promise<void> {
    // The record also subscribes the token to feedback. Keep the first sighting,
    // but do not spend a D1 row write on an unchanged manifest.
    if (sameFiles(await this.seen(tokenId, artifactId), files)) return;
    await this.#driver.run(
      'INSERT INTO mcp_seen (token_id, artifact_id, files_json, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (token_id, artifact_id) DO UPDATE SET files_json = excluded.files_json, seen_at = excluded.seen_at WHERE mcp_seen.files_json <> excluded.files_json',
      [tokenId, artifactId, canonicalFiles(files), this.#iso()],
    );
  }

  /** Records what a read listed, only while the record is still `expected`: the one `seenRecord` answered before the
   * files were listed. A slow read may end after another call of the same token (a publish) recorded newer files, so
   * the comparison and the write are one statement, and the newer record stays ('superseded').
   * An authorized read can still return files when D1 refuses the write ('deferred').
   * The caller must report that change tracking/feedback registration was deferred.
   * Keep all other errors, and the strict saw() contract for mutations.
   */
  async sawForRead(tokenId: string, artifactId: string, files: Record<string, string>, expected: SeenRecord): Promise<'tracked' | 'superseded' | 'deferred'> {
    if (sameFiles(expected.files, files)) return 'tracked';
    try {
      const { changes } = expected.raw === null
        ? await this.#driver.run(
          'INSERT INTO mcp_seen (token_id, artifact_id, files_json, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (token_id, artifact_id) DO NOTHING',
          [tokenId, artifactId, canonicalFiles(files), this.#iso()],
        )
        : await this.#driver.run(
          'UPDATE mcp_seen SET files_json = ?, seen_at = ? WHERE token_id = ? AND artifact_id = ? AND files_json = ?',
          [canonicalFiles(files), this.#iso(), tokenId, artifactId, expected.raw],
        );
      return changes ? 'tracked' : 'superseded';
    } catch (error) {
      if (isD1WriteQuotaError(error)) return 'deferred';
      throw error;
    }
  }

  // ---- Wakes --------------------------------------------------------------------------------------------------------

  /** A user's wakes no one has taken yet (not sent to a Link, not taken by an MCP call), oldest first: all, or those of one or several artifacts. */
  async openWakes(userId: string, artifactId?: string | readonly string[], limit = 20): Promise<OutboxRecord[]> {
    const rows = await this.#driver.all<OutboxDbRow>(
      `SELECT * FROM outbox WHERE to_user = ? AND kind = 'wake' AND delivered_at IS NULL AND acked_at IS NULL${artifactId ? ' AND artifact_id IN (SELECT value FROM json_each(?))' : ''} ORDER BY id LIMIT ?`,
      artifactId ? [userId, JSON.stringify([artifactId].flat()), limit] : [userId, limit],
    );
    return rows.map(toOutbox);
  }

  /**
   * Takes one wake for an MCP caller ({@link Catalog.claimOutbox} with `mcp`, the same atomic claim a Link stream
   * makes before it sends a wake): false when a Link or another MCP call took it first.
   */
  claimWake(id: number, userId: string): Promise<boolean> {
    return this.#catalog.claimOutbox(id, userId, 'mcp');
  }

  /** {@link claimWake} for several wakes in one statement: the ids this caller took. */
  claimWakes(ids: readonly number[], userId: string): Promise<number[]> {
    return this.#catalog.claimOutboxForMcp(ids, userId);
  }

  // ---- Wakes as MCP events ------------------------------------------------------------------------------------------

  /**
   * The wakes an MCP connection (agent token `tokenId`, of user `userId`) may take as events, oldest first: the user's
   * wakes no one has taken, on artifacts the connection read or wrote (`mcp_seen`). `since`: only those queued then or
   * later (ISO).
   */
  async claimableWakes(userId: string, tokenId: string, options: { since?: string; limit: number }): Promise<OutboxRecord[]> {
    const rows = await this.#driver.all<OutboxDbRow>(
      `SELECT * FROM outbox WHERE to_user = ? AND kind = 'wake' AND delivered_at IS NULL AND acked_at IS NULL
         AND artifact_id IN (SELECT artifact_id FROM mcp_seen WHERE token_id = ?)${options.since ? ' AND created_at >= ?' : ''} ORDER BY id LIMIT ?`,
      [userId, tokenId, ...(options.since ? [options.since] : []), options.limit],
    );
    return rows.map(toOutbox);
  }

  /** The next claim's number (the site counter {@link EVENTS_SEQ_KEY}). */
  async nextEventsSeq(): Promise<number> {
    const [taken] = await this.#driver.all<{ value: string }>(
      "INSERT INTO site (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(site.value AS INTEGER) + 1 AS TEXT) RETURNING value",
      [EVENTS_SEQ_KEY],
    );
    return Number(taken!.value);
  }

  /** The last claim's number handed out (0 before the first). */
  async eventsSeqNow(): Promise<number> {
    const row = await this.#driver.get<{ value: string }>('SELECT value FROM site WHERE key = ?', [EVENTS_SEQ_KEY]);
    return row ? Number(row.value) : 0;
  }

  /**
   * Takes wakes for an MCP connection as events, in one statement ({@link Catalog.claimOutboxForMcp} with the token
   * and the claim's number): the ids it took, as {@link claimWakes} answers.
   */
  claimWakesAsEvents(ids: readonly number[], userId: string, tokenId: string, seq: number): Promise<number[]> {
    return this.#catalog.claimOutboxForMcp(ids, userId, { token: tokenId, seq });
  }

  /** The last event a connection took (`{seq: 0, id: 0}` when it took none); a reservation not yet confirmed is none. */
  async eventsHead(tokenId: string): Promise<EventPosition> {
    const row = await this.#driver.get<{ events_seq: number; id: number }>('SELECT events_seq, id FROM outbox WHERE events_token = ? AND events_pending IS NULL ORDER BY events_seq DESC, id DESC LIMIT 1', [tokenId]);
    return row ? { seq: Number(row.events_seq), id: Number(row.id) } : { seq: 0, id: 0 };
  }

  /**
   * What a connection took as events after `after`, in the order it took them (`events_seq`, then `id`), leaving out
   * reservations not yet confirmed. `since`: only those queued then or later (ISO). `newest`: the last `limit` of them
   * (still in that order) rather than the first.
   */
  async replayWakes(tokenId: string, after: EventPosition, options: { since?: string; limit: number; newest?: boolean }): Promise<EventWakeRecord[]> {
    const order = options.newest ? 'events_seq DESC, id DESC' : 'events_seq, id';
    const rows = await this.#driver.all<OutboxDbRow>(
      `SELECT * FROM outbox WHERE events_token = ? AND events_pending IS NULL AND (events_seq > ? OR (events_seq = ? AND id > ?))${options.since ? ' AND created_at >= ?' : ''} ORDER BY ${order} LIMIT ?`,
      [tokenId, after.seq, after.seq, after.id, ...(options.since ? [options.since] : []), options.limit],
    );
    const wakes = rows.map(toWake);
    return options.newest ? wakes.reverse() : wakes;
  }

  /** Whether a connection took as events, after `after`, a wake queued before `since` (ISO): one a replay leaves out. */
  async olderWakesAfter(tokenId: string, after: EventPosition, since: string): Promise<boolean> {
    const row = await this.#driver.get<{ id: number }>('SELECT id FROM outbox WHERE events_token = ? AND events_pending IS NULL AND (events_seq > ? OR (events_seq = ? AND id > ?)) AND created_at < ? LIMIT 1', [
      tokenId,
      after.seq,
      after.seq,
      after.id,
      since,
    ]);
    return row !== undefined;
  }

  // ---- Webhook subscriptions and their deliveries -------------------------------------------------------------------

  async webhookSubscription(id: string): Promise<WebhookSubscriptionRecord | undefined> {
    const row = await this.#driver.get<SubscriptionDbRow>('SELECT * FROM mcp_event_subscriptions WHERE id = ?', [id]);
    return row && toSubscription(row);
  }

  /** An agent token's subscription to an event name (there is at most one). */
  async webhookSubscriptionOf(tokenId: string, name: string): Promise<WebhookSubscriptionRecord | undefined> {
    const row = await this.#driver.get<SubscriptionDbRow>('SELECT * FROM mcp_event_subscriptions WHERE token_id = ? AND name = ?', [tokenId, name]);
    return row && toSubscription(row);
  }

  /**
   * Writes a subscription, new or refreshed (by `id`): a refresh replaces the secret (keeping the one it replaced while
   * `previousUntil`), the expiry and the verification, and makes it active again; what it delivered and failed is kept.
   */
  async putWebhookSubscription(input: Omit<WebhookSubscriptionRecord, 'createdAt' | 'refreshedAt' | 'active' | 'lastDeliveryAt' | 'lastError' | 'failedSince'>): Promise<void> {
    const now = this.#iso();
    await this.#driver.run(
      `INSERT INTO mcp_event_subscriptions (id, token_id, user_id, name, arguments_json, url, secret_enc, previous_secret_enc, previous_until, created_at, refreshed_at, expires_at, verified_at, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT (id) DO UPDATE SET secret_enc = excluded.secret_enc, previous_secret_enc = excluded.previous_secret_enc, previous_until = excluded.previous_until,
         refreshed_at = excluded.refreshed_at, expires_at = excluded.expires_at, verified_at = excluded.verified_at, active = 1, failed_since = NULL`,
      [input.id, input.tokenId, input.userId, input.name, JSON.stringify(input.arguments), input.url, input.secretEnc, input.previousSecretEnc, input.previousUntil, now, now, input.expiresAt, input.verifiedAt],
    );
  }

  /** The active subscriptions that have not expired, of `users` (all users: `null`). */
  async activeWebhookSubscriptions(users: readonly string[] | null): Promise<WebhookSubscriptionRecord[]> {
    if (users !== null && users.length === 0) return [];
    const rows = await this.#driver.all<SubscriptionDbRow>(
      `SELECT * FROM mcp_event_subscriptions WHERE active = 1 AND verified_at IS NOT NULL AND expires_at > ?${users === null ? '' : ' AND user_id IN (SELECT value FROM json_each(?))'} ORDER BY id`,
      [this.#iso(), ...(users === null ? [] : [JSON.stringify([...users])])],
    );
    return rows.map(toSubscription);
  }

  /** Subscriptions whose time ran out. */
  async expiredWebhookSubscriptions(limit = 100): Promise<WebhookSubscriptionRecord[]> {
    const rows = await this.#driver.all<SubscriptionDbRow>('SELECT * FROM mcp_event_subscriptions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?', [this.#iso(), limit]);
    return rows.map(toSubscription);
  }

  /**
   * The statements that put a subscription's unconfirmed reservations back in the outbox and remove its deliveries
   * (`declined`: the declined marks too), except a delivery whose attempt is under way, unless it is `own` (the runner
   * releasing its own).
   */
  #releaseAll(subscriptionId: string, options: { own?: string; declined: boolean }): Array<{ sql: string; params: Array<string | number | null> }> {
    const now = this.#iso();
    const free = '(leased_until IS NULL OR leased_until <= ? OR id = ?)';
    const own = options.own ?? '';
    return [
      {
        sql: `UPDATE outbox SET delivered_at = NULL, acked_at = NULL, events_token = NULL, events_seq = NULL, events_pending = NULL
               WHERE events_pending IN (SELECT id FROM mcp_event_deliveries WHERE subscription_id = ? AND replay = 0 AND due_at IS NOT NULL AND ${free})`,
        params: [subscriptionId, now, own],
      },
      { sql: `DELETE FROM mcp_event_deliveries WHERE subscription_id = ? AND ${free}${options.declined ? '' : ' AND due_at IS NOT NULL'}`, params: [subscriptionId, now, own] },
    ];
  }

  /** The statement that puts the row one delivery holds back in the outbox (none when it holds none any more). */
  #releaseOne(deliveryId: string): { sql: string; params: Array<string | number | null> } {
    return { sql: 'UPDATE outbox SET delivered_at = NULL, acked_at = NULL, events_token = NULL, events_seq = NULL, events_pending = NULL WHERE events_pending = ?', params: [deliveryId] };
  }

  /**
   * Deletes a subscription: its unconfirmed reservations go back to the outbox, its deliveries go; a delivery whose
   * attempt is under way stays for its runner (`own`: the caller's own attempt, released too).
   */
  async deleteWebhookSubscription(id: string, own?: string): Promise<void> {
    await this.#driver.batch([...this.#releaseAll(id, { declined: true, ...(own ? { own } : {}) }), { sql: 'DELETE FROM mcp_event_subscriptions WHERE id = ?', params: [id] }]);
  }

  /**
   * Suspends a subscription (`active` 0) after a failure (`error`): its reservations go back to the outbox and its
   * deliveries go (declined rows stay declined; one under way stays for its runner, unless `own`); nothing is reserved
   * for it until a refresh.
   */
  async suspendWebhookSubscription(id: string, error: string, own?: string): Promise<void> {
    const now = this.#iso();
    await this.#driver.batch([
      ...this.#releaseAll(id, { declined: false, ...(own ? { own } : {}) }),
      { sql: 'UPDATE mcp_event_subscriptions SET active = 0, last_error = ?, failed_since = COALESCE(failed_since, ?) WHERE id = ?', params: [error, now, id] },
    ]);
  }

  /** The wakes a subscription may reserve, oldest first: those its token may take as events, less those it declined. */
  async reservableWakes(subscription: Pick<WebhookSubscriptionRecord, 'id' | 'userId' | 'tokenId'>, limit: number): Promise<OutboxRecord[]> {
    const rows = await this.#driver.all<OutboxDbRow>(
      `SELECT * FROM outbox WHERE to_user = ? AND kind = 'wake' AND delivered_at IS NULL AND acked_at IS NULL
         AND artifact_id IN (SELECT artifact_id FROM mcp_seen WHERE token_id = ?)
         AND id NOT IN (SELECT outbox_id FROM mcp_event_deliveries WHERE subscription_id = ? AND due_at IS NULL) ORDER BY id LIMIT ?`,
      [subscription.userId, subscription.tokenId, subscription.id, limit],
    );
    return rows.map(toOutbox);
  }

  /**
   * Reserves wakes for a subscription, in one transaction, while it exists and is active: each becomes a delivery due
   * at `dueAt` (ISO), and the row is taken for every other taker (delivered and acknowledged), recorded as the token's
   * claim `seq` and held by that delivery (`events_pending`): it is no event of the token's log, and its requests are
   * not taken, until the endpoint confirms it. The ids reserved (one a Link, a call or another connection took first is
   * not).
   */
  async reserveWakes(subscription: Pick<WebhookSubscriptionRecord, 'id' | 'userId' | 'tokenId'>, ids: readonly number[], seq: number, dueAt: string): Promise<number[]> {
    if (ids.length === 0) return [];
    const now = this.#iso();
    const list = JSON.stringify([...ids]);
    await this.#driver.batch([
      {
        sql: `INSERT INTO mcp_event_deliveries (id, subscription_id, outbox_id, replay, attempts, due_at, created_at)
              SELECT ${NEW_MESSAGE_ID}, ?, id, 0, 0, ?, ? FROM outbox
               WHERE to_user = ? AND delivered_at IS NULL AND acked_at IS NULL AND id IN (SELECT value FROM json_each(?))
                 AND id NOT IN (SELECT outbox_id FROM mcp_event_deliveries WHERE subscription_id = ?)
                 AND EXISTS (SELECT 1 FROM mcp_event_subscriptions WHERE id = ? AND active = 1)`,
        params: [subscription.id, dueAt, now, subscription.userId, list, subscription.id, subscription.id],
      },
      {
        sql: `UPDATE outbox SET delivered_at = ?, acked_at = ?, events_token = ?, events_seq = ?,
                events_pending = (SELECT d.id FROM mcp_event_deliveries d WHERE d.subscription_id = ? AND d.outbox_id = outbox.id AND d.replay = 0 AND d.due_at IS NOT NULL)
               WHERE to_user = ? AND delivered_at IS NULL AND acked_at IS NULL AND id IN (SELECT value FROM json_each(?))
                 AND id IN (SELECT outbox_id FROM mcp_event_deliveries WHERE subscription_id = ? AND replay = 0 AND due_at IS NOT NULL)`,
        params: [now, now, subscription.tokenId, seq, subscription.id, subscription.userId, list, subscription.id],
      },
      // What was not reserved (another taker was first) leaves no delivery behind.
      {
        sql: `DELETE FROM mcp_event_deliveries WHERE subscription_id = ? AND replay = 0 AND due_at IS NOT NULL AND outbox_id IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.id = mcp_event_deliveries.outbox_id AND o.events_pending = mcp_event_deliveries.id)`,
        params: [subscription.id, list],
      },
    ]);
    const rows = await this.#driver.all<{ id: number }>('SELECT id FROM outbox WHERE events_token = ? AND events_seq = ? AND events_pending IS NOT NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY id', [
      subscription.tokenId,
      seq,
      list,
    ]);
    return rows.map((row) => Number(row.id));
  }

  /** Queues rows of a token's log (confirmed ones) to be sent again to its subscription, each a delivery due at `dueAt`. */
  async queueReplays(subscription: Pick<WebhookSubscriptionRecord, 'id' | 'tokenId'>, ids: readonly number[], dueAt: string): Promise<void> {
    if (ids.length === 0) return;
    await this.#driver.run(
      `INSERT INTO mcp_event_deliveries (id, subscription_id, outbox_id, replay, attempts, due_at, created_at)
       SELECT ${NEW_MESSAGE_ID}, ?, id, 1, 0, ?, ? FROM outbox
        WHERE events_token = ? AND events_pending IS NULL AND id IN (SELECT value FROM json_each(?))
          AND id NOT IN (SELECT outbox_id FROM mcp_event_deliveries WHERE subscription_id = ?)`,
      [subscription.id, dueAt, this.#iso(), subscription.tokenId, JSON.stringify([...ids]), subscription.id],
    );
  }

  /** The deliveries due by now that are next in their subscription's order, earliest due first. */
  async dueWebhookDeliveries(limit: number): Promise<WebhookDeliveryRecord[]> {
    const rows = await this.#driver.all<DeliveryDbRow>(`${HEADS} AND d.due_at <= ? ORDER BY d.due_at LIMIT ?`, [this.#iso(), limit]);
    return rows.map(toDelivery);
  }

  /** When the next delivery that is next in its subscription's order is due (ms since the epoch), or null for none. */
  async nextWebhookDue(): Promise<number | null> {
    const row = await this.#driver.get<{ due: string | null }>(`SELECT MIN(due_at) AS due FROM (${HEADS})`);
    return row?.due ? Date.parse(row.due) : null;
  }

  /**
   * Takes a delivery's next attempt: one more attempt counted, held until `leaseUntil` (ISO; no release takes it from
   * its runner meanwhile) and due again then in case this one never ends (the process stops). False when another
   * runner took it first (it is no longer due at `dueAt`).
   */
  async leaseWebhookDelivery(delivery: Pick<WebhookDeliveryRecord, 'id' | 'dueAt'>, leaseUntil: string): Promise<boolean> {
    const { changes } = await this.#driver.run('UPDATE mcp_event_deliveries SET due_at = ?, leased_until = ?, attempts = attempts + 1 WHERE id = ? AND due_at = ?', [leaseUntil, leaseUntil, delivery.id, delivery.dueAt]);
    return changes === 1;
  }

  /** An outbox row as the event log has it (with its claim's number). */
  async eventWake(id: number): Promise<EventWakeRecord | undefined> {
    const row = await this.#driver.get<OutboxDbRow>('SELECT * FROM outbox WHERE id = ?', [id]);
    return row && toWake(row);
  }

  /**
   * The endpoint confirmed a delivery: the reservation this delivery holds (none when it was released meanwhile, and so
   * perhaps taken by another) joins the token's log and its waiting requests are taken (the page then says so), in one
   * transaction with the delivery's removal; the subscription notes the delivery. The requests and threads taken, for
   * the page.
   */
  async confirmWebhookDelivery(delivery: WebhookDeliveryRecord, tokenId: string): Promise<Array<{ artifactId: string; kind: 'request' | 'thread'; id: string }>> {
    const now = this.#iso();
    const held = 'SELECT id FROM outbox WHERE id = ? AND events_token = ? AND events_pending = ?';
    const taken = delivery.replay
      ? []
      : await this.#driver.all<{ artifact_id: string; kind: string; request_id: string }>(`SELECT artifact_id, kind, request_id FROM request_states WHERE state = 'waiting' AND outbox_id IN (${held})`, [
          delivery.outboxId,
          tokenId,
          delivery.id,
        ]);
    await this.#driver.batch([
      ...(delivery.replay
        ? []
        : [
            {
              sql: `UPDATE request_states SET state = 'taken', state_at = ?, taker = 'mcp' WHERE state = 'waiting' AND outbox_id IN (${held})`,
              params: [now, delivery.outboxId, tokenId, delivery.id],
            },
            { sql: 'UPDATE outbox SET events_pending = NULL WHERE id = ? AND events_token = ? AND events_pending = ?', params: [delivery.outboxId, tokenId, delivery.id] },
          ]),
      { sql: 'DELETE FROM mcp_event_deliveries WHERE id = ?', params: [delivery.id] },
      { sql: 'UPDATE mcp_event_subscriptions SET last_delivery_at = ?, last_error = NULL, failed_since = NULL WHERE id = ?', params: [now, delivery.subscriptionId] },
    ]);
    return taken.map((row) => ({ artifactId: row.artifact_id, kind: row.kind === 'thread' ? 'thread' : 'request', id: row.request_id }));
  }

  /**
   * The endpoint declined a delivery for good (410, 413): a reservation goes back to the outbox and its delivery stays
   * as a mark (`due_at` NULL) that this subscription does not reserve the row again; a replay's delivery just goes.
   */
  async declineWebhookDelivery(delivery: WebhookDeliveryRecord): Promise<void> {
    if (delivery.replay) {
      await this.#driver.run('DELETE FROM mcp_event_deliveries WHERE id = ?', [delivery.id]);
      return;
    }
    await this.#driver.batch([this.#releaseOne(delivery.id), { sql: 'UPDATE mcp_event_deliveries SET due_at = NULL, leased_until = NULL WHERE id = ?', params: [delivery.id] }]);
  }

  /** Drops a delivery that has nothing left to send (its row or its subscription went): the row it holds goes back first. */
  async dropWebhookDelivery(delivery: Pick<WebhookDeliveryRecord, 'id'>): Promise<void> {
    await this.#driver.batch([this.#releaseOne(delivery.id), { sql: 'DELETE FROM mcp_event_deliveries WHERE id = ?', params: [delivery.id] }]);
  }

  /** A failed attempt: the delivery is due again at `dueAt` (ISO); the subscription notes the failure. */
  async retryWebhookDelivery(delivery: WebhookDeliveryRecord, dueAt: string, error: string): Promise<void> {
    await this.#driver.batch([
      { sql: 'UPDATE mcp_event_deliveries SET due_at = ?, leased_until = NULL WHERE id = ?', params: [dueAt, delivery.id] },
      { sql: 'UPDATE mcp_event_subscriptions SET last_error = ?, failed_since = COALESCE(failed_since, ?) WHERE id = ?', params: [error, this.#iso(), delivery.subscriptionId] },
    ]);
  }

  /** The place in a subscription's log before its first delivery still to make, or null when none is to make. */
  async webhookBacklogStart(subscriptionId: string): Promise<EventPosition | null> {
    const row = await this.#driver.get<{ events_seq: number; id: number }>(
      'SELECT o.events_seq, o.id FROM mcp_event_deliveries d JOIN outbox o ON o.id = d.outbox_id WHERE d.subscription_id = ? AND d.due_at IS NOT NULL ORDER BY o.events_seq, o.id LIMIT 1',
      [subscriptionId],
    );
    return row ? { seq: Number(row.events_seq), id: Number(row.id) - 1 } : null;
  }
}
