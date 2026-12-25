import type {
  ArtifactView,
  DesktopSettings,
  FolderResponse,
  FoldersResponse,
  HarnessesResponse,
  MoveToFolderResult,
  TypeServerRestartResult,
  TypeServersResponse,
  TypeView,
  DeleteFolderResult,
  FolderView,
} from '@openartifactsai/protocol';
import { objectOf } from './errors.ts';
export interface RemoteRecord {
  name: string;
  host: string;
  user?: { name?: string; email?: string; id?: string } | null;
  signedIn?: boolean;
  reachable?: boolean;
  connected?: boolean;
  default?: boolean;
  preset?: boolean;
  insecure?: boolean;
  lastError?: string | null;
  artifacts?: {
    id: string;
    url: string;
    title: string;
    view_url: string;
    syncedAt: string | null;
    lastSyncAt: string | null;
    pending: string[];
    lastError: string | null;
    code: string | null;
  }[];
}
export interface RemotesResponse {
  remotes: RemoteRecord[];
  cloud?: { default?: string | null; publish?: string };
  presetProblem?: string | null;
}
export interface LibraryResponses {
  artifacts: { artifacts: ArtifactView[] };
  types: { types: TypeView[] };
  artifact: ArtifactView;
  'artifacts.update': ArtifactView;
  'artifacts.restore': ArtifactView;
  'artifacts.duplicate': ArtifactView;
  'artifacts.delete': { deleted?: string; folderKept?: string };
  'artifacts.create': ArtifactView;
  'artifacts.add': ArtifactView;
  /** With a `url`, `notes` when the copy left something out. */
  'artifacts.import': ArtifactView & { notes?: string[] };
  'artifacts.relocate': ArtifactView;
  'artifacts.preview': { page_url?: string };
  'artifacts.thumbnail': { thumbnail?: string };
  harnesses: HarnessesResponse;
  'types.servers': TypeServersResponse;
  'types.restart': TypeServerRestartResult;
  remotes: RemotesResponse;
  'desktop.settings': DesktopSettings;
  'remotes.add': { host?: string; user_code?: string; verification_uri_complete?: string; verification_uri?: string };
  'remotes.add.wait': { status: 'done'; user: { id: string; name: string; email?: string } } | { status: 'pending' };
  'remotes.add.cancel': { name: string; cancelled: boolean };
  'cloud.settings': {
    cloud: {
      default: string | null;
      publish: 'auto' | 'manual';
      pending: {
        id: string;
        url: string;
        title: string;
        remote: string | null;
        attempts: number;
        lastError: string | null;
        code: string | null;
        nextAt: string | null;
      }[];
    };
  };
  'remotes.remove': { removed?: string; unlinked?: string[] };
  folders: FoldersResponse;
  'folders.create': FolderResponse;
  'folders.update': FolderResponse;
  'folders.delete': DeleteFolderResult;
  'folders.move': MoveToFolderResult;
}
export interface SendOptions {
  query?: Record<string, string | number | null | undefined>;
  body?: unknown;
  method?: string;
  contentType?: string;
  signal?: AbortSignal;
}
export type LibraryClient = ReturnType<typeof libraryClient>;
/**
 * The home page's calls, answered here: the daemon's Library API with its token, which never leaves this process.
 *
 * The answers are made into the page's shapes with `@openartifactsai/library-page/library` (the same functions the DSH
 * plugin's routes use). What would let the window's page reach the daemon by itself is kept here: the token, the
 * thumbnail's daemon address (the page gets an `oa-thumbnail:` address this process answers, `thumbnails.ts`), and a
 * type's preview page (the page gets an opaque name; the picture is taken here). The Shell's own address (`viewUrl`,
 * the link "Copy link" copies) carries nothing secret and is passed on as it is. The page's settings view reaches the
 * routes of its table (`SETTINGS_ROUTES`) the same way, by name, never `runtime.update`.
 */
