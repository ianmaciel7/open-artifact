/**
 * A site's home page is the library page (`@openartifactsai/library-page`, as on the daemon's own home page, DSH and
 * Desktop): {@link siteApi} is the page's routes over the site's Library API (artifacts with the person's role and the
 * folder each is in; the folders, shared ones among them, for a person who is signed in), {@link siteHost} what the
 * page asks of the site (opening an artifact, a folder's link, its Share dialog), {@link siteWords} the page's words
 * where a site says something else (its name, the trash), and {@link siteSettings} with {@link siteSections} the
 * Settings tab of a person who is signed in (the site's types, the models of this browser, the trash).
 *
 * Nothing here touches the DOM when imported, so the tests run it in Node.
 */
import type { PageApi, PageHost, SettingsApi } from '@openartifactsai/library-page';
import { deleteAnswer, folderList, pageView, typeTiles, RouteError, type PageArtifact, type PageFolder, type SettingsRoute } from '@openartifactsai/library-page/library';
import { en, zh, fill, type Key } from '@openartifactsai/library-page/words';
import { isHostedFileCopyType, isHostedPortableCopyType, LIBRARY_ROUTES, shellPath, type ArtifactView, type FolderView, type HomeToHost, type LibraryEvent, type TypeView } from '@openartifactsai/protocol';
import type { MessageKey } from '../lib/i18n.ts';
import type { ModelsApi } from '../lib/models-backend.ts';
import type { HomeHost } from './host.ts';
import { pathOfFolder } from './folder-address.ts';
import { libraryCall, routeUrl } from './library/page.ts';
import { forHost } from './model.ts';

/**
 * An artifact of the site's list in the page's shape. A site keeps no "last opened": the page's Opened (its sort, the
 * time a card says) is when it last changed, as the site's list always said.
 */
export function siteArtifact(a: Partial<ArtifactView>): PageArtifact {
  return pageView({ ...a, openedAt: a.openedAt ?? a.contentAt ?? a.updatedAt ?? a.createdAt ?? null }, '');
}

/** The library events the page reads its list again for: the artifacts, and the folders. */
export const SITE_LIST_EVENTS: ReadonlySet<LibraryEvent['type']> = new Set(['artifacts/changed', 'folders/changed']);

/** What {@link siteApi} needs; replaceable in tests. */
export interface SiteApiOptions {
  fetcher?: typeof fetch;
  /** The app that frames the home page (null: none): the list keeps what its hello asks for. */
  app?: () => Pick<HomeHost, 'library'> | null;
  /** The person is signed in: the site keeps folders for them (`GET folders` answers 401 to anyone else). */
  folders: boolean;
  /** The site's library events (`subscribeLibraryEvents`); returns a stop. None: the list is read on its own only. */
  events?: (onEvent: (event: LibraryEvent) => void) => () => void;
}

/** The folder a `folders.create` or `folders.update` answers, in the page's shape. */
function folderOf(answer: { folder?: FolderView }): PageFolder {
  const folder = folderList({ folders: answer.folder ? [answer.folder] : [] }).folders[0];
  if (!folder) throw new RouteError('The site answered no folder.');
  return folder;
}

/**
 * The page's routes over the site's Library API (same-origin, JSON). Signed-in people can create installed types.
 * The site takes no thumbnail and opens nothing in a session: an artifact opens at its Shell's address. A
 * refusal throws a `RouteError` with the site's code, and with the error body's `preview` for a move that changes who
 * can open something (`move_preview_required`, `move_preview_stale`).
 */
export function siteApi(options: SiteApiOptions): PageApi {
  const fetcher = options.fetcher ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const get = <T>(name: string, query?: Record<string, string>) => libraryCall<T>(fetcher, name, query ? { query } : undefined);
  const post = <T>(name: string, body: unknown) => libraryCall<T>(fetcher, name, { body });
  /** The last list, by id: what opening one says to an app that shows artifacts. */
  let listed = new Map<string, PageArtifact>();
  return {
    async list() {
      const answer = await get<{ artifacts?: ArtifactView[] }>(LIBRARY_ROUTES.artifacts);
      const types = options.folders ? await get<{ types?: TypeView[] }>('artifacts.creatable') : { types: [] };
      const artifacts = forHost(answer.artifacts ?? [], options.app?.()?.library ?? null).map(siteArtifact);
      listed = new Map(artifacts.map((a) => [a.id, a]));
      return { artifacts, types: typeTiles(types.types ?? []) };
    },
    async open(id) {
      const artifact = listed.get(id);
      return { url: `/a/${encodeURIComponent(id)}`, sessionId: '', title: artifact?.title ?? '' };
    },
    preview: async () => null,
    update: async (id, patch) => siteArtifact(await post<ArtifactView>(LIBRARY_ROUTES.update, { id, ...patch })),
    // To the trash: Undo (and Trash) brings it back.
    remove: async (id) => deleteAnswer(await post<{ deleted?: string; folderKept?: string }>(LIBRARY_ROUTES.delete, { id }), id),
    restore: async (trash) => siteArtifact(await post<ArtifactView>(LIBRARY_ROUTES.restore, { id: trash })),
    saveThumbnail: async () => null,
    thumbnailUrl: (id, version) => routeUrl(LIBRARY_ROUTES.thumbnail, { id, v: version }),
    ...(options.folders
      ? {
          folders: {
            list: async () => folderList(await get<{ folders?: FolderView[] }>(LIBRARY_ROUTES.folders)),
            create: async (name, parentId) => folderOf(await post<{ folder?: FolderView }>(LIBRARY_ROUTES.foldersCreate, { name, parentId })),
            update: async (id, patch, etag) => folderOf(await post<{ folder?: FolderView }>(LIBRARY_ROUTES.foldersUpdate, { id, ...patch, ...(etag ? { etag } : {}) })),
            async remove(id, removeOptions) {
              await post(LIBRARY_ROUTES.foldersDelete, { id, ...(removeOptions?.etag ? { etag: removeOptions.etag } : {}), ...(removeOptions?.contents ? { contents: removeOptions.contents } : {}) });
            },
            async move(what, to, from, moveOptions) {
              await post(LIBRARY_ROUTES.foldersMove, {
                kind: what.kind,
                id: what.id,
                to,
                ...(from !== undefined ? { from } : {}),
                ...(moveOptions?.confirm ? { confirm: moveOptions.confirm } : {}),
              });
            },
          },
        }
      : {}),
    events(onEvent) {
      if (!options.events) return null;
      return options.events((event) => {
        if (SITE_LIST_EVENTS.has(event.type)) onEvent();
      });
    },
  };
}

