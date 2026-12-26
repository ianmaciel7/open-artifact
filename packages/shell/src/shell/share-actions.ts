/**
 * What the Share tab's site cards do: the daemon's `shares.*` and `sites.*` routes, with their answers written to the
 * store (`sharing`) and failures said on the card they came from. The daemon's own Shell only: a site's Shell and a
 * type server's own have no sites (`sharesOffered`).
 *
 * Every route that changes a share answers the artifact's whole `SharesView`, which replaces what the panel shows.
 */

import { LOCAL_SITE, type ShareRequest, type WebShareProgress, type ShareSiteView, type ShareStartRequest, type SharesView, type SyncMode } from '@openartifactsai/protocol';
import { ApiError, api, errorText } from '../lib/api.ts';
import { applyCloudChange, isCloud } from '../lib/cloud.ts';
import { copyText } from '../lib/format.ts';
import { t, type MessageKey } from '../lib/i18n.ts';
import { checkHostAddress, connectFailure, openApprovalPage, publishFailure, unpublishFailure, type Failure, type Said } from '../lib/publish.ts';
import { convertStopped, failureAction, sharesNow, sharesRouteMissing, siteName, WARNING_WORDS, type FailureAction } from '../lib/share-targets.ts';
import { webShareFailureText, type WebShareFailure } from '../lib/web-share.ts';
import { copyShareLink, refreshArtifact, refreshDataPublish, refreshRemotes, refreshShare, refreshWebShare } from './actions.ts';
import { openExternal } from './bridge.ts';
import { useShell, type SharingState } from './store.ts';

const said = (what: Said): string => t(what.key, what.vars);

const idOf = (): string => {
  const boot = useShell.getState().boot;
  if (!boot) throw new Error('No boot.');
  return boot.id;
};

/** Whether the panel shows site cards: the local daemon's own Shell (not a site's, not a type server's own). */
export function sharesOffered(): boolean {
  const { boot, sharing } = useShell.getState();
  return !!boot && !isCloud(boot) && !boot.typeServer && !sharing.missing;
}

/** The card of `site` in what the panel shows (a lingering one too), or `null`. */
function cardOf(site: string): ShareSiteView | null {
  const view = useShell.getState().sharing.view;
  return view?.sites.find((card) => card.site.id === site) ?? view?.lingering.find((card) => card.site.id === site) ?? null;
}

type Kind = 'start' | 'stop' | 'convert' | 'other';

/** A failure on a card, as a sentence for the way that card shares. */
function failureText(site: string, error: unknown, what: Kind = 'other'): string {
  const failure: WebShareFailure = error instanceof ApiError
    ? { code: error.code, message: error.message, status: error.status, ...(error.current ? { current: error.current } : {}) }
    : { code: 'error', message: errorText(error), status: 0 };
  const card = cardOf(site);
  const host = card?.site.url ?? '';
  if (site === LOCAL_SITE) return failure.status === 0 ? t('shareNoAnswer') : t('shareError', { error: failure.message });
  // A plan without live artifacts, a connection without the `share` scope: a sentence and what to do (`failureAction`).
  if (failure.code === 'upgrade_required') return t('shareUpgradeRequired', { site: card ? siteName(card.site) : site });
  if (failure.code === 'scope_missing') return t('shareScopeMissing');
  // Turning a share into the other way stops where it failed, and the daemon says where: its words.
  if (what === 'convert' && failure.status !== 0) {
    const stopped = convertStopped(failure.current, failure.message);
    if (!stopped) return t('convertFailed', { error: failure.message });
    const vars = stopped.vars as { step: MessageKey; done: string; error: string };
    const done = vars.done ? vars.done.split('|').map((key) => t(key as MessageKey)).join(t('convertStepSep')) : '';
    return t(stopped.key, { step: t(vars.step), done, error: vars.error });
  }
  const sync = card?.target?.sync ?? useShell.getState().sharing.picked[site] ?? card?.offers[0] ?? 'snapshot';
  if (sync === 'live') {
    const plain: Failure = { code: failure.code, message: failure.message, status: failure.status };
    if (what === 'stop') return said(unpublishFailure(plain, host));
    if (what === 'start') return said(publishFailure(plain, host));
  }
  return webShareFailureText(failure, host, said);
}

