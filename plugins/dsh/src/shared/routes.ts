/**
 * What the plugin's Host routes (src/server/routes.ts) and the Artifacts page (src/client) share: the route paths, and
 * the plugin's own shapes (its update, the host.open requests). The routes carry the page's calls to the daemon's
 * Library API with its token and answer in the page's shapes, which are `@openartifactsai/library-page/library`'s
 * (re-exported here). No Node or DOM code here, so both bundles can import it.
 */
export { isNewer, type ArtifactList, type DeleteAnswer, type ImportedArtifact, type OpenAnswer, type PageArtifact, type TypeTile } from '@openartifactsai/library-page/library';

/** The prefix of every route the page calls. */
export const ROUTE_BASE = '/api/open-artifacts.artifacts';

/** The Host routes, by what they do. */
export const PATHS = Object.freeze({
  /** GET: every artifact in the library and the types a new session can make ({@link ArtifactList}). */
  list: ROUTE_BASE,
  /** POST `?id=`: count it as opened and start its page (`{ url, sessionId, title }`; `url` is the Shell). */
  open: `${ROUTE_BASE}.open`,
  /** POST `?id=`: start its page without counting an opening (`{ url }`, the page itself): for a thumbnail. */
  preview: `${ROUTE_BASE}.preview`,
  /** GET `?id=&v=`: the saved thumbnail (a JPEG). POST the bytes to save one (`{ thumbnail }`). */
  thumbnail: `${ROUTE_BASE}.thumbnail`,
  /** POST `?id=` with `{ pinned?, title? }`: the artifact as it is now. */
  update: `${ROUTE_BASE}.update`,
  /** POST `?id=`: take it off the library (`{ trash, path }`); its folder stays where it is. */
  delete: `${ROUTE_BASE}.delete`,
  /** POST `?trash=<id>`: put back what the delete route took away. */
  restore: `${ROUTE_BASE}.restore`,
  /** POST `{ id, name?, folderId? }`: duplicate an artifact into its folder or target folderId. */
  duplicate: `${ROUTE_BASE}.duplicate`,
  /** GET: the daemon's library events as server-sent events (`data:` is a `LibraryEvent`). */
  events: `${ROUTE_BASE}.events`,
  /**
   * GET: the daemon's `host.open` requests as server-sent events (`data:` is a {@link HostOpenRequest}), and what the
   * Shells of the views they opened say (`event: shell`, `data:` is a `ShellEventParams`).
   */
  hostOpens: `${ROUTE_BASE}.host-opens`,
  /** POST `?id=&opened=1|0`: whether a browser half showed the artifact of one {@link HostOpenRequest}. */
  hostOpened: `${ROUTE_BASE}.host-opened`,
  /** POST `?view=` with a host message (`HostToShell`: `host_hello` or `goto`): for the Shell of that view. */
  shellCommand: `${ROUTE_BASE}.shell-command`,
  /** GET: whether this plugin has a newer release on its registry ({@link UpdateCheck}). */
  updates: `${ROUTE_BASE}.updates`,
  /** GET `?upcoming=1`: the release notes of the version installed and the ones before it, and with `upcoming` of a newer release offered (`ChangelogAnswer`, `@openartifactsai/library-page/library`). */
  changelog: `${ROUTE_BASE}.changelog`,
  /**
   * POST `?route=<name>` with `{ query?, body? }`: one of the settings view's daemon routes (`SETTINGS_ROUTES`,
   * `@openartifactsai/library-page/library`), forwarded with the method the table gives; the daemon's JSON answer.
   */
  settings: `${ROUTE_BASE}.settings`,
  /**
   * POST with `{ url }`: a copy of an artifact shared to the web or of a design canvas, a slide deck, a design system or
   * a page shared on claude.ai, from its link, made where the daemon puts new ones (`artifacts.import`); the copy in the
   * page shape, with the daemon's `notes` when it left something out ({@link ImportedArtifact}). A failure has the
   * daemon's `code`.
   */
  importLink: `${ROUTE_BASE}.import-link`,
  /** GET: the library's folders and the limits (`FolderList`, `@openartifactsai/library-page/library`). */
  folders: `${ROUTE_BASE}.folders`,
  /**
   * POST with `{ name, parentId?, description?, source?, follow?, artifacts? }`: a new folder (`PageFolder`). A failure
   * has the daemon's `code`.
   */
  foldersCreate: `${ROUTE_BASE}.folders-create`,
  /** POST with `{ id, name?, pinned?, description?, home?, follow?, etag? }`: changes a folder (`PageFolder`). */
  foldersUpdate: `${ROUTE_BASE}.folders-update`,
  /** POST with `{ id, etag?, contents? }`: deletes a folder (`contents: 'up'` moves what it holds to its parent first). */
  foldersDelete: `${ROUTE_BASE}.folders-delete`,
  /**
   * POST with `{ kind, id, to, from?, confirm?, publish? }`: moves an artifact or a folder into a folder, or to the top
   * level (`to: null`). A move that changes a shared folder answers `move_preview_required` with its `preview` first.
   */
  foldersMove: `${ROUTE_BASE}.folders-move`,
  /**
   * POST `?route=<name>` with `{ query?, body? }`: one of a folder's suggestion and sharing routes (`FOLDER_ROUTES`,
   * `@openartifactsai/library-page/library`), forwarded with the method the table gives; the daemon's JSON answer.
   */
  folderCall: `${ROUTE_BASE}.folder-call`,
});

/** This plugin's newer release, which the browser half installs over it. */
export interface PluginUpdate {
  /** The package. */
  name: string;
  /** The version installed. */
  version: string;
  /** The version the registry calls latest. */
  latest: string;
  /**
   * What to install: the release's tarball. The plugin manager refuses a package's name while it is installed; a
   * tarball goes over it, and a run that fails puts the profile back, so nothing is uninstalled along the way.
   */
  spec: string;
  /** The registry that answered: the install asks it for the plugin's dependencies. */
  registry: string;
  /** The plugin's switch, which the install keeps. */
  enabled: boolean;
  /** The app offers its own Update on the plugin's page in Plugins (`updatable`), so that page needs none from here. */
  native: boolean;
}

/** What the updates route answers. */
export interface UpdateCheck {
  /** Empty when it is current, or not installed from a registry (a linked folder is the person's own to update). */
  updates: PluginUpdate[];
  /** The packages no registry answered for. */
  failed: string[];
}

/**
 * The daemon asks the harness to show an artifact (`host.open`: the agent opened it, or its share or export panel):
 * the browser half shows `url` in the session's Browser and answers through the `hostOpened` route.
 */
export interface HostOpenRequest {
  id: string;
  /** The DSH session the artifact is opened for. */
  session: string;
  /** The Shell's address, with any `?panel=` the agent asked for: the `embed_url` (with its view ticket) when there is a `view`. */
  url: string;
  title: string;
  /** The top-level view's ticket: the browser half answers its Shell through the shell-command route. */
  view?: string;
  /** What the Shell calls the agent. */
  agentName?: string;
}

/** The SSE event name of a Shell's message on the host-opens stream. */
export const SHELL_EVENT = 'shell';