import { artifactList, deleteAnswer, FOLDER_ROUTES, folderList, folderRouteOf, importedView, pageView, SETTINGS_ROUTES, settingsRouteOf, type FolderRoute, type PageFolder, type SettingsRoute } from '@openartifactsai/library-page/library';
import { FOLDER_ERRORS, FOLDER_ID, FOLDER_INSTRUCTIONS_MAX, LIBRARY_ROUTES, builtinStartOf, importLinkKind, type FolderFollow, type FolderProgressEvent, type FolderSource } from '@openartifactsai/protocol';
import { artifactIdOf } from './navigation.ts';

/** The harness this app is to the daemon: an artifact a session of it owns would be its own (it attaches none). */
export const HARNESS = 'open-artifacts-desktop';
/** The longest title the page may set. */
const TITLE_MAX = 300;
/** A trash entry's name: what `artifacts.delete` answers (`deleted`), the id or a folder name. */
const TRASH_NAME = /^[A-Za-z0-9._-]{1,200}$/;
/** The longest link the page may import from. */
const LINK_MAX = 2048;

export class LibraryError extends Error {
  status: number;
  code: string;
  /** What a move would change (`move_preview_required`, `move_preview_stale`): the page asks first, then sends it again. */
  preview?: unknown;
  constructor(message: string, { status = 0, code = '', preview }: { status?: number; code?: string; preview?: unknown } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    if (preview !== undefined) this.preview = preview;
  }
}

/** An id the page sent: an artifact id, or a throw. */
export function idArg(value: unknown) {
  const id = typeof value === 'string' ? artifactIdOf(value) : null;
  if (!id || id !== value) throw new LibraryError('not an artifact id');
  return id;
}

/** The fields a page's `update` may change (title, pinned), checked; a throw for anything else. */
export function patchArg(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a change');
  const out: { title?: string; pinned?: boolean } = {};
  for (const [key, field] of Object.entries(objectOf(value))) {
    if (key === 'title' && typeof field === 'string' && field.trim() && field.length <= TITLE_MAX) out.title = field.trim();
    else if (key === 'pinned' && typeof field === 'boolean') out.pinned = field;
    else throw new LibraryError(`cannot change ${key}`);
  }
  if (!Object.keys(out).length) throw new LibraryError('nothing to change');
  return out;
}

/**
 * A link the page sent to import from, trimmed: the link of an artifact shared to the web, or of an artifact shared on
 * claude.ai (`importLinkKind`; the daemon copies a design canvas, a slide deck, a design system or a page from there).
 * Anything else is a throw (`invalid_argument`).
 */
export function linkArg(value: unknown) {
  const link = typeof value === 'string' ? value.trim() : '';
  if (!link || link.length > LINK_MAX || importLinkKind(link) === null) {
    throw new LibraryError('This is not the link of an artifact shared to the web, or of a design canvas, slide deck, design system or page on claude.ai.', { code: 'invalid_argument' });
  }
  return link;
}

/**
 * What `create` takes from the page: a type id, an optional title, and the library folder to file it in (the folder
 * the page shows) when there is one.
 */
export function createArg(value: unknown): { type: string; title: string; folderId?: string } {
  if (!value || typeof value !== 'object') throw new LibraryError('not a request');
  const raw = value as Record<string, unknown>;
  const type = raw.type;
  if (typeof type !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(type)) throw new LibraryError('not a type');
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, TITLE_MAX) : '';
  if (raw.folderId === undefined || raw.folderId === null) return { type, title };
  return { type, title, folderId: folderIdArg(raw.folderId) };
}

/** What `duplicate` may carry: an optional custom title and/or destination folder (`null`: top level). */
export function duplicateOptionsArg(value: unknown): { title?: string; folderId?: string | null } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a duplicate request');
  const out: { title?: string; folderId?: string | null } = {};
  for (const [key, field] of Object.entries(objectOf(value))) {
    if (field === undefined) continue;
    if (key === 'title' && typeof field === 'string' && field.trim() && field.length <= TITLE_MAX) out.title = field.trim();
    else if (key === 'folderId') out.folderId = placeArg(field);
    else throw new LibraryError(`cannot duplicate with ${key}`);
  }
  return out;
}

