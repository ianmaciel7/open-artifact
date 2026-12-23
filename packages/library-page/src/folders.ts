/**
 * The library's folders on the page: what a view lists (the home page, a folder's page, a search), the time a folder
 * sorts by, the four places of a folder card's picture, the places Move to offers, and the page's words for a refusal
 * or a failure. Pure functions of the artifacts, the folders and what the person picked; the rules of the tree (names,
 * order, levels, where something may move) are the protocol's (`folders.ts` there), not repeated here. No DOM or React,
 * so the tests run it in Node.
 */
import { compareFolders, folderMatches, folderTree, moveRefusal, type FolderLimits, type FolderMoveSubject, type MoveRefusal } from '@openartifactsai/protocol';
import { folderAccess, isTheirs, sharingKnown, type FolderAccess } from './access.ts';
import { isFiltered, sortArtifacts, visibleArtifacts, type ListQuery, type Sort } from './filters.ts';
import type { Key, Translate } from './i18n.ts';
import { errorCode, type PageArtifact, type PageFolder } from './library/routes.ts';

/** What is moved: an artifact or a folder, by id. */
export interface MoveSubject {
  kind: 'artifact' | 'folder';
  id: string;
}

/** One entry of a list: a folder (with the time it sorts by) or an artifact. */
export type Entry = { kind: 'folder'; folder: PageFolder; at: string } | { kind: 'artifact'; artifact: PageArtifact };

/**
 * What a view lists. `mixed`: no search and no filter, the folders and artifacts directly in the view in one list.
 * `found`: a search or a filter, everything in the view's reach (the whole library on the home page, the folder's
 * subtree on its page) flat, folders (by name, only for a search with no filter) above artifacts.
 */
export type Listing = { kind: 'mixed'; entries: Entry[] } | { kind: 'found'; folders: PageFolder[]; artifacts: PageArtifact[] };

/** The tree's lookups: folders by id, and the folder each folder and artifact is in (null: the top level). */
export interface FolderIndex {
  byId: Map<string, PageFolder>;
  /** A folder's parent as the page reads it: null at the top level, or when its parent is not in the list. */
  parentOf(id: string): string | null;
  /** The folder an artifact is in: null at the top level, or when its folder is not in the list. */
  folderOf(artifact: Pick<PageArtifact, 'folderId'>): string | null;
  /** The folder and every folder inside it, at any level. */
  subtree(id: string): Set<string>;
  /** The folders a folder is in, from the top level down to its parent. */
  path(id: string): PageFolder[];
}

export function folderIndex(folders: readonly PageFolder[]): FolderIndex {
  const byId = new Map<string, PageFolder>();
  for (const folder of folders) if (!byId.has(folder.id)) byId.set(folder.id, folder);
  const parentOf = (id: string) => {
    const parent = byId.get(id)?.parentId ?? null;
    return parent !== null && parent !== id && byId.has(parent) ? parent : null;
  };
  const children = new Map<string | null, string[]>();
  for (const id of byId.keys()) {
    const parent = parentOf(id);
    const list = children.get(parent);
    if (list) list.push(id);
    else children.set(parent, [id]);
  }
  return {
    byId,
    parentOf,
    folderOf: (artifact) => (artifact.folderId && byId.has(artifact.folderId) ? artifact.folderId : null),
    subtree(id) {
      const found = new Set<string>([id]);
      const queue = [id];
      while (queue.length) for (const child of children.get(queue.pop()!) ?? []) if (!found.has(child)) found.add(child), queue.push(child);
      return found;
    },
    path(id) {
      const out: PageFolder[] = [];
      const seen = new Set<string>([id]);
      for (let at = parentOf(id); at !== null && !seen.has(at); at = parentOf(at)) {
        seen.add(at);
        out.unshift(byId.get(at)!);
      }
      return out;
    },
  };
}

