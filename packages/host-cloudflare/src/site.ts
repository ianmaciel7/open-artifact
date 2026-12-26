/**
 * The product Worker's logic (the entry is `worker.ts`; this is what the tests drive): one {@link Site} per isolate.
 *
 * Routing, by Host:
 *
 * - `GET|HEAD /__open-artifacts/health` on any host: the health check (once the catalog answers a query).
 * - A content host (`<label>.content…`): the artifact's object (`ROOMS.idFromName(id)`), with the artifact named in
 *   `ARTIFACT_HEADER`. No cookie goes in and none comes out (decision 6). An id the catalog does not know is answered
 *   404 here, so a made-up host name creates no object.
 * - A page host (`<label>--<opaque>.content…`, a page artifact's page): the artifact's object too, as a content host
 *   (no cookie either way), which checks the opaque part against the live role. Only while the site runs pages
 *   ({@link Site.pages}); otherwise refused as a stray name.
 * - The app origin's own host (exactly, `hostKindOf`): the core's `createAppHandler` over {@link AppServices} built
 *   from the room and the hub. The Library stream is forwarded to the hub (`hub.ts`).
 * - Any other host (a wildcard route sends every name of the zone here, `login.example.com` too; a `workers.dev` name
 *   that is not the app origin's): 421, plain text, no cookie, in every mode.
 *
 * The platform serves `/_open-artifacts/**` from static assets before the Worker runs (the editors, the Shell's and home
 * page's files, `support.js`). What still reaches the Worker under it: a file the assets do not have (404, as on
 * Node), and the two page templates (`run_worker_first`), which are answered 404 here because the pages are served
 * with their boot at `/` and `/a/<id>`.
 *
 * The Worker's own calls carry `ROOM_CALL_HEADER`/`HUB_CALL_HEADER`; both are stripped from every browser request.
 *
 * Uploaded archives are capped at {@link CLOUDFLARE_IMPORT_MAX_BYTES} (32 MiB), under the core's 100 MiB: the zip is
 * held whole in the Worker and again in the object, inside 128 MB isolates.
 *
 * Agents: the Link API and remote MCP (`agents.ts`) are mounted here; the Link's event stream is the hub's.
 *
 * Published types (while the site runs pages, never under `OA_CONTENT_SAME_SITE`): the core's site type routes and the
 * type page (`siteTypeRoutes`: `/t/<id>`, `types`, `type`, `types.update`, `types.unpublish`) over
 * {@link Site.siteTypes}, which the home page's Types tab and the site's MCP read too. The package route
 * (`types.package`) is this host's, registered first: the same rules and headers, streamed from D1 instead of put
 * together whole, and `HEAD` from the head row (`site-types.ts`).
 * {@link SiteServices} lets a test add routes or a handler asked first.
 */

import { SHELL_PARAMS, SITE_TYPE_ROUTES, adoptLegacyFetchPath, siteTypePagePath, withLegacyMarker, type DaemonHealth } from '@openartifactsai/protocol';
import {
  AccessCache,
  authRoutes,
  Catalog,
  ConfigError,
  PluginConfigError,
  contentOriginOf,
  connectedAppRoutes,
  artifactChatRoutes,
  accountConversationRoutes,
  adminPluginRoutes,
  createAppHandler,
  guardAppOrigin,
  hostKindOf,
  wrongHostResponse,
  errorResponse,
  isMcpPath,
  isPotentiallyTrustworthyOrigin,
  httpError,
  libraryRoutes,
  linkRoutes,
  pageRoutes,
  pageTokenClaims,
  parseMcpConfig,
  parseTrashDays,
  purgeExpiredTrash,
  Router,
  shareRoutes,
  folderRoutes,
  folderRequestsRoutes,
  taskRoutes,
  folderShareRoutes,
  folderPageRoutes,
  signPageToken,
  json,
  emitEvent,
  artifactRef,
  purgeExpiredPluginKv,
  publisherNameFor,
  seeSiteType,
  siteTypeApiPath,
  siteTypeRoutes,
  type Plugins,
  type AppCtx,
  type AppServices,
  type ArtifactRow,
  type Handler,
  type HostConfig,
  type ProviderDeps,
} from '@openartifactsai/host';
import type { ExecutionContext, ProductEnv } from './bindings.ts';
import { parseCloudflareConfig, isLocalHostName, stringVars } from './config.ts';
import { d1Driver, ensureMigrated, type D1Counters, type D1Driver } from './d1.ts';
import { cappedRequest, cloudflareLinkRoutes, mcpDispatch, mcpTypesOf } from './agents.ts';
import { adminRoutes } from './admin.ts';
import { EVENTS_PATH, ForwardingEvents, HUB_CALL_HEADER, HubClient } from './hub.ts';
import { ROOM_CALL_HEADER, RoomClient } from './room-calls.ts';
import { ARTIFACT_HEADER } from './room.ts';
import { startCloudflarePlugins, type PluginModules } from './plugins.ts';
import { PAGE_TITLE, PAGE_TYPE, sitePagesOf, type FrameBuild, type PageNetwork } from './frames.ts';
import { cloudflareSiteTypeServices, packageDownload, packageHead, packageStream, siteTypeRow, siteTypeRows, type SiteTypeRow } from './site-types.ts';
import type { SiteTypeServices } from '@openartifactsai/host';

