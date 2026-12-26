/**
 * Link: the daemon's side of keeping published artifacts in step with cloud hosts.
 *
 * A published artifact keeps its folder: it becomes the working copy, and the host is the authority. The agent keeps
 * writing files there with its own tools; {@link LinkHub} watches the folder (and rescans after a tool wrote, on a
 * timer and when the host says files changed) and settles each path by comparing three etags: the working copy's,
 * the host's (`link.manifest`) and `base`, the one both had at the last sync (`ArtifactRecord.remote.base`):
 *
 * - only the working copy changed: pushed with `if_match` = the base etag (`null` for a new file);
 * - only the host changed: pulled into the working copy (atomically) and recorded as the person's edit, so the
 *   agent's next `Artifact read` lists it in `changed_files`;
 * - both changed (or a push is refused): the host's version goes to the path, the working copy's is kept under
 *   `_agent/conflicts/<path>`, and the owning session is told in its next tool result.
 *
 * Deletions follow the same rules. Only the paths `linkSynced` allows travel (no `.artifact.json`, no `history/`, nothing
 * the export zip leaves out), and `doc/` and `sheet/` (written only by the host's server) are pulled as a read-only
 * mirror, never pushed. When the host cannot be reached the writes stay in the working copy and the sync is retried
 * with back-off.
 *
 * A pulled path counts as a person's edit (`changed_files`) when a `files` event named it, or when nothing explains
 * it otherwise: not when the agent's own forwarded call wrote it (a `link.call` is not echoed as an event), and never
 * for `comments.json` (comments reach the agent as wakes).
 *
 * Each remote has one event stream (`link.events`): `wake` goes to the wake router as a page's wake does, `files`
 * starts a sync, `artifact` renames or unlinks, `data-refresh` asks for a dashboard's live data to be run again here
 * (`data-refresh.ts` holds that rule). Each event is acknowledged once handled.
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, type Dirent, type FSWatcher } from 'node:fs';
import { dirname, extname, join, sep } from 'node:path';
import {
  OpenArtifactsError,
  artifactUrl,
  linkSynced,
  serverWrittenPath,
  type ArtifactRecord,
  type ArtifactRemote,
  type CloudPublishMode,
  type CloudSettings,
  type LinkDeviceStart,
  type LinkEvent,
  type LinkHello,
  LINK_ROUTES,
  LINK_SHARE_SCOPE,
  type ShareRequest,
  type ShareView,
  type SiteSyncView,
  type LinkRequestState,
  type LinkUser,
  type WakeItemIds,
  wakeItemsOf,
  type LinkWrite,
  type OpenArtifactsSettings,
  type RemoteErrorCode,
  type WakeRequestItem,
  type WakeSender,
  type WakeThread,
  type LinkSiteType,
  type SiteTypeVisibility,
  SITE_TYPE_VISIBILITIES,
  TYPE_ID,
  siteTypePageOf,
  siteTypePagePath,
  type TypesPublishResponse,
  type TypesUnpublishResponse,
  type FolderNoteAnswer,
  type FolderNoteWrite,
  type TrashEmptyPreview,
  type TrashEmptyResult,
  TYPE_PUBLISHER_HEADER,
  headerOrLegacy,
  SITE_DISABLED,
  WEB_SHARE_DISABLED,
  sharingOf,
  ARTIFACT_ID,
} from '@openartifactsai/protocol';
import type { Inbox } from './inbox.ts';
import { inside, writeFileAtomic } from './paths.ts';
import { tokenHash, type CloudPreset } from './preset.ts';
import {
  LinkClient,
  REMOTE_NAME,
  RemotesFile,
  checkHost,
  decodedHeader,
  insecureOrigin,
  isQuotaError,
  insecureWarning,
  linkDevice,
  linkToken,
  pageOfSite,
  parseLinkEvent,
  pollDeviceToken,
  readSse,
  remoteErrorCode,
  remoteNameFor,
  tokenFields,
  type StoredRemote,
} from './remote.ts';
import { sessionKeyOf, userEditsAfter, type ArtifactStore } from './store.ts';
import { fetchTypePackageAnswer } from './type-packages.ts';
import { PAGE_NO_SITE, typePublishRefusal, type TypeInfo } from './types.ts';
import type { PackedType } from './type-packages.ts';
import { UNOWNED_KEY, type WakeItem, type WakeResult } from './wake.ts';

/**
 * Actions that always run on the working copy, published or not: `check`, and the ones the host refuses because they
 * need this computer's disk or browser (`upload`, `snapshot`, `share`, Docs `duplicate`). Docs `import` is not here:
 * it writes `doc/`, which a sync never pushes, so the host's refusal is passed on rather than losing the import.
 */
const LOCAL_ACTIONS = new Set(['check', 'upload', 'snapshot', 'share', 'duplicate']);
/**
 * Rendering actions of a type that run on the working copy even when its store is the server's (decision 26: the host
 * never runs a browser): read-only, they draw or write files on this computer with its own headless Chrome and tools.
 * A sync brings the host's latest first ({@link LinkHub.freshen}). `snapshot` is local for every type
 * ({@link LOCAL_ACTIONS}); a Design's `inspect` measures its artboard the same way; Motion stills are the type server's `stills` command on the folder, not an action.
 */
const LOCAL_RENDERS: Readonly<Record<string, ReadonlySet<string>>> = { docs: new Set(['export']), design: new Set(['inspect']) };
/** Actions forwarded to the host for a published artifact, whatever its type. */
const FORWARDED_ACTIONS = new Set(['context', 'asking', 'summary']);
/** Stores whose files only their server writes: every action of such a type (but {@link LOCAL_ACTIONS}) is forwarded. */
const SERVER_STORES = new Set(['doc', 'workbook']);
/**
 * Syncs soon after an artifact's watch starts, ms after it. The OS arms a new watch in the background (FSEvents on
 * macOS): a write made in that moment is never reported, and without these it would wait for the rescan timer.
 */
const ARM_SYNC_MS: readonly number[] = [300, 1_500];
/** Largest batch of pushes in one `link.files` request, bytes before base64. */
const PUSH_BATCH_BYTES = 4 << 20;
/** Event ids remembered per remote, so a redelivered event is acknowledged but not handled twice. */
const HANDLED_KEEP = 2000;
/** How long request states gather before a site is told of them in one call, ms. */
const REPORT_DELAY_MS = 150;
/** Most request states in one `link.requests` call, and most kept for a remote that cannot be reached. */
const REPORT_BATCH = 200;
const REPORTS_KEEP = 1000;
/** How many times in a row telling a site may fail before what was kept for it is dropped. */
const REPORT_TRIES = 8;
/** How long a remote's answer to whether it keeps request states is trusted, ms. */
const FOLLOWS_KEEP_MS = 10 * 60_000;

/** The requests and threads of a wake event that carry an id, as {@link wakeItemsOf} reads them. */
function wakeIdsOf(event: Extract<LinkEvent, { type: 'wake' }>): WakeItemIds {
  const withId = (list: unknown): Array<{ id: string }> => (Array.isArray(list) ? list.filter((item): item is { id: string } => !!item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') : []);
  return { requests: withId(event.requests), threads: withId(event.threads) };
}
/** How long a path the agent wrote through `link.call` waits to be pulled as the agent's own, ms. */
const AGENT_PATH_MS = 60_000;
/** After a forwarded call, how long pulled paths no person's event names count as the agent's, ms. */
const AGENT_CALL_MS = 3000;
/** Pulled, but never a person's edit of the content. */
const NOT_AN_EDIT = new Set(['comments.json']);

const envMs = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value >= 0 ? value : fallback;
};

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const message = (error: unknown): string => (error as Error)?.message ?? String(error);

/** A wake event's sender, when it is a well-formed non-owner (the owner sends with no `from`), else undefined. */
export function wakeSenderOf(value: unknown): WakeSender | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { name, role } = value as { name?: unknown; role?: unknown };
  if (typeof name !== 'string' || !name.trim()) return undefined;
  if (role !== 'editor' && role !== 'commenter' && role !== 'viewer') return undefined;
  return { name: name.trim().slice(0, 80), role };
}

/** A path under `_agent/conflicts/` that is not taken yet. */
function conflictFile(root: string, path: string): string {
  const first = inside(root, `_agent/conflicts/${path}`);
  if (!existsSync(first)) return first;
  const ext = extname(first);
  const stem = first.slice(0, first.length - ext.length);
  for (let n = 2; ; n++) {
    const next = `${stem}.${n}${ext}`;
    if (!existsSync(next)) return next;
  }
}

/** What the CLI's `remote add` gets back to show the person. */
export interface SignInStart {
  name: string;
  host: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  /** Whether the approval page was opened in the browser. */
  opened: boolean;
  /** Said when the host is reached over plain http beyond this computer ({@link insecureWarning}). */
  warning?: string;
}

/** A device sign-in under way. */
interface SignInFlow {
  host: string;
  start: LinkDeviceStart;
  /** When the code runs out (ms). */
  expiresAt: number;
  abort: AbortController;
  done: Promise<LinkUser>;
  outcome: { user: LinkUser } | { error: OpenArtifactsError } | null;
}

/** The sync state of one published artifact (in memory). */
interface SyncState {
  watcher: FSWatcher | null;
  debounce: ReturnType<typeof setTimeout> | undefined;
  rescan: ReturnType<typeof setInterval> | undefined;
  /** The catch-up syncs after the watch starts ({@link ARM_SYNC_MS}). */
  arming: ReturnType<typeof setTimeout>[];
  retry: ReturnType<typeof setTimeout> | undefined;
  running: Promise<void> | null;
  again: boolean;
  attempt: number;
  /** Paths of the working copy not on the host yet. */
  pending: string[];
  lastError: string | null;
  /** {@link lastError} as a stable code. */
  lastCode: RemoteErrorCode | null;
  lastSyncAt: string | null;
  /** Paths the agent wrote on the host (an event by the agent, or its own `link.call`), until they are pulled: path -> until when (ms). */
  agentPaths: Map<string, number>;
  /** Paths a person's `files` event named, until they are pulled. */
  personPaths: Set<string>;
  /** Until when (ms) pulled paths no person's event names are the agent's (after a forwarded write). */
  agentUntil: number;
  /** Etag cache of the working copy: path -> size, mtime and etag. */
  hashes: Map<string, { size: number; mtimeMs: number; etag: string }>;
  /**
   * The host may have changed since it was last asked (an event named it, the stream came back, a pass failed): the next
   * pass reads its manifest. Otherwise a pass with nothing to send reads only the folder, while the stream is connected.
   */
  hostDirty: boolean;
  /** When the host's manifest was last read (ms). */
  hostCheckedAt: number;
}

/** The event stream of one remote. */
interface EventStream {
  abort: AbortController;
  connected: boolean;
  attempt: number;
  lastError: string | null;
  /** {@link lastError} as a stable code. */
  lastCode: RemoteErrorCode | null;
  /** The last failure, until the wait after it is chosen. */
  failure?: unknown;
}

/** How soon after an event for an artifact not here the offline copy looks at the site's list, ms. */
const MIRROR_EVENT_MS = 2000;
/** At least this many linked artifacts gone from a site at once, and most of them, and the offline copy moves none. */
const MIRROR_MASS_GONE = 5;

/** How long an artifact whose host sent no event is not asked again (the rescan reads only the folder), ms. */
const hostCheckMs = (): number => envMs('OPEN_ARTIFACTS_LINK_HOST_CHECK_MS', 60 * 60_000);
/**
 * How long an artifact with nothing to send is not asked again while its remote's event stream is down, ms. Without the
 * stream nothing says that the host changed, so it is asked sooner than {@link hostCheckMs}, but not on every rescan:
 * each ask is a request on the host, and a stream that stays down for hours would otherwise cost one for every linked
 * artifact every 30 seconds. The stream coming back asks every artifact at once.
 */
const streamDownCheckMs = (): number => envMs('OPEN_ARTIFACTS_LINK_STREAM_DOWN_CHECK_MS', 10 * 60_000);

/** The longest an event stream waits for a spent quota before it looks again, ms. */
const STREAM_QUOTA_MAX_MS = 15 * 60_000;

/** What a status or a tool result says while a host's daily quota is spent. */
export function quotaNote(host: string, until: number): string {
  return `${host} has used up its daily free quota, so it takes no writes until ${new Date(until).toISOString()}. Edits made here are kept and queued on this computer, changes made on the site still come down, and the queued edits sync by themselves once it takes writes again (open-artifacts remote status lists what is pending).`;
}

/** What a status or a tool result says while a host cannot be reached. */
export function queuedNote(host: string): string {
  return `${host} cannot be reached now. Edits made in the folder are kept and queued on this computer, and they sync when it is back (open-artifacts remote status lists what is pending). Actions that run on the host (ArtifactData, ArtifactComments, a Docs or Sheets call) wait until then.`;
}

/** What `remote status` shows of one remote. */
export interface RemoteStatus {
  name: string;
  host: string;
  user: LinkUser | null;
  signedIn: boolean;
  connected: boolean;
  reachable: boolean;
  lastEventId: string | null;
  lastError: string | null;
  /** {@link lastError} as a stable code, `null` with it: what the Shell acts on (the text is for people). */
  code: RemoteErrorCode | null;
  /** While the host cannot be reached: says plainly that edits are queued on this computer ({@link queuedNote}). */
  note?: string;
  /** The remote used when none is named (`sharing.defaultSite`, the older `cloud.default`, or the only one); absent when it is not. */
  default?: boolean;
  /** Added by an install-time preset (`OPEN_ARTIFACTS_REMOTE`, `preset.json`). */
  preset?: boolean;
  /** Reached over plain http beyond this computer: not encrypted. */
  insecure?: boolean;
  /**
   * A preset remote that is not signed in: the approval the person opens to sign this computer in (no browser is
   * opened for them). Absent while none is under way.
   */
  approval?: RemoteApproval;
  /** The site takes no writes until then (ISO): its daily quota is spent. Absent otherwise. */
  writesPausedUntil?: string;
  /** The offline copy of the person's artifacts there, when it is on (`sharing.sites.<name>.mirror`). */
  mirror?: MirrorStatus;
  artifacts: RemoteArtifactStatus[];
}

/** A device sign-in waiting for the person, as {@link RemoteStatus.approval}. */
export interface RemoteApproval {
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  /** When the code runs out (ISO). */
  expires_at: string;
}

/** Automatic publishing as a whole, beside the remotes in `GET remotes` and `remote status`. */
export interface CloudStatus {
  /** The default remote's name, or `null` when there is none to use. */
  default: string | null;
  publish: CloudPublishMode;
  /** Artifacts waiting to be published by themselves (being published, or retried after a failure). */
  pending: AutoPublishStatus[];
}

/** One artifact automatic publishing has not got onto its site yet. */
export interface AutoPublishStatus {
  id: string;
  url: string;
  title: string;
  /** The remote it goes to, `null` when there is none. */
  remote: string | null;
  attempts: number;
  lastError: string | null;
  code: RemoteErrorCode | null;
  /** When it is tried again (ISO), while a retry waits. */
  nextAt: string | null;
}

/** The state of one artifact automatic publishing works on (in memory). */
interface AutoState {
  timer: ReturnType<typeof setTimeout> | undefined;
  running: Promise<void> | null;
  attempts: number;
  lastError: string | null;
  lastCode: RemoteErrorCode | null;
  nextAt: number | null;
  /** The agent was told about a failure (once). */
  told: boolean;
}

/** One published artifact in {@link RemoteStatus}: where it is, when it last synced, what waits, and why it failed. */
export interface RemoteArtifactStatus {
  id: string;
  url: string;
  title: string;
  view_url: string;
  syncedAt: string | null;
  lastSyncAt: string | null;
  pending: string[];
  lastError: string | null;
  /** {@link lastError} as a stable code, `null` with it. */
  code: RemoteErrorCode | null;
  /** Copies kept aside under `_agent/conflicts/` (the host's version won each path); absent when there are none. */
  conflicts?: string[];
}

