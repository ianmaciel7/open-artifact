/**
 * The product Worker: the entry `deploy/cloudflare` bundles (`dist/site/worker.js`). `src/dev-worker.ts` stays the
 * foundation tests' Worker.
 *
 * - The default export's `fetch` is `site.ts` (one {@link Site} per isolate); `scheduled` is its hourly upkeep.
 * - {@link ArtifactObject} (binding `ROOMS`): one artifact's room, with the product {@link RoomHost} over D1, and the
 *   Worker's calls (`room-calls.ts`).
 * - {@link SiteHubObject} (binding `HUB`, one instance named `hub`): the site's events, the Library, Link and MCP event
 *   streams and the presence registry (`hub.ts`).
 *
 * `open-artifacts:build` is made by the build: the version, the type table and skills from `artifact-types/*`, and the
 * Shell's and home page's templates. `open-artifacts:plugins` is `deploy/cloudflare/plugins.mjs` (or the file
 * `OA_PLUGINS_MODULE` names when building): the plugin modules `OA_PLUGINS` may use, started in the Worker and in each
 * object (`plugins.ts`).
 */

import BUILD from 'open-artifacts:build';
import PLUGINS from 'open-artifacts:plugins';
import { Catalog, parseMcpConfig, type HostConfig, type McpConfig, type Plugins } from '@openartifactsai/host';
import type { ExecutionContext, ProductEnv } from './bindings.ts';
import { parseCloudflareConfig, parseRoomTimings, stringVars } from './config.ts';
import { d1Driver, ensureMigrated, type D1Driver } from './d1.ts';
import { HubClient, SiteHub, type HubStorage } from './hub.ts';
import { handleRoomCall, isRoomCall, RoomClient } from './room-calls.ts';
import { createProductRoomHost, type ProductRoomHost } from './room-host.ts';
import { ArtifactRoom, type RoomState } from './room.ts';
import { Site } from './site.ts';
import { startCloudflarePlugins } from './plugins.ts';
import { bundledFrameTypes, sitePagesOf } from './frames.ts';
import { catalogFrameTypes, withCatalogTypes } from './site-types.ts';

/** Most an uploaded archive may unpack to in an object (the whole folder), bytes. (Not exported: an entry module exports only handlers.) */
const ROOM_IMPORT_MAX_BYTES = 256 * 1024 * 1024;
/** Most files an uploaded archive may hold. */
const ROOM_IMPORT_MAX_FILES = 20_000;

let site: Site | null = null;