/** The health check's path (as the Node host). */
export const HEALTH_PATH = '/__open-artifacts/health';
/** Costs of this isolate, the hub and one artifact's object (`?id=`), with `OA_DEBUG_STATS=1` on a localhost app origin. */
export const STATS_PATH = '/__open-artifacts/stats';
/** How long `refreshAccessMany` waits before it asks the hub again after a failure, ms. */
export const REFRESH_AGAIN_MS = 1_000;
/** The largest uploaded archive the Cloudflare host takes, bytes (see the module comment). */
export const CLOUDFLARE_IMPORT_MAX_BYTES = 32 * 1024 * 1024;
/** The Library's import route. */
export const IMPORT_PATH = '/api/open-artifacts.artifacts.import';
/** How long an artifact id found in the catalog is remembered by an isolate (for content-host routing), ms. */
const KNOWN_MS = 60_000;
/** How long an isolate keeps a published type's row (the Library's type title, the site's MCP), ms. */
const TYPE_ROW_MS = 5_000;

/** A type the build found (`artifact-types/*`): its id and the title the Library shows, plus its manifest for CF3. */
export interface TypeEntry {
  id: string;
  title: string;
  /** The manifest's own fields and skill text (remote MCP, CF3). */
  manifest?: Record<string, unknown>;
  skill?: string | null;
  /** Its reference files, `reference/<name>` → text (remote MCP's `read {type_url, path}`). */
  references?: Record<string, string>;
}

/** What the build puts in the bundle. */
export interface SiteBuild {
  version: string;
  types: readonly TypeEntry[];
  /** The built Shell's and home page's `index.html` (with their boot placeholders). */
  shellHtml: string;
  homeHtml: string;
  /** The file bundled as `open-artifacts:plugins` (`OA_PLUGINS_MODULE`, or `deploy/cloudflare/plugins.mjs`). */
  pluginsModule?: string;
  /** The frame engine's types (`page`) and where its browser files are in the static assets; none: no page runs. */
  frames?: FrameBuild;
}

/** CF3's seam: routes mounted on the app origin, and a handler asked first (e.g. `/mcp`, outside the app's rules). */
export interface SiteServices {
  routes?(router: Router<AppCtx>, site: Site): void;
  before?(request: Request, ctx: AppCtx, site: Site): Promise<Response | null>;
}

export interface SiteOptions {
  services?: SiteServices;
  providers?: ProviderDeps;
  log?: (line: string) => void;
  now?: () => Date;
  /** The `fetch` of the client metadata fetcher (tests stub it; default the global one). */
  mcpFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The bundled plugin modules (`open-artifacts:plugins`), matched to `OA_PLUGINS` by `use`. None: no plugin runs. */
  pluginModules?: PluginModules;
}

/** A file name for a zip from a title: no path or control characters (as the Node host). */
export function zipNameOf(title: string): string {
  const name = title.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').trim().slice(0, 100);
  return name || 'artifact';
}