/** The copies kept aside under `_agent/conflicts/` in an artifact's folder (paths under it, `/`-separated). */
export function conflictCopies(root: string): string[] {
  const dir = join(root, '_agent', 'conflicts');
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).split(sep).join('/'))
      .sort();
  } catch {
    return [];
  }
}

/** Options of {@link LinkHub}. */
export interface LinkHubOptions {
  store: ArtifactStore;
  inbox: Inbox;
  settings: () => OpenArtifactsSettings;
  /** Routes a comment thread or page request to the artifact's owner, as the Type API's wake does. */
  wake: (id: string, item: WakeItem) => Promise<WakeResult>;
  /** Keeps a request the person only prepared for the owner's next turn, as the Type API's staged wake does. */
  stage?: (id: string, request: WakeRequestItem) => WakeResult;
  /**
   * The items are about to be routed, and came from the remote `name`: whoever follows requests remembers it, and
   * tells that site where they stand ({@link LinkHub.requestState}).
   */
  fromSite?: (id: string, items: WakeItemIds, name: string) => void;
  /** Where everything the remote `name` sent stands now: said again when its stream connects (a restart, a site that was away). */
  sentFrom?: (name: string) => Array<{ artifactId: string } & Pick<LinkRequestState, 'id' | 'kind' | 'state'>>;
  /** The artifact's folder as a zip, from its type server's archive. */
  archive: (record: ArtifactRecord) => Promise<Uint8Array>;
  /** Opens the sign-in page in this computer's browser; `null` never does. */
  browse: ((url: string) => boolean) | null;
  log: (line: string) => void;
  version: string;
  fetch?: typeof fetch;
  /**
   * Saves the person's change to the default site or to automatic publishing and makes it the settings in effect. The
   * daemon writes it to `sharing.defaultSite` and `sharing.autoShare` (`null` clears the default).
   */
  saveCloud?: (patch: { [K in keyof CloudSettings]?: CloudSettings[K] | null }) => void;
  /**
   * Where artifacts are published by themselves: the default site when it is a remote this computer is connected to
   * (`sites.ts`), else `null`. Unset: {@link LinkHub.defaultRemote}.
   */
  autoSite?: () => string | null;
  /** Plain http is allowed for any host (`OPEN_ARTIFACTS_REMOTE_INSECURE_HTTP=1`). */
  insecureHttp?: () => boolean;
  /** An automatic publish of the artifact failed (what {@link LinkHub.autoState} answers changed): its Share panel is told. */
  autoChanged?: (id: string) => void;
  /** Live data of published dashboards (`data-refresh.ts`): told of publishes, unpublishes and refresh requests. */
  data?: LinkDataHooks;
  /**
   * Why an artifact cannot go to a site at all (its type has no site support yet: a `page`), or `null`. Such an
   * artifact is never published, by hand or by itself.
   */
  localOnly?: (record: ArtifactRecord) => string | null;
  /**
   * Whether the artifact is a page (the built-in `page` type): it goes only to a site whose `hello` says
   * `features.pages`, and its declared capabilities travel by `link.capabilities` and the `artifact` event.
   */
  needsPages?: (record: ArtifactRecord) => boolean;
  /**
   * The artifact's type when it is a custom type a site runs once it is published there (`isSiteKindType`), else
   * null: such an artifact goes only to a site whose catalog has its type (the same uid). Automatic publishing leaves
   * it alone: its type goes to a site by the person's hand.
   */
  siteType?: (record: ArtifactRecord) => TypeInfo | null;
  /** Packs a type folder for a site (`packTypeBytes`: the `--for-share` checks first). */
  packType?: (type: TypeInfo, workspace: string | null) => Promise<PackedType>;
  /**
   * Adds a site's export of its artifact `id` as a new local artifact under that id, in the home's artifacts folder
   * (the offline copy, `sharing.sites.<name>.mirror`). Throws when it cannot (its type is not installed here, a bad
   * zip): nothing is left behind then.
   */
  mirrorImport?: (zip: Uint8Array, artifact: { id: string; title: string; type: string; name: string; remote: ArtifactRemote }) => Promise<ArtifactRecord>;
  /** The id of the site a remote is, as `sharing.sites` keys it (`sites.ts`); the remote's name when left out. */
  siteOfRemote?: (remote: string) => string;
}

/** The offline copy of one site (`sharing.sites.<name>.mirror`), in {@link RemoteStatus.mirror}. */
export interface MirrorStatus {
  /** When the last pass over the site's list finished (ISO), `null` before the first. */
  lastAt: string | null;
  /** The person's artifacts on the site that have a copy here. */
  copies: number;
  /** Deletes made here that wait to reach the site's trash. */
  deletes: number;
  /** Artifacts of the site that could not be copied here, and why (a type not installed here, too large...). */
  failed: Array<{ id: string; title: string; error: string }>;
  lastError: string | null;
  code: RemoteErrorCode | null;
}

/** The state of one site's offline copy (in memory). */
interface MirrorState {
  timer: ReturnType<typeof setTimeout> | undefined;
  running: Promise<void> | null;
  again: boolean;
  attempt: number;
  lastAt: string | null;
  copies: number;
  lastError: string | null;
  lastCode: RemoteErrorCode | null;
  /** By artifact id: why it could not be copied, and whether trying again can help before the site's version changes. */
  failed: Map<string, { title: string; error: string; final: boolean }>;
}

/** The largest export taken for an offline copy, bytes (`OPEN_ARTIFACTS_MIRROR_MAX_BYTES`). */
const mirrorMaxBytes = (): number => envMs('OPEN_ARTIFACTS_MIRROR_MAX_BYTES', 200 << 20);
/** Failures that come back each time until something changes here or on the site: not tried again on every pass. */
const MIRROR_FINAL = new Set(['type_missing', 'bad_archive', 'too_large', 'invalid_argument', 'unsupported']);

/** Why a site takes no published types: older, or its app and pages share one domain. */
const TYPES_NO_SITE = 'This site keeps no published types (it is older than this Open Artifacts, or it serves everything on one domain).';

/** How long `types.sites` waits for each site's list, ms (`OPEN_ARTIFACTS_SITE_TYPES_MS`: tests set a short one). */
const siteTypesMs = (): number => ((v) => (Number.isFinite(v) && v > 0 ? v : 5000))(Number(process.env.OPEN_ARTIFACTS_SITE_TYPES_MS));
/** The most types read from one site's list. */
const SITE_TYPES_MAX = 500;

/** One type a site listed, as read here ({@link siteTypeListed}), with its page on that site. */
export type SiteTypeListed = LinkSiteType & { page: string };

/** One remote's answer to {@link LinkHub.siteTypeLists}. */
export interface SiteTypeList {
  remote: string;
  host: string;
  types: SiteTypeListed[];
  error: string | null;
  code: 'unreachable' | 'timeout' | 'signed_out' | 'unsupported' | 'refused' | 'error' | null;
}

/** Someone else's words on one line: no control or direction characters, at most `max` characters. */
const plainText = (text: string, max: number): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, max);

/**
 * One entry of a site's `link.types.list`, read defensively (it is the site's, and its strings its publishers'): null
 * when its id is not a type id or its uid, name or version is missing. Strings are cut to a length a card can show;
 * the page address is made here from the remote's own address (`<origin>/t/<id>`), never taken from the site.
 */
export function siteTypeListed(value: unknown, host: string): SiteTypeListed | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const str = (x: unknown, max: number): string => (typeof x === 'string' ? plainText(x, max) : '');
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, 50).map((s) => plainText(s, 200)) : []);
  if (typeof v.id !== 'string' || !TYPE_ID.test(v.id) || typeof v.uid !== 'string' || !v.uid || typeof v.name !== 'string' || typeof v.version !== 'string') return null;
  let origin: string;
  try {
    origin = new URL(host).origin;
  } catch {
    return null;
  }
  const page = origin + siteTypePagePath(v.id);
  if (!siteTypePageOf(page)) return null;
  const publisher = v.publisher && typeof v.publisher === 'object' ? (v.publisher as Record<string, unknown>) : {};
  return {
    id: v.id,
    uid: str(v.uid, 128),
    name: str(v.name, 200) || v.id,
    version: str(v.version, 64),
    description: str(v.description, 2000),
    visibility: (SITE_TYPE_VISIBILITIES as readonly unknown[]).includes(v.visibility) ? (v.visibility as SiteTypeVisibility) : 'private',
    publisher: { id: str(publisher.id, 100), name: typeof publisher.name === 'string' ? plainText(publisher.name, 200) : null },
    mine: v.mine === true,
    unpublished: v.unpublished === true,
    sha256: /^[0-9a-f]{64}$/.test(String(v.sha256)) ? String(v.sha256) : '',
    bytes: typeof v.bytes === 'number' && Number.isFinite(v.bytes) ? v.bytes : 0,
    capabilities: strings(v.capabilities),
    network: strings(v.network),
    createdAt: str(v.createdAt, 40),
    updatedAt: str(v.updatedAt, 40),
    page,
  };
}

/** {@link LinkHubOptions.data}. */
export interface LinkDataHooks {
  /** An artifact was published (by a person, an agent or by itself). */
  published(id: string): void;
  /** A page on the host asked for its live data to be refreshed (`queries`: dataset ids, else all). */
  requested(id: string, queries?: string[]): void;
  /** An artifact is no longer published (unpublished here, or removed on the host). */
  unpublished(record: ArtifactRecord): void;
}