function configOrError(env: ProductEnv): { config: HostConfig } | { error: Error } {
  try {
    return { config: parseCloudflareConfig(env) };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}

function misconfigured(error: Error): Response {
  return new Response(`Open Artifacts is not configured: ${error.message}\n`, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

/** One artifact's object. */
export class ArtifactObject {
  readonly #env: ProductEnv;
  readonly #driver: D1Driver;
  readonly #room: ArtifactRoom | null = null;
  readonly #host: ProductRoomHost | null = null;
  readonly #error: Error | null = null;

  constructor(state: RoomState, env: ProductEnv) {
    this.#env = env;
    this.#driver = d1Driver(env.DB);
    const parsed = configOrError(env);
    if ('error' in parsed) {
      this.#error = parsed.error;
      return;
    }
    const catalog = new Catalog(this.#driver, { signingKeys: parsed.config.signingKeys });
    const hub = new HubClient(() => env.HUB.get(env.HUB.idFromName('hub')));
    let room: ArtifactRoom | null = null;
    const vars = stringVars(env);
    let host: ProductRoomHost | null = null;
    let plugins: Plugins | undefined;
    try {
      plugins = startCloudflarePlugins({
        vars,
        modules: PLUGINS,
        ...(BUILD.pluginsModule ? { modulesFile: BUILD.pluginsModule } : {}),
        catalog,
        config: parsed.config,
        version: BUILD.version,
        log: (line) => console.log(line),
        forgetHere: (id) => {
          if (id) host?.invalidate(id);
          else host?.access.invalidate();
        },
        refresh: async (id) => {
          if (id) await new RoomClient(env.ROOMS.get(env.ROOMS.idFromName(id)), id).refresh();
          else await hub.refreshRooms();
        },
      }).active;
    } catch (error) {
      this.#error = error instanceof Error ? error : new Error(String(error));
      return;
    }
    // Page artifacts, unless one origin serves both (the build's `page` type; its browser files from static assets),
    // and the types published to the site (their files copied from D1 into this object's SQLite: `site-types.ts`).
    const pages = sitePagesOf(parsed.config, vars, BUILD.frames);
    const frameTypes = pages
      ? withCatalogTypes(bundledFrameTypes(pages.build, (request) => env.ASSETS.fetch(request)), catalogFrameTypes({ driver: this.#driver, storage: state.storage, log: (line) => console.log(line) }))
      : null;
    host = createProductRoomHost({
      config: parsed.config,
      catalog,
      hub,
      rootOf: (id) => room!.rootOf(id),
      ...(plugins ? { plugins } : {}),
      ...(pages && frameTypes ? { pages: { types: frameTypes, network: pages.network } } : {}),
    });
    this.#host = host;
    room = new ArtifactRoom(state, env, { host: this.#host.host, ...parseRoomTimings(vars), trackTimers: vars.OA_DEBUG_STATS === '1' });
    this.#room = room;
  }

  async fetch(request: Request): Promise<Response> {
    if (this.#error || !this.#room || !this.#host) return misconfigured(this.#error ?? new Error('no room'));
    await ensureMigrated(this.#driver, this.#env.DB);
    if (isRoomCall(request)) {
      const host = this.#host;
      return handleRoomCall(this.#room, {
        refresh: (room, id) => host.refresh(room, id),
        sourceRoom: (id) => new RoomClient(this.#env.ROOMS.get(this.#env.ROOMS.idFromName(id)), id),
        limits: { maxBytes: ROOM_IMPORT_MAX_BYTES, maxFiles: ROOM_IMPORT_MAX_FILES },
        extraStats: () => ({ d1: this.#driver.counters() }),
      }, request);
    }
    return this.#room.fetch(request);
  }

  // The WebSocket Hibernation API's handlers: the room's page sockets (`sockets.ts`). A message or close may be the
  // first thing a new instance hears (the object was evicted): the room resumes its sockets before it is handled.
  async webSocketMessage(ws: unknown, message: string | ArrayBuffer): Promise<void> {
    if (!this.#room) return;
    await ensureMigrated(this.#driver, this.#env.DB);
    await this.#room.webSocketMessage(ws, message);
  }

  async webSocketClose(ws: unknown): Promise<void> {
    if (!this.#room) return;
    await ensureMigrated(this.#driver, this.#env.DB);
    await this.#room.webSocketClose(ws);
  }

  async webSocketError(ws: unknown): Promise<void> {
    await this.webSocketClose(ws);
  }
}

/** The site hub. */
export class SiteHubObject {
  readonly #hub: SiteHub | null = null;
  readonly #error: Error | null = null;

  constructor(state: { storage: HubStorage }, env: ProductEnv) {
    const parsed = configOrError(env);
    if ('error' in parsed) {
      this.#error = parsed.error;
      return;
    }
    const driver = d1Driver(env.DB);
    const catalog = new Catalog(driver, { signingKeys: parsed.config.signingKeys });
    // Remote MCP's settings, for its event streams and webhook delivery; settings it refuses leave the hub without them (the Worker's `/mcp`
    // answers with the error).
    let mcp: McpConfig | undefined;
    try {
      mcp = parseMcpConfig(stringVars(env), parsed.config);
    } catch {
      mcp = undefined;
    }
    this.#hub = new SiteHub({
      config: parsed.config,
      ...(mcp ? { mcp } : {}),
      catalog: async () => {
        await ensureMigrated(driver, env.DB);
        return catalog;
      },
      // Only rooms that asked about the user and have not closed their artifact since (see `hub.ts`).
      notifyRoom: (id) => new RoomClient(env.ROOMS.get(env.ROOMS.idFromName(id)), id).agentChanged(),
      // A plugin forgot every role: the awake rooms work their pages' roles out again.
      refreshRoom: (id) => new RoomClient(env.ROOMS.get(env.ROOMS.idFromName(id)), id).refresh(),
      // A published type changed: the rooms that run an artifact of it move to what its row says now.
      notifyType: (id, type) => new RoomClient(env.ROOMS.get(env.ROOMS.idFromName(id)), id).typeChanged(type),
      // The live rooms, the refresh queue and webhook delivery's due time, worked by the alarm below.
      storage: state.storage,
    });
  }

  /** The hub's alarm: the refresh queue and MCP webhook delivery (`hub.ts`). */
  async alarm(): Promise<void> {
    await this.#hub?.alarm();
  }

  fetch(request: Request): Promise<Response> {
    if (!this.#hub) return Promise.resolve(misconfigured(this.#error ?? new Error('no hub')));
    return this.#hub.fetch(request);
  }
}

export default {
  fetch(request: Request, env: ProductEnv, ctx: ExecutionContext): Promise<Response> {
    site ??= new Site(env, BUILD, { pluginModules: PLUGINS });
    return site.fetch(request, ctx);
  },
  async scheduled(_event: unknown, env: ProductEnv, ctx: ExecutionContext): Promise<void> {
    site ??= new Site(env, BUILD, { pluginModules: PLUGINS });
    ctx.waitUntil(site.scheduled());
  },
};