// ---- the library's folders: what the page may ask, checked field by field ----

/**
 * The longest name the page may send. The daemon checks a name's own rules (`folderName`: at most 200 code points,
 * no control or invisible characters) and refuses one with `folder_name_invalid`, which the page says in its words;
 * this only keeps a name far past that from crossing to the daemon, with the same code.
 */
const FOLDER_NAME_MAX = 2000;
/** A folder's `etag` (the daemon's write count, as a string): what the page read and gives back. */
const ETAG = /^[A-Za-z0-9._:-]{1,64}$/;

/** A library folder's id the page sent (`fld_…`), or a throw. */
export function folderIdArg(value: unknown) {
  if (typeof value !== 'string' || !FOLDER_ID.test(value)) throw new LibraryError('not a folder id');
  return value;
}

/** A folder or the top level (null) the page sent, or a throw. */
export function placeArg(value: unknown): string | null {
  return value === null ? null : folderIdArg(value);
}

/** A folder's name the page sent, as it is (the daemon trims and checks it), or a throw. */
export function folderNameArg(value: unknown) {
  if (typeof value !== 'string') throw new LibraryError('not a folder name');
  if (value.length > FOLDER_NAME_MAX) throw new LibraryError('The name is too long.', { code: FOLDER_ERRORS.nameInvalid });
  return value;
}

/** An `etag` the page sent, or none; a throw for anything else. */
export function etagArg(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !ETAG.test(value)) throw new LibraryError('not an etag');
  return value;
}

/**
 * The longest description the page may send. The daemon checks a description's own rules (`folderDescription`: at most
 * 2000 code points) and refuses one with its code; this only keeps one far past that from crossing to the daemon.
 */
const DESCRIPTION_MAX = 8000;

/** A folder's description the page sent, as it is (the daemon checks it), or a throw. */
export function folderDescriptionArg(value: unknown): string {
  if (typeof value !== 'string' || value.length > DESCRIPTION_MAX) throw new LibraryError('not a description');
  return value;
}

/** What a folder does with its source's new artifacts, or a throw. */
export function folderFollowArg(value: unknown): FolderFollow {
  if (value === 'off' || value === 'suggest' || value === 'auto') return value;
  throw new LibraryError('not a follow setting');
}

/** A folder's source the page sent: a project (a folder's path) or an agent session, or a throw. */
export function folderSourceArg(value: unknown): FolderSource {
  const raw = objectOf(value);
  if (raw.kind === 'project' && typeof raw.project === 'string' && raw.project.length > 0 && raw.project.length <= 4096 && Object.keys(raw).length === 2) {
    return { kind: 'project', project: raw.project };
  }
  if (raw.kind === 'session' && typeof raw.harness === 'string' && typeof raw.session === 'string' && raw.harness.length <= 200 && raw.session.length <= 200 && Object.keys(raw).length === 3) {
    return { kind: 'session', harness: raw.harness, session: raw.session };
  }
  throw new LibraryError('not a folder source');
}

/** A folder's instructions the page sent, as they are (the daemon checks them: `folderInstructions`), or a throw. */
function folderInstructionsArg(value: unknown): string {
  if (typeof value !== 'string' || value.length > FOLDER_INSTRUCTIONS_MAX * 2) throw new LibraryError('not instructions');
  return value;
}

