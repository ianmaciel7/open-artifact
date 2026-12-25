/**
 * The Shell's store: the boot, what the library and the page report, the
 * host, and which of the bar's panels are open. Network calls live in
 * `actions.ts`; postMessage traffic in `bridge.ts`.
 */

import { create } from 'zustand';
import type { ArtifactDetail, ArtifactUsageSummary, ArtifactView, ChromeExportItem, ChromeReport, GrantAskEvent, GrantsListResponse, ModelsListResponse, SampleUsedEvent, ShareFacts, ShareView, SharesView, ShellBoot, SiteProbe, SiteSignInStart, SyncMode, WebShareAccountView, WebShareFacts, WebShareSignInStart, WebShareStatusView } from '@openartifactsai/protocol';
import type { DataPublishInfo } from '../lib/api.ts';
import type { CloudInfo, ConnectStart, RemoteInfo } from '../lib/publish.ts';
import type { FailureAction } from '../lib/share-targets.ts';
import { withAsk, withoutAsks } from './grant.ts';
import { hasExportTab, normalizeReport, type HostInfo, type SentMessage } from './model.ts';
import { noticeOnEvent, type UsageNotice } from './usage.ts';
import { bootAsKept } from './snapshot.ts';

/** Which tab of the Share panel shows. */
export type ShareTab = 'share' | 'export';
/** Edit details in the Share panel: the title and the thumbnail, or (from the title menu) the thumbnail alone. */
export type ShareDetails = 'all' | 'thumbnail';

type RememberedChrome = Pick<ChromeReport, 'history' | 'comments'>;

function rememberSlots(report: ChromeReport, previous: RememberedChrome): RememberedChrome {
  const waiting = report.ready === false;
  const history = (report.history ?? (waiting && previous.history)) || undefined;
  const comments = report.comments;
  let slot = waiting && !comments ? previous.comments : undefined;
  if (comments?.available === true && comments.pageButton === false) {
    const count = Number.isFinite(comments.count) ? Math.max(0, Math.floor(comments.count)) : 0;
    slot = previous.comments?.count === count ? previous.comments
      : { available: true, pageButton: false, count, on: false, open: false };
  }
  if (history === previous.history && slot === previous.comments) return previous;
  return { ...(history && { history }), ...(slot && { comments: slot }) };
}

function restoreSlots(id: string): RememberedChrome {
  try {
    return rememberSlots(normalizeReport(JSON.parse(sessionStorage.getItem(`oa-shell-chrome:${id}`) ?? 'null')), {});
  } catch {
    return {};
  }
}

/** The Share panel's data. */
export interface ShareState {
  /** The sharing state, once loaded. */
  view: ShareView | null;
  /** The type cannot share (`409 unsupported`). */
  unsupported: boolean;
  /** The last failure, shown in the panel. */
  error: string;
  /** The page's export items; `null` while loading. */
  exports: ChromeExportItem[] | null;
  /** Which copy button shows "Copied" for a moment. */
  copied: string | null;
}

/** Connecting a site to publish to, step by step (the Share panel's "Connect a site…" form). */
export type ConnectStep =
  | { step: 'closed' }
  | { step: 'form'; host: string; name: string; error: string }
  | { step: 'starting'; host: string; name: string }
  | { step: 'code'; start: ConnectStart }
  | { step: 'done'; host: string; user: string }
  | { step: 'failed'; host: string; name: string; error: string };

/** Publishing to the web: the daemon's sites and what this artifact does there. */
export interface PublishState {
  /** `GET remotes`; `null` until loaded. */
  remotes: RemoteInfo[] | null;
  /** `GET remotes`'s `cloud` (the default site, publishing by itself); `null` until loaded or from an older daemon. */
  cloud: CloudInfo | null;
  /** The daemon has no publishing (an older daemon): the panel leaves the section out. */
  missing: boolean;
  connect: ConnectStep;
  /** What runs now: `publish:<remote>`, `unpublish` or `cloud` (a change of the default site or publishing by itself). */
  busy: string | null;
  /** The last publish or unpublish failure, in plain words. */
  error: string;
  /** A Data dashboard's live data on its site (`artifacts.data`); `null` for other types or until read. */
  data: DataPublishInfo | null;
}

