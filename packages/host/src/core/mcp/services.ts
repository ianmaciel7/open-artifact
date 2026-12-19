/**
 * What remote MCP needs from the platform: the installed types (their metadata, skill text and actions), making a
 * new artifact's folder, the artifact files (the same {@link ArtifactFiles} the Link uses), the type server's actions,
 * and the shared in-process state. The Node host fills it in `node/mcp.ts`; tests pass fakes.
 */

import type { ArchiveImportServices } from '../app/archive-import.ts';
import type { AccessCache } from '../authz/access.ts';
import type { HostEvents } from '../events.ts';
import type { ArtifactFiles, PageServices, SiteTypeServices } from '../link/services.ts';
import type { CimdDeps } from './cimd.ts';
import type { WebhookFetch } from './webhooks.ts';

/** One of a type's actions, as `Artifact call` runs it. */
export interface McpTypeAction {
  name: string;
  title: string;
  effect?: 'read' | 'write';
  schema?: Record<string, unknown>;
}

/** An installed type, as the agent tools describe it. */
export interface McpTypeInfo {
  id: string;
  title: string;
  description: string;
  intents: string[];
  when?: string;
  exports: string[];
  /** Types it builds on (`openArtifacts.uses`). */
  uses: string[];
  /** `db`: a document store (ArtifactData); `workbook`/`doc`: written only through actions. */
  store: 'db' | 'workbook' | 'doc' | null;
  comments: boolean;
  /** The title a new one gets. */
  artifactTitle?: string;
  /** Show the page after the first playable batch rather than at the end. */
  openEarly: boolean;
  /** Its actions on the host (`Artifact call`). */
  actions: McpTypeAction[];
}

/** The installed types. */
export interface McpTypeService {
  list(): McpTypeInfo[];
  get(id: string): McpTypeInfo | null;
  /** The type's instructions (its SKILL.md without front matter), or null. */
  skill(id: string): string | null;
  /** The type's reference files as `reference/<name>`, sorted (what its instructions name for one kind of work). */
  references?(id: string): string[];
  /** One reference file's text (`path`: `reference/<name>`), or null when the type has none by that name. */
  reference?(id: string, path: string): string | null;
}

export interface McpServices {
  types: McpTypeService;
  /** Makes a new artifact's folder: its `.artifact.json` and the type's empty content. The catalog row is the caller's. */
  create(input: { id: string; type: string; title: string }): Promise<void>;
  /** Removes unpublished content if catalog creation fails. */
  removeArtifact?(id: string): Promise<void>;
  /** Bounded native archive intake; omitted when the host cannot accept chat attachments. */
  archiveImports?: ArchiveImportServices;
  /** Copy verified static Page content into an unpublished artifact. */
  copyPage?(input: { source: string; id: string; title: string; type?: string }): Promise<{ files: number; bytes: number }>;
  /** Page artifacts' declared capabilities, on a site that runs pages (the Link's `pages`); absent: none. */
  pages?: PageServices;
  /**
   * A type published to the site (`types publish`), by id: its name and description, which its publisher wrote; null
   * for any other type. Absent: the site runs none.
   */
  publishedType?(type: string): { name: string; description: string } | null;
  /**
   * The types published to the site (the Link's {@link SiteTypeServices}): their SKILL.md, and a new artifact's folder
   * of one. With both, the agent tools list the published types the person may list beside the installed ones, and
   * make artifacts of them (never publish, change or unpublish one: that is the person's, from their computer or the
   * type's page). Absent: no published type is offered.
   */
  siteTypes?: Pick<SiteTypeServices, 'skill' | 'scaffold'>;
  files: ArtifactFiles;
  /** Runs an action of the embedded type server on an artifact (reserved `open-artifacts.*` ones too). */
  action(artifactId: string, name: string, args: Record<string, unknown>): Promise<unknown>;
  /** The title the artifact's content gives (its manifest's `titleFrom`), when it has one. */
  contentTitle(artifactId: string, type: string): Promise<string | undefined>;
  /** After a sharing change: drops the page connections whose holder's role moved. */
  refreshAccess(artifactId: string): Promise<void>;
  events: HostEvents;
  /** The live role lookup, configured like the rooms'. */
  access: AccessCache;
  /** The metadata-document fetcher's platform parts. */
  cimd: Omit<CimdDeps, 'allowPrivate'>;
  /** Webhook delivery's requests and resolver (the verification a subscribe makes); absent: the metadata fetcher's. */
  webhooks?: WebhookFetch;
  /** The host's version. */
  version: string;
}
