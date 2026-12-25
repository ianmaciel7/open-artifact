/**
 * The Shell's two postMessage protocols (`@openartifactsai/protocol`'s
 * `shell.ts`):
 *
 * - **chrome**, with the page in the `open-artifacts-shell` frame: `chrome_hello` on
 *   every load (with what the Shell draws: save state, page actions,
 *   export formats, the share notice), `chrome_report` back, `chrome_cmd`
 *   from the bar's buttons, `chrome_exports` for a v1 page's Export tab,
 *   `chrome_export` for what became of an `export_format`, `chrome_rename`
 *   for whether a `rename` was saved, `dev_refocus` when the page's Dev panel
 *   (opened from the bar's Dev button, `chrome_cmd {cmd: 'dev'}`) closes with the focus in it,
 *   `files_changed` (the frame reloads unless the page answers
 *   `files_changed_ok` within a second), and `clipboard_write` /
 *   `clipboard_data` / `clipboard_done` (`clipboard.ts`);
 * - `frame_denied` from the page's server, when it refused the frame: the
 *   Shell asks for the page's address again once (`actions.ts`);
 * - **capability broker**, also with the page: `cap_want`/`cap` from the
 *   page's `window.openartifacts`, run by `broker.ts` against the page's
 *   backend and answered with `cap_grant`/`cap_r`/`cap_ack`/`cap_ev`;
 * - **host**, with the app that embeds the Shell: `shell_hello` to `*` on
 *   load, `host_hello` back, then `shell_ready`, `new_session`,
 *   `open_session`, `close`, `comment_summon`, `place`, `open_external`,
 *   `saved_file` and `saved` (the page's save state, after `shell_ready` and
 *   on each change) to the host's origin; the host may send `goto` with a
 *   place, and `host_hello` again when its theme changes. `host_hello` is
 *   taken only from an origin a connected adapter declared
 *   (`caps.open.origins`, read from `/api/open-artifacts.embed` each time; a
 *   failed read keeps the last list read, and only the last hello counts);
 *   while no adapter declared any, any parent is taken as before but gets no
 *   prompt or comment text, links or saved files (`toHostMessage`). A Shell
 *   opened as a top-level view (`?oa_view=<ticket>`, no parent) speaks the
 *   same protocol through the daemon instead (`view-channel.ts`).
 *
 * The page and the host may be older than the rename (a type server on an older SDK, a host page on an older
 * `harness-kit`): what goes to them carries the envelope under both keys, and what comes with `openArtifact` only is
 * read as `openArtifacts` (`legacy-wire.ts`).
 */

import { copyGivenLink, copySelectionLink, frameDenied } from './actions.ts';
import { DOC_FRAGMENT, ELEMENT_FRAGMENT, HOST_PROTOCOL, SLIDE_FRAGMENT, pinHostTheme } from '@openartifactsai/protocol';
import type { ChromeCommand, ChromeExportItem, ChromeExportState, ChromeRenameState, PageToShell, ShellToHost, ShellToPage } from '@openartifactsai/protocol';
import { CHROME_DRAWS, CHROME_READY_TIMEOUT_MS, adoptLegacyEnvelope, isShellMessage, withLegacyEnvelope } from '@openartifactsai/protocol';
import { toast } from '@openartifactsai/ui';
import { mayComment, roleOf } from '../lib/cloud.ts';
import { hostsForHellos } from '../lib/host-origins.ts';
import { t } from '../lib/i18n.ts';
import { call as brokerCall, setSavedFileListener, want as brokerWant, type PagePost } from './broker.ts';
import { browserClipboard, createClipboardRelay } from './clipboard.ts';
import {
  FRAME_LOAD_TIMEOUT_MS, FRAME_READY_FALLBACK_MS, RENAME_TIMEOUT_MS, actionOf, exportRequestId, frameDeniedReason,
  hostOf, hostVerdict, inlineView, normalizeReport, readyOnLoad, renameAnswer, sheetPageFragment, showsComments,
  savedMessage, toHostMessage, unansweredRename, type ExportEntry, type HostInfo,
} from './model.ts';
import { gotoCommand, placeOf } from './place.ts';
import { onSamplePermission } from './sample-permission.ts';
import { onSampleCall } from './site-sample.ts';
import { useShell } from './store.ts';
import { onTranslateStatus, onTranslateText, resetTranslation, startProbing } from './translate.ts';
import { startViewChannel, viewSend } from './view-channel.ts';