/** The fields a folder's `update` may change (name, pinned, description, instructions, home page, follow), checked; a throw for anything else. */
export function folderPatchArg(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a change');
  const out: { name?: string; pinned?: boolean; description?: string; instructions?: string; home?: string | null; follow?: FolderFollow } = {};
  for (const [key, field] of Object.entries(objectOf(value))) {
    if (key === 'name') out.name = folderNameArg(field);
    else if (key === 'pinned' && typeof field === 'boolean') out.pinned = field;
    else if (key === 'description') out.description = folderDescriptionArg(field);
    else if (key === 'instructions') out.instructions = folderInstructionsArg(field);
    else if (key === 'home') out.home = field === null ? null : idArg(field);
    else if (key === 'follow') out.follow = folderFollowArg(field);
    else throw new LibraryError(`cannot change ${key}`);
  }
  if (!Object.keys(out).length) throw new LibraryError('nothing to change');
  return out;
}

/** What a new folder may carry besides its name and place: a description, a source, its follow setting, the artifacts to move in. */
export function folderCreateArg(value: unknown): { description?: string; source?: FolderSource; follow?: FolderFollow; artifacts?: string[] } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a new folder');
  const out: { description?: string; source?: FolderSource; follow?: FolderFollow; artifacts?: string[] } = {};
  for (const [key, field] of Object.entries(objectOf(value))) {
    if (field === undefined) continue;
    if (key === 'description') out.description = folderDescriptionArg(field);
    else if (key === 'source') out.source = folderSourceArg(field);
    else if (key === 'follow') out.follow = folderFollowArg(field);
    else if (key === 'artifacts' && Array.isArray(field) && field.length <= 10_000) out.artifacts = field.map(idArg);
    else throw new LibraryError(`cannot make a folder with ${key}`);
  }
  return out;
}

/** What a move may carry: the digest of the preview the person agreed to, and whether what joins a shared folder goes up now. */
export function moveOptionsArg(value: unknown): { confirm?: string; publish?: boolean } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a move');
  const out: { confirm?: string; publish?: boolean } = {};
  for (const [key, field] of Object.entries(objectOf(value))) {
    if (field === undefined) continue;
    if (key === 'confirm' && typeof field === 'string' && field.length <= 200) out.confirm = field;
    else if (key === 'publish' && typeof field === 'boolean') out.publish = field;
    else throw new LibraryError(`cannot move with ${key}`);
  }
  return out;
}

/** A folder route the page asked for (`FOLDER_ROUTES`: a folder's suggestions and sharing), or a throw. */
export function folderRouteArg(value: unknown): FolderRoute {
  const route = folderRouteOf(value);
  if (!route) throw new LibraryError(`not a folder route: ${typeof value === 'string' ? value.slice(0, 80) : typeof value}`);
  return route;
}

/** What a folder's `delete` may carry: its `etag`, and `contents: 'up'` (what it holds moves to its parent first). */
export function folderDeleteArg(value: unknown): { etag?: string; contents?: 'up' } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a delete');
  const out: { etag?: string; contents?: 'up' } = {};
  for (const [key, field] of Object.entries(objectOf(value))) {
    if (field === undefined) continue;
    if (key === 'etag') out.etag = etagArg(field);
    else if (key === 'contents' && field === 'up') out.contents = 'up';
    else throw new LibraryError(`cannot delete with ${key}`);
  }
  return out;
}

/** What a move moves: an artifact (by its id) or a folder (by its id), nothing else. */
export function moveSubjectArg(value: unknown): { kind: 'artifact' | 'folder'; id: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a move');
  const raw = objectOf(value);
  for (const key of Object.keys(raw)) if (key !== 'kind' && key !== 'id') throw new LibraryError(`cannot move with ${key}`);
  if (raw.kind === 'artifact') return { kind: 'artifact', id: idArg(raw.id) };
  if (raw.kind === 'folder') return { kind: 'folder', id: folderIdArg(raw.id) };
  throw new LibraryError('not something to move');
}

/**
 * The settings view's routes this app's page may not call: the runtime this app carries is updated by the app (the
 * library's offer and the service panel), never by the daemon on a page's word.
 */
const NOT_FROM_PAGE: ReadonlySet<SettingsRoute> = new Set(['runtime.update']);

