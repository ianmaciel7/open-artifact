/** The three sandboxed preloads expose data-only APIs, shared with their pages and IPC handlers. */
import type { EmbedSavedState } from '@openartifactsai/harness-kit/embed';
import type { AgentsAnswer, AgentsRequest, AgentsView } from './agent-apps.ts';
import type { AppUpdateAction, AppUpdateView } from './app-update.ts';
import type { ArtifactList, DeleteAnswer, FolderCreateOptions, FolderList, FolderPatch, ImportedArtifact, PageArtifact, PageFolder, SettingsCall } from '@openartifactsai/library-page';
import type { FolderProgressEvent } from '@openartifactsai/protocol';
import type { ChangelogAnswer } from '@openartifactsai/library-page/library';
import type { ArtifactWindowSnapshot } from './artifact-window.ts';
import type { InstallOutcome, InstalledAppState, RebuildOptions } from './installed-app-types.ts';
import type { InstalledApps } from './installed-apps.ts';
import type { MenuSnapshot } from './menu.ts';
import type { moveArtifact } from './move.ts';
import type { RuntimeUpdates, RuntimeView } from './runtime.ts';
import type { Servers, ServersView } from './servers.ts';
import type { Service, ServiceView } from './service.ts';
import type { SettingsValues } from './settings.ts';
import type { TabSnapshot, TabsSnapshot } from './tabs.ts';
import type { ArtifactAppState, NoticeData, Reply, Unsubscribe } from './types.ts';
export type DesktopCommandValue =
  | boolean
  | number
  | { id: string }
  | { id: string; root: string }
  | Awaited<ReturnType<typeof moveArtifact>>
  | { counts: Record<'ok' | 'warn' | 'fail' | 'n/a', number>; ok: boolean }
  | { error: string }
  | null;
export type QuestionKind = 'close' | 'quit' | 'reload';
export interface DesktopQuestion {
  id: string;
  kind: QuestionKind;
  names: string[];
}
export interface SettingsSnapshot {
  theme: SettingsValues['theme'];
  locale: SettingsValues['locale'];
  choices: { theme: readonly SettingsValues['theme'][]; locale: readonly SettingsValues['locale'][] };
  forced: { theme: string | null; locale: string | null };
  running: { theme: string; locale: string; language: string };
  restartNeeded: boolean;
  artifactsFolder: string;
  libraryFolder: string;
  home: string;
  versions: { app: string; electron: string; chrome: string; runtime: string | null };
}
export interface DesktopState extends TabsSnapshot {
  canBack: boolean;
  canForward: boolean;
  sidebarCollapsed: boolean;
  look: { theme: 'light' | 'dark'; platform: NodeJS.Platform; locale: 'en' | 'zh' };
  settings: SettingsSnapshot;
  service: ServiceView['state'];
  thumbnails: boolean;
  ask: DesktopQuestion | null;
  overlay: boolean;
}
export type PageCommand =
  | { name: 'new-dialog' | 'import-link' | 'service' | 'servers'; arg?: never }
  /** The home tab's Agent plugins page. */
  | { name: 'agents'; arg?: never }
  /** The home tab's settings view, at `section` (General when none). */
  | { name: 'settings'; arg?: { section: string } }
  | { name: 'install-app'; arg: { id: string } }
  | { name: 'toast'; arg: { message: string; kind?: 'info' | 'error' } }
  /** The home tab's library at a folder (null: its top level): back and forward over the folders the person opened. */
  | { name: 'open-folder'; arg: { id: string | null } };
export type LibraryChange =
  | { type: 'connected' | 'disconnected' | 'types/changed' | 'folders/changed' }
  | { type: 'artifacts/changed'; id: string; removed: boolean }
  /** Where a folder's send to a site stands (the daemon's Library event stream). */
  | FolderProgressEvent;
