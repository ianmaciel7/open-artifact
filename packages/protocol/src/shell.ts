/**
 * The Shell: the daemon's page at `/a/<id>` that frames an artifact page
 * and draws the shared top bar (title, comments, share, export, ask agent).
 *
 * Three `postMessage` protocols meet in it, each message keyed by its `openArtifacts` field:
 *
 * - **chrome** (Shell ⇄ artifact page, in the iframe named
 *   {@link SHELL_FRAME_NAME}): the page reports what it can do and answers
 *   commands. The page side is `connectShell()` in `@openartifactsai/runtime`.
 * - **capability broker** (also Shell ⇄ page): `window.openartifacts`
 *   calls travel to the Shell, which runs them against the page's backend
 *   and answers. This is the design of frame runtime
 *   (`__frame_cap*` messages): the page asks for a capability
 *   (`cap_want` → `cap_grant`, with per-capability config so some methods
 *   need no round trip), calls it (`cap` → `cap_r`), the Shell can ask for
 *   more time (`cap_ack`), pushes events (`cap_ev`), and cuts calls that a
 *   restarted broker may never have run (`cap_rewired`, keyed by `gen`).
 *   A page whose Shell does not answer `cap_want` falls back to its own
 *   backend, so older Shells keep working.
 * - **host** (Shell ⇄ the host app that embeds the Shell, e.g. a harness's
 *   own artifact pane): the host offers sessions and a toolbar; the Shell
 *   asks it to start or open sessions. The daemon's home page speaks the
 *   same protocol with `home_hello` and `home_ready` ({@link HomeToHost}).
 *
 * Messages only go to, and are only accepted from, the origin each side
 * named.
 *
 * Before the rename the field was `openArtifact`: a peer that may be older (a host page on an older `harness-kit`, a
 * page served by a type server on an older `server-sdk`) gets both fields, and a message with only the older one is
 * read as if it had the new one (`withLegacyEnvelope` and `adoptLegacyEnvelope` in `legacy-wire.ts`).
 */

import type { SampleStreamEvent } from './sample.ts';
import { adoptLegacyEnvelope } from './legacy-wire.ts';

/** Path of the daemon's Shell page for an artifact: `/a/<id>`. */
export function shellPath(id: string): string {
  return `/a/${encodeURIComponent(id)}`;
}

/** Name of the iframe the Shell puts the artifact page in. */
export const SHELL_FRAME_NAME = 'open-artifacts-shell';

/** URL parameters the Shell adds to the page URL. */
export const SHELL_PARAMS = {
  /** The Shell's origin. */
  shell: 'open_artifacts_shell',
  /** The artifact id. */
  id: 'open_artifacts_id',
  /** A comment thread to open on load. */
  comment: 'comment',
  /** A panel of the Shell to open on load: `share` (the Share panel) or `export` (its Export tab). */
  panel: 'panel',
} as const;

/**
 * Slide links use stable ids. Earlier versions used a one-based page number.
 * `.only` after an id opens that slide on its own, every build shown; the page
 * reports where it is as `.only.<position>.<count>`.
 */
export const SLIDE_FRAGMENT = /^#slide-(?:~[A-Za-z0-9_-]{1,64}(?:\.only(?:\.[0-9]{1,4}\.[0-9]{1,4})?)?|[0-9]{1,4})$/;

/**
 * Another page frames a deck at this fragment to show it read only, one
 * slide at a time with a pager, and without the Shell's bar.
 */
export const INLINE_VIEW_FRAGMENT = '#view-inline';

/** An element of a whiteboard: `#element=<element id>`. The board shows it when opened at this fragment. */
export const ELEMENT_FRAGMENT = /^#element=(?!\.{1,40}$)[A-Za-z0-9_.~:@+-]{1,40}$/;

/** A Docs tab, optionally followed by a block id or heading slug in that tab. */
export const DOC_FRAGMENT = /^#[0-9a-f]{8}-[0-9a-f]{4}(?:\.[^\s#]{1,500})?$/;

/**
 * Why a page server could not show a framed page: the artifact is `not_open` there any more (its address is stale,
 * e.g. the server restarted), or this visitor is `not_granted` it.
 */
export const FRAME_DENIED_REASONS = ['not_open', 'not_granted'] as const;
export type FrameDeniedReason = (typeof FRAME_DENIED_REASONS)[number];

/** Version of the chrome protocol. */
export const CHROME_PROTOCOL = 1;

/** The longest the Shell keeps its cover up for a page that reported `ready: false`, ms. */
export const CHROME_READY_TIMEOUT_MS = 10_000;

// ---- chrome: Shell ⇄ page ----------------------------------------------------------------------------------------

/**
 * The page's save state. `saving`: edits are on their way, including edits still waiting out the page's write debounce
 * (the Shell shows "Saving…" only when it lasts). `unsaved`: the page could not save them (the Shell shows a failure,
 * with a retry when the page offers `save_now`); never send it for edits that are merely waiting.
 */