/** The artifact field a time sort reads. */
const FIELD: Record<Exclude<Sort, 'name'>, 'openedAt' | 'updatedAt' | 'createdAt'> = { opened: 'openedAt', updated: 'updatedAt', created: 'createdAt' };

/**
 * The time each folder sorts by: its own (`updatedAt`; `createdAt` for the Date created sort) or, when later, that of
 * the latest artifact anywhere inside it (`openedAt` or `updatedAt`, as the sort reads artifacts), so a folder comes
 * forward with what was last done in it. Date created reads the folder's own only.
 */
export function folderTimes(folders: readonly PageFolder[], artifacts: readonly PageArtifact[], sort: Sort, index = folderIndex(folders)): Map<string, string> {
  const times = new Map<string, string>();
  for (const folder of index.byId.values()) times.set(folder.id, sort === 'created' ? folder.createdAt : folder.updatedAt || folder.createdAt);
  if (sort === 'created' || sort === 'name') return times;
  const field = FIELD[sort];
  for (const artifact of artifacts) {
    const seen = new Set<string>();
    for (let at = index.folderOf(artifact); at !== null && !seen.has(at); at = index.parentOf(at)) {
      seen.add(at);
      if (artifact[field] > (times.get(at) ?? '')) times.set(at, artifact[field]);
    }
  }
  return times;
}

/** What {@link listing} needs besides {@link ListQuery}: the folder on screen (null: the home page). */
export interface FolderListQuery extends ListQuery {
  folder: string | null;
}

/**
 * What a view lists ({@link Listing}). The artifacts are filtered, searched and sorted as {@link visibleArtifacts} does;
 * in a `mixed` list pinned folders come first, then folders and artifacts merged by the sort (a folder by
 * {@link folderTimes}, by name for the Name sort).
 */
export function listing(artifacts: readonly PageArtifact[], folders: readonly PageFolder[], query: FolderListQuery): Listing {
  const index = folderIndex(folders);
  const { folder, filters, locale } = query;
  const plain = !query.query.trim() && !isFiltered(filters);
  if (!plain) {
    const reach = folder === null ? null : index.subtree(folder);
    const scope = reach === null ? artifacts : artifacts.filter((a) => {
      const at = index.folderOf(a);
      return at !== null && reach.has(at);
    });
    const found = isFiltered(filters)
      ? []
      : [...index.byId.values()].filter((f) => f.id !== folder && (reach === null || reach.has(f.id)) && folderMatches(f.name, query.query)).sort((a, b) => compareFolders(a, b, locale));
    return { kind: 'found', folders: found, artifacts: visibleArtifacts(scope, query) };
  }
  const here = visibleArtifacts(
    artifacts.filter((a) => index.folderOf(a) === folder),
    query,
  );
  const times = folderTimes(folders, artifacts, filters.sort, index);
  const inHere = [...index.byId.values()].filter((f) => index.parentOf(f.id) === folder && f.id !== folder);
  type FolderEntry = Extract<Entry, { kind: 'folder' }>;
  const entry = (f: PageFolder): FolderEntry => ({ kind: 'folder', folder: f, at: times.get(f.id) ?? '' });
  const pinned = inHere.filter((f) => f.pinned).sort((a, b) => compareFolders(a, b, locale)).map(entry);
  const rest = inHere.filter((f) => !f.pinned).map(entry);
  const sort = filters.sort;
  // Newest first, or by name: the artifacts come in that order already, the folders are merged in.
  const before = (f: FolderEntry, a: PageArtifact) => (sort === 'name' ? (f.folder.name || '\uffff').localeCompare(a.title, locale) <= 0 : f.at >= a[FIELD[sort]]);
  rest.sort((a, b) => (sort === 'name' || a.at === b.at ? compareFolders(a.folder, b.folder, locale) : a.at < b.at ? 1 : -1));
  const merged: Entry[] = [...pinned];
  let i = 0;
  for (const artifact of here) {
    while (i < rest.length && before(rest[i]!, artifact)) merged.push(rest[i++]!);
    merged.push({ kind: 'artifact', artifact });
  }
  merged.push(...rest.slice(i));
  return { kind: 'mixed', entries: merged };
}

