/**
 * The site hub: one Durable Object for the deployment (`idFromName('hub')`) where the host's in-process events meet.
 *
 * The Node host is one process: a write emits a `HostEvents` event and the Library streams in the same process hear
 * it. A Worker has no such process, so the hub is it:
 *
 * - Its own {@link HostEvents}. The Worker and the artifacts' objects call `emit` (`POST /emit`, {@link HubClient});
 *   every listener in the hub hears it.
 * - The Library's event stream (`GET /api/open-artifacts.events`, the core's `eventRoutes`) is served from inside the
 *   hub: the Worker forwards the browser's request, the hub authenticates it against D1 and listens. An idle stream
 *   is written an SSE comment every {@link STREAM_HEARTBEAT_MS}: that write is how a client that left is noticed (the
 *   abort signal of a forwarded request does not always reach an object), and its listeners go.
 * - The Link's event stream (`GET /api/open-artifacts.link.events`, the core's `linkApiRoutes`) is served here too, for
 *   the same reason: the Worker forwards the daemon's request (its Bearer token), the hub authenticates it and sends
 *   the user's outbox rows, with the core's own delivery (the atomic `claimOutbox` of a wake, redelivery of what was
 *   not acknowledged, every open connection of a user pumped on each `outbox` event). The same heartbeat ends a
 *   stream whose daemon left.
 * - An MCP connection's event stream (`POST /mcp` of an `events/stream`, while `OA_MCP_EVENTS` offers push; the core's
 *   `mcpEventStreamHandler`) is served here too, for the same reason: the Worker forwards it, the hub checks the token
 *   and the request, and takes the connection's feedback from the D1 outbox whenever it hears the user's `outbox`
 *   event, never on a timer. The same heartbeat ends a stream whose client left; the stream's own heartbeat
 *   notifications (at the interval it granted) carry where it stands.
 * - The outbox feed (`startLinkFeed`): people's edits (`artifact-touched`, `artifact-changed`) become outbox rows for
 *   a linked owner, as in the Node host. The Link's own pushes carry the author `agent` and are not fed back.
 * - A presence registry (`POST /presence`, `GET /presence?user=&room=`): which users have an agent connected over Link
 *   (the Link streams above count themselves in); the rooms read it for the page's agent status. A room that asks
 *   names itself, and when the user's answer flips the hub calls each such room (`agent-changed`, {@link
 *   SiteHubOptions.notifyRoom}) so its pages hear at once; a room whose artifact closed says so (`POST
 *   /presence/forget`) and is not called again until it asks again. That list is in memory: a hub evicted forgets it,
 *   and rooms fall back to re-asking after their short cache ({@link PRESENCE_MS} in `room-host.ts`) when a page asks.
 *
 * - A registry of awake rooms whose roles a plugin decides (`POST /rooms/awake`, dropped by `/presence/forget`): when a
 *   plugin forgets every cached role (`ctx.host.access.invalidate()`), `POST /rooms/refresh` asks each of them, and
 *   each room that asked about presence, to work its pages' roles out again ({@link SiteHubOptions.refreshRoom}).
 * - A registry of rooms running a published type's artifact (`POST /types/watch`, dropped by `/presence/forget`): when
 *   a type's row changes (a new version, delisted, removed), `POST /types/changed` calls each room of that type
 *   (`type-changed`, {@link SiteHubOptions.notifyType}) so its open pages move to the new version at once. Kept in the
 *   hub's own SQLite ({@link TYPE_ROOMS_TABLE}) when it has storage, so an evicted hub still knows them: a room has no
 *   periodic check of its own (a timer would keep it from hibernating). A room asleep when it is called resumes its
 *   sockets first, so its pages move too.
 *
 * - A registry of live rooms (`POST /rooms/live`, dropped by `/presence/forget` and by a refresh that finds no
 *   connection left), kept in the hub's own SQLite: the rooms with an event connection open. An access change of many
 *   artifacts at once (`POST /rooms/refresh-many`, one call from the Worker) queues a refresh for each of them that
 *   is live, in the same SQLite, and the hub's alarm works the queue a batch at a time ({@link REFRESH_BATCH} rooms per alarm, {@link REFRESH_AT_ONCE} at once), retrying a room that
 *   failed ({@link REFRESH_RETRY_MS}, about a minute in all; a call not answered in {@link REFRESH_TIMEOUT_MS} counts as failed) before it gives up and leaves it to the room's own
 *   check (`revalidate` in `room-host.ts`). The queue outlives the request, the hub's eviction and a failed call: the
 *   user's request makes one call, and no Worker invocation makes more calls than its plan allows. A room that is not
 *   running is never woken for it.
 *
 * - Webhook delivery of MCP feedback events (while `OA_MCP_EVENTS` names `webhook`; the core's `McpWebhooks`): the
 *   Worker answers `events/subscribe`, and the hub makes the deliveries. A user's `outbox` event (a new wake, a
 *   subscription made) is written to the hub's SQLite (the users to run for, and the run due now) and the alarm set;
 *   the alarm runs delivery for them, at most {@link WEBHOOK_POSTS_PER_ALARM} POSTs, and keeps when the next delivery
 *   is due (a retry) as the alarm's next time, the earlier of that and the refresh queue's. The hourly cron asks for a
 *   sweep (`POST /webhooks/sweep`): expired subscriptions removed, and a run for everyone. The deliveries' own state is
 *   all in D1, so an evicted hub or a run cut short loses nothing: a delivery held by an attempt is due again after
 *   its lease.
 *
 * - Chat wakes (while the site has `OA_CHAT_WAKE_CLAUDE_URL` and its token; the core's `ChatWakes`): a `chat-wake`
 *   event (a directed chat message queued a wake in D1, in the Worker's own batch) sets a run due now in the hub's
 *   SQLite and the alarm; the alarm makes the run, at most {@link CHAT_WAKE_POSTS_PER_ALARM} POSTs, and keeps when
 *   the next wake is due (a retry, the hourly limit). No timer of its own: the hourly sweep above also asks for a
 *   run, for an event that was lost. The queue is all in D1, as webhook deliveries are.
 *
 * Eviction or a redeploy ends the hub's instance: its streams close, and browsers' `EventSource` reconnects (the
 * Library then reads its list again, as after any reconnect). Nothing is lost that matters: wakes are in the D1 outbox,
 * the presence registry refills as Links reconnect (a Link whose stream closed reconnects too), and an MCP client
 * opens its event stream again with its cursor.
 */

