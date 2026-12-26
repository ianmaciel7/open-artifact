/**
 * What a host hands the page: its routes ({@link PageApi}), stores in React's `useSyncExternalStore` shape, a window
 * opened ahead of its address, and, when it has them, an update offer ({@link PageUpdates}), its release notes
 * ({@link ChangelogReader}) and a way to the daemon's settings routes ({@link SettingsApi}). How a session is opened or started and how a thumbnail is taken are the store's
 * `PageHost` (store.ts).
 */
import type { FolderFollow, FolderSource, SiteTask, SiteTaskActRequest, SiteTaskCreateRequest, SiteTaskList } from '@openartifactsai/protocol';
import type { ChangelogAnswer } from './library/changelog.ts';
import type { FolderRoute } from './library/folder-routes.ts';
import type { ArtifactList, DeleteAnswer, FolderList, ImportedArtifact, OpenAnswer, PageArtifact, PageFolder } from './library/routes.ts';
import type { SettingsRoute } from './library/settings-routes.ts';

/**
 * A site's task routes, as functions (`SITE_TASK_ROUTES`): the signed-in person's own tasks. A failure throws an error
 * with the site's message; a refused write whose answer holds the task as it is now carries it as `body.current`.
 */
export interface TasksApi {
  list(): Promise<SiteTaskList>;
  read(id: string): Promise<SiteTask>;
  create(request: SiteTaskCreateRequest): Promise<SiteTask>;
  act(request: SiteTaskActRequest): Promise<SiteTask>;
}

/** The routes, as functions. Replaceable in tests. */
export interface PageApi {
  list(): Promise<ArtifactList>;
  open(id: string): Promise<OpenAnswer>;
  preview(id: string): Promise<string | null>;
  update(id: string, patch: { title?: string; pinned?: boolean }): Promise<PageArtifact>;
  remove(id: string): Promise<DeleteAnswer>;
  restore(trash: string): Promise<PageArtifact>;
  saveThumbnail(id: string, version: string, jpeg: Uint8Array): Promise<string | null>;
  /** The thumbnail's address, for an `<img>`. */
  thumbnailUrl(id: string, version: string): string;
  /**
   * The library's events; the returned function stops them. Null where the browser has no EventSource. `onEvent` gets
   * the event as the daemon sent it (a `LibraryEvent`) where the host has it: the page reads a folder's share progress
   * (`folders/progress`) from it, and reloads the list for every other one. A host that cannot say calls it with none.
   */
  events(onEvent: (event?: unknown) => void, onError: () => void): (() => void) | null;
  /**
   * Makes a copy from a link in the library, where new artifacts go, and answers with the copy: the link of an artifact
   * shared to the web (its page's Make a copy link, or the page's own address), or of a design canvas, a slide deck, a
   * design system or a page shared on claude.ai. What the copy leaves out comes as its `notes`, in the daemon's sentences
   * (`importedView` reads them off the daemon's answer). A failure throws an error with the daemon's code (`RouteError`: `not_found`,
   * `copy_not_allowed`, `unsupported`, …). Without it the page offers no import from a link.
   */
  importLink?(link: string): Promise<ImportedArtifact>;
  /**
   * Duplicates an artifact, optionally with a custom title and/or destination folder (`null`: library root;
   * omitted: the original's folder). Without it the page offers no native Duplicate or artifact copy/paste.
   */
  duplicate?(id: string, options?: { title?: string; folderId?: string | null }): Promise<PageArtifact>;
  /**
   * The library's folders (the daemon's `folders*` routes). Without it the page shows nothing of folders: no folder
   * cards, no Folder in the New menu, no Move to, and every artifact listed as before.
   */
  folders?: FolderApi;
}

/**
 * The library's folders, as functions. A failure throws an error with the daemon's code (`RouteError`:
 * `folder_name_invalid`, `not_found`, `folder_limit`, `folder_full`, `folder_depth_limit`, `folder_cycle`,
 * `folder_closed`, `folder_not_empty`, `folder_stale`, `moved_elsewhere`), which the page says in its own words. A
 * site's library also answers a move with `move_preview_required` or `move_preview_stale`; such an error carries the
 * error body's `preview` as it is (`RouteError`'s third argument), and the page asks before it moves.
 */