/** One place of a folder card's picture: an artifact, a folder inside it, the count of the rest, or an empty place. */
export type Cell = { kind: 'artifact'; artifact: PageArtifact } | { kind: 'folder'; folder: PageFolder } | { kind: 'more'; count: number } | { kind: 'free' };

/**
 * A folder card's four places: the artifacts directly in it, last edited first, then the folders in it by name to
 * fill the four; with more than four in all, three and the count of the rest (`+N`); with fewer, empty places.
 */
export function folderCells(id: string, folders: readonly PageFolder[], artifacts: readonly PageArtifact[], locale?: string): Cell[] {
  const index = folderIndex(folders);
  const inside = sortArtifacts(artifacts.filter((a) => index.folderOf(a) === id), 'updated', locale ?? 'en');
  const children = [...index.byId.values()].filter((f) => f.id !== id && index.parentOf(f.id) === id).sort((a, b) => compareFolders(a, b, locale));
  const all: Cell[] = [...inside.map((artifact) => ({ kind: 'artifact', artifact }) as const), ...children.map((folder) => ({ kind: 'folder', folder }) as const)];
  if (all.length > 4) return [...all.slice(0, 3), { kind: 'more', count: all.length - 3 }];
  while (all.length < 4) all.push({ kind: 'free' });
  return all;
}

/** Whether a folder holds anything: an artifact or a folder. */
export function folderHolds(id: string, folders: readonly PageFolder[], artifacts: readonly PageArtifact[]): boolean {
  const index = folderIndex(folders);
  return artifacts.some((a) => index.folderOf(a) === id) || [...index.byId.values()].some((f) => f.id !== id && index.parentOf(f.id) === id);
}

/** Where something is now: the folder an artifact is in, or a folder's parent (null: the top level). */
export function placeOf(what: MoveSubject, folders: readonly PageFolder[], artifacts: readonly PageArtifact[]): string | null {
  const index = folderIndex(folders);
  if (what.kind === 'folder') return index.parentOf(what.id);
  const artifact = artifacts.find((a) => a.id === what.id);
  return artifact ? index.folderOf(artifact) : null;
}

/**
 * {@link moveRefusal}, and on a site's library one more: a folder of the person's own does not go into someone else's
 * (`closed`), whose tree has one owner.
 */
function refusalIn(folders: readonly PageFolder[], byId: Map<string, PageFolder>, limits: FolderLimits, subject: FolderMoveSubject, to: string | null): MoveRefusal | null {
  const refusal = moveRefusal(folders, limits, subject, to);
  if (refusal !== null || subject.kind !== 'folder' || to === null) return refusal;
  const target = byId.get(to);
  const moved = byId.get(subject.id);
  return target?.owner !== undefined && target.owner.id !== moved?.owner?.id ? 'closed' : null;
}

const subjectOf = (what: MoveSubject, folders: readonly PageFolder[], artifacts: readonly PageArtifact[]): FolderMoveSubject =>
  what.kind === 'folder' ? { kind: 'folder', id: what.id } : { kind: 'artifact', folderId: placeOf(what, folders, artifacts) };

/** Why a move cannot be made ({@link moveRefusal}), for something on the page. */
export function refusalOf(what: MoveSubject, to: string | null, folders: readonly PageFolder[], artifacts: readonly PageArtifact[], limits: FolderLimits): MoveRefusal | null {
  return refusalIn(folders, folderIndex(folders).byId, limits, subjectOf(what, folders, artifacts), to);
}

