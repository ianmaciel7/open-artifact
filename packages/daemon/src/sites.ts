/**
 * The sites this computer shares artifacts to (the protocol's `sites.ts`), as the daemon keeps them, and the
 * `sites.*` routes' work.
 *
 * The list has a fixed order: {@link LOCAL_SITE} (this computer, on its network), {@link OFFICIAL_SITE}, then the
 * sites the person added, in the order they were added. It is read from three places each time, and none of them is
 * moved into another:
 *
 * - the settings, through `sharingOf` (the `sharing` keys, and the older `share`, `cloud` and `remotes` keys it reads);
 * - `remotes.json`: the sites this computer is connected to through Link (`link.ts`), each with its address and its
 *   tokens, presets among them;
 * - `share-accounts.json`: this computer's sign-ins to share services, by address (`web-share.ts`).
 *
 * A site's address (its origin) is what ties the three together. A site connected through Link is named as
 * `remotes.json` names it; a site that only takes snapshots is `sharing.sites.<name>.url`.
 *
 * What a site offers comes from its discovery document (`/.well-known/open-artifacts`); a server without one is asked
 * at each protocol's own address instead (`/api/v1/meta` for the share protocol, `/__open-artifacts/health` for Link),
 * which is how the official site works today. What was read is kept a day, in memory and in `site-offers.json`, so a
 * restart and an offline start still know it. Before anything was read, a site is taken to offer what it is connected
 * for. `capabilities` in the share service's `GET /api/v1/me` and in `link.hello` change it for the signed-in account
 * (`withAccountCaps`); a server that sends none changes nothing.
 *
 * Every route here is for the person (`daemon.ts` gates them as `webshare.*`); nothing here ever sees or returns a
 * token, and nothing is sent to a site but these anonymous reads and the protocols' own calls.
 */

import {
  FALLBACK_LIVE_CAPS,
  FALLBACK_SNAPSHOT_CAPS,
  LOCAL_SITE,
  OFFICIAL_SITE,
  OFFICIAL_SITE_URL,
  OpenArtifactsError,
  RESERVED_SITE_NAMES,
  SITE_DISABLED,
  SITE_DISCOVERY_MAX_BYTES,
  SITE_DISCOVERY_PATH,
  SITE_NAME,
  SITE_UNKNOWN,
  legacyServerUrl,
  markerOf,
  readSiteDiscovery,
  sharingOf,
  siteCapsOf,
  siteNameFor,
  siteOrigin,
  withAccountCaps,
  type ArtifactRecord,
  type OpenArtifactsSettings,
  type ResolvedSharing,
  type SiteCaps,
  type SiteProbe,
  type SiteSignInResult,
  type SiteSignInStart,
  type SiteView,
  type SitesView,
  type SyncMode,
} from '@openartifactsai/protocol';
import type { LinkHub } from './link.ts';
import { files, readJson, writeJson } from './paths.ts';
import type { CloudPreset } from './preset.ts';
import { checkHost, insecureOrigin } from './remote.ts';
import type { SharingPatch } from './settings.ts';
import type { ArtifactStore } from './store.ts';
import { sameService, type WebShareHub } from './web-share.ts';

/** How long what a site offers is kept before it is read again. */
export const SITE_OFFERS_MS = 24 * 60 * 60_000;

/** How long one read of a site may take, ms. */
const SITE_READ_MS = 5_000;

/** The most of a share service's `meta` or a health answer that is read. */
const ANSWER_MAX_BYTES = 256 * 1024;

/** The most of an account's `capabilities` that is kept. */
const ACCOUNT_CAPS_MAX_CHARS = 16 * 1024;

/** What the client calls {@link LOCAL_SITE}. */
const LOCAL_NAME = 'This network';

const message = (error: unknown): string => (error as Error)?.message ?? String(error);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The official site's address: `OPEN_ARTIFACTS_OFFICIAL_SITE_URL` (tests, a development copy of the site), else the built-in one. */
export function officialSiteUrl(): string {
  const raw = process.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL;
  return (raw && siteOrigin(raw)) || OFFICIAL_SITE_URL;
}

// ---- what a site offers -----------------------------------------------------------------------------------------

/** What this daemon knows a site offers, as kept in `site-offers.json` by its origin. */
export interface SiteOffer {
  origin: string;
  caps: SiteCaps;
  /** `discovery`: its document; `probe`: each protocol's own address; `assumed`: nothing read yet. */
  source: 'discovery' | 'probe' | 'assumed';
  name?: string;
  icon?: string;
  account_url?: string;
  terms_url?: string;
  privacy_url?: string;
  /** When it was read (ms since the epoch); `0`: never. */
  at: number;
  /** It answered the last read. */
  reachable: boolean;
  /** Why it is offline or offers nothing this client uses. */
  problem?: string;
  /** What the server said for the signed-in account: `capabilities` of `GET /api/v1/me` and of `link.hello`. */
  account?: { me?: unknown; hello?: unknown };
  /**
   * The origin of the discovery document's `live.api` when it is not the site's own (live artifacts on a subdomain,
   * or on another port of a site run on this computer): the site's Link endpoint.
   */
  liveOrigin?: string;
  /** The site's name as its `link.hello` says it (`site.name`), for a site with no discovery document. */
  helloName?: string;
}

interface OffersFile {
  version: 1;
  sites: Record<string, SiteOffer>;
}

type Read = { status: number; json: unknown } | { error: string };