export type SiteCopySupport = 'none' | 'page' | 'portable' | 'all';

/** Older hosts expose only Page or portable native copy. Missing support hides the action. */
export async function siteCopySupport(fetcher: typeof fetch = fetch): Promise<SiteCopySupport> {
  const support = await libraryCall<{ copyPages?: boolean; copyPortableArtifacts?: boolean; copyAllTypes?: boolean }>(fetcher, 'artifacts.creatable');
  return support.copyAllTypes === true ? 'all' : support.copyPortableArtifacts === true ? 'portable' : support.copyPages === true ? 'page' : 'none';
}

export function canDuplicateSiteArtifact(artifact: Pick<PageArtifact, 'type' | 'role'>, support: SiteCopySupport): boolean {
  if (artifact.role !== 'owner') return false;
  if (support === 'all') return isHostedFileCopyType(artifact.type);
  if (support === 'portable') return isHostedPortableCopyType(artifact.type);
  return support === 'page' && artifact.type === 'page';
}

/** Server-side content duplication; the request key is stable for retries of the same dialog. */
export async function siteCopyPage(input: { id: string; title: string; folderId: string | null; copyKey: string }, fetcher: typeof fetch = fetch): Promise<PageArtifact> {
  return siteArtifact(await libraryCall<ArtifactView>(fetcher, 'artifacts.copy', { body: input }));
}

/** What {@link siteHost} needs from the home page; replaceable in tests. */
export interface SiteHostEnv {
  /** The site's own address (`HomeBoot.cloud.appOrigin`): a folder's link is on it. */
  appOrigin: string;
  /** Starts a new artifact for a signed-in person. No callback: creation is unavailable. */
  create?(type?: { id: string; title: string }, into?: string | null): void;
  /** The app that frames the home page now (null: none). */
  app(): HomeHost | null;
  /** Something frames the page, whether or not it said hello (yet). */
  framed: boolean;
  /** Sends the app a message (the home page's `toHost`). */
  toApp(message: HomeToHost): void;
  /** Goes to an address in the page's own place. */
  navigate(url: string): void;
  copy(text: string): Promise<void>;
  visible(): boolean;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** An artifact's type, from the page's list ('' when it is not there). */
  typeOf(id: string): string;
  /** Opens the folder's Share dialog; none: the person has no folders here (signed out). */
  shareFolder?(folder: PageFolder): void;
}

/**
 * The page's {@link PageHost} on a site: it starts no agent session. A signed-in person's creation callback adds
 * installed types to New alongside folders. An artifact opens in the app that frames the home page when it shows
 * artifacts, else at its Shell's address in the page's place. A folder's link is its page on the site (`/f/<id>`).
 */