/** One place Move to offers: No folder (`id: null`) or a folder, how deep it is, its path, and why it cannot be chosen. */
export interface MoveOption {
  id: string | null;
  name: string;
  /** 0 for No folder, 1 at the top level (of the person's own tree, or of a tree shared with them). */
  level: number;
  /** The names of the folders it is in, from the top level down. */
  path: string[];
  refusal: MoveRefusal | null;
  /** The person's own folders (and No folder), or the folders shared with them, listed after under a heading. */
  group: 'mine' | 'theirs';
  /** Whose folder it is, in the `theirs` group. */
  owner?: string;
  /** Its mark ({@link folderAccess}); none for No folder, and where the library does not say who can open a folder. */
  access: FolderAccess | null;
}

/**
 * The places Move to offers for `what`: No folder, then the person's own folders depth first, each level by name, then
 * the folders shared with them (`theirs`, a site's library only) the same way, with the reason each one cannot be
 * chosen. With a query, those whose name holds it (No folder when its words start with it).
 */
export function moveOptions(
  what: MoveSubject,
  folders: readonly PageFolder[],
  artifacts: readonly PageArtifact[],
  limits: FolderLimits,
  options: { query?: string; noFolder: string; locale?: string },
): MoveOption[] {
  const index = folderIndex(folders);
  const subject = subjectOf(what, folders, artifacts);
  const known = sharingKnown(folders);
  const tree = (list: readonly PageFolder[], group: MoveOption['group']): MoveOption[] =>
    folderTree(list, options.locale).map(({ folder, level }) => {
      const f = index.byId.get(folder.id)!;
      return {
        id: f.id,
        name: f.name,
        level,
        path: index.path(f.id).map((p) => p.name),
        refusal: refusalIn(folders, index.byId, limits, subject, f.id),
        group,
        ...(f.owner ? { owner: f.owner.name } : {}),
        access: folderAccess(f, known),
      };
    });
  const all: MoveOption[] = [
    { id: null, name: options.noFolder, level: 0, path: [], refusal: refusalIn(folders, index.byId, limits, subject, null), group: 'mine', access: null },
    ...tree(folders.filter((f) => !isTheirs(f)), 'mine'),
    ...tree(folders.filter(isTheirs), 'theirs'),
  ];
  const query = (options.query ?? '').trim();
  if (!query) return all;
  const fold = (text: string) => text.normalize('NFKC').toLowerCase();
  return all.filter((option) => (option.id === null ? fold(option.name).startsWith(fold(query)) : folderMatches(option.name, query)));
}

/** The page's words for why a place cannot be chosen; `top`: the place is the top level (No folder). */
export function refusalWords(refusal: MoveRefusal, t: Translate, limits: FolderLimits, top = false): string {
  switch (refusal) {
    case 'here':
      return t(top ? 'folder.why.hereTop' : 'folder.why.here');
    case 'self':
      return t('folder.why.self');
    case 'inside':
      return t('folder.why.inside');
    case 'too_deep':
      return t('folder.why.tooDeep', { max: String(limits.depth) });
    case 'full':
      return t('folder.why.full');
    default:
      return t('folder.why.closed');
  }
}

/** A folder's name as the page shows it: Untitled folder for none. */
export const folderLabel = (folder: Pick<PageFolder, 'name'> | undefined, t: Translate): string => folder?.name || t('folder.untitled');

/** The page's words for a name the folder routes refuse, by `folderName`'s problem. */
export const NAME_PROBLEMS: Record<'empty' | 'characters' | 'too_long', Key> = {
  empty: 'folder.nameEmpty',
  characters: 'folder.nameChars',
  too_long: 'folder.nameLong',
};

/** What the page says when making a folder fails, by the daemon's code. */
export function createFailure(error: unknown, t: Translate, limits: FolderLimits): string {
  switch (errorCode(error)) {
    case 'folder_name_invalid':
      return t('folder.nameInvalid');
    case 'not_found':
      return t('folder.parentMissing');
    case 'folder_full':
      return t('folder.parentFull');
    case 'folder_depth_limit':
      return t('folder.parentDeep', { max: String(limits.depth) });
    case 'folder_limit':
      return t('folder.limit', { max: String(limits.folders) });
    default:
      return t('folder.createFailed', { message: (error as Error)?.message ?? String(error) });
  }
}