/** A settings route the page asked for: a name of the settings view's table (less {@link NOT_FROM_PAGE}), or a throw. */
export function settingsRouteArg(value: unknown): SettingsRoute {
  const route = settingsRouteOf(value);
  if (!route || NOT_FROM_PAGE.has(route)) throw new LibraryError(`not a settings route: ${typeof value === 'string' ? value.slice(0, 80) : typeof value}`);
  return route;
}

/** What a settings call carries: its query (string values) and its JSON body, as the page sent them; a throw for anything else. */
export function settingsCallArg(value: unknown): { query?: Record<string, string>; body?: unknown } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new LibraryError('not a settings call');
  const raw = objectOf(value);
  const out: { query?: Record<string, string>; body?: unknown } = {};
  if (raw.query !== undefined) {
    if (!raw.query || typeof raw.query !== 'object' || Array.isArray(raw.query)) throw new LibraryError('not a query');
    const query: Record<string, string> = {};
    for (const [key, field] of Object.entries(objectOf(raw.query))) {
      if (typeof field !== 'string') throw new LibraryError(`not a query value: ${key}`);
      query[key] = field;
    }
    out.query = query;
  }
  if (raw.body !== undefined) out.body = raw.body;
  return out;
}

/** How a type starts from the app: blank (its editor's starting files, then the editor) or empty (for an agent). */
export const startsBlank = (type: string) => builtinStartOf(type) === 'blank';

/**
 * The Library API of the kit's daemon. `state()`: the kit's connection state (`{ url, token }`, or null).
 * Every call throws on an answer that is not 2xx, with the daemon's own words.
 */
