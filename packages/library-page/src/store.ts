/**
 * The page's state: the library list, what the person filters by, what is selected (an open menu or dialog), the
 * notice at the foot of the page, and the live updates that keep the list current. One store per mounted plugin
 * (`createPageStore`), handed to the components through {@link StoreProvider}.
 *
 * Everything that needs the app (opening a session, starting one, the clipboard, taking a thumbnail) comes in as
 * {@link PageHost}, so the store runs, and is tested, without a host.
 */
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { useStore as useZustand } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  FOLDER_DESCRIPTION_MAX,
  FOLDER_LIMITS,
  folderDescription,
  folderInstructions,
  FOLDER_INSTRUCTIONS_MAX,
  folderName,
  type FolderFollow,
  type FolderLimits,
  type FolderMovePreview,
  type FolderShareProgress,
  type FolderShareStatus,
} from '@openartifactsai/protocol';
import { artifactActs, folderActs } from './access.ts';
import type { FolderApi, PageApi, PendingWindow } from './api.ts';
import { availableFilters, isFiltered, NO_FILTERS, projectName, siteLabel, type Filters } from './filters.ts';
import { readFilters, readLayout, rememberFilters, rememberLayout, validFilters } from './view-preferences.ts';
import { deleteBlocked, newerProgress } from './folder-sharing.ts';
import { createFailure, deleteFailure, folderHolds, folderIndex, folderLabel, moveFailure, NAME_PROBLEMS, placeOf, refusalOf, refusalWords, renameFailure, type MoveSubject } from './folders.ts';
import type { Translate } from './i18n.ts';
import { importFailure, sharedLinkIn } from './import-link.ts';
import { errorCode, errorPreview, type ImportedArtifact, type OpenAnswer, type PageArtifact, type PageFolder, type TypeTile } from './library/routes.ts';
import { outermostSubjects, pruneSelection, rangeSelection, selectionKey, toggleSelection, type SelectionSubject } from './selection.ts';

/** Where the list stands. */
export type LoadStatus = 'loading' | 'ready' | 'error';
/** Cards or rows. */
export type Layout = 'grid' | 'list';

/** A notice at the foot of the page: a link copied, a delete with its undo, or what went wrong. */
export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
  /** The trash entry Undo puts back. */
  undo?: string;
}

/** The dialog open over the page, for one artifact. */
export interface DialogState {
  kind: 'rename' | 'delete';
  id: string;
}

/**
 * The dialog that imports an artifact from its link: the link as typed, why the last try failed, and once a copy that
 * left something out is made, the copy and what it left out.
 */
export interface ImportDialogState {
  link: string;
  /** The page's words for the last failure, while the dialog stayed open; '' before any. */
  error: string;
  /**
   * The copy made, while the dialog says what it left out (the daemon's sentences) before the person opens it: on the
   * daemon's own page opening goes to the copy's page, where no notice would be seen. Left out until then.
   */
  done?: { artifact: PageArtifact; notes: readonly string[] };
}

/**
 * A folder dialog open over the page: a new folder (in `parentId`, named `name` to start with; with `then`, what to
 * move into it once made), a rename, a delete (`full`: it holds something, so what it holds moves up a level), or
 * Move to for an artifact or a folder.
 */
export type FolderDialogState =
  | { kind: 'new'; parentId: string | null; name?: string; then?: MoveSubject }
  | { kind: 'rename'; id: string }
  | { kind: 'delete'; id: string; full?: boolean }
  | { kind: 'move'; what: MoveSubject }
  /** This computer's library: the folder's sharing, one card per site. */
  | { kind: 'share'; id: string }
  /** This computer's library: the folder's description. */
  | { kind: 'describe'; id: string }
  /** The folder's instructions, for agents. */
  | { kind: 'instruct'; id: string };

/** A folder's share progress event (`folders/progress`), read with care: null for any other event. */
export function folderProgressOf(event: unknown): { id: string; site: string; progress: FolderShareProgress } | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as { type?: unknown; id?: unknown; site?: unknown; progress?: unknown };
  if (e.type !== 'folders/progress' || typeof e.id !== 'string' || typeof e.site !== 'string' || !e.progress || typeof e.progress !== 'object') return null;
  const p = e.progress as Partial<FolderShareProgress>;
  if (typeof p.phase !== 'string') return null;
  return {
    id: e.id,
    site: e.site,
    progress: {
      phase: p.phase,
      artifacts_done: typeof p.artifacts_done === 'number' ? p.artifacts_done : 0,
      artifacts_total: typeof p.artifacts_total === 'number' ? p.artifacts_total : 0,
      current: typeof p.current === 'string' ? p.current : null,
      error: typeof p.error === 'string' ? p.error : null,
      code: typeof p.code === 'string' ? p.code : null,
      failures: Array.isArray(p.failures) ? p.failures : [],
      at: typeof p.at === 'string' ? p.at : new Date().toISOString(),
    },
  };
}

/**
 * A move that waits for the person to agree to who it lets in or shuts out (a site's library answered
 * `move_preview_required`): what moves, where to, where from, its name, the preview, and whether the preview changed
 * while they decided (`stale`, the library answered `move_preview_stale`). `busy` while the confirmed move is sent.
 */
export interface MoveConfirmState {
  what: MoveSubject;
  to: string | null;
  from: string | null;
  title: string;
  preview: FolderMovePreview;
  stale: boolean;
  busy: boolean;
  /** The move was quiet (its place is on screen): so is the confirmed one. */
  quiet: boolean;
}

/** An artifact copied to the library's internal clipboard for pasting into a folder or root. */
export interface CopiedArtifact {
  id: string;
  title: string;
  type: string;
}

/** What the store holds. */
export interface PageState {
  status: LoadStatus;
  artifacts: PageArtifact[];
  /** The types a new session can make one of. */
  types: TypeTile[];
  error: string;
  /** The artifact being opened. */
  opening: string | null;
  toast: Toast | null;
  filters: Filters;
  query: string;
  layout: Layout;
  /** The artifact whose actions menu is open. */
  menuFor: string | null;
  dialog: DialogState | null;
  /** The import-from-a-link dialog, while it is open. */
  importDialog: ImportDialogState | null;
  /** A copy from a link is being made. It goes on when the dialog closes; one at a time. */
  importing: boolean;
  /** The library's events are coming in. */
  live: boolean;
  /** Counts the host's asks to put the keyboard in the search box ({@link PageActions.focusSearch}); 0 before any. */
  searchFocus: number;
  /**
   * The settings section on screen, by id; null: the library. `''` until the page names the first section (an
   * {@link PageActions.openSettings} without one).
   */
  settings: string | null;
  /** Counts the library's events, 0 before any: the settings sections read their routes again when it moves. */
  changes: number;
  /** The library's folders (none without the host's `PageApi.folders`, or while they could not be read). */
  folders: PageFolder[];
  limits: FolderLimits;
  /** The folders have been read at least once. */
  foldersRead: boolean;
  /** The folder on screen, by id; null: the library's top level. */
  folder: string | null;
  /** The folder dialog, while one is open. */
  folderDialog: FolderDialogState | null;
  /** What a move just did, for a screen reader (`role=status`); '' when there is nothing to say. */
  said: string;
  /** The host has a link to a folder ({@link PageHost.folderLink}): its menu offers Copy link. */
  folderLinks: boolean;
  /** The address a new browser tab opens for this ({@link PageHost.newTabLink}); none: its menu does not offer it. */
  newTabLink(what: MoveSubject): string | null;
  /** The host shares folders ({@link PageHost.shareFolder}): a folder that can be shared offers Share. */
  folderShare: boolean;
  /** The move waiting for the person to agree to what it changes, while its dialog is open. */
  moveConfirm: MoveConfirmState | null;
  /**
   * This computer's library: the folder routes of a folder's suggestions and sharing are there (the host's
   * `FolderApi.call`). A site's library has none of them.
   */
  localFolders: boolean;
  /** Where each folder's sends stand, by folder and site: from the daemon's answers and its `folders/progress` events. */
  shareProgress: Record<string, Record<string, FolderShareProgress>>;
  /** Sends asked from the page and under way, by `<folder id> <site>`. */
  sending: Record<string, true>;
  /** Selected item keys (`artifact:<id>` or `folder:<id>`). */
  selected: string[];
  /** Anchor item key for Shift+click range selection. */
  selectionAnchor: string | null;
  /** A bulk move or bulk delete dialog, while open. */
  bulkDialog: { kind: 'move' | 'delete'; subjects: SelectionSubject[] } | null;
  /** Whether a bulk action is currently running. */
  bulkBusy: boolean;
  /** An artifact copied with Copy artifact / Ctrl+C for pasting into a folder or root. */
  copiedArtifact: CopiedArtifact | null;
}

