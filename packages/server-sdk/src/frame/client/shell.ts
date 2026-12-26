
























import type { ChromeAction, ChromeCommand, ChromeExportItem, ChromeFormat, ChromeReport, ChromeWhy, DEV_TEXT_MAX, PageToShell, ShellToPage, TranslateStatus } from '@openartifactsai/protocol';
import type { CapErrorBody, DevAndamento, DevCard, DevCardStatus, DevDuvida, DevDuvidasPage, DevNote, DevNotePlace, DevNotes, DevNoteStatus, DevPlanNode, DevPlano, DevPlanState, FrameEvent, FrameInit, FrameSession } from '../wire.ts';
import type { FrameCommentsUi, PageThread } from './comments-ui/main.tsx';
import type { McpShellHost, McpShellModule } from './mcp-shell.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

(() => {
  'use strict';
  // ---- Names from before the rename (the protocol's legacy-wire.ts; this script imports types only, as it also runs
  // from source with its types stripped, so they are spelled here). A Shell or a page runtime from before the rename
  // puts its envelope's kind under `openArtifact` and names the Shell by `open_artifact_shell`.
  const LEGACY_SHELL_PARAM = 'open_artifact_shell';
  const LEGACY_ENVELOPE_KEY = 'openArtifact';
  /** An envelope from an older peer (only `openArtifact`) with `openArtifacts` set; anything else as it is. */
  const adoptLegacyEnvelope = <T,>(data: T): T => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
    const record = data as Record<string, unknown>;
    if (record.openArtifacts !== undefined || typeof record[LEGACY_ENVELOPE_KEY] !== 'string') return data;
    return { ...record, openArtifacts: record[LEGACY_ENVELOPE_KEY] } as T;
  };
  /** An envelope to send with its kind under both keys. */
  const withLegacyEnvelope = <T extends { openArtifacts: string }>(message: T): T => ({ ...message, [LEGACY_ENVELOPE_KEY]: message.openArtifacts });

  const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
  const params = new URLSearchParams(location.search);
  const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;
  const askedOuter = params.get('open_artifacts_shell') || params.get(LEGACY_SHELL_PARAM) || '';
  // A loopback Shell is taken at once; any other only when the session names it (a site's app origin), so a page
  // that frames this one under a made-up parameter speaks to no one. Its messages until then wait in `outerEarly`.
  let outerOrigin: string | null = LOCAL_ORIGIN.test(askedOuter) ? askedOuter : null;
  let outer: Window | null = outerOrigin && window.parent !== window ? window.parent : null;
  const outerPending = !outer && !!askedOuter && window.parent !== window;
  const outerEarly: unknown[] = [];
  const client = randomId(16);
  const api = (name: string): string => new URL(`api/frame/${name}`, location.href).href;
  const CHROME_PROTOCOL = 1;
  const STALE_MESSAGE = 'not run: the artifact was updated';
  const UNDECLARED_MESSAGE = 'the version this view runs does not declare it';
  const DEFAULT_CAP_BUDGETS = { mcp: { callTool: 130_000 }, sample: { sample: 330_000 }, endpoints: { fetch: 130_000 }, assets: { upload: 270_000 } };
  /** Calls answered after a decision or a long upload: acked so the page waits 900 s instead of its short timer. */
  const ACKED = new Set(['assets.upload', 'comments.sendToAgent', 'room.sendToAgentSession', 'artifact.publish']);
  /** A snapshot's view (`session.snapshot`): the page has this long to say it is ready, and to hold its reveal. */
  const SNAPSHOT_READY_S = 8;
  const SNAPSHOT_HOLD_MS = 5_000;
  /** How long a reload for a file change waits for the page to take down what it puts back afterwards. */
  const RELOAD_CAPTURE_MS = 250;
  /** The shortest time between two notices that the page could not open something. */
  const BLOCKED_NOTICE_MS = 5000;
  /** Alt+C turns comment mode on and off; the page passes it up while it has focus (outside its fields). */
  const COMMENT_SHORTCUT = { id: 'toggle_comment_mode', key: 'KeyC', alt: true, skipInEditable: true };
  /** Alt+I turns inspect mode on and off (names, sizes, distances and the layout grid); passed up the same way. */
  const INSPECT_SHORTCUT = { id: 'toggle_inspect_mode', key: 'KeyI', alt: true, skipInEditable: true };
  /** Inspect mode and its grid, kept here so a page reloaded while inspecting comes back to it. */
  const inspect = { on: false, grid: false };

  let session: FrameSession | null = null;
  let frame: HTMLIFrameElement | null = null;
  let pageWin: Window | null = null;
  let contentOrigin = '';
  let ver = '';
  let draftPick: { base: string; broker: number; frame: HTMLIFrameElement } | null = null;
  let draftPreview: { dispose(): void } | null = null;
  let draftPending: { nonce: string; dispose(): void } | null = null;
  /** The broker generation: a call stamped with another is refused. */
  let gen = 1;
  let ready = false;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let revealHeld = false;
  let revealed = false;
  let connected = false;
  /** The room's peers as the stream last gave them, for a page that connects (or reloads) after that event. */
  let peers: unknown[] = [];
  const subs = new Map<string, { kind: 'doc' | 'query'; path: string; spec: unknown; gen: number }>();
  const rerun = new Set<string>();
  let rerunTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * This tab's name for the page's window (`{"tab": "<id>"}`), kept across the shell's own reloads in the tab: the page
   * keeps its scroll position per tab.
   */
  const pageTab = ((): string => {
    const key = 'open-artifacts:tab';
    try {
      const have = sessionStorage.getItem(key);
      if (have && /^[0-9a-z]{1,32}$/.test(have)) return have;
      const made = randomId(10).toLowerCase();
      sessionStorage.setItem(key, made);
      return made;
    } catch {
      return randomId(10).toLowerCase();
    }
  })();

  function randomId(n: number): string {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join('');
  }

  // ---- talking to the backend ---------------------------------------------------------------------------------------

  async function post(name: string, body: unknown): Promise<Any> {
    const r = await fetch(api(name), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
    const out = await r.json().catch(() => ({ error: { code: 'upstream_error', message: `HTTP ${r.status}` } }));
    if (!r.ok && !out.error) out.error = { code: 'upstream_error', message: `HTTP ${r.status}` };
    return out;
  }

  /**
   * One capability call. `own`: the shell's own (its comments UI), which a site answers with full author names; a call
   * relayed from the page never sets it, and gets what the declaration's `user` scopes allow.
   */
  async function cap(capName: string, method: string, arg: unknown, own = false): Promise<Any> {
    const out = await post('cap', { cap: capName, method, args: [arg], client, brokerGen: gen, ...(own ? { shell: true } : {}) });
    if (out.error) throw out.error;
    return out.result;
  }

  // ---- the event stream ---------------------------------------------------------------------------------------------

  let backoff = 500;
  function openStream(): void {
    const u = new URL(api(`events?c=${client}`));
    u.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws: WebSocket;
    try {
      ws = new WebSocket(u.href, 'baoyu-sse');
    } catch {
      setTimeout(openStream, backoff);
      return;
    }
    ws.onmessage = (ev) => {
      let m: FrameEvent;
      try {
        m = JSON.parse(String(ev.data)) as FrameEvent;
      } catch {
        return;
      }
      onEvent(m);
    };
    ws.onopen = () => {
      backoff = 500;
    };
    ws.onclose = () => {
      if (connected) {
        connected = false;
        toPage({ __frame_room_ev: true, kind: 'connection', connected: false });
      }
      setTimeout(openStream, backoff);
      backoff = Math.min(backoff * 2, 10_000);
    };
  }

  function onEvent(m: FrameEvent): void {
    if (m.t === 'hello') {
      connected = true;
      peers = m.peers || [];
      sendRoomState();
      for (const id of subs.keys()) rerun.add(id);
      scheduleRerun();
      // Questions written while the stream was down.
      devChanged([]);
      // The count is the open threads' messages, worked out from the list.
      void refreshThreads();
      // Missed while the stream was down: the server moved on.
      if (typeof m.brokerGen === 'number' && m.brokerGen !== gen) void rewired({ t: 'rewired', brokerGen: m.brokerGen, caps: session?.grants ?? [], reason: 'type' });
      else if (m.ver && ver && m.ver !== ver) reloadPage(m.ver);
    } else if (m.t === 'db') {
      const paths = Array.isArray(m.paths) ? m.paths : [];
      for (const [id, s] of subs) if (!paths.length || paths.some((p) => touches(s, p))) rerun.add(id);
      scheduleRerun();
      devChanged(paths);
    } else if (m.t === 'room') {
      toPage({ __frame_room_ev: true, kind: 'msg', topic: m.topic, data: m.data, from: m.from, by: m.by });
    } else if (m.t === 'peers') {
      peers = m.peers || [];
      toPage({ __frame_room_ev: true, kind: 'peers', peers });
    } else if (m.t === 'files') {
      if (m.from === client) {
        if (m.ver !== ver) closeElementDraft();
        ver = m.ver;
        return;
      }
      reloadPage(m.ver);
    } else if (m.t === 'comments') {
      void refreshThreads();
    } else if (m.t === 'rewired') {
      void rewired(m);
    }
  }

  /**
   * The server rewired (the type or the files changed under the page): cut
   * the page's pending calls (`__frame_cap_rewired`), take the new session,
   * and reload the page when the type itself changed (a files change reloads
   * on its own `files` event).
   */
  async function rewired(m: Extract<FrameEvent, { t: 'rewired' }>): Promise<void> {
    closeElementDraft();
    gen = m.brokerGen;
    dropSamples();
    toPage({ __frame_cap_rewired: true, caps: m.caps.map((c) => (c === 'artifact' ? 'self' : c)).concat(m.caps.includes('artifact') ? ['artifact'] : []), brokerGen: gen });
    try {
      const r = await fetch(api('session'), { credentials: 'same-origin' });
      if (r.ok) {
        const next = (await r.json()) as FrameSession;
        const switched = !!session?.comments?.available !== !!next.comments?.available;
        session = next;
        if (switched) commentsSwitched();
      }
    } catch {
      // keep the old one
    }
    syncDev();
    if (dev.open) void loadDev();
    if (m.reason === 'type') reloadPage(session?.ver ?? ver);
  }

  function touches(sub: { kind: string; path: string }, docPath: string): boolean {
    if (sub.kind === 'doc') return sub.path === docPath;
    return docPath.split('/').slice(0, -1).join('/') === sub.path;
  }

  function scheduleRerun(): void {
    if (rerunTimer) return;
    rerunTimer = setTimeout(() => {
      rerunTimer = null;
      const ids = [...rerun];
      rerun.clear();
      for (const id of ids) void runSub(id);
    }, 30);
  }

  async function runSub(id: string): Promise<void> {
    const s = subs.get(id);
    if (!s) return;
    const n = ++s.gen;
    try {
      const msg: Record<string, unknown> = { __frame_db_ev: true, sub: id };
      if (s.kind === 'doc') {
        const r = await cap('db', 'get', { path: s.path });
        msg.exists = !!r.exists;
        if (r.exists) msg.data = r.data;
      } else {
        const r = await cap('db', 'query', { path: s.path, spec: s.spec || {} });
        msg.docs = r.docs;
      }
      if (subs.get(id) === s && n === s.gen) toPage(msg);
    } catch (error) {
      if (subs.get(id) === s) toPage({ __frame_db_ev: true, sub: id, error });
    }
  }

  // ---- the page -----------------------------------------------------------------------------------------------------

  /**
   * The room as it is now. The stream's `hello` usually comes before the page has connected (it is opened first), and a
   * page that reloads starts again from nothing: each gets this when it connects, so `room.connected()` and `peers()`
   * do not wait for the next change.
   */
  function sendRoomState(): void {
    toPage({ __frame_room_ev: true, kind: 'connection', connected });
    toPage({ __frame_room_ev: true, kind: 'peers', peers });
  }

  function toPage(msg: unknown): void {
    if (!pageWin || !contentOrigin) return;
    try {
      pageWin.postMessage(msg, contentOrigin);
    } catch {
      // the page is reloading
    }
  }

  const pageUrl = (v: string): string => `${contentOrigin}/_f/${encodeURIComponent(v)}/${location.hash}`;

  function mountPage(): void {
    const f = document.createElement('iframe');
    frame = f;
    f.title = session?.title || 'Artifact';
    // `*`, not the default (the src's origin): an artifact id has a '_', and the browser does not delegate a feature to
    // an origin whose host has one, so the page got none of these. The outer page's frame-src keeps this frame on page
    // origins of this server.
    f.allow = 'clipboard-read *; clipboard-write *; fullscreen *; autoplay *; translator *; language-detector *';
    f.referrerPolicy = 'origin';
    // A restricted type's page (installed, or a project not trusted yet): no popups and no top navigation. Set before
    // src, so the first document has it.
    if (session?.sandbox) f.setAttribute('sandbox', session.sandbox);
    f.name = JSON.stringify({ tab: pageTab });
    f.src = pageUrl(ver);
    f.addEventListener('load', () => {
      // A new document in the frame: the old one's model calls have no one to answer.
      dropSamples();
      pageWin = f.contentWindow;
      chrome.answered = 0;
      chrome.sent = 0;
      // Once a page asked, every document the frame loads after it hears what is known of the agent, without asking.
      if (activity.known) toPage({ __frame_agent_activity: true, working: activity.working });
      // What the Shell knew of the last document's translation is gone with it.
      toOuter({ openArtifacts: 'translate_status', status: { state: 'idle', lang: null, usable: false }, fresh: true });
    });
    // pageWin stays null until the page loads or speaks: before that the frame holds the initial about:blank, which
    // has this shell's origin, and anything sent there is lost.
    $('stage').append(f);
    armReadyTimer();
  }

  let reloads = 0;
  /** A reload waiting for the page's `__frame_hot_state`, by its number. */
  const captures = new Map<number, () => void>();

  /**
   * Loads the page again at `nextVer`. A page that is up first takes down what it puts back after the reload (its
   * scrolled boxes, focus, selection; then the input that comes meanwhile), for at most {@link RELOAD_CAPTURE_MS}.
   */
  function reloadPage(nextVer: string): void {
    closeElementDraft();
    if (!frame) return;
    ver = nextVer;
    const n = ++reloads;
    if (!ready || !pageWin) return loadPageAgain(n);
    let went = false;
    const go = (): void => {
      if (went) return;
      went = true;
      captures.delete(n);
      loadPageAgain(n);
    };
    captures.set(n, go);
    toPage({ __frame_hot_capture: true, gen: n });
    setTimeout(go, RELOAD_CAPTURE_MS);
  }

  function loadPageAgain(n: number): void {
    // A later reload took over.
    if (!frame || n !== reloads) return;
    const nextVer = ver;
    ready = false;
    revealed = false;
    revealHeld = false;
    shows(null);
    subs.clear();
    closeCard();
    comments.custom = false;
    comments.customPins = false;
    comments.movable = false;
    comments.pageButton = false;
    setPlaced({});
    setNotesPlaced({});
    views?.setPageButton(false);
    views?.setMovable(false);
    chrome.snapshot = null;
    lastSnapshotText = '';
    endPrint(false, 'failed');
    chrome.pendingExport = null;
    frame.src = pageUrl(nextVer);
    armReadyTimer();
    sendReport();
  }

  function armReadyTimer(): void {
    if (readyTimer) clearTimeout(readyTimer);
    // A snapshot's camera waits about ten seconds for what this shows to be final: a page not ready by then is shown
    // as the problem it is.
    const s = Math.min(session?.snapshot ? SNAPSHOT_READY_S : Infinity, Math.max(5, Number(session?.readyTimeoutS) || 60));
    readyTimer = setTimeout(() => {
      if (!ready) showProblem('This page did not start', `It did not say it was ready within ${s} seconds.`);
    }, s * 1000);
  }

  /**
   * What the shell shows is final (`data-open-artifacts-shell` on <html>, which a snapshot's camera waits for): the page,
   * revealed after its own load (an empty page artifact's empty state too), or the problem card. null: not yet.
   */
  function shows(state: 'revealed' | 'problem' | null): void {
    if (state) document.documentElement.dataset.openArtifactsShell = state;
    else delete document.documentElement.dataset.openArtifactsShell;
  }

  function reveal(): void {
    if (revealed) return;
    revealed = true;
    shows('revealed');
    toPage({ __frame_revealed: true });
    toPage({ __frame_size_poke: true });
  }

  const theme = (): 'light' | 'dark' => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const hostVisible = (): boolean => document.visibilityState !== 'hidden';

  function initMessage(): { __frame_init: FrameInit } {
    const s = session!;
    const capabilities: FrameInit['capabilities'] = {};
    for (const c of s.grants) capabilities[c] = { config: s.configs[c] ?? {} };
    return {
      __frame_init: {
        contract: s.contract,
        changes: [],
        flags: s.flags,
        capabilities,
        usable: [...s.grants, ...Object.keys(s.stubs)],
        theme: theme(),
        hostVisible: hostVisible(),
        hostOverlays: [],
        hostSides: {},
        // Alt+C for comment mode, also while the page has focus.
        hostKeys: s.comments?.available || devShown() ? [COMMENT_SHORTCUT, INSPECT_SHORTCUT] : [INSPECT_SHORTCUT],
        hot: { gen: 0, phase: 'final', from: null },
        capBudgets: DEFAULT_CAP_BUDGETS,
        capWants: true,
        brokerGen: gen,
        client,
      },
    };
  }

  function viewportMessage(): unknown {
    return {
      __frame_viewport: true,
      composer: { available: false, visible: false, unread: 0 },
      safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      bottomInset: 0,
      topInset: 0,
    };
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (frame && ev.source === frame.contentWindow && ev.origin === contentOrigin) {
      pageWin = ev.source as Window;
      void fromPage(m);
      return;
    }
    if (outer && ev.source === outer && ev.origin === outerOrigin) fromOuter(adoptLegacyEnvelope(m) as ShellToPage);
    else if (outerPending && !session && ev.source === window.parent && ev.origin === askedOuter && outerEarly.length < 50) outerEarly.push(adoptLegacyEnvelope(m));
  });

  async function fromPage(m: Any): Promise<void> {
    if (m.__frame_connect === true) {
      toPage(initMessage());
      toPage(viewportMessage());
      toPage({ __frame_host_visible: { visible: hostVisible() } });
      sendRoomState();
      sendCommentsState();
      // A page reloaded while commenting comes back into comment mode.
      if (comments.on) toPage({ __open_artifacts_comments: true, op: 'mode', on: true });
      // …and one reloaded while inspecting, into inspect mode.
      if (inspect.on) sendInspect();
      // The Dev panel's comments too: a comment being written stays as it is.
      notes.told = '';
      tellNotes();
      void refreshThreads();
      return;
    }
    if (m.__frame_cap === true && typeof m.id === 'string') return answerCap(m);
    if (m.__frame_cap_want === true) return answerWant(m);
    if (m.__frame_hot_state === true) {
      if (typeof m.gen === 'number') captures.get(m.gen)?.();
      return;
    }
    if (m.__frame_ready === true) {
      if (!ready) {
        ready = true;
        if (readyTimer) clearTimeout(readyTimer);
        hideProblem();
      }
      if (!revealHeld) reveal();
      openAskedThread();
      return;
    }
    if (m.__frame_reveal_hold === true) {
      revealHeld = true;
      setTimeout(() => {
        revealHeld = false;
        if (ready) reveal();
      }, session?.snapshot ? SNAPSHOT_HOLD_MS : 15_000);
      return;
    }
    if (m.__frame_reveal_ready === true) {
      revealHeld = false;
      reveal();
      return;
    }
    if (m.__frame_flags_ask === true) return toPage({ __frame_flags: true, values: session?.flags ?? {} });
    if (m.__frame_health === true) {
      if (m.level === 'error' || m.fatal) console.warn('[frame health]', m);
      return;
    }
    if (m.__frame_chrome_hello === true) return chromeHello();
    if (m.__frame_chrome_report === true) return chromeReport(m.snapshot);
    if (m.__frame_chrome_decline === true) return printing?.request === m.request ? endPrint(false, 'declined') : exportEnded(m.request, 'declined');
    if (m.__frame_print_ready === true) return printReady(m);
    if (isObj(m.__fr)) return reviewHeard(m.__fr);
    if (isObj(m.__ft_status)) return toOuter({ openArtifacts: 'translate_status', status: m.__ft_status as TranslateStatus });
    if (isObj(m.__ft_xl)) {
      const { id, texts } = m.__ft_xl;
      if (typeof id === 'number' && Array.isArray(texts)) toOuter({ openArtifacts: 'translate_text', id, texts });
      return;
    }
    if (m.__open_artifacts_export_done === true) return exportEnded(m.request, 'done');
    if (m.__frame_title_from_content === true && typeof m.title === 'string') {
      const out = await post('title', { title: m.title, ifUnnamed: m.ifUnnamed !== false }).catch(() => null);
      if (out && out.applied) document.title = out.title;
      return;
    }
    if (m.__frame_agent_activity_ask === true) {
      if (activity.asks++ < 8) {
        activity.asked = true;
        void pollActivity();
      }
      return;
    }
    if (m.__frame_comments_request === true) return commentsRequest(m);
    if (m.__open_artifacts_comments_placed === true) {
      if (session?.comments?.available) onPlaced(m.map);
      return;
    }
    if (m.__frame_escape === true) return onEscape();
    if (m.__frame_bare_keys_want === true) return toPage({ __frame_bare_keys: !views?.open() && !comments.listOpen && !notes.on && !notes.views?.open() });
    if (m.__frame_anchor === true || m.type === 'current_anchor') return onAnchor(m.fragment);
    if (m.__open_artifacts_console === true) {
      (m.level === 'warn' ? console.warn : console.error)('[page]', String(m.text || ''));
      return;
    }
    if (m.__open_artifacts_comments_sent === true) {
      const done = sendTickets.get(m.ticket);
      // The page has listeners and is working on it: wait for its answer (up to two minutes).
      if (m.pending === true) return done?.(m);
      sendTickets.delete(m.ticket);
      done?.(m);
      return;
    }
    if (m.__open_artifacts_comments_moved === true) return void onMoved(m);
    if (m.__frame_nav === true && typeof m.url === 'string') return openFromPage(m);
    if (m.__frame_blocked === true) return tellBlocked(m.kind);
    if (m.__frame_host_key === true) return hostKey(m.id);
    if (m.__open_artifacts_note_at === true) return onNoteAt(m);
    if (m.__open_artifacts_notes_placed === true) return onNotesPlaced(m.map);
    if (m.__frame_inspect === true) {
      // The page left inspect mode (Esc) or showed or hid the grid (G).
      inspect.on = m.on === true;
      inspect.grid = inspect.on && m.grid === true;
      return;
    }
    if (typeof m.__frame_page_ring === 'boolean') {
      // The page's body has focus from the keyboard: the ring goes around the frame.
      frame?.toggleAttribute('data-page-ring', m.__frame_page_ring);
      return;
    }
    // Others (__frame_size, __frame_layout, __frame_idle, analytics) need nothing here.
  }

  const BLOCKED_TEXT: Record<string, string> = {
    link: 'This link can’t be opened here.',
    form: 'This form can’t be sent from here.',
    file: 'This file can’t be opened here.',
  };
  let lastBlockedNotice = 0;
  /** Says once in a while that the page tried to open something the frame cannot. */
  function tellBlocked(kind: unknown): void {
    const text = typeof kind === 'string' ? BLOCKED_TEXT[kind] : undefined;
    const now = Date.now();
    if (!text || now - lastBlockedNotice < BLOCKED_NOTICE_MS) return;
    lastBlockedNotice = now;
    toast(text);
  }

  let lastHostKey = 0;
  /** A shortcut the page passed up: only while the page really has focus, and not twice within 50 ms. */
  function hostKey(id: unknown): void {
    if ((id !== COMMENT_SHORTCUT.id && id !== INSPECT_SHORTCUT.id) || !frame || document.activeElement !== frame || !document.hasFocus() || document.fullscreenElement) return;
    const now = performance.now();
    if (now - lastHostKey < 50) return;
    lastHostKey = now;
    if (id === INSPECT_SHORTCUT.id) toggleInspect();
    else toggleCommentsByKey(true);
  }
  function sendInspect(): void {
    toPage({ __open_artifacts_inspect: true, on: inspect.on, grid: inspect.grid });
  }
  /** Inspect mode on or off; off takes the grid with it. The page's clicks stay its own either way. */
  function toggleInspect(): void {
    inspect.on = !inspect.on;
    if (!inspect.on) inspect.grid = false;
    sendInspect();
  }
  function toggleCommentsByKey(fromPage: boolean): void {
    if (!session?.comments?.available && !devShown()) return;
    // The Dev panel's owner keeps the key for the panel's comments, unless the page declares `comments` of its own (or
    // comment mode is on, which the key then leaves).
    const own = !!session?.comments?.available && (comments.on || !devShown() || session.grants.includes('comments'));
    const on = own ? !comments.on : !notes.on;
    if (own) setMode(on);
    else setNoting(on);
    // Keys go to comment mode now, not into the field the person was in.
    if (on && fromPage) toPage({ __frame_leave_field: true });
  }
  /** Alt+C pressed here (not in a field, a dialog or a menu). Alt turns the letter into another character on a Mac. */
  function isCommentShortcut(ev: KeyboardEvent, want = 'C'): boolean {
    if (!ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return false;
    const letter = /^[ -~]$/.test(ev.key) ? ev.key.toUpperCase() : ev.keyCode >= 65 && ev.keyCode <= 90 ? String.fromCharCode(ev.keyCode) : ev.code.slice(3);
    if (letter !== want) return false;
    const at = ev.target instanceof Element ? ev.target : null;
    return !at?.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=combobox]');
  }

  let lastOpened = 0;
  /**
   * Opens a link the page handed over: a web page in a new tab, an email or phone link in its app, a fragment of the
   * page in a new tab of this shell. Only right after the person's own click, and never while commenting or pointing.
   *
   * Nothing but the fragment for the page of a type somebody else wrote (`outsideLinks: false`): the message is the
   * page's word, and a click anywhere in it would otherwise let its script send what it read to any address. The
   * person is told the link cannot be opened here.
   */
  function openFromPage(m: Any): void {
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (comments.on || notes.on || activation?.isActive === false) return;
    let url: URL;
    try {
      url = new URL(m.url);
    } catch {
      return;
    }
    const inApp = /^(mailto|tel|sms):$/.test(url.protocol);
    if (!inApp && url.protocol !== 'http:' && url.protocol !== 'https:') return;
    if (typeof m.rawHref === 'string' && m.rawHref[0] === '#' && url.origin === contentOrigin) {
      if (m.newTab === true) followLink(`${location.origin}${location.pathname}${location.search}${url.hash}`, true);
      return;
    }
    if (session?.outsideLinks === false) return tellBlocked('link');
    const now = performance.now();
    if (now - lastOpened < 50) return;
    lastOpened = now;
    url.username = '';
    url.password = '';
    followLink(url.href, !inApp);
  }
  function followLink(href: string, newTab: boolean): void {
    const a = document.createElement('a');
    a.href = href;
    if (newTab) a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
  }

  
  async function answerCap(m: Any): Promise<void> {
    const reply = (body: { result?: unknown; error?: CapErrorBody }): void => toPage({ __frame_cap_r: true, id: m.id, ...body });
    const capName = m.cap === 'self' ? 'artifact' : String(m.cap);
    const a = Array.isArray(m.args) && m.args[0] && typeof m.args[0] === 'object' ? m.args[0] : {};
    if (m.brokerGen !== undefined && m.brokerGen !== gen) {
      if (capName === 'user') return reply({ result: null });
      return reply({ error: { code: ['db', 'downloads', 'files', 'paste', 'reads'].includes(capName) ? 'unavailable' : 'upstream_error', message: STALE_MESSAGE } });
    }
    // Usage telemetry the type pages send on their own: nothing to report it to locally, so it is dropped quietly.
    if (capName === 'analytics') return reply({ result: null });
    if (session && !session.grants.includes(capName) && !(capName in session.stubs)) {
      // The person's click in comment mode, on a page that declares no `comments`: the runtime names the element and
      // this shell's composer opens there. Only that, and only while the person has the mode on.
      if (capName === 'comments' && m.method === 'compose' && a.click === true && comments.on && session.comments?.available) {
        return reply({ result: commentsUi('compose', { anchor: a.anchor, at: a.at, label: a.label, detail: a.detail, click: true }) });
      }
      return reply({ error: { code: 'not_granted', message: `${capName}: ${UNDECLARED_MESSAGE}` } });
    }
    // A stubbed `sample` goes the usual way below, to its one error.
    if (capName === 'sample' && session?.grants.includes('sample')) return answerSample(m, reply);
    // Connector calls: mcp-shell.ts (a stubbed `mcp` goes the usual way, to its one error).
    if (capName === 'mcp' && session?.grants.includes('mcp')) return answerMcp(m, reply);
    const key = `${capName}.${m.method}`;
    if (ACKED.has(key)) toPage({ __frame_cap_ack: true, id: m.id });
    try {
      if (key === 'db.subscribe') {
        if (typeof a.sub !== 'string') throw { code: 'invalid_argument', message: 'subscribe needs an id.' };
        subs.set(a.sub, { kind: a.kind === 'doc' ? 'doc' : 'query', path: String(a.path), spec: a.spec || null, gen: 0 });
        reply({ result: {} });
        return void runSub(a.sub);
      }
      if (key === 'db.unsubscribe') {
        subs.delete(a.sub);
        return reply({ result: {} });
      }
      if (key === 'assets.upload') {
        if (!(a.blob instanceof Blob)) throw { code: 'invalid_request', message: 'upload() takes a Blob.' };
        const type = String(a.type || a.blob.type || '');
        const r = await fetch(api(`upload?type=${encodeURIComponent(type)}&gen=${gen}`), { method: 'POST', body: a.blob, headers: { 'Content-Type': 'application/octet-stream' } });
        const out = await r.json().catch(() => ({ error: { code: 'upstream_error', message: `HTTP ${r.status}` } }));
        if (out.error) throw out.error;
        return reply({ result: out.result });
      }
      if (capName === 'comments' && ['compose', 'open', 'placed', 'custom', 'mode'].includes(m.method)) return reply({ result: commentsUi(m.method, a) });
      if (key === 'comments.sendToAgent') return reply({ result: await sendToAgent(a) });
      if (key === 'room.sendToAgentSession' && a.deliver === 'stage') {
        const text = typeof a.data === 'string' ? a.data : JSON.stringify(a.data);
        await navigator.clipboard?.writeText(text).catch(() => {});
        toast('Copied for the agent session.');
        return reply({ result: { to: 'clipboard' } });
      }
      const result = await cap(capName, m.method, a);
      if (capName === 'comments' && ['create', 'reply', 'resolve', 'delete', 'move'].includes(m.method)) void refreshThreads();
      reply({ result });
    } catch (error) {
      const e = (error ?? {}) as Any;
      reply({ error: { ...e, code: e.code || 'upstream_error', message: e.message || String(error) } });
    }
  }

  // ---- sample: each call is a stream from frame-host ----------------------------------------------------------------

  interface SampleCall {
    controller: AbortController;
    /** The call's id at frame-host (its `start` event), which tool results name. */
    sample: string | null;
    /** The round of the last `tool` event. */
    round: number;
    /** Answers the page once and stops the stream (no answer when the page is gone). */
    end(body: { result?: unknown; error?: CapErrorBody } | null): void;
  }
  /** The `sample` calls under way, by the page's call id. */
  const samples = new Map<string, SampleCall>();
  /** The calls waiting on the person to allow them where no Shell shows this artifact: the link shown for them. */
  const asking = new Map<string, string>();

  /**
   * The small link that sends the person to allow the page's model calls (`ask`): shown while a call waits on it, gone
   * once no call does. Never in a snapshot's picture.
   */
  function showAsk(): void {
    let link = document.getElementById('sampleAsk') as HTMLAnchorElement | null;
    const url = [...asking.values()].pop();
    if (!url || session?.snapshot) {
      link?.remove();
      return;
    }
    if (!link) {
      link = document.createElement('a');
      link.id = 'sampleAsk';
      link.className = 'sample-ask';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Allow in Open Artifacts';
      link.title = 'This page asks to use a model. Open Artifacts asks you first.';
      // A question asked without a call (permissions.request or manage) is done once the person followed the link.
      link.addEventListener('click', () => {
        for (const key of [...asking.keys()]) if (!samples.has(key)) asking.delete(key);
        setTimeout(showAsk);
      });
      document.body.append(link);
    }
    link.href = url;
  }

  const sampleError = (code: string, message: string): CapErrorBody => ({ code, message });

  /** "Don't allow" was answered in this view (a call ended `not_granted` with no permission recorded): it holds here. */
  let declinedHere = false;
  /** The Shell page where the person can allow the page, as the last state read gave it. */
  let permissionUrl = '';
  /** The outer Shell's answers to `sample_permission`, by the page's call id. */
  const permissionAsks = new Map<string, (state: 'granted' | 'prompt' | 'denied' | null) => void>();

  /** `permissions.state("sample")`: frame-host reads the person's permissions (never a dialog); a decline here holds. */
  async function samplePermission(): Promise<'granted' | 'prompt' | 'denied'> {
    try {
      const r = await fetch(api(`sample/state?client=${client}`), { credentials: 'same-origin' });
      const out = await r.json().catch(() => null);
      if (out && typeof out.url === 'string' && /^https?:\/\//i.test(out.url)) permissionUrl = out.url;
      const state = out?.state;
      if (state === 'granted' || state === 'denied') return state;
    } catch {
      // read as not decided
    }
    return declinedHere ? 'denied' : 'prompt';
  }

  /** The link to the Shell page for a permission question asked where no Shell shows the artifact; gone once followed. */
  function askAt(key: string, url: string): void {
    if (!url) return;
    asking.set(key, url);
    showAsk();
  }

  /** Asks the outer Shell (`sample_permission`) and waits for its answer, at most ten minutes. */
  function askOuter(id: string, op: 'request' | 'manage'): Promise<'granted' | 'prompt' | 'denied' | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(null), 600_000);
      const done = (state: 'granted' | 'prompt' | 'denied' | null): void => {
        clearTimeout(timer);
        permissionAsks.delete(id);
        if (state === 'denied' && op === 'request') declinedHere = true;
        resolve(state);
      };
      permissionAsks.set(id, done);
      toOuter({ openArtifacts: 'sample_permission', id, op });
    });
  }

  /** The page's `sample` methods (`SAMPLE_METHODS`, and `limits`). */
  async function answerSample(m: Any, reply: (body: { result?: unknown; error?: CapErrorBody }) => void): Promise<void> {
    const args: unknown[] = Array.isArray(m.args) ? m.args : [];
    const id = String(m.id ?? '');
    // A site where the viewer's own key answers: the outer Shell runs the calls in the browser.
    if (session?.sampleBy === 'shell') return answerSampleViaShell(m, id, args, reply);
    switch (m.method) {
      case 'sample':
        return runSample(id, args);
      case 'toolResults': {
        reply({ result: null });
        const call = samples.get(String(args[0] ?? ''));
        if (!call || !call.sample) return;
        const out = await post('sample/tool', { sample: call.sample, round: call.round, results: Array.isArray(args[1]) ? args[1] : [] }).catch((e) => ({ error: sampleError('upstream_error', String(e?.message ?? e)) }));
        if (out?.error) call.end({ error: out.error });
        return;
      }
      case 'cancelCall':
        samples.get(String(args[0] ?? ''))?.end({ error: sampleError('cancelled', 'The call was cancelled.') });
        return reply({ result: null });
      case 'imagesRefused':
        return reply({ result: null });
      case 'state':
        return reply({ result: await samplePermission() });
      case 'request': {
        const now = await samplePermission();
        if (now !== 'prompt') return reply({ result: now });
        // The outer Shell asks the person, as it does for a call, without a model call. With no Shell showing the
        // artifact: the same link as a call's ask, and the page hears `prompt` (it learns more from its next call).
        if (!outer) {
          askAt(`request:${id}`, permissionUrl);
          return reply({ result: 'prompt' });
        }
        toPage({ __frame_cap_ack: true, id });
        return reply({ result: await askOuter(id, 'request') });
      }
      case 'manage':
        if (!outer) {
          if (!permissionUrl) await samplePermission();
          askAt(`manage:${id}`, permissionUrl);
          return reply({ result: null });
        }
        await askOuter(id, 'manage');
        return reply({ result: null });
      case 'limits': {
        try {
          const r = await fetch(api(`sample/limits?client=${client}`), { credentials: 'same-origin' });
          const out = await r.json().catch(() => ({ error: sampleError('upstream_error', `HTTP ${r.status}`) }));
          return reply(out?.error ? { error: out.error } : r.ok ? { result: out } : { error: sampleError('upstream_error', `HTTP ${r.status}`) });
        } catch (e) {
          return reply({ error: sampleError('upstream_error', String((e as Error)?.message ?? e)) });
        }
      }
      default:
        return reply({ error: sampleError('capability_removed', `sample.${String(m.method)} is not served here.`) });
    }
  }

  /**
   * One `sample` call: `POST api/frame/sample`, its NDJSON lines turned into the page's messages (`wait` → ack,
   * `delta` and `tool` → progress, `done` / `error` → the answer). The page cancelling, or going away, aborts it.
   */
  async function runSample(id: string, args: unknown[]): Promise<void> {
    if (samples.has(id)) return;
    const controller = new AbortController();
    let over = false;
    const call: SampleCall = {
      controller,
      sample: null,
      round: 0,
      end: (body) => {
        if (over) return;
        over = true;
        samples.delete(id);
        if (asking.delete(id)) showAsk();
        controller.abort();
        if (body) toPage({ __frame_cap_r: true, id, ...body });
      },
    };
    samples.set(id, call);
    const unask = (): void => {
      if (asking.delete(id)) showAsk();
    };
    /** One line; true once it ended the call. */
    const line = (text: string): boolean => {
      let ev: Any;
      try {
        ev = JSON.parse(text);
      } catch {
        return false;
      }
      if (!ev || typeof ev !== 'object') return false;
      const { t, ...rest } = ev;
      if (t === 'start' && typeof ev.sample === 'string') call.sample = ev.sample;
      else if (t === 'wait') toPage({ __frame_cap_ack: true, id });
      else if (t === 'ask' && typeof ev.url === 'string' && /^https?:\/\//i.test(ev.url)) {
        toPage({ __frame_cap_ack: true, id });
        asking.set(id, ev.url);
        showAsk();
      } else if (t === 'delta' && typeof ev.text === 'string') {
        unask();
        toPage({ __frame_cap_p: true, id, p: { type: 'text', text: ev.text } });
      } else if (t === 'tool' && Array.isArray(ev.calls)) {
        unask();
        if (typeof ev.sample === 'string') call.sample = ev.sample;
        call.round = Number(ev.round) || call.round + 1;
        toPage({ __frame_cap_p: true, id, p: { type: 'tool_use', calls: ev.calls } });
      } else if (t === 'done') {
        call.end({ result: rest });
        return true;
      } else if (t === 'error') {
        if (ev.code === 'not_granted') declinedHere = true;
        call.end({ error: { ...rest, code: typeof ev.code === 'string' ? ev.code : 'upstream_error', message: typeof ev.message === 'string' ? ev.message : 'The model call failed.' } });
        return true;
      }
      return false;
    };
    try {
      const [input, modelTier, options] = args;
      const r = await fetch(api('sample'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input, modelTier, options: options ?? {}, client, brokerGen: gen }),
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (!r.ok || !r.body) {
        const out = await r.json().catch(() => null);
        return call.end({ error: out?.error ?? sampleError('upstream_error', `HTTP ${r.status}`) });
      }
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buffered = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let at: number;
        while ((at = buffered.indexOf('\n')) >= 0) {
          const text = buffered.slice(0, at).trim();
          buffered = buffered.slice(at + 1);
          if (text && line(text)) return;
        }
      }
      buffered += decoder.decode();
      if (buffered.trim() && line(buffered.trim())) return;
      call.end({ error: sampleError('upstream_error', 'The model call ended without an answer.') });
    } catch (e) {
      if (!over) call.end({ error: sampleError('upstream_error', `The model call failed: ${String((e as Error)?.message ?? e)}`) });
    }
  }

  // ---- sample through the outer Shell (`session.sampleBy === 'shell'`) ---------------------------------------------
  //
  // On a site the viewer's own key answers: the outer Shell keeps it and calls the endpoint itself. This frame only
  // carries the page's methods there (`sample_call`) and the events back (`sample_ev`), in the same shapes the local
  // stream has, so the page sees no difference. The key never comes here.

  /** What the outer Shell answers, by the id this frame gave the request. */
  const shellAnswers = new Map<string, (ev: Any) => void>();
  let shellSeq = 0;

  /** Whether the page declared `sample: {images: true}` (the outer Shell asks for that tier only then). */
  const sampleImagesDeclared = (): boolean => {
    const declared = session?.capabilities?.sample as Any;
    return !!declared && typeof declared === 'object' && declared.images === true;
  };

  /** Hands one method to the outer Shell; `onEvent` hears each `sample_ev` until it returns true. */
  function toShell(method: 'sample' | 'toolResults' | 'cancel' | 'state' | 'limits', args: unknown[], onEvent: (ev: Any) => boolean): string {
    const key = `s${++shellSeq}`;
    shellAnswers.set(key, (ev) => {
      if (onEvent(ev)) shellAnswers.delete(key);
    });
    toOuter({ openArtifacts: 'sample_call', id: key, method, args, images: sampleImagesDeclared() });
    return key;
  }

  /** One method answered once (`result`, or an `error` event), at most a minute. */
  function askShell(method: 'toolResults' | 'state' | 'limits', args: unknown[]): Promise<{ result?: unknown; error?: CapErrorBody }> {
    return new Promise((resolve) => {
      let key = '';
      const timer = setTimeout(() => {
        shellAnswers.delete(key);
        resolve({ error: sampleError('upstream_error', 'Open Artifacts did not answer.') });
      }, 60_000);
      key = toShell(method, args, (ev) => {
        clearTimeout(timer);
        if (ev?.t === 'error') resolve({ error: { code: typeof ev.code === 'string' ? ev.code : 'upstream_error', message: typeof ev.message === 'string' ? ev.message : 'The call failed.' } });
        else resolve({ result: ev?.value ?? null });
        return true;
      });
    });
  }

  async function answerSampleViaShell(m: Any, id: string, args: unknown[], reply: (body: { result?: unknown; error?: CapErrorBody }) => void): Promise<void> {
    // No Open Artifacts page around this one (the page was opened on its own): nothing holds the viewer's key.
    if (!outer) {
      if (m.method === 'state' || m.method === 'request') return reply({ result: 'prompt' });
      if (m.method === 'manage' || m.method === 'imagesRefused' || m.method === 'toolResults' || m.method === 'cancelCall') return reply({ result: null });
      return reply({ error: sampleError('capability_disabled', 'sample needs this page opened in Open Artifacts on this site, where your own API key answers it.') });
    }
    switch (m.method) {
      case 'sample':
        return runSampleViaShell(id, args);
      case 'toolResults': {
        reply({ result: null });
        const call = samples.get(String(args[0] ?? ''));
        if (!call || !call.sample) return;
        const out = await askShell('toolResults', [call.sample, Array.isArray(args[1]) ? args[1] : []]);
        if (out.error) call.end({ error: out.error });
        return;
      }
      case 'cancelCall':
        samples.get(String(args[0] ?? ''))?.end({ error: sampleError('cancelled', 'The call was cancelled.') });
        return reply({ result: null });
      case 'imagesRefused':
        return reply({ result: null });
      case 'state': {
        const out = await askShell('state', []);
        const state = out.result === 'granted' || out.result === 'denied' ? out.result : declinedHere ? 'denied' : 'prompt';
        return reply({ result: state });
      }
      case 'request': {
        const now = await askShell('state', []);
        if (now.result === 'granted' || now.result === 'denied') return reply({ result: now.result });
        toPage({ __frame_cap_ack: true, id });
        return reply({ result: await askOuter(id, 'request') });
      }
      case 'manage':
        await askOuter(id, 'manage');
        return reply({ result: null });
      case 'limits':
        return reply(await askShell('limits', []));
      default:
        return reply({ error: sampleError('capability_removed', `sample.${String(m.method)} is not served here.`) });
    }
  }

  /** One `sample` call run by the outer Shell: its events become the page's messages, as {@link runSample}'s lines do. */
  function runSampleViaShell(id: string, args: unknown[]): void {
    if (samples.has(id)) return;
    let over = false;
    let key = '';
    const call: SampleCall = {
      controller: new AbortController(),
      sample: null,
      round: 0,
      end: (body) => {
        if (over) return;
        over = true;
        samples.delete(id);
        shellAnswers.delete(key);
        // Cancelled here, or the page went away: the Shell stops the request to the endpoint.
        if (!body || body.error?.code === 'cancelled') toOuter({ openArtifacts: 'sample_call', id: `${key}.x`, method: 'cancel', args: [key] });
        if (body) toPage({ __frame_cap_r: true, id, ...body });
      },
    };
    samples.set(id, call);
    const [input, modelTier, options] = args;
    key = toShell('sample', [input, modelTier, options ?? {}], (ev) => {
      if (!ev || typeof ev !== 'object' || over) return over;
      const { t, ...rest } = ev;
      if (t === 'wait' || t === 'ask') toPage({ __frame_cap_ack: true, id });
      else if (t === 'delta' && typeof ev.text === 'string') toPage({ __frame_cap_p: true, id, p: { type: 'text', text: ev.text } });
      else if (t === 'tool' && Array.isArray(ev.calls)) {
        call.round = Number(ev.round) || call.round + 1;
        toPage({ __frame_cap_p: true, id, p: { type: 'tool_use', calls: ev.calls } });
      } else if (t === 'done') {
        over = true;
        samples.delete(id);
        toPage({ __frame_cap_r: true, id, result: rest });
        return true;
      } else if (t === 'error') {
        if (ev.code === 'not_granted') declinedHere = true;
        over = true;
        samples.delete(id);
        toPage({ __frame_cap_r: true, id, error: { ...rest, code: typeof ev.code === 'string' ? ev.code : 'upstream_error', message: typeof ev.message === 'string' ? ev.message : 'The model call failed.' } });
        return true;
      }
      return false;
    });
    // Tool results name the call by the Shell's id.
    call.sample = key;
  }

  /** The page went away, or was rewired: its `sample` streams stop, unanswered (its runtime ends the calls itself). */
  function dropSamples(): void {
    for (const call of [...samples.values()]) call.end(null);
    mcpShell?.drop();
  }

  // ---- mcp: mcp-shell.js, loaded on the page's first connector message ----------------------------------------------

  let mcpShell: McpShellModule | null = null;
  let mcpShellLoading: Promise<McpShellModule | null> | null = null;
  const mcpShellHost: McpShellHost = {
    client,
    gen: () => gen,
    api: (name) => api(name),
    toPage: (msg) => toPage(msg),
    ask: (key, url) => {
      if (url) asking.set(key, url);
      else if (!asking.delete(key)) return;
      showAsk();
    },
  };
  function loadMcpShell(): Promise<McpShellModule | null> {
    if (mcpShell) return Promise.resolve(mcpShell);
    if (mcpShellLoading) return mcpShellLoading;
    mcpShellLoading = new Promise((resolve) => {
      const slot = '__openArtifactsMcpShell';
      let over = false;
      const done = (): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        Reflect.deleteProperty(window, slot);
        if (!mcpShell) mcpShellLoading = null;
        resolve(mcpShell);
      };
      const timer = setTimeout(done, 15_000);
      Object.defineProperty(window, slot, {
        configurable: true,
        value: (factory: (host: McpShellHost) => McpShellModule) => {
          if (!mcpShell) mcpShell = factory(mcpShellHost);
          done();
        },
      });
      const script = document.createElement('script');
      script.src = new URL('mcp-shell.js', location.href).href;
      script.async = true;
      script.addEventListener('load', done);
      script.addEventListener('error', done);
      document.head.appendChild(script);
    });
    return mcpShellLoading;
  }
  async function answerMcp(m: Any, reply: (body: { result?: unknown; error?: CapErrorBody }) => void): Promise<void> {
    const mod = await loadMcpShell();
    if (!mod) return reply({ error: { code: 'upstream_error', message: 'The connector side of this view did not load.' } });
    mod.answer(m, reply as (body: { result?: unknown; error?: unknown }) => void);
  }

  /** `__frame_cap_want`: a grant with the cap's config, or none (the page's use() resolves null). */
  function answerWant(m: Any): void {
    const name = typeof m.cap === 'string' && /^[a-z][a-z0-9]{0,23}$/.test(m.cap) ? m.cap : null;
    if (!name || typeof m.ver !== 'string' || m.ver.length < 1 || m.ver.length > 128) return;
    const c = name === 'self' ? 'artifact' : name;
    const granted = !!session && c !== 'network' && session.grants.includes(c);
    toPage({ __frame_cap_grant: true, cap: m.cap, ver: m.ver, ...(granted ? { grant: { config: session!.configs[c] ?? {} } } : {}), brokerGen: gen });
  }

  // ---- the page's chrome -------------------------------------------------------

  interface Snapshot {
    v: 1;
    saved?: 'saved' | 'saving' | 'unsaved' | 'reconnecting' | 'readonly';
    unresolved?: number;
    leaveLosesWork?: true;
    actions?: { id: string; disabled?: boolean; why?: string }[];
    exports?: { format: string; disabled?: boolean; interactive?: boolean; bundle?: boolean; variants?: { id: string; disabled?: boolean }[] }[];
    handoffs?: { format: string; disabled?: boolean }[];
    destinations?: { id: string; name?: string; disabled?: boolean }[];
    [k: string]: unknown;
  }

  const chrome = {
    snapshot: null as Snapshot | null,
    /** Hellos answered and none/pokes sent for this load. */
    answered: 0,
    sent: 0,
    lastExportAt: 0,
    /** The export the page is running; `outer` when the outer Shell asked for it (it hears the outcome). */
    pendingExport: null as { request: string; at: number; outer: boolean } | null,
    lastActionAt: 0,
    /** What the outer Shell draws (`draws` of its last `chrome_hello`). */
    outerDraws: new Set<string>(),
  };

  /**
   * Whether the outer Shell draws the page's save state (it said so in its
   * `chrome_hello`). Then the page gets a poke and leaves its own save badge
   * out; otherwise `__frame_chrome_none`, and the page keeps drawing it.
   */
  function hostDrawsSave(): boolean {
    return !!outer && chrome.outerDraws.has('saved');
  }

  




  function toPageCmd(cmd: Record<string, unknown>): void {
    toPage({ __frame_chrome_cmd: true, ...cmd, ...(hostDrawsSave() ? {} : { rows: false }) });
  }

  function chromeHello(): void {
    if (chrome.answered >= 8) return;
    chrome.answered++;
    sendChromeAnswer();
  }

  function sendChromeAnswer(): void {
    if (chrome.sent >= 8) return;
    chrome.sent++;
    if (hostDrawsSave()) toPage({ __frame_chrome_poke: true, words: ['readonly'] });
    else toPage({ __frame_chrome_none: true });
  }

  const SAVED = ['saved', 'saving', 'unsaved', 'reconnecting', 'readonly'];
  const WHY = ['older_version', 'agent_working', 'draft_open', 'comments_on', 'needs_chat', 'unsaved', 'other'];
  const ACTION_ID = /^[a-z][a-z0-9_-]{0,31}$/;
  const FORMAT = /^[a-z0-9]{1,8}$/;
  const isObj = (v: unknown): v is Record<string, Any> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const optBool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';
  const clampN = (v: number): number => Math.max(0, Math.min(9999, v));

  
  function validateSnapshot(raw: unknown): Snapshot | null {
    if (!isObj(raw) || raw.v !== 1) return null;
    const out: Snapshot = { v: 1 };
    if (raw.saved !== undefined) {
      if (!SAVED.includes(raw.saved)) return null;
      out.saved = raw.saved;
    }
    if (raw.unresolved !== undefined) {
      if (typeof raw.unresolved !== 'number' || !Number.isFinite(raw.unresolved)) return null;
      out.unresolved = clampN(Math.floor(raw.unresolved));
    }
    if (raw.leaveLosesWork !== undefined) {
      if (raw.leaveLosesWork !== true) return null;
      out.leaveLosesWork = true;
    }
    if (raw.actions !== undefined) {
      if (!Array.isArray(raw.actions) || raw.actions.length > 18) return null;
      const seen = new Set<string>();
      out.actions = [];
      for (const a of raw.actions) {
        if (!isObj(a) || typeof a.id !== 'string' || !ACTION_ID.test(a.id) || !optBool(a.disabled)) return null;
        if (a.why !== undefined && !WHY.includes(a.why)) return null;
        if (seen.has(a.id)) continue;
        seen.add(a.id);
        out.actions.push({ id: a.id, ...(a.disabled ? { disabled: true } : {}), ...(a.why ? { why: a.why } : {}) });
      }
    }
    const formats = new Set<string>();
    if (raw.exports !== undefined) {
      if (!Array.isArray(raw.exports) || raw.exports.length > 8) return null;
      out.exports = [];
      for (const x of raw.exports) {
        if (!isObj(x) || typeof x.format !== 'string' || !FORMAT.test(x.format) || formats.has(x.format)) return null;
        if (!optBool(x.disabled) || !optBool(x.interactive) || !optBool(x.bundle)) return null;
        let variants: { id: string; disabled?: boolean }[] | undefined;
        if (x.variants !== undefined) {
          if (!Array.isArray(x.variants) || x.variants.length > 8) return null;
          variants = [];
          for (const v of x.variants) {
            if (!isObj(v) || typeof v.id !== 'string' || !ACTION_ID.test(v.id) || !optBool(v.disabled)) return null;
            variants.push({ id: v.id, ...(v.disabled ? { disabled: true } : {}) });
          }
        }
        formats.add(x.format);
        out.exports.push({ format: x.format, ...(x.disabled ? { disabled: true } : {}), ...(x.interactive ? { interactive: true } : {}), ...(x.bundle ? { bundle: true } : {}), ...(variants ? { variants } : {}) });
      }
    }
    if (raw.handoffs !== undefined) {
      if (!Array.isArray(raw.handoffs)) return null;
      out.handoffs = [];
      for (const h of raw.handoffs) {
        if (!isObj(h) || typeof h.format !== 'string' || !FORMAT.test(h.format) || formats.has(h.format) || !optBool(h.disabled)) return null;
        formats.add(h.format);
        out.handoffs.push({ format: h.format, ...(h.disabled ? { disabled: true } : {}) });
      }
      if (formats.size > 8) return null;
    }
    if (raw.destinations !== undefined) {
      if (!Array.isArray(raw.destinations) || raw.destinations.length > 8) return null;
      out.destinations = [];
      for (const d of raw.destinations) {
        if (!isObj(d) || typeof d.id !== 'string' || !optBool(d.disabled)) return null;
        // eslint-disable-next-line no-control-regex
        if (d.name !== undefined && (typeof d.name !== 'string' || [...d.name].length > 48 || /[\u0000-\u001f\u007f]/.test(d.name))) return null;
        out.destinations.push({ id: d.id, ...(d.name !== undefined ? { name: d.name } : {}), ...(d.disabled ? { disabled: true } : {}) });
      }
    }
    if (raw.shareNotice !== undefined) {
      const n = raw.shareNotice;
      if (!isObj(n) || typeof n.text !== 'string' || n.text.length > 2000 || n.tone !== 'warning') return null;
      out.shareNotice = { text: n.text, tone: 'warning' };
    }
    if (raw.hasContent !== undefined) {
      if (typeof raw.hasContent !== 'boolean') return null;
      out.hasContent = raw.hasContent;
    }
    if (raw.ownChat !== undefined) {
      if (raw.ownChat !== true) return null;
      out.ownChat = true;
    }
    if (raw.ground !== undefined) {
      if (typeof raw.ground !== 'string' || !/^#[0-9a-f]{6}$/i.test(raw.ground)) return null;
      out.ground = raw.ground;
    }
    for (const k of ['footInset', 'footSlotX', 'footSlotY', 'footSlotW']) {
      if (raw[k] === undefined) continue;
      if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) return null;
      out[k] = clampN(raw[k]);
    }
    return out;
  }

  let lastSnapshotText = '';
  function chromeReport(raw: unknown): void {
    
    if (raw === null && chrome.snapshot) {
      chrome.snapshot = null;
      lastSnapshotText = '';
      sendReport();
      return;
    }
    const snap = validateSnapshot(raw);
    if (!snap) return;
    const text = JSON.stringify(snap);
    const first = chrome.snapshot === null;
    chrome.snapshot = snap;
    if (first && hostDrawsSave()) sendChromeAnswer();
    if (text === lastSnapshotText) return;
    lastSnapshotText = text;
    sendReport();
  }

  /** The export entries the outer Shell lists: one per format (and variant), labelled by format. */
  function exportItems(): { item: ChromeExportItem; format: string; variant?: string; interactive?: boolean }[] {
    const out: { item: ChromeExportItem; format: string; variant?: string; interactive?: boolean }[] = [];
    for (const x of chrome.snapshot?.exports ?? []) {
      if (x.disabled) continue;
      const label = x.format.toUpperCase();
      const live = (x.variants ?? []).filter((v) => !v.disabled);
      if (live.length) for (const v of live) out.push({ item: { label: `${label} (${v.id})` }, format: x.format, variant: v.id, ...(x.interactive ? { interactive: true } : {}) });
      else out.push({ item: { label, ...(x.interactive ? { description: 'Opens the page’s export options' } : {}) }, format: x.format, ...(x.interactive ? { interactive: true } : {}) });
    }
    return out;
  }

  const REQUEST = /^[A-Za-z0-9_-]{16,64}$/;

  /**
   * Starts an export in the page (`__frame_chrome_cmd {cmd:'export'}`) when the
   * format (and variant) is declared and enabled, rate-limited.
   */
  function startExport(format: string, variant: string | undefined, request: string, fromOuter: boolean): 'started' | 'busy' | 'unsupported' {
    if (format === SHELL_PRINT && variant === undefined && shellPrints()) return startPrint(request, fromOuter);
    const x = chrome.snapshot?.exports?.find((e) => e.format === format);
    if (!x || x.disabled) return 'unsupported';
    if (variant !== undefined && !(x.variants ?? []).some((v) => v.id === variant && !v.disabled)) return 'unsupported';
    const now = Date.now();
    if (now - chrome.lastExportAt < 250) return 'busy';
    if (chrome.pendingExport && now - chrome.pendingExport.at < 5000) return 'busy';
    chrome.lastExportAt = now;
    chrome.pendingExport = { request, at: now, outer: fromOuter };
    toPageCmd({ cmd: 'export', format, request, interactive: true, ...(variant ? { variant } : {}), sender: 'viewer' });
    return 'started';
  }

  /** `export {label}` from a v1 outer Shell. */
  function runExport(label: string): void {
    const hit = exportItems().find((x) => x.item.label === label);
    if (hit) startExport(hit.format, hit.variant, randomId(24), false);
  }

  /** `export_format` from the outer Shell: its request id goes to the page as it is, and the outcome back. */
  function runExportFormat(c: Extract<ChromeCommand, { cmd: 'export_format' }>): void {
    const request = typeof c.request === 'string' ? c.request : '';
    if (!REQUEST.test(request)) return;
    const variant = typeof c.variant === 'string' ? c.variant : undefined;
    const state = typeof c.format === 'string' ? startExport(c.format, variant, request, true) : 'unsupported';
    toOuter({ openArtifacts: 'chrome_export', request, state });
  }

  /** The page declined an export, or its file was saved. */
  function exportEnded(request: unknown, state: 'declined' | 'done' | 'failed'): void {
    const pending = chrome.pendingExport;
    if (!pending || pending.request !== request) return;
    chrome.pendingExport = null;
    if (pending.outer) toOuter({ openArtifacts: 'chrome_export', request: pending.request, state });
  }

  // ---- printing a page that declares no exports of its own ----------------------------------------------------------

  /** The format this shell offers when the page declares none: the browser's print dialog, for paper or a PDF. */
  const SHELL_PRINT = 'print';
  /** How long the page has to lay itself out for paper. */
  const PRINT_READY_MS = 60_000;
  /** Tallest page this shell prints, in CSS pixels. */
  const PRINT_MAX_HEIGHT = 500_000;
  const shellPrints = (): boolean => !!frame && !chrome.snapshot?.exports?.length;

  interface PrintJob {
    request: string;
    timer: ReturnType<typeof setTimeout> | null;
    sheet: HTMLStyleElement | null;
  }
  let printing: PrintJob | null = null;

  /** Asks the page to lay itself out for paper; it answers `__frame_print_ready` with its height and sheet height. */
  function startPrint(request: string, fromOuter: boolean): 'started' | 'busy' {
    const now = Date.now();
    if (now - chrome.lastExportAt < 250) return 'busy';
    if (printing?.sheet) endPrint(false, 'done');
    if (printing || (chrome.pendingExport && now - chrome.pendingExport.at < 5000)) return 'busy';
    chrome.lastExportAt = now;
    chrome.pendingExport = { request, at: now, outer: fromOuter };
    printing = { request, timer: setTimeout(() => endPrint(false, 'failed'), PRINT_READY_MS), sheet: null };
    toPageCmd({ cmd: 'export', format: SHELL_PRINT, request, sender: 'viewer' });
    return 'started';
  }

  const printNumber = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  /** The page is laid out: this document prints the frame at its full height, one sheet per page of it. */
  function printReady(m: Record<string, unknown>): void {
    const job = printing;
    if (!job || job.sheet || m.request !== job.request || !frame) return;
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    const height = Math.min(Math.ceil(printNumber(m.h)), PRINT_MAX_HEIGHT);
    const sheet = Math.min(Math.max(printNumber(m.page), height / 500), height);
    const width = Math.ceil(frame.getBoundingClientRect().width);
    if (!(width > 0) || !(sheet > 0)) return endPrint(false, 'failed');
    frame.dataset.printing = '';
    const style = document.createElement('style');
    style.textContent =
      `@page{size:${width + 64}px ${Math.ceil(sheet) + 64}px;margin:32px}` +
      '@media print{html,body{height:auto;overflow:visible;background:none}body>:not(#stage){display:none!important}' +
      '#stage{position:static}#stage iframe:not([data-printing]){display:none}' +
      `#stage iframe[data-printing]{position:static;display:block;outline:none;height:${height - 1}px!important}}`;
    document.head.append(style);
    job.sheet = style;
    addEventListener('afterprint', () => endPrint(true, 'done'), { once: true });
    window.print();
  }

  /** Printing is over (or never started): the page goes back to the screen, and the request hears how it went. */
  function endPrint(printed: boolean, state: 'declined' | 'done' | 'failed'): void {
    const job = printing;
    if (!job) return;
    printing = null;
    if (job.timer) clearTimeout(job.timer);
    job.sheet?.remove();
    if (frame) delete frame.dataset.printing;
    toPage({ __frame_print_done: true, printed });
    exportEnded(job.request, state);
  }

  // ---- what the page says about itself (its review module) ----------------------------------------------------------

  /** How long the page has to answer a review command. */
  const REVIEW_ANSWER_MS = 5000;
  let reviewSeq = 0;
  const reviewWaiting = new Map<number, (value: unknown) => void>();

  /** Sends the page a review command and waits for its answer: undefined when none came in time. */
  function askPage(op: string, fields: Record<string, unknown> = {}): Promise<unknown> {
    const n = ++reviewSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        reviewWaiting.delete(n);
        resolve(undefined);
      }, REVIEW_ANSWER_MS);
      reviewWaiting.set(n, (value) => {
        clearTimeout(timer);
        reviewWaiting.delete(n);
        resolve(value);
      });
      toPage({ __fr_cmd: { ...fields, op, n } });
    });
  }

  function reviewHeard(m: Record<string, unknown>): void {
    if (m.op === 'answer' && typeof m.n === 'number') reviewWaiting.get(m.n)?.(m.value);
  }

  /** What the page shows and what is wrong with it, for a snapshot to hand the agent with its picture. */
  async function lookAtPage(): Promise<{ outline: string; problems: string[] } | null> {
    const [view, problems] = await Promise.all([askPage('view'), askPage('problems')]);
    if (!isObj(view)) return null;
    return {
      outline: typeof view.outline === 'string' ? view.outline : '',
      problems: Array.isArray(problems) ? problems.filter((p): p is string => typeof p === 'string').slice(0, 40) : [],
    };
  }
  // The camera's: a snapshot visit asks it once the page is drawn (frame/snapshot-action.ts).
  Object.defineProperty(window, '__openArtifactsLook', { value: () => (session?.snapshot ? lookAtPage() : Promise.resolve(null)) });

  /** `action {id}` from the outer Shell: runs a declared, enabled page action. */
  function runAction(id: unknown): void {
    if (typeof id !== 'string') return;
    const action = chrome.snapshot?.actions?.find((a) => a.id === id);
    if (!action || action.disabled) return;
    const now = Date.now();
    if (now - chrome.lastActionAt < 250) return;
    chrome.lastActionAt = now;
    toPageCmd({ cmd: 'action', id });
  }

  
  const WHY_OUT: Record<string, ChromeWhy> = { needs_chat: 'needs_agent' };
  const whyOut = (why: string | undefined): ChromeWhy | undefined => (why ? (WHY_OUT[why] ?? (why as ChromeWhy)) : undefined);

  /** The snapshot's actions and export formats, as the outer Shell's report has them. */
  function snapshotChrome(snap: Snapshot | null): Pick<ChromeReport, 'saved' | 'leaveLosesWork' | 'actions' | 'formats' | 'shareNotice' | 'hasContent'> {
    if (!snap) return {};
    const actions: ChromeAction[] | undefined = snap.actions?.map((a) => {
      const why = whyOut(a.why);
      return { id: a.id, ...(a.disabled ? { disabled: true } : {}), ...(why ? { why } : {}) };
    });
    const formats: ChromeFormat[] | undefined = snap.exports?.map((x) => ({
      format: x.format,
      ...(x.disabled ? { disabled: true } : {}),
      ...(x.interactive ? { interactive: true } : {}),
      ...(x.variants?.length ? { variants: x.variants.map((v) => ({ id: v.id, ...(v.disabled ? { disabled: true } : {}) })) } : {}),
    }));
    return {
      ...(snap.saved ? { saved: snap.saved } : {}),
      ...(snap.leaveLosesWork ? { leaveLosesWork: true } : {}),
      ...(actions ? { actions } : {}),
      ...(formats ? { formats } : {}),
      ...(snap.shareNotice ? { shareNotice: snap.shareNotice as { text: string; tone: 'warning' } } : {}),
      ...(typeof snap.hasContent === 'boolean' ? { hasContent: snap.hasContent } : {}),
    };
  }

  // ---- the Open Artifacts Shell (outer) ------------------------------------------------------------------------------

  /**
   * Whether the owner's agent is at work: read once a page asks (`__frame_agent_activity_ask`), then every ten seconds
   * while the agent is available; a page that never asks costs no reads. `read` numbers the reads: only the latest one
   * answers and arms the next, so reads that overlap (an ask while one is out) leave one loop.
   */
  const activity = { asked: false, asks: 0, working: false, known: false, read: 0, timer: null as ReturnType<typeof setTimeout> | null };

  function toOuter(msg: PageToShell): void {
    if (!outer || !outerOrigin) return;
    try {
      // Both envelope keys: a Shell from before the rename reads `openArtifact`.
      outer.postMessage(withLegacyEnvelope(msg), outerOrigin);
    } catch {
      // the Shell went away
    }
  }

  function sendReport(): void {
    const snap = chrome.snapshot;
    // The page's own count when it keeps comments elsewhere; ours when they are in comments.json.
    const count = session?.comments?.available ? comments.count : (snap?.unresolved ?? 0);
    const report: ChromeReport = {
      comments: { available: !!session?.comments?.available, on: comments.on, open: comments.listOpen, count, pageButton: comments.pageButton },
      agent: { available: !!session?.agent?.available, listening: false, busy: activity.working },
      history: false,
      share: false,
      shareOn: false,
      // Older Shells list these by label (`exports` / `export`); newer ones use `formats`.
      exports: exportItems().length > 0,
      ...snapshotChrome(snap),
      // Only where the Dev panel is this viewer's: the Shell's bar then has its button.
      ...(devShown() ? { dev: { open: dev.open && !dev.win, ...(dev.win ? { window: dev.win.name } : {}), ...(devTotal() ? { waiting: devTotal() } : {}) } } : {}),
    };
    if (shellPrints()) report.formats = [{ format: SHELL_PRINT }];
    dev.reported = devReported();
    toOuter({ openArtifacts: 'chrome_report', protocol: CHROME_PROTOCOL, report });
  }

  function fromOuter(m: ShellToPage): void {
    if (m.openArtifacts === 'chrome_hello') {
      const draws = new Set(Array.isArray(m.draws) ? m.draws.filter((d): d is NonNullable<typeof d> => typeof d === 'string') : []);
      const before = hostDrawsSave();
      chrome.outerDraws = draws;
      // The outer Shell started (or stopped) drawing the save state: tell the page, so it hides (or shows) its badge.
      if (hostDrawsSave() !== before && chrome.snapshot) {
        chrome.sent = Math.min(chrome.sent, 7);
        sendChromeAnswer();
      }
      sendReport();
      // The Shell's bar has the Dev button (or no longer has it): this shell's own goes (or comes back).
      return syncDev();
    }
    // This host watches the artifact's files itself (a change reloads the page here).
    if (m.openArtifacts === 'files_changed') return toOuter({ openArtifacts: 'files_changed_ok' });
    if (m.openArtifacts === 'sample_permission_r') {
      const state = m.state === 'granted' || m.state === 'prompt' || m.state === 'denied' ? m.state : null;
      return permissionAsks.get(String(m.id))?.(state);
    }
    if (m.openArtifacts === 'sample_ev') return shellAnswers.get(String(m.id))?.(m.ev);
    if (m.openArtifacts === 'translate') return toPage({ __ft_cmd: { action: m.action, target: m.target, engineHost: m.engineHost === true } });
    if (m.openArtifacts === 'translate_text_r') return toPage({ __ft_xlr: { id: m.id, texts: m.texts, error: m.error } });
    if (m.openArtifacts !== 'chrome_cmd') return;
    const c = m as ChromeCommand;
    if (c.cmd === 'comments_mode') setMode(c.on ?? !comments.on);
    else if (c.cmd === 'comments_list') setList(c.open ?? !comments.listOpen);
    else if (c.cmd === 'exports') toOuter({ openArtifacts: 'chrome_exports', id: c.id, items: exportItems().map((x) => x.item) });
    else if (c.cmd === 'export') runExport(c.label);
    else if (c.cmd === 'export_format') runExportFormat(c);
    else if (c.cmd === 'action') runAction(c.id);
    else if (c.cmd === 'dev') toggleDev(c.open, c.pointer === true);
  }

  async function pollActivity(): Promise<void> {
    const read = ++activity.read;
    if (activity.timer) clearTimeout(activity.timer);
    activity.timer = null;
    const out = await post('activity', {}).catch(() => null);
    if (read !== activity.read) return;
    const working = !!out?.working;
    if (!activity.known || working !== activity.working || activity.asked) {
      activity.asked = false;
      activity.known = true;
      activity.working = working;
      toPage({ __frame_agent_activity: true, working });
      sendReport();
    }
    if (session?.agent?.available) activity.timer = setTimeout(pollActivity, 10_000);
  }

  // ---- anchors (the page's #fragment) ---------------------------------------------------------------------------------

  const RESERVED_FRAGMENT = /^(sidebar|settings|customize|upgrade|downloads)$/;
  const validFragment = (f: unknown): string => (typeof f === 'string' && /^[A-Za-z0-9._~-]{1,128}$/.test(f) && !f.startsWith('comment-') && !RESERVED_FRAGMENT.test(f) ? f : '');
  let anchorTimer: ReturnType<typeof setTimeout> | null = null;

  /** The page reports where it is: this shell's own URL follows (replaceState only; here: no pushState history). */
  function onAnchor(fragment: unknown): void {
    const frag = validFragment(fragment);
    if (anchorTimer) clearTimeout(anchorTimer);
    anchorTimer = setTimeout(() => {
      const current = location.hash.slice(1);
      if (frag === current || (!frag && current && !validFragment(current))) return;
      history.replaceState(history.state, '', `${location.pathname}${location.search}${frag ? `#${frag}` : ''}`);
    }, 250);
  }

  // ---- keys -------------------------------------------------------------------------------------------------------------

  function onEscape(): void {
    // The Dev panel over the whole page is in front of all of these.
    if (dev.covers) dismissDev(true);
    else if (notes.on || notes.views?.open()) escapeNotes();
    else if (views?.open()) closeCard();
    else if (comments.listOpen) setList(false);
    else if (comments.on) setMode(false);
    // Esc with the focus here, outside the page, leaves inspect mode too.
    else if (inspect.on) toggleInspect();
  }

  // ---- comments -----------------------------------------------------------------------------------------------------
  
  // and the list; the threads live behind the `comments` capability.

  type Point = { x: number; y: number } | null | undefined;

  
  const LINK_RETRY_MS = 300;
  const LINK_TRIES = 30;
  /** Most pins one `placed` map carries. */
  const MAX_PLACED = 256;

  const comments = {
    on: false,
    listOpen: false,
    count: 0,
    threads: [] as PageThread[],
    /** The threads were listed at least once. */
    listed: false,
    /** Bumped on every capability switch and thread-list fetch so stale responses are dropped. */
    refreshSeq: 0,
    /** The page registered custom anchors (`customAnchors`). */
    custom: false,
    /** …and wants its pins drawn outside comment mode too (`pinsOutsideMode`). */
    customPins: false,
    /** …and can move a thread to where a pin is dropped (`move`). */
    movable: false,
    /** The page draws its own comments button (`__frame_comments_request {drawn}`). */
    pageButton: false,
    placed: {} as Record<string, Point>,
  };
  const sendTickets = new Map<string, (m: Any) => void>();

  /** The comment views (comments.js), mounted once the bundle is there. */
  let views: FrameCommentsUi | null | undefined;
  function ui(): FrameCommentsUi | null {
    if (views !== undefined) return views;
    const bundle = window.__openArtifactsFrameComments;
    if (!bundle) return null;
    views = bundle.mount(
      $('comments-ui'),
      {
        cap: (method, arg) => cap('comments', method, arg, true),
        sendToAgent: (a) => sendToAgent(a, true),
        refresh: refreshThreads,
        agent: () => ({ available: !!session?.agent?.available, name: agentName(), ...(session?.agent?.wakesIdle === false ? { wakesIdle: false } : {}) }),
        activeChanged: (id) => {
          pushThreads();
          if (!id) return;
          // One card on the page at a time: the Dev panel's gives way (the words of a box are in the next one).
          notes.views?.close();
        },
        listChanged: (open) => setList(open),
        modeChanged: (on) => setMode(on),
        composingChanged: (open) => {
          if (open) notes.views?.close();
          toPage({ __open_artifacts_comments: true, op: 'composing', state: open });
        },
        reveal: (id) => {
          // The page only reveals threads it has.
          pushThreads();
          toPage({ __open_artifacts_comments: true, op: 'reveal', id });
        },
        move: (id, at) => movePin(id, at),
        // Not over a note being written since: it is a press on its pin away.
        opensCreated: () => !writingNote(),
        toast,
      },
      
      { launcher: !outer },
    );
    views.setThreads(comments.threads);
    views.setPlaced(comments.placed);
    views.setMode(comments.on);
    views.setPageButton(comments.pageButton);
    views.setMovable(comments.movable);
    return views;
  }
  /** The views, or a note that they did not load (frame-host from source, not built). */
  function needUi(): FrameCommentsUi | null {
    const out = ui();
    if (!out) toast('Comments need the frame client built: node scripts/build.mjs --only frame');
    return out;
  }

  function setCount(n: number): void {
    if (n === comments.count) return;
    comments.count = n;
    sendCommentsState();
    sendReport();
  }

  function sendCommentsState(): void {
    const available = !!session?.comments?.available;
    toPage({ __frame_comments: true, offered: available, available, showsList: available, on: comments.on, listOpen: comments.listOpen, count: comments.count });
  }

  /**
   * The artifact's Comments were turned off, or on again, while it is open here. Off: comment mode, the list and the
   * card end, so the page has its clicks back, and nothing read before is kept (the threads first: closing a card hands
   * the page the pins again). On: the threads are read.
   */
  function commentsSwitched(): void {
    comments.refreshSeq += 1;
    const available = !!session?.comments?.available;
    if (!available) {
      comments.threads = [];
      comments.listed = false;
      comments.count = 0;
      setMode(false);
      setList(false);
      closeCard();
      moves.clear();
      setPlaced({});
      views?.setThreads([]);
      pushThreads();
    }
    // The views' own Comments button, where no bar has one.
    if (views) $('comments-ui').hidden = !available;
    else if (available && !outer) ui();
    sendCommentsState();
    sendReport();
    if (available) void refreshThreads();
  }

  function setMode(on: boolean): void {
    on = !!on;
    // Always off when asked: a page must not stay in a mode nobody can leave.
    if (on && !session?.comments?.available) return;
    if (on === comments.on) return;
    // One of the two takes the page's clicks at a time.
    if (on) {
      setNoting(false);
      notes.views?.close();
    }
    comments.on = on;
    if (!on) {
      closeCard();
      if (!comments.customPins) setPlaced({});
    }
    ui()?.setMode(on);
    toPage({ __open_artifacts_comments: true, op: 'mode', on });
    layoutDev();
    sendCommentsState();
    sendReport();
  }

  function setList(open: boolean): void {
    if (comments.listOpen === !!open || (open && !session?.comments?.available)) return;
    const views = open ? needUi() : ui();
    if (open && !views) return;
    comments.listOpen = !!open;
    views?.setList(comments.listOpen);
    sendCommentsState();
    sendReport();
  }

  /** `__frame_comments_request`: `{drawn}` the page draws its own comments button; `{show}` opens or closes the list. */
  function commentsRequest(m: Any): void {
    if (typeof m.drawn === 'boolean' && m.drawn !== comments.pageButton) {
      comments.pageButton = m.drawn;
      ui()?.setPageButton(m.drawn);
      sendReport();
    }
    if (typeof m.show === 'boolean') setList(m.show);
  }

  function setPlaced(map: Record<string, Point>): void {
    comments.placed = map;
    views?.setPlaced(map);
  }

  /** Where the page put each pin (viewport points): kept only while pins show, at most 256, each null or finite. */
  function onPlaced(raw: unknown): void {
    if (!comments.on && !comments.customPins) return;
    const out: Record<string, Point> = {};
    if (raw && typeof raw === 'object') {
      let n = 0;
      for (const [k, v] of Object.entries(raw as Record<string, Any>)) {
        if (n++ >= MAX_PLACED) break;
        out[k] = v && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x, y: v.y } : null;
      }
    }
    setPlaced(out);
    // Pins show as soon as the page places them, before any card is opened.
    if (Object.keys(out).length) ui();
  }

  async function refreshThreads(): Promise<void> {
    if (!session?.comments?.available) return;
    const seq = ++comments.refreshSeq;
    let nextThreads: PageThread[];
    try {
      const r = await cap('comments', 'list', { all: true }, true);
      // Stale (superseded by a newer read or capability switch) or turned off while the list was on its way.
      if (seq !== comments.refreshSeq || !session?.comments?.available) return;
      nextThreads = r.threads || [];
    } catch {
      return;
    }
    comments.threads = nextThreads;
    comments.listed = true;
    setCount(comments.threads.reduce((n, t) => (t.resolved ? n : n + (t.messages?.length || 0)), 0));
    if (comments.threads.length) ui()?.setThreads(comments.threads);
    else views?.setThreads(comments.threads);
    pushThreads();
    // The Dev panel lists them with its own.
    if (dev.open && dev.tab === 'notas' && dev.drawn && notes.last) drawDevNotes(notes.last);
  }

  function pushThreads(): void {
    const active = views?.active() ?? null;
    toPage({ __open_artifacts_comments: true, op: 'threads', threads: comments.threads.map((t) => ({ id: t.id, anchor: t.anchor, resolved: t.resolved, active: t.id === active })) });
  }

  function commentsUi(method: string, a: Any): unknown {
    if (method === 'custom') {
      comments.custom = !!a.on;
      comments.customPins = !!a.on && !!a.pins;
      comments.movable = !!a.on && !!a.move;
      views?.setMovable(comments.movable);
      if (!a.on) setPlaced({});
      // the current state right after registering.
      if (a.on && comments.on) toPage({ __open_artifacts_comments: true, op: 'mode', on: true });
      if (a.on) pushThreads();
      return {};
    }
    if (method === 'mode') {
      setMode(!!a.on);
      return {};
    }
    if (method === 'placed') {
      onPlaced(a.map);
      return {};
    }
    if (method === 'compose') {
      // While registered, compose is the viewer's click: it turns comment mode on.
      if (comments.custom && a.click && !comments.on) setMode(true);
      const views = needUi();
      if (!views) return { opened: false };
      const typed = views.draftText();
      // A composer with text in it stays (an area is drawn on purpose, so it replaces it).
      if (typed !== null && typed.trim() && !a.area) return { opened: false };
      // A click while an empty composer or a card is open closes it first.
      if (a.click && !a.area && views.open()) {
        views.close();
        return { opened: false };
      }
      views.compose(a.anchor, a.at, typeof a.label === 'string' ? a.label : undefined, typeof a.detail === 'string' ? a.detail : undefined);
      return { opened: true };
    }
    if (method === 'open') {
      return { opened: !!needUi()?.openThread(String(a.id ?? ''), a.at || comments.placed[a.id]) };
    }
    return {};
  }

  /** Closes the card or composer (the views tell the page which thread is open). */
  function closeCard(): void {
    views?.close();
  }

  // A press in the page outside comment mode: the card closes, and an empty composer.
  window.addEventListener('blur', () => {
    setTimeout(() => {
      if (!comments.on && frame && document.activeElement === frame) views?.outsidePress();
      if (!notes.on && frame && document.activeElement === frame) notes.views?.outsidePress();
    });
  });

  /** A pin dropped at a viewport point: the page says what is there, then the thread moves. */
  let moveSeq = 0;
  const moves = new Map<number, string>();
  function movePin(id: string, at: { x: number; y: number }): void {
    if (!comments.movable) return;
    const n = ++moveSeq;
    moves.set(n, id);
    setTimeout(() => moves.delete(n), 5000);
    toPage({ __open_artifacts_comments: true, op: 'move', n, id, x: at.x, y: at.y });
  }
  async function onMoved(m: Any): Promise<void> {
    const id = moves.get(m.n);
    moves.delete(m.n);
    if (!id || m.refused || m.anchor === undefined) return;
    try {
      await cap('comments', 'move', { threadId: id, anchor: m.anchor, ...(typeof m.label === 'string' ? { label: m.label } : {}), ...(typeof m.detail === 'string' ? { detail: m.detail } : {}) }, true);
    } catch (error) {
      toast((error as Any)?.message || 'Could not move the comment.');
    }
    void refreshThreads();
  }

  function boundedCommentText(value: unknown, maxBytes: number): string | undefined {
    if (typeof value !== 'string' || value.length > maxBytes || !value.trim()) return undefined;
    return new TextEncoder().encode(value).length <= maxBytes ? value : undefined;
  }

  const agentName = (): string => session?.agent?.name || 'the agent';

  /** A comment for the agent: a page that takes it itself (onSendToAgent) says so; otherwise the server wakes the agent. */
  /** `own`: from the shell's comments UI (see {@link cap}); a page's call returns what the page may see. */
  async function sendToAgent(a: Record<string, unknown>, own = false): Promise<unknown> {
    // A page that declares no `comments` has no listener to ask, and is not shown what the person wrote.
    if (!session?.grants.includes('comments')) {
      const out = await cap('comments', 'sendToAgent', a, own);
      void refreshThreads();
      return out;
    }
    const ticket = randomId(10);
    const asked = new Promise<Any>((resolve) => {
      let timer = setTimeout(() => {
        if (sendTickets.delete(ticket)) resolve({ handled: false });
      }, 1500);
      sendTickets.set(ticket, (m) => {
        if (m?.pending === true) {
          // The page's listeners are working on it: give them two minutes.
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (sendTickets.delete(ticket)) resolve({ handled: false });
          }, 120_000);
          return;
        }
        clearTimeout(timer);
        resolve(m);
      });
    });
    toPage({ __open_artifacts_comments: true, op: 'send', ticket, payload: a });
    const r = await asked;
    const reply = boundedCommentText(r?.reply, 500);
    if (r?.handled === true) return { status: 'handled', ...(reply && { reply }) };
    const out = await cap('comments', 'sendToAgent', a, own);
    void refreshThreads();
    return reply ? { ...out, reply } : out;
  }

  /** `?comment=<id>`: the thread is shown once the threads are listed, retried until the page placed its pin. */
  let askedThreadDone = false;
  function openAskedThread(): void {
    const id = params.get('comment');
    if (!id || askedThreadDone) return;
    askedThreadDone = true;
    const url = new URL(location.href);
    url.searchParams.delete('comment');
    history.replaceState(history.state, '', url.href);
    const start = (waits: number): void => {
      if (!comments.listed) {
        if (waits > 0) setTimeout(() => start(waits - 1), LINK_RETRY_MS);
        return;
      }
      const t = comments.threads.find((x) => x.id === id || x.id.startsWith(id));
      if (!t) return;
      const attempt = (n: number): void => {
        needUi()?.show(t.id);
        if (comments.placed[t.id] || n <= 1) return;
        setTimeout(() => attempt(n - 1), LINK_RETRY_MS);
      };
      attempt(LINK_TRIES);
    };
    start(LINK_TRIES);
  }

  // ---- the Dev panel (the open questions, and the owner's answers to them) ----------------------------------------------

  /**
   * The owner's Dev panel, on a page artifact that turns it on: docked beside the page, which gets narrower and is
   * never covered (see {@link layoutDev}; on a narrow window the panel takes it all), the questions an agent left in the
   * artifact's `duvidas` collection and nobody answered yet (`GET api/frame/dev/duvidas`, a page at a time). A question
   * the server says this viewer may answer (it carries its `sha256`) has its ready answers as buttons and a field for
   * another answer: either writes the answer (`POST api/frame/dev/duvidas/answer`, with the `sha256` the question was
   * read with), and the list is read again. Any other question is shown only.
   *
   * Its button is in the outer Shell's bar where that Shell draws it (`chrome_hello` names `dev`; the report's `dev`
   * says the panel is there and whether it is open, `chrome_cmd {cmd: 'dev'}` opens and closes it): this shell's own
   * button, at the bottom left, is then hidden. Without such a Shell (none, or an older one) it is as before.
   *
   * The panel has tabs, and opens on the one it was closed on (the first, to begin with): "Para você" (those questions,
   * then the agent's work that waits for the owner; how many both are is beside its name and on the Dev button); "Comentários" (what the owner found
   * wrong, written on the page itself or here as one new document of `dev_notes` each, `POST api/frame/dev/notes`, and what the agent made
   * of it: `GET api/frame/dev/notes`); and "Andamento" (the agent's work as its `andamento` documents say it: a
   * board, one column for each status where the panel has room for four and one under the other where it has not, and when an agent last read the owner's words: `GET api/frame/dev/andamento`, read only);
   * and "Plano" (that work and those questions as one path, from what is done to what is planned: `GET
   * api/frame/dev/plano`; pressing a point of it goes into it, in place, and its questions are answered as in "Para você").
   *
   * It can also be in a browser window of its own, for a second screen ({@link openDevWindow}): the same elements, moved
   * there and still run by this script, so a tab added here is there too; the page then has all of this window.
   *
   * Nothing of the panel is in the document until the session says it is this viewer's (`session.dev`; questions or
   * not, a note can be written), and the server refuses the reads and the writes to anyone else whatever this script
   * does. Its words are in Portuguese, as the questions are.
   */
  /** The panel's icons, as paths of a 24 px square. */
  const DEV_ICONS = {
    comment: 'M4 20V12a8 8 0 1 1 8 8Z',
    close: 'M6 6l12 12M18 6L6 18',
    ask: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M10 10a2 2 0 1 1 2.5 2v1M12.3 16v.1',
    message: 'M4 5h16v14H4zM4 7l8 6 8-6',
    ok: 'M5 12.5l4.5 4.5L19 7.5',
    later: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 8v4l3 2',
    back: 'M19 12H5M11 6l-6 6 6 6',
    doing: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    doubt: 'M9 9a3 3 0 1 1 4.2 2.7c-.8.4-1.2 1-1.2 1.8M12 17.5v.1',
    planned: 'M12 5l7 7-7 7-7-7z',
    away: 'M13 4h7v7M20 4l-9 9M9 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4',
  };
  const DEV_DUVIDAS = 'duvidas' as const;
  const DEV_PAGE = 50;
  /** Pages read for one list: past this many the list says there is more. */
  const DEV_MAX_PAGES = 40;
  /**
   * Times one list is read again from the top when the questions change between two of its pages (409
   * `stale_cursor`): past this many, the list says it could not be read.
   */
  const DEV_RESTARTS = 3;
  /** The longest answer or comment that is sent: the server's limit, under its own type, so another number does not compile. */
  const DEV_TEXT_MOST: typeof DEV_TEXT_MAX = 40_000;
  /** How long what an answer got (written, or why not) is said above the list, however often it is drawn again. */
  const DEV_NOTICE_MS = 8000;
  /** While the panel is closed, how long changes are gathered before the button's number is read again: the agent may write many. */
  const DEV_CLOSED_MS = 1000;
  /**
   * How long a ready answer waits once chosen, so the person can take it back: nothing reopens an answered question.
   * It goes by itself only while its Desfazer is in view ({@link holdDevWait}), and the time does not run while the
   * keyboard's focus is in the card.
   */
  const DEV_WAIT_MS = 4000;
  /** The agent's confidence words, as the panel says them (a map: a word that is not one of these says nothing). */
  const DEV_CONF = new Map([
    ['certo', { word: 'Tenho certeza', icon: DEV_ICONS.ok }],
    ['provavel', { word: 'Acho provável', icon: DEV_ICONS.later }],
    ['chute', { word: 'É um chute', icon: DEV_ICONS.ask }],
  ]);
  /** The quick answers of a message (`kind: "recado"`), written as any other answer is. */
  const DEV_REPLIES = [
    { text: 'Pode seguir', icon: DEV_ICONS.ok },
    { text: 'Não', icon: DEV_ICONS.close },
    { text: 'Depois', icon: DEV_ICONS.later },
  ];
  const DEV_NOTE_READ = 'Só leitura. Responda no painel da página.';
  const DEV_ANDAMENTO = 'andamento' as const;
  const DEV_LEITURA = 'meta/leitura';
  const DEV_NOTES = 'dev_notes';
  /** The pictures a note or an answer takes: how many, of what kinds and how big (the server's limits, dev-notes.ts and files.ts). */
  const DEV_PHOTOS_MAX = 10;
  const DEV_PHOTO_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const DEV_PHOTO_BYTES = 20 * 1024 * 1024;
  /** What is said of the pictures of a comment, and of an answer (`none`: put where none can be kept). */
  const DEV_PICTURE_WORDS = {
    comment: { none: 'Aqui ainda não dá para juntar fotos. O comentário vai só com o texto.', list: 'Fotos do comentário', most: `Um comentário leva no máximo ${DEV_PHOTOS_MAX} fotos.`, unsent: 'O comentário ainda não foi gravado' },
    answer: { none: 'Aqui ainda não dá para juntar fotos. A resposta vai só com o texto.', list: 'Fotos da resposta', most: `Uma resposta leva no máximo ${DEV_PHOTOS_MAX} fotos.`, unsent: 'A resposta ainda não foi gravada' },
  };
  /** The longest of each of a place's texts (the server's limits, dev-notes.ts). */
  const DEV_PLACE_MAX = { path: 1000, label: 200, detail: 1500 };
  const DEV_FAILED: Record<DevTab, string> = {
    voce: 'Não foi possível carregar as perguntas.',
    notas: 'Não foi possível carregar os comentários.',
    andamento: 'Não foi possível carregar o andamento.',
    plano: 'Não foi possível carregar o plano.',
  };
  /** A note's status, as the panel says it. */
  const DEV_NOTE_STATUS: Record<DevNoteStatus, string> = { new: 'Nova', seen: 'Vista', fixing: 'Em conserto', fixed: 'Consertada' };
  /** The panel's tabs, in order: it opens on the first. */
  type DevTab = 'voce' | 'notas' | 'andamento' | 'plano';
  const DEV_TABS: readonly (readonly [DevTab, string])[] = [
    ['voce', 'Para você'],
    ['notas', 'Comentários'],
    ['andamento', 'Andamento'],
    ['plano', 'Plano'],
  ];
  /** How a point of the plan stands: its mark and its word. */
  const DEV_PLAN: Record<DevPlanState, { word: string; icon: string }> = {
    confirmado: { word: 'Feito', icon: DEV_ICONS.ok },
    execucao: { word: 'Em execução', icon: DEV_ICONS.doing },
    duvida: { word: 'Dúvida', icon: DEV_ICONS.doubt },
    planejado: { word: 'Planejado', icon: DEV_ICONS.planned },
  };
  /** The point of the plan that holds the questions (the server's name for it, dev.ts). */
  const DEV_PLAN_ASKS = 'perguntas';
  /** Work marked done is not a verification or approval; an empty question queue is only that. */
  function devPlanWord(node: DevPlanNode): string {
    return node.key === DEV_PLAN_ASKS && node.state === 'confirmado' ? 'Sem perguntas pendentes' : DEV_PLAN[node.state].word;
  }
  /** The agent's work by status: in the order it is stacked, and that of the board's columns; and how many cards of each show before "Ver mais". */
  const DEV_GROUPS: readonly (readonly [DevCardStatus, string])[] = [
    ['voce', 'Esperando você'],
    ['fazendo', 'Fazendo'],
    ['fila', 'Na fila'],
    ['feito', 'Feito'],
  ];
  const DEV_COLUMNS: readonly DevCardStatus[] = ['fila', 'fazendo', 'voce', 'feito'];
  const DEV_GROUP_FIRST = 5;
  /** The panel is this wide, in px: the work is in columns. */
  const DEV_BOARD = 800;
  /** What waits for the owner: the open questions, and the agent's work that waits for them. */
  type DevCount = 'voce' | 'espera';
  /**
   * The panel's width, in px: what it starts with, its limits, the most of the window it takes (the page keeps the
   * rest), and what one arrow key adds or takes.
   */
  const DEV_WIDTH = { start: 420, min: 320, max: 1200, share: 0.6, step: 24 };
  /** On a window narrower than this there is no room beside the page: the panel takes the whole width, over it. */
  const DEV_NARROW = 760;
  /** The inside of the panel's own window when it opens, in px (less where the screen is smaller): the person resizes it from there. */
  const DEV_WINDOW = { width: 1280, height: 720 };
  type DevCounted = 'duvidas' | 'andamento';
  const dev = {
    button: null as HTMLButtonElement | null,
    panel: null as HTMLElement | null,
    note: null as HTMLElement | null,
    body: null as HTMLElement | null,
    /** The panel's edge, which sets its width. */
    edge: null as HTMLElement | null,
    close: null as HTMLButtonElement | null,
    /** The browser window the panel is in ({@link openDevWindow}); null: it is beside the page. `open` is true in both. */
    win: null as Window | null,
    /** The button that puts it there, and the line under the head that says what became of that. */
    away: null as HTMLButtonElement | null,
    said: null as HTMLElement | null,
    /**
     * How the person has the panel, kept for this artifact on this device ({@link saveDev}). `width` is what they
     * chose, whatever the window has room for now ({@link devWidth}).
     */
    width: DEV_WIDTH.start,
    /** The edge being dragged: from where, and the width meanwhile (kept only when it is let go). */
    drag: null as { pointer: number; x: number; from: number; width: number; moved: boolean } | null,
    /** The panel is over the whole page: open on a narrow window. */
    covers: false,
    /** The room last taken from the page, so it hears only of a change. */
    docked: '0px',
    /** How far each tab was scrolled when it was left. */
    scroll: new Map<DevTab, number>(),
    tabs: new Map<DevTab, HTMLButtonElement>(),
    tab: 'voce' as DevTab,
    /** The work last read, drawn again when a group is opened whole; and the groups that are. */
    cards: null as DevAndamento | null,
    more: new Set<DevCardStatus>(),
    /** The works whose text is open, whether what is done is (stacked, it starts folded), and whether the last drawing was in columns. */
    texts: new Set<string>(),
    done: false,
    board: false,
    /** The plan as last read; the point the person is in ('': the whole of it), and how far the whole was scrolled. */
    plan: null as DevPlano | null,
    point: '',
    planTop: 0,
    /**
     * How much waits for the owner; one that is not known has no number, never 0. Kept while the panel is closed too: the
     * Dev button says it.
     */
    totals: new Map<DevCount, number>(),
    /** The work as last read for "Para você" (`failed`: it could not be read), and the part of that tab that shows what waits. */
    work: null as DevAndamento | 'failed' | null,
    waits: null as HTMLElement | null,
    /** The collections whose numbers are to be read (again); and, by collection, which read of them is the latest. */
    stale: new Set<DevCounted>(),
    tally: { duvidas: 0, andamento: 0 } as Record<DevCounted, number>,
    /** The shown tab's list is to be read again, not only the numbers. */
    again: false,
    /** The new note's form, made once and kept as it is while the lists are drawn again, or the panel is closed. */
    compose: null as DevCompose | null,
    /** The notes already handled are shown. */
    history: false,
    /** The button that puts a comment on the page, whatever tab is shown. */
    comment: null as HTMLButtonElement | null,
    open: false,
    /** The panel is this viewer's, as far as this shell last heard. */
    granted: false,
    /** Says the times shown again ({@link tickDev}). */
    tick: null as ReturnType<typeof setInterval> | null,
    /** Numbers the reads: only the latest one draws. */
    read: 0,
    /** A list was drawn: a later read keeps it on screen until its own is there. */
    drawn: false,
    timer: null as ReturnType<typeof setTimeout> | null,
    /** What the outer Shell was last told of the panel (see {@link devReported}). */
    reported: '',
    /** What was typed and not sent yet, by question: kept while the list is drawn again, never in the document once closed. */
    drafts: new Map<string, string>(),
    /** The pictures chosen for an answer and not sent yet, by question, kept the same way; and the questions themselves. */
    pictures: new Map<string, DevPictures>(),
    asked: new Map<string, string>(),
    /** The questions whose explanation is open, while the panel is. */
    whys: new Set<string>(),
    /** The cards drawn now, by question, in order; and what can take the focus in the list, by name ({@link devKeep}). */
    rows: new Map<string, DevRow>(),
    keys: new Map<string, HTMLElement>(),
    /** The questions around the one just answered, nearest first: the next list gives the focus to the card of one. */
    next: [] as string[],
    /** The ready answers chosen and about to go ({@link DEV_WAIT_MS}), by question. No `timer`: the time does not run now. */
    waiting: new Map<string, { item: DevDuvida; at: number; text: string; instead: string; how: string; byKey: boolean; timer: ReturnType<typeof setTimeout> | null }>(),
    /**
     * The answers that did not go (held back, or `failed`), by question, and why: the card says it until the person
     * sends one. `at`: the ready answer that stays chosen (-1: none, the text is in the field or cannot be sent again).
     */
    kept: new Map<string, { item: DevDuvida; at: number; text: string; why: string; failed: boolean }>(),
    /** The person last used the keyboard, not the pointer. */
    keyboard: false,
    /** The question whose answer is on its way; no other is sent meanwhile. */
    sending: null as string | null,
    /**
     * Said above the list (an answer was written, or the question changed under it) until `noticeUntil`: the write's
     * own `db` event draws the list again right away.
     */
    notice: '',
    noticeUntil: 0,
  };

  /** The owner's comments on the page ({@link noteViews}): their pins, cards and box. */
  const notes = {
    /** The person is putting one on the page: the page gives its next click ({@link setNoting}). */
    on: false,
    /** The name of that asking, which the page gives back with its answer. */
    nonce: '',
    /** Where the one being written is; null: no box is open. */
    at: null as DevNotePlace | null,
    views: null as FrameCommentsUi | null,
    /** What the panel put last in a note's card on the page: its times go on being true too. */
    card: null as HTMLElement | null,
    /** As last read ({@link takeNotes}): how many reads were begun, and which of them it is from. */
    last: null as DevNotes | null,
    read: 0,
    took: 0,
    /** Since the last one was sent, the panel was closed or another place asked for: its card does not open by itself. */
    left: false,
    /** The note whose card was opened from the panel's list: the focus goes back there. */
    from: '',
    placed: {} as Record<string, Point>,
    /** What the page was last told of them. */
    told: '',
    spot: null as DevCompose | null,
    bar: null as HTMLElement | null,
  };

  /** An element with a class and, when given, its text (always as text, never as markup). */
  function devEl(tag: string, className: string, text?: string): HTMLElement {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Whether the panel is this viewer's: the session's word, never this script's own. */
  function devShown(): boolean {
    return !!session?.dev && !session.snapshot;
  }

  /** Whether the outer Shell's bar has the Dev button, so this shell shows none of its own. */
  function devInBar(): boolean {
    return !!outer && chrome.outerDraws.has('dev');
  }

  /** The window the panel is in: this one, or its own. */
  const devView = (): Window => dev.win ?? window;
  /** What has the focus in the document the panel is in. */
  const devActive = (): HTMLElement | null => devView().document.activeElement as HTMLElement | null;

  /** How much waits for the owner (0: nothing, or a part of it was never read; a part is not shown as if it were all). */
  const devTotal = (): number => {
    const [asked, works] = [dev.totals.get('voce'), dev.totals.get('espera')];
    return asked === undefined || works === undefined ? 0 : asked + works;
  };

  /** What the outer Shell is told of the panel: nothing, or whether it is open (or in its own window) and how much waits in it. */
  function devReported(): string {
    return devShown() ? `${dev.win ? 'window' : dev.open ? 'open' : 'closed'} ${devTotal()}` : '';
  }

  /** Tells the outer Shell when that changed (its button shows, hides, or is pressed). */
  function devTell(): void {
    if (devReported() !== dev.reported) sendReport();
  }

  /** Whether the panel has room for the work's four columns. */
  const devInColumns = (): boolean => (dev.win || devNarrow() ? devView().innerWidth : devWidth()) >= DEV_BOARD;

  // How the panel is laid out: at the right of the page, as wide as the person has it.

  const devKey = (): string => `open-artifacts.dev-panel.${session?.id ?? ''}`;

  /** Keeps how the person has the panel, for this artifact on this device. Without storage it lasts this page. */
  function saveDev(): void {
    try {
      localStorage.setItem(devKey(), JSON.stringify({ open: dev.open, width: dev.width, tab: dev.tab }));
    } catch {
      // blocked or full
    }
  }

  /** Takes up what was kept, each value only if it is one the panel could have; says whether the panel was open. */
  function restoreDev(): boolean {
    let kept: Any = null;
    try {
      kept = JSON.parse(localStorage.getItem(devKey()) ?? 'null');
    } catch {
      // blocked, or not what was written
    }
    if (!isObj(kept)) return false;
    if (typeof kept.width === 'number' && kept.width >= DEV_WIDTH.min && kept.width <= DEV_WIDTH.max) dev.width = Math.round(kept.width);
    if (DEV_TABS.some(([tab]) => tab === kept.tab)) dev.tab = kept.tab as DevTab;
    return kept.open === true;
  }

  /** The panel has no room beside the page here. In its own window it takes none. */
  const devNarrow = (): boolean => !dev.win && window.innerWidth < DEV_NARROW;
  /** The widest the panel may be in this window. */
  const devMaxWidth = (): number => Math.max(DEV_WIDTH.min, Math.min(DEV_WIDTH.max, Math.floor(window.innerWidth * DEV_WIDTH.share)));
  const devFit = (width: number): number => Math.round(Math.min(Math.max(width, DEV_WIDTH.min), devMaxWidth()));
  /** The panel's width now: what the person chose, as far as this window has room for it. */
  const devWidth = (): number => devFit(dev.drag ? dev.drag.width : dev.width);

  /**
   * Lays the panel and the page out side by side, as things are now: the only place that shows or hides the panel.
   * The room it takes is a custom property of the document (shell.css): the page's frame, the comment views and
   * all this shell draws over the page keep to what is left, so a point of the page stays where its frame says. The
   * page hears of a change of its area, but not of each step of a drag (its own `resize` says those).
   */
  function layoutDev(): void {
    if (!dev.panel || !dev.edge || !dev.close) return;
    const apart = !!dev.win;
    const narrow = devNarrow();
    const width = devWidth();
    const max = devMaxWidth();
    // While a comment is put on the page or shown there, a panel that covers the page is out of the way; one beside it stays.
    dev.panel.hidden = !dev.open || (narrow && (notes.on || comments.on || !!notes.views?.open()));
    if (narrow) dev.panel.dataset.narrow = '';
    else delete dev.panel.dataset.narrow;
    if (apart) dev.panel.dataset.window = '';
    else delete dev.panel.dataset.window;
    dev.panel.style.width = narrow || apart ? '' : `${width}px`;
    // The board stacks, or stands in columns, as the panel's width changes.
    if (dev.open && dev.tab === 'andamento' && dev.drawn && dev.cards && dev.board !== devInColumns()) drawDevCards(dev.cards);

    const at = devActive();
    // The edge only makes sense beside the page: it is not there when the panel covers it, and leaves no focus behind.
    if ((narrow || apart) && at === dev.edge) dev.panel.focus();
    dev.edge.hidden = narrow || apart;
    // The page came to be behind the panel, with the focus in it: the keyboard goes to what is seen.
    const covers = !dev.panel.hidden && narrow;
    if (covers && !dev.covers && document.hasFocus() && at !== dev.panel && !dev.panel.contains(at)) dev.panel.focus();
    dev.covers = covers;
    // There the way out is the way back to the page; in its own window, the way back beside it.
    const says = apart ? 'Voltar para o lado da página' : narrow ? 'Ver o app' : '';
    if (!dev.close.className || dev.close.textContent !== says) {
      dev.close.className = says ? 'dev-back' : 'dev-tool';
      dev.close.replaceChildren(says || devIcon(DEV_ICONS.close));
    }
    devName(dev.close, apart ? says : narrow ? 'Ver o app (fecha o painel Dev)' : 'Fechar o painel Dev');
    if (dev.away) dev.away.hidden = apart;
    dev.edge.setAttribute('aria-valuemin', String(DEV_WIDTH.min));
    dev.edge.setAttribute('aria-valuemax', String(max));
    dev.edge.setAttribute('aria-valuenow', String(width));
    dev.edge.setAttribute('aria-valuetext', `${width} pixels`);

    const room = dev.open && !narrow && !apart ? `${width}px` : '0px';
    document.documentElement.style.setProperty('--dock-right', room);
    if (dev.drag || dev.docked === room) return;
    dev.docked = room;
    toPage(viewportMessage());
  }

  /** Names a control for a screen reader, and for the mouse that rests on it. */
  function devName(el: HTMLElement, name: string): void {
    el.title = name;
    el.setAttribute('aria-label', name);
  }

  /** The person set the width. Still the most this window has room for: a larger one chosen before stays chosen. */
  function setDevWidth(width: number): void {
    const now = devFit(width);
    if (now < devMaxWidth() || dev.width < now) dev.width = now;
    layoutDev();
    saveDev();
  }

  /** The drag of the edge is over: the width reached is kept, or, given up, it is again as it was. */
  function endDevDrag(keep: boolean): void {
    const drag = dev.drag;
    if (!drag) return;
    dev.drag = null;
    delete document.documentElement.dataset.devDragging;
    if (keep && drag.moved) setDevWidth(drag.width);
    else layoutDev();
  }

  /** The panel's edge: a separator that is dragged, or moved with the arrows, Home and End; a double click undoes it. */
  function makeDevEdge(): HTMLElement {
    const edge = devEl('div', 'dev-edge');
    edge.id = 'devEdge';
    edge.tabIndex = 0;
    edge.setAttribute('role', 'separator');
    edge.setAttribute('aria-orientation', 'vertical');
    edge.setAttribute('aria-controls', 'devPanel');
    edge.setAttribute('aria-label', 'Largura do painel Dev');
    edge.title = 'Arraste para mudar a largura';
    edge.addEventListener('pointerdown', (ev) => {
      const e = ev as PointerEvent;
      if (e.button !== 0 || dev.drag) return;
      e.preventDefault();
      edge.focus();
      const width = devWidth();
      dev.drag = { pointer: e.pointerId, x: e.clientX, from: width, width, moved: false };
      // The page is in a frame, which would take the pointer once over it: the edge keeps it, and shell.css has the
      // frame take none meanwhile.
      document.documentElement.dataset.devDragging = '';
      try {
        edge.setPointerCapture(e.pointerId);
      } catch {
        // the pointer is already gone, or cannot be kept
      }
    });
    edge.addEventListener('pointermove', (ev) => {
      const e = ev as PointerEvent;
      if (!dev.drag || e.pointerId !== dev.drag.pointer) return;
      const by = dev.drag.x - e.clientX;
      if (!by && !dev.drag.moved) return;
      dev.drag.moved = true;
      dev.drag.width = dev.drag.from + by;
      layoutDev();
    });
    for (const [type, keep] of [['pointerup', true], ['pointercancel', false], ['lostpointercapture', true]] as const) {
      edge.addEventListener(type, (ev) => {
        if (dev.drag && (ev as PointerEvent).pointerId === dev.drag.pointer) endDevDrag(keep);
      });
    }
    edge.addEventListener('dblclick', () => {
      dev.width = DEV_WIDTH.start;
      layoutDev();
      saveDev();
    });
    edge.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent;
      if (e.altKey || e.ctrlKey || e.metaKey || dev.drag) return;
      // The arrows move the edge itself: to the left the panel is wider.
      const to = e.key === 'ArrowLeft' ? devWidth() + DEV_WIDTH.step : e.key === 'ArrowRight' ? devWidth() - DEV_WIDTH.step : e.key === 'Home' ? DEV_WIDTH.min : e.key === 'End' ? devMaxWidth() : null;
      if (to === null) return;
      e.preventDefault();
      setDevWidth(to);
    });
    return edge;
  }

  /** One of {@link DEV_ICONS}: always beside a word, or on a button that has a name. */
  function devIcon(d: string): SVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
  }

  /** Makes the button and the panel (closed, as the person last had it), once; says whether they had it open. */
  function buildDev(): boolean {
    const button = devEl('button', 'dev-open', 'Dev') as HTMLButtonElement;
    button.id = 'devOpen';
    button.type = 'button';
    button.lang = 'pt-BR';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'devPanel');
    button.setAttribute('aria-label', 'Dev: abrir o painel');
    button.addEventListener('click', (ev) => openDev(true, ((ev as MouseEvent | undefined)?.detail ?? 0) > 0));

    const panel = devEl('aside', 'dev-panel');
    panel.id = 'devPanel';
    panel.lang = 'pt-BR';
    panel.hidden = true;
    // Focusable from here only: opening moves the focus to the panel itself.
    panel.tabIndex = -1;
    panel.setAttribute('aria-labelledby', 'devTitle');
    const head = devEl('div', 'dev-head');
    const title = devEl('h2', '', 'Dev');
    title.id = 'devTitle';
    const close = devEl('button', '') as HTMLButtonElement;
    close.id = 'devClose';
    close.type = 'button';
    dev.close = close;
    close.addEventListener('click', () => (dev.win ? dockDev(true) : dismissDev(true)));
    const away = devEl('button', 'dev-tool dev-away') as HTMLButtonElement;
    away.id = 'devAway';
    away.type = 'button';
    away.append(devIcon(DEV_ICONS.away));
    devName(away, 'Abrir em outra janela');
    away.addEventListener('click', (ev) => openDevWindow(((ev as MouseEvent | undefined)?.detail ?? 0) > 0));
    dev.away = away;
    const comment = devEl('button', 'dev-comment') as HTMLButtonElement;
    comment.append(devIcon(DEV_ICONS.comment), 'Comentar na página');
    comment.id = 'devComment';
    comment.type = 'button';
    comment.setAttribute('aria-pressed', 'false');
    comment.title = 'Clique no lugar da página e escreva ali';
    comment.addEventListener('click', () => (notes.on ? escapeNotes() : setNoting(true)));
    dev.comment = comment;
    const draft = devEl('button', 'dev-comment', 'Prévia de edição') as HTMLButtonElement;
    draft.id = 'devDraft';
    draft.type = 'button';
    draft.title = 'Selecione um elemento para experimentar texto e cor sem gravar a página';
    draft.hidden = !localElementDraft();
    draft.addEventListener('click', beginElementDraft);
    head.append(title, comment, draft, away, close);
    const tabs = devEl('div', 'dev-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Partes do painel Dev');
    DEV_TABS.forEach(([tab, label], i) => {
      const el = devEl('button', 'dev-tab') as HTMLButtonElement;
      el.append(label);
      el.id = `devTab-${tab}`;
      el.type = 'button';
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-controls', 'devBody');
      el.addEventListener('click', () => pickDevTab(tab, false));
      el.addEventListener('keydown', (ev) => {
        // Arrows, Home and End move between the tabs, and the one reached is shown.
        const key = (ev as KeyboardEvent).key;
        const to = key === 'ArrowRight' ? i + 1 : key === 'ArrowLeft' ? i - 1 : key === 'Home' ? 0 : key === 'End' ? DEV_TABS.length - 1 : null;
        if (to === null) return;
        (ev as KeyboardEvent).preventDefault();
        pickDevTab(DEV_TABS[(to + DEV_TABS.length) % DEV_TABS.length]![0], true);
      });
      dev.tabs.set(tab, el);
      tabs.append(el);
    });
    const wasOpen = restoreDev();
    const told = devEl('p', 'dev-told');
    told.setAttribute('role', 'alert');
    dev.said = told;
    const note = devEl('p', 'dev-note');
    const body = devEl('div', 'dev-body');
    body.id = 'devBody';
    body.setAttribute('role', 'tabpanel');
    body.addEventListener('scroll', () => holdDevWaits('o cartão saiu da tela antes', (id) => !devCancelSeen(id)));
    dev.edge = makeDevEdge();
    panel.append(dev.edge, head, told, tabs, note, body);
    // A picture dropped anywhere on the panel joins the note; any other file does nothing (the browser would open it here).
    const holdsFiles = (ev: Event): boolean => [...((ev as DragEvent).dataTransfer?.types ?? [])].includes('Files');
    panel.addEventListener('dragover', (ev) => {
      if (holdsFiles(ev)) ev.preventDefault();
    });
    panel.addEventListener('drop', (ev) => {
      if (!holdsFiles(ev)) return;
      ev.preventDefault();
      const files = [...((ev as DragEvent).dataTransfer?.files ?? [])];
      const made = dev.compose;
      if (dev.tab === 'notas' && made && dev.body?.contains(made.form)) addDevPhotos(made, files);
      // On a question's card, its answer's.
      for (const [id, { row, field }] of dev.rows) if (field && row.contains(ev.target as Node | null)) addDevPhotos(dev.pictures.get(id)!, files);
    });

    document.body.append(button, panel);
    dev.button = button;
    dev.panel = panel;
    dev.note = note;
    dev.body = body;
    syncDevTabs();
    syncDevCounts();
    layoutDev();
    return wasOpen;
  }

  /** Keeps how far the shown tab is scrolled, before it is cleared. */
  function keepDevScroll(): void {
    if (dev.drawn && dev.body) dev.scroll.set(dev.tab, dev.point ? dev.planTop : dev.body.scrollTop);
  }

  /** Puts what a tab lists in the panel, scrolled as it was: before this drawing, or when the tab was left. */
  function fillDev(...nodes: HTMLElement[]): void {
    if (!dev.body) return;
    const top = dev.drawn ? dev.body.scrollTop : (dev.scroll.get(dev.tab) ?? 0);
    // What is drawn again does not come in as when the person went there ({@link goDevPoint}).
    delete dev.body.dataset.go;
    dev.body.replaceChildren(...nodes);
    dev.body.scrollTop = top;
    dev.drawn = true;
  }

  /** Marks the tab that is shown (the only one in the Tab order) and names the body after it. */
  function syncDevTabs(): void {
    for (const [tab, el] of dev.tabs) {
      el.setAttribute('aria-selected', tab === dev.tab ? 'true' : 'false');
      el.tabIndex = tab === dev.tab ? 0 : -1;
    }
    dev.body?.setAttribute('aria-labelledby', `devTab-${dev.tab}`);
  }

  /** Writes how much waits for the owner: beside "Para você", and on the Dev button (here, or in the outer Shell's bar). */
  function syncDevCounts(): void {
    const total = devTotal();
    const number = (): (Node | string)[] => (total ? [' ', devEl('span', 'dev-tab-n', String(total))] : []);
    const tab = dev.tabs.get('voce');
    tab?.replaceChildren('Para você', ...number());
    if (total) tab?.setAttribute('aria-label', `Para você: ${total} esperando`);
    else tab?.removeAttribute('aria-label');
    dev.button?.replaceChildren(dev.win ? 'Dev em outra janela' : 'Dev', ...number());
    const does = dev.win ? 'Dev: mostrar a janela do painel' : 'Dev: abrir o painel';
    dev.button?.setAttribute('aria-label', total ? `${does}, ${total} esperando você` : does);
    if (dev.button) devTell();
  }

  /** A whole read of one collection: its number. `null`: it could not be read, so the last one known stays. */
  function countDev(of: DevCounted, out: Pick<DevDuvidasPage, 'total'> | Pick<DevAndamento, 'counts'> | null): void {
    if (of === 'duvidas') {
      const total = (out as DevDuvidasPage | null)?.total;
      if (typeof total === 'number') dev.totals.set('voce', total);
    } else {
      const counts = (out as DevAndamento | null)?.counts;
      if (typeof counts?.voce === 'number') dev.totals.set('espera', counts.voce);
    }
    // What could not be read is asked for again with the next read. What was read is not marked as read here: it may
    // have changed again meanwhile.
    if (!out) dev.stale.add(of);
    syncDevCounts();
  }

  /** The collection the shown tab lists, whose numbers come with it. */
  function devListed(): DevCounted | undefined {
    return dev.tab === 'voce' ? DEV_DUVIDAS : dev.tab === 'andamento' ? DEV_ANDAMENTO : undefined;
  }

  /** A tab's list is no longer wanted: its numbers are, if another tab is shown now or the panel is closed. */
  function leftDevList(of: DevCounted): void {
    if (!devShown() || (dev.open && devListed() === of)) return;
    dev.stale.add(of);
    // Closed meanwhile: the number is the button's.
    loadDevCounts(dev.open ? devListed() : undefined);
  }

  /** Reads the numbers that are to be read again and that the shown tab's own list (`but`) does not bring. */
  function loadDevCounts(but?: DevCounted): void {
    const read = async (of: DevCounted, ask: () => Promise<DevDuvidasPage | DevAndamento | number>): Promise<void> => {
      if (of === but || !dev.stale.has(of)) return;
      dev.stale.delete(of);
      const n = ++dev.tally[of];
      const out = await ask();
      if (n !== dev.tally[of] || !devShown()) return;
      if (out === 403) return devRefused();
      countDev(of, typeof out === 'number' ? null : out);
      if (of === DEV_ANDAMENTO && dev.open) takeDevWork(typeof out === 'number' ? null : (out as DevAndamento));
    };
    void read('duvidas', () => devPage(1, undefined));
    void read('andamento', devWork);
  }

  /** Shows one of the panel's tabs and reads what it lists; `focus`: the keyboard moved there, so the focus follows. */
  function pickDevTab(tab: DevTab, focus: boolean): void {
    if (tab !== dev.tab) {
      holdDevWaits('você mudou de aba antes');
      keepDevScroll();
      dev.tab = tab;
      dev.drawn = false;
      dev.notice = '';
      if (!notes.on) tellDev('');
      dev.cards = null;
      dev.plan = null;
      dev.point = '';
      dev.rows.clear();
      dev.keys.clear();
      dev.next = [];
      dev.body?.replaceChildren();
      if (dev.note) dev.note.textContent = '';
      syncDevTabs();
      if (dev.open) void loadDev();
      saveDev();
    }
    if (focus) dev.tabs.get(tab)?.focus();
  }

  /** Whether a change at a db path is one of the shown list: only while its tab is open. */
  function devReads(path: string): boolean {
    if (dev.open && dev.tab === 'plano') return path.startsWith(`${DEV_DUVIDAS}/`) || path.startsWith(`${DEV_ANDAMENTO}/`);
    if (path.startsWith(`${DEV_DUVIDAS}/`)) return dev.open && dev.tab === 'voce';
    if (dev.open && dev.tab === 'notas') return path.startsWith(`${DEV_NOTES}/`);
    return dev.open && dev.tab === 'andamento' && (path.startsWith(`${DEV_ANDAMENTO}/`) || path === DEV_LEITURA);
  }

  /** The db changed at `paths` (none: it may have, anywhere): what the panel shows of it is read again, shortly after. */
  function devChanged(paths: readonly string[]): void {
    const any = (test: (path: string) => boolean): boolean => !paths.length || paths.some(test);
    for (const name of [DEV_DUVIDAS, DEV_ANDAMENTO]) if (any((p) => p.startsWith(`${name}/`))) dev.stale.add(name);
    if (dev.open && dev.tab !== 'notas' && any((p) => p.startsWith(`${DEV_NOTES}/`))) void refreshNotes();
    const list = any(devReads);
    if (list) dev.again = true;
    if (list || dev.stale.size) scheduleDev();
  }

  /** Shows or hides the button as the session says; a panel left open closes when the session takes it away. */
  function syncDev(): void {
    if (!localElementDraft()) closeElementDraft();
    const draft = document.getElementById('devDraft') ?? dev.win?.document.getElementById('devDraft');
    if (draft) draft.hidden = !localElementDraft();
    if (!devShown()) {
      for (const id of [...dev.waiting.keys()]) dropDevWait(id);
      dev.kept.clear();
      closeDev(false);
      // How much waited is not this viewer's any more, nor is an answer still on its way; given back, it is read anew.
      dev.granted = false;
      dev.tally.duvidas++;
      dev.tally.andamento++;
      dev.totals.clear();
      syncDevCounts();
      if (dev.button) dev.button.hidden = true;
      return devTell();
    }
    // Open when the page was last left: open again, and the focus stays where it is. Not on a narrow window, where it
    // would come back over the whole page.
    const wasOpen = !dev.button && buildDev();
    if (!dev.granted) {
      dev.granted = true;
      dev.stale.add(DEV_DUVIDAS).add(DEV_ANDAMENTO);
      if (wasOpen && !devNarrow()) openDev(false);
      else loadDevCounts();
    }
    syncDevButton();
    devTell();
  }

  /** This shell's own button is one way in: not where the outer Shell's bar has it, nor while the panel is beside the page. */
  function syncDevButton(): void {
    if (dev.button) dev.button.hidden = !devShown() || devInBar() || (dev.open && !dev.win);
  }

  /** Whether the focus is in the panel (or on it), in whichever window it is. */
  function devHasFocus(): boolean {
    const at = devActive();
    return dev.open && !!dev.panel && !!at && (at === dev.panel || dev.panel.contains(at));
  }

  /**
   * Opens the panel and reads what its tab lists. Opening writes nothing in the artifact. `byPerson`: the focus goes to
   * the panel, and that it is open is kept; else it only comes back as it was. `pointer`: they clicked, so no ring
   * around the panel says that the focus is there, until a key is pressed.
   */
  function openDev(byPerson = true, pointer = false): void {
    // In its own window: that one comes to the front.
    if (dev.win) return frontDev();
    if (dev.open || !dev.panel || !dev.button) return;
    // Over the whole page, it is not hidden by what was being done there.
    if (devNarrow()) setMode(false);
    dev.open = true;
    dev.tick ??= setInterval(tickDev, 60_000);
    dev.stale.add(DEV_DUVIDAS).add(DEV_ANDAMENTO);
    // All of it is read now, and what changes from here is not kept waiting as while it was closed.
    if (dev.timer) clearTimeout(dev.timer);
    dev.timer = null;
    layoutDev();
    dev.button.setAttribute('aria-expanded', 'true');
    syncDevButton();
    if (pointer) dev.panel.dataset.pointer = '';
    else delete dev.panel.dataset.pointer;
    if (byPerson) {
      dev.panel.focus();
      saveDev();
    }
    devTell();
    void loadDev();
    // Their pins, and whether one can be written, are the panel's whatever its tab.
    if (dev.tab !== 'notas') void refreshNotes();
  }

  /**
   * Closes the panel and forgets what it showed (a panel taken away keeps nothing of it in the document). `refocus`:
   * the focus goes back to the button that opened it; it does too when the focus was in the panel, wherever the close
   * came from, so it is never left on a hidden element. The button is the outer Shell's where its bar has it: that
   * Shell is asked to take the focus (`dev_refocus`).
   */
  function closeDev(refocus: boolean): void {
    closeElementDraft();
    if (!dev.open || !dev.panel || !dev.button) return;
    if (dev.tick !== null) clearInterval(dev.tick);
    dev.tick = null;
    notes.left = true;
    notes.from = '';
    setNoting(false);
    notes.views?.close();
    endDevDrag(false);
    keepDevScroll();
    const hadFocus = devHasFocus();
    holdDevWaits('o painel foi fechado antes');
    dev.open = false;
    dev.read++;
    dev.drawn = false;
    dev.notice = '';
    tellDev('');
    // Its own window goes with it, and keeps nothing of it.
    const win = dev.win;
    if (win) moveDev(null);
    else layoutDev();
    win?.close();
    tellNotes();
    dev.body?.replaceChildren();
    // It opens again on the same tab, but keeps nothing of what it showed.
    dev.cards = null;
    dev.plan = null;
    dev.point = '';
    dev.whys.clear();
    dev.texts.clear();
    dev.done = false;
    dev.work = null;
    dev.waits = null;
    if (!devShown()) dev.totals.clear();
    syncDevCounts();
    dev.rows.clear();
    dev.keys.clear();
    dev.next = [];
    if (dev.note) dev.note.textContent = '';
    dev.button.setAttribute('aria-expanded', 'false');
    syncDevButton();
    devTell();
    if (!refocus && !hadFocus) return;
    // Back to the button that opened it; when the session took the button away, to the page.
    if (devShown() && devInBar()) toOuter({ openArtifacts: 'dev_refocus' });
    else if (!dev.button.hidden) dev.button.focus();
    else frame?.focus();
  }

  /** The person closes the panel: it stays closed when the page is loaded again. */
  function dismissDev(refocus: boolean): void {
    closeDev(refocus);
    saveDev();
  }

  // The panel in a window of its own.

  /** Says something in the panel, under its head, whatever tab is shown (`''`: nothing any more). */
  function tellDev(text: string): void {
    if (dev.said) dev.said.textContent = text;
  }

  /** Whether an Esc is for the panel: not one already handled, or that ends a word being composed. */
  const devEscapes = (ev: KeyboardEvent): boolean => !ev.defaultPrevented && !ev.isComposing && ev.keyCode !== 229;

  /** What the document the panel is in tells of the person: whether they last used the keyboard, or the pointer. */
  function hearDevHand(doc: Document): void {
    // In the capture phase: known before the card hears the same press.
    doc.addEventListener(
      'keydown',
      () => {
        dev.keyboard = true;
        if (dev.panel) delete dev.panel.dataset.pointer;
      },
      true,
    );
    doc.addEventListener('pointerdown', () => void (dev.keyboard = false), true);
  }

  /**
   * Puts the panel in a browser window of its own, so the page can have a whole screen and the panel another. The
   * window is an empty one (`about:blank`) of this shell's origin, and the panel's own element is moved into it:
   * this script goes on running it, so there is one panel, one state and one event stream, and the window can do
   * nothing the panel beside the page could not. It is not this shell's page opened a second time: on a site that
   * page's address holds the viewer's token, which would then be in the window's address. For the same reason nothing
   * is written with `document.write`, which would give the window this document's address.
   *
   * The window lives as long as this document: it closes when the page is left or loaded again, and the panel is then
   * beside the page. Closed by the person, the panel comes back where it was ({@link dockDev}).
   */
  function openDevWindow(pointer: boolean): void {
    closeElementDraft();
    if (!dev.open || !dev.panel || !devShown()) return;
    if (dev.win) return frontDev();
    let win: Window | null = null;
    try {
      const size = (most: number, there: unknown): number => (typeof there === 'number' && there > 0 ? Math.min(most, there) : most);
      // Named, so the outer Shell can bring it to the front ({@link frontDev}); by a name no page can guess.
      win = window.open('', `dev-${randomId(20)}`, `popup,width=${size(DEV_WINDOW.width, window.screen?.availWidth)},height=${size(DEV_WINDOW.height, window.screen?.availHeight)}`);
    } catch {
      // refused: said below
    }
    if (!win || win.closed) return tellDev('A janela não abriu: o navegador ou o aplicativo bloqueou. Permita janelas pop-up para este endereço e tente de novo. O painel continua aqui.');
    const made = win;
    const doc = made.document;
    doc.title = `Dev: ${session?.title || 'Artifact'}`;
    doc.documentElement.lang = 'pt-BR';
    // Moved while it has no styles yet, the list is not scrolled: it is again once they are there.
    const top = dev.body?.scrollTop ?? 0;
    for (const sheet of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = sheet.href;
      link.addEventListener('load', () => {
        if (dev.win === made && dev.body && !dev.body.scrollTop) dev.body.scrollTop = top;
      });
      doc.head.append(link);
    }
    hearDevHand(doc);
    doc.addEventListener('keydown', (ev) => {
      // Esc gives up a comment being put on the page, or else leaves a point of the plan; it does not close the window.
      if (ev.key === 'Escape') {
        if (notes.on || notes.views?.open()) escapeNotes();
        else if (dev.point && devEscapes(ev)) goDevPoint('');
        return;
      }
      if (!isCommentShortcut(ev)) return;
      ev.preventDefault();
      if (!ev.repeat) toggleCommentsByKey(false);
    });
    doc.addEventListener('visibilitychange', () => {
      if (dev.win === made && doc.visibilityState === 'hidden') holdDevWaits('a janela saiu da tela antes');
    });
    made.addEventListener('resize', layoutDev);
    // Closed, or loaded again (it would be empty): the panel is beside the page.
    made.addEventListener('pagehide', () => {
      if (dev.win === made) dockDev(false);
    });
    tellDev('');
    holdDevWaits('o painel mudou de janela antes');
    moveDev(made);
    if (pointer) dev.panel.dataset.pointer = '';
    else delete dev.panel.dataset.pointer;
    dev.panel.focus();
  }

  /**
   * The panel's window comes to the front. Chrome does that only for the document that was pressed: for a press on the
   * outer Shell's bar the Shell does it itself, by the window's name (`report.dev.window`). Gone without a word (its
   * process ended), the panel is beside the page.
   */
  function frontDev(): void {
    if (dev.win?.closed) dockDev(true);
    else dev.win?.focus();
  }

  /** The panel leaves its window and is beside the page again, as it was there. `byPerson`: with its button, so the focus goes with it. */
  function dockDev(byPerson: boolean): void {
    const win = dev.win;
    if (!win) return;
    holdDevWaits('o painel mudou de janela antes');
    tellDev('');
    moveDev(null);
    win.close();
    if (byPerson) dev.panel?.focus();
  }

  /** Moves the panel's element into a window, or back into this one (null), with its list scrolled as it was. */
  function moveDev(win: Window | null): void {
    if (!dev.panel) return;
    const top = dev.body?.scrollTop ?? 0;
    // In another document it would come in again, as when the person went into the point ({@link goDevPoint}).
    if (dev.body) delete dev.body.dataset.go;
    dev.win = win;
    devView().document.body.append(dev.panel);
    layoutDev();
    if (dev.body) dev.body.scrollTop = top;
    syncDevCounts();
    syncDevButton();
    devTell();
  }

  /**
   * `dev {open?}` from the outer Shell's bar: opens or closes the panel (no `open`: the other of what it is). In its own
   * window, that window comes to the front, unless the panel is to close.
   */
  function toggleDev(open: unknown, pointer: boolean): void {
    if (!devShown()) return;
    if (!dev.button) buildDev();
    if (dev.win && open !== false) return frontDev();
    if (typeof open === 'boolean' ? open : !dev.open) openDev(true, pointer);
    else dismissDev(false);
  }

  /** The line that says where the list is (loading, how many, none, failed), read out when it changes. */
  function devState(text: string): HTMLElement {
    const line = devEl('p', 'dev-state', text);
    line.setAttribute('role', 'status');
    return line;
  }

  /** Names a control, so that when the list is drawn again the focus goes back to the same one ({@link devRefocus}). */
  function devKeep<T extends HTMLElement>(el: T, key: string): T {
    el.dataset.devKey = key;
    dev.keys.set(key, el);
    return el;
  }

  /** What of the panel's list has the focus, before the list is drawn again: its name, and where the caret is in a field. */
  interface DevFocus {
    key: string;
    caret: [number, number] | null;
  }
  function devFocused(): DevFocus | null {
    const at = devActive() as HTMLTextAreaElement | null;
    if (!devHasFocus() || !at || at === dev.panel || !dev.body?.contains(at)) return null;
    return { key: at.dataset.devKey ?? '', caret: at.tagName === 'TEXTAREA' && typeof at.selectionStart === 'number' ? [at.selectionStart, at.selectionEnd] : null };
  }

  /** The list was drawn again: what had the focus takes it back, or the panel when that is gone. */
  function devRefocus(was: DevFocus | null): void {
    if (!was) return;
    const again = dev.keys.get(was.key) as HTMLTextAreaElement | undefined;
    if (!again || again.disabled) return dev.panel?.focus();
    again.focus({ preventScroll: true });
    // It is in a part of the list that is folded now.
    if (devActive() !== again) return dev.panel?.focus();
    if (was.caret) again.setSelectionRange?.(...was.caret);
  }

  /** A question's card, and what of it can be pressed or typed in (its field apart, when it has one). */
  interface DevRow {
    row: HTMLElement;
    field: HTMLTextAreaElement | null;
    /** The ready answers, in the order shown. */
    picks: HTMLButtonElement[];
    controls: (HTMLButtonElement | HTMLTextAreaElement)[];
    /** That a ready answer was chosen and is about to go (read out), and the buttons that take it back and send it now. */
    wait: HTMLElement;
    cancel: HTMLButtonElement;
    go: HTMLButtonElement;
    /** What became of the last try. */
    said: HTMLElement;
  }

  /**
   * One question's card, or a message's. With `sha256` (the server lets this viewer answer it): its answers can be
   * pressed, and one written; a message has three quick answers instead, the same for every one.
   */
  function devRow(item: DevDuvida, at: number): DevRow {
    const message = item.kind === 'recado';
    const row = devKeep(devEl('li', 'dev-ask'), `card:${item.id}`);
    // Focusable from here only: the focus comes to the next card once one is answered.
    row.tabIndex = -1;
    const canAnswer = typeof item.sha256 === 'string' && !!item.sha256;
    const busy = dev.sending === item.id;
    const said = devEl('p', 'dev-said');
    said.setAttribute('role', 'alert');
    // Drawn again while its pictures go up: it goes on saying so.
    if (busy) said.textContent = 'Gravando…';
    const wait = devEl('span', '');
    wait.setAttribute('role', 'status');
    const cancel = devKeep(devEl('button', '', 'Desfazer') as HTMLButtonElement, `cancel:${item.id}`);
    cancel.type = 'button';
    cancel.title = 'Não enviar esta resposta';
    cancel.addEventListener('click', () => {
      const chosen = dev.waiting.get(item.id) ?? dev.kept.get(item.id);
      dev.kept.delete(item.id);
      said.textContent = '';
      if (!dropDevWait(item.id)) drawDevWait(item.id);
      if (chosen) out.picks[chosen.at]?.focus();
    });
    const go = devKeep(devEl('button', '') as HTMLButtonElement, `go:${item.id}`);
    go.type = 'button';
    go.addEventListener('click', () => {
      const chosen = dev.waiting.get(item.id) ?? dev.kept.get(item.id);
      if (chosen) void answerDev(item, chosen.text, out, chosen.at);
    });
    const out: DevRow = { row, field: null, picks: [], controls: [], wait, cancel, go, said };
    const kind = devEl('p', 'dev-kind');
    kind.append(devIcon(message ? DEV_ICONS.message : DEV_ICONS.ask), message ? 'Recado' : 'Pergunta');
    const title = devEl('h3', '', item.q);
    title.id = `devAsk-${at}`;
    row.setAttribute('aria-labelledby', title.id);
    row.append(kind, title);

    // How sure the agent is comes before the answers: it helps to choose one.
    const meta = devEl('div', 'dev-about');
    const conf = item.conf ? DEV_CONF.get(item.conf) : undefined;
    if (conf) {
      const badge = devEl('span', `dev-conf dev-conf-${item.conf}`);
      badge.title = 'O quanto o agente tem certeza do que recomenda';
      badge.append(devIcon(conf.icon), devEl('span', 'dev-sr', 'Certeza do agente: '), conf.word);
      meta.append(badge);
    }
    if (item.why) {
      const why = devEl('p', 'dev-why');
      why.id = `devWhy-${at}`;
      why.hidden = !dev.whys.has(item.id);
      why.append(devEl('b', '', message ? 'Detalhes: ' : 'Por que perguntei: '), item.why);
      const toggle = devKeep(devEl('button', 'dev-toggle', message ? 'Ver detalhes' : 'Ver explicação') as HTMLButtonElement, `why:${item.id}`);
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(!why.hidden));
      toggle.setAttribute('aria-controls', why.id);
      toggle.addEventListener('click', () => {
        why.hidden = !why.hidden;
        if (why.hidden) dev.whys.delete(item.id);
        else dev.whys.add(item.id);
        toggle.setAttribute('aria-expanded', String(!why.hidden));
      });
      meta.append(toggle);
      row.append(meta, why);
    } else if (conf) row.append(meta);

    const ready: readonly { text: string; icon?: string }[] = !message ? item.options.map((text) => ({ text })) : canAnswer ? DEV_REPLIES : [];
    if (ready.length) {
      const options = devEl('ul', canAnswer ? 'dev-opts' : 'dev-opts dev-opts-read');
      options.setAttribute('aria-label', canAnswer ? 'Respostas prontas: clique para responder' : 'Respostas prontas');
      ready.forEach(({ text, icon }, i) => {
        // Recommended is a word beside the answer, never the look of one already chosen.
        const recommended = !message && i === item.rec;
        const option = devEl('li', recommended ? 'rec' : '');
        const face = canAnswer ? (devKeep(devEl('button', 'dev-pick'), `pick:${i}:${item.id}`) as HTMLButtonElement) : option;
        if (icon) face.append(devIcon(icon));
        face.append(canAnswer ? devEl('span', '', text) : text);
        if (recommended) face.append(' ', devEl('small', '', 'recomendo'));
        if (canAnswer) {
          const pick = face as HTMLButtonElement;
          pick.type = 'button';
          pick.disabled = busy;
          pick.addEventListener('click', (ev) => {
            // Pressed by a key, or by a screen reader: no pointer did it.
            if ((ev as MouseEvent | undefined)?.detail === 0) dev.keyboard = true;
            chooseDev(item, i, text);
          });
          out.picks.push(pick);
          out.controls.push(pick);
          option.append(pick);
        }
        options.append(option);
      });
      row.append(options);
      if (canAnswer) {
        const line = devEl('div', 'dev-wait');
        line.append(wait, cancel, go);
        row.append(line);
      }
    }
    if (canAnswer && !message) {
      const form = devEl('div', 'dev-answer');
      const field = devKeep(devEl('textarea', '') as HTMLTextAreaElement, `field:${item.id}`);
      field.rows = 1;
      dev.asked.set(item.id, item.q);
      field.value = dev.drafts.get(item.id) ?? '';
      field.disabled = busy;
      field.placeholder = item.options.length ? 'Outra resposta (se quiser)' : 'Sua resposta';
      field.setAttribute('aria-label', `Sua resposta para: ${item.q}`);
      const submit = devKeep(devEl('button', 'dev-send', 'Enviar') as HTMLButtonElement, `send:${item.id}`);
      submit.type = 'button';
      submit.disabled = busy;
      submit.title = 'Enviar (Ctrl+Enter)';
      // Looks off while there is nothing to send, and still says why when pressed.
      const limit = makeDevLimit(field, `devLimit-${at}`);
      const written = (): void => submit.setAttribute('aria-disabled', String(limit.over(field.value) > 0 || !field.value.trim()));
      written();
      const send = (): void => void answerDev(item, field.value, out);
      field.addEventListener('input', () => {
        if (field.value) dev.drafts.set(item.id, field.value);
        else dev.drafts.delete(item.id);
        written();
        // Another answer is being written: the one chosen before does not go over it.
        if (dropDevWait(item.id)) said.textContent = 'A resposta pronta não foi enviada, porque você começou a escrever outra.';
        else if (dev.kept.delete(item.id)) {
          said.textContent = '';
          drawDevWait(item.id);
        }
      });
      field.addEventListener('keydown', (ev) => {
        // Enter alone is a new line; with Ctrl or ⌘ it sends, as the button does.
        const key = ev as KeyboardEvent;
        if (key.key === 'Enter' && (key.ctrlKey || key.metaKey) && !key.isComposing && key.keyCode !== 229) {
          key.preventDefault();
          send();
        }
      });
      submit.addEventListener('click', send);
      const pictures = devAnswerPictures(item.id, said);
      pictures.add.disabled = busy || pictures.sending;
      hearDevPaste(form, pictures);
      out.field = field;
      out.controls.push(field, submit, pictures.add);
      form.append(field, submit);
      const extra = devEl('div', 'dev-answer-more');
      extra.append(pictures.strip, pictures.add, pictures.file);
      row.append(form, limit.line, extra);
    }
    if (canAnswer) row.append(said);
    drawDevWait(item.id, out);
    // The keyboard's focus in the card stops the time; out of the card, it runs from the start.
    row.addEventListener('focusin', () => {
      const chosen = dev.waiting.get(item.id);
      if (!chosen || !dev.keyboard) return;
      if (chosen.timer !== null) clearTimeout(chosen.timer);
      chosen.timer = null;
      // Chosen with the pointer, and the keyboard is here now: the time stands still, so it is said, with the way to send it.
      if (chosen.byKey) return;
      chosen.byKey = true;
      chosen.how = devHow(chosen.text, chosen.instead, true);
      drawDevWait(item.id);
    });
    row.addEventListener('focusout', (ev) => {
      // No other element takes it when the whole window loses it: it is still here.
      if (!row.contains(((ev as FocusEvent).relatedTarget as Node | null) ?? devActive())) runDevWait(item.id);
    });
    row.addEventListener('keydown', (ev) => {
      const key = ev as KeyboardEvent;
      if ((key.target as HTMLElement | null)?.tagName === 'TEXTAREA' || key.ctrlKey || key.metaKey || key.altKey) return;
      // A key held down presses once: the focus may have moved to another button meanwhile.
      if (key.repeat && (key.key === 'Enter' || key.key === ' ')) return key.preventDefault();
      const pick = /^[1-9]$/.test(key.key) && !key.repeat ? out.picks[Number(key.key) - 1] : undefined;
      if (!pick) return;
      key.preventDefault();
      pick.click();
    });
    return out;
  }

  /** Shows in a question's card the ready answer that is about to go, the one that did not, or that there is none. */
  function drawDevWait(id: string, made = dev.rows.get(id)): void {
    if (!made) return;
    const chosen = dev.waiting.get(id);
    const kept = chosen ? undefined : dev.kept.get(id);
    const at = chosen?.at ?? kept?.at ?? -1;
    made.picks.forEach((pick, i) => pick.setAttribute('aria-pressed', String(i === at)));
    made.wait.textContent = chosen?.how ?? '';
    if (kept) made.said.textContent = kept.why;
    // On its way: one way to take it back. It goes by itself, so only the keyboard, whose focus stops the time, has a
    // way to send it now. One that did not go: the way to send it.
    made.cancel.hidden = !chosen;
    made.go.hidden = chosen ? !chosen.byKey : at < 0;
    made.go.textContent = chosen ? 'Enviar agora' : kept?.failed ? 'Tentar de novo' : 'Enviar';
  }

  /** Whether the person can see, and press, the button that takes a question's chosen answer back. */
  function devCancelSeen(id: string): boolean {
    const made = dev.rows.get(id);
    if (!made || !dev.open || !dev.body || devView().document.visibilityState === 'hidden') return false;
    const at = made.cancel.getBoundingClientRect();
    const view = dev.body.getBoundingClientRect();
    const middle = (at.top + at.bottom) / 2;
    return at.height > 0 && middle >= view.top && middle <= view.bottom;
  }

  /** What is said of an answer about to go. */
  const devHow = (text: string, instead: string, byKey: boolean): string => (byKey ? `“${text}” será enviada${instead} quando você sair deste cartão.` : `Enviando “${text}”${instead}…`);

  /** A ready answer was pressed: it goes shortly after, unless it is taken back or another one is chosen meanwhile. */
  function chooseDev(item: DevDuvida, at: number, text: string): void {
    if (dev.sending === item.id || dev.waiting.get(item.id)?.at === at) return;
    dropDevWait(item.id);
    dev.kept.delete(item.id);
    const made = dev.rows.get(item.id);
    if (made) made.said.textContent = '';
    const stays = dev.keyboard && !!made?.row.contains(devActive());
    // Said in words that stay true: they change once at most, when the keyboard comes to the card.
    const pictures = dev.pictures.get(item.id)?.photos.length ?? 0;
    const instead = `${pictures ? ` com ${pictures === 1 ? '1 foto' : `${pictures} fotos`}` : ''}${dev.drafts.get(item.id)?.trim() ? ' no lugar do que você escreveu' : ''}`;
    dev.waiting.set(item.id, { item, at, text, instead, how: devHow(text, instead, stays), byKey: stays, timer: null });
    drawDevWait(item.id);
    if (!devCancelSeen(item.id)) made?.cancel.scrollIntoView({ block: 'nearest' });
    if (!stays) runDevWait(item.id);
  }

  /** The time of a chosen answer runs, from the start; at the end it goes, if it can still be taken back. */
  function runDevWait(id: string): void {
    const waits = dev.waiting.get(id);
    if (!waits || waits.timer !== null) return;
    const send = (): void => {
      const chosen = dev.waiting.get(id);
      if (!chosen) return;
      if (!devCancelSeen(id)) return holdDevWait(id, 'o cartão saiu da tela antes');
      // One at a time: another answer is still on its way.
      if (dev.sending !== null) return void (chosen.timer = setTimeout(send, 200));
      void answerDev(chosen.item, chosen.text, dev.rows.get(id) ?? null, chosen.at);
    };
    waits.timer = setTimeout(send, DEV_WAIT_MS);
  }

  /**
   * A chosen answer can no longer be taken back by the person (its Desfazer is out of view, whatever the reason): it
   * does not go. It stays chosen, said not to be sent, until they send it on purpose.
   */
  function holdDevWait(id: string, why: string): void {
    const chosen = dev.waiting.get(id);
    if (!chosen) return;
    dev.kept.set(id, { item: chosen.item, at: chosen.at, text: chosen.text, why: `“${chosen.text}” não foi enviada: ${why}.`, failed: false });
    dropDevWait(id);
  }
  function holdDevWaits(why: string, which: (id: string) => boolean = () => true): void {
    for (const id of [...dev.waiting.keys()]) if (which(id)) holdDevWait(id, why);
  }

  /** The ready answer chosen for a question does not go (or goes now); says whether there was one. */
  function dropDevWait(id: string): boolean {
    const chosen = dev.waiting.get(id);
    if (!chosen) return false;
    if (chosen.timer !== null) clearTimeout(chosen.timer);
    dev.waiting.delete(id);
    drawDevWait(id);
    return true;
  }

  /** How many wait for the owner, in words. */
  function devWaiting(items: readonly DevDuvida[], total: number, more: boolean): string {
    if (more) return `${total} itens abertos. Mostrando os primeiros ${items.length}.`;
    const messages = items.filter((item) => item.kind === 'recado').length;
    const asked = items.length - messages;
    const questions = asked === 1 ? '1 pergunta aberta' : `${asked} perguntas abertas`;
    const said = messages === 1 ? '1 recado' : `${messages} recados`;
    return !messages ? questions : !asked ? said : `${questions} e ${said}`;
  }

  /**
   * What was written for questions that are no longer in the list (answered elsewhere, or taken back by the agent) and
   * not sent: it is there to be copied until the person lets it go.
   */
  function makeDevLeft(items: readonly DevDuvida[]): HTMLElement[] {
    const ids = new Set([...dev.drafts].filter(([, text]) => text.trim()).map(([id]) => id));
    for (const [id, { photos }] of dev.pictures) if (photos.length) ids.add(id);
    return [...ids]
      .filter((id) => !items.some((item) => item.id === id))
      .map((id) => {
        const card = devEl('section', 'dev-ask dev-left');
        const asked = dev.asked.get(id) ?? '';
        const field = devKeep(devEl('textarea', '') as HTMLTextAreaElement, `field:${id}`);
        field.value = dev.drafts.get(id) ?? '';
        field.readOnly = true;
        field.setAttribute('aria-label', `O que você escreveu para: ${asked}`);
        const busy = dev.sending === id;
        const drop = devKeep(devEl('button', '', 'Descartar') as HTMLButtonElement, `left:${id}`);
        drop.type = 'button';
        drop.disabled = busy;
        drop.setAttribute('aria-label', `Descartar o que você escreveu para: ${asked}`);
        drop.addEventListener('click', () => {
          if (dev.sending === id) return;
          forgetDevAnswer(id);
          card.remove();
          dev.panel?.focus();
        });
        const form = devEl('div', 'dev-answer');
        form.append(field, drop);
        const title = devEl('h3', '', asked);
        card.append(devEl('p', 'dev-kind', 'Não enviado'), title, devEl('p', 'dev-why', 'Esta pergunta saiu da lista: já foi respondida ou retirada. O que você escreveu continua aqui, para copiar.'), form);
        if (busy) {
          const said = devEl('p', 'dev-said', 'Gravando…');
          said.setAttribute('role', 'alert');
          card.append(said);
        }
        const pictures = dev.pictures.get(id);
        if (pictures?.photos.length) card.append(pictures.strip);
        return card;
      });
  }

  /** What was written for a question, and its pictures, went or are not wanted any more. */
  function forgetDevAnswer(id: string): void {
    if (dev.sending === id) return;
    dev.drafts.delete(id);
    const pictures = dev.pictures.get(id);
    if (pictures) dropDevPhotos(pictures);
    dev.pictures.delete(id);
  }

  /** Draws the questions (`more`: there are others, not in `items`); `place` puts the line that says how many, and their list (none: no question), in the panel. */
  function drawDev(
    items: DevDuvida[],
    total: number,
    more: boolean,
    place = (...parts: HTMLElement[]): void => fillDev(...parts, makeDevWaits()),
  ): void {
    if (!dev.body) return;
    // A question that changed, or was answered elsewhere, is not answered with what was chosen for the one before. An
    // answer that waits for one that did not goes on waiting: its new card has its Desfazer.
    const seen = [...dev.waiting.keys()].filter(devCancelSeen);
    for (const [id, { item, failed }] of [...dev.kept, ...[...dev.waiting].map(([id, { item }]) => [id, { item, failed: false }] as const)]) {
      const now = items.find((one) => one.id === id);
      if (now && now.sha256 === item.sha256) continue;
      if (!now && more) {
        // Not in a list that is cut: nothing is known of it, so it stays chosen, for the list that has it.
        holdDevWait(id, 'o cartão saiu da tela antes');
        continue;
      }
      dropDevWait(id);
      dev.kept.delete(id);
      // One that failed may have been written all the same.
      devSay(failed ? 'Uma pergunta mudou ou já foi respondida. Confira a lista.' : 'Uma pergunta mudou antes de a resposta sair, e nada foi enviado. Confira a lista.');
    }
    const said = dev.notice && Date.now() < dev.noticeUntil ? `${dev.notice} ` : '';
    const was = devFocused();
    // An answer was just written: its card is gone, and the next one takes the focus the panel kept meanwhile.
    const next = devActive() === dev.panel ? dev.next.find((id) => items.some((item) => item.id === id)) : undefined;
    dev.next = [];
    // Only what the list does not show by itself: that none of these can be answered here.
    if (dev.note) dev.note.textContent = items.length && !items.some((item) => !!item.sha256) ? DEV_NOTE_READ : '';
    // A long answer being written stays as tall, and scrolled, as it was.
    const fields = [...dev.rows].flatMap(([id, { field }]) => (field ? [{ id, top: field.scrollTop, height: field.style.height }] : []));
    dev.keys.clear();
    dev.rows.clear();
    if (!items.length) {
      place(devState(`${said}Nenhuma pergunta agora.`), ...makeDevLeft(items));
      devRefocus(was);
      return;
    }
    const list = devEl('ol', 'dev-list');
    items.forEach((item, i) => {
      const made = devRow(item, i);
      dev.rows.set(item.id, made);
      list.append(made.row);
    });
    for (const { id, height } of fields) if (height && dev.rows.get(id)?.field) dev.rows.get(id)!.field!.style.height = height;
    // Of a list that is cut, one that is not here may only be further on.
    place(devState(said + devWaiting(items, total, more)), ...(more ? [] : makeDevLeft(items)), list);
    // The list stays where it is: the next card came up to the place of the one answered.
    if (next) dev.rows.get(next)?.row.focus({ preventScroll: true });
    else devRefocus(was);
    for (const { id, top } of fields) if (top && dev.rows.get(id)?.field) dev.rows.get(id)!.field!.scrollTop = top;
    for (const [id, { timer }] of dev.waiting) {
      // The list moved under the person, not they over it: the way to take the answer back stays in view.
      if (seen.includes(id) && !devCancelSeen(id)) dev.rows.get(id)?.cancel.scrollIntoView({ block: 'nearest' });
      // The card that had the keyboard's focus is gone, and the new one did not get it.
      if (timer === null && !dev.rows.get(id)?.row.contains(devActive())) runDevWait(id);
    }
  }

  function drawDevError(): void {
    if (!dev.body) return;
    dev.drawn = false;
    const was = devFocused();
    const retry = devEl('button', '', 'Tentar de novo') as HTMLButtonElement;
    retry.type = 'button';
    retry.addEventListener('click', () => {
      dev.panel?.focus();
      void loadDev();
    });
    const said = [devState(DEV_FAILED[dev.tab]), retry];
    // The note being written stays where it is: only the lists below it could not be read.
    const lists = dev.tab === 'notas' && dev.compose && dev.body.children[0] === dev.compose.form ? dev.body.children[1] : undefined;
    if (lists) {
      dev.drawn = true;
      lists.replaceChildren(...said);
    } else {
      holdDevWaits('a lista não carregou');
      dev.body.replaceChildren(...said);
      dev.rows.clear();
      dev.keys.clear();
      devRefocus(was);
    }
  }

  /** A time as the panel says it, in Portuguese and short: how long ago, or the day once that is a week. */
  function devWhen(ms: number, now = Date.now()): string {
    const at = new Date(ms);
    const minutes = Math.floor((now - ms) / 60_000);
    // Another computer's clock may be a little ahead of this one.
    if (minutes < 1 && minutes >= -5) return 'agora';
    if (minutes >= 0 && minutes < 60) return `há ${minutes} min`;
    if (minutes >= 0 && minutes < 24 * 60) return `há ${Math.floor(minutes / 60)} h`;
    const midnight = (time: number): number => new Date(time).setHours(0, 0, 0, 0);
    const days = Math.round((midnight(now) - midnight(ms)) / 86_400_000);
    if (days === 1) return 'ontem';
    if (days > 1 && days < 7) return `há ${days} dias`;
    try {
      return at.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', ...(at.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
    } catch {
      return '';
    }
  }

  /** A time in the panel, which goes on being true while it is shown ({@link tickDev}): the whole date is its tooltip. */
  function devTime(ms: number): HTMLElement {
    const el = devEl('time', '', devWhen(ms));
    el.dataset.at = String(ms);
    try {
      el.setAttribute('datetime', new Date(ms).toISOString());
      el.title = new Date(ms).toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short' });
    } catch {
      // not a date
    }
    return el;
  }

  /** The times shown are said again, once a minute while the panel is open. */
  function tickDev(): void {
    for (const shown of [dev.body, notes.card]) {
      shown?.querySelectorAll<HTMLElement>('time[data-at]').forEach((el) => {
        const said = devWhen(Number(el.dataset.at));
        if (el.textContent !== said) el.textContent = said;
      });
    }
  }

  /** A line of small facts, a dot between them; those there are none of are left out. */
  function devFacts(...facts: (Node | string | null | undefined)[]): HTMLElement {
    const line = devEl('p', 'dev-meta');
    facts.filter((fact) => !!fact).forEach((fact, i) => line.append(...(i ? [' · '] : []), fact!));
    return line;
  }

  /**
   * One piece of the agent's work: its title, what the agent wrote of it, who does it and when it last changed. `folded`
   * (on the board): what the agent wrote shows once the card is pressed.
   */
  function devCard(card: DevCard, folded: boolean): HTMLElement {
    const row = devEl('li', 'dev-card');
    const title = devEl('h4', '');
    const facts = card.who || card.updatedAt ? [devFacts(card.who, card.updatedAt ? devTime(card.updatedAt) : null)] : [];
    const detail = card.detail ? devEl('p', 'dev-detail', card.detail) : null;
    if (!folded || !detail) {
      title.textContent = card.title;
      row.append(title, ...(detail ? [detail] : []), ...facts);
      return row;
    }
    const toggle = devKeep(devEl('button', 'dev-fold', card.title) as HTMLButtonElement, `text:${card.id}`);
    toggle.type = 'button';
    const show = (): void => {
      const open = dev.texts.has(card.id);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      detail.hidden = !open;
    };
    toggle.addEventListener('click', () => {
      if (!dev.texts.delete(card.id)) dev.texts.add(card.id);
      show();
    });
    // Anywhere on the card but its text, which can be selected.
    row.className += ' dev-goes';
    row.addEventListener('click', (ev) => {
      const at = ev.target as Element | null;
      if (at && !toggle.contains(at) && !detail.contains(at)) toggle.click();
    });
    show();
    title.append(toggle);
    row.append(title, ...facts, detail);
    return row;
  }

  /**
   * The work of one status: its first cards, and "Ver mais" for the rest, which `redraw` then shows. `folded`: a card's
   * text shows once it is pressed.
   */
  function devGroup(out: DevAndamento, status: DevCardStatus, label: string, folded: boolean, redraw: () => void): HTMLElement {
    const cards = out.items.filter((card) => card.status === status);
    // What is done last comes first.
    if (status === 'feito') cards.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const group = devEl('section', 'dev-group');
    // The list may be cut: how many there are is the server's count.
    const count = out.counts?.[status] ?? cards.length;
    const head = devEl('h3', '');
    group.append(head);
    const name = `${label} (${count})`;
    if (status === 'feito' && !dev.board) {
      const toggle = devKeep(devEl('button', 'dev-fold', name) as HTMLButtonElement, 'done');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', dev.done ? 'true' : 'false');
      toggle.addEventListener('click', () => {
        dev.done = !dev.done;
        redraw();
      });
      head.append(toggle);
      if (!dev.done) return group;
    } else head.textContent = name;
    if (!cards.length) {
      group.append(devEl('p', 'dev-none', count ? 'Não couberam nesta lista.' : 'Nada.'));
      return group;
    }
    const whole = dev.more.has(status) || cards.length <= DEV_GROUP_FIRST;
    const list = devEl('ul', 'dev-cards');
    for (const card of whole ? cards : cards.slice(0, DEV_GROUP_FIRST)) list.append(devCard(card, folded));
    group.append(list);
    if (!whole) {
      const more = devKeep(devEl('button', 'dev-more', `Ver mais (${cards.length - DEV_GROUP_FIRST})`) as HTMLButtonElement, `more:${status}`);
      more.type = 'button';
      more.setAttribute('aria-label', `Ver mais de ${label}: ${cards.length - DEV_GROUP_FIRST}`);
      more.addEventListener('click', () => {
        dev.more.add(status);
        redraw();
      });
      group.append(more);
    }
    return group;
  }

  /** The part of "Para você" under the questions: the agent's work that waits for the owner. Read only, and not there while nothing does. */
  function makeDevWaits(): HTMLElement {
    dev.waits = devEl('div', 'dev-waits');
    fillDevWaits();
    return dev.waits;
  }

  function fillDevWaits(): void {
    if (!dev.waits) return;
    const work = dev.work;
    const waiting = work && work !== 'failed' && ((work.counts?.voce ?? 0) > 0 || work.items.some((card) => card.status === 'voce'));
    dev.keys.delete('more:voce');
    dev.waits.hidden = work !== 'failed' && !waiting;
    if (work === 'failed') dev.waits.replaceChildren(devEl('p', 'dev-none', 'Não foi possível carregar os trabalhos que esperam você.'));
    else if (waiting) dev.waits.replaceChildren(devGroup(work, 'voce', 'Esperando você', false, redrawDevWaits));
    else dev.waits.replaceChildren();
  }

  /** Draws that part again and nothing else: a question being answered above it is left alone. */
  function redrawDevWaits(): void {
    const at = devActive();
    const inside = !!at && !!dev.waits?.contains(at);
    fillDevWaits();
    if (inside) (dev.keys.get('more:voce') ?? dev.panel)?.focus({ preventScroll: true });
  }

  /** The work was read while another tab than its own is shown. */
  function takeDevWork(out: DevAndamento | null): void {
    dev.work = out ?? 'failed';
    if (dev.tab === 'voce' && dev.drawn) redrawDevWaits();
  }

  /** The agent's work as a board: four columns, or the parts that have something one under the other. Read only: nothing here writes. */
  function drawDevCards(out: DevAndamento): void {
    if (!dev.body) return;
    dev.cards = out;
    const was = devFocused();
    dev.keys.clear();
    const items = Array.isArray(out.items) ? out.items : [];
    const total = typeof out.total === 'number' ? out.total : items.length;
    const count = total === 0 ? 'Nada em andamento.' : total === 1 ? '1 trabalho.' : `${total} trabalhos.`;
    const cut = items.length < total ? ` Mostrando os primeiros ${items.length}.` : '';
    // Apart from the line that is read out when it changes: the time in it changes by itself.
    const read = devEl('p', 'dev-meta dev-read');
    if (out.read && typeof out.read.at === 'number') read.append(`${out.read.by || 'O agente'} leu `, devTime(out.read.at));
    else read.textContent = 'Sem registro de leitura do agente.';
    const parts: HTMLElement[] = [devState(`${count}${cut}`), read];
    dev.board = devInColumns();
    const board = devEl('div', dev.board ? 'dev-board' : '');
    const order = dev.board ? DEV_COLUMNS.map((status) => DEV_GROUPS.find(([name]) => name === status)!) : DEV_GROUPS;
    for (const [status, label] of order) {
      if (!dev.board && !(out.counts?.[status] ?? items.filter((card) => card.status === status).length)) continue;
      board.append(devGroup(out, status, label, true, () => dev.cards && drawDevCards(dev.cards)));
    }
    parts.push(board);
    fillDev(...parts);
    devRefocus(was);
  }

  /** The agent's work, or the status of the answer that refused it (0: no answer, or not the work). */
  async function devWork(): Promise<DevAndamento | number> {
    try {
      const r = await fetch(api('dev/andamento'), { credentials: 'same-origin' });
      if (!r.ok) return r.status;
      const out = (await r.json()) as DevAndamento;
      return out && Array.isArray(out.items) ? out : 0;
    } catch {
      return 0;
    }
  }

  /** Reads the agent's work and draws it; a read started after this one draws instead. */
  async function loadDevCards(): Promise<void> {
    const n = ++dev.read;
    if (!dev.open || !dev.body) return;
    if (!dev.drawn) dev.body.replaceChildren(devState('Carregando…'));
    dev.tally.andamento++;
    dev.stale.delete(DEV_ANDAMENTO);
    const out = await devWork();
    if (n !== dev.read) return leftDevList(DEV_ANDAMENTO);
    if (out === 403) return devRefused();
    countDev(DEV_ANDAMENTO, typeof out === 'number' ? null : out);
    dev.work = typeof out === 'number' ? 'failed' : out;
    if (typeof out === 'number') return drawDevError();
    drawDevCards(out);
  }

  // ---- the plan ----

  /** A point's mark: its state's, in a circle. The state's word is always beside it. */
  function devMark(state: DevPlanState): HTMLElement {
    const mark = devEl('span', `dev-mark dev-mark-${state}`);
    mark.append(devIcon(DEV_PLAN[state].icon));
    return mark;
  }

  function drawDevPlan(): void {
    const plan = dev.plan;
    if (!plan || !dev.body) return;
    const node = plan.nodes.find((one) => one.key === dev.point);
    if (node?.key === DEV_PLAN_ASKS) return drawDev(node.questions, node.asked, node.asked > node.questions.length, (...asked) => fillDev(devPoint(node, asked)));
    // The point the person was in is gone: back to the whole.
    if (!node) dev.point = '';
    const was = devFocused();
    dev.keys.clear();
    dev.rows.clear();
    if (dev.note) dev.note.textContent = '';
    fillDev(node ? devPoint(node, []) : devPath(plan));
    devRefocus(was);
  }

  /** The whole plan: its points one after the other, each a button that goes into it. The line between them is the order, not a dependency. */
  function devPath(plan: DevPlano): HTMLElement {
    const out = devEl('div', 'dev-plan');
    if (!plan.nodes.length) {
      out.append(devState('Ainda não há plano aqui.'));
      return out;
    }
    if (plan.openCount) out.append(devState(`Atenção · ${plan.openCount === 1 ? '1 ponto' : `${plan.openCount} pontos`} em aberto`));
    const list = devEl('ol', 'dev-path');
    list.setAttribute('aria-label', 'O plano, do que está feito ao que está planejado');
    // As on the board: what is done shows its last ones first, so what goes on now is near.
    const done = plan.nodes.filter((node) => node.state === 'confirmado' && node.key !== DEV_PLAN_ASKS);
    const folded = dev.more.has('feito') ? [] : done.slice(DEV_GROUP_FIRST);
    for (const node of plan.nodes) {
      if (folded.includes(node)) {
        if (node !== folded[0]) continue;
        const more = devKeep(devEl('button', 'dev-more', `Ver mais (${folded.length})`) as HTMLButtonElement, 'more:feito');
        more.type = 'button';
        more.setAttribute('aria-label', `Ver mais de Feito: ${folded.length}`);
        more.addEventListener('click', () => {
          dev.more.add('feito');
          drawDevPlan();
          dev.keys.get(`node:${node.key}`)?.focus({ preventScroll: true });
        });
        const row = devEl('li', '');
        row.append(more);
        list.append(row);
        continue;
      }
      const button = devKeep(devEl('button', 'dev-node') as HTMLButtonElement, `node:${node.key}`);
      button.type = 'button';
      const text = devEl('span', 'dev-node-text');
      text.append(devEl('span', '', node.title), ' ', devEl('small', '', devPlanWord(node)));
      button.append(devMark(node.state), text);
      button.addEventListener('click', () => goDevPoint(node.key));
      const row = devEl('li', '');
      row.append(button);
      list.append(row);
    }
    out.append(list);
    if (plan.left) out.append(devEl('p', 'dev-none', plan.left === 1 ? '1 trabalho não coube aqui.' : `${plan.left} trabalhos não couberam aqui.`));
    return out;
  }

  /** One point from the inside: where it is, the way back, and its three parts. `asked`: its questions, drawn as in "Para você". */
  function devPoint(node: DevPlanNode, asked: readonly HTMLElement[]): HTMLElement {
    const out = devEl('div', 'dev-plan');
    const back = devKeep(devEl('button', '') as HTMLButtonElement, 'back');
    back.type = 'button';
    back.append(devIcon(DEV_ICONS.back), 'Voltar');
    back.addEventListener('click', () => goDevPoint(''));
    const trail = devEl('p', 'dev-trail');
    trail.append('Plano › ', devEl('b', '', node.title));
    const bar = devEl('div', 'dev-inside-bar');
    bar.append(back, trail);
    const title = devKeep(devEl('h3', ''), 'point');
    // Focusable from here only: going in puts the focus on what one went into.
    title.tabIndex = -1;
    title.append(node.title, ' ', devEl('small', '', devPlanWord(node)));
    const head = devEl('div', 'dev-inside-head');
    head.append(devMark(node.state), title);
    out.append(bar, head);
    if (node.who || node.updatedAt) out.append(devFacts(node.who, node.updatedAt ? devTime(node.updatedAt) : null));

    const part = (name: string, ...content: HTMLElement[]): void => {
      const section = devEl('section', 'dev-group');
      section.append(devEl('h3', '', name), ...content);
      out.append(section);
    };
    const none = (text: string): HTMLElement => devEl('p', 'dev-none', text);
    const waits = node.state === 'duvida' ? 'Este trabalho espera você, mas não tem pergunta ligada a ele.' : 'Nenhuma pergunta ligada a este ponto.';
    part('Dúvida do agente', ...(asked.length ? asked : [none(waits)]));
    if (node.decided.length) {
      const list = devEl('ul', 'dev-cards');
      for (const { q, answer, answeredAt } of node.decided) {
        const row = devEl('li', 'dev-card');
        row.append(devEl('h4', '', q), devEl('p', 'dev-detail dev-words', answer), ...(answeredAt ? [devFacts(devTime(answeredAt))] : []));
        list.append(row);
      }
      const cut = node.answered - node.decided.length;
      part('Respostas registradas', list, ...(cut > 0 ? [none(`Mostrando as últimas ${node.decided.length} de ${node.answered}.`)] : []));
    } else part('Respostas registradas', none('Nenhuma resposta ligada a este ponto.'));
    part('Rascunho do que o agente entendeu', node.draft ? devEl('p', 'dev-detail', node.draft) : none('Ainda sem rascunho.'));
    return out;
  }

  /** The person goes into a point, or back to the whole (''): in place, growing out of the point's own mark, or shrinking to it. */
  function goDevPoint(key: string): void {
    const body = dev.body;
    if (!dev.plan || !body || key === dev.point) return;
    // Its card goes out of view, and with it the way to take the answer back.
    holdDevWaits('você saiu deste ponto antes');
    const from = dev.point;
    /** Where a point's mark is in the panel, from the top of what is seen. */
    const at = (name: string): number => (dev.keys.get(`node:${name}`)?.getBoundingClientRect().top ?? 0) - body.getBoundingClientRect().top;
    if (!from) dev.planTop = body.scrollTop;
    let origin = key ? at(key) : 0;
    dev.point = key;
    dev.next = [];
    drawDevPlan();
    body.scrollTop = key ? 0 : dev.planTop;
    if (!key) origin = at(from) + body.scrollTop;
    const to = dev.keys.get(key ? 'point' : `node:${from}`);
    (to ?? dev.panel)?.focus({ preventScroll: true });
    // The panel may have another size since: the point one left is in view all the same.
    if (!key) to?.scrollIntoView({ block: 'nearest' });
    body.style.setProperty('--dev-from', `${Math.round(origin)}px`);
    body.dataset.go = key ? 'in' : 'out';
  }

  /** Reads the plan and draws it, or the point of it the person is in; a read started after this one draws instead. */
  async function loadDevPlan(): Promise<void> {
    const n = ++dev.read;
    if (!dev.open || !dev.body) return;
    if (!dev.drawn) dev.body.replaceChildren(devState('Carregando…'));
    let status = 0;
    let out: DevPlano | null = null;
    try {
      const r = await fetch(api('dev/plano'), { credentials: 'same-origin' });
      status = r.status;
      if (r.ok) out = (await r.json()) as DevPlano;
    } catch {
      out = null;
    }
    if (n !== dev.read) return;
    if (status === 403) return devRefused();
    if (!out || !Array.isArray(out.nodes)) return drawDevError();
    dev.plan = out;
    drawDevPlan();
  }

  // ---- the owner's notes ----

  /** The pictures that go with a comment or an answer being written: those chosen so far, their list, and the button that adds one (with the file field it opens). */
  interface DevPictures {
    photos: DevPhoto[];
    strip: HTMLElement;
    add: HTMLButtonElement;
    file: HTMLInputElement;
    /** Where it is said what became of them. */
    said: HTMLElement;
    words: (typeof DEV_PICTURE_WORDS)['comment'];
    /** The server's word on whether pictures are taken here. */
    photosOn: boolean;
    /** What they go with is on its way: none is added or taken out meanwhile. */
    sending: boolean;
    /** The person began to add one (the button, a paste, a drop); true: something was said of it in `said`. */
    began?: () => boolean;
    /** The person removed one with its button. */
    removed?: () => void;
  }

  function makeDevPictures(said: HTMLElement, words: DevPictures['words']): DevPictures {
    const strip = devEl('ul', 'dev-photos');
    strip.setAttribute('aria-label', words.list);
    strip.hidden = true;
    const add = devEl('button', '', 'Adicionar foto') as HTMLButtonElement;
    add.type = 'button';
    const file = devEl('input', '') as HTMLInputElement;
    file.type = 'file';
    file.accept = DEV_PHOTO_TYPES.join(',');
    file.multiple = true;
    // Opened by the button, which is what the keyboard and a screen reader reach.
    file.hidden = true;
    const out: DevPictures = { photos: [], strip, add, file, said, words, photosOn: notes.last?.photos === true, sending: false };
    add.hidden = !out.photosOn;
    add.addEventListener('click', () => {
      if (out.sending) return;
      out.began?.();
      file.click();
    });
    file.addEventListener('change', () => {
      addDevPhotos(out, [...(file.files ?? [])]);
      // The same file can be chosen again after it is removed.
      file.value = '';
    });
    return out;
  }

  /** The pictures of a question's answer: the same ones, and the same elements, each time its card is drawn. */
  function devAnswerPictures(id: string, said: HTMLElement): DevPictures {
    let made = dev.pictures.get(id);
    if (!made) {
      made = makeDevPictures(said, DEV_PICTURE_WORDS.answer);
      dev.pictures.set(id, made);
      const pictures = made;
      made.began = () => {
        // As when one is written: the ready answer chosen before does not go while its picture is being found.
        if (dropDevWait(id)) {
          pictures.said.textContent = 'A resposta pronta ainda não foi enviada. Depois de juntar a foto, escolha a resposta de novo.';
          return true;
        }
        if (dev.kept.delete(id)) {
          pictures.said.textContent = '';
          drawDevWait(id);
        }
        return false;
      };
      made.removed = () => {
        // As when one is added: the ready answer chosen before was promised with the photos that were here.
        if (dropDevWait(id)) pictures.said.textContent = 'A resposta pronta não foi enviada, porque você removeu uma foto. Escolha a resposta de novo.';
      };
    }
    made.said = said;
    devKeep(made.add, `photo:${id}`).setAttribute('aria-label', `Adicionar foto à resposta para: ${dev.asked.get(id) ?? ''}`);
    return made;
  }

  /** Pictures pasted in `form` join what is written there. */
  function hearDevPaste(form: HTMLElement, made: DevPictures): void {
    form.addEventListener('paste', (ev) => {
      // Text pastes as ever, also when it comes with a picture of itself (copied from a document or a sheet).
      const data = (ev as ClipboardEvent).clipboardData;
      const files = [...(data?.files ?? [])];
      if (!files.length || [...(data?.types ?? [])].includes('text/plain')) return;
      ev.preventDefault();
      addDevPhotos(made, files);
    });
  }

  /**
   * What is said under a field while its text is over the limit. The field takes all of it (cut without a word, the end
   * of a pasted document would be lost), and it is not sent until it fits.
   */
  interface DevLimit {
    line: HTMLElement;
    /** How many characters of `text` are too many, as the server counts them (0: it fits); the line says so. */
    over(text: string): number;
  }
  function makeDevLimit(field: HTMLElement | null, id = ''): DevLimit {
    const line = devEl('p', 'dev-limit');
    // Always there, empty while the text fits: a line that came with its words in it would not be read out. It is read
    // once, when the limit is passed; the numbers, which change with each key, are the field's description.
    const what = devEl('span', '');
    what.setAttribute('role', 'status');
    const count = devEl('span', '');
    line.append(what, count);
    if (field) {
      count.id = id;
      field.setAttribute('aria-describedby', id);
    }
    return {
      line,
      over: (text) => {
        const length = text.trim().length;
        const over = Math.max(0, length - DEV_TEXT_MOST);
        const says = over ? 'O texto está longo demais para enviar. Ele está inteiro aqui: nada foi cortado.' : '';
        if (what.textContent !== says) what.textContent = says;
        count.textContent = over ? ` São ${devNumber(length)} caracteres, e cabem ${devNumber(DEV_TEXT_MOST)}: tire ${devNumber(over)}.` : '';
        if (over) field?.setAttribute('aria-invalid', 'true');
        else field?.removeAttribute('aria-invalid');
        return over;
      },
    };
  }
  const devNumber = (n: number): string => n.toLocaleString('pt-BR');
  /** Said when a text over the limit was to be sent. */
  const devTooLong = (over: number): string => `Nada foi enviado. Tire ${over === 1 ? '1 caractere' : `${devNumber(over)} caracteres`} do texto e envie de novo.`;

  /**
   * The new comment's form, in the panel (on no place in particular); and, for one put on the page, what its box there
   * has under its field (`spot`: the field is then the box's own, and this one only carries its words). Its field, its button and the line that says what became of it. */
  interface DevCompose extends DevPictures {
    form: HTMLElement;
    field: HTMLTextAreaElement;
    submit: HTMLButtonElement;
    limit: DevLimit;
    /** The place on the page the comment is about; none for one written in the panel. */
    place: DevNotePlace | null;
    /** The last try and its key: the same note sent again keeps it, so the server writes it once. */
    tried: { note: string; key: string } | null;
  }

  /**
   * A picture chosen for the note or the answer being written, uploaded only when that is sent. One removed after a try that
   * uploaded it stays among the artifact's assets: the panel deletes no file.
   */
  interface DevPhoto {
    file: File;
    /** The picture as shown here, until it is dropped. */
    url: string;
    /** Its id once uploaded: a note sent again after a failure does not upload it twice. */
    id: string;
    state: string;
  }

  function makeDevCompose(spot = false): DevCompose {
    const form = devEl('div', spot ? 'dev-slot' : 'dev-compose');
    const field = devEl('textarea', '') as HTMLTextAreaElement;
    field.id = 'devNoteText';
    field.rows = 3;
    field.placeholder = 'O que está errado?';
    field.setAttribute('aria-label', 'O que está errado?');
    const submit = devEl('button', 'dev-send', 'Enviar comentário') as HTMLButtonElement;
    submit.type = 'button';
    const said = devEl('p', 'dev-said');
    said.setAttribute('role', 'alert');
    const pictures = makeDevPictures(said, DEV_PICTURE_WORDS.comment);
    const { strip, add, file } = pictures;
    if (!spot) add.id = 'devPhotoAdd';
    // The box on the page has a field of its own ({@link noteViews}).
    const limit = makeDevLimit(spot ? null : field, 'devNoteLimit');
    const out: DevCompose = Object.assign(pictures, { form, field, submit, limit, place: null, tried: null });
    hearDevPaste(form, out);
    field.addEventListener('input', () => {
      said.textContent = '';
      limit.over(field.value);
    });
    field.addEventListener('keydown', (ev) => {
      // As an answer's field: Enter alone is a new line; with Ctrl or ⌘ it sends.
      const key = ev as KeyboardEvent;
      if (key.key === 'Enter' && (key.ctrlKey || key.metaKey) && !key.isComposing && key.keyCode !== 229) {
        key.preventDefault();
        void sendDevNote(out);
      }
    });
    submit.addEventListener('click', () => void sendDevNote(out));
    const row = devEl('div', 'dev-compose-row');
    if (spot) {
      row.append(add);
      form.lang = 'pt-BR';
      form.append(limit.line, strip, row, file, said);
    } else {
      row.append(add, submit);
      form.append(field, limit.line, strip, row, file, said);
    }
    syncDevCompose(out);
    return out;
  }

  /** The form's controls as they are now: off while a note is on its way, and the picture button only where pictures are taken. */
  function syncDevCompose(made: DevCompose): void {
    made.field.disabled = made.submit.disabled = made.add.disabled = made.sending;
    made.add.hidden = !made.photosOn;
  }

  // ---- the owner's comments on the page itself ----

  /** The views of the notes on the page: the comments' own (comments.js), mounted a second time over their own element. */
  function noteViews(): FrameCommentsUi | null {
    if (notes.views) return notes.views;
    const bundle = window.__openArtifactsFrameComments;
    if (!bundle) return null;
    const host = devEl('div', '');
    host.id = 'notes-ui';
    host.lang = 'pt-BR';
    document.body.append(host);
    const refused = (): Promise<never> => Promise.reject(new Error('Not here.'));
    const made = bundle.mount(
      host,
      {
        cap: (method, arg) => (method === 'create' ? writeSpot(arg) : refused()),
        sendToAgent: refused,
        refresh: refreshNotes,
        agent: () => ({ available: false, name: agentName() }),
        activeChanged: (id) => {
          if (id) {
            // A pin pressed instead of a place: its card is what the person wanted.
            setNoting(false);
            // The page's own card gives way, but not a comment with words in it.
            if (!views?.draftText()?.trim()) closeCard();
          }
          layoutDev();
          tellNotes();
          if (!id) backToRow();
        },
        listChanged: () => undefined,
        modeChanged: () => undefined,
        composingChanged: (open) => {
          if (open) return;
          // Sent (its card is open now) or given up: either way the page has its clicks back.
          const given = !notes.views?.active();
          notes.at = null;
          setNoting(false);
          tellNotes();
          layoutDev();
          // Not where the page's own comments took over.
          if (given && !views?.open()) refocusNotes();
        },
        reveal: (id) => tellNotes(id),
        opensCreated: () => !notes.left && !views?.draftText()?.trim(),
        // Why it was not written is said in the box itself ({@link sendDevNote}).
        toast: () => {
          const said = noteSpot().said;
          said.textContent ||= 'O comentário não pôde ser gravado. Ele pode estar longo demais.';
          // Closed meanwhile: there is no box to say it in, and the next one opens with the words.
          if ((notes.views?.draftText() ?? null) === null) toast(said.textContent);
        },
      },
      {
        notes: {
          card: devNoteCard,
          composer: () => noteSpot().form,
          files: (files) => addDevPhotos(noteSpot(), files),
          typed: (text) => {
            noteSpot().said.textContent = '';
            noteSpot().limit.over(text);
          },
          time: (iso) => (Number.isFinite(Date.parse(iso)) ? devWhen(Date.parse(iso)) : ''),
          words: { prompt: 'O que está errado?', send: 'Enviar comentário', close: 'Fechar', draft: 'Novo comentário', pin: 'Comentário', missing: 'O lugar deste comentário não aparece na página agora.', edge: { more: 'Mais comentários', jump: (count, side) => `Mais comentários: ir para ${count === 1 ? '1 comentário' : `${count} comentários`} ${{ above: 'acima', below: 'abaixo', left: 'à esquerda', right: 'à direita' }[side]}` } },
        },
      },
    );
    notes.views = made;
    made.setPlaced(notes.placed);
    return made;
  }

  /** What the box on the page has under its field, and what sends it: one, kept while the box is closed. */
  function noteSpot(): DevCompose {
    return (notes.spot ??= makeDevCompose(true));
  }

  /** Writes the comment of the box on the page. Refused, the box stays, with its words and why. */
  async function writeSpot(arg: Any): Promise<{ threadId: string }> {
    const made = noteSpot();
    notes.left = false;
    made.field.value = String(arg.text ?? '');
    made.place = notes.at;
    const id = await sendDevNote(made);
    if (!id) throw new Error('Not written.');
    return { threadId: id };
  }

  /** Something is in the box on the page that closing it would take from under the person's hands. */
  function writingNote(): boolean {
    const text = notes.views?.draftText() ?? null;
    return text !== null && (!!text.trim() || noteSpot().photos.length > 0);
  }

  /** The card opened from the panel's list closed: the focus is back on what opened it, unless it went elsewhere. */
  function backToRow(): void {
    const id = notes.from;
    notes.from = '';
    if (!id || !dev.open || dev.tab !== 'notas' || views?.open()) return;
    // Once the card, which has the focus, is gone.
    setTimeout(() => {
      const at = devActive();
      if (notes.views?.open() || (at && at !== devView().document.body && at !== dev.panel)) return;
      devRefocus({ key: `where:${id}`, caret: null });
    });
  }

  /** Local owner-only visual sample. No hosted ACL, no persist, no source read. */
  function localElementDraft(): boolean {
    return !!session?.dev && session.key === 'page' && session.me.id === 'local' &&
      session.me.isOwner && !session.snapshot && !session.sandbox &&
      LOCAL_ORIGIN.test(location.origin) && LOCAL_ORIGIN.test(session.shellOrigin);
  }
  function closeElementDraft(): void {
    if (draftPick) { draftPick = null; setNoting(false); }
    const pending = draftPending;
    pending?.dispose();
    const open = draftPreview;
    draftPreview = null;
    if (pending || open) tellNotes('', true);
    open?.dispose();
  }
  function beginElementDraft(): void {
    if (!localElementDraft() || !frame || !ready || !dev.open || dev.win)
      return toast('A prévia está disponível no painel Dev local, junto da página.');
    if (notes.on || notes.views?.open() || writingNote())
      return toast('Termine o comentário atual antes de selecionar.');
    closeElementDraft();
    draftPick = { base: ver, broker: gen, frame };
    setNoting(true);
    if (!notes.on) draftPick = null;
  }
  function showElementDraft(raw: unknown, pick: NonNullable<typeof draftPick>, nonce: string): void {
    const current = () => localElementDraft() && dev.open && !dev.win &&
      frame === pick.frame && ver === pick.base && gen === pick.broker && ready;
    const open = window.__openArtifactsFrameComments?.openElementDraft;
    if (!open || !current()) return;
    const show = (): void => {
      if (!current() || notes.on) return;
      try {
        draftPreview = open(raw, pick.base, randomId(20), current, () => {
          const wasOpen = draftPreview !== null;
          draftPreview = null;
          if (current()) { if (wasOpen) tellNotes('', true); document.getElementById('devDraft')?.focus(); }
        });
      } catch {
        if (current()) tellNotes('', true);
        toast('Escolha um texto com identificador estável. Este elemento não tem uma prévia disponível.');
      }
    };
    // Give the selected original element a brief paint before the centered modal can cover it.
    // Reduced-motion users go straight to the sample; no extra interaction is required.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { show(); return; }
    const dispose = (): void => {
      if (draftPending?.dispose !== dispose) return;
      draftPending = null;
      clearTimeout(timer);
      document.removeEventListener('pointerdown', interrupt, true);
      document.removeEventListener('keydown', interrupt, true);
    };
    const interrupt = (ev: Event): void => { if (ev.isTrusted) closeElementDraft(); };
    const timer = setTimeout(() => {
      if (draftPending?.dispose !== dispose) return;
      dispose();
      if (current() && !notes.on && document.visibilityState !== 'hidden') show();
      else if (current()) tellNotes('', true);
    }, 160);
    draftPending = { nonce, dispose };
    document.addEventListener('pointerdown', interrupt, true);
    document.addEventListener('keydown', interrupt, true);
  }

  /** The person puts a comment on the page: the next click there (or Enter on the focused element) says where. */
  function setNoting(on: boolean): void {
    if (on === notes.on) return;
    if (on) {
      if (!devShown() || !frame) return;
      if (notes.last && notes.last.write !== 'yes') return toast('Aqui não dá para escrever comentários.');
      if (!ready) return toast('A página ainda não abriu. Espere e tente de novo.');
      setMode(false);
      notes.from = '';
      notes.left = true;
      notes.views?.close();
      // Not randomUUID, which a browser has only on https and localhost: a site may be on plain http in a local network.
      notes.nonce = randomId(20);
    }
    notes.on = on;
    if (!on) draftPick = null;
    if (!on && notes.views && notes.views.draftText() !== null) notes.views.close();
    dev.comment?.setAttribute('aria-pressed', String(on));
    // What to do next is said at the foot of the page, which may be on another screen.
    if (dev.win) tellDev(on ? 'Agora vá à janela da página e clique onde está o problema.' : '');
    layoutDev();
    tellNotes();
    drawNoteBar();
    if (on) frame?.focus();
  }

  /** The line at the foot of the page that says what to do, while a place is awaited. */
  function drawNoteBar(): void {
    const asks = notes.on && !notes.at;
    if (!notes.bar) {
      if (!asks) return;
      const bar = (notes.bar = devEl('div', 'dev-point'));
      bar.id = 'devPointBar';
      bar.lang = 'pt-BR';
      const text = devEl('p', '');
      text.setAttribute('role', 'status');
      const cancel = devEl('button', '', 'Cancelar') as HTMLButtonElement;
      cancel.type = 'button';
      cancel.addEventListener('click', () => escapeNotes());
      bar.append(text, cancel);
      document.body.append(bar);
    }
    notes.bar.hidden = !asks;
    // Said once the bar is shown, so it is read out.
    if (asks) (notes.bar.children[0] as HTMLElement).textContent = draftPick
      ? 'Selecione um texto com identificador estável para a prévia. Esc cancela.'
      : dev.keyboard ? 'Vá com Tab até onde está o problema e aperte Enter. Esc cancela.' : 'Clique onde está o problema.';
  }

  /** Esc, or Cancelar: the box, the card or the asking for a place ends, whichever is there. */
  function escapeNotes(): void {
    // The box says it closed ({@link noteViews}), which ends the asking too.
    if (notes.views?.open()) return notes.views.close();
    if (!notes.on) return;
    setNoting(false);
    refocusNotes();
  }

  function refocusNotes(): void {
    if (dev.open && dev.panel && !dev.panel.hidden) (dev.comment && !dev.comment.hidden ? dev.comment : dev.panel).focus();
  }

  /**
   * The page's answer: the place, or that the person gave up. The page's own script could send one too, so it counts
   * only for the asking under way, is cut to the server's limits, and does no more than open an empty box there.
   */
  function onNoteAt(m: Any): void {
    if (draftPending && m.nonce === draftPending.nonce && m.cancelled === true && m.draft === null) {
      closeElementDraft(); return;
    }
    if (!notes.on || m.nonce !== notes.nonce) return;
    if (draftPick) {
      const pick = draftPick;
      setNoting(false);
      if (m.draft !== null && m.draft !== undefined) showElementDraft(m.draft, pick, notes.nonce);
      else { if (!m.cancelled) toast('Este elemento não tem uma prévia disponível. Escolha um texto com identificador estável.'); refocusNotes(); }
      return;
    }
    if (m.place === null) return escapeNotes();
    const raw = isObj(m.place) ? m.place : null;
    const label = typeof raw?.label === 'string' ? raw.label.trim().slice(0, DEV_PLACE_MAX.label) : '';
    if (!raw || !label) return;
    const views = noteViews();
    if (!views) {
      toast('Não foi possível abrir os comentários. Recarregue a página.');
      return setNoting(false);
    }
    // A box with something in it stays where it is.
    if (writingNote()) return;
    const share = (v: unknown): number => (typeof v === 'number' && v >= 0 && v <= 1 ? v : 0.5);
    notes.at = {
      // A selector cut short would name another element.
      path: typeof raw.path === 'string' && raw.path.length <= DEV_PLACE_MAX.path ? raw.path : '',
      x: share(raw.x),
      y: share(raw.y),
      label: label === 'the page' ? 'a página' : label,
      detail: typeof raw.detail === 'string' ? raw.detail.slice(0, DEV_PLACE_MAX.detail) : '',
    };
    noteSpot().said.textContent = '';
    const at = isObj(m.at) && Number.isFinite(m.at.x) && Number.isFinite(m.at.y) ? { x: m.at.x as number, y: m.at.y as number } : null;
    const { path, x, y } = notes.at;
    setNotesPlaced({ ...notes.placed, composer: at });
    views.compose({ path, x, y }, at, notes.at.label, notes.at.detail);
    drawNoteBar();
    layoutDev();
    tellNotes();
  }

  function setNotesPlaced(map: Record<string, Point>): void {
    notes.placed = map;
    notes.views?.setPlaced(map);
  }

  /** Where the page has each of the notes it was told of (viewport points; null: not there now). */
  function onNotesPlaced(raw: unknown): void {
    const out: Record<string, Point> = {};
    const map = isObj(raw) ? raw : {};
    for (const { id } of notePins()) {
      const v = Object.hasOwn(map, id) ? map[id] : null;
      out[id] = v && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x, y: v.y } : null;
    }
    setNotesPlaced(out);
  }

  /** The notes with a place, and the one being written, while the panel is there to go with them. */
  function notePins(): { id: string; anchor: { path: string; x: number; y: number } }[] {
    if (!devShown() || !(dev.open || notes.on || notes.views?.open())) return [];
    const at = ({ path, x, y }: DevNotePlace): { path: string; x: number; y: number } => ({ path, x, y });
    const all = notes.last ? [...notes.last.open, ...notes.last.history] : [];
    return [...all.flatMap((note) => (note.place ? [{ id: note.id, anchor: at(note.place) }] : [])), ...(notes.at ? [{ id: 'composer', anchor: at(notes.at) }] : [])];
  }

  /** Tells the page the notes it places, and whether one is being placed; `reveal`: one to bring into view. */
  function tellNotes(reveal = '', clearDraftHighlight = false): void {
    const pins = notePins();
    // Nothing to say to a page that was told nothing.
    if (!notes.told && !notes.on && !pins.length && !clearDraftHighlight) return;
    const message = { __open_artifacts_notes: true, on: notes.on, ...(notes.on ? { nonce: notes.nonce, ...(draftPick ? { draft: true } : {}) } : {}), pins };
    const told = JSON.stringify(message);
    if (told === notes.told && !reveal && !clearDraftHighlight) return;
    notes.told = told;
    toPage({ ...message, ...(reveal ? { reveal } : {}), ...(clearDraftHighlight ? { clearDraftHighlight: true } : {}) });
  }

  /** The notes were read: their pins, the button, and the forms' pictures follow. */
  function tookNotes(out: DevNotes): void {
    notes.last = out;
    if (dev.comment) dev.comment.hidden = out.write !== 'yes';
    // Only on a change: a form's own redraw would take the focus from a button in it.
    for (const made of [dev.compose, notes.spot]) {
      if (!made || made.photosOn === (out.photos === true)) continue;
      made.photosOn = !made.photosOn;
      syncDevCompose(made);
    }
    for (const made of dev.pictures.values()) made.add.hidden = !(made.photosOn = out.photos === true);
    const all = [...out.open, ...out.history].filter((note) => note.place);
    if (all.length || notes.views) {
      noteViews()?.setThreads(
        all.map((note) => ({
          id: note.id,
          anchor: { path: note.place!.path, x: note.place!.x, y: note.place!.y },
          label: note.place!.label,
          resolved: note.status === 'fixed',
          agent: null,
          messages: [{ id: note.id, author: { kind: 'person', name: 'Você' }, text: note.text, at: note.createdAt ? new Date(note.createdAt).toISOString() : '' }],
        })),
      );
    }
    tellNotes();
  }

  /** The notes, or the status of the answer that refused them (0: no answer, or not the notes). */
  async function readNotes(): Promise<DevNotes | number> {
    try {
      const r = await fetch(api('dev/notes'), { credentials: 'same-origin' });
      if (!r.ok) return r.status;
      const out = (await r.json()) as DevNotes;
      return out && Array.isArray(out.open) && Array.isArray(out.history) ? out : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Reads the notes. Two reads can be on their way at once and answer in any order: one that began before the read last
   * taken changes nothing, and what is known since is given in its place. Null: this viewer may not (any more).
   */
  async function takeNotes(): Promise<DevNotes | number | null> {
    const n = ++notes.read;
    const out = await readNotes();
    if (!devShown()) return null;
    if (n < notes.took) return notes.last;
    if (out === 403) {
      devRefused();
      return null;
    }
    if (typeof out === 'number') return out;
    notes.took = n;
    tookNotes(out);
    return out;
  }

  /** Reads the notes again for their pins, and for the list where it is shown. */
  async function refreshNotes(): Promise<void> {
    const out = await takeNotes();
    if (out === null || typeof out === 'number') return;
    if (dev.open && dev.tab === 'notas' && dev.drawn) drawDevNotes(out);
  }

  /** What a note's card on the page says under its words: where it stands, its pictures and the agent's words. */
  function devNoteCard(id: string): HTMLElement {
    const box = devEl('div', 'dev-slot');
    const note = notes.last && [...notes.last.open, ...notes.last.history].find((one) => one.id === id);
    if (!note) return box;
    const status = devEl('p', 'dev-meta');
    status.append(devEl('b', 'dev-status', DEV_NOTE_STATUS[note.status] ?? DEV_NOTE_STATUS.new), ...(note.statusAt ? [' · ', devTime(note.statusAt)] : []));
    box.append(status, ...devNoteMade(note));
    notes.card = box;
    return box;
  }

  /** Shows a note where it is on the page, with its card. */
  function showNote(id: string): void {
    setNoting(false);
    setMode(false);
    notes.from = '';
    if (notes.views?.active() !== id) notes.views?.close();
    notes.from = id;
    if (!noteViews()?.reveal(id)) toast('Não foi possível mostrar o comentário na página.');
  }

  /** Adds pictures to the note or the answer being written. One that cannot be taken is left out, and it is said why. */
  function addDevPhotos(made: DevPictures, files: readonly File[]): void {
    if (made.sending || !files.length) return;
    if (!made.photosOn) {
      made.said.textContent = made.words.none;
      return;
    }
    const told = made.began?.();
    let why = '';
    for (const file of files) {
      if (!DEV_PHOTO_TYPES.includes(file.type)) why = 'Só entram fotos PNG, JPEG, GIF ou WebP.';
      else if (file.size > DEV_PHOTO_BYTES) why = 'Uma foto pode ter no máximo 20 MB.';
      else if (made.photos.length >= DEV_PHOTOS_MAX) why = made.words.most;
      else made.photos.push({ file, url: URL.createObjectURL(file), id: '', state: '' });
    }
    if (why || !told) made.said.textContent = why;
    drawDevPhotos(made);
  }

  function drawDevPhotos(made: DevPictures): void {
    made.strip.hidden = !made.photos.length;
    made.strip.replaceChildren(
      ...made.photos.map((photo, i) => {
        const item = devEl('li', 'dev-photo');
        const img = devEl('img', '') as HTMLImageElement;
        img.src = photo.url;
        img.alt = `Foto ${i + 1}: ${photo.file.name}`;
        const remove = devEl('button', '', 'Remover') as HTMLButtonElement;
        remove.type = 'button';
        remove.disabled = made.sending;
        remove.setAttribute('aria-label', `Remover a foto ${i + 1}`);
        remove.addEventListener('click', () => {
          if (made.sending) return;
          URL.revokeObjectURL(photo.url);
          made.photos.splice(made.photos.indexOf(photo), 1);
          drawDevPhotos(made);
          made.removed?.();
          // The button pressed is gone: the focus stays in the form (or the panel, when a left-over card has no add button).
          if (dev.panel?.contains(made.add) || notes.spot?.form.contains(made.add)) made.add.focus();
          else dev.panel?.focus();
        });
        item.append(img, photo.state ? devEl('span', 'dev-meta', photo.state) : remove);
        return item;
      }),
    );
  }

  /** Empties the form's pictures. */
  function dropDevPhotos(made: DevPictures): void {
    for (const photo of made.photos) URL.revokeObjectURL(photo.url);
    made.photos = [];
    drawDevPhotos(made);
  }

  /** Uploads the pictures not uploaded yet, one after the other. What to say when one failed, or ''. */
  async function uploadDevPhotos(made: DevPictures): Promise<string> {
    for (const [i, photo] of made.photos.entries()) {
      if (photo.id) continue;
      photo.state = 'Enviando…';
      drawDevPhotos(made);
      made.said.textContent = `Enviando a foto ${i + 1} de ${made.photos.length}…`;
      try {
        const r = await fetch(api(`upload?type=${encodeURIComponent(photo.file.type)}`), { method: 'POST', body: photo.file, headers: { 'Content-Type': 'application/octet-stream' }, credentials: 'same-origin' });
        // This route says some refusals with a 200 and an `error`.
        const out = (await r.json().catch(() => null)) as { result?: { id?: unknown } } | null;
        const id = r.ok ? out?.result?.id : null;
        if (typeof id === 'string') photo.id = id;
      } catch {
        // said below
      }
      photo.state = photo.id ? 'Enviada' : '';
      if (photo.id) continue;
      return `Não foi possível enviar a foto ${i + 1}. ${made.words.unsent}: tente de novo ou remova a foto.`;
    }
    return '';
  }

  /** What the pictures went with was answered. `refused`: the server no longer has one of them (it does not say which), so the next try uploads them again. */
  function settleDevPhotos(made: DevPictures, refused: boolean): void {
    made.sending = false;
    for (const photo of made.photos) {
      photo.state = '';
      if (refused) photo.id = '';
    }
  }

  /** Writes the comment; its id, or null. What the server refuses is said below the field, and nothing typed is lost. */
  async function sendDevNote(made: DevCompose): Promise<string | null> {
    if (made.sending) return null;
    const text = made.field.value.trim();
    if (!text) {
      made.said.textContent = 'Escreva o que está errado antes de enviar.';
      made.field.focus();
      return null;
    }
    const over = made.limit.over(made.field.value);
    if (over) {
      made.said.textContent = devTooLong(over);
      made.field.focus();
      return null;
    }
    // The box on the page is not in the panel, whatever has the focus in the panel's own window.
    const hadFocus = made !== notes.spot && devHasFocus();
    let id = '';
    made.sending = true;
    syncDevCompose(made);
    drawDevPhotos(made);
    // A disabled control keeps no focus: it stays in the panel, where Esc still closes it.
    if (hadFocus) dev.panel?.focus();
    made.said.textContent = 'Enviando…';
    const failed = await uploadDevPhotos(made);
    let status = 0;
    let code = '';
    if (failed) made.said.textContent = failed;
    else {
      const photos = made.photos.map((photo) => photo.id);
      const words = { text, ...(photos.length ? { photos } : {}), ...(made.place ? { place: made.place } : {}) };
      const note = JSON.stringify(words);
      if (made.tried?.note !== note) made.tried = { note, key: randomId(32).toLowerCase() };
      try {
        const r = await fetch(api('dev/notes'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ key: made.tried.key, ...words }) });
        status = r.status;
        if (r.ok) id = String(((await r.json().catch(() => null)) as { id?: unknown } | null)?.id ?? '');
        else code = String(((await r.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code ?? '');
      } catch {
        status = 0;
      }
    }
    settleDevPhotos(made, code === 'photo_refused');
    if (status === 200) made.place = null;
    if (status === 200 || status === 409) made.tried = null;
    syncDevCompose(made);
    if (status === 403 && code !== 'not_granted') {
      made.said.textContent = 'O comentário não foi enviado.';
      drawDevPhotos(made);
      devRefused();
      return null;
    }
    if (status === 200) {
      made.field.value = '';
      made.limit.over('');
      dropDevPhotos(made);
    } else drawDevPhotos(made);
    if (failed) {
      if (hadFocus && devActive() === dev.panel) made.field.focus();
      return null;
    }
    made.said.textContent =
      status === 200
        ? 'Comentário enviado.'
        : status === 403
          ? 'Você não pode escrever comentários aqui.'
          : code === 'photo_refused'
            ? 'Uma foto não foi aceita, e o comentário ainda não foi gravado. Tente de novo (as fotos sobem outra vez) ou remova a foto.'
          : status === 400 || status === 413 || code === 'too_large'
            ? 'Esse comentário não pôde ser gravado: está vazio ou é longo demais.'
            : 'Não foi possível enviar o comentário. Tente de novo.';
    // The box on the page reads them again itself.
    if (made === notes.spot || !dev.open || dev.tab !== 'notas') return status === 200 ? id : null;
    // Back to the field, unless the person moved on inside the panel meanwhile.
    if (hadFocus && devActive() === dev.panel) made.field.focus();
    if (status === 200 || status === 403) void loadDev();
    return status === 200 ? id : null;
  }

  /** One note: what the owner wrote, where it stands, how the agent read it and what it did. All of it as text. */
  function devNoteRow(note: DevNote): HTMLElement {
    const row = devEl('li', 'dev-card');
    // One time: the last that something happened to it.
    const at = note.statusAt || note.createdAt;
    const head = devFacts(devEl('b', `dev-status dev-status-${note.status}`, DEV_NOTE_STATUS[note.status] ?? DEV_NOTE_STATUS.new), at ? devTime(at) : null);
    row.append(head, devEl('p', 'dev-detail dev-words', note.text));
    if (note.place) {
      row.append(devWhere(note.id, note.place.label, () => showNote(note.id), row));
    }
    row.append(...devNoteMade(note));
    return row;
  }

  /** Where on the page a comment is: a button that shows it there, as a click anywhere on its card does. */
  function devWhere(id: string, label: string, show: () => void, row: HTMLElement): HTMLElement {
    const where = devEl('p', 'dev-place');
    const go = devKeep(devEl('button', 'dev-where', label) as HTMLButtonElement, `where:${id}`);
    go.type = 'button';
    go.title = 'Mostrar na página';
    go.setAttribute('aria-label', `Mostrar na página: ${label}`);
    where.append(devEl('b', '', 'Onde: '), go);
    row.className += ' dev-goes';
    row.addEventListener('click', (ev) => {
      // A picture opens itself, and words being selected are not a click.
      if ((ev.target as Element | null)?.closest?.('a') || devView().getSelection?.()?.toString()) return;
      show();
    });
    return where;
  }

  /** What came with a comment and what became of it: its pictures, how the agent read it and what it did. */
  function devNoteMade(note: DevNote): HTMLElement[] {
    const parts: HTMLElement[] = [];
    if (note.photos.length) {
      const strip = devEl('ul', 'dev-photos');
      strip.setAttribute('aria-label', 'Fotos do comentário');
      note.photos.forEach((id, i) => {
        const link = devEl('a', '') as HTMLAnchorElement;
        link.href = new URL(`_blob/${encodeURIComponent(id)}`, location.href).href;
        link.target = '_blank';
        link.rel = 'noopener';
        const img = devEl('img', '') as HTMLImageElement;
        img.src = link.href;
        img.alt = `Foto ${i + 1} do comentário (abre em outra aba)`;
        link.append(img);
        const item = devEl('li', 'dev-photo');
        item.append(link);
        strip.append(item);
      });
      parts.push(strip);
    }
    for (const [label, text] of [
      ['Entendi assim: ', note.understood],
      ['O que foi feito: ', note.done],
    ]) {
      if (!text) continue;
      const line = devEl('p', 'dev-detail dev-reply');
      line.append(devEl('b', '', label), text);
      parts.push(line);
    }
    return parts;
  }

  /** One of the page's own comments, among the owner's: whose, its words, and where; its thread opens on the page. */
  function devThreadRow(thread: PageThread): HTMLElement {
    const row = devEl('li', 'dev-card');
    const [first, ...more] = thread.messages;
    const at = Date.parse(first?.at ?? '');
    const head = devFacts(devEl('b', 'dev-status', thread.resolved ? 'Resolvido' : 'Aberto'), first?.author?.name ? `de ${first.author.name}` : null, Number.isFinite(at) ? devTime(at) : null, more.length ? `${more.length} ${more.length === 1 ? 'resposta' : 'respostas'}` : null);
    row.append(head, devEl('p', 'dev-detail', first?.text ?? ''));
    row.append(devWhere(thread.id, thread.label || 'a página', () => void needUi()?.show(thread.id), row));
    return row;
  }

  /** The notes: the form (or why there is none), those still open, and those handled, folded. */
  function drawDevNotes(out: DevNotes): void {
    if (!dev.body) return;
    const at = devActive();
    const inHistory = devHasFocus() && at?.id === 'devHistory';
    // The form is drawn once: only what is in the lists loses the focus to a new drawing.
    const was = !dev.compose?.form.contains(at) && !inHistory ? devFocused() : null;
    for (const key of [...dev.keys.keys()]) if (key.startsWith('where:')) dev.keys.delete(key);
    const first = !dev.drawn;
    // One list: the page's own comments, where it has them, are among the owner's, by time.
    const threads = session?.comments?.available ? comments.threads.filter((t) => t.messages.length) : [];
    const total = { ...(out.total ?? { open: out.open.length, history: out.history.length }) };
    total.open += threads.filter((t) => !t.resolved).length;
    total.history += threads.filter((t) => t.resolved).length;
    const rows = (list: readonly DevNote[], resolved: boolean): HTMLElement[] =>
      [...list.map((note) => ({ at: note.createdAt ?? 0, row: devNoteRow(note) })), ...threads.filter((t) => t.resolved === resolved).map((t) => ({ at: Date.parse(t.messages[0]!.at) || 0, row: devThreadRow(t) }))].sort((a, b) => b.at - a.at).map((one) => one.row);
    const [open, history] = [rows(out.open, false), rows(out.history, true)];
    const count = total.open === 0 ? 'Nenhum comentário aberto.' : total.open === 1 ? '1 comentário aberto.' : `${total.open} comentários abertos.`;
    const lists: HTMLElement[] = [devState(`${count}${open.length < total.open ? ` Mostrando os ${open.length} mais novos.` : ''}`)];
    if (open.length) {
      const list = devEl('ul', 'dev-cards');
      list.append(...open);
      lists.push(list);
    }
    let toggle: HTMLButtonElement | null = null;
    if (history.length) {
      const list = devEl('ul', 'dev-cards');
      list.id = 'devHistoryList';
      list.hidden = !dev.history;
      list.append(...history);
      const button = (toggle = devEl('button', 'dev-more', `Histórico: comentários resolvidos (${total.history})`) as HTMLButtonElement);
      button.id = 'devHistory';
      button.type = 'button';
      button.setAttribute('aria-expanded', String(dev.history));
      button.setAttribute('aria-controls', list.id);
      button.addEventListener('click', () => {
        dev.history = !dev.history;
        list.hidden = !dev.history;
        button.setAttribute('aria-expanded', String(dev.history));
      });
      lists.push(button, list);
    }
    // The form stays the same element, never taken out and put back: what is typed in it, its caret and its focus too.
    const kept = dev.body.children[0];
    const listed = dev.body.children[1];
    const formed = !first && !!dev.compose && kept === dev.compose.form;
    if (out.write === 'yes' && formed && listed) {
      const top = dev.body.scrollTop;
      listed.replaceChildren(...lists);
      dev.body.scrollTop = top;
    } else {
      const box = devEl('div', 'dev-notes');
      box.append(...lists);
      const inBody = devHasFocus() && at !== dev.panel && dev.body.contains(at);
      const head =
        out.write === 'yes'
          ? (dev.compose ??= makeDevCompose()).form
          : devEl('p', 'dev-locked', out.write === 'no_db' ? 'Aqui ainda não dá para comentar. Peça ao agente para ligar os comentários.' : 'Você pode ler os comentários, mas não escrever.');
      fillDev(head, box);
      if (inBody) dev.panel?.focus();
    }
    if (inHistory) (toggle ?? dev.panel)?.focus({ preventScroll: true });
    else if (!first) devRefocus(was);
  }

  /** Reads the notes and draws them; a read started after this one draws instead. */
  async function loadDevNotes(): Promise<void> {
    const n = ++dev.read;
    if (!dev.open || !dev.body) return;
    if (!dev.drawn) dev.body.replaceChildren(devState('Carregando…'));
    const out = await takeNotes();
    if (n !== dev.read || out === null) return;
    if (typeof out === 'number') return drawDevError();
    drawDevNotes(out);
  }

  /** Has `text` said above the next lists ({@link DEV_NOTICE_MS}). */
  function devSay(text: string): void {
    dev.notice = text;
    dev.noticeUntil = Date.now() + DEV_NOTICE_MS;
  }

  /**
   * Writes the owner's answer to one question, then reads the list again. The server checks everything again (who,
   * the document, that it is still the one read): what it refuses is said in the card (`made`; none while it is not
   * drawn), or takes the panel away. `at`: which ready answer it is (-1: the text of the field).
   */
  async function answerDev(item: DevDuvida, text: string, made: DevRow | null, at = -1): Promise<void> {
    const answer = text.trim();
    if (!item.sha256 || dev.sending === item.id) return;
    const say = (what: string): void => {
      if (made) made.said.textContent = what;
    };
    const pictures = dev.pictures.get(item.id);
    if (!answer) return say(pictures?.photos.length ? 'Escreva também a resposta: a foto vai junto com ela.' : 'Escreva a resposta antes de enviar.');
    // Before anything is sent, a picture included.
    if (answer.length > DEV_TEXT_MOST) {
      say(devTooLong(answer.length - DEV_TEXT_MOST));
      return void made?.field?.focus();
    }
    // The text is what the person sends: a ready answer chosen before does not go in its place.
    if (at < 0) {
      dropDevWait(item.id);
      dev.kept.delete(item.id);
      drawDevWait(item.id);
    }
    if (dev.sending !== null) return say('A outra resposta ainda está sendo gravada. Espere um instante e tente de novo.');
    dev.sending = item.id;
    dev.notice = '';
    const read = dev.read;
    const active = devActive();
    const focused = made && active && made.row.contains(active) ? (active.dataset.devKey ?? '') : null;
    dev.kept.delete(item.id);
    if (!dropDevWait(item.id)) drawDevWait(item.id);
    const ids = [...dev.rows.keys()];
    const around = [...ids.slice(ids.indexOf(item.id) + 1), ...ids.slice(0, Math.max(0, ids.indexOf(item.id))).reverse()];
    if (made) for (const c of made.controls) c.disabled = true;
    // A disabled control keeps no focus: it stays in the panel, where Esc still closes it.
    if (focused !== null) dev.panel?.focus();
    say('Gravando…');
    let status = 0;
    let code = '';
    let failed = '';
    if (pictures) {
      pictures.sending = pictures.add.disabled = true;
      drawDevPhotos(pictures);
      if (pictures.photos.length) failed = await uploadDevPhotos(pictures);
    }
    if (!failed) {
      const photos = pictures?.photos.map((photo) => photo.id) ?? [];
      const body = JSON.stringify({ id: item.id, answer, if_match: item.sha256, ...(photos.length ? { photos } : {}) });
      try {
        const r = await fetch(api('dev/duvidas/answer'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          // Sent already: the page being left does not stop it. A browser refuses to do that for a body over 64 KiB
          // (a character takes three bytes at the most): a long one goes as any other request.
          keepalive: body.length * 3 < 60_000,
          body,
        });
        status = r.status;
        if (!r.ok) code = String(((await r.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code ?? '');
      } catch {
        status = 0;
      }
    }
    dev.sending = null;
    if (pictures) {
      settleDevPhotos(pictures, code === 'photo_refused');
      pictures.add.disabled = false;
      drawDevPhotos(pictures);
    }
    if (status === 403 && code !== 'not_granted') return devRefused();
    if (status === 200) forgetDevAnswer(item.id);
    const refused = status === 403 || status === 413 || code === 'too_large' || (status === 400 && code !== 'photo_refused');
    const why = failed
      ? failed
      : code === 'photo_refused'
        ? 'Uma foto não foi aceita, e a resposta ainda não foi gravada. Tente de novo (as fotos sobem outra vez) ou remova a foto.'
      : status === 403
        ? 'Você não pode responder por aqui. Responda no painel da página.'
        : refused
          ? 'Essa resposta não pôde ser gravada: está vazia ou é longa demais.'
          : 'Não foi possível gravar a resposta. Tente de novo.';
    // Kept with the choice, so its card says it whenever it is drawn, and offers another try where one may help.
    if (status !== 200) dev.kept.set(item.id, { item, at: refused ? -1 : at, text: answer, why, failed: true });
    // Its list is not shown now (the panel closed, or another tab): a failure is there when it is.
    if (!dev.open || !(dev.tab === 'voce' || dev.point === DEV_PLAN_ASKS)) return;
    if (status === 200) {
      dev.next = focused !== null ? around : [];
      devSay('Resposta gravada.');
      return void loadDev();
    }
    if ((status === 409 && !refused) || status === 404) {
      // Someone else answered or changed it meanwhile: nothing was written over it.
      dev.kept.delete(item.id);
      devSay('Uma pergunta mudou antes de a resposta chegar, e nada foi gravado. Confira a lista.');
      return void loadDev();
    }
    // The list was read again while this was on its way: its cards are new ones, so it is said above them.
    if (read !== dev.read) {
      devSay(why);
      return void loadDev();
    }
    if (made) for (const c of made.controls) c.disabled = false;
    drawDevWait(item.id, made ?? undefined);
    if (focused !== null && devActive() === dev.panel) (dev.keys.get(focused) ?? made?.row)?.focus();
  }

  /** One page of the open questions, or the status of the answer that refused it (0: no answer, or not a page). */
  async function devPage(limit: number, cursor: string | undefined): Promise<DevDuvidasPage | number> {
    try {
      const r = await fetch(api(`dev/duvidas?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), { credentials: 'same-origin' });
      if (!r.ok) return r.status;
      const out = (await r.json()) as DevDuvidasPage;
      return out && Array.isArray(out.items) ? out : 0;
    } catch {
      return 0;
    }
  }

  /** The server took the panel away (the artifact is no longer this viewer's alone, or turned it off): the button goes with it. */
  function devRefused(): void {
    if (session) delete session.dev;
    // What the person typed is kept, out of the page: it is there again if the panel comes back.
    setNoting(false);
    notes.views?.close();
    // Nothing read before counts, and what the page shows of it goes now, without waiting for the page to answer.
    notes.took = ++notes.read;
    notes.last = null;
    notes.views?.setThreads([]);
    setNotesPlaced({});
    tellNotes();
    syncDev();
  }

  /** Reads every page of the open questions and draws them; a read started after this one draws instead. */
  async function loadDev(): Promise<void> {
    if (dev.open) loadDevCounts(devListed());
    if (dev.tab === 'andamento') return loadDevCards();
    if (dev.tab === 'notas') return loadDevNotes();
    if (dev.tab === 'plano') return loadDevPlan();
    const n = ++dev.read;
    if (!dev.open || !dev.body) return;
    if (!dev.drawn) dev.body.replaceChildren(devState('Carregando…'));
    dev.tally.duvidas++;
    dev.stale.delete(DEV_DUVIDAS);
    let items: DevDuvida[] = [];
    let total = 0;
    let cursor: string | undefined;
    let restarts = 0;
    for (let page = 0; page < DEV_MAX_PAGES; page++) {
      const out = await devPage(DEV_PAGE, cursor);
      if (n !== dev.read) return leftDevList(DEV_DUVIDAS);
      if (out === 409 && cursor && restarts < DEV_RESTARTS) {
        // The questions changed between two pages: what was read is of another revision, so it is read again whole.
        restarts++;
        items = [];
        cursor = undefined;
        page = -1;
        continue;
      }
      if (out === 403) return devRefused();
      if (typeof out === 'number') {
        countDev(DEV_DUVIDAS, null);
        return drawDevError();
      }
      items.push(...out.items);
      total = typeof out.total === 'number' ? out.total : items.length;
      cursor = typeof out.next_cursor === 'string' && out.next_cursor ? out.next_cursor : undefined;
      if (!cursor) break;
    }
    countDev(DEV_DUVIDAS, { total });
    drawDev(items, total, cursor !== undefined);
  }

  /** What the panel shows changed (or may have): the open list, or only the numbers, are read again (closed, the numbers the button says; that also tells whether the panel is still this viewer's). */
  function scheduleDev(): void {
    if (!session?.dev || session.snapshot || dev.timer) return;
    dev.timer = setTimeout(() => {
      dev.timer = null;
      if (!session?.dev) return;
      const again = dev.again;
      dev.again = false;
      if (dev.open && again) void loadDev();
      // Closed, in a window nobody sees: the number is read when it is seen again.
      else if (dev.open || hostVisible()) loadDevCounts();
    }, dev.open ? 200 : DEV_CLOSED_MS);
  }

  // ---- problems, toasts ---------------------------------------------------------------------------------------------

  function showProblem(title: string, text: string): void {
    $('problemTitle').textContent = title;
    $('problemText').textContent = text;
    $('problemAgent').hidden = !session?.agent?.available;
    $('problemNote').textContent = '';
    $('problem').hidden = false;
    shows('problem');
  }
  const hideProblem = (): void => {
    $('problem').hidden = true;
    if (document.documentElement.dataset.openArtifactsShell === 'problem') shows(null);
  };
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function toast(text: string): void {
    // A snapshot's picture has nothing of the shell's own on it.
    if (session?.snapshot) return;
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    // The person may be looking at the panel's own window, on another screen: said there too.
    const there = dev.win;
    if (there) tellDev(text);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.hidden = true;
      if (there && dev.said?.textContent === text) tellDev('');
    }, 3500);
  }

  $('problemReload').onclick = () => {
    hideProblem();
    // No session yet: it failed, and there is no page to load again. Start over, which ends in the page or this card.
    if (session) reloadPage(ver);
    else void start();
  };
  $('problemAgent').onclick = async () => {
    const b = $<HTMLButtonElement>('problemAgent');
    b.disabled = true;
    const out = await post('agent', { text: `The ${session?.key} page of this artifact did not start within ${session?.readyTimeoutS} seconds. Please look at why.` }).catch((e) => ({ error: e }));
    b.disabled = false;
    $('problemNote').textContent = out?.error ? `Could not reach the agent: ${out.error.message || out.error}` : 'The agent has been asked.';
  };
  document.addEventListener('keydown', (ev) => {
    // Esc gives up what is under way first (a drag of the panel's edge, the asking for a place, a word being composed);
    // in the Dev panel, or with the panel over the whole page, it then leaves a point of the plan, or closes it and gives the focus back to its button;
    // anywhere else, as before.
    if (ev.key === 'Escape' && dev.drag) endDevDrag(false);
    else if (ev.key === 'Escape' && (notes.on || notes.views?.open())) escapeNotes();
    else if (ev.key === 'Escape' && !dev.win && (devHasFocus() || dev.covers)) {
      // In a point of the plan it goes back to the whole first.
      if (!devEscapes(ev)) return;
      if (dev.point) goDevPoint('');
      else dismissDev(true);
    }
    else if (ev.key === 'Escape') onEscape();
    else if ((session?.comments?.available || devShown()) && !document.fullscreenElement && isCommentShortcut(ev)) {
      ev.preventDefault();
      if (!ev.repeat) toggleCommentsByKey(false);
    } else if (session && !document.fullscreenElement && isCommentShortcut(ev, 'I')) {
      ev.preventDefault();
      if (!ev.repeat) toggleInspect();
    }
  });
  document.addEventListener('visibilitychange', () => {
    toPage({ __frame_host_visible: { visible: hostVisible() } });
    if (!hostVisible() && !dev.win) holdDevWaits('a janela saiu da tela antes');
    else if (hostVisible() && !dev.open && dev.stale.size) scheduleDev();
  });
  hearDevHand(document);
  // The panel's own window is run from here: it does not outlive this document.
  window.addEventListener('pagehide', () => { closeElementDraft(); dockDev(false); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => toPage({ __frame_theme: { theme: theme() } }));
  window.addEventListener('resize', () => {
    layoutDev();
    toPage(viewportMessage());
  });
  window.addEventListener('pageshow', () => {
    chrome.sent = Math.min(chrome.sent, 7);
    if (chrome.snapshot) sendChromeAnswer();
  });
  window.addEventListener('popstate', () => {
    const frag = validFragment(location.hash.slice(1));
    if (frag) toPage({ __frame_anchor_goto: { fragment: frag } });
  });

  // ---- start --------------------------------------------------------------------------------------------------------

  async function start(): Promise<void> {
    try {
      const r = await fetch(api('session'), { credentials: 'same-origin' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      session = (await r.json()) as FrameSession;
    } catch (error) {
      showProblem('This artifact cannot open', `The type server did not answer (${(error as Error)?.message || error}).`);
      return;
    }
    if (outerPending && session.outerOrigins?.includes(askedOuter)) {
      outerOrigin = askedOuter;
      outer = window.parent;
    }
    const early = outer ? outerEarly.splice(0) : [];
    outerEarly.length = 0;
    contentOrigin = session.contentOrigin;
    ver = session.ver;
    gen = session.brokerGen;
    document.title = session.title || 'Artifact';
    comments.count = session.comments?.count || 0;
    // A site's snapshot has no event stream: nothing pushed, nobody else here. The page is told it is connected and alone.
    if (session.events === false) connected = true;
    else openStream();
    mountPage();
    // No outer Shell: the views (and their launcher) are there from the start.
    if (!outer && session.comments?.available) ui();
    sendReport();
    for (const m of early) fromOuter(m as ShellToPage);
    // After the outer Shell's early hello: where its bar has the Dev button, this shell's own is never shown.
    syncDev();
  }
  void start();
})();