function setError(site: string, message: string, action: FailureAction | null = null): void {
  const { sharing } = useShell.getState();
  const errors = { ...sharing.errors };
  const actions = { ...sharing.actions };
  if (message) errors[site] = message;
  else delete errors[site];
  if (message && action) actions[site] = action;
  else delete actions[site];
  useShell.getState().patchSharing({ errors, actions });
}

/** Says a failure on a card, with what it offers (Upgrade, signing in again). */
function fail(site: string, error: unknown, what: Kind = 'other'): void {
  const action = error instanceof ApiError && site !== LOCAL_SITE ? failureAction(error) : null;
  setError(site, failureText(site, error, what), action);
}

/** What a change did not do, in the page's words where the daemon gives a code it knows (`warningDetails`), else its own. */
function warningsOf(view: Pick<SharesView, 'warnings' | 'warningDetails'>): string[] | undefined {
  const details = Array.isArray(view.warningDetails) ? view.warningDetails : null;
  if (!details?.length) return view.warnings;
  return details.map((detail) => (WARNING_WORDS[detail.code] ? t(WARNING_WORDS[detail.code]!) : detail.message));
}

/** What a change did not do (`warnings`), on its card until the next change there; or nothing. */
function setNotices(site: string, warnings: readonly string[] | undefined): void {
  const notices = { ...useShell.getState().sharing.notices };
  if (warnings?.length) notices[site] = [...warnings];
  else delete notices[site];
  useShell.getState().patchSharing({ notices });
}

/** Takes a new view: the cards, and this network's state for the rest of the Shell. */
function take(view: SharesView): void {
  const state = useShell.getState();
  if (state.boot && view.id !== state.boot.id) return;
  state.patchSharing({ view, missing: false });
  // The Export tab, the title menu's Copy link and the copy buttons read this network's state from `share.view`.
  const local = view.sites.find((card) => card.site.id === LOCAL_SITE);
  if (local?.local) state.patchShare({ view: local.local, unsupported: false });
  else if (local?.refusal?.code === 'unsupported') state.patchShare({ view: null, unsupported: true });
  // A dashboard shared live: its data on the site, for the content block.
  if (state.boot?.type === 'data' && view.sites.some((card) => card.target?.sync === 'live')) void refreshDataPublish();
}

let sharesRead: Promise<void> | null = null;

/** Reads the artifact's shares (the panel polls it while open: uploads, sync, guests who come and go). */
export function refreshShares(): Promise<void> {
  if (!sharesOffered()) return Promise.resolve();
  sharesRead ??= readShares().finally(() => (sharesRead = null));
  return sharesRead;
}

async function readShares(): Promise<void> {
  try {
    take(await api.shares(idOf()));
    setError('', '');
  } catch (error) {
    if (error instanceof ApiError && sharesRouteMissing(error)) {
      // A daemon from before sites: its older routes, as the panel always read them.
      useShell.getState().patchSharing({ missing: true, view: null });
      void refreshShare();
      void refreshRemotes();
      void refreshWebShare();
      return;
    }
    // Kept as shown; the next poll tries again. Said when nothing was ever shown.
    if (!useShell.getState().sharing.view) setError('', error instanceof ApiError && error.status === 0 ? t('shareNoAnswer') : t('shareError', { error: errorText(error) }));
  }
}