/** What the store does. */
export interface PageActions {
  /** Reads the list. While it is being read already, waits for that read: after a change made elsewhere, {@link changed}. */
  reload(): Promise<void>;
  /**
   * Reads the list after the page changed the library past this store (the host's own copy, restore or sharing): an
   * answer asked for before this is never shown.
   */
  changed(): Promise<void>;
  setFilters(patch: Partial<Filters>): void;
  clearFilters(): void;
  setQuery(query: string): void;
  /** Shows the search box and puts the keyboard in it: for a host's own search entry (the page draws it at once). */
  focusSearch(): void;
  setLayout(layout: Layout): void;
  setMenuFor(id: string | null): void;
  openDialog(dialog: DialogState): void;
  closeDialog(): void;
  showToast(message: string, kind?: Toast['kind'], undo?: string): void;
  dismissToast(): void;
  /** Opens an artifact's page in its session's Browser; `panel` opens one of the Shell's panels on it (`share`). */
  open(artifact: PageArtifact, panel?: 'share'): Promise<void>;
  /** Opens an artifact at the Shell's share panel. */
  share(artifact: PageArtifact): Promise<void>;
  /** A new session: empty, or one to make an artifact of a type (the host's {@link PageHost.create}). */
  create(typeId?: string): void;
  /**
   * The same as {@link create}, but only into folder `folderId`, the one a folder's background menu opened on: it does
   * nothing (and says `false`) when that folder is no longer on screen, is gone, or no longer takes artifacts. It never
   * falls back to the top level, as {@link create} does for a folder that takes none.
   */
  createIn(typeId: string | undefined, folderId: string): boolean;
  pin(artifact: PageArtifact, pinned: boolean): Promise<void>;
  rename(artifact: PageArtifact, title: string): Promise<void>;
  copyLink(artifact: PageArtifact): Promise<void>;
  /** Duplicates an owned artifact into its current folder via `PageApi.duplicate`. */
  duplicate(artifact: PageArtifact): Promise<PageArtifact | null>;
  /** Stores an artifact in the library's internal clipboard for pasting. */
  copyArtifact(artifact: PageArtifact): void;
  /** Pastes the copied artifact into `targetFolderId` (null: library root) via `PageApi.duplicate`. */
  pasteArtifact(targetFolderId: string | null): Promise<PageArtifact | null>;
  remove(artifact: PageArtifact): Promise<void>;
  undo(trash: string): Promise<void>;
  /** Follow the library's events; the returned function stops. */
  watchEvents(): () => void;
  /** Take the thumbnails the list lacks while the page is on screen; the returned function stops. */
  watchThumbnails(): () => void;
  /** Shows the settings view at a section (by id); without one, at the first. */
  openSettings(section?: string): void;
  /** Back to the library. */
  closeSettings(): void;
  /**
   * Opens the import-from-a-link dialog: with the link being copied while a copy runs, else with `link` (a link pasted
   * or dropped on the page), else empty. Needs the host's `PageApi.importLink`.
   */
  openImport(link?: string): void;
  setImportLink(link: string): void;
  /** Closes the dialog; a copy under way goes on, and says how it went in a notice. */
  closeImport(): void;
  /**
   * Makes a copy from the dialog's link. Done: the dialog closes, the list reloads, the copy opens as a card opens it,
   * and a notice says so. Done, but the copy left something out: the list reloads and the dialog stays, saying what
   * (its `done`), until the person opens the copy ({@link PageActions.openImported}) or closes it; when the dialog was
   * closed meanwhile the copy opens and the notice says what. Failed: the dialog says why, or a notice does when the
   * dialog was closed.
   */
  importLink(): Promise<void>;
  /** Opens the copy the dialog says is made (its `done`) as a card opens it, and closes the dialog. */
  openImported(): Promise<void>;
  /** Shows a folder's page (null: the top level). A search and the menus go. */
  openFolder(id: string | null): void;
  openFolderDialog(dialog: FolderDialogState): void;
  closeFolderDialog(): void;
  /**
   * Makes a folder in `parentId`, and with `then` moves that into it. Answers the words of what went wrong (for the
   * dialog to show), or null when it is made: the list then shows it (the search and the filters go) and a notice says so.
   */
  createFolder(name: string, parentId: string | null, then?: MoveSubject): Promise<string | null>;
  /** Renames a folder; answers what went wrong, or null (a name that does not change is done). */
  renameFolder(folder: PageFolder, name: string): Promise<string | null>;
  pinFolder(folder: PageFolder, pinned: boolean): Promise<void>;
  /**
   * Deletes a folder; what it holds moves to its parent. A folder that took something in meanwhile asks again (the
   * dialog's `full`). The folder on screen, when it was this one, gives way to its parent.
   */
  removeFolder(folder: PageFolder): Promise<void>;
  /**
   * Moves an artifact or a folder to a folder, or to the top level: the page shows it there at once, and back where it
   * was when the daemon refuses, with a notice saying why. A place it cannot go says why and moves nothing; where it
   * is already, nothing. Done: `quiet` (the place is on screen) says so to a screen reader only, else in a notice too.
   */
  move(what: MoveSubject, to: string | null, options?: { quiet?: boolean }): Promise<boolean>;
  /**
   * Sends the move waiting in {@link PageState.moveConfirm} again with the preview's digest. Done: the dialog closes.
   * The preview changed meanwhile: the dialog stays with the new one, saying so. Refused otherwise: the dialog closes
   * and a notice says why. `publish` (this computer's library): what joins a shared folder goes up now, or waits.
   */
  confirmMove(publish?: boolean): Promise<void>;
  /** Puts the waiting move away: nothing moves. */
  cancelMove(): void;
  /** Takes a folder's share status (a sharing route's answer): the folder as it is now, and where its sends stand. */
  takeShareStatus(status: FolderShareStatus): void;
  /** Sets a folder's description ('' clears it); answers what went wrong, or null when it is saved. */
  describeFolder(folder: PageFolder, text: string): Promise<string | null>;
  /**
   * Sets a folder's instructions ('' clears them); answers what went wrong, or null when they are saved. `folder` is the
   * folder as the person read it: refused when it changed since, so a newer text is never replaced unseen.
   */
  instructFolder(folder: PageFolder, text: string): Promise<string | null>;
  /** Makes an artifact directly in the folder its home page, or (null) leaves it without one. */
  setFolderHome(folder: PageFolder, artifact: PageArtifact | null): Promise<void>;
  /** What the folder does with its source's new artifacts. */
  setFolderFollow(folder: PageFolder, follow: FolderFollow): Promise<void>;
  /** Leaves an artifact out of a folder's share on a site, or (`exclude: false`) puts it back, from the next send. */
  setExcluded(folder: PageFolder, site: string, artifact: PageArtifact, exclude: boolean): Promise<void>;
  /** Sends what waits of a folder's share on a site (`folders.share` with `update`). */
  sendFolder(folder: PageFolder, site: string): Promise<void>;
  /** Copies a link (a folder's shared link) and says so. */
  copyUrl(url: string): Promise<void>;
  /** Makes a folder of one project (its source), filing the project's artifacts in no folder there, and opens it. */
  folderFromProject(project: string): Promise<void>;
  copyFolderLink(folder: PageFolder): Promise<void>;
  /** Opens the host's share dialog for a folder ({@link PageHost.shareFolder}). */
  shareFolder(folder: PageFolder): void;
  /** Replaces the current selection (`anchor` defaults to keeping the existing anchor if still selected). */
  setSelected(keys: readonly string[], anchor?: string | null): void;
  /** Clears the selection and anchor. */
  clearSelection(): void;
  /** Toggles one item in the selection and updates the anchor. */
  toggleSelected(key: string): void;
  /** Selects a visual range along `orderedKeys` from `selectionAnchor` to `targetKey`. */
  selectRange(orderedKeys: readonly string[], targetKey: string, additive?: boolean): void;
  /** Selects every key in `orderedKeys`. */
  selectAllVisible(orderedKeys: readonly string[]): void;
  openBulkDialog(dialog: { kind: 'move' | 'delete'; subjects: SelectionSubject[] }): void;
  closeBulkDialog(): void;
  bulkPin(subjects: readonly SelectionSubject[], pinned: boolean): Promise<void>;
  bulkMove(subjects: readonly SelectionSubject[], to: string | null): Promise<void>;
  bulkRemove(subjects: readonly SelectionSubject[]): Promise<void>;
}

/** The store's whole shape. */
export type PageStore = PageState & PageActions;