/** The `saved` message the host last got (JSON), so it hears only changes; `null` after a new `host_hello`. */
let lastSaved: string | null = null;
/** The page's frame, while mounted. */
let frame: HTMLIFrameElement | null = null;
/** The page's origin: chrome messages go only there. */
let pageOrigin = location.origin;
// An async editor can attach its message listener after the iframe's load event.
let helloOnFirstReport = false;
let linkedDesignPage: string | null | undefined;
/** The frame's current document fired `load`. */
let loaded = false;
/** The frame's current document sent a `chrome_report` (it can come before `load`). */
let hasReport = false;
/** Shows a page that never reported, a moment after its `load`. */
let readyTimer: ReturnType<typeof setTimeout> | undefined;
/** Shows a page that reported `ready: false` and never followed up ({@link CHROME_READY_TIMEOUT_MS}). */
let coverTimer: ReturnType<typeof setTimeout> | undefined;
/** Ends the watch of a new frame whose first document has neither loaded nor reported ({@link FRAME_LOAD_TIMEOUT_MS}). */
let endLoadWatch: (() => void) | undefined;
/** The frame's current document has been shown: a later `ready: false` no longer covers it. */
let shown = false;
/**
 * The Shell reloaded the frame and its next `load` has not come: the old document is still there (it may report once
 * more as it unloads, flushing its edits), so reports are left for the new one's answer to `chrome_hello`.
 */
let leaving = false;
/** Export requests waiting for `chrome_exports`, by id. */
const exportsWaiting = new Map<string, (items: ChromeExportItem[]) => void>();
let exportSeq = 0;
/** `export_format` requests in flight, by request id: what the toast names, and whether it prints. */
const formatsWaiting = new Map<string, { label: string; prints: boolean }>();
/** `rename` requests waiting for `chrome_rename`, by request id. */
const renamesWaiting = new Map<string, (state: ChromeRenameState) => void>();
/** The declared-host list for each `host_hello`, in order (`lib/host-origins.ts`). */
const helloHosts = hostsForHellos();
/** The page's last reported place, for a host that says hello later or asks for an unknown one. */
let place: string | null = null;
/** Pending reload after `files_changed`, cleared by `files_changed_ok`. */
let filesTimer: ReturnType<typeof setTimeout> | null = null;

/** Writes the clipboard for the page, where this browser can. */
const clipboardEnv = browserClipboard();
const clipboard = clipboardEnv
  ? createClipboardRelay(clipboardEnv, (id, error) => toPage({ openArtifacts: 'clipboard_done', id, ...(error === undefined ? {} : { error }) }))
  : null;

/** The Shell runs inside another window. */
export const embedded = window.parent !== window;
/**
 * This Shell holds a view ticket (or its key): its host is the adapter, through the daemon, even inside a frame (a
 * host page whose origin cannot be declared, such as a `file://` app, frames the ticketed `embed_url`). The parent
 * frame is then no host: it is neither greeted nor heard.
 */
let viaView = false;

function clearReadyTimers(): void {
  clearTimeout(readyTimer);
  clearTimeout(coverTimer);
  readyTimer = coverTimer = undefined;
}

function stopLoadWatch(): void {
  endLoadWatch?.();
  endLoadWatch = undefined;
  if (useShell.getState().frameSlow) useShell.getState().setFrameSlow(false);
}

/**
 * Watches a new frame: with no `load` and no report there is nothing else to lift its cover. Only time the tab is
 * visible counts, on the monotonic clock: hiding the tab keeps what is left for later. Then the Shell says the page is
 * slow, with Try again, and leaves the frame loading: a `load` or a report that comes later still shows the page.
 */