/** An upload's progress (`webshare/progress`), on the card that shows the snapshot, until the next read. */
export function showSnapshotProgress(progress: WebShareProgress): void {
  const view = useShell.getState().sharing.view;
  if (!view) return;
  let changed = false;
  const sites = view.sites.map((card) => {
    if (!card.snapshot) return card;
    changed = true;
    return { ...card, snapshot: { ...card.snapshot, progress } };
  });
  if (changed) useShell.getState().patchSharing({ view: { ...view, sites } });
}

/** Runs one change on a card's share; the answer replaces the view. Resolves `false` when it failed. */
async function run(site: string, what: string, call: (id: string) => Promise<SharesView>, kind: Kind = 'other'): Promise<boolean> {
  const store = useShell.getState();
  if (store.sharing.busy) return false;
  store.patchSharing({ busy: `${site}:${what}` });
  setError(site, '');
  setNotices(site, undefined);
  try {
    const view = await call(idOf());
    take(view);
    setNotices(site, warningsOf(view));
    void refreshArtifact();
    return true;
  } catch (error) {
    fail(site, error, kind);
    // Read again, so the card shows where it stands now (a change that stopped part way).
    void refreshShares();
    return false;
  } finally {
    useShell.getState().patchSharing({ busy: null });
  }
}

// ---- the cards ------------------------------------------------------------------------------------------------------

/** Opens or closes a card. */
export function setCardOpen(site: string, open: boolean): void {
  const state = useShell.getState().sharing;
  useShell.getState().patchSharing({ open: { ...state.open, [site]: open } });
}

/**
 * Opens a card. One not shared yet that can be shared right now (signed in, the site offers the way) goes straight to
 * its confirmation, so the first step is the one that shares.
 */
export function openCard(site: string): void {
  setCardOpen(site, true);
  confirmFirstShare(site);
}

/** A card's row was clicked: opens it ({@link openCard}), or closes it and the confirmation it had open. */
export function toggleCard(site: string): void {
  const { open, confirm } = useShell.getState().sharing;
  if (!open[site]) return openCard(site);
  setCardOpen(site, false);
  if (confirm?.site === site) closeShareConfirm();
}

/** The confirmation of a first share on `site`, when its card is not shared and can be shared now. */
function confirmFirstShare(site: string): void {
  const card = cardOf(site);
  const sync = card ? sharesNow(card, useShell.getState().sharing.picked[site]) : null;
  if (sync) void openShareConfirm(site, sync);
}

/** Picks the way a card not shared yet will share; the confirmation open for the other way goes, the new way's comes. */
export function pickSync(site: string, sync: SyncMode): void {
  const { picked, confirm } = useShell.getState().sharing;
  useShell.getState().patchSharing({ picked: { ...picked, [site]: sync }, ...(confirm?.site === site ? { confirm: null } : {}) });
  if (useShell.getState().sharing.open[site]) confirmFirstShare(site);
}

/** The panel closed: a failed sign-in, the confirmation, a finished add and the errors are not shown again. */
export function sharingPanelClosed(): void {
  const { sharing } = useShell.getState();
  const signIns = Object.fromEntries(Object.entries(sharing.signIns).filter(([, flow]) => flow.step !== 'failed'));
  const add = sharing.add.step === 'code' || sharing.add.step === 'starting' ? sharing.add : { step: 'closed' as const };
  useShell.getState().patchSharing({ confirm: null, errors: {}, actions: {}, notices: {}, signIns, add, open: {}, picked: {} });
  sitesReadFresh = false;
}

let sitesReadFresh = false;

/**
 * Once each time the panel opens: reads every site again (`GET sites?fresh=1`: its discovery document, the account's
 * capabilities), so a card shows the site's own name and what it offers now rather than what was assumed; then the
 * shares. The panel's polling does not.
 */
export async function refreshSitesOnce(): Promise<void> {
  if (!sharesOffered() || sitesReadFresh) return;
  sitesReadFresh = true;
  try {
    await api.sites(true);
  } catch {
    // The cards keep what they had: the shares are read all the same.
  }
  await refreshShares();
}

// ---- sharing --------------------------------------------------------------------------------------------------------