/** What the page says when renaming a folder fails, by the daemon's code. */
export function renameFailure(error: unknown, t: Translate, what: string): string {
  switch (errorCode(error)) {
    case 'folder_name_invalid':
      return t('folder.nameInvalid');
    case 'folder_stale':
      return t('folder.renameStale', { what });
    default:
      return t('folder.renameFailed', { what, message: (error as Error)?.message ?? String(error) });
  }
}

/** What the page says when a move fails, by the daemon's code. */
export function moveFailure(error: unknown, t: Translate, what: string, limits: FolderLimits): string {
  const why = (() => {
    switch (errorCode(error)) {
      case 'moved_elsewhere':
        return t('folder.fail.elsewhere');
      case 'not_found':
        return t('folder.fail.notFound');
      case 'folder_full':
        return t('folder.fail.full');
      case 'folder_cycle':
        return t('folder.why.self');
      case 'folder_depth_limit':
        return t('folder.why.tooDeep', { max: String(limits.depth) });
      case 'folder_closed':
        return t('folder.fail.closed');
      case 'move_preview_required':
        return t('folder.fail.access');
      case 'move_preview_stale':
        return t('folder.fail.changing');
      default:
        return '';
    }
  })();
  return why ? t('folder.moveFailed', { what, why }) : t('folder.moveFailedOther', { what, message: (error as Error)?.message ?? String(error) });
}

/** What the page says when deleting a folder fails, by the daemon's code. */
export function deleteFailure(error: unknown, t: Translate, what: string): string {
  if (errorCode(error) === 'folder_stale') return t('folder.deleteStale', { what });
  return t('folder.deleteFailed', { what, message: (error as Error)?.message ?? String(error) });
}

/** A popup (a menu) as the page holds it: what it is, and the folder on screen when it opened (null: the top level). */
export interface HeldPopup<P> {
  popup: P;
  at: string | null;
}

/**
 * The popup still on screen with folder `folder` showing: a menu opened over another folder's page (or the top level)
 * goes when the host opens a folder from outside (its address, Back), as it goes when the person opens one on the page.
 */
export function popupOn<P>(held: HeldPopup<P> | null, folder: string | null): P | null {
  return held !== null && held.at === folder ? held.popup : null;
}

/**
 * What a folder's page holds of its own, where a right click (or the keyboard's menu key) does not open the folder's
 * background menu: an item, which has its own menu, a control, a field (its own text menu) or a menu or dialog.
 */
export const NOT_BACKGROUND =
  '.oa-item, [draggable="true"], button, a, input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="dialog"], .oa-tile, .oa-path, .oa-fs-strip, .oa-bulk-bar, .oa-tools, .oa-tabbar, .oa-toast, .oa-peek';

/** Whether a context menu event on a folder's page landed on its blank background (nothing has taken it already). */
export function onBackground(event: { defaultPrevented: boolean; target: unknown }): boolean {
  if (event.defaultPrevented) return false;
  const target = event.target as { closest?(selector: string): unknown } | null;
  if (target === null || typeof target?.closest !== 'function') return false;
  return target.closest(NOT_BACKGROUND) === null;
}

/**
 * What the background menu of the folder on screen offers: new artifacts (the app can start a session and the folder
 * takes artifacts) and New folder (the host has folders and the folder takes folders). Null, so no menu (and the
 * browser's own shows), when it offers nothing or the folder's record has not been read, since what it allows is not
 * known yet.
 */
export function backgroundCreate(
  folder: Pick<PageFolder, 'can'> | undefined,
  options: { canCreate: boolean; hasFolders: boolean },
): { artifacts: boolean; folders: boolean } | null {
  if (folder === undefined || !options.hasFolders) return null;
  const artifacts = options.canCreate && folder.can.includes('add_artifact');
  const folders = folder.can.includes('add_child');
  return artifacts || folders ? { artifacts, folders } : null;
}
