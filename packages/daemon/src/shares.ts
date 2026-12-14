/**
 * An artifact's shares on the sites (`sites.ts`), and the `shares.*` routes' work.
 *
 * Three drivers do the sharing; each wraps what was there before and adds nothing to it:
 *
 * - `local` (this computer's network): the type server's `/__open-artifacts/share`, kept in the artifact's
 *   `.sharing.json` (what `artifact.share` does);
 * - `snapshot` (a share service): `web-share.ts`, the record's `share`;
 * - `live` (a site connected through Link): `link.ts`, the record's `remote`.
 *
 * An artifact has at most one share of each protocol on the web: one live site (the record's `remote`) and one
 * snapshot (the record's `share`). Starting another on a second site is refused, naming the site it is on. A snapshot
 * may be taken by library folders shared on its site (`folder-shares.ts`); one with no page of its own
 * (`visibility: 'folder'`) is reached only through them.
 *
 * On a site that offers both, a snapshot can be turned into a live artifact and back (`shares.start` with the other
 * `sync`; this computer does it): the snapshot's link then redirects to the live artifact (`live_url` at the service),
 * the record keeps both, and the site shows one share, the live one ({@link ShareTarget.redirectedFrom}).
 *
 * A live share's access (general access, links, people) is the site's. Where the site has `link.share` and this
 * computer's token the `share` scope (`link.hello`), it is read and changed from here ({@link ShareSiteView.manage}
 * `here`); the site's answer is kept a few seconds, and a slow site never holds up the Share panel.
 */

import {
  LOCAL_SITE,
  OpenArtifactsError,
  SHARE_ROLES_WIDEST_FIRST,
  WEB_SHARE_DISABLED,
  accessStanding,
  artifactUrl,
  roleStanding,
  syncModesOf,
  syncStanding,
  type ArtifactRecord,
  type GeneralAccess,
  type OptionStanding,
  type ShareFacts,
  type ShareListed,
  type ShareRequest,
  type ShareConvertFacts,
  type ShareConvertFailure,
  type ShareConvertStep,
  type ShareWarningCode,
  type ShareRole,
  type ShareSettingsRequest,
  type ShareSiteView,
  type ShareStartRequest,
  type ShareTarget,
  type ShareTargetSummary,
  type ShareView,
  type SharesView,
  type SiteView,
  type SyncMode,
  type WebShareEnded,
  type WebShareStatusView,
  type WebShareVisibility,
} from '@openartifactsai/protocol';
import { DATA_TYPE, type DataPublishStatus } from './data-refresh.ts';
import type { LinkHub } from './link.ts';
import type { SiteEntry, SiteRegistry } from './sites.ts';
import type { ArtifactStore } from './store.ts';
import type { WebShareHub } from './web-share.ts';

/** The artifact's sharing on this computer's network, through its type server. */
export interface LocalShareAccess {
  view: () => Promise<ShareView>;
  update: (change: Omit<ShareRequest, 'id'>) => Promise<ShareView>;
}

/** Options of {@link Shares}. */
export interface SharesOptions {
  store: ArtifactStore;
  sites: SiteRegistry;
  link: LinkHub;
  webShare: WebShareHub;
  /** The artifact's sharing on the network (throws `unsupported` when its type cannot). */
  local: (record: ArtifactRecord) => Promise<LocalShareAccess>;
  /** Why the artifact's type cannot be shared on the network, without starting anything; `null`: it can. */
  localRefusal: (record: ArtifactRecord) => string | null;
  /** Whether it is shared on the network (`.sharing.json`). */
  sharedOnLan: (record: ArtifactRecord) => boolean;
  /** A dashboard's data, as `artifacts.data` answers it. */
  dataStatus: (id: string) => DataPublishStatus;
  /** The person's word (or its taking back) that a dashboard's data goes with it. */
  confirmData: (id: string, on: boolean) => Promise<void>;
  /** The artifact's type is not a built-in one: a site needs it too. */
  customType: (record: ArtifactRecord) => boolean;
  /** The artifact's sharing changed (lists are told). */
  changed: (id: string) => void;
  log: (line: string) => void;
  /**
   * The library folders shared as snapshots on a site that take the artifact, each with its address inside it
   * (`folder-shares.ts`).
   */
  memberOf?: (id: string, site: string) => Array<{ id: string; name: string; url: string }>;
  /** The library folders shared on a site whose share takes the artifact (live or snapshot), nearest first. */
  foldersOf?: (record: ArtifactRecord, site: string) => Array<{ id: string; name: string }>;
  /**
   * Stopping an artifact's share altogether: the folders shared on its site that take it leave it out from then on
   * (`FolderShare.excluded`), so a later send does not put it up again.
   */
  excludeEverywhere?: (id: string, site: string) => void;
  /** Ms a live share's sharing read from its site is kept. Default {@link LIVE_SHARING_MS}. */
  liveSharingMs?: number;
  /** Ms the Share panel waits for a site's answer before it answers without it. Default {@link LIVE_WAIT_MS}. */
  liveWaitMs?: number;
}

/** How long a live share's sharing, read from its site, is kept. */
export const LIVE_SHARING_MS = 15_000;

/** How long the Share panel waits for a site (its `hello`, its `link.share`) before it answers without it. */
export const LIVE_WAIT_MS = 1_500;

/** What a live share's sharing on its site gives its card: general access, the widest role a link gives, the links, the people. */
function liveAccessOf(view: ShareView): Pick<ShareTarget, 'access' | 'role' | 'links' | 'people'> & { link: string | null } {
  const access = view.cloud?.access ?? 'restricted';
  const on = SHARE_ROLES_WIDEST_FIRST.filter((role) => view.links[role]?.on);
  const link = access === 'link' ? (on.map((role) => view.links[role]?.url).find((url): url is string => typeof url === 'string' && !!url) ?? null) : null;
  const people = (view.cloud?.members.length ?? 0) + (view.guests?.length ?? 0);
  return {
    access,
    ...(access === 'link' && on[0] ? { role: on[0] } : access === 'public' ? { role: 'viewer' as const } : {}),
    links: view.links,
    people,
    link,
  };
}

/** Waits up to `ms` for `work`; `undefined` when it has not answered by then (it goes on). */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const message = (error: unknown): string => (error as Error)?.message ?? String(error);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const ACCESS: readonly GeneralAccess[] = ['restricted', 'link', 'public'];

/**
 * The change of a live share's sharing a `shares.settings` asks for, as `link.share` takes it: general access, links,
 * new link tokens, guests, members and settings. Only their shape is checked here; the site checks the rest and its
 * refusals are passed on as it said them.
 */