/** Shares it on this computer's network at once (nothing leaves it: no confirmation). */
export function shareOnNetwork(): Promise<boolean> {
  return run(LOCAL_SITE, 'start', (id) => api.shareStart({ id, site: LOCAL_SITE }), 'start');
}

/** Opens the confirmation before a first share to a site: what goes, what stays here, and whether it can go. */
export async function openShareConfirm(site: string, sync: SyncMode): Promise<void> {
  useShell.getState().patchSharing({ confirm: { step: 'loading', site, sync } });
  setError(site, '');
  try {
    const facts = await api.shareFacts(idOf(), site, sync);
    const confirm = useShell.getState().sharing.confirm;
    if (confirm?.step === 'loading' && confirm.site === site && confirm.sync === sync) useShell.getState().patchSharing({ confirm: { step: 'open', site, facts } });
  } catch (error) {
    useShell.getState().patchSharing({ confirm: null });
    fail(site, error, 'start');
    if (error instanceof ApiError && error.code === 'unauthorized') void refreshShares();
  }
}

export function closeShareConfirm(): void {
  useShell.getState().patchSharing({ confirm: null });
}

/** Shares it to a site (the person said yes in the confirmation). */
export function startShare(site: string, request: Omit<ShareStartRequest, 'id' | 'site'>): Promise<boolean> {
  useShell.getState().patchSharing({ confirm: null });
  return run(site, 'start', (id) => api.shareStart({ id, site, ...request }), 'start');
}

/**
 * Turns the share on a site into the other way (the person said yes in its confirmation): `shares.start` with the other
 * `sync`. What it did not do comes back as `warnings`, said on the card; a failure says where it stopped.
 */
export function convertShare(site: string, request: Omit<ShareStartRequest, 'id' | 'site'> & { sync: SyncMode }): Promise<boolean> {
  useShell.getState().patchSharing({ confirm: null });
  return run(site, `convert:${request.sync}`, (id) => api.shareStart({ id, site, ...request }), 'convert');
}

/** A new revision now (a snapshot), or a sync now (live). */
export function updateShare(site: string): Promise<boolean> {
  return run(site, 'update', (id) => api.shareUpdate(id, site));
}

/** Stops sharing it there; `keepInFolders`: an artifact in shared folders loses only its own link and stays in them. */
export function stopShare(site: string, keepInFolders = false): Promise<boolean> {
  return run(site, 'stop', (id) => api.shareStop(id, site, keepInFolders), 'stop');
}

/** An artifact in shared folders on a site: a link of its own (`link`), or reached only through them (`folder`). */
export function setOwnLink(site: string, on: boolean): Promise<boolean> {
  return run(site, 'settings', (id) => api.shareSettings({ id, site, visibility: on ? 'link' : 'folder' }));
}

/** A share's switches: automatic updates, copies (a snapshot), a dashboard's data (live). */
export function setShareSetting(site: string, patch: { auto?: boolean; allow_copy?: boolean; data?: boolean }): Promise<boolean> {
  return run(site, 'settings', (id) => api.shareSettings({ id, site, ...patch }));
}

/**
 * Changes a card's access, links or people (this network's, or a live site's where this computer may): shown at once
 * on a site's card ({@link applyCloudChange}), then the answer replaces it; when it fails the card goes back.
 */
export async function changeSharing(site: string, change: Omit<ShareRequest, 'id'>): Promise<boolean> {
  const view = useShell.getState().sharing.view;
  const index = view?.sites.findIndex((card) => card.site.id === site) ?? -1;
  const card = index >= 0 ? view!.sites[index]! : null;
  if (view && card?.sharing?.cloud) {
    const sites = [...view.sites];
    sites[index] = { ...card, sharing: applyCloudChange(card.sharing, change) };
    useShell.getState().patchSharing({ view: { ...view, sites } });
  }
  const store = useShell.getState();
  setError(site, '');
  try {
    take(await api.shareSettings({ id: idOf(), site, sharing: change }));
    if (site === LOCAL_SITE) void refreshArtifact();
    return true;
  } catch (error) {
    if (view && useShell.getState().sharing.view !== view) store.patchSharing({ view });
    fail(site, error);
    return false;
  }
}