/** Signing this computer in to the share service from the panel. */
export type WebShareSignIn =
  | { step: 'idle' }
  | { step: 'starting' }
  | { step: 'code'; start: WebShareSignInStart }
  | { step: 'failed'; error: string };

/** The confirmation before a first share: its facts loading, or shown. */
export type WebShareConfirm = { step: 'closed' } | { step: 'loading' } | { step: 'open'; facts: WebShareFacts };

/** Sharing to the web through the share service ("Anyone with the link"). */
export interface WebShareState {
  /** `webshare.account`; `null` until read. */
  account: WebShareAccountView | null;
  /** `webshare.status` of this artifact; `null` until read. */
  status: WebShareStatusView | null;
  signIn: WebShareSignIn;
  confirm: WebShareConfirm;
  /** What runs now. */
  busy: 'start' | 'update' | 'stop' | 'settings' | 'signout' | null;
  /** The last failure, in plain words. */
  error: string;
}

/** Signing this computer in to one site from its card. */
export type SiteSignIn = { step: 'starting' } | { step: 'code'; start: SiteSignInStart } | { step: 'failed'; error: string };

/** The confirmation before a first share to a site: its facts loading, or shown. */
export type ShareConfirm = { step: 'loading'; site: string; sync: SyncMode } | { step: 'open'; site: string; facts: ShareFacts };

/** Adding a site from the panel's last row, step by step. */
export type AddSite =
  | { step: 'closed' }
  | { step: 'form'; address: string; error: string }
  | { step: 'probing'; address: string }
  | { step: 'probed'; address: string; probe: SiteProbe; insecure: boolean; error: string }
  | { step: 'starting'; address: string; probe: SiteProbe }
  | { step: 'code'; start: SiteSignInStart }
  | { step: 'done'; site: string; name: string }
  | { step: 'failed'; address: string; error: string };

/** The Share tab's site cards (`GET shares`), from a daemon that has sites. */
export interface SharingState {
  /** `GET shares?id=`; `null` until read. */
  view: SharesView | null;
  /** The daemon has no `shares` (an older one): the panel shows its older sections. */
  missing: boolean;
  /** Which cards the person opened, by site: every card starts closed, one row, and the panel forgets this when it closes. */
  open: Record<string, boolean>;
  /** The way of sharing the person picked on a card not shared yet, by site. */
  picked: Record<string, SyncMode>;
  /** What runs now: `<site>:<what>`. */
  busy: string | null;
  /** The last failure on each card, by site, in plain words. */
  errors: Record<string, string>;
  /** What a card's failure offers beside its words (Upgrade, signing in again), by site. */
  actions: Record<string, FailureAction>;
  /** What the last change on a card did not do (`SharesView.warnings`), by site: said, not as an error. */
  notices: Record<string, string[]>;
  /** Sign-ins started from a card, by site. */
  signIns: Record<string, SiteSignIn>;
  confirm: ShareConfirm | null;
  add: AddSite;
}