/** One anonymous GET: no credentials, no redirect followed, at most `maxBytes` of its body read. */
async function readJsonAt(fetchImpl: typeof fetch, url: URL, maxBytes: number, timeoutMs: number): Promise<Read> {
  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const cause = (error as { cause?: { code?: string } })?.cause?.code;
    return { error: (error as Error)?.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000} s` : (cause ?? message(error)) };
  }
  if (response.status < 200 || response.status >= 300 || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, json: null };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { status: response.status, json: null };
      }
      chunks.push(value);
    }
  } catch (error) {
    return { error: message(error) };
  }
  try {
    return { status: response.status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { status: response.status, json: null };
  }
}

/** Whether `value` is a share service's `GET /api/v1/meta` answer. */
function isShareMeta(value: unknown): value is { protocol: number; terms_url?: unknown; privacy_url?: unknown } {
  return isRecord(value) && typeof value.protocol === 'number' && Array.isArray(value.types) && Array.isArray(value.viewers);
}

/** An `https` address (or `http` on this computer), else undefined. */
const address = (value: unknown): string | undefined => (siteOrigin(value) ? String(value).trim() : undefined);

/**
 * Reads what the site at `origin` offers: its discovery document when it has a good one, else each protocol's own
 * address (an older server): `GET /api/v1/meta` answering as a share service offers snapshots
 * ({@link FALLBACK_SNAPSHOT_CAPS}), `GET /__open-artifacts/health` answering as an Open Artifacts site offers live
 * artifacts ({@link FALLBACK_LIVE_CAPS}). A site on plain http beyond this computer is only asked at those addresses.
 */
export async function readSiteOffer(origin: string, fetchImpl: typeof fetch = fetch, timeoutMs = SITE_READ_MS): Promise<SiteOffer> {
  const at = Date.now();
  const host = new URL(origin).host;
  let answered = false;
  let documentProblem: string | null = null;
  if (siteOrigin(origin)) {
    const got = await readJsonAt(fetchImpl, new URL(SITE_DISCOVERY_PATH, origin), SITE_DISCOVERY_MAX_BYTES, timeoutMs);
    if ('status' in got) {
      answered = true;
      if (got.status === 200) {
        const read = readSiteDiscovery(got.json, origin);
        if ('discovery' in read) {
          const { site } = read.discovery;
          const live = read.discovery.live ? new URL(read.discovery.live.api).origin : null;
          return {
            origin,
            ...(live && live !== origin ? { liveOrigin: live } : {}),
            caps: siteCapsOf(read.discovery),
            source: 'discovery',
            name: site.name,
            ...(site.icon ? { icon: site.icon } : {}),
            ...(site.account_url ? { account_url: site.account_url } : {}),
            ...(site.terms_url ? { terms_url: site.terms_url } : {}),
            ...(site.privacy_url ? { privacy_url: site.privacy_url } : {}),
            at,
            reachable: true,
          };
        }
        documentProblem = read.problem;
      } else if (got.status >= 300 && got.status < 400) documentProblem = 'its discovery document answers with a redirect, which is not followed';
    }
  }
  const health = async (): Promise<Read> => {
    const url = new URL('/__open-artifacts/health', origin);
    const first = await readJsonAt(fetchImpl, url, ANSWER_MAX_BYTES, timeoutMs);
    // A site from before the rename answers at its older name.
    const older = 'status' in first && first.status === 404 ? legacyServerUrl(url.href) : null;
    if (!older) return first;
    const second = await readJsonAt(fetchImpl, new URL(older), ANSWER_MAX_BYTES, timeoutMs);
    return 'status' in second && second.status !== 404 ? second : first;
  };
  const [meta, live] = await Promise.all([readJsonAt(fetchImpl, new URL('/api/v1/meta', origin), ANSWER_MAX_BYTES, timeoutMs), health()]);
  const caps: SiteCaps = {};
  const offer: SiteOffer = { origin, caps, source: 'probe', name: host, at, reachable: true };
  if ('status' in meta) {
    answered = true;
    if (meta.status === 200 && isShareMeta(meta.json)) {
      caps.snapshot = structuredClone(FALLBACK_SNAPSHOT_CAPS);
      const terms = address(meta.json.terms_url);
      const privacy = address(meta.json.privacy_url);
      if (terms) offer.terms_url = terms;
      if (privacy) offer.privacy_url = privacy;
    }
  }
  if ('status' in live) {
    answered = true;
    // A site whose catalog does not answer says 503, as an Open Artifacts site all the same.
    if ((live.status === 200 || live.status === 503) && markerOf(live.json) === 1) caps.live = structuredClone(FALLBACK_LIVE_CAPS);
  }
  if (!answered) {
    const why = 'error' in live ? live.error : 'error' in meta ? meta.error : 'no answer';
    return { origin, caps: {}, source: 'probe', name: host, at, reachable: false, problem: `${host} could not be reached (${why}).` };
  }
  if (!caps.snapshot && !caps.live) {
    offer.problem = `${host} answers, but offers nothing Open Artifacts can share to${documentProblem ? ` (${documentProblem})` : ''}.`;
  }
  return offer;
}

/** `capabilities` a server sent, when it is small enough to keep. */
function keptCaps(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  try {
    return JSON.stringify(value).length <= ACCOUNT_CAPS_MAX_CHARS ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A kept `liveOrigin`, read again as a discovery document's would be: an origin a client talks to that is the site's
 * own (a subdomain of an https site's host, or another port of a site on this computer), else `null`.
 */
function keptLiveOrigin(siteUrl: string, value: unknown): string | null {
  const live = siteOrigin(value);
  if (!live || live === siteUrl) return null;
  const read = readSiteDiscovery({ open_artifacts: 1, site: { name: 'kept' }, live: { protocol: 1, api: live, access: ['link'], roles: ['viewer'] } }, siteUrl);
  return 'discovery' in read && read.discovery.live ? live : null;
}

// ---- the sites ----------------------------------------------------------------------------------------------------

/** One site, as the daemon acts on it. */
export interface SiteEntry {
  id: string;
  /** Its origin; `null` for {@link LOCAL_SITE}. */
  url: string | null;
  builtin: boolean;
  enabled: boolean;
  /** Turned off by an install preset (`OPEN_ARTIFACTS_OFFICIAL_SITE=0`): it cannot be turned on here. */
  lockedOff: boolean;
  /** Its name in `remotes.json`: this computer is connected to it through Link. */
  remote: string | null;
  /**
   * Its Link endpoint (an origin): the remote's address when it is connected, else what its discovery document names
   * (`live.api`), else its own address; `null` for {@link LOCAL_SITE}.
   */
  liveUrl: string | null;
  /** Kept as `sharing.sites.<id>.url` (a site added by its address alone). */
  configured: boolean;
  /** Read from the older `share.endpoint` only. */
  legacyEndpoint: boolean;
  addedAt: string | null;
  /** Added by an install preset, or (the official site) turned off by one. */
  preset: boolean;
  insecure: boolean;
  agentMayPublish: boolean;
  /** An offline copy of the person's artifacts there is kept here (`sharing.sites.<name>.mirror`). */
  mirror: boolean;
}

/** Options of {@link SiteRegistry}. */
export interface SiteRegistryOptions {
  settings: () => OpenArtifactsSettings;
  store: ArtifactStore;
  link: LinkHub;
  webShare: WebShareHub;
  /** The install presets in effect (`preset.ts`). */
  preset: () => CloudPreset;
  /** Writes the person's change to `sharing` and makes it the settings in effect. */
  save: (patch: SharingPatch) => void;
  /** Whether the artifact is shared on this computer's network (`.sharing.json`). */
  sharedOnLan: (record: ArtifactRecord) => boolean;
  log: (line: string) => void;
  fetch?: typeof fetch;
  /** Default {@link officialSiteUrl}. */
  officialUrl?: string;
  /** Ms before what a site offers is read again. Default {@link SITE_OFFERS_MS}. */
  offersMs?: number;
}

/** A sign-in started by `sites.add` or `sites.signin`, until it ends. */
interface SignIn {
  sync: SyncMode;
  origin: string;
  /** The site was added just now (and is taken off again when it is never signed in). */
  added: boolean;
  /** Its address was written to the settings for this sign-in (`sharing.sites.<name>.url`): forgotten if it never ends. */
  wroteUrl?: boolean;
}

/** The daemon's sites. */
export class SiteRegistry {
  private readonly o: SiteRegistryOptions;
  readonly officialUrl: string;
  private offers: Map<string, SiteOffer> | null = null;
  private readonly reading = new Map<string, Promise<SiteOffer>>();
  private readonly signIns = new Map<string, SignIn>();
  /** Sites connected through Link whose first read was started (never more than once per run). */
  private readonly firstReads = new Set<string>();
  /** {@link entries}, kept a second for lists, which ask once per artifact; a change here forgets it. */
  private recent: { at: number; entries: SiteEntry[] } | null = null;

  constructor(options: SiteRegistryOptions) {
    this.o = {
      ...options,
      save: (patch) => {
        this.recent = null;
        options.save(patch);
      },
    };
    this.officialUrl = options.officialUrl ?? officialSiteUrl();
  }

  private get fetchImpl(): typeof fetch {
    return this.o.fetch ?? fetch;
  }

  /** The settings of sharing in effect, older keys read. */
  sharing(): ResolvedSharing {
    return sharingOf(this.o.settings());
  }

  /** Every site, turned-off ones too, in the fixed order. */
  entries(): SiteEntry[] {
    const settings = this.o.settings();
    const sharing = sharingOf(settings);
    const preset = this.o.preset();
    const lockedOff = preset.officialSite === false;
    const base = { lockedOff: false, remote: null, configured: false, legacyEndpoint: false, addedAt: null, preset: false, insecure: false, agentMayPublish: false, mirror: false };
    const local: SiteEntry = { ...base, id: LOCAL_SITE, url: null, liveUrl: null, builtin: true, enabled: true };
    const officialLive = this.liveOriginOf(this.officialUrl);
    const official: SiteEntry = {
      ...base,
      id: OFFICIAL_SITE,
      url: this.officialUrl,
      liveUrl: officialLive,
      builtin: true,
      enabled: !lockedOff && sharing.sites[OFFICIAL_SITE]?.enabled !== false,
      lockedOff,
      preset: lockedOff,
      agentMayPublish: sharing.sites[OFFICIAL_SITE]?.agentMayPublish === true,
      mirror: sharing.sites[OFFICIAL_SITE]?.mirror === true,
    };
    const added: SiteEntry[] = [];
    // The official site's addresses (its older ones too) are the official site, whatever a setting calls them.
    const seen = new Set<string>([this.officialUrl, officialLive, ...sameService(OFFICIAL_SITE_URL)]);
    const remotes = this.o.link.remotes.list();
    // The remote named `official` first: it is the official site's when its address is one of the site's.
    const ordered = Object.entries(remotes).sort(([a], [b]) => Number(b === OFFICIAL_SITE) - Number(a === OFFICIAL_SITE));
    for (const [name, remote] of ordered) {
      let origin: string;
      try {
        origin = new URL(remote.host).origin;
      } catch {
        continue;
      }
      // Connected to the official site through Link (at its own address, or at the Link endpoint its discovery
      // document names): that is the official site, connected.
      if ((origin === this.officialUrl || origin === officialLive) && !official.remote) {
        official.remote = name;
        official.liveUrl = origin;
        continue;
      }
      if (RESERVED_SITE_NAMES.includes(name)) continue;
      const own = sharing.sites[name] ?? {};
      // A site whose live artifacts are on another origin: its own address is kept in the settings.
      const url = own.url && own.url !== origin ? own.url : origin;
      seen.add(origin);
      seen.add(url);
      added.push({
        ...base,
        id: name,
        url,
        liveUrl: origin,
        builtin: false,
        enabled: own.enabled !== false,
        remote: name,
        addedAt: remote.addedAt ?? null,
        preset: remote.preset === true,
        insecure: insecureOrigin(origin),
        agentMayPublish: own.agentMayPublish === true,
        mirror: own.mirror === true,
      });
    }
    const legacy = siteOrigin(settings.share?.endpoint);
    for (const [name, own] of Object.entries(sharing.sites)) {
      if (name === OFFICIAL_SITE || !own.url || remotes[name] || seen.has(own.url)) continue;
      seen.add(own.url);
      const written = isRecord(settings.sharing?.sites?.[name]) && typeof (settings.sharing.sites[name] as Record<string, unknown>).url === 'string';
      added.push({
        ...base,
        id: name,
        url: own.url,
        liveUrl: this.liveOriginOf(own.url),
        builtin: false,
        enabled: own.enabled !== false,
        configured: true,
        legacyEndpoint: !written && legacy === own.url,
        addedAt: own.addedAt ?? null,
        insecure: insecureOrigin(own.url),
        agentMayPublish: own.agentMayPublish === true,
        mirror: own.mirror === true,
      });
    }
    // In the order they were added; one with no date (from the older `share.endpoint`) after them.
    added.sort((a, b) => (a.addedAt ?? '￿').localeCompare(b.addedAt ?? '￿') || a.id.localeCompare(b.id));
    return [local, official, ...added];
  }

  /** The site named `id`, or `null`. */
  get(id: unknown): SiteEntry | null {
    return typeof id === 'string' && id ? (this.entries().find((entry) => entry.id === id) ?? null) : null;
  }

  /** The site named `id`, or the refusal {@link SITE_UNKNOWN} (404). */
  require(id: unknown): SiteEntry {
    const entry = this.get(id);
    if (entry) return entry;
    throw new OpenArtifactsError(SITE_UNKNOWN, `No site ${typeof id === 'string' && id ? id : '(none named)'} on this computer.`, {
      status: 404,
      fix: 'open-artifacts site list shows the sites.',
    });
  }

  /** The refusal of something new on a site that is turned off ({@link SITE_DISABLED}, 403), or `null`. */
  disabled(entry: SiteEntry): OpenArtifactsError | null {
    if (entry.enabled) return null;
    return new OpenArtifactsError(SITE_DISABLED, `The site ${entry.id} is turned off on this computer.`, {
      status: 403,
      fix: entry.lockedOff ? 'This computer was set up without it.' : `The person turns it on in the settings (Sharing), or runs open-artifacts site enable ${entry.id}.`,
    });
  }

  /** The site of a share service's `endpoint` (the official service's older addresses count as it), or `null`. */
  siteOfEndpoint(endpoint: string): SiteEntry | null {
    let origin: string;
    try {
      origin = new URL(endpoint).origin;
    } catch {
      return null;
    }
    const entries = this.entries();
    if (sameService(this.officialUrl).includes(origin) || sameService(OFFICIAL_SITE_URL).includes(origin)) return entries.find((e) => e.id === OFFICIAL_SITE) ?? null;
    return entries.find((e) => e.url === origin && !e.builtin) ?? null;
  }

  /** The site whose page is at `address`, at either of its addresses: its own, or the one its live folders are at. */
  siteAt(address: string): SiteEntry | null {
    const found = this.siteOfEndpoint(address);
    if (found || !URL.canParse(address)) return found;
    const { origin } = new URL(address);
    return this.entries().find((e) => e.liveUrl === origin) ?? null;
  }

  /** The id of a site an artifact's share at `endpoint` is on: its site's, else the endpoint's origin. */
  siteIdOfEndpoint(endpoint: string): string {
    const id = this.siteIdOfEndpointIn(this.recentEntries(), endpoint);
    if (id) return id;
    try {
      return new URL(endpoint).origin;
    } catch {
      return endpoint;
    }
  }

  /** {@link entries}, as read at most a second ago. */
  private recentEntries(): SiteEntry[] {
    if (this.recent && Date.now() - this.recent.at < 1000) return this.recent.entries;
    const entries = this.entries();
    this.recent = { at: Date.now(), entries };
    return entries;
  }

  /** The ids in the fixed order (read at most a second ago). */
  orderOf(): string[] {
    return this.recentEntries().map((e) => e.id);
  }

  /**
   * The site used when none is named: the person's choice while it is there and on (else the install preset's), else
   * the official site while it is on, else the only added site that is on, else `null`.
   */
  defaultId(entries = this.entries()): string | null {
    const settings = this.o.settings();
    const sharing = sharingOf(settings);
    let chosen = sharing.defaultSite;
    // The preset's, while the person has chosen nothing (an emptied choice is a choice).
    if (chosen === null && typeof settings.sharing?.defaultSite !== 'string') chosen = this.o.preset().defaultSite ?? null;
    // The person chose None: no site is the default until they choose one.
    if (settings.sharing?.defaultSite === '') return null;
    const usable = (id: string | null): boolean => !!id && entries.some((e) => e.id === id && e.id !== LOCAL_SITE && e.enabled);
    if (usable(chosen)) return chosen;
    if (entries.find((e) => e.id === OFFICIAL_SITE)?.enabled) return OFFICIAL_SITE;
    const added = entries.filter((e) => !e.builtin && e.enabled);
    return added.length === 1 ? added[0]!.id : null;
  }

  /** The remote automatic sharing goes to: the default site when it is connected through Link, else `null`. */
  autoSite(): string | null {
    const entries = this.entries();
    const id = this.defaultId(entries);
    return entries.find((e) => e.id === id)?.remote ?? null;
  }

  /**
   * The endpoint a snapshot goes to when no site is named (the older `webshare.*` routes, `open-artifacts share <id>`):
   * the default site's while it takes snapshots, else the official site's.
   */
  defaultSnapshotEndpoint(): string {
    const entries = this.entries();
    const entry = entries.find((e) => e.id === this.defaultId(entries));
    if (entry?.url && entry.id !== OFFICIAL_SITE && (entry.configured || this.caps(entry).snapshot)) return entry.url;
    return this.officialUrl;
  }

  /** The id of the site a remote (`remotes.json`) is: the site connected through it, else the remote's own name. */
  siteIdOfRemote(name: string): string {
    return this.recentEntries().find((e) => e.remote === name)?.id ?? name;
  }

  /** The Link endpoint of the site at `siteUrl` as its discovery document names it, else `siteUrl`. */
  private liveOriginOf(siteUrl: string): string {
    return this.loadOffers().get(siteUrl)?.liveOrigin ?? siteUrl;
  }

  /** Why nothing new may be shared at the share service `endpoint` now (its site is turned off), or `null`. */
  endpointRefusal(endpoint: string): OpenArtifactsError | null {
    const entry = this.siteOfEndpoint(endpoint);
    return entry ? this.disabled(entry) : null;
  }

  // ---- what each site offers ---------------------------------------------------------------------------------------

  private loadOffers(): Map<string, SiteOffer> {
    if (this.offers) return this.offers;
    const raw = readJson<Partial<OffersFile> | null>(files.siteOffers(), null);
    const map = new Map<string, SiteOffer>();
    for (const [origin, offer] of Object.entries(isRecord(raw?.sites) ? raw.sites : {})) {
      if (!isRecord(offer) || siteOrigin(origin) === null && !origin.startsWith('http://')) continue;
      // What was kept is read again as a server's answer would be: nothing in the file is taken on trust.
      const read = withAccountCaps({}, { snapshot: (offer.caps as SiteCaps | undefined)?.snapshot ?? null, live: (offer.caps as SiteCaps | undefined)?.live ?? null }, origin.replace(/^http:/, 'https:'));
      const upcoming = isRecord((offer.caps as Record<string, unknown> | undefined)?.upcoming) ? (offer.caps as SiteCaps).upcoming : undefined;
      map.set(origin, {
        origin,
        caps: { ...read, ...(upcoming ? { upcoming } : {}) },
        source: offer.source === 'discovery' || offer.source === 'probe' ? offer.source : 'assumed',
        ...(typeof offer.name === 'string' ? { name: offer.name.slice(0, 80) } : {}),
        ...(address(offer.icon) ? { icon: address(offer.icon)! } : {}),
        ...(address(offer.account_url) ? { account_url: address(offer.account_url)! } : {}),
        ...(address(offer.terms_url) ? { terms_url: address(offer.terms_url)! } : {}),
        ...(address(offer.privacy_url) ? { privacy_url: address(offer.privacy_url)! } : {}),
        at: typeof offer.at === 'number' ? offer.at : 0,
        reachable: offer.reachable !== false,
        ...(typeof offer.problem === 'string' ? { problem: offer.problem.slice(0, 300) } : {}),
        ...(isRecord(offer.account) ? { account: { me: keptCaps(offer.account.me), hello: keptCaps(offer.account.hello) } } : {}),
        ...(keptLiveOrigin(origin, offer.liveOrigin) ? { liveOrigin: keptLiveOrigin(origin, offer.liveOrigin)! } : {}),
        ...(typeof offer.helloName === 'string' && offer.helloName.trim() ? { helloName: offer.helloName.slice(0, 80) } : {}),
      });
    }
    this.offers = map;
    return map;
  }

  private saveOffers(): void {
    const sites: Record<string, SiteOffer> = {};
    for (const [origin, offer] of this.loadOffers()) sites[origin] = offer;
    try {
      writeJson(files.siteOffers(), { version: 1, sites } satisfies OffersFile);
    } catch (error) {
      this.o.log(`sites: could not keep what the sites offer: ${message(error)}`);
    }
  }

  /** What a site is taken to offer before it was read: what this computer is connected to it for. */
  private assumed(entry: SiteEntry): SiteOffer {
    const caps: SiteCaps = {};
    if (entry.id === OFFICIAL_SITE || entry.configured) caps.snapshot = structuredClone(FALLBACK_SNAPSHOT_CAPS);
    if (entry.remote) caps.live = structuredClone(FALLBACK_LIVE_CAPS);
    return { origin: entry.url ?? '', caps, source: 'assumed', at: 0, reachable: true };
  }

  /** What the site offers, as last known; one not read for a day is read again in the background. */
  offer(entry: SiteEntry): SiteOffer {
    if (!entry.url) return { origin: '', caps: { live: { access: ['restricted', 'link'], roles: ['viewer', 'commenter', 'editor'] } }, source: 'assumed', at: 0, reachable: true };
    const kept = this.loadOffers().get(entry.url);
    if (kept && Date.now() - kept.at > (this.o.offersMs ?? SITE_OFFERS_MS)) void this.refresh(entry).catch(() => undefined);
    // Connected through Link and never read (an older `remote add`): read once, for its name and what it offers.
    if (!kept && entry.remote && !this.firstReads.has(entry.url)) {
      this.firstReads.add(entry.url);
      void this.refresh(entry).catch(() => undefined);
    }
    return kept ?? this.assumed(entry);
  }

  /** What the site offers this account. */
  caps(entry: SiteEntry): SiteCaps {
    const offer = this.offer(entry);
    if (!entry.url) return offer.caps;
    let caps = offer.caps;
    if (offer.account?.me !== undefined && offer.account.me !== null) caps = withAccountCaps(caps, offer.account.me, entry.url);
    if (offer.account?.hello !== undefined && offer.account.hello !== null) caps = withAccountCaps(caps, offer.account.hello, entry.url);
    return caps;
  }

  /**
   * Reads what the site offers again, and what it says for this computer's account: one read at a time per site. A
   * site that does not answer keeps what was known of it, as offline.
   */
  refresh(entry: SiteEntry): Promise<SiteOffer> {
    const origin = entry.url;
    if (!origin) return Promise.resolve(this.offer(entry));
    const running = this.reading.get(origin);
    if (running) return running;
    const work = (async (): Promise<SiteOffer> => {
      const fresh = await readSiteOffer(origin, this.fetchImpl);
      const kept = this.loadOffers().get(origin) ?? this.assumed(entry);
      const next: SiteOffer = fresh.reachable ? { ...fresh, ...(kept.account ? { account: kept.account } : {}) } : { ...kept, at: fresh.at, reachable: false, ...(fresh.problem ? { problem: fresh.problem } : {}) };
      if (fresh.reachable) {
        const account: { me?: unknown; hello?: unknown } = { ...(kept.account ?? {}) };
        if (this.o.webShare.signedInUser(origin)) {
          account.me = keptCaps(await this.o.webShare.accountCapabilities(origin).catch(() => account.me));
        } else delete account.me;
        if (entry.remote && this.o.link.remotes.get(entry.remote)?.refreshToken) {
          account.hello = keptCaps(await this.o.link.helloCapabilities(entry.remote).catch(() => account.hello));
          // The name the site gives itself there, for a site with no discovery document.
          const named = this.o.link.helloSiteName(entry.remote);
          if (named) next.helloName = named;
          else if (kept.helloName) next.helloName = kept.helloName;
        } else delete account.hello;
        if (Object.keys(account).length) next.account = account;
        else delete next.account;
      }
      this.loadOffers().set(origin, next);
      this.saveOffers();
      return next;
    })().finally(() => this.reading.delete(origin));
    this.reading.set(origin, work);
    return work;
  }

  /** Reads every site again (`GET sites?fresh=1`), each within its own time limit. */
  async refreshAll(): Promise<void> {
    await Promise.all(this.entries().filter((e) => e.url).map((e) => this.refresh(e).catch((error) => this.o.log(`sites: could not read ${e.url}: ${message(error)}`))));
  }

  // ---- views ------------------------------------------------------------------------------------------------------

  /** How many artifacts of this computer each site has now, by site id. */
  private sharedCounts(entries: SiteEntry[]): Map<string, number> {
    const counts = new Map<string, number>();
    const add = (id: string): void => void counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const record of this.o.store.list()) {
      // Once per site: a snapshot turned into a live artifact on the same site is one share there.
      const on = new Set<string>();
      if (this.o.sharedOnLan(record)) on.add(LOCAL_SITE);
      if (record.share) {
        const site = this.siteIdOfEndpointIn(entries, record.share.endpoint);
        if (site) on.add(site);
      }
      if (record.remote) on.add(entries.find((e) => e.remote === record.remote!.name)?.id ?? record.remote.name);
      for (const site of on) add(site);
    }
    return counts;
  }

  private siteIdOfEndpointIn(entries: SiteEntry[], endpoint: string): string | null {
    let origin: string;
    try {
      origin = new URL(endpoint).origin;
    } catch {
      return null;
    }
    if (sameService(this.officialUrl).includes(origin) || sameService(OFFICIAL_SITE_URL).includes(origin)) return OFFICIAL_SITE;
    return entries.find((e) => e.url === origin && !e.builtin)?.id ?? null;
  }

  /** Which protocols this computer is signed in to the site for. */
  signedIn(entry: SiteEntry): SyncMode[] {
    if (!entry.url) return [];
    const out: SyncMode[] = [];
    if (entry.remote && this.o.link.remotes.get(entry.remote)?.refreshToken) out.push('live');
    if (this.o.webShare.signedInUser(entry.url)) out.push('snapshot');
    return out;
  }

  /** One site as the settings page, the Share panel and the CLI see it. */
  view(entry: SiteEntry, context: { entries?: SiteEntry[]; counts?: Map<string, number>; defaultId?: string | null } = {}): SiteView {
    const entries = context.entries ?? this.entries();
    const counts = context.counts ?? this.sharedCounts(entries);
    const defaultId = context.defaultId === undefined ? this.defaultId(entries) : context.defaultId;
    const shared = counts.get(entry.id) ?? 0;
    if (!entry.url) {
      return { id: entry.id, name: LOCAL_NAME, url: null, builtin: true, isDefault: false, enabled: true, account: null, state: 'ready', caps: this.caps(entry), signedIn: [], shared };
    }
    const offer = this.offer(entry);
    const caps = this.caps(entry);
    const signedIn = this.signedIn(entry);
    const remote = entry.remote ? this.o.link.remotes.get(entry.remote) : null;
    const liveUser = signedIn.includes('live') ? remote?.user : null;
    const snapshotUser = signedIn.includes('snapshot') ? this.o.webShare.signedInUser(entry.url) : null;
    const user = liveUser ?? snapshotUser;
    const accountOf = (u: { id: string; name?: string; email?: unknown }): { name: string; email?: string } => ({
      name: u.name || (typeof u.email === 'string' ? u.email : '') || u.id,
      ...(typeof u.email === 'string' && u.email ? { email: u.email } : {}),
    });
    const accounts: NonNullable<SiteView['accounts']> = {
      ...(liveUser ? { live: accountOf(liveUser) } : {}),
      ...(snapshotUser ? { snapshot: accountOf(snapshotUser) } : {}),
    };
    const offered = (['live', 'snapshot'] as const).filter((mode) => caps[mode] || (mode === 'live' && entry.remote));
    const state: SiteView['state'] = !offer.reachable
      ? 'offline'
      : !caps.snapshot && !caps.live && !entry.remote
        ? 'unsupported'
        : offered.some((mode) => signedIn.includes(mode))
          ? 'ready'
          : 'signed_out';
    // A live sign-in under way is the remote's, or (not connected yet) the one started under the site's name.
    const livePending = this.o.link.pendingSignIn(entry.remote ?? entry.id);
    const pending = livePending ?? this.o.webShare.pendingSignIn(entry.url);
    // As the site's last `link.hello` said: it lets a computer change sharing, and this one's token may not yet.
    const access = entry.remote && signedIn.includes('live') ? this.o.link.shareAccess(entry.remote) : null;
    const pendingSync: SyncMode = livePending ? 'live' : 'snapshot';
    const sync = entry.remote && signedIn.includes('live') ? this.o.link.siteSync(entry.remote) : null;
    return {
      id: entry.id,
      name: offer.source === 'discovery' && offer.name ? offer.name : (offer.helloName ?? new URL(entry.url).host),
      url: entry.url,
      ...(offer.icon ? { icon: offer.icon } : {}),
      builtin: entry.builtin,
      isDefault: entry.id === defaultId,
      enabled: entry.enabled,
      account: user ? accountOf(user) : null,
      state,
      caps,
      signedIn,
      ...(Object.keys(accounts).length ? { accounts } : {}),
      ...(entry.liveUrl && entry.liveUrl !== entry.url ? { liveUrl: entry.liveUrl } : {}),
      ...(offer.account_url ? { account_url: offer.account_url } : {}),
      ...(offer.terms_url ? { terms_url: offer.terms_url } : {}),
      ...(offer.privacy_url ? { privacy_url: offer.privacy_url } : {}),
      ...(entry.insecure ? { insecure: true } : {}),
      ...(entry.preset ? { preset: true } : {}),
      ...(entry.agentMayPublish ? { agentMayPublish: true } : {}),
      ...(entry.mirror ? { mirror: true } : {}),
      ...(sync ? { sync } : {}),
      shared,
      ...(pending ? { signIn: { sync: pendingSync, ...pending } } : {}),
      ...(offer.problem && (state === 'offline' || state === 'unsupported') ? { problem: offer.problem } : {}),
      ...(access?.offered && !access.scoped ? { reconnect: true as const } : {}),
    };
  }

  /** `GET sites`; `fresh` reads every site again first. */
  async list(fresh = false): Promise<SitesView> {
    if (fresh) await this.refreshAll();
    const entries = this.entries();
    const counts = this.sharedCounts(entries);
    const defaultId = this.defaultId(entries);
    const sharing = sharingOf(this.o.settings());
    return {
      enabled: sharing.enabled,
      sites: entries.map((entry) => this.view(entry, { entries, counts, defaultId })),
      defaultSite: defaultId,
      autoShare: sharing.autoShare,
      ...(this.o.link.presetProblem ? { presetProblem: this.o.link.presetProblem } : {}),
    };
  }

  // ---- adding a site and signing in --------------------------------------------------------------------------------

  /** A site's origin from what the person typed: `https`, or plain `http` on this computer or (with their word) a private network. */
  private originOf(url: unknown, insecureHttp: boolean): string {
    return checkHost(url, { insecureHttp });
  }

  /** `POST sites.probe`: what the site at `url` offers, before the person adds it. */
  async probe(url: unknown, insecureHttp = false): Promise<SiteProbe> {
    const origin = this.originOf(url, insecureHttp);
    const entries = this.entries();
    const known = origin === this.officialUrl ? entries.find((e) => e.id === OFFICIAL_SITE) : entries.find((e) => e.url === origin || e.liveUrl === origin);
    const offer = await readSiteOffer(origin, this.fetchImpl);
    if (!offer.reachable) throw new OpenArtifactsError('connect_failed', offer.problem ?? `${origin} could not be reached.`, { status: 502 });
    return {
      url: origin,
      name: offer.name ?? new URL(origin).host,
      ...(offer.icon ? { icon: offer.icon } : {}),
      caps: offer.caps,
      source: offer.source === 'discovery' ? 'discovery' : 'probe',
      ...(offer.terms_url ? { terms_url: offer.terms_url } : {}),
      ...(offer.privacy_url ? { privacy_url: offer.privacy_url } : {}),
      suggestedName: siteNameFor(origin, entries.map((e) => e.id)),
      ...(known ? { known: known.id } : {}),
      ...(insecureOrigin(origin) ? { insecure: true } : {}),
    };
  }

  /**
   * `POST sites.add`: reads what the site offers, adds it and starts signing this computer in over the protocol it
   * offers (Link first when it offers both). A site that only takes snapshots is written as `sharing.sites.<name>.url`.
   */
  async add(body: { url?: unknown; name?: unknown; browse?: unknown; insecureHttp?: unknown }): Promise<SiteSignInStart> {
    const insecureHttp = body.insecureHttp === true;
    const origin = this.originOf(body.url, insecureHttp);
    const entries = this.entries();
    if (origin === this.officialUrl) {
      throw new OpenArtifactsError('conflict', `${origin} is the built-in site (${OFFICIAL_SITE}).`, { status: 409, fix: `Sign in to it: open-artifacts site login ${OFFICIAL_SITE}.` });
    }
    const known = entries.find((e) => e.url === origin || e.liveUrl === origin);
    if (known) throw new OpenArtifactsError('conflict', `This computer has ${origin} already, as ${known.id}.`, { status: 409, fix: `Sign in to it: open-artifacts site login ${known.id}.` });
    const taken = entries.map((e) => e.id.toLowerCase());
    let name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name) {
      if (!SITE_NAME.test(name)) throw new OpenArtifactsError('invalid_argument', 'A site name is letters, digits, - and _ (at most 32), like work.');
      if (RESERVED_SITE_NAMES.includes(name.toLowerCase())) throw new OpenArtifactsError('invalid_argument', `${name} is the name of a built-in site: choose another.`);
      if (taken.includes(name.toLowerCase())) throw new OpenArtifactsError('conflict', `This computer has a site named ${name} already.`, { status: 409, fix: 'Choose another name (--name).' });
    } else name = siteNameFor(origin, entries.map((e) => e.id));
    const offer = await readSiteOffer(origin, this.fetchImpl);
    if (!offer.reachable) throw new OpenArtifactsError('connect_failed', offer.problem ?? `${origin} could not be reached.`, { status: 502 });
    if (!offer.caps.live && !offer.caps.snapshot) throw new OpenArtifactsError('unsupported', offer.problem ?? `${origin} offers nothing Open Artifacts can share to.`, { status: 422 });
    this.loadOffers().set(origin, offer);
    this.saveOffers();
    const browse = body.browse !== false;
    if (offer.caps.live) {
      // Its live artifacts on another origin: the sign-in is there, and the site's own address is kept in the settings.
      const live = offer.liveOrigin ?? origin;
      const wroteUrl = live !== origin;
      if (wroteUrl) this.o.save({ sites: { [name]: { url: origin, addedAt: new Date().toISOString() } } });
      let started;
      try {
        started = await this.o.link.signIn(name, live, { browse, insecureHttp });
      } catch (error) {
        if (wroteUrl) this.o.save({ sites: { [name]: null } });
        throw error;
      }
      this.signIns.set(name, { sync: 'live', origin, added: true, ...(wroteUrl ? { wroteUrl } : {}) });
      return { site: name, url: origin, ...(live !== origin ? { liveUrl: live } : {}), sync: 'live', user_code: started.user_code, verification_uri: started.verification_uri, verification_uri_complete: started.verification_uri_complete, expires_in: started.expires_in, opened: started.opened };
    }
    this.o.save({ sites: { [name]: { url: origin, addedAt: new Date().toISOString() } } });
    try {
      const started = await this.o.webShare.signIn({ endpoint: origin, browse, app: 'cli' });
      this.signIns.set(name, { sync: 'snapshot', origin, added: true });
      return { site: name, url: origin, sync: 'snapshot', user_code: started.user_code, verification_uri: started.verification_uri, verification_uri_complete: started.verification_uri_complete, expires_in: started.expires_in, opened: started.opened };
    } catch (error) {
      this.o.save({ sites: { [name]: null } });
      throw error;
    }
  }

  /** `POST sites.signin`: signs this computer in to a site it has (`sync`: which protocol; unset, Link when it is connected or offered). */
  async signIn(body: { site?: unknown; sync?: unknown; browse?: unknown }): Promise<SiteSignInStart> {
    let entry = this.require(body.site);
    if (!entry.url) throw new OpenArtifactsError('invalid_argument', 'This network needs no sign-in.');
    const off = this.disabled(entry);
    if (off) throw off;
    // Not connected through Link yet, and what it offers not read from its discovery document: read it now, so a
    // live sign-in goes to the Link endpoint the site names.
    if (!entry.remote && this.offer(entry).source !== 'discovery') {
      await this.refresh(entry).catch(() => undefined);
      entry = this.require(entry.id);
    }
    const url = entry.url!;
    const caps = this.caps(entry);
    // The site offers live artifacts (what it says for this account may lock them: the sign-in still goes).
    const offersLive = !!caps.live || !!this.offer(entry).caps.live;
    const sync: SyncMode = body.sync === 'snapshot' || body.sync === 'live' ? body.sync : entry.remote || caps.live ? 'live' : 'snapshot';
    const browse = body.browse !== false;
    if (sync === 'live') {
      if (!entry.remote && !offersLive) throw new OpenArtifactsError('unsupported', `${entry.id} does not offer live artifacts.`, { status: 422 });
      // Signed in already: a new approval replaces the token once it is given (the published artifacts stay linked, and
      // what waits to sync stays); cancelled or refused, the token there is kept. Said when it brings the `share` scope.
      let reconnect: 'share' | undefined;
      if (entry.remote && this.o.link.remotes.get(entry.remote)?.refreshToken) {
        await this.o.link.hello(entry.remote, 60_000, 5_000).catch(() => null);
        const access = this.o.link.shareAccess(entry.remote);
        if (access?.offered && !access.scoped) reconnect = 'share';
      }
      // An address the person added already: its plain http, when it has it, was allowed then.
      const live = entry.liveUrl ?? url;
      const started = await this.o.link.signIn(entry.remote ?? entry.id, live, { browse, insecureHttp: true });
      this.signIns.set(entry.id, { sync, origin: url, added: false });
      return {
        site: entry.id,
        url,
        ...(live !== url ? { liveUrl: live } : {}),
        sync,
        user_code: started.user_code,
        verification_uri: started.verification_uri,
        verification_uri_complete: started.verification_uri_complete,
        expires_in: started.expires_in,
        opened: started.opened,
        ...(reconnect ? { reconnect } : {}),
      };
    }
    if (!caps.snapshot) throw new OpenArtifactsError('unsupported', `${entry.id} does not take snapshots.`, { status: 422 });
    const started = await this.o.webShare.signIn({ endpoint: url, browse, app: 'cli' });
    this.signIns.set(entry.id, { sync, origin: url, added: false });
    return { site: entry.id, url, sync, user_code: started.user_code, verification_uri: started.verification_uri, verification_uri_complete: started.verification_uri_complete, expires_in: started.expires_in, opened: started.opened };
  }

  /** `POST sites.add.wait`: how a sign-in started by `sites.add` or `sites.signin` ends, waiting up to `ms`. */
  async signInResult(site: unknown, ms: number): Promise<SiteSignInResult> {
    const name = typeof site === 'string' ? site : '';
    const flow = this.signIns.get(name);
    if (!flow) throw new OpenArtifactsError('not_found', `No sign-in to ${name || '(none named)'} is under way.`, { status: 404, fix: `open-artifacts site login ${name || '<site>'}` });
    try {
      const result = flow.sync === 'live' ? await this.o.link.signInResult(this.get(name)?.remote ?? name, ms) : await this.o.webShare.signInResult(flow.origin, ms);
      if (result.status === 'pending') return { status: 'pending' };
    } catch (error) {
      if (this.signIns.get(name) === flow) this.signIns.delete(name);
      if (flow.added && (flow.sync === 'snapshot' || flow.wroteUrl)) this.o.save({ sites: { [name]: null } });
      throw error;
    }
    if (this.signIns.get(name) === flow) this.signIns.delete(name);
    // A Link sign-in wrote remotes.json, not the settings.
    this.recent = null;
    const entry = this.get(name);
    if (entry) await this.refresh(entry).catch(() => undefined);
    return { status: 'done', site: this.view(this.require(name)) };
  }

  /** `POST sites.add.cancel`: stops waiting; a site added just now and never signed in is taken off again. */
  cancelSignIn(site: unknown): { cancelled: boolean } {
    const name = typeof site === 'string' ? site : '';
    const flow = this.signIns.get(name);
    if (!flow) return { cancelled: false };
    this.signIns.delete(name);
    const cancelled = flow.sync === 'live' ? this.o.link.cancelSignIn(this.get(name)?.remote ?? name).cancelled : this.o.webShare.cancelSignIn(flow.origin).cancelled;
    if (flow.added && flow.sync === 'snapshot' && !this.o.webShare.signedInUser(flow.origin)) this.o.save({ sites: { [name]: null } });
    if (flow.added && flow.wroteUrl && !this.o.link.remotes.get(name)?.refreshToken) this.o.save({ sites: { [name]: null } });
    return { cancelled };
  }

  /** `POST sites.signout`: forgets this computer's sign-ins to the site (the site stays). */
  async signOut(site: unknown): Promise<{ signedOut: boolean }> {
    const entry = this.require(site);
    if (!entry.url) throw new OpenArtifactsError('invalid_argument', 'This network has no sign-in.');
    let signedOut = false;
    if (entry.remote) signedOut = this.o.link.signOut(entry.remote) || signedOut;
    if (this.o.webShare.signedInUser(entry.url)) signedOut = (await this.o.webShare.signOut(entry.url)).signedOut || signedOut;
    return { signedOut };
  }

  /**
   * `POST sites.remove`: takes an added site off the list. One connected through Link goes as `remotes.remove` does
   * (what is published there is refused unless `force`, which leaves it local only); one with snapshots of this
   * computer on it is refused (stop them first: they would be on the web with no way to stop them here).
   */
  async remove(site: unknown, force: boolean): Promise<{ removed: string; unlinked: string[]; autoShareOff?: true }> {
    const entry = this.require(site);
    if (entry.builtin) {
      throw new OpenArtifactsError('invalid_argument', `${entry.id} is built in and cannot be removed.`, {
        fix: entry.id === OFFICIAL_SITE ? `Turn it off instead: open-artifacts site disable ${OFFICIAL_SITE}.` : undefined,
      });
    }
    const url = entry.url!;
    const snapshots = this.o.store.list().filter((record) => record.share && this.siteOfEndpoint(record.share.endpoint)?.id === entry.id);
    if (snapshots.length) {
      throw new OpenArtifactsError('conflict', `${snapshots.length} artifact${snapshots.length === 1 ? ' is' : 's are'} shared on ${entry.id}: ${snapshots.map((r) => r.id).join(', ')}.`, {
        status: 409,
        fix: `Stop ${snapshots.length === 1 ? 'it' : 'them'} first (open-artifacts share <id> --stop --site ${entry.id}).`,
      });
    }
    const wasDefault = this.defaultId() === entry.id;
    const wasAuto = this.sharing().autoShare === 'auto';
    let unlinked: string[] = [];
    let autoShareOff = false;
    if (entry.remote) {
      const removed = this.o.link.removeRemote(entry.remote, force);
      unlinked = removed.unlinked;
      autoShareOff = removed.autoPublishOff === true;
    }
    if (this.o.webShare.signedInUser(url)) await this.o.webShare.signOut(url).catch((error) => this.o.log(`sites: could not sign out of ${url}: ${message(error)}`));
    this.signIns.delete(entry.id);
    this.recent = null;
    const patch: SharingPatch = { sites: { [entry.id]: null } };
    // The default site gone: the key goes, so the fallback (the official site while it is on) applies.
    if (wasDefault || this.sharing().defaultSite === entry.id) patch.defaultSite = null;
    this.o.save(patch);
    // A site read from the older `share.endpoint` alone has no other key to remove.
    if (entry.legacyEndpoint) this.o.save({ legacyEndpoint: null });
    this.loadOffers().delete(url);
    this.saveOffers();
    // Automatic sharing went to it: off, as the person's choice, so the site that is the default now (the official one,
    // or the next one added) does not start receiving every new artifact without anyone deciding it.
    if (wasDefault && wasAuto && this.sharing().autoShare === 'auto') {
      this.o.save({ autoShare: 'manual' });
      autoShareOff = true;
    }
    return { removed: entry.id, unlinked, ...(autoShareOff ? { autoShareOff: true as const } : {}) };
  }

  /** `POST sites.default`: the site used when none is named; `null` clears the person's choice. */
  setDefault(site: unknown): void {
    if (site === null || site === '') {
      this.o.save({ defaultSite: '' });
      return;
    }
    const entry = this.require(site);
    if (entry.id === LOCAL_SITE) throw new OpenArtifactsError('invalid_argument', 'This network is not a site to share to by default: choose a site on the web.');
    const off = this.disabled(entry);
    if (off) throw off;
    this.o.save({ defaultSite: entry.id });
  }

  /**
   * `POST sites.settings` with a site: turns it on or off (`local` always stays on; the official site stays off when an
   * install preset turned it off), lets the agent share there or not. Turning off the default site clears the default.
   * Stopping its shares is the caller's (`shares.ts`), before.
   */
  setSite(site: unknown, change: { enabled?: unknown; agentMayPublish?: unknown; mirror?: unknown }): SiteEntry {
    const entry = this.require(site);
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const enabled = bool(change.enabled, 'enabled');
    const agent = bool(change.agentMayPublish, 'agentMayPublish');
    const mirror = bool(change.mirror, 'mirror');
    if (entry.id === LOCAL_SITE && (enabled !== undefined || agent !== undefined || mirror !== undefined)) {
      throw new OpenArtifactsError('invalid_argument', 'This network is always there: stop sharing an artifact on it from its Share panel.');
    }
    if (enabled === true && entry.lockedOff) {
      throw new OpenArtifactsError('not_granted', 'This computer was set up without the official site (an install preset), so it cannot be turned on here.', { status: 403 });
    }
    const patch: SharingPatch = {};
    if (enabled !== undefined || agent !== undefined || mirror !== undefined) {
      patch.sites = {
        [entry.id]: {
          ...(enabled !== undefined ? { enabled: enabled ? null : false } : {}),
          ...(agent !== undefined ? { agentMayPublish: agent } : {}),
          ...(mirror !== undefined ? { mirror: mirror ? true : null } : {}),
        },
      };
    }
    // The default site turned off: the key goes, so the fallback applies (None is only the person's own choice).
    if (enabled === false && this.sharing().defaultSite === entry.id) patch.defaultSite = null;
    if (patch.sites || patch.defaultSite !== undefined) this.o.save(patch);
    return this.require(entry.id);
  }
}