function liveChangeOf(sharing: Record<string, unknown>): Omit<ShareRequest, 'id'> {
  if (sharing.lan !== undefined) throw new OpenArtifactsError('invalid_argument', 'sharing.lan: an artifact on a site is not shared on this network from there.');
  const roleMap = (value: unknown, field: string, nullable: boolean): Record<string, unknown> => {
    if (!isRecord(value)) throw new OpenArtifactsError('invalid_argument', `sharing.${field}: an object.`);
    for (const [key, role] of Object.entries(value)) {
      const ok = nullable ? role === null || SHARE_ROLES_WIDEST_FIRST.includes(role as ShareRole) : typeof role === 'boolean';
      if (!ok) throw new OpenArtifactsError('invalid_argument', `sharing.${field}.${key}: ${nullable ? 'viewer, commenter, editor or null' : 'true or false'}.`);
    }
    return value;
  };
  const change: Omit<ShareRequest, 'id'> = {};
  if (sharing.access !== undefined) {
    if (!ACCESS.includes(sharing.access as GeneralAccess)) throw new OpenArtifactsError('invalid_argument', 'sharing.access: restricted, link or public.');
    change.access = sharing.access as GeneralAccess;
  }
  if (sharing.links !== undefined) {
    const links = roleMap(sharing.links, 'links', false);
    for (const role of Object.keys(links)) if (!SHARE_ROLES_WIDEST_FIRST.includes(role as ShareRole)) throw new OpenArtifactsError('invalid_argument', `sharing.links.${role}: not a role.`);
    change.links = links as ShareRequest['links'];
  }
  if (sharing.reset !== undefined) {
    if (!Array.isArray(sharing.reset) || !sharing.reset.every((role) => SHARE_ROLES_WIDEST_FIRST.includes(role as ShareRole))) throw new OpenArtifactsError('invalid_argument', 'sharing.reset: a list of roles.');
    change.reset = sharing.reset as ShareRole[];
  }
  if (sharing.guests !== undefined) change.guests = roleMap(sharing.guests, 'guests', true) as ShareRequest['guests'];
  if (sharing.members !== undefined) change.members = roleMap(sharing.members, 'members', true) as ShareRequest['members'];
  if (sharing.settings !== undefined) {
    if (!isRecord(sharing.settings)) throw new OpenArtifactsError('invalid_argument', 'sharing.settings: an object.');
    change.settings = sharing.settings as ShareRequest['settings'];
  }
  if (!Object.keys(change).length) throw new OpenArtifactsError('invalid_argument', 'sharing: nothing to change.');
  return change;
}

/** What an option the site does not offer is answered with. */
function standingRefusal(standing: OptionStanding, what: string, site: string): OpenArtifactsError | null {
  if (standing === 'available') return null;
  const why: Record<Exclude<OptionStanding, 'available'>, string> = {
    upcoming: `${site} does not offer ${what} yet.`,
    upgrade: `${site} offers ${what} on another plan.`,
    other_sync: `${site} offers ${what} only for the other way of sharing.`,
    unavailable: `${site} does not offer ${what}.`,
  };
  return new OpenArtifactsError('unsupported', why[standing], { status: 422 });
}

/** Sharing live on a site whose plan for this account has none: `current.url` is where to upgrade. Nothing was sent. */
function upgradeRequired(site: string, url: string | undefined): OpenArtifactsError {
  return new OpenArtifactsError('upgrade_required', `Live artifacts on ${site} need another plan of your account there.`, {
    status: 403,
    fix: url ? `Upgrade at ${url}, or share it as a snapshot.` : `Change the plan on ${site}, or share it as a snapshot.`,
    current: { url: url ?? null },
  });
}

/**
 * A failure while turning a share into the other way: the error as it was (code, message, fix, status), with the step it
 * stopped at as `current` ({@link ShareConvertFailure}), unless it carries a `current` of its own (`upgrade_required`).
 */
function convertFailure(error: unknown, step: ShareConvertStep, done: ShareConvertStep[]): unknown {
  if (!(error instanceof OpenArtifactsError) || error.current !== undefined) return error;
  return new OpenArtifactsError(error.code, error.message, { ...(error.fix ? { fix: error.fix } : {}), ...(error.status !== undefined ? { status: error.status } : {}), current: { step, done } satisfies ShareConvertFailure });
}

/** The daemon's shares. */
export class Shares {
  private readonly o: SharesOptions;
  /** Snapshots being started, by artifact: the site the first upload goes to (the hub's progress does not say). */
  private readonly starting = new Map<string, string>();
  /** A live share's sharing as its site last answered `link.share`, by artifact. */
  private readonly liveSharing = new Map<string, { view: ShareView; at: number }>();
  /** One `link.share` read at a time per artifact. */
  private readonly liveReads = new Map<string, Promise<ShareView | null>>();

  constructor(options: SharesOptions) {
    this.o = options;
  }

  private get sites(): SiteRegistry {
    return this.o.sites;
  }

  // ---- where an artifact is shared --------------------------------------------------------------------------------

  /** The site id of the artifact's snapshot, or `null`. */
  private snapshotSite(record: ArtifactRecord): string | null {
    return record.share ? this.sites.siteIdOfEndpoint(record.share.endpoint) : null;
  }

  /** The site id of the artifact's live share (the site connected through its remote), or `null`. */
  private liveSite(record: ArtifactRecord): string | null {
    return record.remote ? this.sites.siteIdOfRemote(record.remote.name) : null;
  }

  /** The snapshot was turned into the live artifact on the same site: its link redirects there (`live_url`). */
  private converted(record: ArtifactRecord): boolean {
    return !!record.share?.live_url && !!record.remote && this.snapshotSite(record) === this.liveSite(record);
  }

  /**
   * Where a reader opens the artifact's snapshot, or `null` when it has none: its own link, or, with no page of its own
   * (`visibility: 'folder'`, its own link answers 404), its address inside the first shared folder here that takes it
   * (`null` when none does). Read it before the record is removed: the folders are found through the store.
   */
  snapshotLink(record: ArtifactRecord): string | null {
    if (!record.share) return null;
    if (record.share.visibility !== 'folder') return record.share.url;
    return this.o.memberOf?.(record.id, this.sites.siteIdOfEndpoint(record.share.endpoint))[0]?.url ?? null;
  }

  /** What lists show of the artifact's shares (`ArtifactView.shares`), in the sites' order. No network, no type server. */
  summaries(record: ArtifactRecord): ShareTargetSummary[] {
    const out: ShareTargetSummary[] = [];
    // The network's links carry their tokens: a list never shows them (the Share panel asks `shares`).
    if (this.o.sharedOnLan(record)) out.push({ site: LOCAL_SITE, sync: 'live', url: null, access: 'link', state: 'on' });
    // A snapshot turned into the live artifact is shown once, as the live share.
    if (record.share && !this.converted(record)) {
      const working = this.o.webShare.status(record.id).progress;
      const site = this.sites.siteIdOfEndpoint(record.share.endpoint);
      out.push({
        site,
        sync: 'snapshot',
        url: this.snapshotLink(record),
        access: 'link',
        role: 'viewer',
        state: working && working.phase === 'failed' ? 'failed' : working && working.phase !== 'done' ? 'working' : 'on',
        ...(record.share.visibility === 'folder' ? { visibility: 'folder' as const } : {}),
      });
    }
    if (record.remote) {
      const status = this.o.link.artifactStatus(record.id);
      // Its access as the site last said it (no network here); a list never shows a link's token.
      const kept = this.liveSharing.get(record.id)?.view;
      const known = kept ? liveAccessOf(kept) : null;
      out.push({
        site: this.sites.siteIdOfRemote(record.remote.name),
        sync: 'live',
        url: record.remote.url,
        access: known?.access ?? 'restricted',
        ...(known?.role ? { role: known.role } : {}),
        state: status?.lastError ? 'failed' : 'on',
      });
    }
    const order = this.sites.orderOf();
    const rank = (site: string): number => {
      const at = order.indexOf(site);
      return at < 0 ? order.length : at;
    };
    return out.sort((a, b) => rank(a.site) - rank(b.site));
  }

  /** Whether the artifact is shared anywhere (the list's sharing filter). */
  sharedAnywhere(record: ArtifactRecord): boolean {
    return this.o.sharedOnLan(record) || !!record.share || !!record.remote;
  }

  // ---- the Share panel --------------------------------------------------------------------------------------------