type Result<T extends (...args: never[]) => unknown> = Awaited<ReturnType<T>>;
export interface ServiceResults {
  restart: Result<Service['restart']>;
  stop: Result<Service['stop']>;
  start: Result<Service['start']>;
  'restart-type': Result<Service['restartType']>;
  logs: boolean;
  'reveal-home': boolean;
  doctor: Result<Service['runDoctor']>;
  others: Result<Service['others']>;
}
export interface RuntimeResults {
  check: Result<RuntimeUpdates['check']>;
  update: Result<RuntimeUpdates['update']>;
  later: void;
  reopen: void;
  close: void;
  checking: Result<RuntimeUpdates['setChecking']>;
}
export interface ServerArguments {
  add: { host: string; name?: string; insecure?: boolean };
  cancel: undefined;
  dismiss: undefined;
  default: { name: string };
  publish: { on: boolean };
  'answer-ask': { on: boolean };
  remove: { name: string; force?: boolean };
  home: { name: string };
  'approve-page': undefined;
  'open-in-desktop': { on: boolean };
}
export interface ServerResults {
  add: Result<Servers['add']>;
  cancel: boolean;
  dismiss: void;
  default: Result<Servers['setDefault']>;
  publish: Result<Servers['setPublish']>;
  'answer-ask': Result<Servers['answerAsk']>;
  remove: Result<Servers['remove']>;
  home: { id: string };
  'approve-page': boolean;
  'open-in-desktop': ServersView;
}
export interface TabInfo {
  kind: TabSnapshot['kind'];
  server: string | null;
  url: string;
  partition: string;
  preload: string | null;
  preloads: string[];
  sandbox: boolean;
  nodeIntegration: boolean;
  ticket: string | null;
  /** The view's bounds, the window's content bounds, and whether its page is in HTML full screen (and the window). */
  bounds: { x: number; y: number; width: number; height: number };
  content: { x: number; y: number; width: number; height: number };
  htmlFullScreen: boolean;
  windowFullScreen: boolean;
}
export interface BlockedRequest {
  session: string;
  url: string;
  type: string;
}
export interface Handoff {
  to: string;
  what: 'artifact' | 'library';
  id: string | null;
  home: string;
  exe: string | null;
}
export interface ArtifactAppInfo extends ArtifactWindowSnapshot {
  windowTitle: string;
  home: string;
  installId: string;
  artifactId: string;
  harness: string;
  handoffs: Handoff[];
  bundlePath: string | null;
  launch: string;
  view: ArtifactAppState;
  daemonExe: string;
  runtimeDir: string;
  locale: string;
  theme: string;
  page: Omit<TabInfo, 'kind' | 'server' | 'preloads' | 'bounds' | 'content' | 'htmlFullScreen' | 'windowFullScreen'> | null;
}
export interface DesktopBridge {
  open(ref: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  select(id: string): Promise<boolean>;
  /** Puts an artifact tab at `index` among the artifact tabs (the home page not counted). */
  move(id: string, index: number): Promise<boolean>;
  close(id: string): Promise<boolean>;
  reload(id: string): Promise<boolean>;
  back(): Promise<boolean>;
  forward(): Promise<boolean>;
  setSidebarCollapsed(collapsed: boolean): Promise<boolean>;
  setOverlay(on: boolean): Promise<boolean>;
  /** The library folder the home tab shows (null: the top level), for back and forward. */
  setHomeFolder(id: string | null): Promise<boolean>;
  settings: {
    get(): Promise<SettingsSnapshot>;
    set<K extends 'theme' | 'locale' | 'artifactsFolder'>(name: K, value: SettingsValues[K]): Promise<SettingsSnapshot>;
    chooseFolder(): Promise<SettingsSnapshot>;
    revealHome(): Promise<boolean>;
  };
  relaunch(): Promise<boolean>;
  service: {
    get(refresh?: boolean): Promise<ServiceView>;
    do<K extends keyof ServiceResults>(act: K, arg?: string): Promise<Reply<ServiceResults[K]>>;
    onChange(listener: (view: ServiceView) => void): Unsubscribe;
  };
  runtime: {
    get(refresh?: boolean): Promise<RuntimeView>;
    do<K extends keyof RuntimeResults>(act: K, arg?: boolean): Promise<Reply<RuntimeResults[K]>>;
    onChange(listener: (view: RuntimeView) => void): Unsubscribe;
  };
  /**
   * Agent plugins (the window's page of that name): `get(refresh)` the agent apps, their plugins and the skill's
   * copies (`refresh`: the page is on screen, read the list again); `do(request)` an action, a queue (several
   * projects, Update All), a guide, a confirmation, a reveal, a copy or a link, naming apps, actions and copies only as
   * the view gave them (never a path or a command).
   */
  agents: {
    get(refresh?: boolean): Promise<AgentsView>;
    do(request: AgentsRequest): Promise<Reply<AgentsAnswer>>;
    onChange(listener: (view: AgentsView) => void): Unsubscribe;
  };
  /** The library page's release notes: the runtime's version and what it brings; `upcoming`: an offered one's too. */
  changelog(upcoming?: boolean): Promise<ChangelogAnswer | null>;
  updates: {
    get(): Promise<AppUpdateView>;
    do(act: AppUpdateAction, on?: boolean): Promise<Reply<AppUpdateView | boolean>>;
    onChange(listener: (view: AppUpdateView) => void): Unsubscribe;
  };
  servers: {
    get(refresh?: boolean): Promise<ServersView>;
    do<K extends keyof ServerResults>(act: K, arg?: ServerArguments[K]): Promise<Reply<ServerResults[K]>>;
    onChange(listener: (view: ServersView) => void): Unsubscribe;
  };
  onCommand(listener: (command: PageCommand) => void): Unsubscribe;
  apps: {
    state(id: string): Promise<Reply<InstalledAppState>>;
    install(id: string, options?: { confirmedName?: string; allowCopy?: boolean }): Promise<Reply<InstallOutcome>>;
    open(id: string, installId: string): Promise<Reply<Result<InstalledApps['open']>>>;
    reveal(id: string, installId: string): Promise<Reply<boolean>>;
    uninstall(id: string, installId: string): Promise<Reply<Result<InstalledApps['uninstall']>>>;
    refresh(id: string, installId: string, options?: RebuildOptions): Promise<Reply<Result<InstalledApps['refresh']>>>;
    repair(id: string, installId: string, options?: RebuildOptions): Promise<Reply<Result<InstalledApps['repair']>>>;
    forget(id: string, installId: string): Promise<Reply<Result<InstalledApps['forgetRecord']>>>;
  };
  artifactDo(act: 'reveal' | 'move' | 'relocate', id: string): Promise<Reply<DesktopCommandValue>>;
  answer(id: string, yes: boolean): Promise<boolean>;
  test: {
    command(name: string, arg?: unknown): Promise<Reply<DesktopCommandValue>>;
    saved(id: string, saved: EmbedSavedState | null): Promise<boolean>;
    pickNext(path: string): Promise<number>;
    openUrl(url: string): Promise<boolean>;
    quit(force?: boolean): Promise<boolean>;
    closeWindow(): Promise<boolean>;
    menu(): Promise<MenuSnapshot[] | null>;
    notice(): Promise<{ id: string | null; name: string; where: string; kind: NoticeData['kind']; visible: boolean } | null>;
    blocked(): Promise<BlockedRequest[]>;
    downloads(): Promise<string>;
    tabInfo(id: string): Promise<TabInfo | null>;
    servers(): Promise<{ view: ServersView; servers: string[] }>;
    /** The next artifact load fails after its view is attached. */
    failNextLoad(): Promise<boolean>;
    /** The views in the window, and how many of them belong to a tab. */
    views(): Promise<{ children: number; tabViews: number }>;
    /** Opens `origin` as a site tab. Test mode only. */
    probeSite(origin: string): Promise<string>;
    appsHold(step: string): Promise<boolean>;
    appsRelease(): Promise<boolean>;
  };
  focus(): Promise<boolean>;
  state(): Promise<DesktopState | null>;
  onState(listener: (state: DesktopState) => void): Unsubscribe;
  library: {
    list(): Promise<Reply<ArtifactList>>;
    update(id: string, patch: { title?: string; pinned?: boolean }): Promise<Reply<PageArtifact>>;
    remove(id: string): Promise<Reply<DeleteAnswer>>;
    restore(trash: string): Promise<Reply<PageArtifact>>;
    duplicate(id: string, options?: { title?: string; folderId?: string | null }): Promise<Reply<PageArtifact>>;
    /**
     * A copy of an artifact shared to the web or of a design canvas, a slide deck, a design system or a page shared on
     * claude.ai, from its link, with the daemon's `notes` when it left something out; a failure carries the daemon's code.
     */
    importLink(url: string): Promise<Reply<ImportedArtifact>>;
    /** A new artifact of `type`, filed in the library folder `folderId` when given (the folder the page shows). */
    create(type: string, title?: string, folderId?: string | null): Promise<Reply<{ id: string; title: string }>>;
    /**
     * The library's folders: each answers `{ ok, value }` or `{ ok: false, error, code? }`, the code the daemon's
     * (`folder_name_invalid`, `not_found`, `folder_stale`, …), which the page says in its own words.
     */
    folders: {
      list(): Promise<Reply<FolderList>>;
      create(name: string, parentId: string | null, options?: FolderCreateOptions): Promise<Reply<PageFolder>>;
      update(id: string, patch: FolderPatch, etag?: string): Promise<Reply<PageFolder>>;
      remove(id: string, options?: { etag?: string; contents?: 'up' }): Promise<Reply<boolean>>;
      move(what: { kind: 'artifact' | 'folder'; id: string }, to: string | null, from?: string | null, options?: { confirm?: string; publish?: boolean }): Promise<Reply<boolean>>;
      /** A folder's suggestions and sharing (`FOLDER_ROUTES`), by route name, answered with the daemon's JSON. */
      call(route: string, init?: SettingsCall): Promise<Reply<unknown>>;
    };
    capture(id: string, type: string): Promise<Reply<Uint8Array<ArrayBuffer>>>;
    saveThumbnail(id: string, version: string, jpeg: Uint8Array<ArrayBuffer>): Promise<Reply<string | null>>;
    copy(text: string): Promise<Reply<boolean>>;
    /** A route of the settings view's table (`SETTINGS_ROUTES`, less `runtime.update`), answered with its JSON. */
    settings(route: string, init?: SettingsCall): Promise<Reply<unknown>>;
    onEvent(listener: (event: LibraryChange) => void): Unsubscribe;
  };
}
export interface ArtifactAppBridge {
  state(): Promise<ArtifactAppState>;
  onState(listener: (view: ArtifactAppState) => void): Unsubscribe;
  act(id: string): Promise<boolean>;
  answer(id: string, yes: boolean): Promise<boolean>;
  test: {
    command(name: string, arg?: unknown): Promise<Reply<boolean | number>>;
    menu(): Promise<MenuSnapshot[] | null>;
    info(): Promise<ArtifactAppInfo>;
    saved(saved: EmbedSavedState | null): Promise<boolean>;
    closeWindow(): Promise<boolean>;
    quit(force?: boolean): Promise<boolean>;
  };
}
export interface NoticeBridge {
  onShow(listener: (notice: NoticeData | null) => void): void;
  ready(): void;
  reveal(id: string): void;
  dismiss(): void;
  hover(on: boolean): void;
}

/** Request/response signatures are the same on the main and preload sides. */
export interface DesktopIpc {
  'desktop:open': DesktopBridge['open'];
  'desktop:select': DesktopBridge['select'];
  'desktop:move': DesktopBridge['move'];
  'desktop:close': DesktopBridge['close'];
  'desktop:reload': DesktopBridge['reload'];
  'desktop:back': DesktopBridge['back'];
  'desktop:forward': DesktopBridge['forward'];
  'desktop:sidebar': DesktopBridge['setSidebarCollapsed'];
  'desktop:overlay': DesktopBridge['setOverlay'];
  'desktop:home-folder': DesktopBridge['setHomeFolder'];
  'desktop:settings': DesktopBridge['settings']['get'];
  'desktop:setting': DesktopBridge['settings']['set'];
  'desktop:choose-folder': DesktopBridge['settings']['chooseFolder'];
  'desktop:reveal-home': DesktopBridge['settings']['revealHome'];
  'desktop:relaunch': DesktopBridge['relaunch'];
  'desktop:service': DesktopBridge['service']['get'];
  'desktop:service-do': DesktopBridge['service']['do'];
  'desktop:runtime': DesktopBridge['runtime']['get'];
  'desktop:runtime-do': DesktopBridge['runtime']['do'];
  'desktop:agents': DesktopBridge['agents']['get'];
  'desktop:agents-do': DesktopBridge['agents']['do'];
  'desktop:changelog': DesktopBridge['changelog'];
  'desktop:updates': DesktopBridge['updates']['get'];
  'desktop:updates-do': DesktopBridge['updates']['do'];
  'desktop:servers': DesktopBridge['servers']['get'];
  'desktop:servers-do': DesktopBridge['servers']['do'];
  'desktop:apps.state': DesktopBridge['apps']['state'];
  'desktop:apps.install': DesktopBridge['apps']['install'];
  'desktop:apps.open': DesktopBridge['apps']['open'];
  'desktop:apps.reveal': DesktopBridge['apps']['reveal'];
  'desktop:apps.uninstall': DesktopBridge['apps']['uninstall'];
  'desktop:apps.refresh': DesktopBridge['apps']['refresh'];
  'desktop:apps.repair': DesktopBridge['apps']['repair'];
  'desktop:apps.forget': DesktopBridge['apps']['forget'];
  'desktop:artifact-do': DesktopBridge['artifactDo'];
  'desktop:answer': DesktopBridge['answer'];
  'desktop:focus': DesktopBridge['focus'];
  'desktop:state': DesktopBridge['state'];
  'library:list': DesktopBridge['library']['list'];
  'library:update': DesktopBridge['library']['update'];
  'library:remove': DesktopBridge['library']['remove'];
  'library:restore': DesktopBridge['library']['restore'];
  'library:duplicate': DesktopBridge['library']['duplicate'];
  'library:import-link': DesktopBridge['library']['importLink'];
  'library:create': (request: { type: string; title?: string; folderId?: string }) => ReturnType<DesktopBridge['library']['create']>;
  'library:folders': DesktopBridge['library']['folders']['list'];
  'library:folders.create': DesktopBridge['library']['folders']['create'];
  'library:folders.update': DesktopBridge['library']['folders']['update'];
  'library:folders.delete': DesktopBridge['library']['folders']['remove'];
  'library:folders.move': DesktopBridge['library']['folders']['move'];
  'library:folders.call': DesktopBridge['library']['folders']['call'];
  'library:capture': DesktopBridge['library']['capture'];
  'library:save-thumbnail': DesktopBridge['library']['saveThumbnail'];
  'library:copy': DesktopBridge['library']['copy'];
  'library:settings': DesktopBridge['library']['settings'];
  'test:command': DesktopBridge['test']['command'];
  'test:saved': DesktopBridge['test']['saved'];
  'test:pick-next': DesktopBridge['test']['pickNext'];
  'test:open-url': DesktopBridge['test']['openUrl'];
  'test:quit': DesktopBridge['test']['quit'];
  'test:close-window': DesktopBridge['test']['closeWindow'];
  'test:menu': DesktopBridge['test']['menu'];
  'test:notice': DesktopBridge['test']['notice'];
  'test:blocked': DesktopBridge['test']['blocked'];
  'test:downloads': DesktopBridge['test']['downloads'];
  'test:tab-info': DesktopBridge['test']['tabInfo'];
  'test:servers': DesktopBridge['test']['servers'];
  'test:fail-next-load': DesktopBridge['test']['failNextLoad'];
  'test:views': DesktopBridge['test']['views'];
  'test:probe-site': DesktopBridge['test']['probeSite'];
  'test:apps-hold': DesktopBridge['test']['appsHold'];
  'test:apps-release': DesktopBridge['test']['appsRelease'];
}
export interface ArtifactAppIpc {
  'artifact-app:state': ArtifactAppBridge['state'];
  'artifact-app:act': ArtifactAppBridge['act'];
  'artifact-app:answer': ArtifactAppBridge['answer'];
  'test:command': ArtifactAppBridge['test']['command'];
  'test:menu': ArtifactAppBridge['test']['menu'];
  'test:artifact-app': ArtifactAppBridge['test']['info'];
  'test:saved': ArtifactAppBridge['test']['saved'];
  'test:close-window': ArtifactAppBridge['test']['closeWindow'];
  'test:quit': ArtifactAppBridge['test']['quit'];
}