/** State of the Shell. */
export interface ShellState {
  /** What the daemon injected; `null` until known. */
  boot: ShellBoot | null;
  /** Set when no boot could be had. */
  bootError: string | null;
  /** Counts boots set: a new one is a new frame, even at the same address. */
  bootGen: number;
  /** The problem state offers to try again (the boot request failed, or the frame was refused). */
  canRetry: boolean;
  /** The page's frame has taken long with no `load` and no report: said over the cover while it keeps loading. */
  frameSlow: boolean;
  /** The page in the frame said it is ready (or its `load` stands for that): the cover over it goes. */
  pageReady: boolean;
  /** The artifact as the library has it (owner status, pinned, size). */
  artifact: ArtifactDetail | null;
  /** What the page reports (chrome protocol). */
  report: ChromeReport;
  rememberedChrome: RememberedChrome;
  /** The embedding host, once it said hello. */
  host: HostInfo | null;
  /** Every artifact, for Switch artifact; `null` until loaded or after a change. */
  library: ArtifactView[] | null;
  /** The list could not be read: Switch artifact says so instead of showing it. */
  libraryFailed: boolean;
  /** The whole bar is hidden (`?toolbar=0`). */
  barHidden: boolean;
  /** The artifact menu is open. */
  menuOpen: boolean;
  /** The Share panel is open. */
  shareOpen: boolean;
  shareTab: ShareTab;
  /** Edit details is open in the Share panel in place of its tabs; `null` when it is not. */
  shareDetails: ShareDetails | null;
  /**
   * The Export tab was asked for before the page reported its formats: the
   * panel shows it as soon as they come (until it closes or the tab changes).
   */
  exportWanted: boolean;
  share: ShareState;
  publish: PublishState;
  webShare: WebShareState;
  sharing: SharingState;
  /** The "Ask agent" pane is open. */
  askOpen: boolean;
  /** The person opened the pane themselves (not the Shell, by itself): its message box takes the focus. */
  askByPerson: boolean;
  /** Messages sent from the ask pane. */
  sent: SentMessage[];
  /** The ask pane's status line. */
  askStatus: string;
  /** The title is being renamed in place. */
  renaming: boolean;
  /** The delete confirmation is open. */
  confirmingDelete: boolean;
  /** The `grant/ask`s waiting for this artifact, oldest first: the consent dialog shows the first (`grant.ts`). */
  grantAsks: readonly GrantAskEvent[];
  /** The latest `sample/used` of each artifact, by id: what the usage mark draws from. */
  sampleUsed: Readonly<Record<string, SampleUsedEvent>>;
  /** This artifact's model use (`usage.summary?id=`), read at load and after each call; `null` until read. */
  usage: ArtifactUsageSummary | null;
  /** What the AI models panel shows of the permissions (`grants.list?id=`); `null` until read. */
  usageGrants: GrantsListResponse | null;
  /** The model sources (`models.list`), for names and the source picker; `null` until read. */
  usageModels: ModelsListResponse | null;
  /** The AI models panel is open. */
  usagePanelOpen: boolean;
  /** The notice that the page started using a model without a dialog, while it shows (`usage.ts`). */
  usageNotice: UsageNotice | null;
}

/** Changes to the Shell's state. */
export interface ShellActions {
  /**
   * Sets the boot (a new frame); `canRetry` offers to try again from its problem state. A snapshot view's boot is kept
   * as a viewer's with no daemon behind it (`bootAsKept`).
   */
  setBoot(boot: ShellBoot | null, error?: string | null, canRetry?: boolean): void;
  setPageReady(ready: boolean): void;
  setFrameSlow(slow: boolean): void;
  setArtifact(artifact: ArtifactDetail | null): void;
  /** Merges a library answer (e.g. after `artifacts.update`) into the artifact. */
  mergeArtifact(patch: Partial<ArtifactDetail>): void;
  setReport(report: ChromeReport): void;
  setFrameLoading(): void;
  setHost(host: HostInfo | null): void;
  setLibrary(library: ArtifactView[] | null): void;
  setLibraryFailed(failed: boolean): void;
  setBarHidden(hidden: boolean): void;
  setMenuOpen(open: boolean): void;
  /**
   * Opens the Share panel on a tab (Export only when it has rows: the
   * page's exports, or the folder's zip).
   * With `wait`, an Export tab the page has not reported formats for yet
   * shows once it does.
   */
  openShare(tab: ShareTab, options?: { wait?: boolean }): void;
  closeShare(): void;
  setShareTab(tab: ShareTab): void;
  /** Opens Edit details: in the open panel, or (the title menu's Edit thumbnail) a panel that opens for it. */
  openDetails(details: ShareDetails): void;
  /** Back from Edit details to the panel's tabs. */
  closeDetails(): void;
  patchShare(patch: Partial<ShareState>): void;
  patchPublish(patch: Partial<PublishState>): void;
  patchWebShare(patch: Partial<WebShareState>): void;
  patchSharing(patch: Partial<SharingState>): void;
  setAskOpen(open: boolean, options?: { byPerson?: boolean }): void;
  setSent(sent: SentMessage[]): void;
  setAskStatus(status: string): void;
  setRenaming(renaming: boolean): void;
  setConfirmingDelete(open: boolean): void;
  /** Closes every popup (a press went into the page's frame). */
  closePopups(): void;
  /** A `grant/ask` came: kept when it is this artifact's and new (a second one waits behind the first, never stacked). */
  addGrantAsk(event: GrantAskEvent): void;
  /** Asks answered (here, in another tab, or dropped by the daemon) leave the list. */
  removeGrantAsks(ids: readonly string[]): void;
  /** A `sample/used` came: the latest of its artifact. */
  setSampleUsed(event: SampleUsedEvent): void;
  setUsage(usage: ArtifactUsageSummary | null): void;
  setUsageGrants(grants: GrantsListResponse | null): void;
  setUsageModels(models: ModelsListResponse | null): void;
  setUsagePanelOpen(open: boolean): void;
  setUsageNotice(notice: UsageNotice | null): void;
}

