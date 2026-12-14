/**
 * Settings → Sharing, as logic: what a site offers in a few words, which sites can be the default, when "Share new
 * artifacts automatically" can be on, what turning a site off asks first, and whether a site is turned off by this
 * computer's setup. It reads the daemon's `sites` answer (`SitesView`) as it is. No DOM, no store, so it runs under
 * `node --test`.
 */

import { LOCAL_SITE, OFFICIAL_SITE, type ShareRole, type SiteCaps, type SiteLock, type SitesView, type SiteView, type SyncMode } from '@openartifactsai/protocol';
import type { Say } from './usage.ts';

const ROLE_WORD: Record<ShareRole, 'sharingRoleView' | 'sharingRoleComment' | 'sharingRoleEdit'> = {
  viewer: 'sharingRoleView',
  commenter: 'sharingRoleComment',
  editor: 'sharingRoleEdit',
};
const ROLE_ORDER: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];

/** Roles in their order (view, comment, edit), in words, joined. */
function rolesText(roles: readonly ShareRole[], say: Say): string {
  return ROLE_ORDER.filter((role) => roles.includes(role))
    .map((role) => say(ROLE_WORD[role]))
    .join(say('sharingListSep'));
}

/** What a lock (`upcoming`, `upgrade`) names that the site does not offer yet, in words; '' when nothing. */
function lockText(lock: SiteLock, caps: SiteCaps, say: Say): string {
  const has = new Set([...(caps.snapshot?.roles ?? []), ...(caps.live?.roles ?? [])]);
  const access = new Set([...(caps.snapshot?.access ?? []), ...(caps.live?.access ?? [])]);
  const pieces: string[] = [];
  const roles = (lock.roles ?? []).filter((role) => !has.has(role));
  if (roles.length) pieces.push(rolesText(roles, say));
  else if (lock.live && !caps.live) pieces.push(say('sharingLockLive'));
  if (lock.people && !caps.live?.people?.length && !caps.snapshot?.people?.length) pieces.push(say('sharingLockPeople'));
  for (const level of lock.access ?? []) {
    if (access.has(level)) continue;
    pieces.push(say(level === 'public' ? 'sharingAccessPublic' : level === 'restricted' ? 'sharingAccessRestricted' : 'sharingAccessLink'));
  }
  return pieces.join(say('sharingListSep'));
}

/**
 * What a site offers, in a few words, each a piece the page joins with " · ": `Read-only snapshots`, `Collaboration:
 * view, comment, edit`, then what is coming and what a paid upgrade adds. This computer's network has
 * its own line. Empty when the site offers nothing (its `problem` says why).
 */
export function siteOffers(site: Pick<SiteView, 'id' | 'caps'>, say: Say): string[] {
  if (site.id === LOCAL_SITE) return [say('sharingLocalOffers')];
  const { caps } = site;
  const pieces: string[] = [];
  if (caps.live) pieces.push(say('sharingLive', { roles: rolesText(caps.live.roles, say) }));
  if (caps.snapshot) {
    const roles = caps.snapshot.roles;
    pieces.push(roles.length === 1 && roles[0] === 'viewer' ? say('sharingSnapshotReadOnly') : say('sharingSnapshot', { roles: rolesText(roles, say) }));
  }
  const upcoming = caps.upcoming ? lockText(caps.upcoming, caps, say) : '';
  if (upcoming) pieces.push(say('sharingUpcoming', { what: upcoming }));
  const upgrade = caps.upgrade ? lockText(caps.upgrade, caps, say) : '';
  if (upgrade) pieces.push(say('sharingUpgrade', { what: upgrade }));
  return pieces;
}

/** A site's host, for the list (`artifacts.acme.com`); '' for this computer's network. */
export function siteHost(site: Pick<SiteView, 'url'>): string {
  if (!site.url) return '';
  try {
    return new URL(site.url).host;
  } catch {
    return site.url;
  }
}

/** An account as a line names it: its name, and its email when that says more. */
const accountName = (account: { name: string; email?: string }): string => (account.email && account.email !== account.name ? `${account.name} (${account.email})` : account.name || account.email || '');

/** Whether a site shares both ways (the version I update, and live). */
const twoWays = (site: Pick<SiteView, 'caps'>): boolean => !!site.caps.snapshot && !!site.caps.live;

/**
 * Who this computer is signed in as on a site, in words: one line per way when the site has both and the two accounts
 * differ (or only one way is signed in: that way is named); else one line; "Not signed in" when neither. Empty for this
 * computer's network.
 */