export type ChromeSaved = 'saved' | 'saving' | 'unsaved' | 'reconnecting' | 'readonly';

/** Why a page action or export format is disabled. */
export type ChromeWhy = 'older_version' | 'agent_working' | 'draft_open' | 'comments_on' | 'needs_agent' | 'unsaved' | 'other';

/**
 * A page action the Shell offers (its menu, its save indicator). Built-in
 * ids the Shell names itself: `save_now`, `open_find`, `undo`, `redo`,
 * `edit_page`, `use_page`, `comment_selection`, `open_page_list`,
 * `hand_off_code`; `chat_toggle` is not shown (the Shell has Ask).
 * Other ids show `label`.
 */
export interface ChromeAction {
  /** `^[a-z][a-z0-9_-]{0,31}$` */
  id: string;
  label?: string;
  disabled?: boolean;
  why?: ChromeWhy;
}

/** An export format the Shell lists in its Export tab (run with `export_format`). */
export interface ChromeFormat {
  /** `^[a-z0-9]{1,8}$`, e.g. `pdf`, `pptx`, `png`. */
  format: string;
  label?: string;
  description?: string;
  disabled?: boolean;
  why?: ChromeWhy;
  /** Why it is disabled, in the page's own words (at most 160 characters); wins over `why`. */
  disabledReason?: string;
  /** The page asks the person for options before exporting. */
  interactive?: boolean;
  /** The row opens something first (a dialog) instead of downloading at once: a chevron for the download arrow. `interactive` shows it too. */
  more?: boolean;
  /**
   * Kinds of the format (e.g. one slide or all; at most 16); each is its own entry, shown as `<label> · <variant label>`,
   * so a variant's label leaves out the format's name. A variant's `description` (at most 160 characters) replaces the
   * format's on its row.
   */
  variants?: { id: string; label?: string; description?: string; disabled?: boolean; disabledReason?: string }[];
}

/**
 * What the Shell draws for the page, sent with `chrome_hello`. A page whose
 * Shell draws `saved` hides its own save badge; one whose Shell does not
 * (an older Shell sends no `draws`) keeps drawing it. `dev`: the Shell's bar
 * has the Dev panel's button (see {@link ChromeReport.dev}), so the page's
 * inner shell hides its own.
 */
export type ChromeDraw = 'saved' | 'actions' | 'formats' | 'shareNotice' | 'peers' | 'dev';

/** What the Shell draws, in the order it sends them. */
export const CHROME_DRAWS: readonly ChromeDraw[] = ['saved', 'actions', 'formats', 'shareNotice', 'peers', 'dev'];

/** A {@link ChromePeer} key: the peer's id in the page's room. */
export const CHROME_PEER_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Most peers a report lists. */
export const MAX_CHROME_PEERS = 24;

/**
 * Someone else viewing the artifact, as the page knows them (another tab
 * of the viewer's own counts too). The Shell draws them beside History and
 * Share; where the page offers following (`following` in the report), each
 * has Follow, or Stop while this view follows them.
 */
export interface ChromePeer {
  /** The peer's key ({@link CHROME_PEER_KEY}), e.g. its room peer id: what `follow` names. */
  key: string;
  /** The name to show (at most 80 characters). */
  name: string;
  /** Their colour on the page (`#rrggbb`), e.g. of their selection. */
  color?: string;
  /** Another view (tab) of the viewer themself. */
  self?: boolean;
  /** They follow this view. */
  followsYou?: boolean;
}

/**
 * What became of an `export_format` request:
 * `started` (the page took it), `done` (the file was saved), `busy`
 * (another export is running, or the last was under 250 ms ago),
 * `unsupported` (the format or variant is not offered, or is disabled),
 * `declined` (the page refused or the person cancelled), `failed`.
 */
export type ChromeExportState = 'started' | 'done' | 'busy' | 'unsupported' | 'declined' | 'failed';

/**
 * What became of a `rename` that carried a `request`: `done` (the title is saved, or already was the title),
 * `refused` (this person may not rename the artifact), `failed` (it was not saved; trying again may work).
 */
export type ChromeRenameState = 'done' | 'refused' | 'failed';

export const CHROME_REQUEST = /^[A-Za-z0-9_-]{16,64}$/;

// ---- clipboard relay: page → Shell -------------------------------------------------------------------------------

/**
 * Formats the Shell writes to the clipboard for the page. A browser that
 * keeps the clipboard from framed pages (whatever the frame's `allow`) still
 * lets the top window write it right after a press in the frame; the page then
 * sends `clipboard_write` and the Shell writes in its place.
 */
export const CLIPBOARD_TYPES: readonly string[] = ['text/plain', 'text/html', 'image/png', 'image/svg+xml'];

/** A `clipboard_write` id. */
export const CLIPBOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Largest clipboard content, all formats together, the Shell writes for the page. */
export const MAX_CLIPBOARD_BYTES = 64 * 1024 * 1024;