/**
 * Copies one of this network's links. A link answers only once the artifact is open to the network, so copying one
 * opens it (as the panel always did); the card then shows it.
 */
export async function copyNetworkLink(role: string, url: string): Promise<void> {
  await copyShareLink(role, url);
  void refreshShares();
}

let copiedTimer: ReturnType<typeof setTimeout> | null = null;

/** Copies a site's link as it is, and shows "Copied" on the button named `which` for a moment. */
export async function copySiteLink(which: string, url: string): Promise<void> {
  await copyText(url);
  useShell.getState().patchShare({ copied: which });
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    if (useShell.getState().share.copied === which) useShell.getState().patchShare({ copied: null });
  }, 1600);
}

// ---- signing in -----------------------------------------------------------------------------------------------------

/** Counts sign-ins by site: a newer one (or Cancel) stops an older one's waiting. */
const signInGen = new Map<string, number>();

function setSignIn(site: string, flow: SharingState['signIns'][string] | null): void {
  const signIns = { ...useShell.getState().sharing.signIns };
  if (flow) signIns[site] = flow;
  else delete signIns[site];
  useShell.getState().patchSharing({ signIns });
}

/** Waits for a sign-in started for `site` (25 s at a time) until it is approved, refused or runs out. */
async function waitSignIn(site: string, current: () => boolean): Promise<'done' | 'failed' | 'stopped'> {
  let misses = 0;
  while (current()) {
    try {
      const out = await api.siteSignInWait(site, 25_000);
      misses = 0;
      if (out.status === 'done') return current() ? 'done' : 'stopped';
    } catch (error) {
      // The daemon did not answer (a moment's hiccup): ask again a few times before giving up.
      if (error instanceof ApiError && error.status === 0 && ++misses < 4) {
        await new Promise((done) => setTimeout(done, 2000));
        continue;
      }
      throw error;
    }
  }
  return 'stopped';
}

/**
 * Signs this computer in to a site from its card: the daemon starts the device approval (a code), the approval page
 * opens in the browser, and the card waits for the person's approval.
 */
export async function signInSite(site: string, sync?: SyncMode): Promise<void> {
  const gen = (signInGen.get(site) ?? 0) + 1;
  signInGen.set(site, gen);
  const current = (): boolean => signInGen.get(site) === gen;
  const host = cardOf(site)?.site.url ?? '';
  const fail = (error: unknown): void => {
    if (current()) setSignIn(site, { step: 'failed', error: signInFailure(error, host) });
  };
  setSignIn(site, { step: 'starting' });
  setError(site, '');
  let start;
  try {
    start = await api.siteSignIn(site, sync);
  } catch (error) {
    return fail(error);
  }
  if (!current()) {
    void api.siteSignInCancel(site).catch(() => undefined);
    return;
  }
  setSignIn(site, { step: 'code', start });
  // Only a page of the site itself opens by itself; one it names elsewhere is left for the person to open.
  openApprovalPage(start, openExternal, cardOf(site)?.site.liveUrl);
  try {
    if ((await waitSignIn(site, current)) !== 'done') return;
  } catch (error) {
    return fail(error);
  }
  setSignIn(site, null);
  await refreshShares();
  // Signed in from an open card that was not shared yet: on to its confirmation.
  const { open, confirm } = useShell.getState().sharing;
  if (open[site] && confirm?.site !== site) confirmFirstShare(site);
}