function watchLoad(): void {
  let left = FRAME_LOAD_TIMEOUT_MS;
  /** When the running stretch of visible time began; `undefined` while the tab is hidden. */
  let since: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expire = (): void => {
    // Hidden with `visibilitychange` still to come: that pauses, and the rest runs out once the tab shows.
    if (document.visibilityState === 'hidden') return;
    stopLoadWatch();
    useShell.getState().setFrameSlow(true);
  };
  const follow = (): void => {
    clearTimeout(timer);
    if (since !== undefined) left -= performance.now() - since;
    since = undefined;
    if (document.visibilityState === 'hidden') return;
    since = performance.now();
    timer = setTimeout(expire, Math.max(left, 0));
  };
  document.addEventListener('visibilitychange', follow);
  endLoadWatch = () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', follow);
  };
  follow();
}

/** A new document is coming into the frame: forget the old one's report and, unless `cover` is false, cover it. */
function beginNavigation(cover = true): void {
  clearReadyTimers();
  resetTranslation();
  hasReport = loaded = shown = leaving = false;
  if (cover) useShell.getState().setFrameLoading();
  else useShell.getState().setReport({});
}

/** Shows the frame's document: the cover goes, and stays gone until a new document comes. */
function showPage(): void {
  clearReadyTimers();
  stopLoadWatch();
  shown = true;
  leaving = false;
  useShell.getState().setPageReady(true);
}

/** The page frame's size on screen, CSS pixels; `null` without a frame. */
export function frameSize(): { width: number; height: number } | null {
  return frame ? { width: frame.clientWidth, height: frame.clientHeight } : null;
}

/** Registers the page's frame (or `null` when it unmounts) and the origin it is served from. */
export function attachFrame(element: HTMLIFrameElement | null, origin: string): void {
  if (frame === element && origin === pageOrigin) return;
  clearReadyTimers();
  // The pending fallback belongs to the departing frame, never its replacement.
  if (filesTimer) clearTimeout(filesTimer);
  filesTimer = null;
  stopLoadWatch();
  leaving = false;
  frame = element;
  pageOrigin = origin;
  if (element) {
    beginNavigation();
    watchLoad();
  } else resetTranslation();
}

/**
 * The frame loaded. A later `load` is a new document (the page navigated or reloaded itself): cover it again and say
 * hello, which the new document answers with its whole report (what it sent before this `load` cannot be told from
 * the old document's, so it waits for that answer). A report can come before the first `load`; a page that sent none
 * shows on `load` ({@link readyOnLoad}) or a moment after it. A page that shows on `load` never reports, so its new
 * documents show at once, without a cover between.
 */
export function frameLoaded(): void {
  if (!frame) return;
  const store = useShell.getState();
  const showsOnLoad = readyOnLoad(store.boot?.pageKind ?? null);
  if (loaded) beginNavigation(!showsOnLoad);
  stopLoadWatch();
  loaded = true;
  leaving = false;
  formatsWaiting.clear();
  clipboard?.clear();
  helloOnFirstReport = true;
  sendChromeHello();
  if (hasReport) return;
  const showUnreportedPage = (): void => {
    store.setReport({});
    showPage();
  };
  if (showsOnLoad) showUnreportedPage();
  else readyTimer = setTimeout(showUnreportedPage, FRAME_READY_FALLBACK_MS);
}

function sendChromeHello(): void {
  const { boot, host, barHidden } = useShell.getState();
  const standaloneDesign = boot?.type === 'design' && boot.typeServer;
  // With no bar there is no Dev button here: `dev` is left out, and the page's frame shows its own.
  const noBar = barHidden || (!!boot && inlineView(boot, location.href, embedded));
  const theme = host?.theme;
  toPage({ openArtifacts: 'chrome_hello', draws: CHROME_DRAWS.filter(draw => !(draw === 'actions' && standaloneDesign) && !(draw === 'dev' && noBar)), ...(clipboard ? { clipboard: true } : {}), ...(theme ? { theme } : {}) });
}

/** Sends a chrome message to the page. */
export function toPage(message: ShellToPage): void {
  frame?.contentWindow?.postMessage(withLegacyEnvelope(message), pageOrigin);
}