/** What the page reports to the Shell. Every part is optional. */
export interface ChromeReport {
  /**
   * `false`: keep the Shell's loading cover over the page while it opens (it is still restoring its view); `true` or
   * left out: show it. Only a document not shown yet stays covered: once shown, `false` is ignored until the frame
   * loads a new document. A page that never sends `false` shows on its first report, as before. The Shell shows the
   * page anyway after {@link CHROME_READY_TIMEOUT_MS}, so a page that stops answering cannot keep it covered.
   */
  ready?: boolean;
  /** Current document title in a type-server shell. */
  title?: string;
  /**
   * `unread`: the viewer has comment news they have not looked at yet (a new thread or reply by someone else); the
   * Shell marks its comments button. Left out where the page does not keep track.
   *
   * `listOnly`: the comments button only shows and hides the comments list (pressed while it is open), with no menu
   * beside it: the page has no comment mode for the bar to turn on.
   */
  comments?: { available: boolean; on: boolean; open: boolean; count: number; pageButton: boolean; unread?: boolean; listOnly?: boolean };
  agent?: { available: boolean; listening: boolean; busy: boolean };
  /** The page has a version history panel. */
  history?: boolean;
  /** The page can be shared. */
  share?: boolean;
  /** The page is currently shared on the LAN. */
  shareOn?: boolean;
  /** The page has export items (fetched with the `exports` command). */
  exports?: boolean;
  /** Save state; absent while the page has none (loading, or nothing to save). */
  saved?: ChromeSaved;
  /** Leaving now loses work: the Shell asks before closing. */
  leaveLosesWork?: boolean;
  /** Page actions (at most 18). */
  actions?: ChromeAction[];
  /**
   * Export formats (at most 8, each with at most 16 variants). A Shell that
   * draws `formats` lists these and runs them with `export_format`; older
   * Shells use `exports`. The Shell adds the whole folder as a zip after
   * them (`artifact.archive`) on any page that is not read-only.
   */
  formats?: ChromeFormat[];
  /** A warning shown in the Share panel (at most 2000 characters). */
  shareNotice?: { text: string; tone: 'warning' };
  /** `false`: the page is empty, so there is nothing to export yet. */
  hasContent?: boolean;
  /** Who else views the artifact (at most {@link MAX_CHROME_PEERS}); absent where the page does not know. */
  peers?: ChromePeer[];
  /**
   * The page offers following someone's view (the Shell sends `follow`):
   * the key of the peer this view follows, or `null` for nobody. Absent
   * where the page does not offer it.
   */
  following?: string | null;
  /**
   * The page has a Dev panel for this viewer (the owner's open questions, in a page artifact that turns it on), and
   * whether it is open: a Shell that draws `dev` shows a Dev button in its bar and sends the `dev` command. Absent for
   * everyone else and everywhere else. It only places a button: the page's server decides who reads and writes there.
   * `window`: the panel is in a browser window of its own, of this name (`dev-` and 20 letters or digits), so it takes no
   * room here (`open` is then false, which an older Shell reads as closed). A press on the Shell's button brings that
   * window to the front, by the name: a browser lets only the document that was pressed do it, so the page cannot.
   */
  dev?: { open: boolean; window?: string; /** How much waits there for the owner's answer; absent from an older page. */ waiting?: number };
}

/** One export entry shown by the Shell's Export tab. */
export interface ChromeExportItem {
  label: string;
  description?: string;
  disabled?: boolean;
  /** Why it is disabled, in the page's words. */
  disabledReason?: string;
  /** Asks something first instead of downloading at once (a chevron). */
  more?: boolean;
}

/** Commands the Shell sends to the page. */
export type ChromeCommand =
  | { cmd: 'goto_doc'; hash: string }
  | { cmd: 'goto_sheet'; page: string }
  | { cmd: 'goto_slide'; hash: string }
  /** A whiteboard shows the element with this id. */
  | { cmd: 'goto_element'; id: string }
  | { cmd: 'comments_mode'; on?: boolean; anchor?: string }
  | { cmd: 'comments_list'; open?: boolean }
  | { cmd: 'history' }
  | { cmd: 'exports'; id: string }
  | { cmd: 'export'; label: string }
  /** Runs a declared, enabled action. */
  | { cmd: 'action'; id: string }
  /**
   * Renames the artifact, for a page that keeps its own title (one that declares the `rename_doc` action): the Shell's
   * Edit details sends the new title here instead of to the library. With a `request` ({@link CHROME_REQUEST}) the
   * page answers with `chrome_rename` once the title is saved or not, and leaves saying so to the Shell.
   */
  | { cmd: 'rename'; title: string; request?: string }
  /**
   * Exports a declared format (and variant). `request` matches
   * {@link CHROME_REQUEST}; the page answers with `chrome_export`.
   */
  | { cmd: 'export_format'; request: string; format: string; variant?: string }
  /**
   * Follows the view of the peer with this key (one the report lists), or
   * stops following with `null`. Only sent where the report has `following`.
   */
  | { cmd: 'follow'; key: string | null }
  /**
   * Opens (`open: true`) or closes (`false`) the page's Dev panel; without `open`, the other of what it is. Only sent
   * where the report has `dev`. Opening moves the focus into the panel; a panel that closes with the focus in it asks
   * for the focus back with `dev_refocus`. `pointer`: it was opened with a click, so the panel draws no focus ring until
   * a key is pressed (an older page ignores it). While the panel is in its own window (`report.dev.window`), `open: true`
   * leaves it there, or docks a panel whose window is gone.
   */
  | { cmd: 'dev'; open?: boolean; pointer?: boolean };