  /** A site that is not on the list any more (a share left at an address since changed). */
  private strayView(id: string): SiteView {
    let host = id;
    try {
      host = new URL(id).host;
    } catch {
      /* not an address */
    }
    return { id, name: host, url: id.startsWith('http') ? id : null, builtin: false, isDefault: false, enabled: false, account: null, state: 'offline', caps: {}, signedIn: [], shared: 0 };
  }

  /** The ways the artifact could be shared on a site now, and why none when there are none. */
  private offersOf(record: ArtifactRecord, entry: SiteEntry, enabled: boolean): { offers: SyncMode[]; refusal?: { code: string; message: string } } {
    if (entry.id === LOCAL_SITE) {
      const why = this.o.localRefusal(record);
      return why ? { offers: [], refusal: { code: 'unsupported', message: why } } : { offers: ['live'] };
    }
    if (!enabled) return { offers: [], refusal: { code: WEB_SHARE_DISABLED, message: 'Sharing to the web is turned off on this computer.' } };
    const caps = this.sites.caps(entry);
    const offers = syncModesOf(caps).filter((mode) => {
      if (mode === 'live') return !!entry.remote && (!record.remote || record.remote.name === entry.remote);
      const at = this.snapshotSite(record);
      return !at || at === entry.id;
    });
    if (offers.length) return { offers };
    const elsewhere = record.remote && caps.live ? `It is shared live on ${record.remote.name} already.` : record.share && caps.snapshot ? `Its snapshot is on ${this.snapshotSite(record)} already.` : null;
    if (elsewhere) return { offers: [], refusal: { code: 'conflict', message: elsewhere } };
    if (caps.live && !entry.remote) return { offers: [], refusal: { code: 'unauthorized', message: `Sign this computer in to ${entry.id} first.` } };
    return { offers: [], refusal: { code: 'unsupported', message: `${entry.id} offers nothing Open Artifacts can share to.` } };
  }

  private localTarget(view: ShareView): ShareTarget | null {
    if (!view.lan) return null;
    const on = SHARE_ROLES_WIDEST_FIRST.filter((role) => view.links[role]?.on);
    const first = on.map((role) => view.links[role]?.url).find((url): url is string => typeof url === 'string' && !!url) ?? null;
    return {
      site: LOCAL_SITE,
      sync: 'live',
      url: first,
      access: on.length ? 'link' : 'restricted',
      ...(on[0] ? { role: on[0] } : {}),
      links: view.links,
      ...(view.guests ? { people: view.guests.length } : {}),
      state: 'on',
    };
  }

  private snapshotTarget(siteId: string, status: WebShareStatusView): ShareTarget | null {
    const share = status.share;
    const progress = status.progress;
    if (!share) {
      // A first upload under way (or failed) to this site.
      if (!progress || progress.kind !== 'start' || this.starting.get(status.id) !== siteId || progress.phase === 'done') return null;
      return {
        site: siteId,
        sync: 'snapshot',
        url: null,
        access: 'link',
        role: 'viewer',
        state: progress.phase === 'failed' ? 'failed' : 'working',
        ...(progress.phase === 'failed' && progress.error ? { error: { code: progress.code ?? 'error', message: progress.error } } : {}),
      };
    }
    const failed = progress?.phase === 'failed' ? progress : null;
    const autoFailed = status.auto.last_error ? { code: status.auto.code ?? 'error', message: status.auto.last_error } : null;
    const inFolders = this.o.memberOf?.(status.id, siteId) ?? [];
    const record = this.o.store.get(status.id);
    const folders = record ? (this.o.foldersOf?.(record, siteId) ?? []) : [];
    const folderOnly = share.visibility === 'folder';
    return {
      site: siteId,
      sync: 'snapshot',
      // No page of its own: its address inside the first shared folder that takes it (its own link answers 404).
      url: folderOnly ? (inFolders[0]?.url ?? null) : share.url,
      ...(folders.length ? { folders } : {}),
      ...(folderOnly ? { visibility: 'folder' as const } : {}),
      access: 'link',
      role: 'viewer',
      updated_at: share.updated_at,
      behind: status.behind,
      auto: share.auto,
      allow_copy: share.allow_copy,
      state: failed ? 'failed' : progress && progress.phase !== 'done' ? 'working' : 'on',
      ...(failed?.error ? { error: { code: failed.code ?? 'error', message: failed.error } } : autoFailed ? { error: autoFailed } : {}),
    };
  }

  private liveTarget(record: ArtifactRecord, sharing: ShareView | null = null, siteName?: string): { target: ShareTarget; detail: NonNullable<ShareSiteView['live']> } | null {
    if (!record.remote) return null;
    const status = this.o.link.artifactStatus(record.id);
    const data = record.type === DATA_TYPE ? this.o.dataStatus(record.id) : null;
    const autoPending = this.o.link.autoPending(record);
    // Its access as the site says it, where this computer may read it; else as a new publish starts there: restricted.
    const known = sharing ? liveAccessOf(sharing) : null;
    const site = this.sites.siteIdOfRemote(record.remote.name);
    const entry = this.sites.get(site);
    const caps = entry ? this.sites.caps(entry) : {};
    const locked = this.lockedOf(record, site, caps, siteName ?? site);
    const folders = this.o.foldersOf?.(record, site) ?? [];
    return {
      target: {
        site,
        sync: 'live',
        url: known?.link ?? record.remote.url,
        ...(folders.length ? { folders } : {}),
        access: known?.access ?? 'restricted',
        ...(known?.role ? { role: known.role } : {}),
        ...(known ? { links: known.links, people: known.people } : {}),
        ...(caps.live ? { guests: caps.live.guests !== false } : {}),
        ...(this.converted(record) ? { redirectedFrom: record.share!.url } : {}),
        ...(locked ? { locked } : {}),
        synced_at: record.remote.syncedAt,
        pending: status?.pending.length ?? 0,
        state: status?.lastError ? 'failed' : 'on',
        ...(status?.lastError ? { error: { code: status.code ?? 'error', message: status.lastError } } : {}),
      },
      detail: {
        view_url: record.remote.url,
        syncedAt: record.remote.syncedAt,
        lastSyncAt: status?.lastSyncAt ?? null,
        pending: status?.pending ?? [],
        lastError: status?.lastError ?? null,
        code: status?.code ?? null,
        dataPublish: data ? data.publish : null,
        ...(autoPending ? { autoPending: true } : {}),
      },
    };
  }

  /**
   * A live share on a site whose plan for this account no longer has live artifacts (`SiteCaps.upgrade`): the site keeps
   * it read-only. Nothing changes by itself; the person upgrades, or turns it back into a snapshot where the site takes
   * them.
   */
  private lockedOf(record: ArtifactRecord, site: string, caps: ReturnType<SiteRegistry['caps']>, name: string): ShareTarget['locked'] | null {
    if (syncStanding(caps, 'live') !== 'upgrade') return null;
    const url = caps.upgrade?.url;
    const snapshot = !!caps.snapshot;
    return {
      code: 'upgrade_required',
      // What the person reads: the site's name (the command in `fix` takes its id).
      message: `${name} keeps it read-only: this account's plan there no longer has live artifacts.`,
      fix: snapshot ? `Turn it back into a snapshot: open-artifacts share ${record.id} --site ${site} --sync snapshot${url ? `, or upgrade at ${url}` : ''}.` : url ? `Upgrade at ${url}.` : `Change the plan on ${site}.`,
      ...(url ? { url } : {}),
      snapshot,
    };
  }