import { LINK_API_PREFIX, LINK_ROUTES } from '@openartifactsai/protocol';
import {
  AccessCache,
  Catalog,
  HostEvents,
  LinkPresenceCounter,
  Router,
  eventRoutes,
  errorResponse,
  httpError,
  linkApiRoutes,
  CHAT_WAKE_LEASE_MS,
  CHAT_WAKE_RUN_RETRY_MS,
  ChatWakes,
  MCP_PATH,
  McpWebhooks,
  WEBHOOK_LEASE_MS,
  WEBHOOK_RUN_RETRY_MS,
  mcpEventStreamHandler,
  startLinkFeed,
  type EventStreamCtx,
  type HostConfig,
  type HostEventMap,
  type HostEventName,
  type LinkServices,
  type ChatWakeFetch,
  type McpConfig,
  type WebhookFetch,
} from '@openartifactsai/host';
import type { FetchStub } from './room-calls.ts';
import type { HubLink } from './room-host.ts';

/** How often an idle Library stream is written a comment, ms. */
export const STREAM_HEARTBEAT_MS = 5_000;
/** Marks a request as a call of the Worker or an object to the hub (never forwarded from a browser). */
export const HUB_CALL_HEADER = 'x-open-artifacts-hub-call';
/** The Library stream's path (forwarded to the hub). */
export const EVENTS_PATH = '/api/open-artifacts.events';
/** The Link's event stream's path (forwarded to the hub). */
export const LINK_EVENTS_PATH = `${LINK_API_PREFIX}${LINK_ROUTES.events}`;
const BASE = 'https://hub.internal/';

/** Most rooms one alarm of the hub refreshes (each is one call: well under any plan's subrequest limit). */
export const REFRESH_BATCH = 40;
/** Rooms refreshed at the same time within a batch. */
export const REFRESH_AT_ONCE = 8;
/** The waits before each retry of a room whose refresh failed, ms; after the last, it is given up (logged). */
export const REFRESH_RETRY_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000];
/** How long one room's refresh may take before it counts as a failed attempt (one stuck room holds no batch up), ms. */
export const REFRESH_TIMEOUT_MS = 10_000;
/** The hub's tables: the live rooms, and the refreshes still to make. */
export const LIVE_ROOMS_TABLE = 'oa_live_rooms';
export const REFRESH_QUEUE_TABLE = 'oa_refresh_queue';
/** The hub's table of rooms running a published type's artifact (room → type), kept across evictions. */
export const TYPE_ROOMS_TABLE = 'oa_type_rooms';
/** The hub's tables for webhook delivery: the users whose subscriptions a run is wanted for (`*`: everyone), and when it is due. */
export const WEBHOOK_USERS_TABLE = 'oa_webhook_users';
export const HUB_DUE_TABLE = 'oa_hub_due';
/** Most webhook POSTs one alarm makes (each is a subrequest); more due set the alarm again at once. */
export const WEBHOOK_POSTS_PER_ALARM = 10;
/** Most chat wake POSTs one alarm makes; more due set the alarm again at once. */
export const CHAT_WAKE_POSTS_PER_ALARM = 5;

/** Ids bound in one statement (the platform's limit on bound parameters is 100). */
const IDS_PER_QUERY = 90;

/** The hub object's storage, as far as the queue uses it (its SQLite and its alarm). */
export interface HubStorage {
  sql: { exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): { toArray(): T[] } };
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
}

const EVENT_NAMES: ReadonlySet<string> = new Set<HostEventName>(['artifact-touched', 'artifact-changed', 'access-changed', 'folders-changed', 'outbox', 'agent-changed', 'request-state', 'chat-wake']);

export interface SiteHubOptions {
  config: HostConfig;
  /** The catalog (migrated). */
  catalog: () => Promise<Catalog>;
  now?: () => Date;
  log?: (line: string) => void;
  heartbeatMs?: number;
  /** The host's version (the Link routes' services). */
  version?: string;
  /** Remote MCP's settings: with events that offer push, the hub serves MCP event streams (`POST /mcp`). */
  mcp?: McpConfig;
  /** Run the outbox feed of people's edits (default true). */
  linkFeed?: boolean;
  /** Tells an artifact's room that its owner's agent came or went (the product: the room's `agent-changed` call). */
  notifyRoom?: (artifactId: string) => Promise<void>;
  /** Asks an artifact's room to drop the pages whose role moved (the product: the room's `refresh` call). */
  refreshRoom?: (artifactId: string) => Promise<unknown>;
  /** Tells an artifact's room that its published type changed (the product: the room's `type-changed` call). */
  notifyType?: (artifactId: string, type: string) => Promise<unknown>;
  /**
   * The hub object's storage: the live rooms, the refresh queue and when webhook delivery is due are kept there, worked
   * by its alarm. Absent (tests): in memory, a queued refresh made at once, a run of webhook delivery made on each
   * `outbox` event (a retry waits for the next event or sweep).
   */
  storage?: HubStorage;
  /** Clock for the queue (tests), ms. */
  clock?: () => number;
  /** {@link REFRESH_TIMEOUT_MS} (tests). */
  refreshTimeoutMs?: number;
  /** Webhook delivery's requests (default the Workers `fetch`, with no DNS lookup: see `agents.ts`). */
  webhookFetch?: WebhookFetch;
  /** Chat wakes' requests (default the Workers `fetch`). */
  chatWakeFetch?: ChatWakeFetch;
}

/** What the hub reports. */
export interface HubStats {
  streams: number;
  listeners: Record<HostEventName, number>;
  online: number;
  /** Link event streams open. */
  links: number;
  emitted: number;
  /** Rooms told of their owner's presence changes. */
  watchingRooms: number;
  /** Rooms told so far. */
  notified: number;
  /** Rooms whose roles a plugin decides that said they are awake. */
  awakeRooms: number;
  /** Rooms running a published type's artifact that said so. */
  typeRooms: number;
  /** Rooms with an event connection open that said so. */
  liveRooms: number;
  /** Refreshes queued and not made yet. */
  queuedRefreshes: number;
  /** When webhook delivery is next due (ms), or null. */
  webhooksDue: number | null;
  /** When a run of chat wakes is next due (ms), or null. */
  chatWakesDue: number | null;
}

