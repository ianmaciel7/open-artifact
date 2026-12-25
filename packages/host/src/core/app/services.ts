/**
 * What the app-origin routes need from the platform: the things the core cannot do itself (mint a page address
 * through the embedded type server, unpack or pack an artifact folder, read the built Shell and home page) plus the
 * shared in-process state (events, the access cache).
 *
 * The Node host fills it in `node/main.ts`; the tests pass fakes.
 */

import type { PrincipalRef } from '../authz/access.ts';
import type { AccessCache } from '../authz/access.ts';
import type { HostEvents } from '../events.ts';
import type { SiteTypeServices } from '../link/services.ts';
import type { PluginDescription } from '../plugins/registry.ts';
import type { Ctx } from '../http.ts';
import type { ArtifactRole, ArtifactRow, Principal } from '../types.ts';

/** Cap on an uploaded artifact archive (`artifacts.import`) when the platform sets none. */
export const IMPORT_MAX_BYTES = 100 * 1024 * 1024;

export interface AppServices {
  events: HostEvents;
  /** Installed artifact types that the signed-in web library can create. */
  creation?: {
    types(): Array<{ id: string; title: string; description: string }>;
    scaffold(input: { id: string; type: string; title: string }): Promise<void>;
  };
  /** The live role lookup (decision 15), configured with the same `groupsOf` as the rooms. */
  access: AccessCache;
  /** The page address the Shell frames for this principal (`url`, with the Shell parameter) and the bare page (`pageUrl`). */
  pageFor(artifact: ArtifactRow, principal: Principal, role: ArtifactRole): Promise<{ url: string; pageUrl: string }>;
  /** After a sharing change: drops the page connections whose holder's role moved. */
  refreshAccess(artifactId: string): Promise<void>;
  /**
   * After one change of access to many artifacts at once (an artifact's sharing reaching many, a folder's sharing, a
   * folder moved or deleted, an artifact filed elsewhere): has every open page of them re-checked, without one platform
   * call per artifact in the request (Cloudflare queues them in the hub; Node re-checks only those with a page open).
   * Answers once the re-checks are on their way, not done; it does not throw (a failure is logged, and the platform's
   * rooms re-check on their own soon after). Absent: {@link refreshAccess} for each, a few at a time.
   */
  refreshAccessMany?(artifactIds: string[]): Promise<void>;
  /** A known type's title, or null when the type is not installed. */
  typeInfo(type: string): { title: string } | null;
  /**
   * The artifact's folder as a zip; `HEAD` answers the same headers (or 413 for a folder too big to zip) without zipping.
   * `forOthers`: it goes to someone who is not the owner, so the owner's Dev panel notes stay out (`withoutDevNotes`).
   */
  archive(artifactId: string, method: 'GET' | 'HEAD', options?: { forOthers?: boolean }): Promise<Response>;
  /**
   * Unpacks an uploaded archive into the new artifact's folder; answers its type and a title. Refuses (with an
   * `OpenArtifactsError` or the type server's `HttpError`) anything that is not an artifact archive.
   */
  importArchive(artifactId: string, bytes: Uint8Array, tarGzip?: boolean): Promise<{ type: string; title: string }>;
  /** The built Shell's `index.html`, with the boot placeholder in it. */
  shellHtml(): Promise<string>;
  /** The built home page's `index.html`, with the home boot placeholder in it. */
  homeHtml(): Promise<string>;
  /**
   * The principals that have a page of the artifact open now (for the Share panel's "online"). A platform whose pages
   * live elsewhere (Cloudflare: the artifact's object) answers asynchronously.
   */
  connected(artifactId: string): PrincipalRef[] | Promise<PrincipalRef[]>;
  /**
   * A file of the built Shell or home page under `/_open-artifacts/…` (hashed assets cached for a year,
   * `index.html` never), or null when there is no such file.
   */
  uiFile(pathname: string, request: Request): Promise<Response | null>;
  /** The host's version. */
  version: string;
  /**
   * Deletes an artifact's bytes for good (its folder; on Cloudflare its object's storage), after closing its pages.
   * The catalog rows are the caller's. Without it `artifacts.purge` is not offered.
   */
  removeArtifact?(artifactId: string): Promise<void>;
  /** Copy static Page content through the same verified platform service as hosted MCP. */
  copyPage?(input: { source: string; id: string; title: string; type?: string }): Promise<{ files: number; bytes: number }>;
  /**
   * Days an artifact stays in the trash before the upkeep deletes it for good (`OA_TRASH_DAYS`; 0: never), for the
   * home page's note. Left out: the page says nothing of a limit.
   */
  trashDays?: number;
  /**
   * Whether the user's linked computer is connected now (a Link stream is open), for the Ask pane's words. Left out:
   * never (a platform without Link).
   */
  linkOnline?(userId: string): boolean | Promise<boolean>;
  /**
   * Every plugin of the site's list, running or not (`GET /api/open-artifacts.admin.plugins`). Left out: the site
   * has no plugin list.
   */
  pluginDescriptions?(): PluginDescription[];
  /** The largest uploaded archive the platform takes, for the home page to refuse a bigger one before uploading it. Default {@link IMPORT_MAX_BYTES}. */
  importMaxBytes?: number;
  /**
   * The published types' packages and files (the Link's {@link SiteTypeServices}), for the type pages and the site's
   * type routes (`site-types.ts`). Left out: the site keeps no published types, and those routes answer 404.
   */
  siteTypes?: SiteTypeServices;
}

/** The context of an app-origin request. */
export type AppCtx = Ctx<AppServices>;