  /**
   * Where a live share's access is changed ({@link ShareSiteView.manage}), from the site's `hello` (read when none is
   * kept, waiting {@link LIVE_WAIT_MS} at most); `null` when the site has not said.
   */
  private async liveManage(record: ArtifactRecord): Promise<ShareSiteView['manage'] | null> {
    const name = record.remote?.name;
    if (!name || !this.o.link.remotes.get(name)) return null;
    let access = this.o.link.shareAccess(name);
    if (!access && this.o.link.remotes.get(name)?.refreshToken) {
      const wait = this.o.liveWaitMs ?? LIVE_WAIT_MS;
      const reading = Promise.resolve()
        .then(() => this.o.link.hello(name, 5 * 60_000, Math.max(wait, 5_000)))
        .catch(() => null);
      await within(reading, wait);
      access = this.o.link.shareAccess(name);
    }
    if (!access) return null;
    if (!access.offered) return 'site';
    // Signed out: signing in again asks for every scope the site offers.
    return access.scoped && this.o.link.remotes.get(name)?.refreshToken ? 'here' : 'reconnect';
  }

  /**
   * A live share's sharing as its site says it (`link.share`), kept {@link LIVE_SHARING_MS}; one read at a time. `null`
   * when the site refused or failed (said in the log); a refusal for a missing scope forgets the site's `hello`.
   */
  private liveSharingOf(record: ArtifactRecord, maxAgeMs = this.o.liveSharingMs ?? LIVE_SHARING_MS): Promise<ShareView | null> {
    const kept = this.liveSharing.get(record.id);
    if (kept && Date.now() - kept.at <= maxAgeMs) return Promise.resolve(kept.view);
    let reading = this.liveReads.get(record.id);
    if (!reading) {
      reading = (async () => {
        try {
          const view = await this.o.link.shareView(record, 10_000);
          this.liveSharing.set(record.id, { view, at: Date.now() });
          return view;
        } catch (error) {
          if ((error as OpenArtifactsError).code === 'scope_missing' && record.remote) this.o.link.forgetHello(record.remote.name);
          this.o.log(`shares: could not read the sharing of ${record.id} on ${record.remote?.name ?? 'its site'}: ${message(error)}`);
          return null;
        }
      })().finally(() => this.liveReads.delete(record.id));
      this.liveReads.set(record.id, reading);
    }
    return reading;
  }

  /** A live share's card on its site: where its access is changed, and (`here`) that access, without waiting long for the site. */
  private async liveCard(record: ArtifactRecord, card: ShareSiteView): Promise<void> {
    const manage = await this.liveManage(record);
    let sharing: ShareView | null = null;
    if (manage === 'here') {
      sharing = (await within(this.liveSharingOf(record), this.o.liveWaitMs ?? LIVE_WAIT_MS)) ?? null;
    }
    const live = this.liveTarget(record, sharing, card.site.name);
    if (!live) return;
    card.live = live.detail;
    // A site with both: the live share is the one its card shows.
    card.target = live.target;
    if (manage) card.manage = manage;
    if (sharing) card.sharing = sharing;
  }

  /**
   * Refuses a change of a live share's access from here unless the site lets this computer make it: the site has
   * `link.share` and this computer's token the `share` scope.
   */
  private async requireLiveManage(record: ArtifactRecord, entry: SiteEntry, what: string): Promise<void> {
    const name = record.remote?.name ?? entry.remote;
    if (!name) throw new OpenArtifactsError('unsupported', `${what} is set on ${entry.id}.`, { status: 422 });
    await Promise.resolve()
      .then(() => this.o.link.hello(name, 60_000, 5_000))
      .catch(() => null);
    const access = this.o.link.shareAccess(name);
    if (!access?.offered) {
      throw new OpenArtifactsError('unsupported', `${entry.id} does not let this computer change who may open an artifact: ${what} is set on the site.`, { status: 422, fix: 'Open it on the site and change its sharing there.' });
    }
    if (!access.scoped || !this.o.link.remotes.get(name)?.refreshToken) {
      throw new OpenArtifactsError('scope_missing', `This computer was connected to ${entry.id} before it could change sharing from here: connect it again to allow that.`, {
        status: 403,
        fix: `open-artifacts site login ${entry.id} (the person approves again), or change it on the site.`,
      });
    }
  }

  /** Changes a live share's access on its site; the site's refusals as it said them. */
  private async changeLive(record: ArtifactRecord, change: Omit<ShareRequest, 'id'>): Promise<ShareView> {
    try {
      const view = await this.o.link.changeShare(record, change);
      this.liveSharing.set(record.id, { view, at: Date.now() });
      return view;
    } catch (error) {
      if ((error as OpenArtifactsError).code === 'scope_missing' && record.remote) this.o.link.forgetHello(record.remote.name);
      this.liveSharing.delete(record.id);
      throw error;
    }
  }

  /** `GET shares?id=`: one entry per site that is on, and the shares left on sites that are off. */
  async view(rawId: unknown): Promise<SharesView> {
    const record = this.o.store.require(rawId);
    const sites = await this.sites.list();
    const enabled = sites.enabled;
    const entries = new Map(this.sites.entries().map((entry) => [entry.id, entry]));
    const status = this.o.webShare.status(record.id);
    const snapshotAt = this.snapshotSite(record) ?? (this.starting.has(record.id) ? this.starting.get(record.id)! : null);
    const liveAt = this.liveSite(record);
    const out: SharesView = { id: record.id, enabled, sites: [], lingering: [] };
    const seen = new Set<string>();
    for (const site of sites.sites) {
      const entry = entries.get(site.id);
      if (!entry) continue;
      seen.add(site.id);
      const card: ShareSiteView = { site, target: null, offers: [] };
      if (site.id === LOCAL_SITE) {
        const why = this.o.localRefusal(record);
        if (why) card.refusal = { code: 'unsupported', message: why };
        else {
          try {
            const local = await (await this.o.local(record)).view();
            card.local = local;
            card.target = this.localTarget(local);
          } catch (error) {
            card.refusal = { code: (error as OpenArtifactsError).code ?? 'error', message: message(error) };
          }
          if (!card.refusal) card.offers = ['live'];
        }
        out.sites.push(card);
        continue;
      }
      if (snapshotAt === site.id) {
        card.snapshot = status;
        card.target = this.snapshotTarget(site.id, status);
      }
      if (liveAt === site.id) await this.liveCard(record, card);
      if (!site.enabled) {
        if (card.target) out.lingering.push(card);
        continue;
      }
      const offered = this.offersOf(record, entry, enabled);
      card.offers = offered.offers;
      if (offered.refusal && !card.target) card.refusal = offered.refusal;
      out.sites.push(card);
    }
    // Shares on an address no site has any more: kept in view, so they can be stopped.
    for (const [at, sync] of [
      [snapshotAt, 'snapshot'],
      [liveAt, 'live'],
    ] as const) {
      if (!at || seen.has(at)) continue;
      const card: ShareSiteView = { site: this.strayView(at), target: null, offers: [] };
      if (sync === 'snapshot') {
        card.snapshot = status;
        card.target = this.snapshotTarget(at, status);
      } else {
        await this.liveCard(record, card);
      }
      if (card.target) out.lingering.push(card);
    }
    // Shared by itself soon, or its last try failed: said on the card of the site it goes to (the default site, when
    // none is connected to take it).
    const auto = this.o.link.autoState(record);
    if (auto) {
      const goesTo = auto.remote ? this.sites.siteIdOfRemote(auto.remote) : this.sites.defaultId();
      const card = goesTo ? out.sites.find((c) => c.site.id === goesTo) : undefined;
      if (card) card.autoShare = auto.lastError ? { state: 'failed', message: auto.lastError, ...(auto.code ? { code: auto.code } : {}) } : { state: 'pending' };
    }
    const ended = this.o.webShare.endedOn(record.id);
    if (ended) out.ended = { [this.sites.siteIdOfEndpoint(ended.endpoint)]: ended.ended } as Record<string, WebShareEnded>;
    return out;
  }