/** Sends a broker answer to the page (with transferables). */
const toPageCap: PagePost = (message, transfer) => {
  frame?.contentWindow?.postMessage(withLegacyEnvelope(message), { targetOrigin: pageOrigin, ...(transfer ? { transfer } : {}) });
};

/** Sends a `chrome_cmd` to the page. */
export function command(cmd: ChromeCommand): void {
  toPage({ openArtifacts: 'chrome_cmd', ...cmd });
}

/** What the bar's Dev button is marked with, so the focus can be given back to it ({@link showDev}, `dev_refocus`). */
export const DEV_BUTTON = 'data-shell-dev';

/**
 * Brings the Dev panel's own window, which the page opened, to the front. Opening a window by the name it has shows that
 * one and loads nothing in it. A name that is gone makes an empty window instead: closed at once, and the page, asked
 * for its panel, has it beside itself again.
 */
function frontDevWindow(name: string): void {
  const win = window.open('', name);
  try {
    if (win && !win.document.getElementById('devPanel')) win.close();
  } catch {
    // Of the page's origin, not of this one: the panel's window.
  }
}

/**
 * Opens or closes the page's Dev panel (the bar's Dev button). Opening hands the keyboard focus to the page's frame,
 * where the panel takes it; the panel gives it back with `dev_refocus` when it closes with the focus in it.
 * The Chat pane closes for it: the two together would leave the page little room. `pointer`: the button was clicked,
 * not pressed from the keyboard, so the panel needs no ring around it to show where the focus went.
 * A panel in a browser window of its own takes no room here: the Chat pane stays, and that window comes to the front.
 */
export function showDev(open: boolean, pointer = false): void {
  const { dev } = useShell.getState().report;
  if (!dev) return;
  const takesRoom = open && !dev.window;
  if (open && dev.window) frontDevWindow(dev.window);
  if (takesRoom) useShell.getState().setAskOpen(false);
  command({ cmd: 'dev', open, ...(pointer ? { pointer } : {}) });
  if (takesRoom) frame?.focus();
}

/**
 * Keeps the Dev panel and the Chat pane from being open together, each of which takes its room from the page: the Chat
 * pane opening closes the panel. A panel that opens without the button only came back with the page, as it was left:
 * it closes a Chat pane that opened by itself, and gives way to one the person (or the address) opened. One that comes
 * back from a window of its own, where the Chat pane could be open too, was brought back by the person: it has the room.
 */
function keepOneOpen(state: ReturnType<typeof useShell.getState>, before: ReturnType<typeof useShell.getState>): void {
  // With no bar the Chat pane is not drawn, whatever the store says of it.
  if (state.barHidden || !state.askOpen || !state.report.dev?.open) return;
  if (before.askOpen && before.report.dev?.window) return state.setAskOpen(false);
  if (!before.askOpen || state.askByPerson) {
    // Once for each of the two that opened, not for every report meanwhile.
    if (!before.askOpen || !before.report.dev?.open) command({ cmd: 'dev', open: false });
  } else if (!before.report.dev?.open) state.setAskOpen(false);
}

/** The page's export items, or none after two seconds (or when it reported no exports). */
export function requestExports(): Promise<ChromeExportItem[]> {
  return new Promise((resolve) => {
    if (!useShell.getState().report.exports) return resolve([]);
    const id = `x${++exportSeq}`;
    exportsWaiting.set(id, resolve);
    command({ cmd: 'exports', id });
    setTimeout(() => {
      if (exportsWaiting.delete(id)) resolve([]);
    }, 2000);
  });
}

/** Runs a page action, when the page declares it and it is enabled. */
export function runAction(id: string): void {
  const action = actionOf(useShell.getState().report, id);
  if (action && !action.disabled) command({ cmd: 'action', id });
}

/** Exports one of the page's formats; the page answers with `chrome_export`. */
export function exportFormat(entry: ExportEntry): void {
  if (entry.disabled) return;
  const request = exportRequestId();
  formatsWaiting.set(request, { label: entry.label, prints: entry.prints });
  // A page that never answers leaves nothing behind.
  setTimeout(() => formatsWaiting.delete(request), 15 * 60_000);
  command({ cmd: 'export_format', request, format: entry.format, ...(entry.variant ? { variant: entry.variant } : {}) });
}