// ---- capability broker: page → Shell → backend ------------------------------------------------------------------

/** Version of the capability broker protocol. */
export const CAP_PROTOCOL = 1;

/** Capability names: lower-case, like `__frame_cap_want` check. */
export const CAP_NAME = /^[a-z][a-z0-9]{0,23}$/;

/** Message of a call the Shell refuses because it was sent under an older `gen`. */
export const STALE_MESSAGE = 'not run: the artifact was updated';

/**
 * Message of a call cut by `cap_rewired`. The call may or may not have
 * reached the backend, so the page must re-read before retrying a write.
 */
export const REWIRED_MESSAGE = 'may not have run: the artifact was updated before this call was answered';

/** A rejected call, as `ArtifactError` fields. */
export interface CapError {
  code: string;
  message: string;
  /** Conflicting paths of a `conflict`. */
  paths?: unknown[];
  /** Whether trying the same call again may work (`mcp`). */
  retryable?: boolean;
}

/** Capability messages, Shell → page. */
export type CapToPage =
  /**
   * The answer to `cap_want`. `ok: false`: this view may not use the
   * capability (`use()` resolves to `null`). `config` carries what the page
   * may know without asking again (the artifact id, the viewer).
   */
  | { openArtifacts: 'cap_grant'; cap: string; ok: boolean; gen: number; config?: Record<string, unknown> }
  /** The answer to `cap`: a result or an error. */
  | { openArtifacts: 'cap_r'; id: string; result?: unknown; error?: CapError }
  /** The call is alive but slow (consent, a large upload): suspend its timeout. */
  | { openArtifacts: 'cap_ack'; id: string }
  /** An event of a granted capability (`artifact`/`files`, `agent`/`status`, `room`/`peers`). */
  | { openArtifacts: 'cap_ev'; cap: string; event: string; data: unknown }
  /**
   * The broker was rewired (a new backend, a new page base): calls sent
   * under another `gen` will not be answered and reject with
   * {@link REWIRED_MESSAGE}. `caps`, when present, lists the capabilities
   * the broker still serves; pending calls to any other are cut too.
   */
  | { openArtifacts: 'cap_rewired'; gen: number; caps?: string[] };

/** Capability messages, page → Shell. */
export type CapToShell =
  /**
   * Asks for a capability. `base` is the page's own API base (its directory
   * URL); the Shell only uses it when it is on the page frame's origin.
   */
  | { openArtifacts: 'cap_want'; cap: string; protocol: number; base: string }
  /**
   * A call. Sent with `includeUserActivation` where the browser supports it,
   * so the Shell can tell a click from a script (agent turns need a click).
   */
  | { openArtifacts: 'cap'; id: string; cap: string; method: string; args: unknown[]; gen: number };

/** Shell → page. */
export type ShellToPage =
  /**
   * `draws`: what this Shell draws for the page (absent from older Shells).
   * `clipboard`: the Shell takes `clipboard_write` (absent from older Shells).
   * `theme`: the embedding host's colour scheme, when it gave one: the page follows it (`data-theme` on its root).
   */
  | { openArtifacts: 'chrome_hello'; draws?: ChromeDraw[]; clipboard?: boolean; theme?: HostTheme }
  | ({ openArtifacts: 'chrome_cmd' } & ChromeCommand)
  /** Files of the artifact changed on disk (agent writes). */
  | { openArtifacts: 'files_changed'; paths: string[] }
  /** What became of a `clipboard_write`: written, or the reason it was not. */
  | { openArtifacts: 'clipboard_done'; id: string; error?: string }
  /**
   * The answer to `sample_permission`: the page's `sample` permission after the person answered (`request`), or `null`
   * once the AI models panel opened (`manage`) or when this Shell cannot ask.
   */
  | { openArtifacts: 'sample_permission_r'; id: string; state: SamplePermissionState | null }
  /**
   * On a site that answers `sample` with the viewer's own key ({@link SiteSampleConfig}): one event of a
   * `sample_call` the Shell runs. `sample` gets the call's events as the local stream carries them, ending with `done`
   * or `error`; every other method gets one `result` (or an `error` event).
   */
  | { openArtifacts: 'sample_ev'; id: string; ev: SampleStreamEvent | { t: 'result'; value: unknown } }
  /**
   * Page translation, into `target` (a language tag: the viewer's). `probe` asks what language the page is in and
   * whether it can be translated (answered with a `translate_status` that has `usable`); `translate` translates it,
   * with the Shell's translator when `engineHost` (the page then sends its text as `translate_text`); `revert` puts
   * the page's own words back.
   */
  | { openArtifacts: 'translate'; action: 'probe' | 'translate' | 'revert'; target: string; engineHost?: boolean }
  /** The answer to a `translate_text`: the texts translated, in order, or why not (`cap`: no more for this page). */
  | { openArtifacts: 'translate_text_r'; id: number; texts?: string[]; error?: string }
  | CapToPage;