  // ---- the routes ---------------------------------------------------------------------------------------------------

  /** The site a route names (unset: the default site), refused when unknown, and when off unless `evenOff`. */
  private site(raw: unknown, evenOff = false): SiteEntry {
    if (raw === undefined || raw === null || raw === '') {
      const id = this.sites.defaultId();
      if (!id) {
        throw new OpenArtifactsError('invalid_argument', 'No site to share to: name one.', { fix: 'open-artifacts site list shows the sites; pass --site <name>.' });
      }
      raw = id;
    }
    const entry = this.sites.require(raw);
    if (!evenOff) {
      const off = this.sites.disabled(entry);
      if (off) throw off;
    }
    return entry;
  }

  /** Sharing to the web is turned off (`sharing.enabled: false`). */
  private requireEnabled(entry: SiteEntry): void {
    if (entry.id === LOCAL_SITE || this.sites.sharing().enabled) return;
    throw new OpenArtifactsError(WEB_SHARE_DISABLED, 'Sharing to the web is turned off on this computer (sharing.enabled is false).', {
      status: 403,
      fix: 'The person turns it on in the settings (Sharing), or runs open-artifacts config set sharing.enabled true.',
    });
  }

  /** How the artifact is shared on the site now: `live` before `snapshot` (a site can have it both ways only if it was so before). */
  private sharedAs(record: ArtifactRecord, entry: SiteEntry): SyncMode | null {
    if (entry.id === LOCAL_SITE) return this.o.sharedOnLan(record) ? 'live' : null;
    if (entry.remote && record.remote?.name === entry.remote) return 'live';
    if (this.snapshotSite(record) === entry.id) return 'snapshot';
    return null;
  }

  private notShared(record: ArtifactRecord, entry: SiteEntry): OpenArtifactsError {
    return new OpenArtifactsError('not_found', `${artifactUrl(record.id)} is not shared on ${entry.id}.`, { status: 404, fix: `open-artifacts share ${record.id} --status shows where it is shared.` });
  }

  /** `GET shares.facts?id=&site=[&sync=]`. */
  async facts(rawId: unknown, rawSite: unknown, rawSync: unknown): Promise<ShareFacts> {
    const record = this.o.store.require(rawId);
    const entry = this.site(rawSite);
    if (entry.id === LOCAL_SITE) throw new OpenArtifactsError('invalid_argument', 'Sharing on this network needs no confirmation: nothing leaves this computer.');
    const sync = this.syncFor(record, entry, rawSync);
    const convert = this.convertFacts(record, entry, sync);
    if (sync === 'snapshot') return { id: record.id, site: entry.id, sync, snapshot: await this.o.webShare.facts(record.id, entry.url), ...(convert ? { convert } : {}) };
    const remote = entry.remote ? this.o.link.remotes.get(entry.remote) : null;
    const signedIn = !!remote?.refreshToken;
    const data = record.type === DATA_TYPE ? this.o.dataStatus(record.id) : null;
    const user = signedIn && remote?.user ? remote.user : null;
    const caps = this.sites.caps(entry);
    return {
      id: record.id,
      site: entry.id,
      sync,
      live: {
        host: entry.liveUrl ?? entry.url!,
        signedIn,
        user: user ? { name: user.name || user.id, ...(typeof (user as { email?: unknown }).email === 'string' ? { email: (user as { email: string }).email } : {}) } : null,
        asksForData: !!data?.live && !data.publish,
        // Whether the site has the type already is known only when it is sent: a custom type may need to go too.
        sendsType: this.o.customType(record),
        ...(caps.live ? { guests: caps.live.guests !== false } : {}),
      },
      ...(convert ? { convert } : {}),
    };
  }

  /** Which way a `shares.start` with `sync` turns the artifact's share on the site, or `null` when it starts one. */
  private conversion(record: ArtifactRecord, entry: SiteEntry, sync: SyncMode): 'toLive' | 'toSnapshot' | null {
    if (entry.id === LOCAL_SITE) return null;
    const live = !!entry.remote && record.remote?.name === entry.remote;
    const snapshot = !!record.share && this.snapshotSite(record) === entry.id;
    // A snapshot whose link does not redirect yet (also one whose service could not be told before: told again).
    if (sync === 'live' && snapshot && !record.share!.live_url) return 'toLive';
    if (sync === 'snapshot' && live) return 'toSnapshot';
    return null;
  }

  /** What the confirmation before turning the share into the other way says. */
  private convertFacts(record: ArtifactRecord, entry: SiteEntry, sync: SyncMode): ShareConvertFacts | null {
    const way = this.conversion(record, entry, sync);
    if (way === 'toLive') {
      const guests = this.sites.caps(entry).live?.guests;
      return {
        from: 'snapshot',
        to: 'live',
        url: record.share!.url,
        ...(guests === false ? { guests: false } : {}),
        steps: [
          `The artifact is published to ${entry.id} through Link: the site's copy becomes the original, and this folder a working copy that syncs with it.`,
          `The snapshot link ${record.share!.url} redirects to the live artifact; its automatic updates stop.`,
          guests === false ? 'Only people signed in to the site can open it with the link.' : 'People with the link open the live artifact.',
        ],
      };
    }
    if (way === 'toSnapshot') {
      const snapshot = record.share && this.snapshotSite(record) === entry.id ? record.share : null;
      return {
        from: 'live',
        to: 'snapshot',
        url: snapshot?.url ?? record.remote!.url,
        steps: [
          `The latest is brought from ${entry.id} first.`,
          snapshot ? `It is sent as a new revision of the snapshot at ${snapshot.url}.` : `It is shared as a snapshot on ${entry.id} (a new link).`,
          ...(snapshot?.live_url ? ['The snapshot link stops redirecting to the live artifact.'] : []),
          `The live artifact is taken off ${entry.id}: its comments there and the people it was shared with go with it.`,
        ],
      };
    }
    return null;
  }

  /** The way to share the artifact on the site: the one asked for (checked), else the first the site offers. */
  private syncFor(record: ArtifactRecord, entry: SiteEntry, raw: unknown): SyncMode {
    if (raw !== undefined && raw !== null && raw !== '' && raw !== 'snapshot' && raw !== 'live') throw new OpenArtifactsError('invalid_argument', 'sync: snapshot or live.');
    const asked = raw === 'snapshot' || raw === 'live' ? raw : null;
    if (entry.id === LOCAL_SITE) {
      if (asked === 'snapshot') throw new OpenArtifactsError('unsupported', 'This network shares the artifact live from this computer: there is no snapshot.', { status: 422 });
      return 'live';
    }
    const caps = this.sites.caps(entry);
    const offered = syncModesOf(caps);
    if (asked === 'live' && syncStanding(caps, 'live') === 'upgrade') throw upgradeRequired(entry.id, caps.upgrade?.url);
    if (asked) {
      if (asked === 'live' && !entry.remote && !caps.live) throw new OpenArtifactsError('unsupported', `${entry.id} does not offer live artifacts.`, { status: 422 });
      if (asked === 'snapshot' && !caps.snapshot) throw new OpenArtifactsError('unsupported', `${entry.id} does not take snapshots.`, { status: 422 });
      return asked;
    }
    const shared = this.sharedAs(record, entry);
    if (shared) return shared;
    const usable = offered.filter((mode) => mode === 'snapshot' || entry.remote);
    if (usable[0]) return usable[0];
    if (caps.live) {
      throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
    }
    throw new OpenArtifactsError('unsupported', `${entry.id} offers nothing Open Artifacts can share to.`, { status: 422 });
  }