/**
 * Renames the artifact through its page (one that keeps its own title) and says whether the page saved the new title.
 * A page that does not answer in time counts as having saved it when the title it reports by then is the new one.
 */
export function renameInPage(title: string): Promise<ChromeRenameState> {
  const request = exportRequestId();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (renamesWaiting.delete(request)) resolve(unansweredRename(useShell.getState().report.title, title));
    }, RENAME_TIMEOUT_MS);
    renamesWaiting.set(request, (state) => {
      clearTimeout(timer);
      resolve(state);
    });
    command({ cmd: 'rename', title, request });
  });
}

/** `chrome_rename`: settles the rename it answers. */
function renameState(request: unknown, state: unknown): void {
  if (typeof request !== 'string') return;
  const settle = renamesWaiting.get(request);
  if (!settle) return;
  renamesWaiting.delete(request);
  settle(renameAnswer(state));
}

const EXPORT_FAILURE: Partial<Record<ChromeExportState, 'exportBusy' | 'exportUnsupported' | 'exportFailed'>> = {
  busy: 'exportBusy',
  unsupported: 'exportUnsupported',
  failed: 'exportFailed',
};

/** `chrome_export`: forgets finished requests and says why one did not run. */
function exportState(request: unknown, state: unknown, reason: unknown): void {
  if (typeof request !== 'string') return;
  const waiting = formatsWaiting.get(request);
  if (waiting === undefined) return;
  if (state === 'started') return;
  formatsWaiting.delete(request);
  const failed = EXPORT_FAILURE[state as ChromeExportState];
  if (!failed) return; // done; declined is the person's own choice
  // Printing has one way to fail that matters to the person: the page was not ready for paper.
  const key = waiting.prints && failed !== 'exportBusy' ? 'printNotReady' : failed;
  const detail = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : '';
  toast.add({ title: t(key, { label: waiting.label }), ...(detail ? { description: detail } : {}) });
}

/** Reloads the page's frame. */
export function reloadPage(): void {
  if (!frame) return;
  beginNavigation();
  leaving = true;
  // The page can stay (its unload was held back, or the reload failed): the cover still goes at the cap.
  coverTimer = setTimeout(showPage, CHROME_READY_TIMEOUT_MS);
  try {
    frame.contentWindow?.location.reload();
  } catch {
    // A cross-origin frame: setting the same address loads it again.
    const src = frame.src;
    frame.src = src;
  }
}

/** The artifact's files changed on disk: tell the page, and reload it unless it says it applied them. */
export function filesChanged(paths: string[]): void {
  if (!frame) return;
  toPage({ openArtifacts: 'files_changed', paths });
  if (filesTimer) clearTimeout(filesTimer);
  filesTimer = setTimeout(() => {
    filesTimer = null;
    reloadPage();
  }, 1000);
}

/**
 * Sends a host message to the host (its origin, or the daemon's view channel), with the artifact's URL, as much of it
 * as the host may have (`toHostMessage`). False when nothing was sent: no host, or not for this one.
 */
export function toHost(message: ShellToHost): boolean {
  const { host, boot } = useShell.getState();
  if (!host || !boot) return false;
  const out = toHostMessage(host, message);
  if (!out) return false;
  if (host.via === 'view') viewSend({ artifact: boot.url, ...out });
  else window.parent.postMessage(withLegacyEnvelope({ artifact: boot.url, ...out }), host.origin);
  return true;
}