/** A sign-in that failed, in plain words. */
function signInFailure(error: unknown, host: string): string {
  const failure: WebShareFailure = error instanceof ApiError ? { code: error.code, message: error.message, status: error.status } : { code: 'error', message: errorText(error), status: 0 };
  if (failure.code === 'denied' || failure.code === 'expired' || failure.code === 'cancelled') return webShareFailureText(failure, host, said);
  return said(connectFailure(failure, host));
}

/** Cancels a sign-in waiting for approval, or closes a failed one. */
export function cancelSignIn(site: string): void {
  const flow = useShell.getState().sharing.signIns[site];
  signInGen.set(site, (signInGen.get(site) ?? 0) + 1);
  setSignIn(site, null);
  if (flow && flow.step !== 'failed') void api.siteSignInCancel(site).catch(() => undefined);
}

/** Signs this computer out of a site (what is shared there stays). */
export async function signOutSite(site: string): Promise<void> {
  const store = useShell.getState();
  if (store.sharing.busy) return;
  store.patchSharing({ busy: `${site}:signout` });
  try {
    await api.siteSignOut(site);
  } catch (error) {
    fail(site, error);
  } finally {
    useShell.getState().patchSharing({ busy: null });
    await refreshShares();
  }
}

// ---- adding a site --------------------------------------------------------------------------------------------------

let addGen = 0;

export function openAddSite(): void {
  addGen++;
  useShell.getState().patchSharing({ add: { step: 'form', address: '', error: '' } });
}

/** Closes the form, or stops an approval under way (the daemon takes off a site added just now and never signed in). */
export function closeAddSite(): void {
  const add = useShell.getState().sharing.add;
  addGen++;
  useShell.getState().patchSharing({ add: { step: 'closed' } });
  if (add.step === 'code') void api.siteSignInCancel(add.start.site).catch(() => undefined);
}

/** Reads what the site at the typed address offers, to show before it is added. */
export async function probeSite(address: string): Promise<void> {
  const checked = checkHostAddress(address);
  if (!checked.ok) return useShell.getState().patchSharing({ add: { step: 'form', address, error: said(checked.reason) } });
  const gen = ++addGen;
  useShell.getState().patchSharing({ add: { step: 'probing', address } });
  try {
    const probe = await api.siteProbe(checked.host, checked.insecure === true);
    if (gen === addGen) useShell.getState().patchSharing({ add: { step: 'probed', address, probe, insecure: checked.insecure === true, error: '' } });
  } catch (error) {
    const failure: Failure = error instanceof ApiError ? { code: error.code, message: error.message, status: error.status } : { code: 'error', message: errorText(error), status: 0 };
    if (gen === addGen) useShell.getState().patchSharing({ add: { step: 'form', address, error: said(connectFailure(failure, checked.host)) } });
  }
}

/** Adds the site the person looked at and signs this computer in there (approved in the browser). */
export async function addSite(name: string): Promise<void> {
  const add = useShell.getState().sharing.add;
  if (add.step !== 'probed') return;
  const { probe, address, insecure } = add;
  const gen = ++addGen;
  const current = (): boolean => gen === addGen;
  const fail = (error: unknown): void => {
    if (current()) useShell.getState().patchSharing({ add: { step: 'failed', address, error: signInFailure(error, probe.url) } });
  };
  useShell.getState().patchSharing({ add: { step: 'starting', address, probe } });
  let start;
  try {
    start = await api.siteAdd(probe.url, name.trim() || undefined, insecure);
  } catch (error) {
    return fail(error);
  }
  if (!current()) {
    void api.siteSignInCancel(start.site).catch(() => undefined);
    return;
  }
  useShell.getState().patchSharing({ add: { step: 'code', start } });
  // Only a page of the site itself opens by itself; one it names elsewhere is left for the person to open.
  openApprovalPage(start, openExternal);
  try {
    if ((await waitSignIn(start.site, current)) !== 'done') return;
  } catch (error) {
    return fail(error);
  }
  useShell.getState().patchSharing({ add: { step: 'done', site: start.site, name: probe.name } });
  await refreshShares();
  openCard(start.site);
}