export function accountLines(site: Pick<SiteView, 'id' | 'account' | 'accounts' | 'caps' | 'signedIn'>, say: Say): string[] {
  if (site.id === LOCAL_SITE) return [];
  const snapshot = site.accounts?.snapshot ? accountName(site.accounts.snapshot) : '';
  const live = site.accounts?.live ? accountName(site.accounts.live) : '';
  const named = (sync: SyncMode, name: string): string => say(sync === 'snapshot' ? 'sharingSignedInSnapshot' : 'sharingSignedInLive', { name });
  if (snapshot && live) return snapshot === live ? [say('sharingSignedInAs', { name: snapshot })] : [named('snapshot', snapshot), named('live', live)];
  if (twoWays(site) && (snapshot || live)) return [snapshot ? named('snapshot', snapshot) : named('live', live)];
  const one = snapshot || live || (site.account ? accountName(site.account) : '');
  return [one ? say('sharingSignedInAs', { name: one }) : say('sharingSignedOut')];
}

/**
 * On a site with both ways that this computer is signed in to for one way only: the other way, which is signed in on
 * its own (its own approval, at the Link endpoint for live where the site keeps live artifacts elsewhere), and the host
 * that approval is at. `null` otherwise.
 */
export function secondSignIn(site: Pick<SiteView, 'id' | 'url' | 'liveUrl' | 'caps' | 'signedIn' | 'enabled' | 'state'>): { sync: SyncMode; host: string } | null {
  if (site.id === LOCAL_SITE || !site.enabled || site.state === 'unsupported' || !twoWays(site)) return null;
  const has = (sync: SyncMode) => site.signedIn.includes(sync);
  if (has('snapshot') === has('live')) return null;
  const sync: SyncMode = has('snapshot') ? 'live' : 'snapshot';
  return { sync, host: signInHost(site, sync) };
}

/** The host a sign-in for `sync` is approved at: the Link endpoint for live where the site has one of its own. */
export function signInHost(site: Pick<SiteView, 'url' | 'liveUrl'>, sync: SyncMode | null | undefined): string {
  return siteHost({ url: sync === 'live' ? (site.liveUrl ?? site.url) : site.url });
}

/** Whether removing the site turns automatic sharing off: it is the default site and new artifacts go to it by themselves. */
export const removeTurnsAutoOff = (view: Pick<SitesView, 'autoShare' | 'defaultSite'>, site: Pick<SiteView, 'id' | 'isDefault'>): boolean =>
  view.autoShare === 'auto' && (site.isDefault || view.defaultSite === site.id);

/** The official site turned off by this computer's install preset: shown off, and it cannot be turned on here. */
export const offByPreset = (site: Pick<SiteView, 'id' | 'preset' | 'enabled'>): boolean => site.id === OFFICIAL_SITE && site.preset === true && !site.enabled;

/** Whether a site can be shared to at all: on the web, turned on, and offering snapshots or live artifacts. */
export const canShareTo = (site: Pick<SiteView, 'id' | 'enabled' | 'caps' | 'state'>): boolean =>
  site.id !== LOCAL_SITE && site.enabled && site.state !== 'unsupported' && !!(site.caps.snapshot || site.caps.live);

/** The sites the Default site menu offers: those that can be shared to, and the default it has now whatever it is. */
export function defaultChoices(view: Pick<SitesView, 'sites' | 'defaultSite'>): SiteView[] {
  return view.sites.filter((site) => canShareTo(site) || (site.id === view.defaultSite && site.id !== LOCAL_SITE));
}

/**
 * The site the daemon takes as the default when the person has chosen none: the official site while it is on, else the
 * only added site that is on, else none. "None" in the menu means something only when this is null: otherwise the
 * daemon goes on using this one.
 */
export function fallbackDefault(view: Pick<SitesView, 'sites'>): string | null {
  const official = view.sites.find((site) => site.id === OFFICIAL_SITE);
  if (official?.enabled) return OFFICIAL_SITE;
  const added = view.sites.filter((site) => !site.builtin && site.enabled);
  return added.length === 1 ? added[0]!.id : null;
}

/** Whether the Default site menu offers "None": when there is no default now, or choosing none would leave none. */
export const offersNone = (view: Pick<SitesView, 'sites' | 'defaultSite'>): boolean => view.defaultSite === null || fallbackDefault(view) === null;

/** Why "Share new artifacts automatically" cannot be on now; null when it can. */
export type AutoShareBlock = 'webOff' | 'noDefault' | 'notLive';

/** The automatic sharing switch: whether it is on, whether it can be turned on, and why not. */
export interface AutoShareState {
  on: boolean;
  /** The switch cannot be touched: it is off and cannot be turned on. One that is on can always be turned off. */
  disabled: boolean;
  block: AutoShareBlock | null;
  /** The default site's name, for the words of `notLive`. */
  site: string;
}