export class SiteHub {
  readonly events: HostEvents;
  readonly #options: SiteHubOptions;
  readonly #router = new Router<EventStreamCtx>();
  readonly #access: Promise<AccessCache>;
  /** user id → the connection keys that hold them online. */
  readonly #online = new Map<string, Set<string>>();
  /** Users with a Link event stream open here. */
  readonly #links = new LinkPresenceCounter();
  /** user id → the rooms (artifact ids) that asked about them, and room → its user. */
  readonly #watchers = new Map<string, Set<string>>();
  readonly #roomUser = new Map<string, string>();
  /** Rooms with pages open whose roles a plugin decides (see the module comment). */
  readonly #awake = new Set<string>();
  /** type id → the rooms running an artifact of it, and room → its type. */
  readonly #typeRooms = new Map<string, Set<string>>();
  readonly #roomType = new Map<string, string>();
  #notified = 0;
  /** Settles once the outbox feed listens: an `emit` call waits for it, so no edit is missed while the hub starts. */
  readonly #feed: Promise<void>;
  #streams = 0;
  #linkStreams = 0;
  #emitted = 0;
  /** Without storage: the live rooms in memory (room → when it said so). */
  readonly #liveMemory = new Map<string, number>();
  #tablesMade = false;
  /** Webhook delivery, while `OA_MCP_EVENTS` names `webhook`. */
  readonly #webhooks: Promise<McpWebhooks> | null;
  /** Without storage: the runs of webhook delivery, one after another. */
  #webhookRuns: Promise<void> = Promise.resolve();
  /** Chat wakes, while the site has `OA_CHAT_WAKE_CLAUDE_URL` and its token. */
  readonly #chatWakes: Promise<ChatWakes> | null;
  /** Without storage: the runs of chat wakes, one after another. */
  #chatWakeRuns: Promise<void> = Promise.resolve();