/** Opens an address outside the Shell: the declared host opens it by its own rules, else a new browser tab. */
export function openExternal(url: string): void {
  if (/^https?:\/\//i.test(url) && toHost({ openArtifacts: 'open_external', url })) return;
  window.open(url, '_blank', 'noopener');
}

/** Follows the host's colour scheme and accent: the Shell's root, and the page through `chrome_hello`. */
function applyTheme(host: HostInfo): void {
  pinHostTheme(document.documentElement, host.theme);
}

/** A `host_hello` was taken: the Shell answers `shell_ready` and its place. */
function acceptHost(host: HostInfo): void {
  const store = useShell.getState();
  store.setHost(host);
  applyTheme(host);
  if (host.theme) sendChromeHello();
  const boot = store.boot;
  if (!boot) return;
  const ready: ShellToHost = { openArtifacts: 'shell_ready', artifact: boot.url };
  if (host.via === 'view') viewSend(ready);
  else window.parent.postMessage(withLegacyEnvelope(ready), host.origin);
  tellPlace();
  lastSaved = null;
  tellSaved();
}

/** Tells the host the page's save state, when it changed since the host last heard it. */
function tellSaved(): void {
  const message = savedMessage(useShell.getState().report);
  const text = JSON.stringify(message);
  if (text === lastSaved) return;
  if (toHost(message)) lastSaved = text;
}

/** A host's `goto`: the page shows that place, or the Shell says where it is. */
function hostGoto(hash: unknown): void {
  const boot = useShell.getState().boot;
  if (!boot || typeof hash !== 'string') return;
  const cmd = gotoCommand(boot.type, hash);
  if (cmd) command(cmd);
  else tellPlace();
}

function tellPlace(): void {
  const boot = useShell.getState().boot;
  if (boot && place) toHost({ openArtifacts: 'place', artifact: boot.url, hash: place });
}

function onPageMessage(message: PageToShell, event: MessageEvent): void {
  const store = useShell.getState();
  const reported = store.boot ? placeOf(store.boot.type, message) : null;
  if (reported) {
    place = reported;
    tellPlace();
  }
  switch (message.openArtifacts) {
    case 'request_comment_mode':
      if (mayComment(roleOf(store.boot)) && showsComments(store.report) && typeof message.on === 'boolean') {
        const anchor = message.on && typeof message.anchor === 'string' ? message.anchor : undefined;
        command({ cmd: 'comments_mode', on: message.on, ...(anchor ? { anchor } : {}) });
      }
      break;
    case 'copy_slide_link':
      if (store.boot?.type === 'slides' && typeof message.hash === 'string' && SLIDE_FRAGMENT.test(message.hash)) {
        void copyGivenLink(message.hash);
      }
      break;
    case 'copy_element_link':
      if ((store.boot?.type === 'whiteboard' || store.boot?.type === 'design') && typeof message.id === 'string' && ELEMENT_FRAGMENT.test('#element=' + message.id)) {
        void copySelectionLink('#element=' + message.id);
      }
      break;
    case 'copy_sheet_link':
      if (store.boot?.type === 'sheets' && typeof message.page === 'string') {
        void copyGivenLink('#' + new URLSearchParams({ page: message.page }).toString());
      }
      break;
    case 'sheet_page':
      if (store.boot?.type !== 'sheets') break;
      if (message.page !== null && typeof message.page !== 'string') break;
      {
        const hash = message.page ? '#' + new URLSearchParams({ page: message.page }).toString() : '';
        if (location.hash !== hash) history.replaceState(history.state, '', location.pathname + location.search + hash);
      }
      break;
    case 'design_page':
      if (store.boot?.type === 'design' && (message.page === null || typeof message.page === 'string')) {
        const hash = message.page ? '#' + new URLSearchParams({ page: message.page }).toString() : '';
        const preserveLink = ELEMENT_FRAGMENT.test(location.hash) && (linkedDesignPage === undefined || linkedDesignPage === message.page);
        linkedDesignPage = message.page;
        if (location.hash !== hash && !preserveLink) history.replaceState(history.state, '', location.pathname + location.search + hash);
      }
      break;
    case 'doc_place':
      if (store.boot?.type === 'docs' && typeof message.hash === 'string' && DOC_FRAGMENT.test(message.hash)) {
        const url = new URL(location.href);
        url.searchParams.delete('tab');
        url.hash = message.hash;
        if (url.href !== location.href) history.replaceState(history.state, '', url);
      }
      break;
    case 'current_slide':
      // The inline fragment stays on the address, so a reload shows the inline view again.
      if (store.boot?.type === 'slides' && typeof message.hash === 'string' && SLIDE_FRAGMENT.test(message.hash) && location.hash !== message.hash && !inlineView(store.boot, location.href, embedded)) {
        history.replaceState(history.state, '', message.hash);
      }
      break;
    case 'cap_want':
      void brokerWant(message, pageOrigin, toPageCap);
      break;
    case 'cap':
      void brokerCall(message, event, toPageCap);
      break;
    case 'clipboard_write':
      clipboard?.start(message.id, message.types);
      break;
    case 'clipboard_data':
      clipboard?.data(message.id, message.items, message.error);
      break;
    case 'files_changed_ok':
      if (filesTimer) clearTimeout(filesTimer);
      filesTimer = null;
      break;
    case 'frame_denied': {
      // From the frame's own window and origin only (checked in onMessage): the refusal page of its server.
      const reason = frameDeniedReason(message);
      if (reason) frameDenied(reason);
      break;
    }
    case 'chrome_report':
      // From the document the Shell is reloading away from: the new one answers the next `chrome_hello`.
      if (leaving) break;
      if (message.report && typeof message.report === 'object') {
        clearTimeout(readyTimer);
        readyTimer = undefined;
        stopLoadWatch();
        hasReport = true;
        store.setReport(normalizeReport(message.report));
        // The page draws itself: the cover goes, unless it asks for a moment more before it is first shown
        // (`ready: false`, capped at CHROME_READY_TIMEOUT_MS).
        if (message.report.ready !== false || shown) showPage();
        else {
          store.setPageReady(false);
          coverTimer ??= setTimeout(showPage, CHROME_READY_TIMEOUT_MS);
        }
        if (helloOnFirstReport) {
          helloOnFirstReport = false;
          sendChromeHello();
        }
      }
      break;
    case 'chrome_export':
      exportState(message.request, message.state, message.reason);
      break;
    case 'chrome_rename':
      renameState(message.request, message.state);
      break;
    case 'translate_status':
      if (message.status && typeof message.status === 'object') onTranslateStatus(message.status, message.fresh === true);
      break;
    case 'translate_text':
      onTranslateText(message.id, message.texts);
      break;
    case 'dev_refocus':
      // The page's Dev panel closed with the focus in it (Esc, its Close button): back to the button that opened it.
      // Not when the Chat pane opened, which closed it: the focus is the pane's.
      if (store.report.dev && !store.askOpen) document.querySelector<HTMLElement>(`[${DEV_BUTTON}]`)?.focus();
      break;
    case 'sample_permission': {
      const id = message.id;
      void onSamplePermission(message.op, id, (state) => toPage({ openArtifacts: 'sample_permission_r', id, state }));
      break;
    }
    case 'sample_call':
      // A site's page: its inner shell hands this window the call, which only it can make with the viewer's key.
      onSampleCall(message, toPage);
      break;
    case 'chrome_exports': {
      const done = exportsWaiting.get(message.id);
      exportsWaiting.delete(message.id);
      const items = Array.isArray(message.items) ? message.items.filter((item) => item && typeof item.label === 'string') : [];
      done?.(items);
      break;
    }
    default:
      break;
  }
}

function onMessage(event: MessageEvent): void {
  const message: unknown = adoptLegacyEnvelope(event.data);
  if (!isShellMessage(message)) return;
  if (frame && event.source === frame.contentWindow) {
    if (event.origin === pageOrigin) onPageMessage(message as PageToShell, event);
    return;
  }
  if (event.source !== window.parent || !embedded || viaView) return;
  if (message.openArtifacts === 'goto') {
    const host = useShell.getState().host;
    if (!host || host.via !== 'frame' || event.origin !== host.origin) return;
    hostGoto(message.hash);
    return;
  }
  if (message.openArtifacts !== 'host_hello') return;
  const origin = event.origin;
  // Only from an origin a connected adapter declared; while none declared any, as before but without texts.
  void helloHosts().then(({ hosts, latest }) => {
    // A later hello's answer stands: this older one must not undo its theme or its verdict.
    if (!latest) return;
    const verdict = hostVerdict(origin, hosts);
    if (verdict === 'refused') {
      // Taken earlier while no list could be read: it gets nothing more.
      if (useShell.getState().host?.origin === origin) useShell.getState().setHost(null);
      return;
    }
    const host = hostOf(message, origin, verdict === 'declared');
    if (host) acceptHost(host);
  });
}

/** A command from the adapter of this top-level view (through the daemon): its host, declared by its connection. */
function onViewCommand(message: unknown): void {
  if (!isShellMessage(message)) return;
  if (message.openArtifacts === 'goto') {
    if (useShell.getState().host?.via === 'view') hostGoto(message.hash);
    return;
  }
  const host = hostOf(message, 'view', true, 'view');
  if (host) acceptHost(host);
}

/**
 * A press in the page's frame is no event in this window: when the window
 * loses focus to the frame, the open menus and panels close.
 */
function onBlur(): void {
  setTimeout(() => {
    if (frame && document.activeElement === frame) useShell.getState().closePopups();
  });
}

/** The page says leaving now loses work: the browser asks before the Shell unloads. */
function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!useShell.getState().report.leaveLosesWork) return;
  event.preventDefault();
  event.returnValue = '';
}