/** Where a page's translation is, as the page tells the Shell. */
export interface TranslateStatus {
  state: 'idle' | 'translating' | 'translated' | 'reverted' | 'downloading' | 'error';
  /** The page's language (after `translated`: the one it is now in); `null` when it could not tell. */
  lang?: string | null;
  /** Only in the answer to `probe`: the page has words it could translate into the target. */
  usable?: boolean;
  /** With `error`: `no-source-lang`, `engine-unavailable`, `engine-timeout`, `no-output`, or an exception's name. */
  error?: string;
  /** Texts done of all, while `translating`; percent of the language pack while `downloading` (`total` 100). */
  progress?: { done: number; total: number };
}

/** A page's `sample` permission as `permissions.state("sample")` says it. */
export type SamplePermissionState = 'granted' | 'prompt' | 'denied';

/** Page → Shell. */
export type PageToShell =
  | { openArtifacts: 'sheet_page' | 'copy_sheet_link'; page: string | null }
  | { openArtifacts: 'design_page'; page: string | null }
  | { openArtifacts: 'doc_place'; hash: string }
  | { openArtifacts: 'current_slide'; hash: string }
  | { openArtifacts: 'copy_slide_link'; hash: string }
  /** Copy the link to a whiteboard element (the Shell's address at `#element=<id>`). */
  | { openArtifacts: 'copy_element_link'; id: string }
  | { openArtifacts: 'request_comment_mode'; on: boolean; anchor?: string }
  | { openArtifacts: 'chrome_report'; protocol: number; report: ChromeReport }
  | { openArtifacts: 'chrome_exports'; id: string; items: ChromeExportItem[] }
  /** What became of an `export_format` request (`started`, then `done` or `declined`; or at once `busy`/`unsupported`). */
  | { openArtifacts: 'chrome_export'; request: string; state: ChromeExportState; reason?: string }
  /** What became of a `rename` that carried this `request`. */
  | { openArtifacts: 'chrome_rename'; request: string; state: ChromeRenameState }
  /** The page applied `files_changed` itself; the Shell does not reload it. */
  | { openArtifacts: 'files_changed_ok' }
  /**
   * Sent to `*` by the small document a page server answers a framed navigation with when it cannot show the page
   * ({@link FRAME_DENIED_REASONS}). It carries no secret. The Shell takes it only from its own frame, asks for the
   * page's address again once, and shows the problem when that fails too.
   */
  | { openArtifacts: 'frame_denied'; reason: FrameDeniedReason }
  /**
   * Write these formats ({@link CLIPBOARD_TYPES}) to the clipboard. Sent at
   * once on the person's press, while the Shell may still write; the content
   * follows in `clipboard_data` (an image can take a while to draw).
   */
  | { openArtifacts: 'clipboard_write'; id: string; types: string[] }
  /** The content of a `clipboard_write`, one Blob per format, or why there is none. */
  | { openArtifacts: 'clipboard_data'; id: string; items?: Record<string, Blob>; error?: string }
  /**
   * The page's `permissions.request("sample")` (`request`: the Shell asks the person, as a call's consent dialog does,
   * without a model call) or `permissions.manage()` (`manage`: the Shell opens its AI models panel). Answered with
   * `sample_permission_r`.
   */
  | { openArtifacts: 'sample_permission'; id: string; op: 'request' | 'manage' }
  /**
   * On a site that answers `sample` with the viewer's own key: the inner shell hands the page's `sample` methods to
   * the Shell, which calls the endpoint from the browser (the key never reaches the page, the inner shell or the site).
   * `method`: `sample` (args: input, tier, options), `toolResults` (args: the `sample` call's id, the results),
   * `cancel` (args: that id), `state`, `limits`. `images`: whether the page declared `sample: {images: true}`.
   * Answered with `sample_ev`.
   */
  | { openArtifacts: 'sample_call'; id: string; method: 'sample' | 'toolResults' | 'cancel' | 'state' | 'limits'; args: unknown[]; images?: boolean }
  /**
   * Where the page's translation is. `fresh`: a new document came into the page's frame, so what the Shell knew of
   * the last one no longer holds.
   */
  | { openArtifacts: 'translate_status'; status: TranslateStatus; fresh?: boolean }
  /** Texts for the Shell's translator to translate (after `translate` with `engineHost`); answered with `translate_text_r`. */
  | { openArtifacts: 'translate_text'; id: number; texts: string[] }
  /**
   * The page's Dev panel closed with the keyboard focus in it (Esc, or its Close button): the Shell's Dev button, which
   * opened it, takes the focus back. Only sent to a Shell that draws `dev`.
   */
  | { openArtifacts: 'dev_refocus' }
  | CapToShell;