/** The app origin's router: the core's `appRouter`, with the Library stream sent to the hub. */
export function productRouter(site: Site, options: { providers?: ProviderDeps; services?: SiteServices } = {}): Router<AppCtx> {
  const router = new Router<AppCtx>();
  authRoutes(router, options.providers);
  pageRoutes(router);
  folderPageRoutes(router);
  // The import route with this host's cap on the body, then the core's (registered first, it is matched first).
  const library = new Router<AppCtx>();
  libraryRoutes(library);
  router.post(IMPORT_PATH, async (request, ctx) => library.handle(cappedRequest(request, CLOUDFLARE_IMPORT_MAX_BYTES, 'The archive'), ctx));
  libraryRoutes(router);
  folderRoutes(router);
  folderRequestsRoutes(router);
  taskRoutes(router);
  shareRoutes(router);
  folderShareRoutes(router);
  linkRoutes(router);
  connectedAppRoutes(router);
  artifactChatRoutes(router);
  accountConversationRoutes(router);
  cloudflareLinkRoutes(router, site);
  adminRoutes(router);
  adminPluginRoutes(router);
  if (site.pages) {
    // The package download, streamed (registered first, it is matched first); then the core's routes and type page.
    router.get(siteTypeApiPath(SITE_TYPE_ROUTES.package), async (request, ctx) => {
      const { row, person } = await seeSiteType(request, ctx, new URL(request.url).searchParams.get('id') ?? '');
      const head = await packageHead(site.driver, row.uid, row.version, row.sha256);
      if (!head) throw httpError('not_found', `The package of ${row.id} ${row.version} is missing on this site.`, { status: 404 });
      const name = (await ctx.catalog.getUsers([row.publisherUser])).get(row.publisherUser)?.name ?? null;
      return packageDownload(row, head, request.method, publisherNameFor(name, person), () => packageStream(site.driver, row.uid, row.version, head));
    });
    siteTypeRoutes(router);
  }
  router.get(EVENTS_PATH, async (request) => site.hub.stream(request));
  router.get('/_open-artifacts/*', async (request, ctx) => {
    const pathname = new URL(request.url).pathname;
    const file = await ctx.uiFile(pathname, request);
    if (!file) throw httpError('not_found', `No file ${pathname}.`, { status: 404 });
    return file;
  });
  options.services?.routes?.(router, site);
  return router;
}

export class Site {
  readonly env: ProductEnv;
  readonly build: SiteBuild;
  readonly #options: SiteOptions;
  readonly #log: (line: string) => void;
  readonly #now: () => Date;
  readonly configError: Error | null = null;
  /** The site's plugins, running or not (null: no `OA_PLUGINS`). */
  readonly pluginRegistry: Plugins | null = null;
  /** The plugins a request runs (undefined: none). */
  readonly plugins: Plugins | undefined;
  readonly config!: HostConfig;
  readonly driver: D1Driver;
  readonly catalog!: Catalog;
  readonly access!: AccessCache;
  readonly hub: HubClient;
  readonly #types: Map<string, TypeEntry>;
  /** Page artifacts: whether this site runs them, and what they may reach (`OA_PAGE_NETWORK`); null: none. */
  readonly pages: { network: PageNetwork; build: FrameBuild } | null = null;
  readonly #known = new Map<string, number>();
  /** Published types' rows read lately (`typeInfo` is synchronous): id → row (null: none), and when. */
  readonly #typeRows = new Map<string, { row: SiteTypeRow | null; at: number }>();
  #typeRowsAt = 0;
  #handler: Handler<AppCtx> | null = null;
  #mcp: ((request: Request, ctx: AppCtx) => Promise<Response>) | null = null;