/** A page record's declared capabilities, `{}` when it declares none. */
function capabilitiesOfRecord(record: ArtifactRecord): Record<string, unknown> {
  return record.capabilities && typeof record.capabilities === 'object' ? record.capabilities : {};
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Whether two JSON values are the same, keys in any order. */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(norm) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** How long after a create the first automatic publish is tried, ms (the tool's answer goes out first). */
const AUTO_FIRST_MS = 200;

/** Whether a remote's host is the origin `origin` (scheme, host and port). */
function sameOrigin(host: string, origin: string): boolean {
  try {
    return new URL(host).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/** Links the daemon to its cloud remotes. */
export class LinkHub {
  readonly remotes = new RemotesFile();
  private readonly o: LinkHubOptions;
  private readonly clients = new Map<string, LinkClient>();
  private readonly streams = new Map<string, EventStream>();
  private readonly flows = new Map<string, SignInFlow>();
  private readonly syncs = new Map<string, SyncState>();
  private readonly handled = new Map<string, Set<string>>();
  private readonly autos = new Map<string, AutoState>();
  /** Preset remotes waiting for the person's approval, whose link the agent was told about (once per remote). */
  private readonly approvalsTold = new Set<string>();
  /** Preset remotes whose approval is being started (one device code at a time). */
  private readonly approvalsStarting = new Set<string>();
  /** Why the preset could not be applied, for `remote status` (no secret in it). */
  presetProblem: string | null = null;
  private presetRetry: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** Where requests stand that a site is yet to be told, by remote, then by artifact and item: the latest of each. */
  private readonly reports = new Map<string, Map<string, LinkRequestState>>();
  private readonly reportTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly reporting = new Set<string>();
  private readonly reportTries = new Map<string, number>();
  /** Whether a remote takes `link.requests` (its `hello`), and until when that answer is kept. */
  private readonly follows = new Map<string, { yes: boolean; until: number }>();
  /** Each remote's last `link.hello` (in memory, read again when stale or after a sign-in): what it offers this token. */
  private readonly hellos = new Map<string, { hello: LinkHello; at: number }>();
  /** One `link.hello` at a time per remote. */
  private readonly helloReads = new Map<string, Promise<LinkHello>>();

  /** The offline copy of each site that keeps one. */
  private readonly mirrors = new Map<string, MirrorState>();
  private mirrorTick: ReturnType<typeof setInterval> | undefined;

  constructor(options: LinkHubOptions) {
    this.o = options;
    // An artifact of a site that keeps an offline copy here, deleted here: it goes to the site's trash too. Marked on
    // the trashed record first, so a delete made while the site is away (or before a restart) is not lost.
    this.o.store.on?.('changed', (record: ArtifactRecord & { removed?: boolean }) => {
      const remote = record.remote;
      if (!remote) return;
      if (!record.removed) {
        // Put back here (Undo) before its delete reached the site: nothing is sent, it stays linked.
        if (remote.deleted) {
          const { deleted: _deleted, ...kept } = remote;
          this.o.store.update(record.id, { remote: kept, updatedAt: record.updatedAt });
          this.track(record.id);
          this.o.log(`link: ${record.id} was put back here before its delete reached ${remote.name}: it stays linked`);
        } else if (remote.siteRemoved) {
          // Put back here after the site deleted it: the site has it in its trash, so it is local only now.
          this.o.store.update(record.id, { remote: null, autoPublish: 'off', updatedAt: record.updatedAt });
          this.o.log(`link: ${record.id}, deleted on ${remote.name}, was put back here: local only now`);
        }
        return;
      }
      if (remote.deleted || remote.siteRemoved || !this.mirrorOn(remote.name)) return;
      this.o.store.updateTrashed(record.id, { remote: { ...remote, deleted: new Date().toISOString() } });
      this.untrack(record.id);
      this.mirrorSoon(remote.name, 0);
    });
  }

  private get retryMs(): number {
    return envMs('OPEN_ARTIFACTS_LINK_RETRY_MS', 1000);
  }

  private get rescanMs(): number {
    return envMs('OPEN_ARTIFACTS_LINK_RESCAN_MS', 30_000);
  }

  /** Back-off after `attempt` failures, with jitter: 1, 2, 4 ... times the base, at most 60 times it. */
  private backoff(attempt: number): number {
    const base = this.retryMs;
    const wait = Math.min(base * 2 ** attempt, base * 60);
    return Math.round(wait * (0.7 + Math.random() * 0.6));
  }

  /**
   * How long to wait after `error`, the `attempt`th failure in a row: until the host takes writes again when it said its
   * daily quota is spent (its `Retry-After`, plus up to two minutes of jitter so that computers do not all come back at
   * once, never more than `cap`), else {@link backoff}. Retrying every minute against a spent quota only adds refusals.
   */
  private waitAfter(error: unknown, attempt: number, cap = Infinity): number {
    if (isQuotaError(error) && typeof error.retryAfterMs === 'number') {
      const jitter = Math.random() * Math.min(120_000, error.retryAfterMs * 0.1);
      return Math.max(this.retryMs, Math.min(Math.round(error.retryAfterMs + jitter), cap));
    }
    return this.backoff(attempt);
  }

  /**
   * Connects the remotes and starts syncing what is published (nothing happens without a remote), after applying the
   * install-time `preset` (a remote to add, a token to sign in with); artifacts waiting to be published by themselves
   * are tried again.
   */
  start(preset: CloudPreset = {}): void {
    for (const [name, remote] of Object.entries(this.remotes.list())) if (remote.refreshToken) this.connect(name);
    for (const record of this.o.store.list()) {
      if (record.remote) this.track(record.id);
      else if (record.autoPublish === 'pending') this.scheduleAuto(record.id, AUTO_FIRST_MS);
    }
    void this.applyPreset(preset, 0);
    const every = envMs('OPEN_ARTIFACTS_LINK_MIRROR_MS', 60 * 60_000);
    if (every > 0) {
      this.mirrorTick = setInterval(() => {
        for (const [name, remote] of Object.entries(this.remotes.list())) if (remote.refreshToken && this.mirrorOn(name)) this.mirrorSoon(name, 0);
      }, every);
      this.mirrorTick.unref?.();
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.mirrorTick);
    for (const state of this.mirrors.values()) clearTimeout(state.timer);
    clearTimeout(this.presetRetry);
    for (const flow of this.flows.values()) flow.abort.abort();
    for (const stream of this.streams.values()) stream.abort.abort();
    for (const id of [...this.syncs.keys()]) this.untrack(id);
    for (const state of this.autos.values()) clearTimeout(state.timer);
    this.autos.clear();
    for (const timer of this.reportTimers.values()) clearTimeout(timer);
    this.reportTimers.clear();
  }

  // ---- where requests from a site stand ------------------------------------------------------------------------------

  /** Whether the remote keeps where requests stand (`hello.features.requests`); asked once in ten minutes. */
  private async followsRequests(name: string): Promise<boolean> {
    const known = this.follows.get(name);
    if (known && known.until > Date.now()) return known.yes;
    const yes = (await this.client(name).hello()).features?.requests === 1;
    this.follows.set(name, { yes, until: Date.now() + FOLLOWS_KEEP_MS });
    return yes;
  }

  /**
   * A request or comment thread the remote `name` sent here changed state: the site is told, so its pages show it.
   * The latest state of each is kept until the site has it; a site that cannot be reached is tried again, a few
   * times, and a site that keeps no such record is told nothing.
   */
  requestState(name: string, artifactId: string, item: Pick<LinkRequestState, 'id' | 'kind' | 'state'>): void {
    if (this.closed || !this.remotes.get(name)) return;
    let pending = this.reports.get(name);
    if (!pending) this.reports.set(name, (pending = new Map()));
    const key = `${artifactId}|${item.kind}:${item.id}`;
    pending.delete(key);
    pending.set(key, { artifact: artifactId, id: item.id, kind: item.kind, state: item.state });
    if (pending.size > REPORTS_KEEP) pending.delete(pending.keys().next().value!);
    this.reportSoon(name, REPORT_DELAY_MS);
  }

  private reportSoon(name: string, ms: number): void {
    if (this.closed || this.reportTimers.has(name)) return;
    const timer = setTimeout(() => {
      this.reportTimers.delete(name);
      void this.report(name);
    }, ms);
    timer.unref?.();
    this.reportTimers.set(name, timer);
  }

  /** Sends what {@link requestState} kept for the remote, one call at a time so the states arrive in order. */
  private async report(name: string): Promise<void> {
    const pending = this.reports.get(name);
    if (!pending?.size || this.closed) return;
    if (this.reporting.has(name)) return this.reportSoon(name, REPORT_DELAY_MS);
    this.reporting.add(name);
    const batch = [...pending.entries()].slice(0, REPORT_BATCH);
    try {
      if (!this.remotes.get(name) || !(await this.followsRequests(name))) {
        pending.clear();
        return;
      }
      await this.client(name).requests(batch.map(([, state]) => state));
      // One that changed again while this was on its way stays, for the next call.
      for (const [key, state] of batch) if (pending.get(key) === state) pending.delete(key);
      this.reportTries.delete(name);
    } catch (error) {
      const tries = (this.reportTries.get(name) ?? 0) + 1;
      if (tries > REPORT_TRIES) {
        this.o.log(`link: ${name}: could not say where ${pending.size} request(s) stand: ${message(error)}`);
        pending.clear();
        this.reportTries.delete(name);
        return;
      }
      this.reportTries.set(name, tries);
      this.reporting.delete(name);
      return this.reportSoon(name, this.backoff(tries));
    } finally {
      this.reporting.delete(name);
    }
    if (pending.size) this.reportSoon(name, 0);
  }

  // ---- the default remote and presets --------------------------------------------------------------------------------

  /**
   * The remote used when none is named: the default site (`sharing.defaultSite`, or the older `cloud.default`) while it
   * is a remote that is not turned off, else the only remote that is not turned off, else `null`.
   */
  defaultRemote(): string | null {
    const sharing = sharingOf(this.o.settings());
    const names = Object.keys(this.remotes.list()).filter((name) => sharing.sites[name]?.enabled !== false);
    const chosen = sharing.defaultSite;
    if (chosen && names.includes(chosen)) return chosen;
    return names.length === 1 ? names[0]! : null;
  }

  /** Whether new artifacts are published by themselves (`sharing.autoShare`, or the older `cloud.publish`). */
  autoMode(): boolean {
    return sharingOf(this.o.settings()).autoShare === 'auto';
  }

  /** Where an artifact is published by itself: {@link LinkHubOptions.autoSite}, else the default remote. */
  private autoRemote(): string | null {
    return this.o.autoSite ? this.o.autoSite() : this.defaultRemote();
  }

  /**
   * Makes a remote the default the first time one is added, while no site is the default (a person's later choice is
   * never replaced): a site already chosen, the official one among them, stays.
   */
  private firstDefault(name: string): void {
    const sharing = sharingOf(this.o.settings());
    const chosen = sharing.defaultSite;
    if (chosen && (this.remotes.get(chosen) || sharing.sites[chosen])) return;
    this.o.saveCloud?.({ default: name });
  }

  /**
   * Applies the install-time preset (`preset.ts`): adds the preset remote once (as the default when none is chosen),
   * signs in with the preset token when it is not signed in, else starts the approval the person opens (no browser).
   * A host that cannot be reached is asked again with back-off. The token is never logged.
   */
  async applyPreset(preset: CloudPreset, attempt: number): Promise<void> {
    if (attempt === 0 && preset.warning) this.o.log(`link: preset: warning: ${preset.warning}`);
    if (!preset.remote || this.closed) return;
    let host: string;
    try {
      host = checkHost(preset.remote, { insecureHttp: preset.insecureHttp === true || this.o.insecureHttp?.() === true });
    } catch (error) {
      this.presetProblem = `OPEN_ARTIFACTS_REMOTE: ${message(error)}`;
      this.o.log(`link: preset: ${this.presetProblem}`);
      return;
    }
    let name = Object.entries(this.remotes.list()).find(([, remote]) => remote.host === host)?.[0];
    if (!name) {
      // Removed by the person after a preset added it: their change stands.
      if (this.remotes.presetAdded(host)) return;
      const taken = Object.keys(this.remotes.list());
      name = preset.name && REMOTE_NAME.test(preset.name) && !taken.includes(preset.name) ? preset.name : remoteNameFor(host, taken);
      this.remotes.addPreset(name, { host, user: null, accessToken: null, refreshToken: null, expiresAt: null, lastEventId: null, addedAt: new Date().toISOString(), preset: true });
      this.o.log(`link: added the preset remote ${name} (${host})${insecureOrigin(host) ? ` over plain http: ${insecureWarning(host)}` : ''}`);
      this.firstDefault(name);
    }
    const stored = this.remotes.get(name)!;
    if (stored.refreshToken) return;
    if (preset.token && stored.presetToken !== tokenHash(preset.token)) {
      let answer: Awaited<ReturnType<typeof linkToken>>;
      try {
        answer = await linkToken(host, { grant_type: 'refresh_token', refresh_token: preset.token }, this.o.fetch);
      } catch (error) {
        // Not reached (or it failed on its side): the token was not used up, so it is tried again later.
        this.presetProblem = `could not sign in to ${name} with the preset token: ${message(error)}`;
        this.o.log(`link: preset: ${this.presetProblem}`);
        if (!this.closed) {
          this.presetRetry = setTimeout(() => void this.applyPreset(preset, attempt + 1), this.backoff(attempt));
          this.presetRetry.unref?.();
        }
        return;
      }
      if (this.closed) return;
      this.remotes.patch(name, { presetToken: tokenHash(preset.token) });
      if ('token' in answer) {
        this.remotes.patch(name, tokenFields(answer.token));
        this.presetProblem = null;
        this.o.log(`link: signed in to ${name} (${host}) with the preset token as ${answer.token.user.name || answer.token.user.id}`);
        this.connect(name);
        this.signedIn(name);
        return;
      }
      this.presetProblem = `the preset token for ${name} was refused (${answer.refused.error}): approve this computer instead`;
      this.o.log(`link: preset: ${this.presetProblem}`);
    }
    await this.ensureApproval(name);
  }

  /**
   * For a preset remote that is not signed in: a device sign-in under way whose link the person opens (`remote status`,
   * the Share panel, the agent's next tool result). Nothing is opened in a browser. Started again once a code ran out.
   */
  async ensureApproval(name: string): Promise<void> {
    const stored = this.remotes.get(name);
    if (!stored?.preset || stored.refreshToken || this.closed) return;
    const flow = this.flows.get(name);
    if ((flow && !flow.outcome && flow.expiresAt > Date.now()) || this.approvalsStarting.has(name)) return;
    this.approvalsStarting.add(name);
    try {
      await this.signIn(name, stored.host, { browse: false, insecureHttp: true });
    } catch (error) {
      if (!this.closed) this.o.log(`link: ${name}: could not start the approval: ${message(error)}`);
    } finally {
      this.approvalsStarting.delete(name);
    }
  }

  /** A remote got signed in: what waits to be published by itself goes now. */
  private signedIn(name: string): void {
    for (const record of this.o.store.list()) if (record.autoPublish === 'pending' && !record.remote) this.scheduleAuto(record.id, 0, true);
    this.approvalsTold.delete(name);
  }

  /**
   * One-time notes for the agent's next tool result (any session): a preset site waiting for the person to approve
   * this computer, with the link to give them. Each is said once per daemon run.
   */
  notices(): string[] {
    const out: string[] = [];
    for (const [name, remote] of Object.entries(this.remotes.list())) {
      if (!remote.preset || remote.refreshToken || this.approvalsTold.has(name)) continue;
      const flow = this.flows.get(name);
      if (!flow || flow.outcome || flow.expiresAt <= Date.now()) {
        void this.ensureApproval(name);
        continue;
      }
      this.approvalsTold.add(name);
      out.push(
        `[Open Artifacts] This computer is set up to publish artifacts to ${remote.host} (${name}), but it is not signed in there yet. ` +
          `Ask the person to open ${flow.start.verification_uri_complete} and approve the code ${flow.start.user_code}; until then artifacts stay on this computer.`,
      );
    }
    return out;
  }

  /** Changes the cloud settings a person chose (`remote default`, `remote auto`, the Share panel). */
  setCloud(patch: { default?: string | null; publish?: CloudPublishMode }): CloudStatus {
    if (patch.default !== undefined && patch.default !== null && !this.remotes.get(patch.default)) {
      throw new OpenArtifactsError('not_found', `No remote ${patch.default}.`, { fix: 'open-artifacts remote list shows the remotes.' });
    }
    if (patch.publish !== undefined && patch.publish !== 'auto' && patch.publish !== 'manual') throw new OpenArtifactsError('invalid_argument', 'publish is "auto" or "manual".');
    // The only remote is the default whatever the setting says (`defaultRemote`): clearing could not hold, so it is
    // refused with what does what the person wants instead. With several, clearing holds: publish then asks which one,
    // and automatic publishing has nowhere to go until one is chosen (`remote status` says so).
    const names = Object.keys(this.remotes.list());
    if (patch.default === null && names.length === 1) {
      throw new OpenArtifactsError('invalid_argument', `${names[0]} is the only remote, so it is always the default: publishing without --remote uses it.`, {
        fix: `To stop new artifacts going there by themselves: open-artifacts remote auto off. To stop using the site: open-artifacts remote remove ${names[0]}.`,
      });
    }
    const was = this.autoMode();
    this.o.saveCloud?.({ ...(patch.default !== undefined ? { default: patch.default } : {}), ...(patch.publish ? { publish: patch.publish } : {}) });
    if (patch.publish) this.o.log(`link: publishing new artifacts ${patch.publish === 'auto' ? 'automatically' : 'by hand only'}`);
    if (!was && this.autoMode()) for (const record of this.o.store.list()) if (record.autoPublish === 'pending' && !record.remote) this.scheduleAuto(record.id, 0, true);
    if (was && !this.autoMode()) {
      for (const state of this.autos.values()) clearTimeout(state.timer);
      this.autos.clear();
    }
    return this.cloudStatus();
  }

  /** {@link CloudStatus}. */
  cloudStatus(): CloudStatus {
    const name = this.defaultRemote();
    const target = this.autoRemote();
    const pending = this.o.store
      .list()
      .filter((record) => record.autoPublish === 'pending' && !record.remote)
      .map((record) => {
        const state = this.autos.get(record.id);
        return {
          id: record.id,
          url: artifactUrl(record.id),
          title: record.title,
          remote: target,
          attempts: state?.attempts ?? 0,
          lastError: state?.lastError ?? null,
          code: state?.lastError ? (state.lastCode ?? 'error') : null,
          nextAt: state?.nextAt ? new Date(state.nextAt).toISOString() : null,
        };
      });
    return { default: name, publish: this.autoMode() ? 'auto' : 'manual', pending };
  }

  // ---- publishing by itself -------------------------------------------------------------------------------------------

  /**
   * A new artifact was made (an agent's create, the home page, adopt of a folder). With automatic publishing on, it is
   * marked to be published and the publish starts in the background; `true` then (the tool says so). Never throws.
   */
  created(record: ArtifactRecord): boolean {
    if (!this.autoMode() || !sharingOf(this.o.settings()).enabled || record.remote || record.autoPublish || this.o.localOnly?.(record) || this.o.siteType?.(record)) return false;
    try {
      this.o.store.update(record.id, { autoPublish: 'pending', updatedAt: record.updatedAt });
    } catch {
      return false;
    }
    this.scheduleAuto(record.id, AUTO_FIRST_MS);
    return true;
  }

  /** Waits to be published by itself (the tool result's note). */
  autoPending(record: ArtifactRecord): boolean {
    return record.autoPublish === 'pending' && !record.remote && this.autoMode();
  }

  /**
   * Where an artifact waiting to be published by itself stands, for the Share panel: the remote it goes to (`null`:
   * none to go to), and the last failure, if the last try failed. `null` when it is not waiting.
   */
  autoState(record: ArtifactRecord): { remote: string | null; lastError: string | null; code: string | null } | null {
    if (!this.autoPending(record)) return null;
    const state = this.autos.get(record.id);
    return { remote: this.autoRemote(), lastError: state?.lastError ?? null, code: state?.lastError ? (state.lastCode ?? 'error') : null };
  }

  /** Where an artifact waiting to be published goes, for the tool's note: the default remote's host, or `null`. */
  autoTarget(): string | null {
    const name = this.autoRemote();
    return name ? (this.remotes.get(name)?.host ?? null) : null;
  }

  private scheduleAuto(id: string, delay: number, reset = false): void {
    if (this.closed) return;
    let state = this.autos.get(id);
    if (!state) this.autos.set(id, (state = { timer: undefined, running: null, attempts: 0, lastError: null, lastCode: null, nextAt: null, told: false }));
    if (reset) state.attempts = 0;
    if (state.running) return;
    clearTimeout(state.timer);
    state.nextAt = Date.now() + delay;
    state.timer = setTimeout(() => void this.autoPublish(id), delay);
    state.timer.unref?.();
  }

  /** One automatic publish of an artifact; a failure is kept, told to the agent once, and tried again with back-off. */
  private async autoPublish(id: string): Promise<void> {
    const state = this.autos.get(id);
    if (!state || state.running || this.closed) return;
    const record = this.o.store.get(id);
    if (!record || record.remote || record.autoPublish !== 'pending' || !this.autoMode() || this.o.localOnly?.(record) || this.o.siteType?.(record)) {
      this.autos.delete(id);
      return;
    }
    state.nextAt = null;
    state.running = (async () => {
      const name = this.autoRemote();
      try {
        if (!name) throw new OpenArtifactsError('not_found', 'There is no site to publish to.', { fix: 'Add one: open-artifacts remote add <name> <https://host>, or choose the default with open-artifacts remote default <name>.' });
        await this.publish(record, name);
        this.o.store.update(id, { autoPublish: null, updatedAt: this.o.store.get(id)?.updatedAt ?? record.updatedAt });
        this.o.log(`link: published ${id} to ${name} by itself`);
        this.autos.delete(id);
      } catch (error) {
        state.attempts++;
        state.lastError = message(error);
        state.lastCode = remoteErrorCode(error);
        this.o.log(`link: publishing ${id} by itself failed (attempt ${state.attempts}): ${state.lastError}`);
        const fresh = this.o.store.get(id);
        if (fresh && !state.told) {
          state.told = true;
          const where = name ? (this.remotes.get(name)?.host ?? name) : 'the cloud';
          this.tell(
            fresh,
            `[Open Artifacts] "${fresh.title}" (${artifactUrl(id)}) could not be published to ${where} yet: ${state.lastError} It stays on this computer (view_url is the local address) and is tried again by itself; open-artifacts remote status shows how it stands. Nothing for you to do unless the person asks.`,
          );
        }
        // A site that does not run this artifact (a page on an older site) refuses it every time: no retry until the
        // daemon starts again (the site may be updated by then).
        // Nor while sharing to the web, or that site, is turned off: the person turns it on again, and the next start
        // (or the next sign-in) tries it.
        const code = (error as OpenArtifactsError).code;
        if (code === 'unsupported' || code === WEB_SHARE_DISABLED || code === SITE_DISABLED) {
          // Kept without a timer, so the failure can still be shown; a later start or sign-in tries again.
          state.nextAt = null;
          this.o.autoChanged?.(id);
          return;
        }
        this.o.autoChanged?.(id);
        if (!this.closed && this.autos.get(id) === state) {
          const wait = this.waitAfter(error, state.attempts - 1);
          state.nextAt = Date.now() + wait;
          state.timer = setTimeout(() => void this.autoPublish(id), wait);
          state.timer.unref?.();
        }
      }
    })().finally(() => {
      state.running = null;
    });
    await state.running;
  }

  /** The client of a remote; throws `not_found` when there is no such remote. */
  client(name: string): LinkClient {
    if (!this.remotes.get(name)) throw new OpenArtifactsError('not_found', `No remote ${name}.`, { fix: 'open-artifacts remote list shows the remotes; open-artifacts remote add <name> <https://host> adds one.' });
    let client = this.clients.get(name);
    if (!client) this.clients.set(name, (client = new LinkClient({ name, remotes: this.remotes, ...(this.o.fetch ? { fetch: this.o.fetch } : {}) })));
    return client;
  }

  /** Whether the remote answered its last call (true until a call fails to reach it). */
  reachable(name: string): boolean {
    return !this.clients.get(name)?.offline;
  }

  /** While the artifact's host cannot be reached: a note that edits are queued on this computer ({@link queuedNote}). */
  offlineNote(record: ArtifactRecord): string | null {
    return record.remote && !this.reachable(record.remote.name) ? queuedNote(record.remote.host) : null;
  }

  /** Whether something is still to be pushed (the daemon then stays up). */
  busy(): boolean {
    for (const state of this.syncs.values()) if (state.pending.length || state.running) return true;
    return false;
  }

  // ---- signing in ----------------------------------------------------------------------------------------------------

  /**
   * Starts a device sign-in for remote `name` at `host`; the daemon polls in the background. The approval page opens in
   * this computer's browser unless `browse` is false (the Shell shows the link itself).
   */
  async signIn(name: string, rawHost: unknown, options: { browse?: boolean; insecureHttp?: boolean } = {}): Promise<SignInStart> {
    if (!REMOTE_NAME.test(name)) throw new OpenArtifactsError('invalid_argument', 'A remote name is letters, digits, - and _ (at most 32), like work.');
    const host = checkHost(rawHost, { insecureHttp: options.insecureHttp === true || this.o.insecureHttp?.() === true });
    const have = this.remotes.get(name);
    if (have && have.host !== host) throw new OpenArtifactsError('conflict', `The remote ${name} is ${have.host}.`, { fix: `Remove it first (open-artifacts remote remove ${name}), or choose another name.` });
    this.flows.get(name)?.abort.abort();
    const start = await linkDevice(host, { client: { name: 'Open Artifacts daemon', harness: 'open-artifacts', version: this.o.version } }, this.o.fetch);
    // Closed while the host answered: nothing polls after the daemon stops.
    if (this.closed) throw new OpenArtifactsError('timeout', 'The daemon is stopping.');
    const abort = new AbortController();
    const flow: SignInFlow = { host, start, expiresAt: Date.now() + start.expires_in * 1000, abort, outcome: null, done: Promise.resolve({ id: '', name: '' }) };
    flow.done = pollDeviceToken(host, start, { signal: abort.signal, ...(this.o.fetch ? { fetch: this.o.fetch } : {}) }).then(
      (token) => {
        // Cancelled while the approving answer was on its way: nothing is kept.
        if (abort.signal.aborted) {
          flow.outcome = { error: new OpenArtifactsError('timeout', 'The sign-in was given up.') };
          throw flow.outcome.error;
        }
        const existing = this.remotes.get(name);
        const remote: StoredRemote = {
          ...(existing?.host === host ? existing : {}),
          host,
          lastEventId: existing?.host === host ? existing.lastEventId : null,
          addedAt: existing?.addedAt ?? new Date().toISOString(),
          ...tokenFields(token),
        };
        this.remotes.set(name, remote);
        // A new token: what it may do (its scopes) is read again.
        this.hellos.delete(name);
        this.o.log(`link: signed in to ${name} (${host}) as ${token.user.name || token.user.id}`);
        const client = this.clients.get(name);
        if (client) {
          client.offline = false;
          client.lastError = null;
          client.lastCode = null;
        }
        this.connect(name);
        this.firstDefault(name);
        this.signedIn(name);
        flow.outcome = { user: token.user };
        return token.user;
      },
      (error: unknown) => {
        const failure = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
        flow.outcome = { error: failure };
        throw failure;
      },
    );
    flow.done.catch(() => undefined);
    this.flows.set(name, flow);
    // Only a page of the site itself opens by itself; one it names elsewhere is left for the person to open.
    const opened = options.browse !== false && this.o.browse && pageOfSite(start.verification_uri_complete, host) ? this.o.browse(start.verification_uri_complete) : false;
    return {
      name,
      host,
      user_code: start.user_code,
      verification_uri: start.verification_uri,
      verification_uri_complete: start.verification_uri_complete,
      expires_in: start.expires_in,
      opened,
      ...(insecureOrigin(host) ? { warning: insecureWarning(host) } : {}),
    };
  }

  /** Waits up to `ms` for a sign-in: `done` with the user, or `pending`; a refusal or a code that ran out is thrown. */
  async signInResult(name: string, ms: number): Promise<{ status: 'done'; user: LinkUser } | { status: 'pending' }> {
    const flow = this.flows.get(name);
    if (!flow) throw new OpenArtifactsError('not_found', `No sign-in to ${name} is under way.`, { fix: `open-artifacts remote add ${name} <https://host>` });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([flow.done.catch(() => undefined), new Promise((done) => (timer = setTimeout(done, ms)))]);
    } finally {
      clearTimeout(timer);
    }
    if (!flow.outcome) return { status: 'pending' };
    if (this.flows.get(name) === flow) this.flows.delete(name);
    if ('error' in flow.outcome) throw flow.outcome.error;
    return { status: 'done', user: flow.outcome.user };
  }

  /**
   * Stops a sign-in under way (the person cancelled it): the daemon stops polling and keeps nothing. `cancelled` is
   * false when none was under way (it ended, or never started). A remote already signed in is left as it is.
   */
  cancelSignIn(name: string): { name: string; cancelled: boolean } {
    const flow = this.flows.get(name);
    if (!flow) return { name, cancelled: false };
    this.flows.delete(name);
    flow.abort.abort();
    return { name, cancelled: !flow.outcome };
  }

  /**
   * Forgets a remote. Artifacts published there are refused unless `force`, which leaves them local only. When automatic
   * publishing was on and no site is left to take it (the removed one was the default and no other is), it is turned
   * off, saved as the person's choice (so a preset's `auto` does not turn it back on), and `autoPublishOff` says so:
   * otherwise the next site connected would start receiving every new artifact without anyone deciding it.
   */
  removeRemote(name: string, force: boolean): { removed: string; unlinked: string[]; autoPublishOff?: true; default?: string | null } {
    if (!this.remotes.get(name)) throw new OpenArtifactsError('not_found', `No remote ${name}.`);
    const published = this.o.store.list().filter((record) => record.remote?.name === name);
    if (published.length && !force) {
      throw new OpenArtifactsError('conflict', `${published.length} artifact${published.length === 1 ? ' is' : 's are'} published to ${name}: ${published.map((r) => r.id).join(', ')}.`, {
        fix: `Unpublish ${published.length === 1 ? 'it' : 'them'} first (open-artifacts unpublish <id>), or pass --force to keep ${published.length === 1 ? 'it' : 'them'} local only.`,
      });
    }
    for (const record of published) {
      this.untrack(record.id);
      this.o.store.update(record.id, { remote: null, updatedAt: record.updatedAt });
    }
    this.flows.get(name)?.abort.abort();
    this.flows.delete(name);
    this.streams.get(name)?.abort.abort();
    this.streams.delete(name);
    this.clients.delete(name);
    this.handled.delete(name);
    this.approvalsTold.delete(name);
    this.hellos.delete(name);
    this.remotes.remove(name);
    if (sharingOf(this.o.settings()).defaultSite === name) this.o.saveCloud?.({ default: null });
    const left = this.defaultRemote();
    if (this.autoMode() && !left) {
      this.setCloud({ publish: 'manual' });
      return { removed: name, unlinked: published.map((r) => r.id), autoPublishOff: true, default: null };
    }
    return { removed: name, unlinked: published.map((r) => r.id), default: left };
  }

  /** The remotes, without their tokens, and what each syncs. */
  status(): RemoteStatus[] {
    const records = this.o.store.list();
    const chosen = this.defaultRemote();
    return Object.entries(this.remotes.list()).map(([name, remote]) => {
      const client = this.clients.get(name);
      const stream = this.streams.get(name);
      // The stream's failure first, then the last call's, then a remote with no tokens.
      const failure: [string, RemoteErrorCode] | null = stream?.lastError
        ? [stream.lastError, stream.lastCode ?? 'error']
        : client?.lastError
          ? [client.lastError, client.lastCode ?? 'error']
          : remote.refreshToken
            ? null
            : [`not signed in to ${name}`, 'signed_out'];
      return {
        name,
        host: remote.host,
        user: remote.user,
        signedIn: !!remote.refreshToken,
        connected: !!stream?.connected,
        reachable: !client?.offline,
        lastEventId: remote.lastEventId,
        lastError: failure?.[0] ?? null,
        code: failure?.[1] ?? null,
        ...(client?.writesPaused()
          ? { note: quotaNote(remote.host, client.writesPausedUntil), writesPausedUntil: new Date(client.writesPausedUntil).toISOString() }
          : client?.offline
            ? { note: queuedNote(remote.host) }
            : {}),
        ...(this.mirrorOn(name) ? { mirror: this.mirrorStatus(name) } : {}),
        ...(name === chosen ? { default: true } : {}),
        ...(remote.preset ? { preset: true } : {}),
        ...(insecureOrigin(remote.host) ? { insecure: true } : {}),
        ...this.approvalOf(name, remote),
        artifacts: records
          .filter((record) => record.remote?.name === name)
          .map((record) => {
            const state = this.syncs.get(record.id);
            return {
              id: record.id,
              url: artifactUrl(record.id),
              title: record.title,
              view_url: record.remote!.url,
              syncedAt: record.remote!.syncedAt,
              lastSyncAt: state?.lastSyncAt ?? null,
              pending: state?.pending ?? [],
              lastError: state?.lastError ?? null,
              code: state?.lastError ? (state.lastCode ?? 'error') : null,
              ...(() => {
                const conflicts = conflictCopies(record.root);
                return conflicts.length ? { conflicts } : {};
              })(),
            };
          }),
      };
    });
  }

  /** How the remote `name`'s artifacts stand, in short, for the site's row in the settings ({@link SiteSyncView}). */
  siteSync(name: string): SiteSyncView | null {
    const remote = this.status().find((r) => r.name === name);
    if (!remote?.signedIn) return null;
    const newest = remote.artifacts.map((a) => a.lastSyncAt).filter((at): at is string => !!at).sort().at(-1) ?? null;
    const failed = remote.artifacts.find((a) => a.lastError);
    const error = remote.lastError ? { error: remote.lastError, code: remote.code ?? 'error' } : failed ? { error: failed.lastError!, code: failed.code ?? 'error' } : {};
    return {
      remote: name,
      connected: remote.connected,
      reachable: remote.reachable,
      artifacts: remote.artifacts.length,
      pending: remote.artifacts.reduce((sum, a) => sum + a.pending.length, 0),
      conflicts: remote.artifacts.reduce((sum, a) => sum + (a.conflicts?.length ?? 0), 0),
      lastSyncAt: newest,
      ...(remote.writesPausedUntil ? { writesPausedUntil: remote.writesPausedUntil } : {}),
      ...error,
      ...(remote.mirror ? { mirror: { lastAt: remote.mirror.lastAt, copies: remote.mirror.copies, deletes: remote.mirror.deletes, failed: remote.mirror.failed.length } } : {}),
    };
  }

  /** A preset remote's approval under way, as {@link RemoteStatus.approval}; one is started when none is. */
  private approvalOf(name: string, remote: StoredRemote): { approval?: RemoteApproval } {
    if (!remote.preset || remote.refreshToken) return {};
    const flow = this.flows.get(name);
    if (!flow || flow.outcome || flow.expiresAt <= Date.now()) {
      void this.ensureApproval(name);
      return {};
    }
    return {
      approval: {
        user_code: flow.start.user_code,
        verification_uri: flow.start.verification_uri,
        verification_uri_complete: flow.start.verification_uri_complete,
        expires_at: new Date(flow.expiresAt).toISOString(),
      },
    };
  }

  // ---- publishing ----------------------------------------------------------------------------------------------------

  /** Whether the person lets the agent publish to `name` (`sharing.sites.<name>.agentMayPublish`, or the older `remotes.<name>.agentMayPublish`). */
  agentMayPublish(name: string): boolean {
    return sharingOf(this.o.settings()).sites[name]?.agentMayPublish === true;
  }

  /**
   * Why nothing new may go to the remote `name` now, or `null`: this computer shares nothing to the web
   * (`sharing.enabled: false`), or the site is turned off (`sharing.sites.<name>.enabled: false`). What is published
   * there already keeps syncing, and can be taken off.
   */
  publishRefusal(name: string): OpenArtifactsError | null {
    const sharing = sharingOf(this.o.settings());
    if (!sharing.enabled) {
      return new OpenArtifactsError(WEB_SHARE_DISABLED, 'Sharing to the web is turned off on this computer (sharing.enabled is false).', {
        status: 403,
        fix: 'The person turns it on: open-artifacts config set sharing.enabled true.',
      });
    }
    if (sharing.sites[name]?.enabled === false) {
      return new OpenArtifactsError(SITE_DISABLED, `The site ${name} is turned off on this computer.`, {
        status: 403,
        fix: `The person turns it on in the settings (Sharing), or runs open-artifacts site enable ${name}.`,
      });
    }
    return null;
  }

  /**
   * Forgets this computer's sign-in to the remote `name` (its tokens; the site cannot be told, Link has no revoke): the
   * remote stays, and so does what is published there, which waits to sync until the next sign-in. `false` when it was
   * not signed in.
   */
  signOut(name: string): boolean {
    const stored = this.remotes.get(name);
    if (!stored) throw new OpenArtifactsError('not_found', `No remote ${name}.`);
    this.cancelSignIn(name);
    this.streams.get(name)?.abort.abort();
    this.streams.delete(name);
    this.clients.delete(name);
    this.hellos.delete(name);
    if (!stored.refreshToken && !stored.accessToken) return false;
    this.remotes.patch(name, { accessToken: null, refreshToken: null, expiresAt: null, user: null });
    this.o.log(`link: signed out of ${name} (${stored.host})`);
    return true;
  }

  /** A device sign-in to `name` waiting for the person's approval, or `null`. */
  pendingSignIn(name: string): { user_code: string; verification_uri: string; verification_uri_complete: string; expires_at: string } | null {
    const flow = this.flows.get(name);
    if (!flow || flow.outcome || flow.expiresAt <= Date.now()) return null;
    return {
      user_code: flow.start.user_code,
      verification_uri: flow.start.verification_uri,
      verification_uri_complete: flow.start.verification_uri_complete,
      expires_at: new Date(flow.expiresAt).toISOString(),
    };
  }

  /** What the remote says this account has (`capabilities` in `link.hello`; `null` when it says nothing). */
  async helloCapabilities(name: string): Promise<unknown> {
    const hello = (await this.hello(name, 0)) as unknown as { capabilities?: unknown };
    return hello && typeof hello === 'object' && 'capabilities' in hello ? (hello.capabilities ?? null) : null;
  }

  /**
   * The name the site gives itself in its last `link.hello` (`site.name`, which a host may send), cut to one line of
   * at most 80 characters; `null` when none was read or it gives none.
   */
  helloSiteName(name: string): string | null {
    const site = (this.hellos.get(name)?.hello as { site?: { name?: unknown } } | undefined)?.site;
    const raw = typeof site?.name === 'string' ? plainText(site.name, 80).trim() : '';
    return raw || null;
  }

  /** The remote's `link.hello`, read again when it is older than `maxAgeMs` (one read at a time); kept in memory. */
  hello(name: string, maxAgeMs = 5 * 60_000, timeoutMs?: number): Promise<LinkHello> {
    const kept = this.hellos.get(name);
    if (kept && Date.now() - kept.at <= maxAgeMs) return Promise.resolve(kept.hello);
    let reading = this.helloReads.get(name);
    if (!reading) {
      const client = this.client(name);
      reading = client
        .json<LinkHello>(LINK_ROUTES.hello, timeoutMs ? { timeoutMs } : {})
        .then((hello) => {
          if (this.remotes.get(name)) this.hellos.set(name, { hello, at: Date.now() });
          return hello;
        })
        .finally(() => this.helloReads.delete(name));
      this.helloReads.set(name, reading);
    }
    return reading;
  }

  /**
   * What this computer may do about sharing on the remote, as its last `link.hello` says (`null` when none was read):
   * whether the site has `link.share` (`features.share`), and whether this computer's token has the `share` scope.
   */
  shareAccess(name: string): { offered: boolean; scoped: boolean } | null {
    const kept = this.hellos.get(name)?.hello;
    if (!kept) return null;
    // A host from before `scopes` was said: `link` only.
    const scopes = Array.isArray(kept.scopes) ? kept.scopes : ['link'];
    return { offered: kept.features?.share === 1, scoped: scopes.includes(LINK_SHARE_SCOPE) };
  }

  /** Forgets the remote's last `link.hello` (a refusal said this computer's token is not what it said). */
  forgetHello(name: string): void {
    this.hellos.delete(name);
  }

  /** `GET link.share`: the published artifact's sharing on its site. */
  shareView(record: ArtifactRecord, timeoutMs?: number): Promise<ShareView> {
    if (!record.remote) throw new OpenArtifactsError('not_found', `${artifactUrl(record.id)} is not published to a site.`);
    return this.client(record.remote.name).shareView(record.id, timeoutMs ? { timeoutMs } : {});
  }

  /** `POST link.share`: changes the published artifact's sharing on its site; the site's refusals as it said them. */
  changeShare(record: ArtifactRecord, change: Omit<ShareRequest, 'id'>): Promise<ShareView> {
    if (!record.remote) throw new OpenArtifactsError('not_found', `${artifactUrl(record.id)} is not published to a site.`);
    return this.client(record.remote.name).changeShare({ ...change, id: record.id });
  }

  /**
   * Whether the remote's site takes library folders from this computer (`hello.features.folders`) and its token may
   * change them (the `share` scope), from the last `hello` kept; `null` when none is kept.
   */
  folderAccess(name: string): { offered: boolean; scoped: boolean } | null {
    const kept = this.hellos.get(name)?.hello;
    if (!kept) return null;
    const scopes = Array.isArray(kept.scopes) ? kept.scopes : ['link'];
    return { offered: kept.features?.folders === 1, scoped: scopes.includes(LINK_SHARE_SCOPE) };
  }

  /** The Link client of a remote, for the folders shared there from this computer (`folder-shares.ts` in the daemon). */
  foldersClient(name: string): Pick<LinkClient, 'putFolder' | 'stopFolder' | 'folderShareView' | 'changeFolderShare'> {
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${name}.`, { status: 401, fix: `open-artifacts site login ${name}` });
    return client;
  }

  /** How one published artifact syncs, as {@link status} lists it, or `null` when it is not published. */
  artifactStatus(id: string): RemoteArtifactStatus | null {
    const record = this.o.store.get(id);
    if (!record?.remote) return null;
    const state = this.syncs.get(id);
    return {
      id,
      url: artifactUrl(id),
      title: record.title,
      view_url: record.remote.url,
      syncedAt: record.remote.syncedAt,
      lastSyncAt: state?.lastSyncAt ?? null,
      pending: state?.pending ?? [],
      lastError: state?.lastError ?? null,
      code: state?.lastError ? (state.lastCode ?? 'error') : null,
    };
  }

  /**
   * Publishes an artifact to a remote: its zip goes to `link.import` under its own id, and the record remembers where
   * it went (`remote`), with `base` from what the host took. The working copy syncs from then on.
   */
  async publish(record: ArtifactRecord, name: string, o: { withType?: boolean } = {}): Promise<ArtifactRecord> {
    const localOnly = this.o.localOnly?.(record);
    if (localOnly) throw new OpenArtifactsError('unsupported', localOnly, { fix: 'Keep it on this computer for now; open it here with Artifact {action: "open"}.' });
    if (record.remote) {
      if (record.remote.name === name) return record;
      throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} is published to ${record.remote.name} already.`, { fix: 'Unpublish it first (open-artifacts unpublish <id>).' });
    }
    const refused = this.publishRefusal(name);
    if (refused) throw refused;
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `not signed in to ${name}`, { fix: `Sign in again: open-artifacts remote add ${name} ${client.host}` });
    const page = this.o.needsPages?.(record) === true;
    // A site that does not run pages (older, or single-origin) would refuse the type: say why here instead.
    if (page && (await client.hello()).features?.pages !== 1) {
      throw new OpenArtifactsError('unsupported', PAGE_NO_SITE, { fix: `Keep it on this computer for now; it can go to ${client.host} once that site is updated.` });
    }
    // A custom type: the site's catalog must have it (the same uid); `withType` publishes it there first.
    const custom = this.o.siteType?.(record) ?? null;
    let typeError: OpenArtifactsError | null = null;
    if (custom) {
      if ((await client.hello()).features?.types !== 1) {
        throw new OpenArtifactsError('unsupported', `${TYPES_NO_SITE} An artifact of the type ${custom.id} stays on this computer.`, { fix: `Keep it on this computer for now; it can go to ${client.host} once that site takes published types.` });
      }
      const uid = record.typeUid ?? custom.uid;
      if (custom.uid && record.typeUid && record.typeUid !== custom.uid) {
        throw new OpenArtifactsError('type_mismatch', `${artifactUrl(record.id)} was made with another type ${custom.id} (uid ${record.typeUid}) than the one on this computer (uid ${custom.uid}).`);
      }
      if (o.withType) typeError = await this.withType(client, custom, uid, name, record.owner?.workspace ?? null);
    }
    const zip = await this.o.archive(record);
    let imported;
    try {
      imported = await client.import(zip, { id: record.id, type: record.type, title: record.title });
    } catch (error) {
      const code = (error as OpenArtifactsError).code;
      if (custom && typeError && (code === 'type_missing' || code === 'not_granted' || code === 'type_mismatch')) throw typeError;
      if (custom && (code === 'type_missing' || (code === 'not_granted' && /unpublished/.test((error as Error).message)))) {
        throw new OpenArtifactsError(code, `${(error as Error).message} The artifact was not published.`, {
          fix: `Publish the type first: open-artifacts types publish ${custom.id} --remote ${name}; or publish both at once: open-artifacts publish ${record.id} --remote ${name} --with-type.`,
        });
      }
      if (code === 'type_missing' || code === 'type_mismatch') throw error;
      if ((error as OpenArtifactsError).code === 'conflict' || (error as OpenArtifactsError).status === 409) {
        // An artifact this person unpublished there (in their trash) is replaced: what is left is one still published
        // (from another computer) or someone else's.
        throw new OpenArtifactsError('conflict', `${client.host} already has an artifact with the id ${record.id} that is still published there or is not yours: it could not be published there.`, {
          fix: 'If it is this artifact published from another computer, unpublish it there first (one you unpublished is replaced when you publish it again); otherwise publish a copy (Duplicate) instead.',
        });
      }
      throw error;
    }
    const base = Object.fromEntries(Object.entries(imported.files ?? {}).map(([path, file]) => [path, file.etag]));
    const remote: ArtifactRemote = { name, host: client.host, url: imported.url || `${client.host}/a/${record.id}`, base, syncedAt: new Date().toISOString() };
    // A page's capabilities are in its `.artifact.json`, which the zip carries: the host took them as they are.
    if (page) remote.capabilities = capabilitiesOfRecord(record);
    // The host titles it from its content (a doc's name) when the content has a title: the record follows.
    const hostTitle = typeof imported.title === 'string' ? imported.title.trim().slice(0, 200) : '';
    const next = this.o.store.update(record.id, { remote, updatedAt: record.updatedAt, ...(hostTitle && hostTitle !== record.title ? { title: hostTitle } : {}) });
    this.o.log(`link: published ${record.id} to ${name} (${remote.url})`);
    this.track(record.id);
    if (!this.streams.has(name)) this.connect(name);
    this.o.data?.published(record.id);
    return next;
  }

  /**
   * `publish --with-type`: the type goes to the site first, unless the site has it already (the same uid, listed, and
   * the same version or someone else's). A new one is published with `link` visibility: it is not listed to the
   * site's members, and the artifact runs it. Answers the refusal of the type's publish when there was one (the
   * artifact's import is still tried: a site may have the type where this person cannot list it), else null.
   */
  private async withType(client: LinkClient, type: TypeInfo, uid: string | null, name: string, workspace: string | null): Promise<OpenArtifactsError | null> {
    const listed = (await client.typesList()).types.find((t) => t.id === type.id);
    if (listed && listed.uid === uid && !listed.unpublished && (listed.version === type.version || !listed.mine)) return null;
    try {
      await this.publishType(type, name, listed ? undefined : 'link', workspace);
      return null;
    } catch (error) {
      if (error instanceof OpenArtifactsError && (error.code === 'not_granted' || error.code === 'conflict')) return error;
      throw error;
    }
  }

  /**
   * `open-artifacts types publish`: a type of this computer packed (the `--for-share` checks) and sent to a site's
   * catalog (`link.types.import`). `visibility` is for a new type (default `private`) or to change it.
   */
  async publishType(type: TypeInfo, name: string, visibility?: SiteTypeVisibility, workspace: string | null = null): Promise<TypesPublishResponse> {
    const refusal = typePublishRefusal(type);
    if (refusal) throw new OpenArtifactsError('invalid_argument', refusal);
    if (!this.o.packType) throw new OpenArtifactsError('unsupported', 'This daemon cannot pack types.');
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `not signed in to ${name}`, { fix: `Sign in again: open-artifacts remote add ${name} ${client.host}` });
    if ((await client.hello()).features?.types !== 1) throw new OpenArtifactsError('unsupported', TYPES_NO_SITE, { fix: `Keep the type on this computer; ${client.host} takes it once that site is updated.` });
    const packed = await this.o.packType(type, workspace);
    const result = await client.typesImport(packed.bytes, visibility);
    this.o.log(`link: published the type ${type.id} ${result.type.version} to ${name} (${result.change}, visibility ${result.type.visibility}, sha256 ${result.type.sha256})`);
    return { ...result, remote: name, host: client.host };
  }

  /**
   * `types install https://<site>/t/<id>`: the type's package from that site. Through the remote of that exact origin
   * when this computer is signed in to one (the Link's `types.archive`, as that person), else from the site's public
   * address without credentials (a `link` type on a site that allows public access). Refusals say what to do; a 404 is
   * "no such type, or not shared with you" (the site answers both the same).
   */
  async siteTypePackage(origin: string, id: string, maxBytes: number): Promise<{ bytes: Uint8Array; publisher: string | null; remote: string | null }> {
    const name = Object.entries(this.remotes.list()).find(([, remote]) => sameOrigin(remote.host, origin) && !!remote.refreshToken)?.[0] ?? null;
    const shared = `There is no type ${id} on ${origin}, or it is not shared with you.`;
    if (name) {
      try {
        const got = await this.client(name).typesArchive(id, maxBytes);
        return { ...got, remote: name };
      } catch (error) {
        const status = (error as OpenArtifactsError).status;
        if (status === 404) throw new OpenArtifactsError('not_found', shared, { status, fix: `Check the address, or ask its publisher to share it with you (visibility site or link).` });
        if (status === 403) throw new OpenArtifactsError('not_granted', `${origin} does not let you download ${id}.`, { status, fix: 'Ask a site admin or the type\'s publisher.' });
        throw error;
      }
    }
    const address = `${origin}/api/open-artifacts.types.package?${new URLSearchParams({ id })}`;
    const signIn = `open-artifacts remote add <name> ${origin}`;
    try {
      const got = await fetchTypePackageAnswer(address, { maxBytes });
      // A site from before the rename names the publisher in `x-open-artifact-type-publisher`.
      return { bytes: got.bytes, publisher: decodedHeader(headerOrLegacy(got.headers, TYPE_PUBLISHER_HEADER)), remote: null };
    } catch (error) {
      const status = (error as OpenArtifactsError).status;
      if (status === 401) throw new OpenArtifactsError('unauthorized', `${origin} asks you to sign in to download ${id}.`, { status, fix: `Sign in to that site from this computer (${signIn}), then install again.` });
      if (status === 403) throw new OpenArtifactsError('not_granted', `${origin} does not let you download ${id}.`, { status, fix: 'Ask a site admin or the type\'s publisher.' });
      if (status === 404) throw new OpenArtifactsError('not_found', shared, { status, fix: `If it is shared with you, sign in to that site from this computer (${signIn}) and install again.` });
      throw error;
    }
  }

  /**
   * The home page's `types.sites`: the types each remote lists to this person (`link.types.list`), asked of every remote
   * at once, each within `timeoutMs`. Each answers on its own: a remote this computer is not signed in to, one that
   * cannot be reached, is older (no `types.list`), refuses or is too slow is its own entry with the reason in plain
   * words and no types. What a site sends is read defensively ({@link siteTypeListed}); delisted types are left out.
   * `only`: that one remote (the home page's Retry of one site).
   */
  async siteTypeLists(o: { only?: string | null; timeoutMs?: number } = {}): Promise<SiteTypeList[]> {
    const timeoutMs = o.timeoutMs ?? siteTypesMs();
    return Promise.all(
      Object.entries(this.remotes.list())
        .filter(([name]) => !o.only || name === o.only)
        .map(async ([name, remote]): Promise<SiteTypeList> => {
        const entry = (types: SiteTypeListed[], error: string | null, code: SiteTypeList['code']): SiteTypeList => ({ remote: name, host: remote.host, types, error, code });
        if (!remote.refreshToken) return entry([], `This computer is not signed in to ${remote.host}: open-artifacts remote add ${name} ${remote.host} signs in again.`, 'signed_out');
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<'late'>((done) => {
          timer = setTimeout(() => {
            abort.abort();
            done('late');
          }, timeoutMs);
        });
        try {
          // The request's own limit is a little longer: this one decides. The losing promise is caught, not thrown.
          const asked = this.client(name).typesList({ signal: abort.signal, timeoutMs: timeoutMs + 1000 });
          asked.catch(() => undefined);
          const got = await Promise.race([asked, late]);
          if (got === 'late') return entry([], `${remote.host} did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again later.`, 'timeout');
          const listed = Array.isArray((got as { types?: unknown } | null)?.types) ? (got as { types: unknown[] }).types : [];
          const types: SiteTypeListed[] = [];
          for (const value of listed.slice(0, SITE_TYPES_MAX)) {
            const type = siteTypeListed(value, remote.host);
            if (type && !type.unpublished) types.push(type);
          }
          return entry(types, null, null);
        } catch (error) {
          if (abort.signal.aborted) return entry([], `${remote.host} did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again later.`, 'timeout');
          const e = error as OpenArtifactsError;
          if (e?.status === 404 || e?.code === 'not_found' || e?.code === 'unsupported') return entry([], `${remote.host}: ${TYPES_NO_SITE}`, 'unsupported');
          const code = remoteErrorCode(error);
          if (code === 'unreachable') return entry([], `${remote.host} cannot be reached now. Try again later.`, 'unreachable');
          if (code === 'signed_out') return entry([], `This computer is not signed in to ${remote.host} any more: open-artifacts remote add ${name} ${remote.host} signs in again.`, 'signed_out');
          return entry([], `${remote.host} did not list its types: ${plainText(e?.message ?? String(error), 300)}`, code === 'refused' ? 'refused' : 'error');
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  }

  /** `open-artifacts types unpublish`: delisted on the site while artifacts use it, else removed. */
  async unpublishType(id: string, name: string): Promise<TypesUnpublishResponse> {
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `not signed in to ${name}`, { fix: `Sign in again: open-artifacts remote add ${name} ${client.host}` });
    if ((await client.hello()).features?.types !== 1) throw new OpenArtifactsError('unsupported', TYPES_NO_SITE);
    const result = await client.typesUnpublish(id);
    this.o.log(`link: unpublished the type ${id} from ${name} (${result.removed ? 'removed' : `delisted: ${result.artifacts} artifact(s) use it`})`);
    return { ...result, remote: name, host: client.host };
  }

  /**
   * `open-artifacts trash empty`: Empty trash on a site, for the person this computer signed in as there. Without
   * `plan`, the preview (nothing is deleted); with its `plan` and `confirm: true`, exactly those artifacts go for good.
   */
  async trashEmpty(name: string, body: { plan?: string; confirm?: boolean }): Promise<(TrashEmptyPreview | TrashEmptyResult) & { remote: string; host: string }> {
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `not signed in to ${name}`, { fix: `Sign in again: open-artifacts remote add ${name} ${client.host}` });
    if ((await client.hello()).features?.trash !== 1) throw new OpenArtifactsError('unsupported', `${client.host} does not offer Empty trash (it runs an older Open Artifacts host).`, { fix: 'Empty the trash from the site’s Settings → Trash, or update the host.' });
    const result = await client.trashEmpty(body);
    if (!result.dryRun) this.o.log(`link: emptied the trash on ${name}: ${result.purged} deleted for good, ${result.kept} kept, ${result.failed} failed (plan ${result.digest.slice(0, 12)})`);
    return { ...result, remote: name, host: client.host };
  }

  /**
   * `open-artifacts folder note`: the hand-off note of a folder on a site, read, or written when `write` says what, for
   * the person this computer signed in as there. The site refuses a write over a note other than the one it follows.
   */
  async folderNote(name: string, id: string, how: { all?: boolean; write?: Omit<FolderNoteWrite, 'id'> }): Promise<FolderNoteAnswer & { site: string; host: string }> {
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${name}.`, { status: 401, fix: `open-artifacts site login ${name}` });
    if ((await client.hello()).features?.folderNotes !== 1) throw new OpenArtifactsError('unsupported', `${client.host} does not keep hand-off notes on folders (it runs an older Open Artifacts host).`, { fix: 'Update the host.' });
    const answer = how.write ? await client.writeFolderNote({ ...how.write, id }) : await client.folderNote(id, how.all);
    return { ...answer, site: name, host: client.host };
  }

  /** Takes an artifact off its host: a last sync brings the host's version home, then the record is local only. */
  async unpublish(record: ArtifactRecord): Promise<ArtifactRecord> {
    if (!record.remote) throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} is not published.`);
    const client = this.client(record.remote.name);
    await this.syncNow(record.id, true);
    const state = this.syncs.get(record.id);
    if (state?.lastError) throw new OpenArtifactsError('connect_failed', `Could not bring the host's version home first: ${state.lastError}`, { fix: 'Try again once the host is reachable.' });
    await client.unpublish(record.id);
    this.untrack(record.id);
    this.o.log(`link: unpublished ${record.id} from ${record.remote.name}`);
    // The person took it off: automatic publishing never puts it back.
    const next = this.o.store.update(record.id, { remote: null, autoPublish: 'off', updatedAt: record.updatedAt });
    this.o.data?.unpublished(next);
    return next;
  }

  // ---- forwarding ----------------------------------------------------------------------------------------------------

  /** Whether an action on this artifact runs on the host instead of the local type server. */
  forwards(record: ArtifactRecord, type: TypeInfo | null, action: string): boolean {
    if (!record.remote || LOCAL_ACTIONS.has(action) || this.renders(record, type, action)) return false;
    if (action.startsWith('open-artifacts.comments.') || action.startsWith('open-artifacts.db.')) return true;
    if (FORWARDED_ACTIONS.has(action)) return true;
    return !!type?.store && SERVER_STORES.has(type.store);
  }

  /** Whether an action on a published artifact renders its working copy here (`snapshot`, Docs `export`, Design `inspect`). */
  renders(record: ArtifactRecord, type: TypeInfo | null, action: string): boolean {
    return !!record.remote && (action === 'snapshot' || (!!type && LOCAL_RENDERS[type.id]?.has(action) === true));
  }

  /**
   * Brings a published artifact's working copy up to date before it is rendered here: a sync now (or the one under
   * way). `note` is null when it is current; else it says what is drawn is the working copy as it is, which may miss
   * the latest changes made on the host (unreachable, signed out, a failed sync). `reload`: the type's store is its
   * server's (Docs, Sheets), which the local type server keeps in memory: it must be reopened to read the pull.
   */
  async freshen(record: ArtifactRecord, type: TypeInfo | null): Promise<{ note: string | null; reload: boolean }> {
    const remote = record.remote;
    if (!remote) return { note: null, reload: false };
    if (!this.syncs.has(record.id)) this.track(record.id);
    await this.syncNow(record.id, true);
    // A server store (doc/, sheet/) is read once by the local type server: it reads the pulled files anew.
    const reload = !!type?.store && SERVER_STORES.has(type.store);
    const failed = this.syncs.get(record.id)?.lastError ?? (this.reachable(remote.name) ? null : `${remote.host} is not reachable`);
    if (!failed) return { note: null, reload };
    const note = `Rendered the working copy on this computer as it is: it could not be brought up to date with ${remote.host} (${failed}), so changes made there since the last sync may be missing.`;
    return { note, reload };
  }

  /**
   * Runs an action on the host (`link.call`). A db write first pushes what waits, so it sees the agent's files. A write
   * comes home at once (the host does not echo the Link's own changes as events): the paths it names, and what else the
   * sync right after it pulls without a person's event, are the agent's own, not people's edits.
   */
  async call(record: ArtifactRecord, action: string, args: Record<string, unknown>, effect: 'read' | 'write' = 'write'): Promise<unknown> {
    const remote = record.remote;
    if (!remote) throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} is not published.`);
    if (action.startsWith('open-artifacts.db.')) await this.syncNow(record.id, true).catch(() => undefined);
    let out: unknown;
    try {
      out = await this.client(remote.name).call(record.id, action, this.inlineFiles(action, args));
    } catch (error) {
      if ((error as OpenArtifactsError).code !== 'connect_failed') throw error;
      throw new OpenArtifactsError('connect_failed', `${(error as Error).message}. ${queuedNote(remote.host)}`, { fix: 'Try the action again later; meanwhile edit the files in the folder, which sync when the host is back.' });
    }
    const state = this.syncs.get(record.id);
    if (effect === 'write' && state) {
      const until = Date.now() + AGENT_PATH_MS;
      const written = action === 'open-artifacts.db.write' ? (out as { writes?: Array<{ path?: unknown }> } | null)?.writes : undefined;
      for (const write of Array.isArray(written) ? written : []) if (typeof write?.path === 'string' && write.path) state.agentPaths.set(`db/${write.path}.json`, until);
      state.agentUntil = Date.now() + AGENT_CALL_MS;
      await this.syncNow(record.id, true).catch(() => undefined);
    }
    return out;
  }

  /** A db write's `file_path` (a file on this computer) becomes its `data`: the host cannot read this computer's files. */
  private inlineFiles(action: string, args: Record<string, unknown>): Record<string, unknown> {
    if (action !== 'open-artifacts.db.write' || !Array.isArray(args.writes)) return args;
    const writes = (args.writes as Array<Record<string, unknown>>).map((write) => {
      if (typeof write?.file_path !== 'string' || !write.file_path) return write;
      let data: unknown;
      try {
        data = JSON.parse(readFileSync(write.file_path, 'utf8'));
      } catch (error) {
        throw new OpenArtifactsError('invalid_argument', `file_path ${write.file_path}: ${message(error)}`);
      }
      const { file_path: _file, ...rest } = write;
      return { ...rest, data };
    });
    return { ...args, writes };
  }

  // ---- the working copy ----------------------------------------------------------------------------------------------

  /** A tool wrote into the artifact's folder: sync soon. */
  wrote(record: ArtifactRecord): void {
    if (record.remote && this.syncs.has(record.id)) this.schedule(record.id, 50);
    else if (!record.remote && record.autoPublish === 'pending' && this.autoMode()) {
      // Written before its automatic publish went through: try now, unless a retry after a failure already waits.
      const state = this.autos.get(record.id);
      if (!state || (!state.running && !state.lastError)) this.scheduleAuto(record.id, 0);
    }
  }

  /** Starts watching and syncing a published artifact. */
  track(id: string): void {
    if (this.closed || this.syncs.has(id)) {
      this.schedule(id, 0);
      return;
    }
    const record = this.o.store.get(id);
    if (!record?.remote) return;
    const state: SyncState = {
      watcher: null,
      debounce: undefined,
      rescan: undefined,
      arming: [],
      retry: undefined,
      running: null,
      again: false,
      attempt: 0,
      pending: [],
      lastError: null,
      lastCode: null,
      lastSyncAt: null,
      agentPaths: new Map(),
      personPaths: new Set(),
      agentUntil: 0,
      hashes: new Map(),
      hostDirty: true,
      hostCheckedAt: 0,
    };
    this.syncs.set(id, state);
    try {
      state.watcher = watch(record.root, { recursive: true, persistent: false }, (_event, name) => {
        const rel = String(name ?? '').split(sep).join('/');
        // `.artifact.json` never travels as a file, but a page's capabilities in it do (`link.capabilities`).
        if (rel && !linkSynced(rel) && rel !== '.artifact.json') return;
        this.schedule(id, 200);
      });
      state.watcher.on('error', () => {
        state.watcher?.close();
        state.watcher = null;
      });
      state.arming = ARM_SYNC_MS.map((ms) => {
        const timer = setTimeout(() => this.syncs.get(id) === state && this.schedule(id, 0), ms);
        timer.unref?.();
        return timer;
      });
    } catch (error) {
      this.o.log(`link: cannot watch ${record.root}: ${message(error)} (the rescan timer still syncs it)`);
    }
    if (this.rescanMs > 0) {
      // A pass that failed is tried again by its own timer, on its back-off or the host's Retry-After: the rescan leaves
      // that wait alone, rather than ask a failing host again every time it fires.
      state.rescan = setInterval(() => {
        if (!state.retry) this.schedule(id, 0);
      }, this.rescanMs);
      state.rescan.unref?.();
    }
    this.schedule(id, 0);
  }

  private untrack(id: string): void {
    const state = this.syncs.get(id);
    if (!state) return;
    this.syncs.delete(id);
    state.watcher?.close();
    clearTimeout(state.debounce);
    clearTimeout(state.retry);
    clearInterval(state.rescan);
    for (const timer of state.arming) clearTimeout(timer);
  }

  private schedule(id: string, delay: number): void {
    const state = this.syncs.get(id);
    if (!state || this.closed) return;
    clearTimeout(state.debounce);
    state.debounce = setTimeout(() => void this.syncNow(id).catch(() => undefined), delay);
    state.debounce.unref?.();
  }

  /**
   * Syncs the artifact now (joining a sync under way, which then runs once more). Failures are kept, not thrown.
   * `fresh`: the host is asked even when nothing is to be sent (the caller needs its latest version now).
   */
  syncNow(id: string, fresh = false): Promise<void> {
    const state = this.syncs.get(id);
    if (!state) return Promise.resolve();
    if (fresh) state.hostDirty = true;
    if (state.running) {
      state.again = true;
      return state.running;
    }
    clearTimeout(state.retry);
    state.retry = undefined;
    state.running = (async () => {
      do {
        state.again = false;
        try {
          await this.reconcile(id, state);
          state.lastError = null;
          state.lastCode = null;
          state.attempt = 0;
          state.lastSyncAt = new Date().toISOString();
        } catch (error) {
          state.hostDirty = true;
          state.lastError = message(error);
          state.lastCode = remoteErrorCode(error);
          this.o.log(`link: sync of ${id} failed: ${state.lastError}`);
          if ((error as OpenArtifactsError).code !== 'unauthorized' && this.syncs.get(id) === state && !this.closed) {
            const wait = this.waitAfter(error, state.attempt++);
            state.retry = setTimeout(() => void this.syncNow(id), wait);
            state.retry.unref?.();
          }
          // A joined request also sets again, but must not skip the failed pass's back-off or orphan its retry timer.
          // The next pass scans the whole folder, including changes made while this one was running.
          break;
        }
      } while (state.again && this.syncs.get(id) === state);
    })().finally(() => {
      state.running = null;
    });
    return state.running;
  }

  /** The working copy's paths that travel, with their etags (re-hashed only when size or time changed). */
  private scan(root: string, state: SyncState): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (dir: string, rel: string): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        if (!linkSynced(path)) continue;
        const file = join(dir, entry.name);
        if (entry.isDirectory()) walk(file, path);
        else if (entry.isFile()) {
          try {
            const stat = statSync(file);
            const known = state.hashes.get(path);
            if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) out.set(path, known.etag);
            else {
              const etag = sha256(readFileSync(file));
              state.hashes.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, etag });
              out.set(path, etag);
            }
          } catch {
            /* gone meanwhile */
          }
        }
      }
    };
    walk(root, '');
    for (const path of state.hashes.keys()) if (!out.has(path)) state.hashes.delete(path);
    return out;
  }

  /** The working copy's etag of one path now, `null` when it is not there. */
  private hashNow(root: string, path: string): string | null {
    try {
      return sha256(readFileSync(inside(root, path)));
    } catch {
      return null;
    }
  }

  /** One sync pass: the three-way comparison described at the top of this file. */
  private async reconcile(id: string, state: SyncState): Promise<void> {
    const record = this.o.store.get(id);
    if (!record?.remote) return;
    const remote = record.remote;
    const root = record.root;
    const client = this.client(remote.name);
    const base: Record<string, string> = { ...remote.base };
    const local = this.scan(root, state);
    const pushable = (path: string): boolean => !serverWrittenPath(path);
    state.pending = [...new Set([...local.keys(), ...Object.keys(base)])].filter((p) => pushable(p) && (local.get(p) ?? null) !== (base[p] ?? null)).sort();

    /**
     * The host refused a write because its daily quota is spent: the writes left wait (they stay pending, the working
     * copy keeps them), while what the host changed is still pulled; the pass then fails with it, so it is tried again
     * when the host takes writes.
     */
    let deferred: unknown = null;
    const deferOnQuota = async (write: () => Promise<void>): Promise<void> => {
      if (deferred) return;
      try {
        await write();
      } catch (error) {
        if (!isQuotaError(error)) throw error;
        deferred = error;
      }
    };
    await deferOnQuota(() => this.pushCapabilities(record, client));
    // Nothing to send, no word that the host changed, and its stream would say so: the host is not asked (each ask is a
    // request and a database read on a cloud host's daily quota). It is asked again once an hour all the same. With the
    // stream down nothing would say so, so it is asked every few minutes: never on every rescan.
    const quiet = this.streams.get(remote.name)?.connected === true ? hostCheckMs() : streamDownCheckMs();
    if (!deferred && !state.pending.length && !state.hostDirty && Date.now() - state.hostCheckedAt < quiet) return;
    state.hostDirty = false;
    state.hostCheckedAt = Date.now();
    const manifest = await client.manifest(id);
    const host = new Map<string, string>();
    for (const [path, file] of Object.entries(manifest.files ?? {})) {
      if (linkSynced(path) && file && typeof file.etag === 'string') host.set(path, file.etag);
    }

    const pushes: LinkWrite[] = [];
    const pulls: string[] = [];
    const conflicts: string[] = [];
    let baseChanged = false;
    const setBase = (path: string, etag: string | null): void => {
      if ((base[path] ?? null) === etag) return;
      if (etag === null) delete base[path];
      else base[path] = etag;
      baseChanged = true;
    };
    for (const path of [...new Set([...local.keys(), ...host.keys(), ...Object.keys(base)])].sort()) {
      const l = local.get(path) ?? null;
      const h = host.get(path) ?? null;
      const b = base[path] ?? null;
      if (l === h) {
        setBase(path, h);
        continue;
      }
      if (!pushable(path)) {
        // The host's server writes these: the working copy mirrors it.
        if (h !== b || l !== b) pulls.push(path);
        continue;
      }
      const localChanged = l !== b;
      const hostChanged = h !== b;
      if (localChanged && !hostChanged) pushes.push({ path, content: null, if_match: b });
      else if (!localChanged && hostChanged) pulls.push(path);
      else conflicts.push(path);
    }

    // Pushes, read now (what is sent is what base records), in batches.
    let batch: LinkWrite[] = [];
    let batchBytes = 0;
    /** The title the host answered a push with (the push renamed the artifact); newer than the manifest's. */
    let pushedTitle: string | undefined;
    const flush = (): Promise<void> =>
      deferOnQuota(async () => {
        if (!batch.length) return;
        const sent = batch;
        batch = [];
        batchBytes = 0;
        const answer = await client.writeFiles(id, sent);
        if (typeof answer.title === 'string' && answer.title) pushedTitle = answer.title;
        for (const result of answer.results ?? []) {
          if ('conflict' in result && result.conflict) conflicts.push(result.path);
          else setBase(result.path, result.etag);
        }
      });
    for (const write of pushes) {
      if (deferred) break;
      let content: string | null = null;
      try {
        const bytes = readFileSync(inside(root, write.path));
        content = bytes.toString('base64');
        batchBytes += bytes.length;
      } catch {
        content = null;
      }
      batch.push({ path: write.path, content, if_match: write.if_match ?? null });
      if (batchBytes >= PUSH_BATCH_BYTES) await flush();
    }
    await flush();

    const edited: string[] = [];
    const kept: string[] = [];
    /** Puts the host's version of `path` in the working copy (or removes it); true when something changed. */
    const pull = async (path: string): Promise<void> => {
      const file = inside(root, path);
      const got = host.has(path) || conflicts.includes(path) ? await client.readFile(id, path) : null;
      if (got) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileAtomic(file, got.bytes);
        setBase(path, sha256(got.bytes));
      } else {
        rmSync(file, { force: true });
        setBase(path, null);
      }
      state.hashes.delete(path);
      edited.push(path);
    };
    /** Keeps the working copy's version under `_agent/conflicts/`, when it has one. */
    const keep = (path: string): void => {
      const file = inside(root, path);
      if (!existsSync(file)) return;
      const copy = conflictFile(root, path);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileAtomic(copy, readFileSync(file));
      kept.push(path);
    };
    for (const path of pulls) {
      // Written since the scan: that is a conflict now, not a pull.
      if (pushable(path) && this.hashNow(root, path) !== (local.get(path) ?? null)) {
        conflicts.push(path);
        continue;
      }
      await pull(path);
    }
    for (const path of [...new Set(conflicts)]) {
      keep(path);
      await pull(path);
    }

    state.pending = state.pending.filter((p) => (base[p] ?? null) !== (local.get(p) ?? null) && !conflicts.includes(p));
    const fresh = this.o.store.get(id);
    if (!fresh?.remote || fresh.remote.name !== remote.name) return; // unpublished meanwhile
    const patch: Partial<ArtifactRecord> = { updatedAt: fresh.updatedAt };
    if (baseChanged || !fresh.remote.syncedAt) patch.remote = { ...fresh.remote, base, syncedAt: new Date().toISOString() };
    const hostTitle = pushedTitle ?? manifest.title;
    if (hostTitle && hostTitle !== fresh.title) patch.title = hostTitle.slice(0, 200);
    const now = Date.now();
    const agentCall = now < state.agentUntil;
    const people = edited.filter((path) => !NOT_AN_EDIT.has(path) && (state.personPaths.has(path) || (!state.agentPaths.has(path) && !agentCall)));
    for (const path of edited) {
      state.agentPaths.delete(path);
      state.personPaths.delete(path);
    }
    for (const [path, until] of state.agentPaths) if (until < now) state.agentPaths.delete(path);
    if (people.length) {
      const at = new Date().toISOString();
      patch.lastUserEditAt = at;
      patch.userEdits = userEditsAfter(fresh, people, at);
    }
    if (Object.keys(patch).length > 1) this.o.store.update(id, patch);
    if (edited.length) this.o.log(`link: ${id}: pulled ${edited.length} file(s) from ${remote.name}`);
    if (kept.length || conflicts.length) {
      const paths = [...new Set(conflicts)];
      this.tell(
        fresh,
        `[Open Artifacts] People changed ${paths.length === 1 ? 'a file' : `${paths.length} files`} of "${fresh.title}" (${artifactUrl(id)}) on ${remote.host} that you changed too: ${paths.join(', ')}. ` +
          `Their version is now in the folder${kept.length ? `; yours is kept under ${root}/_agent/conflicts/` : ''}. Read ${paths.length === 1 ? 'it' : 'them'} again (Artifact {action: "read", url, paths}) and re-apply your change.`,
      );
    }
    if (deferred) throw deferred;
  }

  /**
   * Sends a page's declared capabilities to its host when they differ from the last agreed ones
   * (`ArtifactRemote.capabilities`): an agent changed them here. The host does not echo a Link write back.
   */
  private async pushCapabilities(record: ArtifactRecord, client: LinkClient): Promise<void> {
    if (!record.remote || this.o.needsPages?.(record) !== true) return;
    const mine = capabilitiesOfRecord(record);
    if (record.remote.capabilities && sameJson(mine, record.remote.capabilities)) return;
    await client.setCapabilities(record.id, mine);
    const fresh = this.o.store.get(record.id);
    if (fresh?.remote && fresh.remote.name === record.remote.name) {
      this.o.store.update(record.id, { remote: { ...fresh.remote, capabilities: mine }, updatedAt: fresh.updatedAt });
    }
  }

  /** A message for the artifact's owning session, given with its next tool result. */
  private tell(record: ArtifactRecord, text: string): void {
    // The owner as the store has it now: a session may have taken the artifact while this sync was awaited.
    const owner = this.o.store.get(record.id)?.owner ?? record.owner;
    const key = (owner && sessionKeyOf(owner)) || UNOWNED_KEY;
    this.o.inbox.append(key, { kind: 'link', artifact: artifactUrl(record.id), artifactId: record.id, text });
  }

  // ---- the offline copy of a site -------------------------------------------------------------------------------------

  /** Whether an offline copy of the person's artifacts on `name` is kept here (`sharing.sites.<name>.mirror`). */
  mirrorOn(name: string): boolean {
    if (!this.o.mirrorImport || !this.remotes.get(name)) return false;
    const sites = sharingOf(this.o.settings()).sites;
    // Kept under the site's id, which is the remote's name except for the built-in site added under another name.
    const site = this.o.siteOfRemote?.(name) ?? name;
    return (sites[site] ?? sites[name])?.mirror === true;
  }

  private mirrorState(name: string): MirrorState {
    let state = this.mirrors.get(name);
    if (!state) {
      state = { timer: undefined, running: null, again: false, attempt: 0, lastAt: null, copies: 0, lastError: null, lastCode: null, failed: new Map() };
      this.mirrors.set(name, state);
    }
    return state;
  }

  /** A pass of the offline copy of `name` in `delay` ms (one waiting pass at a time). */
  mirrorSoon(name: string, delay: number = MIRROR_EVENT_MS): void {
    if (this.closed || !this.mirrorOn(name)) return;
    const state = this.mirrorState(name);
    if (state.running) {
      state.again = true;
      return;
    }
    clearTimeout(state.timer);
    state.timer = setTimeout(() => void this.mirrorNow(name).catch(() => undefined), delay);
    state.timer.unref?.();
  }

  /**
   * One pass of the offline copy of `name` now (joining one under way, which then runs once more): deletes made here go
   * to the site's trash, artifacts of the person's on the site that are not here are copied here and kept in sync,
   * ones gone from the site go to the trash here (unless edits made here wait to go up: those stay, local only). A
   * failure is kept and the pass tried again with back-off, or when a spent quota resets; not thrown.
   */
  mirrorNow(name: string): Promise<void> {
    if (!this.mirrorOn(name)) return Promise.resolve();
    const state = this.mirrorState(name);
    if (state.running) {
      state.again = true;
      return state.running;
    }
    clearTimeout(state.timer);
    state.timer = undefined;
    state.running = (async () => {
      do {
        state.again = false;
        try {
          await this.mirrorPass(name, state);
          state.lastError = null;
          state.lastCode = null;
          state.attempt = 0;
          state.lastAt = new Date().toISOString();
        } catch (error) {
          state.lastError = message(error);
          state.lastCode = remoteErrorCode(error);
          this.o.log(`link: ${name}: offline copy: ${state.lastError}`);
          const code = (error as OpenArtifactsError).code;
          if (code !== 'unauthorized' && !this.closed && this.mirrorOn(name)) {
            const wait = this.waitAfter(error, state.attempt++);
            state.timer = setTimeout(() => void this.mirrorNow(name).catch(() => undefined), wait);
            state.timer.unref?.();
          }
        }
      } while (state.again && !this.closed && this.mirrorOn(name));
    })().finally(() => {
      state.running = null;
    });
    return state.running;
  }

  private async mirrorPass(name: string, state: MirrorState): Promise<void> {
    const client = this.client(name);
    if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `not signed in to ${name}`);
    const remote = this.remotes.get(name)!;

    // Deletes made here first: what the person deleted is not copied back.
    let firstError: unknown = null;
    for (const listedTrash of this.o.store.listTrashed()) {
      if (listedTrash.remote?.name !== name || !listedTrash.remote.deleted) continue;
      // Put back here meanwhile (Undo): not sent.
      const trashed = this.o.store.trashed(listedTrash.id);
      if (!trashed?.remote?.deleted) continue;
      try {
        await client.unpublish(trashed.id);
        this.o.log(`link: ${trashed.id}, deleted here, went to the trash of ${name}`);
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') {
          firstError ??= error;
          continue;
        }
      }
      const back = this.o.store.get(trashed.id);
      if (back) {
        // Put back here while its delete was on its way: the site has it in its trash now, so this one is local only.
        this.untrack(back.id);
        this.o.store.update(back.id, { remote: null, autoPublish: 'off', updatedAt: back.updatedAt });
        this.tell(back, `[Open Artifacts] "${back.title}" (${artifactUrl(back.id)}) was put back here while its delete reached ${trashed.remote.host}: it is in the site's trash, and a local artifact here now, its folder ${back.root} kept.`);
      } else this.o.store.updateTrashed(trashed.id, { remote: null, autoPublish: 'off' });
    }

    const listed = (await client.artifacts()).artifacts ?? [];
    const onSite = new Set(listed.map((a) => a.id));
    let copies = 0;
    for (const artifact of listed) {
      if (this.closed || !this.mirrorOn(name)) return;
      if (typeof artifact.id !== 'string' || !ARTIFACT_ID.test(artifact.id)) continue;
      const here = this.o.store.get(artifact.id);
      if (here) {
        if (here.remote?.name === name) {
          copies++;
          if (!this.syncs.has(here.id)) this.track(here.id);
        }
        continue; // local only, or published elsewhere: not this copy's
      }
      const trashed = this.o.store.trashed(artifact.id);
      if (trashed?.remote && !trashed.remote.siteRemoved) continue; // deleted here: its delete is on its way (above)
      const failed = state.failed.get(artifact.id);
      if (failed?.final && failed.title === artifact.title) continue;
      try {
        if (trashed) {
          // Gone from the site before (its copy went to the trash here), and put back there: put back here too.
          // Linked again with the base it had when the site deleted it (none when not known): edits made to its folder
          // since, and the site's own, are merged as any others, a conflict kept under `_agent/conflicts/`.
          const base = trashed.remote?.siteRemoved ? { ...(trashed.remote.base ?? {}) } : {};
          this.o.store.updateTrashed(artifact.id, { remote: null });
          const back = this.o.store.restore(artifact.id);
          if (!back) continue;
          this.o.store.update(artifact.id, { remote: { name, host: remote.host, url: artifact.url || `${remote.host}/a/${artifact.id}`, base, syncedAt: null }, autoPublish: 'off', updatedAt: back.updatedAt });
          this.track(artifact.id);
          this.o.log(`link: ${artifact.id} was put back on ${name}: put back here`);
        } else {
          const zip = await client.exportZip(artifact.id, mirrorMaxBytes());
          // The person may have deleted or made it here meanwhile.
          if (this.o.store.get(artifact.id) || this.o.store.trashed(artifact.id)) continue;
          const record = await this.o.mirrorImport!(zip, { id: artifact.id, title: artifact.title, type: artifact.type, name, remote: { name, host: remote.host, url: artifact.url || `${remote.host}/a/${artifact.id}`, base: {}, syncedAt: null } });
          this.linkCopy(record, name, remote.host, artifact.url);
          this.o.log(`link: ${artifact.id} ("${artifact.title}") of ${name} copied to ${record.root}`);
        }
        state.failed.delete(artifact.id);
        copies++;
      } catch (error) {
        const code = (error as OpenArtifactsError).code;
        state.failed.set(artifact.id, { title: artifact.title, error: message(error), final: MIRROR_FINAL.has(code) });
        this.o.log(`link: ${name}: could not copy ${artifact.id} here: ${message(error)}`);
        if (isQuotaError(error) || code === 'connect_failed' || code === 'unauthorized') throw error;
      }
    }
    for (const id of state.failed.keys()) if (!onSite.has(id)) state.failed.delete(id);

    // Gone from the site (its trash): asked once more, then the same as its `artifact` event. When most of what is
    // linked here seems gone at once (another account, or a host started over on new storage), nothing is moved: that
    // is said instead, for the person to look at.
    const linked = this.o.store.list().filter((r) => r.remote?.name === name);
    const gone = linked.filter((r) => !onSite.has(r.id));
    if (gone.length >= MIRROR_MASS_GONE && gone.length * 2 > linked.length) {
      throw new OpenArtifactsError('conflict', `${gone.length} of the ${linked.length} artifacts linked to ${name} are not on it any more: none was moved to the trash here. Check that you are signed in to the right account on ${remote.host}.`);
    }
    for (const record of gone) {
      try {
        await client.manifest(record.id);
        continue; // still there (the list was older): left alone
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') {
          firstError ??= error;
          continue;
        }
      }
      if (!this.hostRemoved(record as ArtifactRecord & { remote: ArtifactRemote }, name)) {
        this.untrack(record.id);
        if (!record.remote) continue;
        this.o.store.update(record.id, { remote: null, autoPublish: 'off', updatedAt: record.updatedAt });
        this.o.log(`link: ${record.id} is gone from ${name} with edits made here not sent: local only now`);
        this.tell(record, `[Open Artifacts] "${record.title}" (${artifactUrl(record.id)}) is gone from ${record.remote.host}, but it had edits made here that had not reached the site: it is a local artifact now, its folder ${record.root} kept with them.`);
      }
      copies = Math.max(0, copies - 1);
    }
    state.copies = copies;
    if (firstError) throw firstError;
  }

  /** Links a copy made from the site to it: its files now are the agreed base, and it syncs from here on. */
  private linkCopy(record: ArtifactRecord, name: string, host: string, url: string): void {
    const scratch = { hashes: new Map() } as unknown as SyncState;
    const base = Object.fromEntries([...this.scan(record.root, scratch)].filter(([path]) => !serverWrittenPath(path)));
    this.o.store.update(record.id, { remote: { name, host, url: url || `${host}/a/${record.id}`, base, syncedAt: null }, autoPublish: 'off', updatedAt: record.updatedAt });
    this.track(record.id);
  }

  /**
   * The site removed (trashed) a published artifact, and this computer keeps an offline copy of that site: the copy
   * goes to the trash here too, its folder kept, unless edits made here have not reached the site yet. True when it
   * went; false leaves it to the caller (it becomes local only).
   */
  private hostRemoved(record: ArtifactRecord & { remote: ArtifactRemote }, name: string): boolean {
    if (!this.mirrorOn(name) || this.unsent(record)) return false;
    this.untrack(record.id);
    // Marked as removed by the site before it goes: deleting it here sends nothing back, and its base is kept for a
    // restore on the site.
    const { deleted: _deleted, ...kept } = record.remote;
    this.o.store.update(record.id, { remote: { ...kept, siteRemoved: new Date().toISOString() }, autoPublish: 'off', updatedAt: record.updatedAt });
    this.o.store.remove(record.id);
    this.o.log(`link: ${record.id} was removed from ${name}: its copy here went to the trash (folder ${record.root} kept)`);
    this.tell(record, `[Open Artifacts] "${record.title}" (${artifactUrl(record.id)}) was deleted on ${record.remote.host}, so its copy on this computer went to the trash too (its folder ${record.root} stays, and Undo in the Library puts it back).`);
    return true;
  }

  /** Whether the working copy has edits the host does not have yet (pushable paths that differ from the base). */
  private unsent(record: ArtifactRecord & { remote: ArtifactRemote }): boolean {
    const state = this.syncs.get(record.id) ?? ({ hashes: new Map() } as unknown as SyncState);
    const local = this.scan(record.root, state);
    const base = record.remote.base ?? {};
    for (const path of new Set([...local.keys(), ...Object.keys(base)])) {
      if (serverWrittenPath(path)) continue;
      if ((local.get(path) ?? null) !== (base[path] ?? null)) return true;
    }
    return false;
  }

  /** {@link MirrorStatus} of `name`. */
  private mirrorStatus(name: string): MirrorStatus {
    const state = this.mirrors.get(name);
    const deletes = this.o.store.listTrashed().filter((r) => r.remote?.name === name && !!r.remote.deleted).length;
    return {
      lastAt: state?.lastAt ?? null,
      copies: state?.copies ?? 0,
      deletes,
      failed: [...(state?.failed ?? [])].map(([id, f]) => ({ id, title: f.title, error: f.error })),
      lastError: state?.lastError ?? null,
      code: state?.lastError ? (state.lastCode ?? 'error') : null,
    };
  }

  /**
   * `remotes.sync`: a pass of each site's offline copy (where it is kept), then a sync of every published artifact,
   * awaited. `name` limits it to one site.
   */
  async syncAll(name?: string): Promise<{ remotes: string[]; artifacts: number }> {
    const names = Object.keys(this.remotes.list()).filter((n) => !name || n === name);
    if (name && !names.length) throw new OpenArtifactsError('not_found', `No remote ${name}.`, { fix: 'open-artifacts remote list shows the remotes.' });
    for (const n of names) if (this.mirrorOn(n)) await this.mirrorNow(n);
    const ids: string[] = [];
    for (const record of this.o.store.list()) {
      if (!record.remote || !names.includes(record.remote.name)) continue;
      if (!this.syncs.has(record.id)) this.track(record.id);
      const state = this.syncs.get(record.id);
      if (state) state.hostDirty = true;
      ids.push(record.id);
    }
    await Promise.all(ids.map((id) => this.syncNow(id)));
    return { remotes: names, artifacts: ids.length };
  }

  // ---- events --------------------------------------------------------------------------------------------------------

  /** Opens (or keeps) the remote's event stream. */
  connect(name: string): void {
    if (this.closed) return;
    const have = this.streams.get(name);
    if (have && !have.abort.signal.aborted) return;
    const stream: EventStream = { abort: new AbortController(), connected: false, attempt: 0, lastError: null, lastCode: null };
    this.streams.set(name, stream);
    void this.runStream(name, stream);
  }

  private async runStream(name: string, stream: EventStream): Promise<void> {
    const signal = stream.abort.signal;
    while (!signal.aborted && !this.closed) {
      try {
        const client = this.client(name);
        if (!client.signedIn()) {
          stream.lastError = `not signed in to ${name}`;
          stream.lastCode = 'signed_out';
          break;
        }
        const response = await client.events(this.remotes.get(name)?.lastEventId ?? null, signal);
        // A site that came back may be a newer one: what it offers is asked again. And it is told where what it sent
        // stands now: a change it could not be told of while it was away, or before this daemon restarted, is not lost
        // (the site changes nothing for a state it has already).
        this.follows.delete(name);
        for (const item of this.o.sentFrom?.(name) ?? []) this.requestState(name, item.artifactId, item);
        stream.connected = true;
        stream.attempt = 0;
        stream.lastError = null;
        stream.lastCode = null;
        // Syncs that waited for the host try again now that it answers; events missed while away come again from
        // `lastEventId`, but each artifact asks the host once more all the same.
        for (const [id, state] of this.syncs) {
          if (this.o.store.get(id)?.remote?.name !== name) continue;
          state.hostDirty = true;
          if (state.lastError) this.schedule(id, 0);
        }
        if (this.mirrorOn(name)) this.mirrorSoon(name, 0);
        for await (const sse of readSse(response.body!)) {
          const event = parseLinkEvent(sse);
          if (event) await this.handleEvent(name, event);
          else this.o.log(`link: ${name}: an event that is not a Link event: ${sse.data.slice(0, 200)}`);
        }
        stream.lastError = 'the host closed the event stream';
        stream.lastCode = 'unreachable';
      } catch (error) {
        if (signal.aborted) break;
        stream.lastError = message(error);
        stream.lastCode = remoteErrorCode(error);
        this.o.log(`link: ${name}: events: ${stream.lastError}`);
        if ((error as OpenArtifactsError).code === 'unauthorized' || (error as OpenArtifactsError).code === 'not_found') break;
        stream.failure = error;
      }
      stream.connected = false;
      if (signal.aborted || this.closed) break;
      // A spent read quota: wait for it, but look again at least every 15 minutes (the host may have been moved on).
      const wait = this.waitAfter(stream.failure, stream.attempt++, STREAM_QUOTA_MAX_MS);
      stream.failure = undefined;
      await new Promise<void>((done) => {
        const timer = setTimeout(done, wait);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            done();
          },
          { once: true },
        );
      });
    }
    stream.connected = false;
    if (this.streams.get(name) === stream && (signal.aborted || this.closed)) this.streams.delete(name);
  }

  /**
   * Handles an event once (a redelivered one is only acknowledged), then acknowledges it. A wake is acknowledged as
   * followed when the site keeps where requests stand: from then on this daemon says so ({@link requestState}), and
   * says at once of one that went nowhere here that it failed.
   */
  async handleEvent(name: string, event: LinkEvent): Promise<void> {
    let seen = this.handled.get(name);
    if (!seen) this.handled.set(name, (seen = new Set()));
    if (!seen.has(event.id)) {
      seen.add(event.id);
      if (seen.size > HANDLED_KEEP) seen.delete(seen.values().next().value!);
      let applied = false;
      try {
        applied = await this.apply(name, event);
      } catch (error) {
        this.o.log(`link: ${name}: event ${event.id} (${event.type}): ${message(error)}`);
      }
      if (!applied && event.type === 'wake') for (const item of wakeItemsOf({ source: wakeIdsOf(event) })) this.requestState(name, event.artifact, { ...item, state: 'failed' });
    }
    const follows = event.type === 'wake' && (await this.followsRequests(name).catch(() => false));
    try {
      await this.client(name).ack([event.id], follows);
      this.remotes.patch(name, { lastEventId: event.id });
    } catch (error) {
      this.o.log(`link: ${name}: ack of ${event.id} failed: ${message(error)}`);
      // Handled here all the same: while the site takes no writes, where the events stand is kept here, so a reconnect
      // or a restart does not play them again from long before.
      if (isQuotaError(error)) this.remotes.patch(name, { lastEventId: event.id });
    }
  }

  /** Does what the event asks; false when its artifact is not published from here (nothing was done). */
  private async apply(name: string, event: LinkEvent): Promise<boolean> {
    const record = this.o.store.get(event.artifact);
    if (!record || record.remote?.name !== name) {
      // Made (or put back) on the site: the offline copy takes it on its next pass, soon.
      if (!record && this.mirrorOn(name)) this.mirrorSoon(name, MIRROR_EVENT_MS);
      this.o.log(`link: ${name}: event ${event.id} (${event.type}) for ${event.artifact}, which is not published from here: acknowledged`);
      return false;
    }
    await this.applyTo(record as ArtifactRecord & { remote: ArtifactRemote }, name, event);
    return true;
  }

  private async applyTo(record: ArtifactRecord & { remote: ArtifactRemote }, name: string, event: LinkEvent): Promise<void> {
    switch (event.type) {
      case 'wake': {
        const threads = Array.isArray(event.threads) ? event.threads.filter((t): t is WakeThread => !!t && typeof t === 'object' && !!t.id) : [];
        const requests = Array.isArray(event.requests) ? event.requests.filter((r) => !!r && typeof r === 'object' && typeof r.text === 'string') : [];
        // Who sent it, when not the owner (an editor the owner lets ask): named in the agent's message. Only the
        // event's own `from`, checked, is taken; one on an item is dropped.
        const from = wakeSenderOf(event.from);
        const by = <T extends { from?: unknown }>(item: T): Omit<T, 'from'> & { from?: WakeSender } => {
          const { from: _ignored, ...rest } = item;
          return from ? { ...rest, from } : rest;
        };
        const named = requests.map((r) => by({ ...r, id: r.id ?? `req_${Date.now().toString(36)}${randomBytes(3).toString('hex')}` }) as WakeRequestItem);
        // The site sent them: it is told where they stand from here on.
        this.o.fromSite?.(record.id, { threads, requests: named }, name);
        // Prepared for later by the person: kept for the owner's next turn, no session is woken for it.
        const stage = event.stage === true ? this.o.stage : undefined;
        const waits = [...threads.map((thread) => this.o.wake(record.id, { thread: by(thread) })), ...named.map((request) => (stage ? stage(record.id, request) : this.o.wake(record.id, { request })))];
        await Promise.all(waits);
        return;
      }
      case 'files': {
        const state = this.syncs.get(record.id);
        const byAgent = /^agent\b/.test(String(event.author ?? ''));
        if (state) for (const path of event.paths ?? []) byAgent ? state.agentPaths.set(path, Date.now() + AGENT_PATH_MS) : state.personPaths.add(path);
        if (state) state.hostDirty = true;
        if (event.title && event.title !== record.title) this.o.store.update(record.id, { title: event.title.slice(0, 200), updatedAt: record.updatedAt });
        if (!state) this.track(record.id);
        await this.syncNow(record.id);
        return;
      }
      case 'artifact': {
        if (event.removed) {
          if (this.mirrorOn(name)) {
            // An event can come again later (one not acknowledged, or replayed after a restart): the site is asked
            // whether it is gone before its copy here goes. Not known now: the next offline-copy pass asks again.
            try {
              await this.client(name).manifest(record.id);
              return; // there again (put back on the site since)
            } catch (error) {
              if ((error as OpenArtifactsError).code !== 'not_found') {
                this.mirrorSoon(name);
                return;
              }
            }
          }
          if (this.hostRemoved(record, name)) return;
          this.untrack(record.id);
          const local = this.o.store.update(record.id, { remote: null, autoPublish: 'off', updatedAt: record.updatedAt });
          this.o.data?.unpublished(local);
          this.o.log(`link: ${record.id} was removed from ${name}: local only now`);
          this.tell(
            record,
            `[Open Artifacts] "${record.title}" (${artifactUrl(record.id)}) was removed from ${record.remote.host}: it is a local artifact again, its folder ${record.root} as it was at the last sync. Its view_url is local again.`,
          );
          return;
        }
        if (event.title && event.title !== record.title) this.o.store.update(record.id, { title: event.title.slice(0, 200), updatedAt: record.updatedAt });
        // The owner changed a page's capabilities on the host (its MCP): they come home, and are the agreed ones.
        if (isRecordValue(event.capabilities) && this.o.needsPages?.(record) === true) {
          const caps = event.capabilities;
          const fresh = this.o.store.setCapabilities(record.id, Object.keys(caps).length ? caps : null);
          if (fresh.remote) this.o.store.update(record.id, { remote: { ...fresh.remote, capabilities: caps }, updatedAt: fresh.updatedAt });
          this.o.log(`link: ${record.id}: capabilities set on ${name}`);
        }
        return;
      }
      case 'data-refresh': {
        // Not awaited: the queries may take a while, and the stream's other events should not wait for them.
        const queries = Array.isArray(event.queries) ? event.queries.filter((q): q is string => typeof q === 'string' && q.length > 0).slice(0, 200) : [];
        this.o.data?.requested(record.id, queries.length ? queries : undefined);
        return;
      }
    }
  }

  /** The name of the account an artifact is published under (the remote's signed-in person), or `''`. */
  ownerName(record: ArtifactRecord): string {
    return (record.remote && this.remotes.get(record.remote.name)?.user?.name) || '';
  }
}