/** Automatic sharing goes to the default site, and only to one that shares `live` (the daemon's rule). */
export function autoShareOf(view: Pick<SitesView, 'enabled' | 'sites' | 'defaultSite' | 'autoShare'>): AutoShareState {
  const on = view.autoShare === 'auto';
  const site = view.sites.find((s) => s.id === view.defaultSite) ?? null;
  const block: AutoShareBlock | null = !view.enabled ? 'webOff' : !site ? 'noDefault' : !site.caps.live ? 'notLive' : null;
  return { on, disabled: !on && block !== null, block, site: site?.name ?? '' };
}

/** What turning a site off asks first. */
export interface TurnOffPlan {
  site: SiteView;
  /** How many artifacts of this computer are shared there now: the person chooses to hide it only, or stop them too. */
  shared: number;
  /** It is the default site now. */
  isDefault: boolean;
  /** The sites the person picks the next default from (it being the default); empty: there will be none. */
  nextDefaults: SiteView[];
  /** It is the default, no other can be, and automatic sharing is on: that stops. */
  autoStops: boolean;
  /** Anything to ask: shares there, or it is the default. Otherwise it is turned off at once. */
  ask: boolean;
}

/** What turning the site `id` off asks first; null for a site that cannot be turned off (this network, or unknown). */
export function turnOffPlan(view: Pick<SitesView, 'sites' | 'defaultSite' | 'autoShare'>, id: string): TurnOffPlan | null {
  const site = view.sites.find((s) => s.id === id);
  if (!site || site.id === LOCAL_SITE) return null;
  const isDefault = view.defaultSite === site.id || site.isDefault;
  const nextDefaults = isDefault ? view.sites.filter((s) => s.id !== site.id && canShareTo(s)) : [];
  return {
    site,
    shared: site.shared,
    isDefault,
    nextDefaults,
    autoStops: isDefault && nextDefaults.length === 0 && view.autoShare === 'auto',
    ask: site.shared > 0 || isDefault,
  };
}

/** The address the person typed, as an address: `https://` put before a bare host. */
export function siteAddressOf(typed: string): string {
  const text = typed.trim();
  if (!text) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}

/**
 * Whether a refused address may be tried again over plain http with the person's word (`insecureHttp`): it is plain
 * http to somewhere other than this computer. The daemon still decides; this only offers the question it asks for.
 */
export function mayAskPlainHttp(address: string): boolean {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return !(host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host));
  } catch {
    return false;
  }
}

/** How a site's live artifacts stand with this computer, in words: one line of facts, the offline copy's, and a problem. */
export interface SyncWords {
  /** When they last synced, what waits to go up, the conflicts kept aside. */
  facts: string;
  /** The offline copy, when it is on. */
  mirror: string | null;
  /** Why syncing stopped (edits are kept here whatever it is): the daily quota, offline, or an error. */
  problem: { kind: string; text: string } | null;
}

/**
 * {@link SiteView.sync} in words. `ago` says how long ago a time was ("3 minutes ago"), `clock` the time of day a
 * pause ends at, both in the page's language.
 */
export function syncWords(sync: NonNullable<SiteView['sync']>, say: Say, when: { ago(iso: string): string; clock(iso: string): string }): SyncWords {
  const facts = [sync.lastSyncAt ? say('sharingSyncAt', { when: when.ago(sync.lastSyncAt) }) : say('sharingSyncNever')];
  if (sync.pending) facts.push(sync.pending === 1 ? say('sharingSyncPendingOne') : say('sharingSyncPendingMany', { count: String(sync.pending) }));
  if (sync.conflicts) facts.push(sync.conflicts === 1 ? say('sharingSyncConflictsOne') : say('sharingSyncConflictsMany', { count: String(sync.conflicts) }));
  const mirror = sync.mirror
    ? [say('sharingMirrorOn', { count: String(sync.mirror.copies) }), sync.mirror.failed ? say('sharingMirrorFailed', { count: String(sync.mirror.failed) }) : '']
        .filter(Boolean)
        .join(' · ')
    : null;
  const problem = sync.writesPausedUntil
    ? { kind: 'quota', text: say('sharingSyncQuota', { when: when.clock(sync.writesPausedUntil) }) }
    : !sync.reachable
      ? { kind: 'offline', text: say('sharingSyncOffline') }
      : sync.error
        ? { kind: sync.code ?? 'error', text: say('sharingSyncError', { error: sync.error }) }
        : null;
  return { facts: facts.join(' · '), mirror, problem };
}