// ---- host: Shell ⇄ embedding host --------------------------------------------------------------------------------

/** Version of the host protocol, sent in `shell_hello`; a host may answer the version it speaks in `host_hello`. */
export const HOST_PROTOCOL = 1;

/** Most destinations a host offers in `host_hello`. */
export const MAX_HOST_DESTINATIONS = 8;

/** The host's colour scheme, for the Shell and the page to follow. */
export interface HostTheme {
  scheme: 'light' | 'dark';
  /** An accent colour (`#rrggbb`). */
  accent?: string;
}

/** The custom properties a host accent sets on the Shell's root and the page's. */
export const HOST_ACCENT_VARS = ['--open-artifacts-accent', '--open-artifacts-accent-fg', '--open-artifacts-accent-soft'] as const;

/**
 * The CSS variables a host's accent sets (`--open-artifacts-accent`, its text colour and soft tint); none for no accent
 * or one that is not `#rrggbb`.
 */
export function accentVars(accent: string | null): Record<string, string> {
  if (!accent || !/^#[0-9a-f]{6}$/i.test(accent)) return {};
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16) / 255);
  const lin = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
  return {
    '--open-artifacts-accent': accent.toLowerCase(),
    '--open-artifacts-accent-fg': luminance > 0.4 ? '#0b1220' : '#ffffff',
    '--open-artifacts-accent-soft': `${accent.toLowerCase()}1f`,
  };
}

/** The root a host theme is pinned on (the Shell's or the page's `<html>`); structural, so this module needs no DOM. */
export interface HostThemeRoot {
  dataset: { theme?: string };
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}

/** The roots whose accent properties a host theme set, so a later theme without an accent takes back only those. */
const accentPinned = new WeakSet<HostThemeRoot>();

/**
 * Pins a host theme on `root`: `data-theme`, and the accent's properties ({@link accentVars}). A theme without an
 * accent (or with one that is not `#rrggbb`) removes the accent an earlier theme set here, never one the page set
 * itself. Anything but a `light` or `dark` scheme changes nothing; a missing theme is no change either.
 */
export function pinHostTheme(root: HostThemeRoot, theme: { scheme?: unknown; accent?: unknown } | null | undefined): void {
  if (!theme || (theme.scheme !== 'light' && theme.scheme !== 'dark')) return;
  root.dataset.theme = theme.scheme;
  const vars = accentVars(typeof theme.accent === 'string' ? theme.accent : null);
  if (Object.keys(vars).length) {
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    accentPinned.add(root);
  } else if (accentPinned.delete(root)) {
    for (const name of HOST_ACCENT_VARS) root.style.removeProperty(name);
  }
}

/**
 * A place the host can send an export to ("Save to project files", "Send to Google Slides"). The Shell lists them in
 * its Export tab; picking one sends the agent a page request that names the destination.
 */
export interface HostDestination {
  id: string;
  label: string;
}

/** What the host can do for the Shell. */
export interface HostCaps {
  /** The host can start and open agent sessions. */
  sessions?: boolean;
  /** The host draws its own toolbar: the Shell hides its close button. */
  toolbar?: boolean;
  /** The home page only: the host shows artifacts itself, so a click on one sends `open_artifact` instead of navigating. */
  artifacts?: boolean;
  /**
   * The host has its own way between artifacts (its own library, tabs or windows): the Shell hides "Switch artifact" and
   * "All artifacts", which would navigate its view away from this artifact.
   */
  switcher?: boolean;
}

/** What the home page lists when a host asks for less than the whole library (`host_hello`'s `library`). */
export interface HostLibraryFilter {
  /** Only artifacts whose owner session is of this harness. */
  harness?: string;
  /**
   * Only artifacts whose owner session works in this folder, whose folder is under it, or that were made for a project
   * this folder is in or holds ({@link ArtifactView.project}).
   */
  workspace?: string;
}

/** Longest text a host message field carries (a prompt, a comment, a path, a link). */
export const MAX_HOST_TEXT = 8000;

/** URL parameter of a top-level view's one-time ticket on the Shell's address (`host.open`'s `embed_url`). */
export const VIEW_TICKET_PARAM = 'oa_view';

/** Host → Shell. */
export type HostToShell =
  /**
   * The host's answer to `shell_hello` (or `home_hello`); sent again when its theme changes. `harness`: the harness
   * the host belongs to, whose sessions it can open (the home page reads it). `protocol`: the host protocol version
   * it speaks. `destinations`: at most {@link MAX_HOST_DESTINATIONS}.
   */
  | {
      openArtifacts: 'host_hello';
      caps: HostCaps;
      agentName?: string;
      harness?: string;
      protocol?: number;
      theme?: HostTheme;
      destinations?: HostDestination[];
      /** The home page only: list just these artifacts. */
      library?: HostLibraryFilter;
    }
  /** Show this place of the artifact (a fragment from `place`, or a link's own); the Shell answers with `place`. */
  | { openArtifacts: 'goto'; hash: string };