export interface FolderApi {
  /** Every folder, and the limits. */
  list(): Promise<FolderList>;
  /**
   * A new folder, in `parentId` (null: the top level). `options` (this computer's library): its description, its
   * source and what it does with the source's new artifacts, and the artifacts to move into it (with a source and none
   * named, the daemon moves in the source's artifacts that are in no folder). A host whose library takes none of these
   * leaves them out.
   */
  create(name: string, parentId: string | null, options?: FolderCreateOptions): Promise<PageFolder>;
  /**
   * Renames, pins or unpins one; with `etag`, refused (`folder_stale`) when it changed since. On this computer's
   * library also its description, its instructions, its home page (`null` clears it) and `follow`.
   */
  update(id: string, patch: FolderPatch, etag?: string): Promise<PageFolder>;
  /** Deletes one: without `contents` only an empty one; with `'up'`, what it holds moves to its parent first. */
  remove(id: string, options?: { etag?: string; contents?: 'up' }): Promise<void>;
  /**
   * Moves an artifact or a folder into a folder, or to the top level (`to: null`); with `from`, refused
   * (`moved_elsewhere`) when it is not there now. `options.confirm` (a site's library only): the `digest` of the
   * preview the person agreed to, sent as the request's `confirm`; the page passes it only after a
   * `move_preview_required`, so a host whose library never asks can leave it out. `options.publish` (this computer's
   * library, with `confirm`): what joins a shared folder goes up to its sites now (`true`) or waits there (`false`).
   */
  move(what: { kind: 'artifact' | 'folder'; id: string }, to: string | null, from?: string | null, options?: { confirm?: string; publish?: boolean }): Promise<void>;
  /**
   * This computer's library: one of the daemon's routes for a folder's suggestions and its sharing (`FOLDER_ROUTES`,
   * with the method the table gives), answered with its JSON; a refusal throws a `RouteError` with the daemon's code.
   * With it (and the host's settings routes, for the sites) a folder offers Share, its suggestions and what it shares;
   * without it (a site's library) the page shows none of these.
   */
  call?<T>(route: FolderRoute, init?: SettingsCall): Promise<T>;
}

/** What a folder of this computer's library is made with besides its name and place ({@link FolderApi.create}). */
export interface FolderCreateOptions {
  description?: string;
  source?: FolderSource;
  follow?: FolderFollow;
  artifacts?: string[];
}

/** What {@link FolderApi.update} changes: the name and pin anywhere, the rest on this computer's library. */
export interface FolderPatch {
  name?: string;
  pinned?: boolean;
  description?: string;
  /** The owner's text for agents (`folder-instructions.ts`); empty clears it. */
  instructions?: string;
  home?: string | null;
  follow?: FolderFollow;
}

/** One settings call: its query (a GET's search parameters) and its JSON body (a POST's). */
export interface SettingsCall {
  query?: Record<string, string>;
  body?: unknown;
}

/**
 * The host's way to the daemon's settings routes: a route of the table (`SETTINGS_ROUTES`, with the method it gives),
 * answered with its JSON. A failure throws an Error whose message is the daemon's own words.
 */
export interface SettingsApi {
  call<T>(route: SettingsRoute, init?: SettingsCall): Promise<T>;
  /**
   * The model sources' keys are kept in this browser, not on a computer (a site's page, whose `models.*` routes the
   * browser answers itself): Settings → Models then says so, offers to keep a new key in this tab only (`tabOnly` in
   * `models.set`), marks such a source, and says Forget instead of Remove. `endpoints`: the only ones the site allows.
   */
  browserKeys?: { endpoints?: readonly string[] };
}

/** A store the host hands out (`useSyncExternalStore` shape). */
export interface ExternalStore<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** The host's conversation list: ids, and each one's title. */
export interface SessionsSnapshot {
  phase?: string;
  ids?: string[];
  byId?: Record<string, { title?: string } | undefined>;
}

/** A window opened before its address is known. */
export interface PendingWindow {
  /** Show `url` in it. */
  go(url: string): void;
  close(): void;
}

/** The release notes: the installed version's, and with `upcoming` an offered update's too. Null when there is no answer. */
export type ChangelogReader = (upcoming: boolean) => Promise<ChangelogAnswer | null>;

/** A newer release the host offers. */
export interface UpdateOffer {
  /** The package. */
  name: string;
  /** The version installed. */
  version: string;
  /** The version it can go to. */
  latest: string;
}

/** Where an update stands: the offer, then a run and how it went. */
export interface UpdateState {
  updates: readonly UpdateOffer[];
  phase: 'idle' | 'running' | 'done' | 'failed';
  /** The version the run went to. */
  to: string;
  /** The install takes effect only after a restart. */
  restart: boolean;
  /** Why the run stopped, and how it left the plugin: on its old version, or nobody knows. */
  failure: { plugin: string; message: string; left: 'kept' | 'unknown' } | null;
  /** The version whose offer was put away with Later. */
  dismissed: string;
}

/** The words the update panel says, in the host's language. */
export type UpdateWord =
  | 'available'
  | 'current'
  | 'update'
  | 'update.one'
  | 'later'
  | 'busy'
  | 'done'
  | 'done.session'
  | 'done.restart'
  | 'failed'
  | 'failed.kept'
  | 'failed.unknown'
  | 'retry'
  | 'close'
  | 'show'
  | 'restart';

/** A host's update offer and its run: what the panel at the top of the page draws and starts. */
export interface PageUpdates extends ExternalStore<UpdateState> {
  /** Starts updating. */
  start(): void;
  /** Puts the offer of this version away. */
  later(): void;
  /** Puts a run's result away. */
  close(): void;
  /** Unfolds what Later folded. */
  reopen(): void;
  /**
   * Makes an install that waits for a restart take effect (a host that can restart what runs it): with it, the done
   * panel of such an install has a button for it (`restart` word). Without it (the default) the panel only says so.
   */
  restart?(): void;
  t(key: UpdateWord, params?: Record<string, string>): string;
}
