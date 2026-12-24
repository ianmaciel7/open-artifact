/**
 * The daemon's Library API answers, in the page's shapes (routes.ts): what a host's routes answer the page with.
 */
import { FOLDER_LIMITS, webShareAccountUrl } from '@openartifactsai/protocol';
import type { ArtifactRole, ArtifactView, FolderSource, FolderView, TypeView } from '@openartifactsai/protocol';
import type { ArtifactList, DeleteAnswer, FolderList, ImportedArtifact, OpenAnswer, PageArtifact, PageFolder, PageShare, TypeTile } from './routes.ts';

/**
 * The version a thumbnail was taken at. The daemon names it either by the stamp itself or by a URL carrying it as `v`
 * (`/api/open-artifacts.artifacts.thumbnail?id=…&v=…`).
 */
export function thumbnailStamp(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !value.startsWith('/')) return value;
  try {
    return new URL(value, 'http://localhost').searchParams.get('v') ?? value;
  } catch {
    return value;
  }
}

/** The sites an artifact is shared on, as the page keeps them: the site, how, and the link; anything else dropped. */
function sharesOf(shares: readonly unknown[]): PageShare[] {
  const out: PageShare[] = [];
  for (const raw of shares) {
    if (!raw || typeof raw !== 'object') continue;
    const share = raw as { site?: unknown; sync?: unknown; url?: unknown };
    if (typeof share.site !== 'string' || !share.site) continue;
    out.push({ site: share.site, sync: share.sync === 'snapshot' ? 'snapshot' : 'live', url: typeof share.url === 'string' && share.url ? share.url : null });
  }
  return out;
}

/** One artifact of the daemon's library as the page reads one; `harness` is the host's: an owner of it is its session. */
export function pageView(a: Partial<ArtifactView>, harness: string): PageArtifact {
  const created = a.createdAt ?? '';
  const owner = a.owner ?? null;
  return {
    id: a.id ?? '',
    root: a.root ?? '',
    project: a.project ?? '',
    type: a.type ?? '',
    typeTitle: a.typeTitle ?? a.type ?? '',
    sessionId: owner?.harness === harness && typeof owner.session === 'string' ? owner.session : '',
    ownerStatus: owner ? (owner.live === false ? 'offline' : (owner.status ?? null)) : null,
    title: a.title ?? '',
    openedAt: a.openedAt ?? created,
    createdAt: created,
    updatedAt: a.contentAt ?? a.updatedAt ?? created,
    pinned: !!a.pinned,
    shared: !!a.shared,
    ...(Array.isArray(a.shares) ? { shares: sharesOf(a.shares) } : {}),
    webShare: a.webShare?.url ? { url: a.webShare.url, manage: webShareAccountUrl(a.webShare.endpoint) } : null,
    thumbnail: thumbnailStamp(a.thumbnail),
    ...(a.thumbnailPicked ? { picked: true } : {}),
    openable: !a.typeMissing,
    viewUrl: a.view_url ?? '',
    folderId: typeof a.folderId === 'string' && a.folderId ? a.folderId : null,
    ...(isRole(a.role) ? { role: a.role } : {}),
  };
}

const ROLES: readonly string[] = ['owner', 'editor', 'commenter', 'viewer'];
const isRole = (role: unknown): role is ArtifactRole => typeof role === 'string' && ROLES.includes(role);

/**
 * The import route's answer (`artifacts.import` with a `url`) as the page reads it: the copy ({@link pageView}), with
 * the daemon's `notes` when it sent any (a list of sentences, only when not empty).
 */
export function importedView(a: Partial<ArtifactView> & { notes?: unknown }, harness: string): ImportedArtifact {
  const view = pageView(a, harness);
  const notes = Array.isArray(a.notes) ? a.notes.filter((note): note is string => typeof note === 'string' && note !== '') : [];
  return notes.length ? { ...view, notes } : view;
}