/** Shell → host. */
export type ShellToHost =
  /**
   * Sent to `*` on load when the Shell is framed; the host answers with `host_hello`. `protocol`: the host protocol
   * version ({@link HOST_PROTOCOL}).
   */
  | { openArtifacts: 'shell_hello'; version: string; protocol: number; artifact: string; id: string; title: string; type: string }
  /** The Shell took `host_hello` (sent to the host's origin). */
  | { openArtifacts: 'shell_ready'; artifact: string }
  /**
   * Start a new agent session with this prompt about the artifact. To a host whose origin no adapter declared
   * (`caps.open.origins`), `prompt` is empty.
   */
  | { openArtifacts: 'new_session'; prompt: string; artifact: string }
  /** Show the session that owns the artifact. */
  | { openArtifacts: 'open_session'; session: string | null; harness: string }
  /** Close the Shell's pane. */
  | { openArtifacts: 'close' }
  /**
   * Where the artifact is now: a slide, a Docs tab or block, a sheet. The
   * host can keep the fragment and send it back with `goto`. Sent after
   * `shell_ready`, whenever the place changes, and in answer to `goto`.
   */
  | { openArtifacts: 'place'; artifact: string; hash: string }
  /** A comment was sent to the agent; the host may show the session. To an undeclared host's origin `text` is empty. */
  | { openArtifacts: 'comment_summon'; text: string }
  /**
   * The person followed a link out of the Shell (an `http(s)` address): the host opens it by its own rules (a browser,
   * its own tab, or not). Only to a declared host; a page inside the Shell that opens a window is the host's view's
   * own new-window request.
   */
  | { openArtifacts: 'open_external'; url: string }
  /**
   * An export was saved to this file (absolute path, by the page's server on the computer that runs it). Only to a
   * declared host. Exports that are browser downloads (the folder's zip, a page with no server) are not reported:
   * the host's view handles them as downloads.
   */
  | { openArtifacts: 'saved_file'; path: string }
  /**
   * The page's save state ({@link ChromeSaved}; `null` before the page said one, or while a page loads) and whether
   * leaving now would lose work (the page's `leaveLosesWork`), so a host can warn before it closes its view. Sent right
   * after `shell_ready` and whenever either changes. A host that does not know it ignores it.
   */
  | { openArtifacts: 'saved'; state: ChromeSaved | null; leaveLosesWork: boolean }
  /**
   * The AI mark, for a view whose Shell bar is hidden (`?toolbar=0`, an inline view): the artifact used a model.
   * `source`: the newest call's source, by name; `running`: calls running now; `calls` and `tokens`: today's (tokens
   * `null` when none were reported); `approx`: some of today's token numbers were estimated or not reported. Sent on
   * each call's start and end. Only to a declared host.
   */
  | { openArtifacts: 'model_use'; artifact: string; source: string; running: number; calls: number; tokens: number | null; approx: boolean }
  /**
   * For a view whose Shell bar is hidden: the page started using a model without a dialog, because its type's
   * permission (`scope: 'type'`) or "Always allow" (`'all'`) let it. The Shell bar would show a notice with "Manage" and
   * "Not this page"; a host that shows its own may send the person to the Shell page. Only to a declared host.
   */
  | { openArtifacts: 'model_notice'; artifact: string; source: string; scope: 'type' | 'all' };

/** The save states {@link ChromeSaved} names, for checking a message's. */
const CHROME_SAVED: readonly ChromeSaved[] = ['saved', 'saving', 'unsaved', 'reconnecting', 'readonly'];

/**
 * Home page → host. The home page sends `home_hello` to `*` on load when it is framed; the host answers with
 * `host_hello` (with `sessions`, it can show an artifact's owner session), and the home page confirms with
 * `home_ready` to the host's origin. Then it may ask for sessions as the Shell does.
 */
export type HomeToHost =
  | { openArtifacts: 'home_hello' }
  | { openArtifacts: 'home_ready' }
  /** Show this artifact (sent instead of navigating when the host's caps have `artifacts`). The verb "open artifact". */
  | { openArtifacts: 'open_artifact'; url: string; id: string; title: string; type: string }
  | Extract<ShellToHost, { openArtifacts: 'open_session' | 'new_session' }>;

