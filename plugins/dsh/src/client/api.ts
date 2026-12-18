/**
 * The page's calls to its Host routes (src/server/routes.ts). Paths are fetched relative to the document, as the app's
 * own pages call their routes, so the page works under whatever prefix the app is served at.
 */
import type { ChangelogReader, FolderApi, PageApi, SettingsApi } from '@openartifactsai/library-page';
import { RouteError, type ChangelogAnswer, type FolderList, type PageFolder } from '@openartifactsai/library-page/library';
import { PATHS, type ArtifactList, type DeleteAnswer, type ImportedArtifact, type OpenAnswer, type PageArtifact } from '../shared/routes.ts';

/** A route path as the page fetches it. */
export const routeUrl = (path: string, params?: Record<string, string>): string =>
  `${path.slice(1)}${params ? `?${new URLSearchParams(params)}` : ''}`;

/** One route call: its JSON answer, or a throw with the route's words and the daemon's code (a `RouteError`). */
async function call<T>(path: string, params: Record<string, string>, init: RequestInit = { method: 'POST' }): Promise<T> {
  const response = await fetch(routeUrl(path, params), init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: unknown; code?: unknown };
  if (!response.ok) {
    const preview = (body as { preview?: unknown }).preview;
    throw new RouteError(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`, typeof body.code === 'string' ? body.code : undefined, preview !== undefined ? { preview } : undefined);
  }
  return body;
}

export type { PageApi };

/** A POST with a JSON body. */
const post = <T,>(path: string, body: unknown) => call<T>(path, {}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The library's folders, through the folder routes (src/server/routes.ts). */
export const httpFolders: FolderApi = {
  list: () => call<FolderList>(PATHS.folders, {}, { cache: 'no-store' }),
  create: (name, parentId, options) => post<PageFolder>(PATHS.foldersCreate, { name, parentId, ...(options ?? {}) }),
  update: (id, patch, etag) => post<PageFolder>(PATHS.foldersUpdate, { id, ...patch, ...(etag ? { etag } : {}) }),
  remove: async (id, options) => void (await post(PATHS.foldersDelete, { id, ...(options?.etag ? { etag: options.etag } : {}), ...(options?.contents ? { contents: options.contents } : {}) })),
  move: async (what, to, from, options) =>
    void (await post(PATHS.foldersMove, {
      kind: what.kind,
      id: what.id,
      to,
      ...(from !== undefined ? { from } : {}),
      ...(options?.confirm !== undefined ? { confirm: options.confirm } : {}),
      ...(options?.publish !== undefined ? { publish: options.publish } : {}),
    })),
  // A folder's suggestions and sharing, through the folder-call route.
  call: <T,>(route: string, init?: { query?: Record<string, string>; body?: unknown }) =>
    call<T>(PATHS.folderCall, { route }, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(init?.query ? { query: init.query } : {}), ...(init?.body !== undefined ? { body: init.body } : {}) }),
    }),
};

/** The routes over `fetch`. */
export const httpApi: PageApi = {
  async list() {
    const response = await fetch(routeUrl(PATHS.list), { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as Partial<ArtifactList>;
    return {
      artifacts: Array.isArray(body.artifacts) ? body.artifacts.filter((a) => a && typeof a.id === 'string') : [],
      types: Array.isArray(body.types) ? body.types.filter((t) => t && typeof t.id === 'string') : [],
    };
  },
  open: (id) => call<OpenAnswer>(PATHS.open, { id }),
  preview: async (id) => (await call<{ url?: unknown }>(PATHS.preview, { id })).url as string | null,
  update: (id, patch) => call<PageArtifact>(PATHS.update, { id }, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }),
  remove: (id) => call<DeleteAnswer>(PATHS.delete, { id }),
  restore: (trash) => call<PageArtifact>(PATHS.restore, { trash }),
  duplicate: (id, options) =>
    post<PageArtifact>(PATHS.duplicate, {
      id,
      ...(options?.title !== undefined ? { name: options.title } : {}),
      ...(options?.folderId !== undefined ? { folderId: options.folderId } : {}),
    }),
  // The copy, with the daemon's `notes` when it left something out (the route passes them on).
  importLink: (link) => call<ImportedArtifact>(PATHS.importLink, {}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: link }) }),
  async saveThumbnail(id, version, jpeg) {
    const out = await call<{ thumbnail?: unknown }>(PATHS.thumbnail, { id, v: version }, {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg' },
      body: jpeg as Uint8Array<ArrayBuffer>,
    });
    return typeof out.thumbnail === 'string' ? out.thumbnail : null;
  },
  thumbnailUrl: (id, version) => routeUrl(PATHS.thumbnail, { id, v: version }),
  folders: httpFolders,
  events(onEvent, onError) {
    if (typeof EventSource === 'undefined') return null;
    const source = new EventSource(routeUrl(PATHS.events));
    // Each event's data goes with it (a folder's share progress is read from it); one that is not JSON goes as nothing.
    source.onmessage = (message: MessageEvent) => {
      let event: unknown;
      try {
        event = typeof message.data === 'string' && message.data ? JSON.parse(message.data) : undefined;
      } catch {
        event = undefined;
      }
      onEvent(event);
    };
    source.onerror = () => onError();
    return () => source.close();
  },
};

/** The release notes, from the changelog route (src/server/changelog.ts); null when it does not answer. */
export const readChangelog: ChangelogReader = async (upcoming) => {
  try {
    const response = await fetch(routeUrl(PATHS.changelog, upcoming ? { upcoming: '1' } : undefined), { cache: 'no-store' });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<ChangelogAnswer>;
    return typeof body.version === 'string' && Array.isArray(body.releases) ? { version: body.version, releases: body.releases, upcoming: body.upcoming ?? [] } : null;
  } catch {
    return null;
  }
};

/** The settings view's daemon routes, through the settings route (src/server/routes.ts): the daemon's JSON, or a throw with its words. */
export const httpSettings: SettingsApi = {
  call: <T,>(route: string, init?: { query?: Record<string, string>; body?: unknown }) =>
    call<T>(PATHS.settings, { route }, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(init?.query ? { query: init.query } : {}), ...(init?.body !== undefined ? { body: init.body } : {}) }),
    }),
};