  constructor(options: SiteHubOptions) {
    this.#options = options;
    const log = options.log ?? ((line: string) => console.log(line));
    this.events = new HostEvents({ onError: (error, name) => log(`hub event ${name}: ${error instanceof Error ? error.message : String(error)}`) });
    this.#access = options.catalog().then((catalog) => new AccessCache(catalog, options.config, { groupsOf: (id) => catalog.userGroups(id), ...(options.now ? { now: options.now } : {}) }));
    this.#access.catch(() => undefined);
    eventRoutes(this.#router);
    linkApiRoutes(this.#router, this.#linkServices(options.version ?? '0.0.0'));
    if (this.#mcpStreams) this.#router.post(MCP_PATH, mcpEventStreamHandler({ config: options.mcp!, events: this.events }));
    this.#feed =
      options.linkFeed === false
        ? Promise.resolve()
        : options.catalog().then(
            (catalog) => {
              startLinkFeed({ catalog, events: this.events, log });
            },
            (error: unknown) => log(`hub: the outbox feed did not start: ${error instanceof Error ? error.message : String(error)}`),
          );
    this.#webhooks = options.mcp?.events?.delivery.includes('webhook')
      ? options.catalog().then(
          (catalog) =>
            new McpWebhooks({
              catalog,
              config: options.mcp!,
              signingKeys: options.config.signingKeys,
              events: this.events,
              deps: options.webhookFetch ?? { fetch: (url, init) => fetch(url, init) },
              now: options.now ?? (() => new Date(this.#now())),
              log,
            }),
        )
      : null;
    this.#webhooks?.catch(() => undefined);
    if (this.#webhooks) this.events.on('outbox', ({ userId }) => this.#wantWebhooks(userId));
    const chatWake = options.config.chatWake;
    const chatWebhook = options.mcp?.events?.delivery.includes('webhook')
      ? { signingKeys: options.config.signingKeys, local: options.mcp.local, deps: options.webhookFetch ?? { fetch: (url: string, init: RequestInit) => fetch(url, init) } }
      : undefined;
    this.#chatWakes =
      chatWake || chatWebhook
        ? options.catalog().then(
            (catalog) =>
              new ChatWakes({
                catalog,
                ...(chatWake ? { config: chatWake } : {}),
                ...(chatWebhook ? { webhook: chatWebhook } : {}),
                ...(options.chatWakeFetch ? { deps: options.chatWakeFetch } : {}),
                now: options.now ?? (() => new Date(this.#now())),
                log,
              }),
          )
        : null;
    this.#chatWakes?.catch(() => undefined);
    if (this.#chatWakes) this.events.on('chat-wake', () => this.#wantChatWakes());
  }

  /** Whether the hub serves MCP event streams. */
  get #mcpStreams(): boolean {
    return !!this.#options.mcp?.events?.delivery.includes('push');
  }

  /** The Link services the hub's event stream uses: presence and events; it serves no other Link route. */
  #linkServices(version: string): LinkServices {
    const elsewhere = (): never => {
      throw httpError('not_found', 'The hub serves only the Link event stream.', { status: 404 });
    };
    return {
      files: { manifest: elsewhere, read: elsewhere, write: elsewhere },
      importArchive: elsewhere,
      removeArtifact: elsewhere,
      archive: elsewhere,
      action: elsewhere,
      contentTitle: elsewhere,
      refreshAccess: elsewhere,
      presence: {
        connected: (userId) => {
          this.#linkStreams++;
          this.#flipping(userId, () => this.#links.connected(userId));
        },
        disconnected: (userId) => {
          this.#linkStreams--;
          this.#flipping(userId, () => this.#links.disconnected(userId));
        },
        online: (userId) => this.#links.online(userId),
      },
      events: this.events,
      version,
    };
  }

  /** Emits an event to the hub's listeners. */
  emit<N extends HostEventName>(name: N, payload: HostEventMap[N]): void {
    this.#emitted++;
    this.events.emit(name, payload);
  }

  /** Marks a Link connection of a user online or not (CF3). */
  setOnline(userId: string, connection: string, online: boolean): void {
    this.#flipping(userId, () => {
      let set = this.#online.get(userId);
      if (online) {
        if (!set) this.#online.set(userId, (set = new Set()));
        set.add(connection);
      } else if (set) {
        set.delete(connection);
        if (set.size === 0) this.#online.delete(userId);
      }
    });
  }

  isOnline(userId: string): boolean {
    return (this.#online.get(userId)?.size ?? 0) > 0 || this.#links.online(userId);
  }

  /** Whether `userId` is online, remembering that room `room` asks (it is told when the answer flips). */
  online(userId: string, room?: string): boolean {
    if (room && userId) {
      const before = this.#roomUser.get(room);
      if (before !== userId) {
        if (before) this.forget(room);
        this.#roomUser.set(room, userId);
        let rooms = this.#watchers.get(userId);
        if (!rooms) this.#watchers.set(userId, (rooms = new Set()));
        rooms.add(room);
      }
    }
    return this.isOnline(userId);
  }

  /** Room `room` no longer wants presence changes (its artifact closed). */
  forget(room: string): void {
    this.#awake.delete(room);
    this.#unwatchType(room);
    const userId = this.#roomUser.get(room);
    if (userId === undefined) return;
    this.#roomUser.delete(room);
    const rooms = this.#watchers.get(userId);
    rooms?.delete(room);
    if (rooms?.size === 0) this.#watchers.delete(userId);
  }

  /** Runs a change of `userId`'s connections and tells the rooms that asked when it flipped the answer. */
  #flipping(userId: string, change: () => void): void {
    const before = this.isOnline(userId);
    change();
    if (this.isOnline(userId) === before) return;
    // The Shells listening here: their owner's agent came or went (the Ask pane's words). Not counted in `emitted`
    // (the events other objects send here).
    this.events.emit('agent-changed', { userId });
    const notify = this.#options.notifyRoom;
    if (!notify) return;
    for (const room of this.#watchers.get(userId) ?? []) {
      this.#notified++;
      notify(room).catch((error: unknown) => this.#options.log?.(`hub: telling ${room} of a presence change failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  /** Room `room` has pages open whose roles a plugin decides. */
  awake(room: string): void {
    this.#awake.add(room);
    if (this.#awake.size > 100_000) this.#awake.delete(this.#awake.values().next().value!);
  }

  /** Room `room` runs an artifact of the published type `type`: it is told when that type changes. */
  watchType(room: string, type: string): void {
    const sql = this.#sql;
    if (sql) {
      sql.exec(`INSERT INTO ${TYPE_ROOMS_TABLE} (room, type) VALUES (?, ?) ON CONFLICT (room) DO UPDATE SET type = excluded.type WHERE ${TYPE_ROOMS_TABLE}.type <> excluded.type`, room, type);
      return;
    }
    if (this.#roomType.get(room) === type) return;
    this.#unwatchType(room);
    this.#roomType.set(room, type);
    let rooms = this.#typeRooms.get(type);
    if (!rooms) this.#typeRooms.set(type, (rooms = new Set()));
    rooms.add(room);
    if (this.#roomType.size > 100_000) this.#unwatchType(this.#roomType.keys().next().value!);
  }

  #unwatchType(room: string): void {
    this.#sql?.exec(`DELETE FROM ${TYPE_ROOMS_TABLE} WHERE room = ?`, room);
    const type = this.#roomType.get(room);
    if (type === undefined) return;
    this.#roomType.delete(room);
    const rooms = this.#typeRooms.get(type);
    rooms?.delete(room);
    if (rooms?.size === 0) this.#typeRooms.delete(type);
  }

  /** Tells every room running an artifact of `type` that its row changed; how many were told. One failing stops none. */
  async typeChanged(type: string): Promise<number> {
    const notify = this.#options.notifyType;
    const sql = this.#sql;
    const rooms = sql ? sql.exec<{ room: string }>(`SELECT room FROM ${TYPE_ROOMS_TABLE} WHERE type = ?`, type).toArray().map((row) => row.room) : [...(this.#typeRooms.get(type) ?? [])];
    if (!notify) return 0;
    await Promise.allSettled(
      rooms.map((room) => notify(room, type).catch((error: unknown) => this.#options.log?.(`hub: telling ${room} that ${type} changed failed: ${error instanceof Error ? error.message : String(error)}`))),
    );
    return rooms.length;
  }

  /** Asks every awake room (and every room that asked about presence) to work its pages' roles out again. */
  async refreshRooms(): Promise<number> {
    const refresh = this.#options.refreshRoom;
    if (!refresh) return 0;
    const rooms = new Set([...this.#awake, ...this.#roomUser.keys()]);
    await Promise.all(
      [...rooms].map((room) => refresh(room).catch((error: unknown) => this.#options.log?.(`hub: refreshing ${room} failed: ${error instanceof Error ? error.message : String(error)}`))),
    );
    return rooms.size;
  }

  // ---- live rooms and the refresh queue (see the module comment) ---------------------------------------------------

  #now(): number {
    return this.#options.clock?.() ?? Date.now();
  }

  /** The hub's SQLite with its tables made, or null (no storage). */
  get #sql(): HubStorage['sql'] | null {
    const storage = this.#options.storage;
    if (!storage) return null;
    if (!this.#tablesMade) {
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${LIVE_ROOMS_TABLE} (room TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${REFRESH_QUEUE_TABLE} (room TEXT PRIMARY KEY, due INTEGER NOT NULL, attempts INTEGER NOT NULL) WITHOUT ROWID`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${WEBHOOK_USERS_TABLE} (user TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${HUB_DUE_TABLE} (name TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${TYPE_ROOMS_TABLE} (room TEXT PRIMARY KEY, type TEXT NOT NULL) WITHOUT ROWID`);
      storage.sql.exec(`CREATE INDEX IF NOT EXISTS ${TYPE_ROOMS_TABLE}_type ON ${TYPE_ROOMS_TABLE} (type)`);
      this.#tablesMade = true;
    }
    return storage.sql;
  }

  /** Room `room` has an event connection open (as of `at`, ms). */
  live(room: string, at = this.#now()): void {
    const sql = this.#sql;
    if (!sql) {
      this.#liveMemory.set(room, Math.max(at, this.#liveMemory.get(room) ?? 0));
      return;
    }
    sql.exec(`INSERT INTO ${LIVE_ROOMS_TABLE} (room, at) VALUES (?, ?) ON CONFLICT (room) DO UPDATE SET at = MAX(at, excluded.at)`, room, at);
  }

  /** Room `room` had nothing open as of `at`: no longer live, unless it said it was later than that. */
  unlive(room: string, at = this.#now()): void {
    const sql = this.#sql;
    if (!sql) {
      if ((this.#liveMemory.get(room) ?? Infinity) <= at) this.#liveMemory.delete(room);
      return;
    }
    sql.exec(`DELETE FROM ${LIVE_ROOMS_TABLE} WHERE room = ? AND at <= ?`, room, at);
  }

  /** Which of `ids` are live rooms. */
  #liveAmong(ids: string[]): string[] {
    const sql = this.#sql;
    if (!sql) return ids.filter((id) => this.#liveMemory.has(id));
    const out: string[] = [];
    for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
      const chunk = ids.slice(i, i + IDS_PER_QUERY);
      const rows = sql.exec<{ room: string }>(`SELECT room FROM ${LIVE_ROOMS_TABLE} WHERE room IN (${chunk.map(() => '?').join(', ')})`, ...chunk).toArray();
      for (const row of rows) out.push(row.room);
    }
    return out;
  }

  /**
   * After an access change of many artifacts: queues a refresh of each one's room that is live, and sets the alarm
   * that makes them. How many were queued. Without storage, they are made now.
   */
  async refreshMany(ids: string[]): Promise<number> {
    const rooms = this.#liveAmong([...new Set(ids)]);
    if (rooms.length === 0) return 0;
    const sql = this.#sql;
    if (!sql) {
      await this.#refreshEach(rooms.map((room) => ({ room, due: 0, attempts: 0 })), this.#now());
      return rooms.length;
    }
    const now = this.#now();
    for (const room of rooms) sql.exec(`INSERT OR REPLACE INTO ${REFRESH_QUEUE_TABLE} (room, due, attempts) VALUES (?, ?, 0)`, room, now);
    await this.#schedule();
    return rooms.length;
  }

  /** The hub's alarm: one batch of the queue and, when due, a run of webhook delivery and one of chat wakes; then the alarm again for what is left. */
  async alarm(): Promise<void> {
    const sql = this.#sql;
    if (!sql) return;
    const now = this.#now();
    const due = sql.exec<{ room: string; due: number; attempts: number }>(`SELECT room, due, attempts FROM ${REFRESH_QUEUE_TABLE} WHERE due <= ? ORDER BY due LIMIT ?`, now, REFRESH_BATCH).toArray();
    try {
      await Promise.all([this.#refreshEach(due, now), this.#webhooksDue(now), this.#chatWakesDue(now)]);
    } finally {
      await this.#schedule();
    }
  }

  // ---- webhook delivery (see the module comment) -------------------------------------------------------------------

  /**
   * A run of webhook delivery is wanted for `userId` (`*`: everyone): kept in SQLite (with a count, so a run takes off
   * only the wants it saw) and the alarm set, or run now without storage.
   */
  #wantWebhooks(userId: string): void {
    const sql = this.#sql;
    if (!sql) {
      this.#webhookRuns = this.#webhookRuns.then(() => this.#runWebhooks(userId === '*' ? 'all' : [userId]).then(() => undefined));
      return;
    }
    sql.exec(`INSERT INTO ${WEBHOOK_USERS_TABLE} (user, n) VALUES (?, 1) ON CONFLICT (user) DO UPDATE SET n = n + 1`, userId);
    this.#webhooksAt(this.#now());
    this.#schedule().catch((error: unknown) => this.#options.log?.(`hub: setting the alarm failed: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** Webhook delivery is wanted at `at` (ms), unless it already is earlier. */
  #webhooksAt(at: number): void {
    this.#sql?.exec(`INSERT INTO ${HUB_DUE_TABLE} (name, at) VALUES ('webhooks', ?) ON CONFLICT (name) DO UPDATE SET at = MIN(at, excluded.at)`, at);
  }

  /**
   * The alarm's part: when webhook delivery is due, one run for the users wanted. Before the run the due time moves to
   * a fallback ({@link WEBHOOK_LEASE_MS} on: a hub evicted or an alarm killed mid-run runs again then) and the wants
   * stay; after it, the wants it saw go, and the due time is the next delivery's, or earlier when wanted meanwhile. A
   * failed run keeps the wants and tries again after {@link WEBHOOK_RUN_RETRY_MS}.
   */
  async #webhooksDue(now: number): Promise<void> {
    const sql = this.#sql;
    if (!sql || !this.#webhooks) return;
    const at = sql.exec<{ at: number }>(`SELECT at FROM ${HUB_DUE_TABLE} WHERE name = 'webhooks'`).toArray()[0]?.at;
    if (at === undefined || Number(at) > now) return;
    const fallback = now + WEBHOOK_LEASE_MS;
    sql.exec(`UPDATE ${HUB_DUE_TABLE} SET at = ? WHERE name = 'webhooks'`, fallback);
    const seen = sql.exec<{ user: string; n: number }>(`SELECT user, n FROM ${WEBHOOK_USERS_TABLE}`).toArray();
    const users = seen.map((row) => row.user);
    const next = await this.#runWebhooks(users.includes('*') ? 'all' : users);
    if (next.ok) for (const row of seen) sql.exec(`DELETE FROM ${WEBHOOK_USERS_TABLE} WHERE user = ? AND n = ?`, row.user, row.n);
    // Wanted again during the run: that time (now) stays; else the next delivery's, or none.
    const current = sql.exec<{ at: number }>(`SELECT at FROM ${HUB_DUE_TABLE} WHERE name = 'webhooks'`).toArray()[0]?.at;
    if (current !== undefined && Number(current) !== fallback) {
      if (next.at !== null) this.#webhooksAt(next.at);
    } else if (next.at === null) sql.exec(`DELETE FROM ${HUB_DUE_TABLE} WHERE name = 'webhooks'`);
    else sql.exec(`INSERT INTO ${HUB_DUE_TABLE} (name, at) VALUES ('webhooks', ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at`, next.at);
  }

  /** One run of webhook delivery (at most {@link WEBHOOK_POSTS_PER_ALARM} POSTs): whether it ran, and when the next is wanted (ms), or null. */
  async #runWebhooks(users: readonly string[] | 'all'): Promise<{ ok: boolean; at: number | null }> {
    try {
      const run = await (await this.#webhooks!).run(users, { maxPosts: WEBHOOK_POSTS_PER_ALARM });
      if (!this.#sql && run.more) this.#wantWebhooks('*');
      return { ok: true, at: run.more ? this.#now() : run.next };
    } catch (error) {
      this.#options.log?.(`hub: webhook delivery failed: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, at: this.#now() + WEBHOOK_RUN_RETRY_MS };
    }
  }

  // ---- chat wakes (see the module comment) -------------------------------------------------------------------------

  /** A run of chat wakes is wanted now: kept in SQLite and the alarm set, or run now without storage. */
  #wantChatWakes(): void {
    const sql = this.#sql;
    if (!sql) {
      this.#chatWakeRuns = this.#chatWakeRuns.then(() => this.#runChatWakes().then(() => undefined));
      return;
    }
    sql.exec(`INSERT INTO ${HUB_DUE_TABLE} (name, at) VALUES ('chat-wakes', ?) ON CONFLICT (name) DO UPDATE SET at = MIN(at, excluded.at)`, this.#now());
    this.#schedule().catch((error: unknown) => this.#options.log?.(`hub: setting the alarm failed: ${error instanceof Error ? error.message : String(error)}`));
  }

  /**
   * The alarm's part: when chat wakes are due, one run. Before it the due time moves to a fallback (a hub evicted
   * mid-run runs again then); after it, the due time is the next wake's, or the earlier one asked for meanwhile.
   */
  async #chatWakesDue(now: number): Promise<void> {
    const sql = this.#sql;
    if (!sql || !this.#chatWakes) return;
    const read = (): number | undefined => sql.exec<{ at: number }>(`SELECT at FROM ${HUB_DUE_TABLE} WHERE name = 'chat-wakes'`).toArray()[0]?.at;
    const at = read();
    if (at === undefined || Number(at) > now) return;
    const fallback = now + CHAT_WAKE_LEASE_MS;
    sql.exec(`UPDATE ${HUB_DUE_TABLE} SET at = ? WHERE name = 'chat-wakes'`, fallback);
    const next = await this.#runChatWakes();
    const current = read();
    if (current !== undefined && Number(current) !== fallback) {
      // Wanted again meanwhile: that earlier time stays.
      if (next !== null && next < Number(current)) sql.exec(`UPDATE ${HUB_DUE_TABLE} SET at = ? WHERE name = 'chat-wakes'`, next);
    } else if (next === null) sql.exec(`DELETE FROM ${HUB_DUE_TABLE} WHERE name = 'chat-wakes'`);
    else sql.exec(`INSERT INTO ${HUB_DUE_TABLE} (name, at) VALUES ('chat-wakes', ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at`, next);
  }

  /** One run of chat wakes (at most {@link CHAT_WAKE_POSTS_PER_ALARM} POSTs): when the next is wanted (ms), or null. */
  async #runChatWakes(): Promise<number | null> {
    try {
      const run = await (await this.#chatWakes!).run({ maxPosts: CHAT_WAKE_POSTS_PER_ALARM });
      if (!this.#sql && run.more) this.#wantChatWakes();
      return run.more ? this.#now() : run.next;
    } catch (error) {
      this.#options.log?.(`hub: chat wakes failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.#now() + CHAT_WAKE_RUN_RETRY_MS;
    }
  }

  /** Settles once the runs of chat wakes made without storage are done (tests). */
  async chatWakesIdle(): Promise<void> {
    for (let runs = this.#chatWakeRuns; ; runs = this.#chatWakeRuns) {
      await runs;
      if (runs === this.#chatWakeRuns) return;
    }
  }

  /**
   * The hourly sweep (the cron): expired subscriptions removed, then a run for everyone; and, while the site wakes
   * agents, old finished wakes removed and a run asked for. Nothing while both are off.
   */
  async sweepWebhooks(): Promise<number> {
    if (this.#chatWakes) {
      await (await this.#chatWakes).purge();
      this.#wantChatWakes();
    }
    if (!this.#webhooks) return 0;
    const expired = await (await this.#webhooks).purgeExpired();
    this.#wantWebhooks('*');
    return expired;
  }

  /** Settles once the runs of webhook delivery made without storage are done, those they asked for included (tests). */
  async webhooksIdle(): Promise<void> {
    for (let runs = this.#webhookRuns; ; runs = this.#webhookRuns) {
      await runs;
      if (runs === this.#webhookRuns) return;
    }
  }

  /** Refreshes queued rooms, a few at a time: each one made is taken off the queue; one that failed waits for its retry. */
  async #refreshEach(rows: Array<{ room: string; due: number; attempts: number }>, started: number): Promise<void> {
    const refresh = this.#options.refreshRoom;
    const sql = this.#sql;
    const log = this.#options.log ?? ((line: string) => console.log(line));
    let next = 0;
    const work = async (): Promise<void> => {
      for (let row = rows[next++]; row !== undefined; row = rows[next++]) {
        try {
          const answer = refresh ? ((await this.#timed(refresh(row.room), row.room)) as { connections?: unknown } | undefined) : undefined;
          // A newer change queued it again meanwhile: that one stays.
          sql?.exec(`DELETE FROM ${REFRESH_QUEUE_TABLE} WHERE room = ? AND due = ?`, row.room, row.due);
          if (answer && answer.connections === 0) this.unlive(row.room, started);
        } catch (error) {
          const attempts = row.attempts + 1;
          const message = error instanceof Error ? error.message : String(error);
          if (!sql || attempts > REFRESH_RETRY_MS.length) {
            sql?.exec(`DELETE FROM ${REFRESH_QUEUE_TABLE} WHERE room = ? AND due = ?`, row.room, row.due);
            log(`hub: refreshing ${row.room} failed${sql ? ` ${attempts} times; the room's own check takes over` : ''}: ${message}`);
          } else {
            sql.exec(`UPDATE ${REFRESH_QUEUE_TABLE} SET due = ?, attempts = ? WHERE room = ? AND due = ?`, this.#now() + REFRESH_RETRY_MS[attempts - 1]!, attempts, row.room, row.due);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(REFRESH_AT_ONCE, rows.length) }, work));
  }

  /** `call`, or a failure once {@link REFRESH_TIMEOUT_MS} has passed without an answer. */
  async #timed<T>(call: Promise<T>, room: string): Promise<T> {
    const ms = this.#options.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the room ${room} did not answer within ${ms} ms`)), ms);
    });
    try {
      return await Promise.race([call, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sets the alarm for what is next due, the queue's refresh, webhook delivery or chat wakes (now, when one is due), unless one is set earlier. */
  async #schedule(): Promise<void> {
    const storage = this.#options.storage;
    const sql = this.#sql;
    if (!storage || !sql) return;
    const next = sql
      .exec<{ due: number | null }>(`SELECT MIN(due) AS due FROM (SELECT MIN(due) AS due FROM ${REFRESH_QUEUE_TABLE} UNION ALL SELECT at AS due FROM ${HUB_DUE_TABLE} WHERE name IN ('webhooks', 'chat-wakes'))`)
      .toArray()[0]?.due;
    if (next === null || next === undefined) return;
    const at = Math.max(Number(next), this.#now());
    const current = await storage.getAlarm();
    if (current === null || current > at) await storage.setAlarm(at);
  }

  /** Settles once the outbox feed listens (tests). */
  feedReady(): Promise<void> {
    return this.#feed;
  }

  stats(): HubStats {
    const listeners = {} as Record<HostEventName, number>;
    for (const name of EVENT_NAMES) listeners[name as HostEventName] = this.events.listenerCount(name as HostEventName);
    return {
      streams: this.#streams,
      listeners,
      online: this.#online.size,
      links: this.#linkStreams,
      emitted: this.#emitted,
      watchingRooms: this.#roomUser.size,
      notified: this.#notified,
      awakeRooms: this.#awake.size,
      typeRooms: this.#sql ? Number(this.#sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${TYPE_ROOMS_TABLE}`).toArray()[0]?.n ?? 0) : this.#roomType.size,
      liveRooms: this.#sql ? Number(this.#sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${LIVE_ROOMS_TABLE}`).toArray()[0]?.n ?? 0) : this.#liveMemory.size,
      queuedRefreshes: this.#sql ? Number(this.#sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${REFRESH_QUEUE_TABLE}`).toArray()[0]?.n ?? 0) : 0,
      webhooksDue: ((at) => (at === undefined ? null : Number(at)))(this.#sql?.exec<{ at: number }>(`SELECT at FROM ${HUB_DUE_TABLE} WHERE name = 'webhooks'`).toArray()[0]?.at),
      chatWakesDue: ((at) => (at === undefined ? null : Number(at)))(this.#sql?.exec<{ at: number }>(`SELECT at FROM ${HUB_DUE_TABLE} WHERE name = 'chat-wakes'`).toArray()[0]?.at),
    };
  }

  /** The hub's `fetch`: its calls (with {@link HUB_CALL_HEADER}) and the Library stream. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get(HUB_CALL_HEADER) === '1') {
      try {
        return await this.#call(request, url);
      } catch (error) {
        return errorResponse(error, this.#options.log);
      }
    }
    if ((url.pathname === EVENTS_PATH || url.pathname === LINK_EVENTS_PATH) && request.method === 'GET') return this.#stream(request);
    if (url.pathname === MCP_PATH && request.method === 'POST' && this.#mcpStreams) return this.#stream(request);
    return Response.json({ code: 'not_found', message: `No hub route ${url.pathname}.` }, { status: 404 });
  }

  async #call(request: Request, url: URL): Promise<Response> {
    switch (url.pathname) {
      case '/emit': {
        // One event, or several in order (`events`: what one request of the Worker emitted).
        const body = (await request.json()) as { name?: string; payload?: unknown; events?: Array<{ name: string; payload: unknown }> };
        const events = Array.isArray(body.events) ? body.events : [{ name: String(body.name), payload: body.payload }];
        const unknown = events.find((event) => !EVENT_NAMES.has(event.name));
        if (unknown) return Response.json({ code: 'invalid_argument', message: `No event ${unknown.name}.` }, { status: 400 });
        await this.#feed;
        for (const event of events) this.emit(event.name as HostEventName, event.payload as HostEventMap[HostEventName]);
        return Response.json({ ok: true });
      }
      case '/presence': {
        if (request.method === 'POST') {
          const body = (await request.json()) as { userId: string; connection: string; online: boolean };
          this.setOnline(body.userId, body.connection, body.online === true);
          return Response.json({ ok: true });
        }
        return Response.json({ online: this.online(url.searchParams.get('user') ?? '', url.searchParams.get('room') ?? undefined) });
      }
      case '/presence/forget': {
        const body = (await request.json()) as { room?: unknown; at?: unknown };
        if (typeof body.room === 'string') {
          this.forget(body.room);
          this.unlive(body.room, typeof body.at === 'number' ? body.at : this.#now());
        }
        return Response.json({ ok: true });
      }
      case '/rooms/live': {
        const body = (await request.json()) as { room?: unknown; at?: unknown };
        if (typeof body.room === 'string') this.live(body.room, typeof body.at === 'number' ? body.at : this.#now());
        return Response.json({ ok: true });
      }
      case '/rooms/refresh-many': {
        const body = (await request.json()) as { ids?: unknown };
        const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : [];
        return Response.json({ queued: await this.refreshMany(ids) });
      }
      case '/rooms/awake': {
        const body = (await request.json()) as { room?: unknown };
        if (typeof body.room === 'string') this.awake(body.room);
        return Response.json({ ok: true });
      }
      case '/rooms/refresh':
        return Response.json({ rooms: await this.refreshRooms() });
      case '/types/watch': {
        const body = (await request.json()) as { room?: unknown; type?: unknown };
        if (typeof body.room === 'string' && typeof body.type === 'string') this.watchType(body.room, body.type);
        return Response.json({ ok: true });
      }
      case '/types/changed': {
        const body = (await request.json()) as { type?: unknown };
        return Response.json({ rooms: typeof body.type === 'string' ? await this.typeChanged(body.type) : 0 });
      }
      case '/webhooks/sweep':
        return Response.json({ expired: await this.sweepWebhooks() });
      case '/stats':
        return Response.json(this.stats());
      default:
        return Response.json({ code: 'not_found', message: `No hub call ${url.pathname}.` }, { status: 404 });
    }
  }

  /**
   * The Library's, the Link's or an MCP connection's stream: the core's route, with a heartbeat that notices a client
   * that left. An answer that is not a stream (a refusal) goes back as it is.
   */
  async #stream(request: Request): Promise<Response> {
    const catalog = await this.#options.catalog();
    const access = await this.#access;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, request.signal]);
    const inner = new Request(request, { signal });
    const ctx: EventStreamCtx = {
      config: this.#options.config,
      catalog,
      now: this.#options.now ?? (() => new Date()),
      log: this.#options.log ?? ((line) => console.log(line)),
      events: this.events,
      access,
    };
    const response = await this.#router.handle(inner, ctx);
    if (!response.ok || !response.body || !(response.headers.get('content-type') ?? '').startsWith('text/event-stream')) return response;
    this.#streams++;
    const heartbeatMs = this.#options.heartbeatMs ?? STREAM_HEARTBEAT_MS;
    const reader = response.body.getReader();
    const ping = new TextEncoder().encode(': ping\n\n');
    let timer: ReturnType<typeof setInterval> | null = null;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      this.#streams--;
      if (timer) clearInterval(timer);
      request.signal.removeEventListener('abort', left);
      abort.abort();
      reader.cancel().catch(() => undefined);
    };
    // The client left: the core's stream ends, and so this one. Listening here also holds `request` for as long as the
    // stream lives. Under Node a Request made from another follows its signal through a weak reference (undici), so
    // one that nothing holds may be collected, and the client's abort never reaches the core's route: its heartbeat
    // and this one would keep the process alive for good (#321).
    const left = (): void => abort.abort();
    request.signal.addEventListener('abort', left, { once: true });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let last = Date.now();
        const send = (chunk: Uint8Array): void => {
          try {
            controller.enqueue(chunk);
            last = Date.now();
          } catch {
            end();
          }
        };
        timer = setInterval(() => {
          if (Date.now() - last >= heartbeatMs / 2) send(ping);
        }, heartbeatMs);
        void (async () => {
          try {
            for (;;) {
              const step = await reader.read();
              if (step.done) break;
              send(step.value);
            }
          } catch {
            /* ended */
          }
          const wasEnded = ended;
          end();
          if (!wasEnded) {
            try {
              controller.close();
            } catch {
              /* already */
            }
          }
        })();
      },
      cancel() {
        end();
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  }
}

/** The hub as the Worker and the objects call it. */
export class HubClient implements HubLink {
  readonly #stub: () => FetchStub;

  /**
   * `stub` makes the hub's stub. A Worker makes one per call: a stub made while answering one request cannot be used
   * while answering another ("Cannot perform I/O on behalf of a different request").
   */
  constructor(stub: () => FetchStub) {
    this.#stub = stub;
  }

  async #call(path: string, init: { method?: string; json?: unknown } = {}): Promise<Response> {
    const headers = new Headers({ [HUB_CALL_HEADER]: '1' });
    if (init.json !== undefined) headers.set('content-type', 'application/json');
    const response = await this.#stub().fetch(
      new Request(new URL(path, BASE), { method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'), headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) }),
    );
    if (!response.ok) throw new Error(`The hub answered HTTP ${response.status} to ${path}.`);
    return response;
  }

  async emit<N extends HostEventName>(name: N, payload: HostEventMap[N]): Promise<void> {
    await (await this.#call('emit', { json: { name, payload } })).body?.cancel();
  }

  /** Several events in one call, in order. */
  async emitMany(events: Array<{ name: HostEventName; payload: unknown }>): Promise<void> {
    await (await this.#call('emit', { json: { events } })).body?.cancel();
  }

  async online(userId: string, room?: string): Promise<boolean> {
    const url = `presence?user=${encodeURIComponent(userId)}${room ? `&room=${encodeURIComponent(room)}` : ''}`;
    return ((await (await this.#call(url)).json()) as { online: boolean }).online === true;
  }

  async forget(room: string): Promise<void> {
    await (await this.#call('presence/forget', { json: { room, at: Date.now() } })).body?.cancel();
  }

  /** Room `room` has an event connection open (counted among the live rooms until it forgets). */
  async live(room: string): Promise<void> {
    await (await this.#call('rooms/live', { json: { room, at: Date.now() } })).body?.cancel();
  }

  /** Queues a refresh of every live room among `ids` (the hub's alarm makes them); how many were queued. */
  async refreshMany(ids: string[]): Promise<number> {
    return ((await (await this.#call('rooms/refresh-many', { json: { ids } })).json()) as { queued: number }).queued;
  }

  async awake(room: string): Promise<void> {
    await (await this.#call('rooms/awake', { json: { room } })).body?.cancel();
  }

  /** Room `room` runs an artifact of the published type `type` (told of its changes until it forgets). */
  async watchType(room: string, type: string): Promise<void> {
    await (await this.#call('types/watch', { json: { room, type } })).body?.cancel();
  }

  /** A published type's row changed: the rooms running it are told. */
  async typeChanged(type: string): Promise<void> {
    await (await this.#call('types/changed', { json: { type } })).body?.cancel();
  }

  /** Asks every awake room to drop the pages whose role moved (a plugin forgot every role). */
  async refreshRooms(): Promise<void> {
    await (await this.#call('rooms/refresh', { method: 'POST' })).body?.cancel();
  }

  /** Marks a Link connection online or not (CF3). */
  async setOnline(userId: string, connection: string, online: boolean): Promise<void> {
    await (await this.#call('presence', { json: { userId, connection, online } })).body?.cancel();
  }

  /** The hourly sweep of webhook delivery (expired subscriptions removed, a run for everyone); how many expired. */
  async sweepWebhooks(): Promise<number> {
    return ((await (await this.#call('webhooks/sweep', { method: 'POST' })).json()) as { expired: number }).expired;
  }

  async stats(): Promise<HubStats> {
    return (await (await this.#call('stats')).json()) as HubStats;
  }

  /**
   * Forwards a browser's Library stream request (its cookies), a daemon's Link stream or an MCP client's event stream
   * (their Bearer token) to the hub.
   */
  stream(request: Request): Promise<Response> {
    const headers = new Headers(request.headers);
    headers.delete(HUB_CALL_HEADER);
    return this.#stub().fetch(new Request(request, { headers }));
  }
}

/**
 * The Worker's `HostEvents`: an event emitted while answering a request goes to the hub too (after the answer, through
 * `waitUntil`). The events emitted in the same turn go in one call (a change to many artifacts emits one per artifact:
 * one call, not hundreds). The Worker has no listeners of its own.
 */
export class ForwardingEvents extends HostEvents {
  readonly #hub: HubLink & { emitMany?(events: Array<{ name: HostEventName; payload: unknown }>): Promise<void> };
  readonly #later: (promise: Promise<unknown>) => void;
  #pending: Array<{ name: HostEventName; payload: unknown }> | null = null;

  constructor(hub: HubLink & { emitMany?(events: Array<{ name: HostEventName; payload: unknown }>): Promise<void> }, later: (promise: Promise<unknown>) => void, log: (line: string) => void) {
    super({ onError: (error, name) => log(`event ${name}: ${error instanceof Error ? error.message : String(error)}`) });
    this.#hub = hub;
    this.#later = later;
  }

  override emit<N extends HostEventName>(name: N, payload: HostEventMap[N]): void {
    super.emit(name, payload);
    const hub = this.#hub;
    if (!hub.emitMany) {
      this.#later(hub.emit(name, payload).catch(() => undefined));
      return;
    }
    if (this.#pending) {
      this.#pending.push({ name, payload });
      return;
    }
    const batch = (this.#pending = [{ name, payload }]);
    this.#later(
      Promise.resolve()
        .then(() => {
          this.#pending = null;
          return batch.length === 1 ? hub.emit(batch[0]!.name, batch[0]!.payload as never) : hub.emitMany!(batch);
        })
        .catch(() => undefined),
    );
  }
}