export function siteHost(env: SiteHostEnv): PageHost {
  return {
    canCreate: () => !!env.create,
    create: (type, into) => env.create?.(type, into),
    folderLink: (id) => `${env.appOrigin}${pathOfFolder(id)}`,
    // Not inside another app: it may show artifacts in its own tabs, or allow no new ones.
    newTabLink: ({ kind, id }) => (env.framed ? null : `${env.appOrigin}${kind === 'folder' ? pathOfFolder(id) : shellPath(id)}`),
    ...(env.shareFolder ? { shareFolder: (folder: PageFolder) => env.shareFolder!(folder) } : {}),
    away: () => false,
    pendingWindow: () => null,
    async show(answer) {
      const app = env.app();
      const id = /\/a\/([^/?#]+)/.exec(answer.url)?.[1];
      if (app?.caps.artifacts && id) {
        const artifact = decodeURIComponent(id);
        env.toApp({ openArtifacts: 'open_artifact', url: new URL(answer.url, env.appOrigin).href, id: artifact, title: answer.title, type: env.typeOf(artifact) });
      } else env.navigate(answer.url);
      return { sessionGone: false };
    },
    copy: (text) => env.copy(text),
    visible: () => env.visible(),
    storage: env.storage,
  };
}

/** The library page's words a site says otherwise, and the home page's words it says them with. */
export const SITE_WORDS: Readonly<Partial<Record<Key, MessageKey>>> = Object.freeze({
  // Deleting moves it to the site's trash (restored from Trash, or Undo).
  'action.delete': 'moveToTrash',
  'delete.title': 'siteTrashTitle',
  'delete.moves': 'siteTrashBody',
  'delete.confirm': 'moveToTrash',
  'toast.deleted': 'movedToTrash',
  'empty.body': 'noArtifactsCloud',
});

/**
 * The library page's translator on a site: its own words in the page's language (`chinese`), the ones in
 * {@link SITE_WORDS} in the home page's (`home`), and the site's name (`brand`, its plugins') as the page's title.
 */
export function siteWords(
  chinese: boolean,
  home: (key: MessageKey, vars?: Record<string, string>) => string,
  brand?: string,
): (key: string, params?: Record<string, string>) => string {
  const words = (chinese ? zh : en) as Record<string, string | undefined>;
  return (key, params) => {
    if (key === 'title' && brand) return brand;
    const site = (SITE_WORDS as Record<string, MessageKey | undefined>)[key];
    if (site) return home(site, params);
    const text = words[key];
    return text === undefined ? key : fill(text, params);
  };
}

/** The model routes the settings view reaches on a site: this browser's (`models-backend.ts`'s `models`). */
export type SiteModelRoutes = Pick<ModelsApi, 'modelsList' | 'modelsSet' | 'modelsRemove' | 'modelsTest' | 'grantsList' | 'grantsRevoke' | 'usageSummary'>;

/**
 * The settings view's routes on a site. With `models` (a site whose `sample` the viewer's own key answers) the
 * Models, Access & limits and Usage sections read and write this browser's keys, permissions and usage through them,
 * and say the keys are kept here (`browserKeys`). A site lists no types of this computer: `types` answers none, so a
 * type's allowance is named by its id. Every other route is refused: no section that calls one is shown on a site.
 */
export function siteSettings(models: SiteModelRoutes | null, endpoints?: readonly string[]): SettingsApi {
  const refuse = (route: string) => Promise.reject(new Error(`${route} is not offered on a site.`));
  return {
    ...(models ? { browserKeys: endpoints?.length ? { endpoints } : {} } : {}),
    call<T>(route: SettingsRoute, init?: { query?: Record<string, string>; body?: unknown }): Promise<T> {
      if (!models) return refuse(route);
      const body = (init?.body ?? {}) as Record<string, unknown>;
      const id = init?.query?.id;
      const answer = ((): Promise<unknown> | null => {
        switch (route) {
          case 'models.list':
            return models.modelsList();
          case 'models.set':
            return models.modelsSet(body as Parameters<SiteModelRoutes['modelsSet']>[0]);
          case 'models.remove':
            return models.modelsRemove(typeof body.name === 'string' ? body.name : '');
          case 'models.test':
            return models.modelsTest(body as unknown as Parameters<SiteModelRoutes['modelsTest']>[0]);
          case 'grants.list':
            return models.grantsList(id);
          case 'grants.revoke':
            return models.grantsRevoke(body as unknown as Parameters<SiteModelRoutes['grantsRevoke']>[0]);
          case 'usage.summary':
            return models.usageSummary(id);
          case 'types':
            return Promise.resolve({ types: [] });
          default:
            return null;
        }
      })();
      return (answer ?? refuse(route)) as Promise<T>;
    },
  };
}

/** What decides a site's Settings sections for the person: signed in, the site keeps types, `sample` is the viewer's. */
export interface SiteFacts {
  signedIn: boolean;
  types: boolean;
  models: boolean;
}

/** A section of a site's Settings: the shared ones on this browser's models, and the site's own (types, trash). */
export type SiteSection = 'types' | 'models' | 'access' | 'usage' | 'trash';

/**
 * A site's Settings sections, in order: Types (a site that keeps them), Models, Access & limits and Usage (a site whose
 * pages ask the viewer's own key), and Trash. None for a visitor who is not signed in: the page then has no Settings.
 */
export function siteSections(facts: SiteFacts): SiteSection[] {
  if (!facts.signedIn) return [];
  return [...(facts.types ? (['types'] as const) : []), ...(facts.models ? (['models', 'access', 'usage'] as const) : []), 'trash'];
}

/**
 * The settings address an older home page address names: `#types` and `#trash` were its tabs (a type's page and a
 * trashed artifact's page still link there), now `#settings/types` and `#settings/trash`; null for any other hash
 * (`#models` the settings read themselves).
 */
export function siteSettingsHash(hash: string): string | null {
  return hash === '#types' ? '#settings/types' : hash === '#trash' ? '#settings/trash' : null;
}