  constructor(env: ProductEnv, build: SiteBuild, options: SiteOptions = {}) {
    this.env = env;
    this.build = build;
    this.#options = options;
    this.#log = options.log ?? ((line) => console.log(line));
    this.#now = options.now ?? (() => new Date());
    this.driver = d1Driver(env.DB);
    this.hub = new HubClient(() => env.HUB.get(env.HUB.idFromName('hub')));
    this.#types = new Map(build.types.map((type) => [type.id, type]));
    try {
      this.config = parseCloudflareConfig(env);
      this.pages = sitePagesOf(this.config, stringVars(env), build.frames);
      if (this.config.chatWakeProblem) this.#log(`config: waking Claude from the chat is off: ${this.config.chatWakeProblem}`);
      this.catalog = new Catalog(this.driver, { signingKeys: this.config.signingKeys, now: this.#now });
      const started = startCloudflarePlugins({
        vars: stringVars(env),
        modules: options.pluginModules ?? {},
        ...(build.pluginsModule ? { modulesFile: build.pluginsModule } : {}),
        catalog: this.catalog,
        config: this.config,
        version: build.version,
        log: this.#log,
        now: this.#now,
        forgetHere: (id) => this.access.invalidate(id),
        refresh: async (id) => {
          if (id) await this.room(id).refresh();
          else await this.hub.refreshRooms();
        },
      });
      this.pluginRegistry = started.registry;
      this.plugins = started.active;
      this.access = new AccessCache(this.catalog, this.config, { groupsOf: (id) => this.catalog.userGroups(id), maxAgeMs: 2_000, now: this.#now, ...(this.plugins ? { plugins: this.plugins } : {}) });
    } catch (error) {
      if (!(error instanceof ConfigError) && !(error instanceof PluginConfigError)) throw error;
      this.configError = error;
      this.#log(`config: ${error.message}`);
    }
  }

  /** The catalog, migrated (once per isolate). */
  async ready(): Promise<Catalog> {
    await ensureMigrated(this.driver, this.env.DB);
    return this.catalog;
  }

  /** One artifact's object. */
  room(id: string): RoomClient {
    return new RoomClient(this.env.ROOMS.get(this.env.ROOMS.idFromName(id)), id);
  }

  /**
   * The type of a known type id: a built-in one, `page`, or a type published to the site whose row this isolate read
   * lately ({@link publishedType}; the open and import paths read it first, a Library list may show the id).
   */
  typeInfo(type: string): { title: string } | null {
    const entry = this.#types.get(type);
    if (entry) return { title: entry.title };
    if (!this.pages) return null;
    if (type === PAGE_TYPE) return { title: PAGE_TITLE };
    const row = this.#typeRows.get(type)?.row;
    return row ? { title: row.name || type } : null;
  }

  /** Whether `type` is one this site runs without a catalog row (built in, or `page`). */
  #builtIn(type: string): boolean {
    return this.#types.has(type) || type === PAGE_TYPE;
  }

  /** A published type's row (kept {@link TYPE_ROW_MS}; `fresh`: read now), or null. Never read for a built-in type. */
  async publishedType(type: string, fresh = false): Promise<SiteTypeRow | null> {
    if (!this.pages || this.#builtIn(type)) return null;
    const have = this.#typeRows.get(type);
    const at = Date.now();
    if (have && !fresh && at - have.at < TYPE_ROW_MS) return have.row;
    const row = await siteTypeRow(this.driver, type);
    this.#typeRows.set(type, { row, at });
    return row;
  }

  /**
   * Reads every published type's row, unless that was done lately (`fresh`: now). The site's MCP reads them fresh for
   * each call: its tools name a published type synchronously (`McpServices.publishedType`, for the third-party notice).
   */
  async publishedTypes(fresh = false): Promise<void> {
    if (!this.pages) return;
    const at = Date.now();
    if (!fresh && at - this.#typeRowsAt < TYPE_ROW_MS) return;
    const rows = await siteTypeRows(this.driver);
    for (const [id, kept] of this.#typeRows) if (!kept.row) this.#typeRows.delete(id);
    for (const row of rows) this.#typeRows.set(row.id, { row, at });
    this.#typeRowsAt = at;
  }

  /** A published type's row as this isolate has it now (no read), or null. */
  cachedType(type: string): SiteTypeRow | null {
    return this.#typeRows.get(type)?.row ?? null;
  }

  /**
   * The site's type catalog (while the site runs pages), for the Link, the app origin and the site's MCP: packages and
   * their SKILL.md in D1 (`site-types.ts`); a changed row reaches the rooms running it through the hub. A new artifact
   * of a published type (the site's MCP) is made by its object: its `.artifact.json` alone, naming the type's uid and
   * its type page (`<app origin>/t/<id>`) as where it came from, as the Node site's `scaffoldArtifact` writes it.
   */
  siteTypes(): SiteTypeServices | undefined {
    if (!this.pages) return undefined;
    const appOrigin = this.config.appOrigin;
    return cloudflareSiteTypeServices({
      driver: this.driver,
      now: this.#now,
      log: this.#log,
      scaffold: (artifact) => this.room(artifact.id).create(artifact.type, artifact.title, { typeUid: artifact.typeUid, typeSource: appOrigin + siteTypePagePath(artifact.type) }),
      changed: async (type) => {
        this.#typeRows.delete(type);
        this.#typeRowsAt = 0;
        await this.hub.typeChanged(type);
      },
    });
  }

  /** The app's platform services for one request (events go to the hub after the answer). */
  services(exec: ExecutionContext): AppServices {
    const { config, catalog } = this;
    const appOrigin = new URL(config.appOrigin).origin;
    const siteTypes = this.siteTypes();
    return {
      // The type page, its routes and the home page's Types tab (`cloud.siteTypes`), while the site runs pages.
      ...(siteTypes ? { siteTypes } : {}),
      events: new ForwardingEvents(this.hub, (promise) => exec.waitUntil(promise), this.#log),
      access: this.access,
      pageFor: async (artifact: ArtifactRow, principal, role) => {
        // A published type's artifact runs on the frame engine, at `page/` as `page`'s (its row read for `typeInfo`).
        const segment = this.pages && !this.#types.has(artifact.type) ? PAGE_TYPE : artifact.type;
        // The site's epoch is read alongside the published type's row (for `typeInfo`), not after it. A failed row read
        // is still what is thrown first, as before; `catch` only keeps the epoch's own failure from going unhandled.
        const epochRead = catalog.siteEpoch();
        epochRead.catch(() => {});
        if (segment === PAGE_TYPE && artifact.type !== PAGE_TYPE) await this.publishedType(artifact.type);
        const claims = pageTokenClaims({ artifact: artifact.id, principal, role, grantsVersion: artifact.grantsVersion, epoch: await epochRead, now: this.#now() });
        const token = await signPageToken(claims, config.signingKeys);
        const pageUrl = new URL(`${segment}/${encodeURIComponent(token)}/`, `${contentOriginOf(config, artifact.id)}/`).href;
        const framed = new URL(pageUrl);
        framed.searchParams.set(SHELL_PARAMS.shell, appOrigin);
        return { url: framed.href, pageUrl };
      },
      refreshAccess: async (id) => {
        this.access.invalidate(id);
        await this.room(id).refresh();
      },
      // Many at once: one call to the hub, which queues a refresh of each live room and makes them from its alarm
      // (`hub.ts`). One that fails is tried once more after the answer
      // (`waitUntil`, {@link REFRESH_AGAIN_MS} later), then logged as a warning: every next request is judged afresh,
      // and a room checks its own access again before a request when 30 s have passed (`revalidate` in `room-host.ts`).
      refreshAccessMany: async (ids) => {
        for (const id of ids) this.access.invalidate(id);
        const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
        try {
          await this.hub.refreshMany(ids);
        } catch (first) {
          exec.waitUntil(
            (async () => {
              await new Promise((done) => setTimeout(done, REFRESH_AGAIN_MS));
              try {
                await this.hub.refreshMany(ids);
              } catch (again) {
                this.#log(`warning: open pages of ${ids.length} artifact(s) were not told their access changed (the site hub failed twice: ${message(first)}; ${message(again)}); each room's own check drops what it must on its next request`);
              }
            })(),
          );
        }
      },
      creation: {
        types: () => mcpTypesOf(this.build.types, this.pages?.build).list().map(({ id, title, description }) => ({ id, title, description })),
        scaffold: async ({ id, type, title }) => {
          await this.room(id).create(type, title);
          if (type === 'page') {
            const escaped = title.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
            const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escaped}</title><style>body{font:18px/1.6 system-ui;max-width:760px;margin:80px auto;padding:24px;color:#242424}h1{line-height:1.2}</style><h1>${escaped}</h1><p>Your page is ready. Ask your connected agent to build its content.</p></html>`;
            await this.room(id).writeFiles([{ path: 'index.html', content: btoa(unescape(encodeURIComponent(html))), if_match: null }], 'library');
          }
        },
      },
      typeInfo: (type) => this.typeInfo(type),
      archive: async (id, method, options) => {
        const artifact = await catalog.getArtifact(id);
        if (!artifact) throw httpError('not_found', `No artifact ${id}.`, { status: 404 });
        const folder = zipNameOf(artifact.title);
        const headers = { 'content-type': 'application/zip', 'content-disposition': attachment(`${folder}.zip`), 'cache-control': 'no-store' };
        const body = await this.room(id).archive(method, folder, options);
        return new Response(method === 'HEAD' ? null : body, { headers });
      },
      importArchive: async (id, bytes, tarGzip) => {
        const imported = await this.room(id).importArtifact(bytes, tarGzip);
        this.#known.set(id, Date.now());
        // A published type's: its row read now, so the Library's check (`typeInfo`) knows it.
        if (!this.#builtIn(imported.type)) await this.publishedType(imported.type, true);
        return imported;
      },
      shellHtml: async () => this.build.shellHtml,
      homeHtml: async () => this.build.homeHtml,
      connected: (id) => this.room(id).connected(),
      uiFile: async (pathname, request) => {
        if (/\/index\.html$/.test(pathname) || pathname.endsWith('/')) return null;
        const response = await this.env.ASSETS.fetch(new Request(new URL(pathname, request.url), { method: request.method === 'HEAD' ? 'HEAD' : 'GET' }));
        return response.ok ? response : null;
      },
      version: this.build.version,
      removeArtifact: (id) => this.removeArtifact(id),
      copyPage: ({ source, id, title, type }: { source: string; id: string; title: string; type?: string }) => this.room(id).copyPage(source, title, type),
      // Checked when the config is parsed, so it does not throw here.
      trashDays: parseTrashDays(stringVars(this.env)),
      importMaxBytes: CLOUDFLARE_IMPORT_MAX_BYTES,
      // The hub keeps who has a Link stream open.
      linkOnline: (userId) => this.hub.online(userId),
      ...(this.pluginRegistry ? { pluginDescriptions: () => this.pluginRegistry!.describe() } : {}),
    };
  }

  /** Permanently deletes an artifact's object (the catalog row is the caller's). Trash keeps it. */
  async removeArtifact(id: string): Promise<void> {
    this.#known.delete(id);
    await this.room(id).destroy();
  }

  /** The Worker's `fetch`. */
  async fetch(request: Request, exec: ExecutionContext): Promise<Response> {
    if (this.configError) {
      return withSiteDefaults(new Response(`Open Artifacts is not configured: ${this.configError.message}\n`, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }));
    }
    // A daemon or page from before the rename asks `/api/open-artifact.*`, `/__open-artifact/*`, `/_open-artifact/*`.
    request = adoptLegacyFetchPath(request);
    const url = new URL(request.url);
    // A browser never sends the Worker's own call headers on.
    if (request.headers.has(ROOM_CALL_HEADER) || request.headers.has(HUB_CALL_HEADER) || request.headers.has(ARTIFACT_HEADER)) {
      const headers = new Headers(request.headers);
      headers.delete(ROOM_CALL_HEADER);
      headers.delete(HUB_CALL_HEADER);
      headers.delete(ARTIFACT_HEADER);
      request = new Request(request, { headers });
    }
    if (url.pathname === HEALTH_PATH && (request.method === 'GET' || request.method === 'HEAD')) return withSiteDefaults(await this.#health(request));
    const before = this.driver.counters();
    let response: Response;
    // The app answers only on its own host, in every mode: a wildcard route on the content domain sends every other
    // name of the zone here too (`login.example.com`), and a Custom Domain or `workers.dev` name that is not the app
    // origin's is no better. A content host goes to its room; anything else is refused before any handler.
    let servedContent = false;
    const host = hostKindOf(this.config, url.host, url.protocol.slice(0, -1));
    if (host.kind === 'content') {
      servedContent = true;
      response = await this.#content(request, host.id);
    }
    // A page host: the page artifact's object, which checks the opaque part; a name this site does not answer without pages.
    else if (host.kind === 'page') {
      if (this.pages) {
        servedContent = true;
        response = await this.#content(request, host.id);
      } else {
        response = wrongHostResponse({ kind: 'stray', host: url.host });
      }
    }
    else if (host.kind !== 'app') response = wrongHostResponse(host);
    else if (url.pathname === STATS_PATH && this.#statsOn()) response = await this.#stats(url);
    else response = await this.#app(request, exec);
    if (this.#statsOn()) {
      const after = this.driver.counters();
      response = withHeader(response, 'x-open-artifacts-d1', `queries=${after.queries - before.queries};read=${after.rowsRead - before.rowsRead};written=${after.rowsWritten - before.rowsWritten}`);
    }
    // User-authored pages and previews have their own response policies.
    return servedContent ? response : withSiteDefaults(response);
  }

  /** Whether `OA_MCP_EVENTS` names `webhook` (settings it refuses: no). */
  #webhooksOn(): boolean {
    try {
      return !!parseMcpConfig(stringVars(this.env), { appOrigin: this.config.appOrigin }).events?.delivery.includes('webhook');
    } catch {
      return false;
    }
  }

  /**
   * The hourly upkeep (cron): expired sessions and device codes, artifacts past `OA_TRASH_DAYS` in the trash, and (the
   * hub's) expired MCP webhook subscriptions.
   */
  async scheduled(): Promise<void> {
    if (this.configError) return;
    const catalog = await this.ready();
    const sessions = await catalog.purgeExpiredSessions();
    const codes = await catalog.expireDeviceCodes();
    const plugins = this.plugins;
    const trashed = await purgeExpiredTrash(catalog, (id) => this.removeArtifact(id), {
      days: parseTrashDays(stringVars(this.env)),
      now: this.#now(),
      log: this.#log,
      ...(plugins ? { onPurged: (artifact: ArtifactRow) => emitEvent({ plugins }, 'artifact.deleted', { artifact: artifactRef(artifact), by: { kind: 'system', id: null }, reason: 'expired' }) } : {}),
    });
    if (this.pluginRegistry) await purgeExpiredPluginKv(catalog.driver, this.#now());
    // MCP webhook delivery is the hub's: expired subscriptions removed, and a run for everyone. Chat wakes are the
    // hub's too: the same call asks for a run, for a `chat-wake` event that was lost.
    const expired = this.#webhooksOn() || this.config.chatWake ? await this.hub.sweepWebhooks() : 0; // webhooks on covers the chat's webhook route
    if (expired) this.#log(`upkeep: removed ${expired} expired MCP webhook subscription(s)`);
    // The cron's own waitUntil holds this answer: what the plugins still do in the background is waited for here.
    await plugins?.idle();
    if (sessions || codes || trashed) this.#log(`upkeep: purged ${sessions} expired session(s), ${codes} device code(s), ${trashed} artifact(s) from the trash`);
  }

  #statsOn(): boolean {
    return stringVars(this.env).OA_DEBUG_STATS === '1' && isLocalHostName(new URL(this.config.appOrigin).hostname);
  }

  async #health(request: Request): Promise<Response> {
    let status = 200;
    let body: DaemonHealth | { openArtifacts: 1; version: string; code: string; message: string } = { openArtifacts: 1, version: this.build.version };
    try {
      await this.ready();
      await this.driver.get('SELECT 1 AS ok');
    } catch {
      // Health is public on every host. Keep catalog and migration diagnostics out of the response.
      status = 503;
      body = { ...body, code: 'unavailable', message: 'The catalog does not answer.' };
    }
    // Both markers: a daemon from before the rename checks `openArtifact === 1`.
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(withLegacyMarker(body)), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  }

  /** Whether the catalog knows the artifact (found ids are remembered a minute: the object checks access anyway). */
  async #exists(id: string): Promise<boolean> {
    const seen = this.#known.get(id);
    if (seen !== undefined && Date.now() - seen < KNOWN_MS) return true;
    const catalog = await this.ready();
    const row = await catalog.driver.get<{ id: string }>('SELECT id FROM artifacts WHERE id = ?', [id]);
    if (!row) return false;
    this.#known.set(id, Date.now());
    if (this.#known.size > 10_000) this.#known.delete(this.#known.keys().next().value!);
    return true;
  }

  async #content(request: Request, id: string): Promise<Response> {
    if (!(await this.#exists(id))) return new Response('Not found.\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    const headers = new Headers(request.headers);
    headers.delete('cookie');
    headers.set(ARTIFACT_HEADER, id);
    const response = await this.env.ROOMS.get(this.env.ROOMS.idFromName(id)).fetch(new Request(request, { headers }));
    if (response.status === 101) return response;
    // The object's answer may have immutable headers: copy it, drop any cookie, ask for an origin-keyed agent cluster
    // (where a browser takes it: the Worker's origins are https, or http on localhost under wrangler dev).
    const out = new Response(response.body, response);
    out.headers.delete('set-cookie');
    if (isPotentiallyTrustworthyOrigin(this.config.contentOrigin)) out.headers.set('origin-agent-cluster', '?1');
    return out;
  }

  async #app(request: Request, exec: ExecutionContext): Promise<Response> {
    await this.ready();
    const services = this.services(exec);
    const plugins = this.plugins;
    const ctx: AppCtx = {
      config: this.config,
      catalog: this.catalog,
      now: this.#now,
      log: this.#log,
      ...services,
      ...(plugins ? { plugins, waitUntil: (promise: Promise<unknown>) => exec.waitUntil(promise) } : {}),
    };
    if (!plugins) return this.#appAnswer(request, ctx);
    try {
      return await this.#appAnswer(request, ctx);
    } finally {
      // Event handlers and audit writes the request started run on after the answer.
      exec.waitUntil(plugins.idle());
    }
  }

  async #appAnswer(request: Request, ctx: AppCtx): Promise<Response> {
    const before = await this.#options.services?.before?.(request, ctx, this);
    if (before) return before;
    // Remote MCP and its OAuth: outside the app's rules (its own CORS and origin checks), as on the Node host.
    if (isMcpPath(new URL(request.url).pathname)) {
      try {
        // Its OAuth authorization page reads the session cookie: the app's duplicate-cookie guard applies.
        this.#mcp ??= guardAppOrigin<AppCtx>(mcpDispatch(this, stringVars(this.env), this.config.appOrigin, this.#options.mcpFetch ? { fetch: this.#options.mcpFetch } : {}));
        return await this.#mcp(request, ctx);
      } catch (error) {
        return errorResponse(error, this.#log);
      }
    }
    this.#handler ??= createAppHandler({ router: productRouter(this, { ...(this.#options.providers ? { providers: this.#options.providers } : {}), ...(this.#options.services ? { services: this.#options.services } : {}) }) });
    return this.#handler(request, ctx);
  }

  async #stats(url: URL): Promise<Response> {
    const id = url.searchParams.get('id');
    const worker: D1Counters = this.driver.counters();
    const hub = await this.hub.stats().catch((error: unknown) => ({ error: String(error) }));
    const room = id ? await this.room(id).stats().catch((error: unknown) => ({ error: String(error) })) : null;
    return json({ worker: { d1: worker }, hub, room });
  }
}

/** A `Content-Disposition: attachment` with an ASCII fallback and the UTF-8 name (RFC 6266). */
function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function withHeader(response: Response, name: string, value: string): Response {
  if (response.status === 101) return response;
  try {
    response.headers.set(name, value);
    return response;
  } catch {
    const out = new Response(response.body, response);
    out.headers.set(name, value);
    return out;
  }
}


/** Fill in gaps on Worker-owned responses, including MCP and errors, without replacing route-specific policies. */
function withSiteDefaults(response: Response): Response {
  if (response.status === 101) return response;
  if (!response.headers.has('x-content-type-options')) response = withHeader(response, 'x-content-type-options', 'nosniff');
  if (!response.headers.has('referrer-policy')) response = withHeader(response, 'referrer-policy', 'same-origin');
  if (response.headers.has('set-cookie') && !response.headers.has('cache-control')) response = withHeader(response, 'cache-control', 'no-store');
  return response;
}