const hostText = (value: unknown, max = MAX_HOST_TEXT): string => (typeof value === 'string' ? value.slice(0, max) : '');
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A Shell's message to its host, reduced to its fields; `null` when it is none. */
export function shellToHostOf(received: unknown): ShellToHost | null {
  const value = adoptLegacyEnvelope(received);
  if (!isRecord(value)) return null;
  switch (value.openArtifacts) {
    case 'shell_hello':
      return {
        openArtifacts: 'shell_hello',
        version: hostText(value.version, 64),
        protocol: Number.isInteger(value.protocol) ? (value.protocol as number) : 1,
        artifact: hostText(value.artifact, 200),
        id: hostText(value.id, 100),
        title: hostText(value.title, 500),
        type: hostText(value.type, 100),
      };
    case 'shell_ready':
      return { openArtifacts: 'shell_ready', artifact: hostText(value.artifact, 200) };
    case 'new_session':
      return { openArtifacts: 'new_session', prompt: hostText(value.prompt), artifact: hostText(value.artifact, 200) };
    case 'open_session':
      return { openArtifacts: 'open_session', session: typeof value.session === 'string' ? value.session.slice(0, 200) : null, harness: hostText(value.harness, 64) };
    case 'close':
      return { openArtifacts: 'close' };
    case 'place':
      return { openArtifacts: 'place', artifact: hostText(value.artifact, 200), hash: hostText(value.hash, 2000) };
    case 'comment_summon':
      return { openArtifacts: 'comment_summon', text: hostText(value.text) };
    case 'open_external': {
      const url = hostText(value.url, 4000);
      return /^https?:\/\//i.test(url) ? { openArtifacts: 'open_external', url } : null;
    }
    case 'saved_file': {
      const path = hostText(value.path, 4096);
      return path ? { openArtifacts: 'saved_file', path } : null;
    }
    case 'saved': {
      const state = value.state === null || value.state === undefined ? null : CHROME_SAVED.includes(value.state as ChromeSaved) ? (value.state as ChromeSaved) : undefined;
      return state === undefined ? null : { openArtifacts: 'saved', state, leaveLosesWork: value.leaveLosesWork === true };
    }
    case 'model_use': {
      const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
      return {
        openArtifacts: 'model_use',
        artifact: hostText(value.artifact, 200),
        source: hostText(value.source, 200),
        running: count(value.running),
        calls: count(value.calls),
        tokens: value.tokens === null || value.tokens === undefined ? null : count(value.tokens),
        approx: value.approx === true,
      };
    }
    case 'model_notice':
      return value.scope === 'type' || value.scope === 'all'
        ? { openArtifacts: 'model_notice', artifact: hostText(value.artifact, 200), source: hostText(value.source, 200), scope: value.scope }
        : null;
    default:
      return null;
  }
}

/** A host's message to the Shell, reduced to its fields; `null` when it is none. */
export function hostToShellOf(received: unknown): HostToShell | null {
  const value = adoptLegacyEnvelope(received);
  if (!isRecord(value)) return null;
  if (value.openArtifacts === 'goto') {
    const hash = hostText(value.hash, 2000);
    return hash ? { openArtifacts: 'goto', hash } : null;
  }
  if (value.openArtifacts !== 'host_hello') return null;
  const caps = isRecord(value.caps) ? value.caps : {};
  const hello: Extract<HostToShell, { openArtifacts: 'host_hello' }> = {
    openArtifacts: 'host_hello',
    caps: {
      ...(caps.sessions === true ? { sessions: true } : {}),
      ...(caps.toolbar === true ? { toolbar: true } : {}),
      ...(caps.artifacts === true ? { artifacts: true } : {}),
      ...(caps.switcher === true ? { switcher: true } : {}),
    },
  };
  if (typeof value.agentName === 'string' && value.agentName.trim()) hello.agentName = value.agentName.trim().slice(0, 80);
  if (typeof value.harness === 'string' && value.harness) hello.harness = value.harness.slice(0, 64);
  if (Number.isInteger(value.protocol)) hello.protocol = value.protocol as number;
  if (isRecord(value.theme) && (value.theme.scheme === 'light' || value.theme.scheme === 'dark')) {
    hello.theme = { scheme: value.theme.scheme, ...(typeof value.theme.accent === 'string' && /^#[0-9a-f]{6}$/i.test(value.theme.accent) ? { accent: value.theme.accent } : {}) };
  }
  if (Array.isArray(value.destinations)) {
    hello.destinations = value.destinations
      .filter((d): d is Record<string, unknown> => isRecord(d) && typeof d.id === 'string' && !!d.id && typeof d.label === 'string' && !!d.label.trim())
      .slice(0, MAX_HOST_DESTINATIONS)
      .map((d) => ({ id: (d.id as string).slice(0, 64), label: (d.label as string).trim().slice(0, 80) }));
  }
  if (isRecord(value.library)) {
    const library: HostLibraryFilter = {};
    if (typeof value.library.harness === 'string' && value.library.harness) library.harness = value.library.harness.slice(0, 64);
    if (typeof value.library.workspace === 'string' && value.library.workspace) library.workspace = value.library.workspace.slice(0, 4096);
    if (library.harness || library.workspace) hello.library = library;
  }
  return hello;
}

/** Any message of either Shell protocol. */
export type ShellMessage = ShellToPage | PageToShell | HostToShell | ShellToHost | HomeToHost;

/**
 * True for an object with a string `openArtifacts` field. A message received from a peer that may be older goes through
 * {@link adoptLegacyEnvelope} first, which gives an `openArtifact`-only message its `openArtifacts` field.
 */
export function isShellMessage(value: unknown): value is ShellMessage {
  return !!value && typeof value === 'object' && typeof (value as { openArtifacts?: unknown }).openArtifacts === 'string';
}