/** Starts both protocols. Call once the boot is known; returns a function that stops them. */
export function startBridge(): () => void {
  linkedDesignPage = undefined;
  const followPage = (): void => {
    if (useShell.getState().boot?.type === 'docs' && location.hash) command({ cmd: 'goto_doc', hash: location.hash });
    if (useShell.getState().boot?.type === 'sheets') {
      const page = new URLSearchParams(sheetPageFragment(location.hash).slice(1)).get('page');
      if (page) command({ cmd: 'goto_sheet', page });
    }
    if (useShell.getState().boot?.type === 'slides' && SLIDE_FRAGMENT.test(location.hash)) command({ cmd: 'goto_slide', hash: location.hash });
    const type = useShell.getState().boot?.type;
    if (type === 'design' || type === 'whiteboard') {
      const target = gotoCommand(type, location.hash);
      if (target) {
        if (type === 'design') linkedDesignPage = undefined;
        command(target);
      }
    }
  };
  window.addEventListener('hashchange', followPage);
  window.addEventListener('message', onMessage);
  window.addEventListener('blur', onBlur);
  window.addEventListener('beforeunload', onBeforeUnload);
  const stopOneOpen = useShell.subscribe(keepOneOpen);
  const boot = useShell.getState().boot;
  const hello: ShellToHost | null = boot ? { openArtifacts: 'shell_hello', version: boot.version, protocol: HOST_PROTOCOL, artifact: boot.url, id: boot.id, title: boot.title, type: boot.type } : null;
  // A view the adapter opened (top-level, or framed by a host that cannot be declared): the same protocol through the
  // daemon. Only a Shell with a ticket or its key has one; any other framed Shell greets its parent.
  const stopView = boot && hello ? startViewChannel(boot.id, { onCommand: onViewCommand, onOpen: () => viewSend(hello) }) : null;
  viaView = stopView !== null;
  if (embedded && hello && !viaView) window.parent.postMessage(withLegacyEnvelope(hello), '*');
  // Exports the page's server saved: the declared host hears where.
  setSavedFileListener((path) => void toHost({ openArtifacts: 'saved_file', path }));
  // Asks the page what language it is in, for the bar's Translate.
  const stopProbing = startProbing(() => loaded && !!frame?.contentWindow);
  // The page's save state: the host hears each change (a page that loads again starts with none).
  lastSaved = null;
  const stopSaved = useShell.subscribe((state, previous) => {
    if (state.report.saved !== previous.report.saved || state.report.leaveLosesWork !== previous.report.leaveLosesWork) tellSaved();
  });
  return () => {
    stopSaved();
    stopProbing();
    stopView?.();
    viaView = false;
    setSavedFileListener(null);
    window.removeEventListener('hashchange', followPage);
    window.removeEventListener('message', onMessage);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('beforeunload', onBeforeUnload);
    stopOneOpen();
  };
}