/** The installed types a new session can make one of, as the page's tiles read them. */
export function typeTiles(types: Partial<TypeView>[]): TypeTile[] {
  return types
    .filter((t) => typeof t.id === 'string' && t.enabled !== false && t.runnable !== false && !t.shadowedBy && !(t.problems?.length))
    .map((t) => ({ id: t.id!, title: t.title || t.id!, description: t.description ?? '' }));
}

/** The list route's answer, from the Library API's artifacts and types. */
export function artifactList(list: { artifacts?: ArtifactView[] }, types: { types?: TypeView[] }, harness: string): ArtifactList {
  return { artifacts: (list.artifacts ?? []).map((a) => pageView(a, harness)), types: typeTiles(types.types ?? []) };
}

/** The open route's answer, from the Library API's open and the artifact (as {@link pageView} reads it). */
export function openAnswer(opened: { view_url?: string }, view: PageArtifact): OpenAnswer {
  return { url: opened.view_url ?? view.viewUrl, sessionId: view.sessionId, title: view.title };
}

/** The delete route's answer, from the Library API's delete of `id`. */
export function deleteAnswer(out: { deleted?: string; folderKept?: string }, id: string): DeleteAnswer {
  return { trash: out.deleted ?? id, path: out.folderKept ?? '' };
}

/** A folder's source as the daemon sends it: a project, or an agent session. */
const isSource = (value: unknown): value is FolderSource => {
  if (!value || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; project?: unknown; harness?: unknown; session?: unknown };
  return (v.kind === 'project' && typeof v.project === 'string') || (v.kind === 'session' && typeof v.harness === 'string' && typeof v.session === 'string');
};

/**
 * The folders route's answer, from the Library API's `folders` (`{ folders, limits }`): folders without an id left out,
 * and the protocol's limits for any the daemon did not send. A site's `role` and `owner` are kept when they are well
 * formed; this computer's own library sends neither, and sends a folder's source, follow, suggestions and shares.
 */
export function folderList(answer: { folders?: Partial<FolderView>[]; limits?: Partial<FolderList['limits']> }): FolderList {
  const folders: PageFolder[] = [];
  for (const f of answer.folders ?? []) {
    if (typeof f.id !== 'string' || !f.id) continue;
    folders.push({
      id: f.id,
      name: typeof f.name === 'string' ? f.name : '',
      parentId: typeof f.parentId === 'string' && f.parentId ? f.parentId : null,
      path: Array.isArray(f.path) ? f.path : [],
      createdAt: f.createdAt ?? '',
      updatedAt: f.updatedAt ?? f.createdAt ?? '',
      pinned: !!f.pinned,
      etag: typeof f.etag === 'string' ? f.etag : String(f.etag ?? ''),
      shared: !!f.shared,
      can: Array.isArray(f.can) ? f.can : ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'],
      ...(isRole(f.role) ? { role: f.role } : {}),
      ...(f.owner && typeof f.owner === 'object' && typeof f.owner.id === 'string' && f.owner.id
        ? { owner: { id: f.owner.id, name: typeof f.owner.name === 'string' ? f.owner.name : '' } }
        : {}),
      ...(typeof f.description === 'string' && f.description ? { description: f.description } : {}),
      ...(typeof f.instructions === 'string' && f.instructions ? { instructions: f.instructions } : {}),
      ...(typeof f.home === 'string' || f.home === null ? { home: f.home } : {}),
      // This computer's library: its source and what it does with the source's new artifacts, the suggestions, and
      // where it is shared.
      ...(isSource(f.source) ? { source: f.source } : {}),
      ...(f.follow === 'off' || f.follow === 'suggest' || f.follow === 'auto' ? { follow: f.follow } : {}),
      ...(typeof f.suggested === 'number' && f.suggested >= 0 ? { suggested: f.suggested } : {}),
      ...(f.shares && typeof f.shares === 'object' ? { shares: f.shares } : {}),
      ...(Array.isArray(f.sharedBy) ? { sharedBy: f.sharedBy } : {}),
      ...(f.ended && typeof f.ended === 'object' ? { ended: f.ended } : {}),
    });
  }
  return { folders, limits: { ...FOLDER_LIMITS, ...answer.limits } };
}