const EMPTY_SHARE: ShareState = { view: null, unsupported: false, error: '', exports: null, copied: null };
const EMPTY_WEB_SHARE: WebShareState = { account: null, status: null, signIn: { step: 'idle' }, confirm: { step: 'closed' }, busy: null, error: '' };
const EMPTY_SHARING: SharingState = { view: null, missing: false, open: {}, picked: {}, busy: null, errors: {}, actions: {}, notices: {}, signIns: {}, confirm: null, add: { step: 'closed' } };
const EMPTY_PUBLISH: PublishState = { remotes: null, cloud: null, missing: false, connect: { step: 'closed' }, busy: null, error: '', data: null };

/** The Shell's store. */
export const useShell = create<ShellState & ShellActions>()((set, get) => ({
  boot: null,
  bootError: null,
  bootGen: 0,
  canRetry: false,
  frameSlow: false,
  pageReady: false,
  artifact: null,
  report: {},
  rememberedChrome: {},
  host: null,
  library: null,
  libraryFailed: false,
  barHidden: false,
  menuOpen: false,
  shareOpen: false,
  shareTab: 'share',
  shareDetails: null,
  exportWanted: false,
  share: EMPTY_SHARE,
  publish: EMPTY_PUBLISH,
  webShare: EMPTY_WEB_SHARE,
  sharing: EMPTY_SHARING,
  askOpen: false,
  askByPerson: false,
  sent: [],
  askStatus: '',
  renaming: false,
  confirmingDelete: false,
  grantAsks: [],
  sampleUsed: {},
  usage: null,
  usageGrants: null,
  usageModels: null,
  usagePanelOpen: false,
  usageNotice: null,

  setBoot: (given, error = null, canRetry = false) => set((state) => {
    const boot = given && bootAsKept(given);
    return {
      boot, bootError: error, canRetry, frameSlow: false, bootGen: state.bootGen + 1,
      pageReady: !boot?.pending && (!boot?.page || !!boot.empty || !!boot.problem),
      report: {}, rememberedChrome: boot && (boot.pending || (boot.page && !boot.empty && !boot.problem)) ? restoreSlots(boot.id) : {},
    };
  }),
  setFrameLoading: () => set({ report: {}, pageReady: false }),
  setPageReady: (pageReady) => set({ pageReady }),
  setFrameSlow: (frameSlow) => set({ frameSlow }),
  setArtifact: (artifact) => set({ artifact }),
  mergeArtifact: (patch) => {
    const current = get().artifact;
    if (current) set({ artifact: { ...current, ...patch } });
  },
  setReport: (report) => set((state) => {
    const rememberedChrome = rememberSlots(report, state.rememberedChrome);
    if (state.boot && rememberedChrome !== state.rememberedChrome) {
      try {
        const key = `oa-shell-chrome:${state.boot.id}`;
        if (rememberedChrome.history || rememberedChrome.comments) sessionStorage.setItem(key, JSON.stringify(rememberedChrome));
        else sessionStorage.removeItem(key);
      } catch { /* Storage-restricted tabs keep these slots in memory. */ }
    }
    return {
      report, rememberedChrome,
      ...(state.exportWanted && state.shareOpen && hasExportTab(report) && { shareTab: 'export', exportWanted: false }),
    };
  }),
  setHost: (host) => set({ host }),
  setLibrary: (library) => set({ library }),
  setLibraryFailed: (libraryFailed) => set({ libraryFailed }),
  setBarHidden: (barHidden) => set({ barHidden }),
  setMenuOpen: (menuOpen) => set(menuOpen ? { menuOpen, shareOpen: false } : { menuOpen }),
  openShare: (tab, options) =>
    set((state) => {
      const exportNow = tab === 'export' && hasExportTab(state.report);
      return {
        shareOpen: true,
        menuOpen: false,
        shareTab: exportNow ? 'export' : 'share',
        shareDetails: null,
        exportWanted: tab === 'export' && !exportNow && !!options?.wait,
        share: state.shareOpen ? state.share : { ...EMPTY_SHARE, view: state.share.view, unsupported: state.share.unsupported },
      };
    }),
  closeShare: () => set({ shareOpen: false, shareDetails: null, exportWanted: false }),
  openDetails: (details) =>
    set((state) => ({
      shareOpen: true,
      menuOpen: false,
      shareDetails: details,
      shareTab: 'share',
      exportWanted: false,
      share: state.shareOpen ? state.share : { ...EMPTY_SHARE, view: state.share.view, unsupported: state.share.unsupported },
    })),
  closeDetails: () => set({ shareDetails: null }),
  setShareTab: (tab) => set((state) => ({ shareTab: tab === 'export' && !hasExportTab(state.report) ? 'share' : tab, exportWanted: false })),
  patchShare: (patch) => set((state) => ({ share: { ...state.share, ...patch } })),
  patchPublish: (patch) => set((state) => ({ publish: { ...state.publish, ...patch } })),
  patchWebShare: (patch) => set((state) => ({ webShare: { ...state.webShare, ...patch } })),
  patchSharing: (patch) => set((state) => ({ sharing: { ...state.sharing, ...patch } })),
  setAskOpen: (askOpen, options) => set({ askOpen, askByPerson: askOpen && !!options?.byPerson }),
  setSent: (sent) => set({ sent }),
  setAskStatus: (askStatus) => set({ askStatus }),
  setRenaming: (renaming) => set({ renaming, menuOpen: false }),
  setConfirmingDelete: (confirmingDelete) => set({ confirmingDelete }),
  closePopups: () => set({ menuOpen: false, shareOpen: false, shareDetails: null, exportWanted: false }),
  addGrantAsk: (event) => set((state) => {
    const grantAsks = state.boot ? withAsk(state.grantAsks, event, state.boot.id) : state.grantAsks;
    return grantAsks === state.grantAsks ? {} : { grantAsks };
  }),
  removeGrantAsks: (ids) => set((state) => {
    const grantAsks = withoutAsks(state.grantAsks, ids);
    return grantAsks === state.grantAsks ? {} : { grantAsks };
  }),
  setSampleUsed: (event) => set((state) => ({
    sampleUsed: { ...state.sampleUsed, [event.artifactId]: event },
    usageNotice: state.boot ? noticeOnEvent(state.usageNotice, event, state.boot.id) : state.usageNotice,
  })),
  setUsage: (usage) => set({ usage }),
  setUsageGrants: (usageGrants) => set({ usageGrants }),
  setUsageModels: (usageModels) => set({ usageModels }),
  setUsagePanelOpen: (usagePanelOpen) => set(usagePanelOpen ? { usagePanelOpen, menuOpen: false, shareOpen: false } : { usagePanelOpen }),
  setUsageNotice: (usageNotice) => set({ usageNotice }),
}));

/** The boot, for components that render only once it is known. */
export function useBoot(): ShellBoot {
  const boot = useShell((state) => state.boot);
  if (!boot) throw new Error('The Shell rendered before its boot.');
  return boot;
}