export function libraryClient({ state, fetchImpl = fetch }: { state: () => { url: string; token: string } | null; fetchImpl?: typeof fetch }) {
  const send = async (name: string, { query, body, method, contentType, signal }: SendOptions = {}) => {
    const s = state();
    if (!s?.url || !s?.token) throw new LibraryError('not connected to Open Artifacts');
    const url = new URL(`/api/open-artifacts.${name}`, s.url);
    for (const [key, value] of Object.entries(query ?? {})) if (value != null && value !== '') url.searchParams.set(key, String(value));
    const headers: Record<string, string> = { Authorization: `Bearer ${s.token}` };
    if (body !== undefined) headers['Content-Type'] = contentType ?? 'application/json';
    return fetchImpl(url, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      ...(body !== undefined ? { body: contentType ? (body as BodyInit) : JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
  };
  /** A route's JSON answer, or a throw with the daemon's words. */
  const answer = async (name: string, options?: SendOptions): Promise<unknown> => {
    const response = await send(name, options);
    const raw: unknown = await response.json().catch(() => ({}));
    const out = objectOf(raw);
    if (!response.ok)
      throw new LibraryError(typeof out?.message === 'string' && out.message ? out.message : `HTTP ${response.status}`, {
        status: response.status,
        code: typeof out.code === 'string' ? out.code : '',
        ...(out.preview !== undefined ? { preview: out.preview } : {}),
      });
    return raw;
  };
  const call = async <K extends keyof LibraryResponses>(name: K, options?: SendOptions): Promise<LibraryResponses[K]> =>
    (await answer(name, options)) as LibraryResponses[K];

  return {
    send,
    call,
    /**
     * A call of the library page's settings view (checked by `settingsRouteArg` and `settingsCallArg` first), with the
     * method its table gives: a `GET` with the query as search parameters, a `POST` with the body as JSON (`{}` when
     * there is none). The answer is the daemon's JSON, passed on as it is.
     */
    async settings(route: SettingsRoute, { query, body }: { query?: Record<string, string>; body?: unknown } = {}) {
      const method = SETTINGS_ROUTES[route];
      return answer(route, { method, ...(query ? { query } : {}), ...(method === 'POST' ? { body: body ?? {} } : {}) });
    },
    /**
     * A call of a folder's suggestions or sharing (checked by `folderRouteArg` and `settingsCallArg` first), with the
     * method `FOLDER_ROUTES` gives it; the daemon's JSON passed on as it is.
     */
    async folderCall(route: FolderRoute, { query, body }: { query?: Record<string, string>; body?: unknown } = {}) {
      const method = FOLDER_ROUTES[route];
      return answer(route, { method, ...(query ? { query } : {}), ...(method === 'POST' ? { body: body ?? {} } : {}) });
    },
    /**
     * The Library event stream's `folders/progress` (where a folder's send stands), which the daemon sends to its event
     * stream only, not to an app's connection: read until `signal` aborts or the stream ends (the promise settles then).
     */
    async folderProgress(onProgress: (event: FolderProgressEvent) => void, signal: AbortSignal) {
      const response = await send(LIBRARY_ROUTES.events, { signal });
      if (!response.ok || !response.body) throw new LibraryError(`HTTP ${response.status}`, { status: response.status });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let at: number;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const data = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          let event: unknown;
          try {
            event = JSON.parse(data);
          } catch {
            continue;
          }
          const e = objectOf(event);
          if (e.type === 'folders/progress' && typeof e.id === 'string' && typeof e.site === 'string' && e.progress && typeof e.progress === 'object') onProgress(event as FolderProgressEvent);
        }
      }
    },
    async list() {
      const [list, types] = await Promise.all([call(LIBRARY_ROUTES.artifacts), call(LIBRARY_ROUTES.types)]);
      return artifactList(list, types, HARNESS);
    },
    async artifact(id: string) {
      return pageView(await call(LIBRARY_ROUTES.artifact, { query: { id } }), HARNESS);
    },
    async update(id: string, patch: { title?: string; pinned?: boolean }) {
      return pageView(await call(LIBRARY_ROUTES.update, { body: { id, ...patch } }), HARNESS);
    },
    async remove(id: string) {
      return deleteAnswer(await call(LIBRARY_ROUTES.delete, { body: { id } }), id);
    },
    async restore(trash: string) {
      if (typeof trash !== 'string' || !TRASH_NAME.test(trash)) throw new LibraryError('not a trash entry');
      return pageView(await call(LIBRARY_ROUTES.restore, { body: { id: trash } }), HARNESS);
    },
    async duplicate(id: string, options: { title?: string; folderId?: string | null } = {}) {
      return pageView(
        await call(LIBRARY_ROUTES.duplicate, {
          body: {
            id,
            ...(options.title !== undefined ? { name: options.title } : {}),
            ...(options.folderId !== undefined ? { folderId: options.folderId } : {}),
          },
        }),
        HARNESS,
      );
    },
    /**
     * A new artifact of `type`: started blank when the type is one that goes straight to its editor; in `folder`
     * (absolute) when given, else where the daemon puts new artifacts.
     */
    async create({ type, title, folder, folderId }: { type: string; title?: string; folder?: string; folderId?: string }) {
      const made = await call(LIBRARY_ROUTES.create, {
        body: {
          type,
          ...(title ? { title } : {}),
          ...(folder ? { folder } : {}),
          ...(startsBlank(type) ? { blank: true } : {}),
          // The library folder it is filed in: where the page was when it was made (not where its files go).
          ...(folderId ? { folderId } : {}),
        },
      });
      if (typeof made?.id !== 'string' || !made.id) throw new LibraryError('the daemon made no artifact');
      return made;
    },
    /** The artifact's record as the daemon keeps it (its folder is `root`): for this process only, never the page. */
    async record(id: string) {
      return call(LIBRARY_ROUTES.artifact, { query: { id } });
    },
    /** "Open Folder": an artifact folder on this computer joins the library, owned by nobody (`artifacts.add`). */
    async add(folder: string) {
      const made = await call(LIBRARY_ROUTES.add, { body: { folder } });
      if (typeof made?.id !== 'string' || !made.id) throw new LibraryError('the daemon added no artifact');
      return made;
    },
    /** "Import": a zip of an artifact made into one here (`artifacts.import`), where the daemon puts new ones. */
    async importZip(bytes: Uint8Array<ArrayBuffer>, name: string) {
      const made = await call(LIBRARY_ROUTES.import, { method: 'POST', query: { name }, body: bytes, contentType: 'application/zip' });
      if (typeof made?.id !== 'string' || !made.id) throw new LibraryError('the daemon imported no artifact');
      return made;
    },
    /**
     * "Import from link": a copy of an artifact shared to the web, or of a design canvas, a slide deck, a design system
     * or a page shared on claude.ai, from its link (checked by `linkArg` first), made where the daemon puts new ones (`artifacts.import` with its `url`); with
     * the daemon's `notes` when the copy left something out. A failure carries the daemon's code.
     */
    async importLink(url: string) {
      const made = await call(LIBRARY_ROUTES.import, { body: { url } });
      if (typeof made?.id !== 'string' || !made.id) throw new LibraryError('the daemon imported no artifact');
      return importedView(made, HARNESS);
    },
    /**
     * The library's folders (`folders*`), checked by the `folder…Arg` functions first. A refusal throws with the
     * daemon's code (`folder_stale`, `not_found`, …), which reaches the page over the bridge as it is.
     */
    folders: {
      async list() {
        return folderList(await call(LIBRARY_ROUTES.folders));
      },
      async create(name: string, parentId: string | null, options: { description?: string; source?: FolderSource; follow?: FolderFollow; artifacts?: string[] } = {}) {
        return folderOf(await call(LIBRARY_ROUTES.foldersCreate, { body: { name, parentId, ...options } }));
      },
      async update(id: string, patch: { name?: string; pinned?: boolean; description?: string; instructions?: string; home?: string | null; follow?: FolderFollow }, etag?: string) {
        return folderOf(await call(LIBRARY_ROUTES.foldersUpdate, { body: { id, ...patch, ...(etag ? { etag } : {}) } }));
      },
      async remove(id: string, { etag, contents }: { etag?: string; contents?: 'up' } = {}) {
        await call(LIBRARY_ROUTES.foldersDelete, { body: { id, ...(etag ? { etag } : {}), ...(contents ? { contents } : {}) } });
        return true;
      },
      async move(what: { kind: 'artifact' | 'folder'; id: string }, to: string | null, from?: string | null, options: { confirm?: string; publish?: boolean } = {}) {
        await call(LIBRARY_ROUTES.foldersMove, { body: { kind: what.kind, id: what.id, to, ...(from !== undefined ? { from } : {}), ...options } });
        return true;
      },
    },
    /** The artifact's folder was moved to `folder` (`artifacts.relocate`). */
    async relocate(id: string, folder: string) {
      return call(LIBRARY_ROUTES.relocate, { body: { id, folder } });
    },
    /** A type's page of the artifact (for its thumbnail): an address that stays in this process. */
    async preview(id: string) {
      const out = await call(LIBRARY_ROUTES.preview, { body: { id } });
      return typeof out?.page_url === 'string' ? out.page_url : null;
    },
    async saveThumbnail(id: string, version: string, jpeg: Uint8Array<ArrayBuffer>) {
      const out = await call(LIBRARY_ROUTES.thumbnail, { method: 'POST', query: { id, v: version }, body: jpeg, contentType: 'image/jpeg' });
      return typeof out?.thumbnail === 'string' ? out.thumbnail : version || null;
    },
    /** The saved thumbnail, as the daemon answers it (a Response). */
    thumbnail(id: string, version: string) {
      return send(LIBRARY_ROUTES.thumbnail, { query: { id, v: version } });
    },
  };
}

/** The folder a `folders.create` or `folders.update` answers, in the page's shape; a throw when it answered none. */
function folderOf(answer: { folder?: FolderView }): PageFolder {
  const folder = folderList({ folders: answer?.folder && typeof answer.folder === 'object' ? [answer.folder] : [] }).folders[0];
  if (!folder) throw new LibraryError('the daemon answered no folder');
  return folder;
}