  /** `POST shares.start`. */
  async start(body: Partial<ShareStartRequest> & { url?: unknown }): Promise<{ view: SharesView; site: string; sync: SyncMode; converted?: true }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.site(body.site);
    this.requireEnabled(entry);
    const sync = this.syncFor(record, entry, body.sync);
    const access = body.access === undefined || body.access === null ? undefined : body.access;
    if (access !== undefined && !ACCESS.includes(access)) throw new OpenArtifactsError('invalid_argument', 'access: restricted, link or public.');
    const role = body.role === undefined || body.role === null ? undefined : body.role;
    if (role !== undefined && !SHARE_ROLES_WIDEST_FIRST.includes(role)) throw new OpenArtifactsError('invalid_argument', 'role: viewer, commenter or editor.');
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const allowCopy = bool(body.allow_copy, 'allow_copy');
    const data = bool(body.data, 'data');
    const withType = bool(body.withType, 'withType');
    const way = this.conversion(record, entry, sync);
    if (way === 'toSnapshot') {
      if (access !== undefined || role !== undefined) throw new OpenArtifactsError('invalid_argument', 'A snapshot is shared by its link: access and role are not set when a live artifact turns back into one.');
      await this.toSnapshot(record, entry, { ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}), ...(typeof body.title === 'string' ? { title: body.title } : {}) });
      return { view: await this.view(record.id), site: entry.id, sync, converted: true };
    }
    let warnings: Array<{ code: ShareWarningCode; message: string }> = [];
    if (entry.id === LOCAL_SITE) {
      if (access && access !== 'link') {
        throw new OpenArtifactsError('unsupported', 'On this network an artifact is shared by its links: access is link.', { status: 422 });
      }
      const local = await this.o.local(record);
      await local.update({ lan: true, links: { [role ?? 'viewer']: true } as Partial<Record<ShareRole, boolean>> });
      this.o.changed(record.id);
    } else if (sync === 'snapshot') {
      const at = this.snapshotSite(record);
      if (at && at !== entry.id) {
        throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} has its snapshot on ${at} already: an artifact has one snapshot on the web.`, {
          status: 409,
          fix: `Stop it there first (open-artifacts share ${record.id} --stop --site ${at}).`,
        });
      }
      if (at === entry.id) throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} is shared on ${entry.id} already.`, { status: 409, fix: `Update it: open-artifacts share ${record.id} --update --site ${entry.id}.` });
      const caps = this.sites.caps(entry);
      const refused = standingRefusal(accessStanding(caps, 'snapshot', access ?? 'link'), `${access ?? 'link'} access`, entry.id) ?? standingRefusal(roleStanding(caps, 'snapshot', role ?? 'viewer'), `the ${role ?? 'viewer'} role`, entry.id);
      if (refused) throw refused;
      this.starting.set(record.id, entry.id);
      try {
        await this.o.webShare.share(record.id, { endpoint: entry.url!, ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}), ...(typeof body.title === 'string' ? { title: body.title } : {}) });
      } finally {
        if (this.o.store.get(record.id)?.share) this.starting.delete(record.id);
      }
    } else {
      if (!entry.remote) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
      if (record.remote && record.remote.name !== entry.remote) {
        throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} is shared live on ${record.remote.name} already: an artifact is live on one site.`, {
          status: 409,
          fix: `Stop it there first (open-artifacts share ${record.id} --stop --site ${record.remote.name}).`,
        });
      }
      // General access and roles on a live site: set from here only where the site lets this computer (checked before publishing).
      if (access !== undefined || role !== undefined) {
        try {
          await this.requireLiveManage(record, entry, 'Who may open it');
        } catch (error) {
          const refusal = error as OpenArtifactsError;
          throw new OpenArtifactsError(refusal.code, `${refusal.message} Share it without access and role, then change them${refusal.code === 'scope_missing' ? ' after connecting again' : ' on the site'}.`, {
            status: refusal.status ?? 422,
            ...(refusal.fix ? { fix: refusal.fix } : {}),
          });
        }
      }
      let next: ArtifactRecord;
      try {
        next = await this.o.link.publish(record, entry.remote, { withType: withType === true });
      } catch (error) {
        throw way === 'toLive' ? convertFailure(error, 'publish', []) : error;
      }
      if (way === 'toLive') warnings = await this.redirectSnapshot(next, entry);
      if (next.type === DATA_TYPE && data === true && next.dataPublish !== true) await this.o.confirmData(next.id, true).catch(() => undefined);
      if (access !== undefined || role !== undefined) {
        const giving = access ?? 'link';
        await this.changeLive(next, giving === 'link' ? { access: 'link', links: { [role ?? 'viewer']: true } as Partial<Record<ShareRole, boolean>> } : { access: giving });
        this.o.changed(record.id);
      }
    }
    const view = await this.view(record.id);
    if (warnings.length) {
      view.warnings = warnings.map((w) => w.message);
      view.warningDetails = warnings;
    }
    return { view, site: entry.id, sync, ...(way ? { converted: true as const } : {}) };
  }

  /**
   * After a snapshot was published live on its site: has the service redirect the snapshot's link there. What fails is
   * said, not thrown: the live share stands, and the snapshot link stays as it was (the same command tells it again).
   */
  private async redirectSnapshot(record: ArtifactRecord, entry: SiteEntry): Promise<Array<{ code: ShareWarningCode; message: string }>> {
    const share = record.share;
    const live = record.remote?.url;
    if (!share || !live) return [];
    try {
      await this.o.webShare.setLiveUrl(record.id, live);
      this.o.changed(record.id);
      return [];
    } catch (error) {
      this.o.log(`shares: could not have ${share.url} redirect to ${live}: ${message(error)}`);
      if ((error as OpenArtifactsError).code === 'unsupported') {
        return [
          {
            code: 'redirect_unsupported',
            message: `${entry.id}'s share service is older than redirecting a snapshot link: the live artifact is at ${live}, and ${share.url} still shows the snapshot (stop it when you no longer want it).`,
          },
        ];
      }
      return [
        {
          code: 'redirect_failed',
          message: `The snapshot link ${share.url} could not be pointed at the live artifact (${message(error)}): the live artifact is at ${live}. Run the same command again to try once more.`,
        },
      ];
    }
  }

  /**
   * Turns a live artifact back into a snapshot on its site, in order: brings the latest from the site, sends it as a
   * new revision of the snapshot (or shares it as one), ends the snapshot link's redirect, then takes the live artifact
   * off. Stops at the first failure and says what was done: the snapshot link never redirects to an artifact that is gone.
   */
  private async toSnapshot(record: ArtifactRecord, entry: SiteEntry, options: { allow_copy?: boolean; title?: string }): Promise<void> {
    const at = this.snapshotSite(record);
    if (record.share && at !== entry.id) {
      throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} has its snapshot on ${at} already: an artifact has one snapshot on the web.`, {
        status: 409,
        fix: `Stop it there first (open-artifacts share ${record.id} --stop --site ${at}).`,
      });
    }
    const redirecting = !!record.share?.live_url;
    const done: string[] = [];
    const steps: ShareConvertStep[] = [];
    const fail = (at: ShareConvertStep, step: string, error: unknown): OpenArtifactsError => {
      const e = error as OpenArtifactsError;
      const so = done.length ? ` Done: ${done.join('; ')}.` : ' Nothing was changed.';
      return new OpenArtifactsError(e?.code ?? 'error', `Could not ${step}: ${message(error)}.${so} It is still live on ${entry.id}.`, {
        status: e?.status ?? 502,
        fix: `Run the same command again once that is fixed: open-artifacts share ${record.id} --site ${entry.id} --sync snapshot.`,
        current: { step: at, done: [...steps] } satisfies ShareConvertFailure,
      });
    };
    await this.o.link.syncNow(record.id, true);
    const synced = this.o.link.artifactStatus(record.id);
    if (synced?.lastError) throw fail('pull', `bring the latest from ${entry.id}`, new OpenArtifactsError(synced.code ?? 'connect_failed', synced.lastError));
    done.push(`the latest was brought from ${entry.id}`);
    steps.push('pull');
    try {
      if (record.share) await this.o.webShare.update(record.id);
      else {
        this.starting.set(record.id, entry.id);
        try {
          await this.o.webShare.share(record.id, { endpoint: entry.url!, ...options });
        } finally {
          this.starting.delete(record.id);
        }
      }
    } catch (error) {
      throw fail('send', record.share ? 'send a new revision of the snapshot' : `share it as a snapshot on ${entry.id}`, error);
    }
    done.push(record.share ? 'a new revision of the snapshot was sent' : `it was shared as a snapshot at ${this.o.store.get(record.id)?.share?.url}`);
    steps.push('send');
    if (redirecting || this.o.store.get(record.id)?.share?.live_url) {
      try {
        await this.o.webShare.setLiveUrl(record.id, null);
      } catch (error) {
        throw fail('unredirect', 'stop the snapshot link redirecting to the live artifact', error);
      }
      done.push('the snapshot link no longer redirects');
      steps.push('unredirect');
    }
    try {
      await this.o.link.unpublish(this.o.store.require(record.id));
    } catch (error) {
      throw fail('unpublish', `take the live artifact off ${entry.id}`, error);
    }
    this.liveSharing.delete(record.id);
    this.o.changed(record.id);
  }

  /** `POST shares.update`: a new revision (`snapshot`) or a sync now (`live`). */
  async update(body: { id?: unknown; url?: unknown; site?: unknown }): Promise<{ view: SharesView; site: string; sync: SyncMode }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.site(body.site ?? this.onlyWebSite(record));
    this.requireEnabled(entry);
    const sync = this.sharedAs(record, entry);
    if (!sync) throw this.notShared(record, entry);
    if (entry.id !== LOCAL_SITE) {
      if (sync === 'snapshot') await this.o.webShare.update(record.id);
      else await this.o.link.syncNow(record.id, true);
    }
    return { view: await this.view(record.id), site: entry.id, sync };
  }

  /** `POST shares.settings`. */
  async settings(body: Partial<ShareSettingsRequest> & { url?: unknown }): Promise<{ view: SharesView; site: string; said: string[] }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.site(body.site);
    const sync = this.sharedAs(record, entry);
    const said: string[] = [];
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const auto = bool(body.auto, 'auto');
    const allowCopy = bool(body.allow_copy, 'allow_copy');
    const data = bool(body.data, 'data');
    const title = typeof body.title === 'string' ? body.title : undefined;
    const sharing = isRecord(body.sharing) ? body.sharing : undefined;
    const visibility = body.visibility === undefined || body.visibility === null ? undefined : body.visibility;
    if (visibility !== undefined && visibility !== 'link' && visibility !== 'folder') throw new OpenArtifactsError('invalid_argument', 'visibility: link or folder.');
    if (visibility !== undefined && (entry.id === LOCAL_SITE || sync !== 'snapshot')) {
      throw new OpenArtifactsError('unsupported', 'Only a snapshot in a shared folder has a visibility to change.', { status: 422 });
    }
    if (entry.id === LOCAL_SITE) {
      if (auto !== undefined || allowCopy !== undefined || title !== undefined || data !== undefined) throw new OpenArtifactsError('invalid_argument', 'On this network only its links, guests and access change.');
      if (sharing) {
        const change: Omit<ShareRequest, 'id'> = {
          ...(typeof sharing.lan === 'boolean' ? { lan: sharing.lan } : {}),
          ...(isRecord(sharing.links) ? { links: sharing.links as ShareRequest['links'] } : {}),
          ...(Array.isArray(sharing.reset) ? { reset: sharing.reset as ShareRole[] } : {}),
          ...(isRecord(sharing.guests) ? { guests: sharing.guests as ShareRequest['guests'] } : {}),
        };
        await (await this.o.local(record)).update(change);
        this.o.changed(record.id);
        said.push('its sharing on this network');
      }
      return { view: await this.view(record.id), site: entry.id, said };
    }
    this.requireEnabled(entry);
    if (!sync) throw this.notShared(record, entry);
    if (sync === 'snapshot') {
      if (data !== undefined || sharing) throw new OpenArtifactsError('unsupported', `A snapshot on ${entry.id} is shared by its link: only automatic updates, copying and its title change.`, { status: 422 });
      if (visibility !== undefined && (record.share?.visibility ?? 'link') !== visibility) {
        if (visibility === 'folder' && !(this.o.memberOf?.(record.id, entry.id).length ?? 0)) {
          throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} is in no folder shared on ${entry.id}: to take its link away, stop sharing it.`, {
            fix: `open-artifacts share ${record.id} --stop --site ${entry.id}`,
          });
        }
        said.push(visibility === 'link' ? 'a link of its own' : 'no link of its own (it stays in its shared folders)');
      }
      await this.o.webShare.settings(record.id, {
        ...(auto !== undefined ? { auto } : {}),
        ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(visibility !== undefined && (record.share?.visibility ?? 'link') !== visibility ? { visibility } : {}),
      });
      if (auto !== undefined) said.push(`automatic updates ${auto ? 'on' : 'off'}`);
      if (allowCopy !== undefined) said.push(`copying ${allowCopy ? 'allowed' : 'not allowed'}`);
      if (title !== undefined) said.push('a new title');
    } else {
      if (auto !== undefined || allowCopy !== undefined || title !== undefined) throw new OpenArtifactsError('unsupported', `A live artifact on ${entry.id} follows this computer's copy: there are no automatic updates, copying or title to set.`, { status: 422 });
      if (sharing) {
        await this.requireLiveManage(record, entry, 'Who may open it');
        const change = liveChangeOf(sharing);
        await this.changeLive(record, change);
        this.o.changed(record.id);
        said.push(`its sharing on ${entry.id}`);
      }
      if (data !== undefined) {
        if (record.type !== DATA_TYPE) throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} is not a Data dashboard.`);
        if (data !== (record.dataPublish === true)) said.push(data ? 'its data published' : 'its data no longer published');
        await this.o.confirmData(record.id, data);
      }
    }
    return { view: await this.view(record.id), site: entry.id, said };
  }

  /**
   * `POST shares.stop` (a site that is turned off too). An artifact that folders shared on the site take: everything
   * stops (its own link, and its place in those folders' shares, which leave it out from then on), or with
   * `keepInFolders` only its own link goes (a snapshot: it stays in the shared folders, reached through them only).
   */
  async stop(body: { id?: unknown; url?: unknown; site?: unknown; keepInFolders?: unknown }): Promise<{ view: SharesView; site: string; sync: SyncMode }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.stopSite(record, body.site);
    if (body.keepInFolders !== undefined && body.keepInFolders !== null && typeof body.keepInFolders !== 'boolean') {
      throw new OpenArtifactsError('invalid_argument', 'keepInFolders: true or false.');
    }
    if (body.keepInFolders === true) {
      if (!record.share || this.snapshotSite(record) !== entry.id) throw this.notShared(record, entry);
      if (record.share.visibility === 'folder') {
        throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} has no link of its own on ${entry.id}: it is reached only through the shared folders it is in.`, {
          fix: `Take it out of them, or stop it altogether: open-artifacts share ${record.id} --stop --site ${entry.id}.`,
        });
      }
      if (!(this.o.memberOf?.(record.id, entry.id).length ?? 0)) {
        throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} is in no folder shared on ${entry.id}: there is nothing to keep it in.`);
      }
      await this.o.webShare.settings(record.id, { visibility: 'folder' });
      this.o.changed(record.id);
      return { view: await this.view(record.id), site: entry.id, sync: 'snapshot' };
    }
    const sync = this.stopOne(record, entry);
    await sync.done;
    if (sync.sync === 'live') {
      this.liveSharing.delete(record.id);
      // A snapshot's shared folders leave it out through the hub's `shareEnded`; a live one's here.
      this.o.excludeEverywhere?.(record.id, entry.id);
    }
    return { view: await this.view(record.id), site: entry.id, sync: sync.sync };
  }

  /** The site `shares.stop` and `shares.refresh` name: one the list has (off or not), or the address of one it no longer has. */
  private stopSite(record: ArtifactRecord, raw: unknown): SiteEntry {
    const given = raw === undefined || raw === null || raw === '' ? this.onlyWebSite(record) : raw;
    const entry = this.sites.get(given);
    if (entry) return entry;
    // A share at an address no site has any more is named by that address (`lingering`).
    const at = this.snapshotSite(record);
    if (typeof given === 'string' && at === given && record.share) {
      return { id: given, url: given, liveUrl: null, builtin: false, enabled: false, lockedOff: false, remote: null, configured: false, legacyEndpoint: false, addedAt: null, preset: false, insecure: false, agentMayPublish: false, mirror: false };
    }
    if (typeof given === 'string' && record.remote?.name === given) {
      return { id: given, url: record.remote.host, liveUrl: record.remote.host, builtin: false, enabled: false, lockedOff: false, remote: given, configured: false, legacyEndpoint: false, addedAt: null, preset: false, insecure: false, agentMayPublish: false, mirror: false };
    }
    return this.sites.require(given);
  }

  /** The one site on the web the artifact is shared on, when no site is named; else nothing (the default site is used). */
  private onlyWebSite(record: ArtifactRecord): string | undefined {
    const at = [this.snapshotSite(record), this.liveSite(record)].filter((site): site is string => !!site);
    return at.length === 1 ? at[0] : undefined;
  }

  private stopOne(record: ArtifactRecord, entry: SiteEntry): { sync: SyncMode; done: Promise<unknown> } {
    if (entry.id === LOCAL_SITE) {
      if (!this.o.sharedOnLan(record)) throw this.notShared(record, entry);
      return {
        sync: 'live',
        done: (async () => {
          await (await this.o.local(record)).update({ lan: false });
          this.o.changed(record.id);
        })(),
      };
    }
    if (entry.remote && record.remote?.name === entry.remote) {
      // A snapshot turned into it: its link goes first, so it never redirects to an artifact that is gone.
      if (this.converted(record)) {
        return {
          sync: 'live',
          done: (async () => {
            this.starting.delete(record.id);
            await this.o.webShare.stop(record.id);
            return this.o.link.unpublish(this.o.store.require(record.id));
          })(),
        };
      }
      return { sync: 'live', done: this.o.link.unpublish(record) };
    }
    if (record.share && this.snapshotSite(record) === entry.id) {
      this.starting.delete(record.id);
      return { sync: 'snapshot', done: this.o.webShare.stop(record.id) };
    }
    throw this.notShared(record, entry);
  }

  /** `POST shares.refresh`: reads a snapshot from its service again (a live share, a network share: as they are). */
  async refresh(body: { id?: unknown; url?: unknown; site?: unknown }): Promise<SharesView> {
    const record = this.o.store.require(body.id ?? body.url);
    // A snapshot the service took down: asked again, it may have been restored (live again: taken back).
    const ended = record.share ? null : this.o.webShare.endedOn(record.id);
    const endedAt = ended?.ended.status === 'removed' ? this.sites.siteIdOfEndpoint(ended.endpoint) : null;
    const entry = this.stopSite(record, body.site || endedAt || undefined);
    const snapshot = record.share ? this.snapshotSite(record) === entry.id : endedAt === entry.id;
    if (entry.id !== LOCAL_SITE && snapshot) await this.o.webShare.refresh(record.id);
    return this.view(record.id);
  }

  /**
   * Stops every share of this computer on a site (`sites.settings` with `stopShares`). Each failure is said; the rest
   * go on. Returns the artifacts stopped and those that could not be.
   */
  async stopAll(siteId: string): Promise<{ stopped: string[]; failed: { id: string; message: string }[] }> {
    const entry = this.sites.require(siteId);
    const stopped: string[] = [];
    const failed: { id: string; message: string }[] = [];
    for (const record of this.o.store.list()) {
      if (!this.sharedAs(record, entry)) continue;
      try {
        await this.stopOne(record, entry).done;
        stopped.push(record.id);
      } catch (error) {
        failed.push({ id: record.id, message: message(error) });
      }
    }
    return { stopped, failed };
  }

  /** `GET shares.list[?site=]`: every artifact of this computer shared (on the site); a snapshot site's account adds what no artifact here has. */
  async list(rawSite: unknown): Promise<{ shares: ShareListed[] }> {
    const only = rawSite === undefined || rawSite === null || rawSite === '' ? null : this.sites.require(rawSite);
    const shares: ShareListed[] = [];
    for (const record of this.o.store.list()) {
      for (const target of this.summaries(record)) {
        if (only && target.site !== only.id) continue;
        shares.push({ artifact: record.id, title: record.title, type: record.type, target });
      }
    }
    if (only?.url && this.o.webShare.signedInUser(only.url) && this.sites.caps(only).snapshot) {
      try {
        const listed = await this.o.webShare.list({ all: true, endpoint: only.url });
        for (const share of listed.shares) {
          if (share.artifact || share.status !== 'live') continue;
          // With no page of its own, its own link answers 404; its folders are not known here (it is not on this computer).
          const folderOnly = share.visibility === 'folder';
          const target = { site: only.id, sync: 'snapshot' as const, url: folderOnly ? null : share.url, access: 'link' as const, role: 'viewer' as const, state: 'on' as const };
          shares.push({ artifact: null, title: share.title, type: share.type, target: folderOnly ? { ...target, visibility: 'folder' } : target });
        }
      } catch (error) {
        this.o.log(`shares: could not list the shares on ${only.id}: ${message(error)}`);
      }
    }
    return { shares };
  }

  /** Forgets what is kept of an artifact that is gone. */
  removed(id: string): void {
    this.starting.delete(id);
    this.liveSharing.delete(id);
  }
}