/** What the store needs from the app. */
export interface PageHost {
  /** The app can start a session from here. */
  canCreate(): boolean;
  /**
   * Starts a session: empty, or one to make an artifact of `type`. `into`: the library folder the page shows, where
   * the new artifact belongs (a host that makes the artifact itself files it there; one that cannot, ignores it).
   */
  create(type?: { id: string; title: string }, into?: string | null): void;
  /** A folder's link, for its Copy link; none (or null) where the host has none. */
  folderLink?(id: string): string | null;
  /** The address of an artifact or folder for a new browser tab; absent or null where there are no browser tabs. */
  newTabLink?(what: MoveSubject): string | null;
  /**
   * Shows the host's own dialog that shares a folder (a site's library). With it, a folder the person may share (its
   * `can` has `share`) or one already shared offers Share in its menu and on its page; without it, neither shows.
   */
  shareFolder?(folder: PageFolder): void;
  /** The app is open on another device. */
  away(): boolean;
  /** A window opened now, for an address that comes later. */
  pendingWindow(): PendingWindow | null;
  /** Shows an opened artifact: in its session's Browser, else a window. `sessionGone` when its session cannot be shown. */
  show(answer: OpenAnswer, pending: PendingWindow | null): Promise<{ sessionGone: boolean }>;
  copy(text: string): Promise<void>;
  /** Takes a thumbnail of a page; undefined where the app cannot (no desktop Browser). */
  capture?: (url: string, type: string, signal: AbortSignal) => Promise<Uint8Array>;
  /** The page is on screen (a hidden window draws nothing to take a picture of). */
  visible(): boolean;
  /** Where library view preferences are kept between visits (scope to the current identity on multi-user hosts). */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/** What {@link createPageStore} takes. */
export interface PageStoreOptions {
  api: PageApi;
  host: PageHost;
  t: Translate;
  /** How long the list waits after a library event before it reloads, ms. */
  eventDelayMs?: number;
}

/** While library events keep coming, the reloads for them start at least this many `eventDelayMs` apart. */
const EVENT_GAP = 10;

/** A URL with one search parameter set; the URL as it is when it does not parse. */
function withParam(url: string, name: string, value: string): string {
  try {
    const at = new URL(url);
    at.searchParams.set(name, value);
    return at.href;
  } catch {
    return url;
  }
}

/**
 * The routes, saying `done` as soon as the library made a change, before the caller hears of it. Every route that
 * changes what the list says belongs here. Not `saveThumbnail`: the page saves many in a row by itself, and each would
 * have the list read again. Not `open`, which its caller follows with a reload.
 */
function tellingWrites(api: PageApi, done: () => void): PageApi {
  const told = async <T>(answer: Promise<T>): Promise<T> => {
    const value = await answer;
    done();
    return value;
  };
  const folders = api.folders;
  // What is not named here is the host's own, looked up when it is called.
  const over = <T extends object>(base: T, writes: Partial<T>): T => Object.create(base, Object.getOwnPropertyDescriptors(writes)) as T;
  return over<PageApi>(api, {
    update: (...args) => told(api.update(...args)),
    remove: (...args) => told(api.remove(...args)),
    restore: (...args) => told(api.restore(...args)),
    ...(api.importLink ? { importLink: (link) => told(api.importLink!(link)) } : {}),
    ...(api.duplicate ? { duplicate: (...args) => told(api.duplicate!(...args)) } : {}),
    ...(folders
      ? {
          folders: over<FolderApi>(folders, {
            create: (...args) => told(folders.create(...args)),
            update: (...args) => told(folders.update(...args)),
            remove: (...args) => told(folders.remove(...args)),
            move: (...args) => told(folders.move(...args)),
          }),
        }
      : {}),
  });
}

/** The page's store. */
export function createPageStore({ api: routes, host, t, eventDelayMs = 300 }: PageStoreOptions): StoreApi<PageStore> {
  let toastId = 0;
  let loading: Promise<void> | null = null;
  /** Changes this page made. A list asked for before one of them may not hold it, and is never shown. */
  let localChanges = 0;
  const api = tellingWrites(routes, () => { localChanges++; });
  /** Library events heard. A list they overtook is read again once, then shown all the same: they may never stop. */
  let heard = 0;
  /** One for each listener to the library's events: reloads the list some time after one. */
  const reloadSoon = new Set<() => void>();
  /** Thumbnails tried in this run of the app, whether they worked or not: a page that gives no picture is not tried again and again. */
  const tried = new Set<string>();
  let watching: AbortController | null = null;
  let taking = false;
  /** The link being copied. */
  let copying = '';
  /** The folders could not be read last time (the notice says so once, not on every reload). */
  let foldersFailed = false;
  const savedFilters = readFilters(host.storage);
  /** The filters came from storage and nobody has changed them yet: the first list drops the choices it lacks. */
  let checkSavedFilters = isFiltered(savedFilters);
  let sayTimer: ReturnType<typeof setTimeout> | undefined;
  /** Snapshots the page has shown: a move that saw one land while it was on its way reads again once it is made. */
  let snapshots = 0;
  /** Per-id monotonic rename generations and mutation counts: a late rename answer never overwrites newer state. */
  const artifactRenames = new Map<string, {
    snapshot: number; issued: number; pending: number; confirmed: number; title: string; rolledBack: boolean;
  }>();
  const folderRenameGen = new Map<string, number>();
  const artifactMutations = new Map<string, number>();
  const folderMutations = new Map<string, number>();
  let folderDialogGen = 0;
  /** Folders opened: a bulk move that ends after the person went elsewhere leaves that folder's selection alone. */
  let views = 0;
  /** A bulk move is waiting for its current item's move to answer (not for the person to confirm one). */
  let bulkSending = false;
  /** Where a bulk move is: how many of how many moved (and which), for the person's words and a retry of the rest. */
  interface BulkProgress {
    to: string | null;
    moved: number;
    total: number;
    done: string[];
    view: number;
  }
  let pendingBulkMove: (BulkProgress & { remaining: SelectionSubject[] }) | null = null;

  return createStore<PageStore>()((set, get) => {
    const patch = (id: string, change: Partial<PageArtifact>) => {
      artifactMutations.set(id, (artifactMutations.get(id) ?? 0) + 1);
      set({ artifacts: get().artifacts.map((a) => (a.id === id ? { ...a, ...change } : a)) });
    };
    const failed = (error: unknown) => get().showToast(t('action.failed', { message: (error as Error).message }), 'error');
    /** Whether the artifact's type is installed; says so when it is not. */
    const openable = (a: PageArtifact) => {
      if (a.openable) return true;
      get().showToast(t('open.typeMissing', { type: a.typeTitle || a.type }), 'error');
      return false;
    };

    const patchFolder = (id: string, change: Partial<PageFolder>) => {
      folderMutations.set(id, (folderMutations.get(id) ?? 0) + 1);
      set({ folders: get().folders.map((f) => (f.id === id ? { ...f, ...change } : f)) });
    };
    const folderEtagNumber = (etag: string | undefined): number | null => {
      if (typeof etag !== 'string' || !/^\d+$/.test(etag)) return null;
      const n = Number(etag);
      return Number.isSafeInteger(n) ? n : null;
    };
    /** Says what a move did to a screen reader, for a while. */
    const say = (said: string) => {
      clearTimeout(sayTimer);
      set({ said });
      sayTimer = setTimeout(() => set({ said: '' }), 7_000);
    };
    /**
     * The folder on screen is gone (deleted, or moved out of reach elsewhere): its nearest folder that is still there,
     * or the top level. A folder that never was in the list stays, and its page says there is nothing there.
     */
    const keepFolderOnScreen = (before: readonly PageFolder[]) => {
      const at = get().folder;
      const now = get().folders;
      if (at === null || now.some((f) => f.id === at) || !before.some((f) => f.id === at)) return;
      const old = new Map(before.map((f) => [f.id, f]));
      const seen = new Set<string>();
      let up = old.get(at)?.parentId ?? null;
      while (up !== null && !now.some((f) => f.id === up) && !seen.has(up)) {
        seen.add(up);
        up = old.get(up)?.parentId ?? null;
      }
      set({ folder: up !== null && now.some((f) => f.id === up) ? up : null, selected: [], selectionAnchor: null });
    };

    /** Shows what moves at `folderId` (null: the top level). */
    const placeAt = (what: MoveSubject, folderId: string | null) =>
      what.kind === 'artifact'
        ? set({ artifacts: get().artifacts.map((a) => (a.id === what.id ? { ...a, folderId } : a)) })
        : set({ folders: get().folders.map((f) => (f.id === what.id ? { ...f, parentId: folderId } : f)) });
    /**
     * Sends a move, the page showing it done at once and back where it was when it fails. A site's library that wants
     * the person to agree first (or again, the preview having changed) opens the dialog that asks (`moveConfirm`).
     */
    const send = async (
      move: Pick<MoveConfirmState, 'what' | 'to' | 'from' | 'title' | 'quiet'>,
      confirm?: string,
      publish?: boolean,
      batch?: Pick<BulkProgress, 'moved' | 'total'>,
    ): Promise<'ok' | 'confirm' | 'error'> => {
      const folders = api.folders;
      if (!folders) return 'error';
      const { what, to, from, title, quiet } = move;
      const { limits } = get();
      const name = (id: string | null) => folderLabel(get().folders.find((f) => f.id === id), t);
      const seen = snapshots;
      placeAt(what, to);
      try {
        if (confirm === undefined) await folders.move(what, to, from);
        else await folders.move(what, to, from, { confirm, ...(publish !== undefined ? { publish } : {}) });
      } catch (error) {
        placeAt(what, from);
        const code = errorCode(error);
        const preview = errorPreview(error);
        if ((code === 'move_preview_required' || code === 'move_preview_stale') && preview !== undefined) {
          set({ moveConfirm: { what, to, from, title, quiet, preview, stale: confirm !== undefined, busy: false } });
          return 'confirm';
        }
        set({ moveConfirm: null });
        const why = moveFailure(error, t, title, limits);
        get().showToast(batch !== undefined && batch.moved > 0 ? movedSome(batch, to, why) : why, 'error');
        if (code === 'moved_elsewhere' || code === 'not_found') void get().reload();
        return 'error';
      }
      // The move is made: a read taken before it holds the old place. One still on its way reads again; one shown
      // while the move was on its way is read again now.
      if (!loading && snapshots !== seen) void get().reload();
      set({ moveConfirm: null });
      say(to === null ? t('folder.saidOut', { what: title, from: name(from) }) : t('folder.saidTo', { what: title, to: name(to) }));
      if (!quiet) get().showToast(to === null ? t('folder.movedOut', { from: name(from) }) : t('folder.movedTo', { to: name(to) }));
      return 'ok';
    };

    /** How many of a bulk move's items moved before one did not, and why that one did not. */
    const movedSome = ({ moved, total }: Pick<BulkProgress, 'moved' | 'total'>, to: string | null, why: string) =>
      to === null
        ? t('bulk.movedSomeOut', { count: String(moved), total: String(total), why })
        : t('bulk.movedSome', { count: String(moved), total: String(total), to: folderLabel(get().folders.find((f) => f.id === to), t), why });
    const movedAll = (moved: number, to: string | null) =>
      to === null
        ? t(moved === 1 ? 'bulk.movedOutOne' : 'bulk.movedOut', { count: String(moved) })
        : t(moved === 1 ? 'bulk.movedToOne' : 'bulk.movedTo', { count: String(moved), to: folderLabel(get().folders.find((f) => f.id === to), t) });
    /**
     * A bulk move ends. What did not move (`left`: the item that failed or was declined, and those not tried) stays
     * selected, so trying again sends only those; what moved leaves the selection. Another folder opened meanwhile keeps
     * its own selection, less what moved.
     */
    const endBulkMove = (progress: BulkProgress, left: readonly SelectionSubject[]) => {
      pendingBulkMove = null;
      bulkSending = false;
      const done = new Set(progress.done);
      let selected: string[];
      if (progress.view !== views) selected = get().selected.filter((key) => !done.has(key));
      else {
        const there = new Set([...get().artifacts.map((a) => selectionKey({ kind: 'artifact', id: a.id })), ...get().folders.map((f) => selectionKey({ kind: 'folder', id: f.id }))]);
        selected = pruneSelection(left.map(selectionKey).filter((key) => !done.has(key)), there);
      }
      const anchor = get().selectionAnchor;
      set({ bulkBusy: false, selected, selectionAnchor: anchor !== null && selected.includes(anchor) ? anchor : (selected[0] ?? null) });
      if (progress.moved > 0 || left.length > 0) void get().reload();
    };

    const runBulkMove = async (subjects: readonly SelectionSubject[], progress: BulkProgress): Promise<void> => {
      if (!api.folders) return;
      const { to } = progress;
      set({ bulkBusy: true });
      /** Why `what` cannot go to `to` now; 'skip' when it is not there, may not be moved, or is there already. */
      const check = (what: SelectionSubject): 'skip' | Exclude<ReturnType<typeof refusalOf>, 'here' | null> | null => {
        const { artifacts, folders, limits } = get();
        const artifact = what.kind === 'artifact' ? artifacts.find((a) => a.id === what.id) : undefined;
        const folder = what.kind === 'folder' ? folders.find((f) => f.id === what.id) : undefined;
        if (!artifact && !folder) return 'skip';
        if ((artifact && !artifactActs(artifact).move) || (folder && !folder.can.includes('move'))) return 'skip';
        const refusal = refusalOf(what, to, folders, artifacts, limits);
        return refusal === 'here' ? 'skip' : refusal;
      };
      const refuse = (refusal: Exclude<ReturnType<typeof check>, 'skip' | null>, left: readonly SelectionSubject[]) => {
        const why = refusalWords(refusal, t, get().limits, to === null);
        get().showToast(progress.moved > 0 ? movedSome(progress, to, why) : why, 'error');
        endBulkMove(progress, left);
      };
      // Every item is checked before any moves: a destination one of them cannot go to (one of the selected folders,
      // or inside one) moves none of them, rather than those before it.
      for (const what of subjects) {
        const refusal = check(what);
        if (refusal !== null && refusal !== 'skip') return refuse(refusal, subjects);
      }
      for (let i = 0; i < subjects.length; i++) {
        const what = subjects[i]!;
        const refusal = check(what);
        if (refusal === 'skip') continue;
        // Something changed while the items before it moved (the destination went, say).
        if (refusal !== null) return refuse(refusal, subjects.slice(i));
        const { artifacts, folders } = get();
        const from = placeOf(what, folders, artifacts);
        const title = what.kind === 'artifact' ? (artifacts.find((a) => a.id === what.id)?.title ?? '') : folderLabel(folders.find((f) => f.id === what.id), t);
        bulkSending = true;
        const outcome = await send({ what, to, from, title, quiet: true }, undefined, undefined, progress);
        bulkSending = false;
        if (outcome === 'confirm') {
          pendingBulkMove = { ...progress, remaining: subjects.slice(i + 1) };
          return;
        }
        // The failure says how many moved before it (send's notice).
        if (outcome === 'error') return endBulkMove(progress, subjects.slice(i));
        progress = { ...progress, moved: progress.moved + 1, done: [...progress.done, selectionKey(what)] };
      }
      if (progress.moved > 0) get().showToast(movedAll(progress.moved, to));
      endBulkMove(progress, []);
    };

    /** One of the folder routes of this computer's library (`FolderApi.call`). */
    const folderCall = <T>(route: Parameters<NonNullable<NonNullable<PageApi['folders']>['call']>>[0], init?: { query?: Record<string, string>; body?: unknown }): Promise<T> => {
      const call = api.folders?.call;
      if (!call) return Promise.reject(new Error('This library does not share folders.'));
      return call.call(api.folders, route, init) as Promise<T>;
    };
    /** A folder update (description, home page, follow): the folder as the daemon answers it, or a notice why not. */
    const updateFolder = async (folder: PageFolder, change: Parameters<NonNullable<PageApi['folders']>['update']>[1]): Promise<PageFolder | null> => {
      if (!api.folders) return null;
      try {
        const saved = await api.folders.update(folder.id, change);
        if (saved && saved.id) patchFolder(folder.id, saved);
        return saved;
      } catch (error) {
        failed(error);
        return null;
      }
    };

    const pump = () => {
      const capture = host.capture;
      if (taking || watching === null || capture === undefined) return;
      const signal = watching.signal;
      taking = true;
      void (async () => {
        try {
          for (;;) {
            if (signal.aborted || !host.visible()) return;
            const next = get().artifacts.find((a) => !a.picked && a.thumbnail !== a.updatedAt && a.openable && !tried.has(`${a.id}\u0000${a.updatedAt}`));
            if (next === undefined) return;
            const key = `${next.id}\u0000${next.updatedAt}`;
            tried.add(key);
            let saved = false;
            try {
              const url = await api.preview(next.id);
              if (typeof url !== 'string') throw new Error('no address');
              const jpeg = await capture(url, next.type, signal);
              // Still the page that was pictured: listed, the same revision, its picture not chosen since.
              const listed = () => {
                const now = get().artifacts.find((a) => a.id === next.id);
                return now !== undefined && !now.picked && now.updatedAt === next.updatedAt;
              };
              // Otherwise, or once the page stopped watching, the picture is not saved (a changed revision is taken
              // again on the next turn).
              if (signal.aborted || !listed()) continue;
              const thumbnail = await api.saveThumbnail(next.id, next.updatedAt, jpeg);
              saved = true;
              // Saved: the list shows it, even if the page stopped watching meanwhile, unless it changed since.
              if (listed()) patch(next.id, { thumbnail: thumbnail ?? next.updatedAt });
            } catch (error) {
              if (!signal.aborted) console.warn(`Open Artifacts page: no thumbnail for ${next.root}:`, error);
            } finally {
              // Cancelled before it was saved: not an attempt, so the next watch takes this revision again.
              if (signal.aborted && !saved) tried.delete(key);
            }
          }
        } finally {
          taking = false;
          // The page stopped and watched again while this turn was still running: the new watch's turn runs now.
          if (watching !== null && watching.signal !== signal) pump();
        }
      })();
    };

    return {
      status: 'loading',
      artifacts: [],
      types: [],
      error: '',
      opening: null,
      toast: null,
      filters: savedFilters,
      query: '',
      layout: readLayout(host.storage),
      menuFor: null,
      dialog: null,
      importDialog: null,
      importing: false,
      live: false,
      searchFocus: 0,
      settings: null,
      changes: 0,
      folders: [],
      limits: FOLDER_LIMITS,
      foldersRead: false,
      folder: null,
      folderDialog: null,
      said: '',
      folderLinks: typeof host.folderLink === 'function',
      newTabLink: (what) => host.newTabLink?.(what) ?? null,
      folderShare: typeof host.shareFolder === 'function' || typeof api.folders?.call === 'function',
      moveConfirm: null,
      localFolders: typeof api.folders?.call === 'function',
      shareProgress: {},
      sending: {},
      selected: [],
      selectionAnchor: null,
      bulkDialog: null,
      bulkBusy: false,
      copiedArtifact: null,

      reload() {
        if (loading) return loading;
        if (get().artifacts.length === 0) set({ status: 'loading' });
        loading = (async () => {
          // Assign the shared promise before invoking the API; clear it in the draining task itself.
          await Promise.resolve();
          let changes = localChanges;
          let events = heard;
          let reads = 0;
          const outdated = () => changes !== localChanges || (events !== heard && reads < 2);
          try {
            do {
              changes = localChanges;
              events = heard;
              reads++;
              try {
                // The folders fail alone: the artifacts are listed without them, and a notice says so.
                const [{ artifacts, types }, folders] = await Promise.all([
                  api.list(),
                  api.folders ? api.folders.list().catch((error: unknown) => error as Error) : null,
                ]);
                if (outdated()) continue;
                snapshots++;
                if (folders instanceof Error) {
                  if (!foldersFailed) get().showToast(t('folder.loadFailed'), 'error');
                  foldersFailed = true;
                  set({ status: 'ready', artifacts, types, error: '', folders: [] });
                } else {
                  foldersFailed = false;
                  const before = get().folders;
                  set({ status: 'ready', artifacts, types, error: '', ...(folders ? { folders: folders.folders, limits: folders.limits, foldersRead: true } : {}) });
                  if (folders) keepFolderOnScreen(before);
                }
                const validKeys = new Set<string>([
                  ...get().artifacts.map((a) => selectionKey({ kind: 'artifact', id: a.id })),
                  ...get().folders.map((f) => selectionKey({ kind: 'folder', id: f.id })),
                ]);
                const prevSelected = get().selected;
                if (prevSelected.length > 0) {
                  const nextSelected = pruneSelection(prevSelected, validKeys);
                  if (nextSelected.length !== prevSelected.length) {
                    const anchor = get().selectionAnchor;
                    set({
                      selected: nextSelected,
                      selectionAnchor: anchor && nextSelected.includes(anchor) ? anchor : (nextSelected[0] ?? null),
                    });
                  }
                }
                const copied = get().copiedArtifact;
                if (copied !== null && !artifacts.some((a) => a.id === copied.id)) {
                  set({ copiedArtifact: null });
                }
                if (checkSavedFilters) {
                  checkSavedFilters = false;
                  // A remembered type, project or site the library no longer holds would filter unseen: it goes (storage
                  // keeps it until the person next changes the filters).
                  const filters = availableFilters(get().filters, artifacts);
                  if (filters !== get().filters) set({ filters });
                }
                pump();
              } catch (error) {
                if (!outdated()) set({ status: 'error', error: (error as Error).message });
              }
            } while (outdated());
          } finally {
            loading = null;
            // Events overtook the list shown: it is read again, but later.
            if (events !== heard) for (const soon of reloadSoon) soon();
          }
        })();
        return loading;
      },
      changed() {
        localChanges++;
        return get().reload();
      },

      setFilters(change) {
        checkSavedFilters = false;
        const filters = validFilters({ ...get().filters, ...change });
        set({ filters });
        rememberFilters(host.storage, filters);
      },
      clearFilters() {
        get().setFilters({ ...NO_FILTERS, sort: get().filters.sort });
      },
      setQuery: (query) => set({ query }),
      focusSearch: () => set({ searchFocus: get().searchFocus + 1 }),
      setLayout(layout) {
        set({ layout });
        rememberLayout(host.storage, layout);
      },
      setMenuFor: (menuFor) => set({ menuFor }),
      openDialog: (dialog) => set({ dialog, menuFor: null }),
      closeDialog: () => set({ dialog: null }),
      showToast: (message, kind = 'info', undo) => set({ toast: { id: ++toastId, message, kind, ...(undo ? { undo } : {}) } }),
      dismissToast: () => set({ toast: null }),

      async open(artifact, panel) {
        if (get().opening !== null || !openable(artifact)) return;
        // On another device the page opens in a window of its own: opened now, while the click counts, as starting
        // the page can take longer than a browser lets a page wait to open one.
        const away = host.away();
        const pending = away ? host.pendingWindow() : null;
        if (away && pending === null) return get().showToast(t('open.blocked'), 'error');
        set({ opening: artifact.id, toast: null });
        try {
          const opened = await api.open(artifact.id);
          const answer = panel ? { ...opened, url: withParam(opened.url, 'panel', panel) } : opened;
          const { sessionGone } = await host.show({ ...answer, sessionId: answer.sessionId || artifact.sessionId }, pending);
          set({ opening: null });
          // One of another harness (or of none) has no session of the host's to go back to: only a session gone is news.
          if (sessionGone && (answer.sessionId || artifact.sessionId)) get().showToast(t('open.noSession'));
          void get().reload();
        } catch (error) {
          pending?.close();
          set({ opening: null });
          get().showToast(t('open.failed', { message: (error as Error).message }), 'error');
        }
      },

      share: (artifact) => get().open(artifact, 'share'),

      create(typeId) {
        if (!host.canCreate()) return;
        const at = api.folders ? get().folder : null;
        const here = at === null ? undefined : get().folders.find((f) => f.id === at);
        const into = here !== undefined && !here.can.includes('add_artifact') ? null : at;
        if (typeId === undefined) return into === null ? host.create() : host.create(undefined, into);
        const type = { id: typeId, title: get().types.find((tile) => tile.id === typeId)?.title || typeId };
        if (into === null) host.create(type);
        else host.create(type, into);
      },

      createIn(typeId, folderId) {
        if (!host.canCreate() || !api.folders || get().folder !== folderId) return false;
        const here = get().folders.find((f) => f.id === folderId);
        if (here === undefined || !here.can.includes('add_artifact')) return false;
        if (typeId === undefined) host.create(undefined, folderId);
        else host.create({ id: typeId, title: get().types.find((tile) => tile.id === typeId)?.title || typeId }, folderId);
        return true;
      },

      async pin(artifact, pinned) {
        if (!openable(artifact)) return;
        const seen = snapshots;
        patch(artifact.id, { pinned });
        try {
          await api.update(artifact.id, { pinned });
          // A list shown while the pin was on its way may have put the old one back.
          if (snapshots !== seen) patch(artifact.id, { pinned });
        } catch (error) {
          patch(artifact.id, { pinned: artifact.pinned });
          failed(error);
        }
      },

      async rename(artifact, title) {
        const next = title.trim();
        if (!next || next === artifact.title || !artifactActs(artifact).rename || !openable(artifact)) return;
        // Overlapping requests share a confirmed title. An optimistic title is never a rollback point.
        const seenSnapshots = snapshots;
        const previous = artifactRenames.get(artifact.id);
        const batch = previous?.snapshot === snapshots ? previous : {
          snapshot: snapshots, issued: 0, pending: 0, confirmed: 0,
          title: get().artifacts.find((a) => a.id === artifact.id)?.title ?? artifact.title, rolledBack: false,
        };
        artifactRenames.set(artifact.id, batch);
        const gen = ++batch.issued;
        batch.pending++;
        batch.rolledBack = false;
        const isCurrentRename = () => artifactRenames.get(artifact.id) === batch && gen === batch.issued;
        patch(artifact.id, { title: next });
        const afterOptimistic = get().artifacts.find((a) => a.id === artifact.id);
        const afterOptimisticMut = artifactMutations.get(artifact.id) ?? 0;
        try {
          const saved = await api.update(artifact.id, { title: next });
          if (!saved || saved.id !== artifact.id || typeof saved.title !== 'string' || !saved.title.trim()) {
            throw new Error('Invalid artifact rename response');
          }
          if (gen > batch.confirmed) {
            const priorTitle = batch.title;
            batch.confirmed = gen;
            batch.title = saved.title;
            // A preceding save can still finish after the newest request failed.
            if (batch.rolledBack && snapshots === seenSnapshots &&
                get().artifacts.find((a) => a.id === artifact.id)?.title === priorTitle) {
              patch(artifact.id, { title: saved.title });
            }
          }
          if (!isCurrentRename()) return;
          const current = get().artifacts.find((a) => a.id === artifact.id);
          if (!current) return;
          const changedSince =
            snapshots !== seenSnapshots ||
            (artifactMutations.get(artifact.id) ?? 0) !== afterOptimisticMut ||
            (afterOptimistic !== undefined && current !== afterOptimistic);
          if (changedSince) {
            if (
              snapshots === seenSnapshots &&
              current.title === next &&
              saved.title !== current.title
            ) {
              patch(artifact.id, { title: saved.title });
            }
            return;
          }
          patch(artifact.id, saved);
        } catch (error) {
          if (!isCurrentRename()) return;
          const current = get().artifacts.find((a) => a.id === artifact.id);
          if (!current) return;
          if (snapshots === seenSnapshots && current.title === next) {
            batch.rolledBack = true;
            patch(artifact.id, { title: batch.title });
          }
          failed(error);
        } finally {
          if (--batch.pending === 0 && artifactRenames.get(artifact.id) === batch) artifactRenames.delete(artifact.id);
        }
      },

      async copyLink(artifact) {
        if (!openable(artifact)) return;
        // From another device there is no link to copy: the Shell's address is this computer's loopback.
        if (host.away()) return get().showToast(t('toast.copyRemote'));
        try {
          await host.copy(artifact.viewUrl);
          get().showToast(t('toast.copied'));
        } catch (error) {
          failed(error);
        }
      },

      async duplicate(artifact) {
        if (typeof api.duplicate !== 'function' || (artifact.role ?? 'owner') !== 'owner') return null;
        try {
          const copy = await api.duplicate(artifact.id);
          await get().reload();
          get().showToast(t('toast.duplicated', { title: copy.title || artifact.title }));
          return copy;
        } catch (error) {
          failed(error);
          return null;
        }
      },

      copyArtifact(artifact) {
        if (typeof api.duplicate !== 'function' || (artifact.role ?? 'owner') !== 'owner') return;
        set({ copiedArtifact: { id: artifact.id, title: artifact.title, type: artifact.type } });
        get().showToast(t('toast.artifactCopied', { title: artifact.title }));
      },

      async pasteArtifact(targetFolderId) {
        const copied = get().copiedArtifact;
        if (copied === null || typeof api.duplicate !== 'function') return null;
        const source = get().artifacts.find((a) => a.id === copied.id);
        if (source && (source.role ?? 'owner') !== 'owner') return null;
        if (targetFolderId !== null) {
          const dest = get().folders.find((f) => f.id === targetFolderId);
          if (!dest || !dest.can.includes('add_artifact')) {
            get().showToast(t('paste.cannotHere'), 'error');
            return null;
          }
        }
        try {
          const pasted = await api.duplicate(copied.id, { folderId: targetFolderId });
          await get().reload();
          const title = pasted.title || copied.title;
          if (targetFolderId === null) {
            get().showToast(t('toast.pasted', { title }));
          } else {
            const folder = folderLabel(get().folders.find((f) => f.id === targetFolderId), t);
            get().showToast(t('toast.pastedTo', { title, folder }));
          }
          return pasted;
        } catch (error) {
          failed(error);
          return null;
        }
      },

      async remove(artifact) {
        if (!artifactActs(artifact).delete) return;
        try {
          const { trash, path } = await api.remove(artifact.id);
          const key = selectionKey({ kind: 'artifact', id: artifact.id });
          const nextSelected = get().selected.filter((k) => k !== key);
          set({
            artifacts: get().artifacts.filter((a) => a.id !== artifact.id),
            dialog: null,
            selected: nextSelected,
            ...(get().selectionAnchor === key ? { selectionAnchor: nextSelected[0] ?? null } : {}),
            ...(get().copiedArtifact?.id === artifact.id ? { copiedArtifact: null } : {}),
          });
          get().showToast(t(path ? 'toast.removed' : 'toast.deleted', { title: artifact.title }), 'info', trash);
        } catch (error) {
          failed(error);
        }
      },

      async undo(trash) {
        set({ toast: null });
        try {
          await api.restore(trash);
          await get().reload();
        } catch (error) {
          failed(error);
        }
      },

      watchEvents() {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let last = -Infinity;
        // An event does not restart the wait of one before it: events that keep coming would put the reload off for ever.
        const soon = () => {
          if (timer !== undefined) return;
          const gap = eventDelayMs * EVENT_GAP;
          // At most the gap, also when the clock was set back.
          const wait = Math.min(gap, Math.max(eventDelayMs, last + gap - Date.now()));
          timer = setTimeout(() => {
            timer = undefined;
            last = Date.now();
            void get().reload();
          }, wait);
        };
        reloadSoon.add(soon);
        const stop = api.events(
          (event) => {
            // A send of a folder moved on: its progress, not a reload (the folder changes come as `folders/changed`).
            const sent = folderProgressOf(event);
            if (sent) {
              const all = get().shareProgress;
              set({ shareProgress: { ...all, [sent.id]: { ...(all[sent.id] ?? {}), [sent.site]: sent.progress } }, ...(get().live ? {} : { live: true }) });
              return;
            }
            set({ changes: get().changes + 1, ...(get().live ? {} : { live: true }) });
            heard++;
            if (!loading) soon();
          },
          () => set({ live: false }),
        );
        return () => {
          clearTimeout(timer);
          reloadSoon.delete(soon);
          stop?.();
          set({ live: false });
        };
      },

      openSettings: (section) => set({ settings: section ?? '', menuFor: null, dialog: null, importDialog: null, bulkDialog: null, selected: [], selectionAnchor: null }),
      closeSettings: () => set({ settings: null }),

      openImport(link) {
        if (typeof api.importLink !== 'function') return;
        // While a copy runs the dialog shows that one, its input off: another link waits until it is done. A dialog
        // that said a copy was made starts again.
        set({ importDialog: { link: get().importing ? copying : (link ?? ''), error: '' }, menuFor: null, dialog: null });
      },
      setImportLink(link) {
        // A new link is a new import: the failure and a copy made before are put away.
        if (get().importDialog !== null) set({ importDialog: { link, error: '' } });
      },
      closeImport: () => set({ importDialog: null }),

      async importLink() {
        const link = sharedLinkIn(get().importDialog?.link);
        if (get().importing || link === null || typeof api.importLink !== 'function' || get().importDialog?.done) return;
        copying = link;
        set({ importing: true, importDialog: { ...get().importDialog!, error: '' } });
        let made: ImportedArtifact;
        try {
          made = await api.importLink(link);
        } catch (error) {
          const words = importFailure(error, t, link);
          const open = get().importDialog;
          set({ importing: false, ...(open !== null ? { importDialog: { ...open, error: words } } : {}) });
          if (open === null) get().showToast(words, 'error');
          return;
        }
        const { notes: left = [], ...artifact } = made;
        // Copied on a folder's page: the copy goes into that folder.
        const into = get().folder;
        if (api.folders && into !== null && get().folders.some((f) => f.id === into && f.can.includes('add_artifact'))) {
          try {
            await api.folders.move({ kind: 'artifact', id: artifact.id }, into, null);
          } catch {
            // Left at the top level: the copy is made all the same.
          }
        }
        const open = get().importDialog;
        if (left.length && open !== null) {
          // The dialog says what the copy left out before the copy opens: on the daemon's own page opening leaves the
          // page, and a notice after it would never be seen.
          set({ importing: false, importDialog: { link: open.link, error: '', done: { artifact, notes: left } } });
          await get().reload();
          return;
        }
        set({ importing: false, importDialog: null });
        await get().reload();
        const copy = get().artifacts.find((a) => a.id === artifact.id) ?? artifact;
        await get().open(copy);
        // Opening clears the notice, and says itself when it could not.
        if (get().toast === null) {
          get().showToast(left.length ? t('importLink.doneNotesToast', { title: copy.title, notes: left.join(' ') }) : t('importLink.done', { title: copy.title }));
        }
      },

      async openImported() {
        const done = get().importDialog?.done;
        if (done === undefined) return;
        set({ importDialog: null });
        await get().open(get().artifacts.find((a) => a.id === done.artifact.id) ?? done.artifact);
      },

      openFolder(id) {
        if (id === get().folder) return;
        views++;
        if (!bulkSending) pendingBulkMove = null;
        // A bulk move whose item is on its way goes on (and no other starts meanwhile); one waiting for the person to
        // confirm an item ends here.
        set({ folder: id, query: '', menuFor: null, dialog: null, folderDialog: null, bulkDialog: null, bulkBusy: bulkSending, selected: [], selectionAnchor: null });
      },
      openFolderDialog: (folderDialog) => {
        folderDialogGen++;
        set({ folderDialog, menuFor: null, dialog: null, bulkDialog: null });
      },
      closeFolderDialog: () => {
        folderDialogGen++;
        set({ folderDialog: null });
      },

      async createFolder(raw, parentId, then) {
        const folders = api.folders;
        if (!folders) return null;
        const checked = folderName(raw);
        if ('problem' in checked) return t(NAME_PROBLEMS[checked.problem], { max: String(get().limits.name) });
        let made: PageFolder;
        try {
          made = await folders.create(checked.name, parentId);
        } catch (error) {
          return createFailure(error, t, get().limits);
        }
        // The new folder shows where it was made: the search and the filters that could hide it go.
        get().clearFilters();
        set({
          folders: [...get().folders.filter((f) => f.id !== made.id), made],
          folderDialog: null,
          query: '',
        });
        get().showToast(t('folder.created', { name: folderLabel(made, t) }));
        if (then) await get().move(then, made.id, { quiet: true });
        return null;
      },

      async renameFolder(folder, raw) {
        const folders = api.folders;
        if (!folders) return null;
        const startedDialog = get().folderDialog;
        const startedDialogGen = folderDialogGen;
        const ownsDialog = () =>
          startedDialog !== null &&
          startedDialog.kind === 'rename' &&
          startedDialog.id === folder.id &&
          folderDialogGen === startedDialogGen &&
          get().folderDialog === startedDialog;
        const checked = folderName(raw);
        if ('problem' in checked) return t(NAME_PROBLEMS[checked.problem], { max: String(get().limits.name) });
        if (checked.name === folder.name) {
          if (ownsDialog()) set({ folderDialog: null });
          return null;
        }
        const gen = (folderRenameGen.get(folder.id) ?? 0) + 1;
        folderRenameGen.set(folder.id, gen);
        const isCurrentRename = () => folderRenameGen.get(folder.id) === gen;
        const seenSnapshots = snapshots;
        const seenFolder = get().folders.find((f) => f.id === folder.id);
        const seenFolderMut = folderMutations.get(folder.id) ?? 0;
        let saved: PageFolder;
        try {
          saved = await folders.update(folder.id, { name: checked.name }, folder.etag);
        } catch (error) {
          if (!isCurrentRename()) return null;
          if (errorCode(error) === 'folder_stale') void get().reload();
          return renameFailure(error, t, folderLabel(folder, t));
        }
        if (!isCurrentRename()) return null;
        const current = get().folders.find((f) => f.id === folder.id);
        if (!current) {
          if (ownsDialog()) set({ folderDialog: null });
          return null;
        }
        if (!saved || saved.id !== folder.id) {
          void get().reload();
          return renameFailure(new Error('Unexpected folder response.'), t, folderLabel(folder, t));
        }
        const currentEtag = folderEtagNumber(current.etag);
        const savedEtag = folderEtagNumber(saved.etag);
        // A newer revision of this folder is already on screen: do not revert it with an older rename answer.
        if (currentEtag !== null && savedEtag !== null && currentEtag > savedEtag) {
          if (ownsDialog()) set({ folderDialog: null });
          return null;
        }
        const nextName = typeof saved.name === 'string' && saved.name ? saved.name : checked.name;
        const nextEtag = typeof saved.etag === 'string' && saved.etag ? saved.etag : undefined;
        const changedSince =
          snapshots !== seenSnapshots ||
          (folderMutations.get(folder.id) ?? 0) !== seenFolderMut ||
          (seenFolder !== undefined && current !== seenFolder);
        let applied = false;
        if (changedSince) {
          // Preserve newer concurrent fields (e.g. pinned, parentId, description) and advance name + etag
          // when no newer revision or conflicting rename superseded it.
          const baseName = seenFolder?.name ?? folder.name;
          const etagMoved =
            current.etag !== folder.etag &&
            !(currentEtag !== null && savedEtag !== null && savedEtag > currentEtag);
          if (!etagMoved && current.name === baseName) {
            patchFolder(folder.id, {
              name: nextName,
              ...(nextEtag !== undefined ? { etag: nextEtag } : {}),
            });
            applied = true;
          } else {
            void get().reload();
          }
        } else {
          patchFolder(folder.id, saved);
          applied = true;
        }
        if (ownsDialog()) set({ folderDialog: null });
        if (applied) get().showToast(t('folder.renamed', { name: nextName }));
        return null;
      },

      async pinFolder(folder, pinned) {
        if (!api.folders) return;
        patchFolder(folder.id, { pinned });
        try {
          const saved = await api.folders.update(folder.id, { pinned });
          patchFolder(folder.id, saved && saved.id ? saved : { pinned });
        } catch (error) {
          patchFolder(folder.id, { pinned: folder.pinned });
          failed(error);
        }
      },

      async removeFolder(folder) {
        const folders = api.folders;
        if (!folders) return;
        const { artifacts } = get();
        const full = folderHolds(folder.id, get().folders, artifacts);
        const parent = folderIndex(get().folders).parentOf(folder.id);
        try {
          await folders.remove(folder.id, { etag: folder.etag, ...(full ? { contents: 'up' as const } : {}) });
        } catch (error) {
          // Something went into it meanwhile: ask again, saying where what it holds goes.
          if (errorCode(error) === 'folder_not_empty') return set({ folderDialog: { kind: 'delete', id: folder.id, full: true } });
          set({ folderDialog: null });
          if (errorCode(error) === 'folder_shared') {
            void get().reload();
            return get().showToast(t('fs.deleteShared', { name: folderLabel(folder, t) }), 'error');
          }
          if (errorCode(error) === 'folder_stale') void get().reload();
          return get().showToast(deleteFailure(error, t, folderLabel(folder, t)), 'error');
        }
        // What it held is in its parent now.
        const key = selectionKey({ kind: 'folder', id: folder.id });
        const folderChanged = get().folder === folder.id;
        const nextSelected = folderChanged ? [] : get().selected.filter((k) => k !== key);
        set({
          folderDialog: null,
          folders: get().folders.filter((f) => f.id !== folder.id).map((f) => (f.parentId === folder.id ? { ...f, parentId: parent } : f)),
          artifacts: get().artifacts.map((a) => (a.folderId === folder.id ? { ...a, folderId: parent } : a)),
          ...(folderChanged ? { folder: parent } : {}),
          selected: nextSelected,
          ...(folderChanged || get().selectionAnchor === key ? { selectionAnchor: nextSelected[0] ?? null } : {}),
        });
        get().showToast(t('folder.deleted', { name: folderLabel(folder, t) }));
        void get().reload();
      },

      async move(what, to, options) {
        const folders = api.folders;
        if (!folders) return false;
        const { artifacts, limits } = get();
        const before = get().folders;
        // What the person may not move (a site's role or `can`) is not offered; asked anyway, nothing moves.
        const artifact = what.kind === 'artifact' ? artifacts.find((a) => a.id === what.id) : undefined;
        const folder = what.kind === 'folder' ? before.find((f) => f.id === what.id) : undefined;
        if ((artifact && !artifactActs(artifact).move) || (folder && !folder.can.includes('move'))) return false;
        const from = placeOf(what, before, artifacts);
        const refusal = refusalOf(what, to, before, artifacts, limits);
        if (refusal === 'here') return false;
        if (refusal !== null) {
          get().showToast(refusalWords(refusal, t, limits, to === null), 'error');
          return false;
        }
        const title = what.kind === 'artifact' ? (artifact?.title ?? '') : folderLabel(folder, t);
        return (await send({ what, to, from, title, quiet: options?.quiet === true })) === 'ok';
      },

      async confirmMove(publish) {
        const waiting = get().moveConfirm;
        if (waiting === null || waiting.busy) return;
        set({ moveConfirm: { ...waiting, busy: true } });
        const pending = pendingBulkMove;
        if (pending !== null) bulkSending = true;
        const outcome = await send(waiting, waiting.preview.digest, publish, pending ?? undefined);
        if (pending === null) return;
        bulkSending = false;
        if (pendingBulkMove !== pending) return;
        const { remaining, ...progress } = pending;
        if (outcome === 'ok') {
          pendingBulkMove = null;
          await runBulkMove(remaining, { ...progress, moved: progress.moved + 1, done: [...progress.done, selectionKey(waiting.what)] });
        } else if (outcome === 'error') endBulkMove(progress, [waiting.what, ...remaining]);
      },
      cancelMove() {
        const waiting = get().moveConfirm;
        const pending = pendingBulkMove;
        pendingBulkMove = null;
        set({ moveConfirm: null, bulkBusy: false });
        if (pending === null) return;
        // Declined part way: what moved stays moved (this is no undo), the rest stays where it was, and selected.
        const { remaining, ...progress } = pending;
        if (progress.moved > 0) get().showToast(movedAll(progress.moved, progress.to));
        endBulkMove(progress, waiting !== null ? [waiting.what, ...remaining] : remaining);
      },

      shareFolder(folder) {
        if (!folderActs(folder, { share: get().folderShare, links: false }).share) return;
        // A site's library shows the host's own dialog; this computer's shows the folder's sharing on the page.
        if (typeof host.shareFolder === 'function') host.shareFolder(folder);
        else if (get().localFolders) set({ folderDialog: { kind: 'share', id: folder.id }, menuFor: null, dialog: null });
      },

      takeShareStatus(status) {
        const folder = status?.folder;
        if (!folder || typeof folder.id !== 'string') return;
        // Newer than a list asked for before it: the sharing dialog changes the folder past this store.
        localChanges++;
        patchFolder(folder.id, folder);
        const before = get().shareProgress[folder.id] ?? {};
        const merged: Record<string, FolderShareProgress> = { ...before };
        for (const [site, progress] of Object.entries(status.progress ?? {})) {
          const kept = newerProgress(before[site], progress);
          if (kept) merged[site] = kept;
        }
        set({ shareProgress: { ...get().shareProgress, [folder.id]: merged } });
      },

      async describeFolder(folder, text) {
        if (!api.folders) return null;
        const checked = folderDescription(text);
        if ('problem' in checked) return checked.problem === 'too_long' ? t('fs.describeLong', { max: String(FOLDER_DESCRIPTION_MAX) }) : t('fs.describeChars');
        if (checked.description === (folder.description ?? '')) {
          set({ folderDialog: null });
          return null;
        }
        try {
          const saved = await api.folders.update(folder.id, { description: checked.description });
          patchFolder(folder.id, saved && saved.id ? saved : { description: checked.description });
        } catch (error) {
          return t('action.failed', { message: (error as Error).message });
        }
        set({ folderDialog: null });
        get().showToast(t('fs.described'));
        return null;
      },

      async instructFolder(folder, text) {
        if (!api.folders) return null;
        const checked = folderInstructions(text);
        if ('problem' in checked) return checked.problem === 'too_long' ? t('fs.instructLong', { max: String(FOLDER_INSTRUCTIONS_MAX) }) : t('fs.instructChars');
        if (checked.instructions !== (folder.instructions ?? '')) {
          try {
            const write = (etag: string) => api.folders!.update(folder.id, { instructions: checked.instructions }, etag);
            const saved = await write(folder.etag).catch(async (error: unknown) => {
              if (errorCode(error) !== 'folder_stale') throw error;
              // The list is read again either way: opened again, the dialog has the current text. When something else of
              // the folder changed, and not the text the person read, theirs is saved over that one.
              await get().reload();
              const now = get().folders.find((f) => f.id === folder.id);
              if (!now || now.etag === folder.etag || (now.instructions ?? '') !== (folder.instructions ?? '')) throw error;
              return write(now.etag);
            });
            // A cleared text is absent from the answer: set it either way.
            patchFolder(folder.id, { ...(saved && saved.id ? saved : {}), instructions: checked.instructions || undefined });
          } catch (error) {
            if (errorCode(error) === 'folder_stale') return t('fs.instructStale');
            return t('action.failed', { message: (error as Error).message });
          }
          get().showToast(t('fs.instructed'));
        }
        set({ folderDialog: null });
        return null;
      },

      async setFolderHome(folder, artifact) {
        const saved = await updateFolder(folder, { home: artifact ? artifact.id : null });
        if (!saved) return;
        get().showToast(artifact ? t('fs.homeSet', { title: artifact.title, folder: folderLabel(folder, t) }) : t('fs.homeUnset', { folder: folderLabel(folder, t) }));
      },

      async setFolderFollow(folder, follow) {
        if (folder.follow === follow) return;
        const saved = await updateFolder(folder, { follow });
        if (saved) get().showToast(t('fs.followSet', { name: folderLabel(folder, t), what: t(`fs.follow.${follow}`) }));
      },

      async setExcluded(folder, site, artifact, exclude) {
        try {
          const status = await folderCall<FolderShareStatus>('folders.share.exclude', { body: { id: folder.id, site, [exclude ? 'exclude' : 'include']: [artifact.id] } });
          get().takeShareStatus(status);
          const words = { title: artifact.title, folder: folderLabel(folder, t), site: siteLabel(t, site) };
          get().showToast(exclude ? t('fs.excludedDone', words) : t('fs.includedDone', words));
        } catch (error) {
          failed(error);
        }
      },

      async sendFolder(folder, site) {
        const key = `${folder.id} ${site}`;
        if (get().sending[key]) return;
        set({ sending: { ...get().sending, [key]: true } });
        try {
          const status = await folderCall<FolderShareStatus>('folders.share', { body: { id: folder.id, site, update: true } });
          get().takeShareStatus(status);
          get().showToast(t('fs.sent', { site: siteLabel(t, site) }));
        } catch (error) {
          get().showToast(t('fs.failed', { error: (error as Error).message }), 'error');
        } finally {
          const { [key]: _done, ...rest } = get().sending;
          set({ sending: rest });
        }
      },

      async folderFromProject(project) {
        const folders = api.folders;
        if (!folders || !get().localFolders) return;
        const checked = folderName(projectName(project));
        const name = 'problem' in checked ? t('folder.untitled') : checked.name;
        let made: PageFolder;
        try {
          made = await folders.create(name, null, { source: { kind: 'project', project }, follow: 'suggest' });
        } catch (error) {
          get().showToast(t('fs.fromProjectFailed', { project: projectName(project), message: (error as Error).message }), 'error');
          return;
        }
        // The project's filter goes with it: the folder's page lists what it holds.
        get().clearFilters();
        set({ folders: [...get().folders.filter((f) => f.id !== made.id), made], query: '' });
        await get().reload();
        get().openFolder(made.id);
        get().showToast(t('fs.fromProjectDone', { project: projectName(project), name: folderLabel(made, t) }));
      },

      async copyUrl(url) {
        try {
          await host.copy(url);
          get().showToast(t('toast.copied'));
        } catch (error) {
          failed(error);
        }
      },

      async copyFolderLink(folder) {
        const link = host.folderLink?.(folder.id);
        if (!link) return;
        try {
          await host.copy(link);
          get().showToast(t('toast.copied'));
        } catch (error) {
          failed(error);
        }
      },

      watchThumbnails() {
        const controller = new AbortController();
        watching = controller;
        pump();
        return () => {
          controller.abort(new Error('the page closed'));
          if (watching === controller) watching = null;
        };
      },

      setSelected(keys, anchor) {
        const next = [...new Set(keys)];
        const currentAnchor = get().selectionAnchor;
        const nextAnchor =
          anchor !== undefined
            ? anchor
            : next.length === 0
              ? null
              : currentAnchor && next.includes(currentAnchor)
                ? currentAnchor
                : (next[0] ?? null);
        set({ selected: next, selectionAnchor: nextAnchor });
      },

      clearSelection() {
        if (get().selected.length === 0 && get().selectionAnchor === null) return;
        set({ selected: [], selectionAnchor: null });
      },

      toggleSelected(key) {
        const next = toggleSelection(get().selected, key);
        set({
          selected: next,
          selectionAnchor: next.length === 0 ? null : next.includes(key) ? key : (get().selectionAnchor && next.includes(get().selectionAnchor!) ? get().selectionAnchor : (next[0] ?? null)),
        });
      },

      selectRange(orderedKeys, targetKey, additive = false) {
        const anchor = get().selectionAnchor;
        const next = rangeSelection(orderedKeys, anchor, targetKey, additive, get().selected);
        const nextAnchor =
          next.length === 0
            ? null
            : anchor !== null && orderedKeys.includes(anchor)
              ? anchor
              : targetKey;
        set({ selected: next, selectionAnchor: nextAnchor });
      },

      selectAllVisible(orderedKeys) {
        const next = [...new Set(orderedKeys)];
        set({ selected: next, selectionAnchor: next[0] ?? null });
      },

      openBulkDialog: (bulkDialog) => set({ bulkDialog, menuFor: null, dialog: null, folderDialog: null }),
      closeBulkDialog: () => set({ bulkDialog: null }),

      async bulkPin(subjects, pinned) {
        if (get().bulkBusy || subjects.length === 0) return;
        const artifactIds = new Set<string>();
        const folderIds = new Set<string>();
        for (const subject of subjects) {
          if (subject.kind === 'artifact') artifactIds.add(subject.id);
          else folderIds.add(subject.id);
        }
        const artifacts = get().artifacts.filter((a) => artifactIds.has(a.id));
        const folders = api.folders ? get().folders.filter((f) => folderIds.has(f.id)) : [];
        const total = artifacts.length + folders.length;
        if (total === 0) return;

        set({
          bulkBusy: true,
          artifacts: get().artifacts.map((a) => (artifactIds.has(a.id) ? { ...a, pinned } : a)),
          folders: get().folders.map((f) => (folderIds.has(f.id) ? { ...f, pinned } : f)),
        });

        try {
          const ops: Promise<unknown>[] = [
            ...artifacts.map((a) => api.update(a.id, { pinned })),
            ...folders.map((f) => api.folders!.update(f.id, { pinned })),
          ];
          const results = await Promise.allSettled(ops);
          const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (rejected) {
            get().showToast(t('bulk.partialFailed', { message: (rejected.reason as Error)?.message ?? String(rejected.reason) }), 'error');
          } else {
            get().showToast(
              pinned
                ? t(total === 1 ? 'bulk.pinnedOne' : 'bulk.pinned', { count: String(total) })
                : t(total === 1 ? 'bulk.unpinnedOne' : 'bulk.unpinned', { count: String(total) }),
            );
          }
          await get().reload();
        } finally {
          set({ bulkBusy: false });
        }
      },

      async bulkMove(subjects, to) {
        if (!api.folders || get().bulkBusy || subjects.length === 0) return;
        set({ bulkDialog: null });
        const items = outermostSubjects(subjects, get().folders, get().artifacts);
        await runBulkMove(items, { to, moved: 0, total: items.length, done: [], view: views });
      },

      async bulkRemove(subjects) {
        if (get().bulkBusy || subjects.length === 0) return;
        const { artifacts: allArtifacts, folders: allFolders, localFolders } = get();
        const index = folderIndex(allFolders);
        const artifacts = subjects
          .filter((s) => s.kind === 'artifact')
          .map((s) => allArtifacts.find((a) => a.id === s.id))
          .filter((a): a is PageArtifact => a !== undefined && artifactActs(a).delete);
        const folders = subjects
          .filter((s) => s.kind === 'folder')
          .map((s) => allFolders.find((f) => f.id === s.id))
          .filter(
            (f): f is PageFolder =>
              f !== undefined && folderActs(f, { share: false, links: false }).delete && !(localFolders && deleteBlocked(allFolders, f.id)),
          )
          .sort((a, b) => index.path(b.id).length - index.path(a.id).length);

        if (artifacts.length === 0 && folders.length === 0) {
          set({ bulkDialog: null });
          return;
        }

        set({ bulkBusy: true });
        let deleted = 0;
        let firstError: unknown = null;
        try {
          for (const artifact of artifacts) {
            try {
              await api.remove(artifact.id);
              deleted++;
              set({ artifacts: get().artifacts.filter((a) => a.id !== artifact.id) });
            } catch (error) {
              if (firstError === null) firstError = error;
            }
          }
          if (api.folders) {
            for (const folder of folders) {
              const parent = folderIndex(get().folders).parentOf(folder.id);
              const full = folderHolds(folder.id, get().folders, get().artifacts);
              try {
                try {
                  await api.folders.remove(folder.id, { etag: folder.etag, ...(full ? { contents: 'up' as const } : {}) });
                } catch (error) {
                  if (errorCode(error) === 'folder_not_empty') {
                    await api.folders.remove(folder.id, { etag: folder.etag, contents: 'up' });
                  } else {
                    throw error;
                  }
                }
                deleted++;
                const folderChanged = get().folder === folder.id;
                set({
                  folders: get().folders.filter((f) => f.id !== folder.id).map((f) => (f.parentId === folder.id ? { ...f, parentId: parent } : f)),
                  artifacts: get().artifacts.map((a) => (a.folderId === folder.id ? { ...a, folderId: parent } : a)),
                  ...(folderChanged ? { folder: parent } : {}),
                });
              } catch (error) {
                if (firstError === null) firstError = error;
              }
            }
          }
          const copied = get().copiedArtifact;
          const copiedDeleted = copied !== null && artifacts.some((a) => a.id === copied.id) && !get().artifacts.some((a) => a.id === copied.id);
          set({
            bulkDialog: null,
            selected: [],
            selectionAnchor: null,
            ...(copiedDeleted ? { copiedArtifact: null } : {}),
          });
          if (firstError !== null) {
            get().showToast(t('bulk.partialFailed', { message: (firstError as Error)?.message ?? String(firstError) }), 'error');
          } else if (deleted > 0) {
            get().showToast(t(deleted === 1 ? 'bulk.deletedOne' : 'bulk.deleted', { count: String(deleted) }));
          }
          await get().reload();
        } finally {
          set({ bulkBusy: false });
        }
      },
    };
  });
}

const StoreContext = createContext<StoreApi<PageStore> | null>(null);

/** Hands a page store to the components below. */
export function StoreProvider({ store, children }: { store: StoreApi<PageStore>; children: ReactNode }) {
  return createElement(StoreContext.Provider, { value: store }, children);
}

/** A slice of the page store. */
export function usePage<T>(select: (state: PageStore) => T): T {
  const store = useContext(StoreContext);
  if (store === null) throw new Error('usePage needs a StoreProvider');
  return useZustand(store, select);
}
