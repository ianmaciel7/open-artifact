/**
 * The inner shell's Dev panel (client/shell.ts), in a vm with a small document of its own: the button is made only
 * when the session names the panel with documents (`session.dev.duvidas`), opening it moves the focus to the panel and
 * reads the open questions a page at a time (GETs only), Esc in the panel closes it and gives the focus back to the
 * button, and inspect mode (Alt+I, Esc) keeps working around it. Loading, none, failed and refused are each shown,
 * and a session that stops naming the panel (the artifact turned it off, or is no longer its owner's alone) takes the
 * open panel and the button away.
 *
 * Inside an outer Shell whose bar has the Dev button (`chrome_hello` names `dev`), this shell shows no button of its
 * own: it reports the panel (`chrome_report.dev`), opens and closes it on `chrome_cmd {cmd: 'dev'}`, and asks the
 * Shell to take the focus back when the panel closes with the focus in it (`dev_refocus`). An older Shell, or none,
 * leaves the button where it was.
 *
 * A question the server lets the viewer answer (it carries its `sha256`) has its ready answers as buttons and a field
 * for another: either POSTs `{id, answer, if_match}` once, and the list is read again. What the server refuses is said
 * (or takes the panel away), and nothing typed is lost while the list is drawn again.
 *
 * "Comentários" is where the owner writes what is wrong, there or on the page (the comment views, faked here): a form that POSTs `{text}` once, kept as it is while the notes are
 * read again, and no form (with the reason) where the server says no note can be written. Each note shows where it
 * stands and what the agent said; a fixed one is in the folded history.
 *
 * The panel is docked beside the page: what it takes is asked of the document as `--dock-right`, its edge
 * is a separator (pointer, arrows, Home, End, double click), and its width, tab and whether it is open
 * are kept for the artifact on this device. That the page then really gets narrower is e2e/page-dev-panel.test.mjs's.
 *
 * It can be in a browser window of its own (`window.open`, faked here with a document of its own): the same element
 * moved there, the page with its room back, and beside the page again when that window closes.
 *
 * The panel has three tabs and opens on the first, "Para você", or on the one it was closed on. "Andamento" reads the agent's work (one GET of
 * `dev/andamento`, never a write) and shows it by status, five of a group first; a 403 there takes the panel away too.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const SHELL_SRC = stripTypeScriptTypes(readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'shell.ts'), 'utf8'));
const HERE = 'http://127.0.0.1:4100';
const CONTENT = 'http://art-x.frame.localhost:4100';

/** A stand-in for any DOM object the test does not look at: every property is another stand-in, every call returns one. */
function stub(name = 'stub'): Any {
  const bag: Record<string | symbol, unknown> = {};
  return new Proxy(function () {} as Any, {
    get(_, key) {
      if (key in bag) return bag[key];
      if (key === Symbol.toPrimitive) return () => '';
      if (key === 'then') return undefined;
      return (bag[key] = stub(`${name}.${String(key)}`));
    },
    set(_, key, value) {
      bag[key] = value;
      return true;
    },
    has: () => true,
    apply: () => stub(`${name}()`),
  });
}

/** An element of the small document: its children (elements and text), attributes, listeners and focus. */
class El {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  disabled = false;
  value = '';
  type = '';
  lang = '';
  tabIndex = 0;
  title = '';
  name = '';
  src = '';
  allow = '';
  referrerPolicy = '';
  onclick: (() => void) | null = null;
  dataset: Record<string, string> = {};
  style: Any = { setProperty(name: string, value: string) { this[name] = value; } };
  scrollTop = 0;
  /** Where it is on the screen, as far as a test says. */
  rect = { top: 0, bottom: 10 };
  getBoundingClientRect(): { top: number; bottom: number; height: number } {
    return { ...this.rect, height: this.rect.bottom - this.rect.top };
  }
  /** The pointer it asked to keep. */
  captured: number | null = null;
  contentWindow: unknown = null;
  parent: El | null = null;
  children: (El | string)[] = [];
  attrs: Record<string, string> = {};
  private readonly on = new Map<string, ((ev?: unknown) => void)[]>();
  private readonly doc: { activeElement: El | null };

  constructor(tag: string, doc: { activeElement: El | null }) {
    this.tagName = tag.toUpperCase();
    this.doc = doc;
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(text: string) {
    this.children = text ? [text] : [];
  }
  append(...nodes: (El | string)[]): void {
    for (const n of nodes) {
      if (typeof n !== 'string') {
        // As a browser: it leaves where it was, and moved to another document it loses the focus there.
        const from = n.home;
        if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n);
        n.parent = this;
        if (from !== n.home && n.contains(from.activeElement)) from.activeElement = null;
      }
      this.children.push(n);
    }
  }
  /** The document it is in: that of the topmost element above it. */
  get home(): { activeElement: El | null } {
    let at: El = this;
    while (at.parent) at = at.parent;
    return at.doc;
  }
  replaceChildren(...nodes: (El | string)[]): void {
    for (const c of this.children) if (typeof c !== 'string' && c.parent === this) c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name]! : null;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  toggleAttribute(): void {}
  /** How often it was asked into view. */
  scrolled = 0;
  scrollIntoView(): void {
    this.scrolled++;
  }
  setPointerCapture(id: number): void {
    this.captured = id;
  }
  addEventListener(type: string, fn: (ev?: unknown) => void): void {
    (this.on.get(type) ?? this.on.set(type, []).get(type)!).push(fn);
  }
  fire(type: string, ev?: unknown): void {
    this.on.get(type)?.forEach((fn) => fn(ev));
  }
  /** As a browser: a disabled control is not pressed. */
  click(): void {
    if (this.disabled) return;
    this.fire('click');
    this.onclick?.();
  }
  /** Types `text` into a field: its value, then its `input` event. */
  type_(text: string): void {
    this.value = text;
    this.fire('input');
  }
  /** Shown: neither it nor anything above it is hidden. */
  get shown(): boolean {
    for (let at: El | null = this; at; at = at.parent) if (at.hidden) return false;
    return true;
  }
  /** As a browser: a hidden element takes no focus. */
  focus(): void {
    if (this.shown) this.home.activeElement = this;
  }
  contains(other: unknown): boolean {
    for (let at = other as El | null; at; at = at.parent) if (at === this) return true;
    return false;
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  /**
   * The nearest of itself and its ancestors that is a field, or a dialog, menu or list (what the shell's shortcuts
   * stay out of): all the selectors the shell asks about.
   */
  closest(): El | null {
    for (let at: El | null = this; at; at = at.parent) {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(at.tagName) || 'contenteditable' in at.attrs) return at;
      if (['dialog', 'alertdialog', 'menu', 'listbox', 'combobox'].includes(at.attrs.role ?? '')) return at;
    }
    return null;
  }
  /** Every element below, in document order. */
  all(): El[] {
    return this.children.flatMap((c) => (typeof c === 'string' ? [] : [c, ...c.all()]));
  }
  byClass(name: string): El[] {
    return this.all().filter((e) => e.className.split(' ').includes(name));
  }
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Ask {
  id: string;
  order: number;
  /** `recado`: a message, not a question. */
  kind?: string;
  q: string;
  why: string;
  options: string[];
  rec: number | null;
  conf: string | null;
  /** Only on a question the server lets the viewer answer. */
  sha256?: string;
}
const ask = (n: number, more: Partial<Ask> = {}): Ask => ({ id: `q${n}`, order: n, q: `Question ${n}?`, why: `Because of ${n}.`, options: [`No ${n}`, `Yes ${n}`], rec: 1, conf: 'provavel', ...more });

interface Shell {
  body: El;
  doc: { activeElement: El | null };
  frame: El;
  /** What `api/frame/session` answers: a test changes it to say what the server would say next. */
  session: Record<string, unknown>;
  /** Every request the shell made: its method and its path below `api/frame/`. */
  fetched: { method: string; path: string }[];
  /** The bodies of the answers the shell POSTed, as sent. */
  answers: Any[];
  toPage: Any[];
  /** A message from the page. */
  fromPage(m: Record<string, unknown>): void;
  /** What the shell sent to the outer Shell (when it has one). */
  toOuter: Any[];
  /** A message from the outer Shell. */
  fromOuter(m: Record<string, unknown>): void;
  /** The `dev` of the last report sent to the outer Shell (`undefined`: the report names no panel). */
  reportedDev(): { open: boolean; window?: string; waiting?: number } | undefined;
  button(): El | undefined;
  panel(): El | undefined;
  /** The document element: what the shell sets on it (the room the panel takes). */
  root: El;
  /** The window gets this wide. */
  resize(width: number): void;
  /** A key pressed with the focus where it is. */
  key(ev: Record<string, unknown>): void;
  /** An event of the stream. */
  event(m: Record<string, unknown>): void;
  /** Ready answers waiting to be sent; and the four seconds go by for every one. */
  waits(): number;
  elapse(): void;
  /** The page is left; its browser tab is hidden; the pointer is pressed somewhere. */
  leave(): void;
  hide(): void;
  show(): void;
  pointer(): void;
  /** The browser windows it opened. */
  popups: Popup[];
  /** Waits until `done` holds. */
  until(done: () => boolean, what: string): Promise<void>;
}

type Route = (url: URL) => Response | Promise<Response>;

/** How long a ready answer waits before it is sent (shell.ts, DEV_WAIT_MS): held by the harness, which lets it go by. */
const WAIT = 4000;
const OUTER = 'http://127.0.0.1:5000';

interface ShellOptions {
  /** The comment views' bundle (comments.js); none: it did not load. */
  views?: Views;
  dev?: { duvidas: boolean };
  /** The viewer may comment (`session.comments.available`), and the capabilities the page declares. */
  comments?: boolean;
  grants?: string[];
  /** Answers `POST cap`, given the body sent. */
  cap?: (body: Any) => unknown;
  snapshot?: boolean;
  duvidas?: Route;
  /** Answers `GET dev/andamento`. */
  andamento?: () => Response | Promise<Response>;
  /** Answers `GET dev/plano`. */
  plano?: () => Response | Promise<Response>;
  /** Answers `GET dev/notes`. */
  notes?: () => Response | Promise<Response>;
  /** Answers `POST dev/notes`, given the body sent. */
  note?: (body: Any, key: string) => Response | Promise<Response>;
  /** Answers `POST upload`, given the picture sent. */
  upload?: (file: Blob, url: URL) => Response | Promise<Response>;
  /** Answers `POST dev/duvidas/answer`, given the body sent. */
  answer?: (body: Any) => Response | Promise<Response>;
  /** Inside an outer Shell (on this computer) that says hello with these `draws`; `null`: it never says hello. */
  outer?: { draws: string[] | null };
  /** The window's width (1280). */
  width?: number;
  /** What this device kept (`localStorage`), read and written; `null`: storage is blocked. */
  kept?: Map<string, string> | null;
  /** The browser opens no window: it answers null, or throws. */
  noWindows?: 'null' | 'throws';
}

/** A browser window the shell opened: its document, what was asked of it, and the person's part. */
interface Popup {
  /** What `window.open` was given. */
  asked: unknown[];
  doc: { activeElement: El | null; title: string };
  head: El;
  root: El;
  body: El;
  win: Any;
  /** How often it was brought to the front. */
  focused: number;
  panel(): El | undefined;
  key(ev: Record<string, unknown>): void;
  resize(width: number): void;
  hide(): void;
  /** The person closes it. */
  close(): void;
}
function popupOf(asked: unknown[]): Popup {
  const doc: Any = { activeElement: null, title: '', visibilityState: 'visible' };
  const on = { win: new Map<string, ((ev: unknown) => void)[]>(), doc: new Map<string, ((ev: unknown) => void)[]>() };
  const listen = (map: Map<string, ((ev: unknown) => void)[]>) => (type: string, fn: (ev: unknown) => void) => void (map.get(type) ?? map.set(type, []).get(type)!).push(fn);
  const [head, body, root] = ['head', 'body', 'html'].map((tag) => new El(tag, doc)) as [El, El, El];
  Object.assign(doc, { head, body, documentElement: root, createElement: (tag: string) => new El(tag, doc), addEventListener: listen(on.doc) });
  const popup: Popup = {
    asked,
    doc,
    head,
    root,
    body,
    focused: 0,
    win: {
      document: doc,
      name: asked[1],
      closed: false,
      innerWidth: 1280,
      addEventListener: listen(on.win),
      focus: () => void popup.focused++,
      close: () => popup.close(),
    },
    panel: () => body.all().find((e) => e.id === 'devPanel'),
    key: (ev) => on.doc.get('keydown')?.forEach((fn) => fn({ altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, isComposing: false, keyCode: 0, code: '', repeat: false, target: doc.activeElement, preventDefault: () => undefined, ...ev })),
    resize: (width) => {
      popup.win.innerWidth = width;
      on.win.get('resize')?.forEach((fn) => fn({}));
    },
    hide: () => {
      doc.visibilityState = 'hidden';
      on.doc.get('visibilitychange')?.forEach((fn) => fn({}));
    },
    close: () => {
      if (popup.win.closed) return;
      popup.win.closed = true;
      on.win.get('pagehide')?.forEach((fn) => fn({}));
    },
  };
  return popup;
}

/** The inner shell in a vm, its session carrying `dev` as given; `duvidas` answers `dev/duvidas`. */
async function innerShell(opts: ShellOptions = {}): Promise<Shell> {
  const doc: { activeElement: El | null; hasFocus(): boolean } = { activeElement: null, hasFocus: () => true };
  const fetched: { method: string; path: string }[] = [];
  const toPage: Any[] = [];
  const toOuter: Any[] = [];
  const answers: Any[] = [];
  const parentWin = { postMessage: (m: unknown, origin: string) => void (origin === OUTER && toOuter.push(JSON.parse(JSON.stringify(m)))) };
  const winListeners = new Map<string, ((event: unknown) => void)[]>();
  const docListeners = new Map<string, ((event: unknown) => void)[]>();
  const pageWin = { postMessage: (m: unknown, origin: string) => void (origin === CONTENT && toPage.push(JSON.parse(JSON.stringify(m)))) };
  const byId = new Map<string, El>();
  const made: El[] = [];
  const body = new El('body', doc);
  const root = new El('html', doc);
  const kept = opts.kept === undefined ? new Map<string, string>() : opts.kept;
  const sockets: Any[] = [];
  const waits = new Map<unknown, () => void>();
  const popups: Popup[] = [];
  const location = new URL(`${HERE}/f/art_x/${opts.outer ? `?open_artifacts_shell=${encodeURIComponent(OUTER)}` : ''}`);
  const own: Record<string | symbol, unknown> = {

    readyState: 'complete',
    visibilityState: 'visible',
    title: '',
    fullscreenElement: null,
    documentElement: root,
    body,
    addEventListener: (type: string, fn: (event: unknown) => void) => void (docListeners.get(type) ?? docListeners.set(type, []).get(type)!).push(fn),
    hasFocus: () => true,
    // The elements of shell.html (stage, problem, toast…), made when first asked for.
    getElementById: (id: string) => body.all().find((e) => e.id === id) ?? byId.get(id) ?? byId.set(id, Object.assign(new El('div', doc), { id })).get(id),
    createElement: (tag: string) => {
      const el = new El(tag, doc);
      if (tag === 'iframe') el.contentWindow = pageWin;
      made.push(el);
      return el;
    },
    createElementNS: (_: string, tag: string) => new El(tag, doc),
    querySelector: () => null,
    querySelectorAll: (what: string) => (what === 'link[rel="stylesheet"]' ? [{ href: `${HERE}/f/art_x/shell.css` }] : []),
  };
  // The document: what is above, the focus as it is now, and a stand-in for anything else.
  const rest = stub('document');
  const document = new Proxy(own, {
    get: (target, key) => (key === 'activeElement' ? doc.activeElement : key === 'hasFocus' ? doc.hasFocus : key in target ? target[key] : rest[key]),
    set: (target, key, value) => ((target[key] = value), true),
    has: () => true,
  });
  const session: Record<string, unknown> = {
    id: 'art_x',
    title: 'Notes',
    key: null,
    ver: 'v1',
    contract: '0.2.92',
    contentOrigin: CONTENT,
    shellOrigin: HERE,
    brokerGen: 3,
    grants: opts.grants ?? [],
    stubs: {},
    configs: {},
    capabilities: {},
    flags: {},
    readyTimeoutS: 60,
    me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' },
    comments: { available: opts.comments ?? false, count: 0 },
    agent: { available: false, name: null },
    ...(opts.dev ? { dev: opts.dev } : {}),
    ...(opts.snapshot ? { snapshot: true } : {}),
  };
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/f\/art_x\/api\/frame\//, '') + url.search;
    fetched.push({ method: init?.method ?? 'GET', path });
    if (path === 'session') return json(session);
    if (path === 'cap' && opts.cap) return json({ result: await opts.cap(JSON.parse(String(init!.body))) });
    if (path === 'dev/duvidas/answer') {
      const body = JSON.parse(String(init?.body ?? 'null'));
      answers.push(body);
      return opts.answer ? opts.answer(body) : json({ error: { code: 'not_found', message: path } }, 404);
    }
    if (path.startsWith('dev/duvidas') && opts.duvidas) return opts.duvidas(url);
    // No work, as the server says it, unless the test has some.
    if (path === 'dev/andamento') return opts.andamento ? opts.andamento() : json({ items: [], total: 0, counts: { voce: 0, fazendo: 0, fila: 0, feito: 0 }, documents: 0, read: null });
    if (path === 'dev/plano' && opts.plano) return opts.plano();
    if (path === 'dev/notes' && init?.method === 'POST' && opts.note) return ((): Response | Promise<Response> => {
      const { key, ...note } = JSON.parse(String(init.body)) as Any;
      assert.match(key, /^[0-9a-z]{32}$/, 'each note is sent under a key');
      return opts.note!(note, key);
    })();
    if (path === 'dev/notes' && opts.notes) return opts.notes();
    if (path.startsWith('upload?') && opts.upload) return opts.upload(init!.body as Blob, url);
    return json({ error: { code: 'not_found', message: path } }, 404);
  };
  class FakeSocket {
    onmessage: ((ev: { data: string }) => void) | null = null;
    onopen: unknown = null;
    onclose: unknown = null;
    constructor() {
      sockets.push(this);
    }
    close(): void {}
    send(): void {}
  }
  const win: Record<string, unknown> = {
    location,
    document,
    history: { replaceState: () => undefined, state: null },
    navigator: { language: 'pt-BR' },
    // As on plain http in a local network, where a browser has no randomUUID.
    crypto: { getRandomValues: (a: Uint8Array) => globalThis.crypto.getRandomValues(a) },
    fetch,
    WebSocket: FakeSocket,
    Element: El,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    addEventListener: (type: string, fn: (event: unknown) => void) => void (winListeners.get(type) ?? winListeners.set(type, []).get(type)!).push(fn),
    removeEventListener: () => undefined,
    setTimeout: (...args: Parameters<typeof setTimeout>) => {
      if (args[1] !== WAIT) return setTimeout(...args).unref();
      const held = { held: true };
      waits.set(held, args[0] as () => void);
      return held;
    },
    clearTimeout: (t: ReturnType<typeof setTimeout>) => void (waits.delete(t) || clearTimeout(t)),
    setInterval: () => 0,
    clearInterval: () => undefined,
    requestAnimationFrame: () => 0,
    performance: { now: () => Date.now() },
    screen: { availWidth: 1920, availHeight: 700 },
    open: (...asked: unknown[]) => {
      if (opts.noWindows === 'throws') throw new Error('refused');
      if (opts.noWindows) return null;
      const popup = popupOf(asked);
      popups.push(popup);
      return popup.win;
    },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Response,
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    queueMicrotask,
    structuredClone,
    getComputedStyle: () => stub('style'),
    innerWidth: opts.width ?? 1280,
    innerHeight: 800,
  };
  Object.defineProperty(win, 'localStorage', {
    get: () => {
      if (!kept) throw new Error('SecurityError');
      return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    },
  });
  if (opts.views) win.__openArtifactsFrameComments = { mount: opts.views.mount };
  win.window = win;
  win.self = win;
  win.top = win;
  win.parent = opts.outer ? parentWin : win;
  const context = vm.createContext(win);
  vm.runInContext(SHELL_SRC, context);

  const until = async (done: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 400; i++) {
      if (done()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  await until(() => made.some((el) => el.tagName === 'IFRAME'), 'the shell to mount the page');
  const frame = made.find((el) => el.tagName === 'IFRAME')!;
  frame.fire('load');
  const fromOuter = (m: Record<string, unknown>): void => winListeners.get('message')?.forEach((fn) => fn({ data: m, source: parentWin, origin: OUTER }));
  if (opts.outer?.draws) fromOuter({ openArtifacts: 'chrome_hello', draws: opts.outer.draws });
  return {
    body,
    doc,
    frame,
    session,
    fetched,
    answers,
    toPage,
    fromPage: (m) => winListeners.get('message')?.forEach((fn) => fn({ data: m, source: pageWin, origin: CONTENT })),
    toOuter,
    fromOuter,
    root,
    resize: (width) => {
      win.innerWidth = width;
      winListeners.get('resize')?.forEach((fn) => fn({}));
    },
    reportedDev: () => toOuter.filter((m) => m.openArtifacts === 'chrome_report').at(-1)?.report?.dev,
    button: () => body.all().find((e) => e.id === 'devOpen'),
    panel: () => body.all().find((e) => e.id === 'devPanel'),
    key: (ev) =>
      docListeners.get('keydown')?.forEach((fn) =>
        fn({ altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, isComposing: false, keyCode: 0, code: '', repeat: false, target: doc.activeElement, preventDefault: () => undefined, ...ev }),
      ),
    waits: () => waits.size,
    elapse: () => {
      const due = [...waits.values()];
      waits.clear();
      for (const fn of due) fn();
    },
    hide: () => {
      own.visibilityState = 'hidden';
      docListeners.get('visibilitychange')?.forEach((fn) => fn({}));
    },
    show: () => {
      own.visibilityState = 'visible';
      docListeners.get('visibilitychange')?.forEach((fn) => fn({}));
    },
    pointer: () => docListeners.get('pointerdown')?.forEach((fn) => fn({ target: null })),
    leave: () => winListeners.get('pagehide')?.forEach((fn) => fn({})),
    popups,
    event: (m) => sockets.at(-1)?.onmessage?.({ data: JSON.stringify(m) }),
    until,
  };
}

/** Stands in for the comment views (comments-ui/main.tsx): what the shell gave them, and the person's part. */
interface Views {
  mount: (host: El, bridge: Any, options: Any) => Any;
  host: El | null;
  bridge: Any;
  options: Any;
  threads: Any[];
  placed: Any;
  draft: Any;
  text: string;
  active: string | null;
  listOpen: boolean;
  mode: boolean;
  /** The person sends the box's words; whether they were written. */
  send(text: string): Promise<boolean>;
}
function fakeViews(): Views {
  const views: Views = {
    host: null, bridge: null, options: null, threads: [], placed: {}, draft: null, text: '', active: null, listOpen: false, mode: false,
    mount(host, bridge, options) {
      assert.equal(views.host, null, 'mounted once');
      Object.assign(views, { host, bridge, options });
      const set = (draft: Any, active: string | null): void => {
        const was = { draft: views.draft, active: views.active };
        Object.assign(views, { draft, active }, draft ? {} : { text: '' });
        if (was.active !== active) bridge.activeChanged(active);
        if ((was.draft === null) !== (draft === null)) bridge.composingChanged(draft !== null);
      };
      return {
        setThreads: (threads: Any[]) => void (views.threads = JSON.parse(JSON.stringify(threads))),
        setPlaced: (placed: Any) => void (views.placed = JSON.parse(JSON.stringify(placed))),
        compose: (anchor: Any, at: Any, label: string, detail: string) => set(JSON.parse(JSON.stringify({ anchor, at, label, detail })), null),
        reveal: (id: string) => {
          if (!views.threads.some((t) => t.id === id)) return false;
          bridge.reveal(id);
          set(null, id);
          return true;
        },
        close: () => set(null, null),
        outsidePress: () => undefined,
        setList: (open: boolean) => void (views.listOpen = open),
        setMode: (on: boolean) => void (views.mode = on),
        setPageButton: () => undefined,
        setMovable: () => undefined,
        active: () => views.active,
        open: () => views.draft !== null || views.active !== null,
        draftText: () => (views.draft === null ? null : views.text),
        sent: (id: string) => set(null, id),
      };
    },
    async send(text) {
      views.text = text;
      const { anchor, label, detail } = views.draft;
      try {
        const out = await views.bridge.cap('create', { anchor, text, label, detail });
        await views.bridge.refresh();
        views.draft = null;
        views.text = '';
        views.active = out.threadId;
        views.bridge.activeChanged(out.threadId);
        views.bridge.composingChanged(false);
        return true;
      } catch {
        return false;
      }
    },
  };
  return views;
}

/** Answers `dev/duvidas` from a list, `size` questions a page, as the server does (the cursor is the next start). */
function pagesOf(list: () => Ask[], size: number, documents = (): number => list().length): Route {
  return (url) => {
    const start = Number(url.searchParams.get('cursor') ?? 0);
    const limit = Math.min(size, Number(url.searchParams.get('limit') ?? size));
    const all = list();
    const items = all.slice(start, start + limit);
    return json({ items, total: all.length, documents: documents(), ...(start + limit < all.length ? { next_cursor: String(start + limit) } : {}) });
  };
}

const ESC = { key: 'Escape', keyCode: 27, code: 'Escape' };
const ALT_I = { key: 'i', altKey: true, keyCode: 73, code: 'KeyI' };
const state = (shell: Shell): string => shell.panel()?.byClass('dev-state')[0]?.textContent ?? '';
const asks = (shell: Shell): El[] => shell.panel()?.byClass('dev-ask') ?? [];
const inspectMessages = (shell: Shell): Any[] => shell.toPage.filter((m) => m && m.__open_artifacts_inspect === true);

describe('the inner shell’s Dev button: only for a session that names the panel with documents', () => {
  it('no session.dev (a viewer, a guest, an anonymous visit): no element at all, and no read', async () => {
    const shell = await innerShell({ duvidas: () => json({ items: [ask(1)], total: 1, documents: 1 }) });
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    shell.event({ t: 'hello', ver: 'v1', brokerGen: 3, peers: [], count: 0 });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(shell.button(), undefined);
    assert.equal(shell.panel(), undefined);
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')), [], 'the route is never asked');
  });

  it('session.dev without questions: the button is there all the same, since a note can be written', async () => {
    const shell = await innerShell({ dev: { duvidas: false } });
    assert.equal(shell.button()!.shown, true);
    assert.equal(shell.button()!.textContent, 'Dev');
  });

  it('a snapshot’s view shows nothing of it', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, snapshot: true });
    assert.equal(shell.button(), undefined);
  });

  it('session.dev with documents: the button, and the panel closed; the button says how much waits, and none of it is in the document', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50) });
    const button = shell.button()!;
    assert.ok(button, 'the button is there');
    assert.equal(button.tagName, 'BUTTON');
    await shell.until(() => button.textContent === 'Dev 1', 'the number');
    assert.equal(button.getAttribute('aria-label'), 'Dev: abrir o painel, 1 esperando você');
    assert.equal(button.shown, true);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.getAttribute('aria-controls'), 'devPanel');
    assert.equal(shell.panel()!.shown, false);
    assert.equal(asks(shell).length, 0);
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')).map((f) => [f.method, f.path]), [['GET', 'dev/duvidas?limit=1'], ['GET', 'dev/andamento']], 'one question asked for, for how many there are');
  });
});

describe('the Dev panel: opening, the list, keyboard and focus', () => {
  it('opens with the focus on the panel, reads every page in order with GETs only, and lists question, reason, options and the recommended one', async () => {
    const list = [ask(1), ask(2, { why: '', options: [], rec: null, conf: null }), ask(3, { rec: 0, conf: 'certo' }), ask(4), ask(5, { q: '<b>not markup</b>' })];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => list, 2) });
    const before = shell.fetched.length;
    shell.button()!.click();
    const panel = shell.panel()!;
    assert.equal(panel.shown, true);
    assert.equal(shell.doc.activeElement, panel, 'the focus went to the panel');
    assert.equal(panel.tabIndex, -1);
    assert.equal(panel.getAttribute('aria-labelledby'), 'devTitle');
    assert.equal(shell.button()!.getAttribute('aria-expanded'), 'true');
    assert.equal(state(shell), 'Carregando…', 'loading is said first');
    assert.equal(panel.byClass('dev-note')[0]!.textContent, '', 'where to answer is said with the questions');

    await shell.until(() => asks(shell).length === 5, 'the five questions');
    assert.equal(state(shell), '5 perguntas abertas');
    assert.match(panel.byClass('dev-note')[0]!.textContent, /Responda no painel da página\./, 'none of these can be answered here');
    assert.deepEqual(asks(shell).map((a) => a.all().find((e) => e.tagName === 'H3')!.textContent), ['Question 1?', 'Question 2?', 'Question 3?', 'Question 4?', '<b>not markup</b>']);
    // The first: its reason, its options in order, and which one is recommended.
    const first = asks(shell)[0]!;
    assert.match(first.byClass('dev-why')[0]!.textContent, /Because of 1\./);
    const options = first.byClass('dev-opts')[0]!.children as El[];
    assert.deepEqual(options.map((o) => o.textContent), ['No 1', 'Yes 1 recomendo'], 'recommended is a word beside the answer');
    assert.deepEqual(options.map((o) => o.className), ['', 'rec']);
    assert.match(first.byClass('dev-conf')[0]!.textContent, /Acho provável/);
    // The second has no reason, no options, no confidence: none is drawn.
    assert.equal(asks(shell)[1]!.byClass('dev-why').length, 0);
    assert.equal(asks(shell)[1]!.byClass('dev-opts').length, 0);
    assert.equal(asks(shell)[1]!.byClass('dev-conf').length, 0);
    // The third recommends its first option.
    assert.deepEqual((asks(shell)[2]!.byClass('dev-opts')[0]!.children as El[]).map((o) => o.className), ['rec', '']);
    // Read only: nothing in the list can be pressed but what shows a reason.
    assert.deepEqual(panel.byClass('dev-list')[0]!.all().filter((e) => (e.tagName === 'BUTTON' && e.className !== 'dev-toggle') || e.tagName === 'TEXTAREA' || e.tagName === 'INPUT'), []);

    const made = shell.fetched.slice(before);
    assert.deepEqual(made.map((f) => f.method), ['GET', 'GET', 'GET', 'GET', 'GET'], 'opening only reads');
    assert.deepEqual(made.map((f) => f.path), ['dev/andamento', 'dev/duvidas?limit=50', 'dev/notes', 'dev/duvidas?limit=50&cursor=2', 'dev/duvidas?limit=50&cursor=4']);
  });

  it('a confidence word it does not know says nothing, a property name of every object included', async () => {
    const words = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', 'talvez'];
    const list = [...words.map((conf, i) => ask(i + 1, { conf })), ask(7, { conf: 'chute' })];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => list, 50) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 7, 'the seven questions');
    for (const [i, word] of words.entries()) assert.equal(asks(shell)[i]!.byClass('dev-conf').length, 0, word);
    assert.equal(asks(shell)[6]!.byClass('dev-conf')[0]!.textContent, 'Certeza do agente: É um chute');
    assert.doesNotMatch(shell.panel()!.textContent, /function|native code|object Object/);
  });

  it('Esc in the panel closes it and gives the focus back to the button; the Close button does the same', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => asks(shell).length === 1, 'the list');
    assert.equal(button.shown, false, 'the panel covers the button: it is out of the way while open');

    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(button.shown, true);
    assert.equal(shell.doc.activeElement, button, 'Esc gave the focus back to the button');
    assert.equal(button.getAttribute('aria-expanded'), 'false');

    button.click();
    assert.equal(shell.doc.activeElement, shell.panel());
    const close = shell.panel()!.all().find((e) => e.id === 'devClose')!;
    assert.equal(close.getAttribute('aria-label'), 'Fechar o painel Dev');
    close.focus();
    close.click();
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.doc.activeElement, button);

    // Esc from a control inside the panel closes it too.
    button.click();
    shell.panel()!.all().find((e) => e.id === 'devClose')!.focus();
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.doc.activeElement, button);
  });

  it('leaves inspect mode alone: Alt+I works with the focus in the panel, and Esc there closes the panel, not inspect', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50) });
    // Without the panel, as before: Alt+I turns inspect mode on, Esc in the shell turns it off.
    shell.key(ALT_I);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: true, grid: false });
    shell.key(ESC);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: false, grid: false });

    shell.button()!.click();
    shell.key(ALT_I);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: true, grid: false }, 'Alt+I with the focus in the panel');
    const said = inspectMessages(shell).length;
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false, 'Esc closed the panel');
    assert.equal(inspectMessages(shell).length, said, 'and inspect mode stayed on');
    // The next Esc, with the focus back on the button (outside the panel), is the shell's as before: inspect goes off.
    shell.key(ESC);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: false, grid: false });
    // Esc with the panel open but the focus elsewhere in the shell is not the panel's.
    shell.button()!.click();
    shell.doc.activeElement = null;
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, true);
  });
});

describe('the Dev panel: none, failed, refused, and changes', () => {
  it('says so when no question is open', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50, () => 3) });
    shell.button()!.click();
    await shell.until(() => state(shell) !== 'Carregando…', 'the answer');
    assert.equal(state(shell), 'Nenhuma pergunta agora.');
    assert.equal(shell.panel()!.byClass('dev-note')[0]!.textContent, '', 'nothing to answer: the owner is not sent elsewhere');
    assert.equal(asks(shell).length, 0);
  });

  it('says so when the read fails, and reads again on “Tentar de novo”', async () => {
    let fail = true;
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (fail ? json({ error: { code: 'upstream_error', message: 'down' } }, 500) : pagesOf(() => [ask(1)], 50)(url)) });
    shell.button()!.click();
    await shell.until(() => state(shell) !== 'Carregando…', 'the failure');
    assert.equal(state(shell), 'Não foi possível carregar as perguntas.');
    assert.equal(shell.panel()!.byClass('dev-state')[0]!.getAttribute('role'), 'status');
    const retry = shell.panel()!.byClass('dev-body')[0]!.all().find((e) => e.tagName === 'BUTTON')!;
    assert.equal(retry.textContent, 'Tentar de novo');
    fail = false;
    retry.focus();
    retry.click();
    assert.equal(shell.doc.activeElement, shell.panel(), 'the focus is kept in the panel when the button that had it goes');
    await shell.until(() => asks(shell).length === 1, 'the list after the retry');
    assert.equal(state(shell), '1 pergunta aberta');
  });

  it('a refusal (403) takes the panel and the button away', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: () => json({ error: { code: 'forbidden', message: 'no' } }, 403) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(button.shown, false);
    assert.doesNotMatch(shell.panel()!.textContent, /Question/);
  });

  it('a refusal with the list on screen and the focus in the panel: the list is gone from the document, the focus is on the page', async () => {
    let refuse = false;
    const ok = pagesOf(() => [ask(1), ask(2)], 50);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : ok(url)) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    assert.equal(shell.doc.activeElement, shell.panel());
    // The artifact stopped being its owner's alone: the next read, on a change of the collection, is refused.
    refuse = true;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(button.shown, false);
    assert.equal(shell.panel()!.byClass('dev-body')[0]!.children.length, 0, 'nothing it showed is left, hidden or not');
    assert.doesNotMatch(shell.panel()!.textContent, /Question|Because of/);
    assert.equal(shell.doc.activeElement, shell.frame, 'the focus left the hidden panel for the page');
  });

  it('a refusal with the focus elsewhere leaves the focus where it is', async () => {
    let refuse = false;
    const ok = pagesOf(() => [ask(1)], 50);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : ok(url)) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 1, 'the list');
    shell.frame.focus();
    const other = shell.body.all().find((e) => e.id !== 'devOpen' && e.id !== 'devPanel' && !shell.panel()!.contains(e) && e !== shell.frame);
    other?.focus();
    const at = shell.doc.activeElement;
    refuse = true;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(shell.doc.activeElement, at);
    assert.equal(shell.panel()!.byClass('dev-body')[0]!.children.length, 0);
  });

  it('questions that change between two pages (409): the list is read again from the top, whole and once', async () => {
    // The server's list, and the revision its cursors are cut from.
    let list = Array.from({ length: 60 }, (_, i) => ask(i + 1));
    let rev = 1;
    const route: Route = (url) => {
      const cursor = url.searchParams.get('cursor');
      const [at, from] = cursor ? cursor.split('@').map(Number) : [0, rev];
      if (from !== rev) return json({ error: { code: 'stale_cursor', message: 'changed' } }, 409);
      const limit = Number(url.searchParams.get('limit'));
      const items = list.slice(at, at! + limit);
      // Between the first page and the second, the agent moves the last question to the top.
      if (!cursor && rev === 1) {
        list = [list.at(-1)!, ...list.slice(0, -1)];
        rev = 2;
      }
      return json({ items, total: list.length, documents: list.length, ...(at! + limit < list.length ? { next_cursor: `${at! + limit}@${from}` } : {}) });
    };
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (url.searchParams.get('limit') === '1' ? json({ items: [], total: 60, documents: 60 }) : route(url)) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 60, 'the whole list');
    const shown = asks(shell).map((row) => row.all().find((e) => e.tagName === 'H3')!.textContent);
    assert.equal(shown[0], 'Question 60?', 'the list as it is now');
    assert.equal(new Set(shown).size, 60, 'no question twice, none passed over');
    assert.deepEqual(
      shell.fetched.filter((f) => f.path.startsWith('dev/duvidas?limit=50')).map((f) => f.path),
      ['dev/duvidas?limit=50', 'dev/duvidas?limit=50&cursor=50%401', 'dev/duvidas?limit=50', 'dev/duvidas?limit=50&cursor=50%402'],
    );
  });

  it('questions that keep changing between pages: after a few tries from the top, the list says it could not be read', async () => {
    let rev = 0;
    const route: Route = (url) => {
      if (url.searchParams.get('cursor')) return json({ error: { code: 'stale_cursor', message: 'changed' } }, 409);
      if (url.searchParams.get('limit') === '1') return json({ items: [ask(1)], total: 2, documents: 2 });
      rev++;
      return json({ items: [ask(rev)], total: 2, documents: 2, next_cursor: `1@${rev}` });
    };
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: route });
    shell.button()!.click();
    await shell.until(() => state(shell) === 'Não foi possível carregar as perguntas.', 'the failure');
    assert.equal(rev, 4, 'the first read and three more from the top, then it stops');
    assert.equal(asks(shell).length, 0);
  });

  it('a session that stops naming the panel takes the open panel and the button away, and reads no more', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1), ask(2)], 50) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    // The artifact stopped declaring `dev`, or is no longer its owner's alone: the next session says nothing of it.
    delete shell.session.dev;
    shell.event({ t: 'rewired', brokerGen: 4, caps: [], reason: 'files' });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(button.shown, false, 'the button went with it');
    const reads = (): number => shell.fetched.filter((f) => f.path.startsWith('dev/')).length;
    const before = reads();
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(reads(), before, 'a later change of the collection asks the server nothing');
  });

  it('taken away and given back while closed, the button counts anew; an answer on its way from before is not taken', async () => {
    let list = [ask(1), ask(2), ask(3)];
    let hold = false;
    const held: (() => void)[] = [];
    const shell = await innerShell({
      dev: { duvidas: true },
      duvidas: (url) => {
        const answer = pagesOf(() => list, 50)(url);
        return hold ? new Promise((resolve) => held.push(() => resolve(answer))) : answer;
      },
    });
    const button = shell.button()!;
    await shell.until(() => button.textContent === 'Dev 3', 'the number');
    // A read is on its way when the panel is taken away.
    hold = true;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => held.length === 1, 'the read');
    const given = shell.session.dev;
    delete shell.session.dev;
    shell.event({ t: 'rewired', brokerGen: 4, caps: [], reason: 'files' });
    await shell.until(() => !button.shown, 'the button to go');
    assert.equal(button.textContent, 'Dev', 'no number is left');
    hold = false;
    list = [ask(1)];
    shell.session.dev = given;
    shell.event({ t: 'rewired', brokerGen: 5, caps: [], reason: 'files' });
    await shell.until(() => button.shown && button.textContent === 'Dev 1', 'the number as it is now');
    held[0]!();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(button.textContent, 'Dev 1');
  });

  it('reads the open list again when a question changes, and only then', async () => {
    let list = [ask(1), ask(2)];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => list, 50) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    const reads = (): number => shell.fetched.filter((f) => f.path.startsWith('dev/duvidas')).length;
    const before = reads();
    // Another collection's change is not the panel's.
    shell.event({ t: 'db', paths: ['andamento/a1', 'conferencia/x'] });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(reads(), before);
    // The second question was answered in the page's panel.
    list = [ask(1)];
    shell.event({ t: 'db', paths: ['duvidas/q2'] });
    await shell.until(() => asks(shell).length === 1, 'the shorter list');
    assert.equal(state(shell), '1 pergunta aberta');
    assert.deepEqual(shell.fetched.filter((f) => f.method !== 'GET'), [], 'the shell wrote nothing at any point');
  });

  it('while closed, a change in the questions is counted again on the button, and a refusal takes the button away', async () => {
    let refuse = false;
    let list: Ask[] = [ask(1), ask(2)];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : pagesOf(() => list, 50)(url)) });
    const button = shell.button()!;
    await shell.until(() => button.textContent === 'Dev 2', 'the number');
    list = [];
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => button.textContent === 'Dev', 'no number, never a 0');
    assert.equal(button.getAttribute('aria-label'), 'Dev: abrir o painel');
    assert.equal(button.shown, true, 'the last question is gone: the button stays, for the notes');
    assert.deepEqual(new Set(shell.fetched.filter((f) => f.path.startsWith('dev/duvidas')).map((f) => f.path)), new Set(['dev/duvidas?limit=1']), 'one question asked for, none shown');
    refuse = true;
    shell.event({ t: 'db', paths: [] });
    await shell.until(() => !button.shown, 'the button to go');
  });
});

describe('the Dev button in the outer Shell’s bar', () => {
  const BAR = ['saved', 'actions', 'formats', 'shareNotice', 'peers', 'dev'];
  const reports = (shell: Shell): Any[] => shell.toOuter.filter((m) => m.openArtifacts === 'chrome_report');
  const refocusAsks = (shell: Shell): number => shell.toOuter.filter((m) => m.openArtifacts === 'dev_refocus').length;

  it('a Shell that draws `dev`: this shell shows no button of its own, and reports the panel closed', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50), outer: { draws: BAR } });
    await shell.until(() => shell.reportedDev() !== undefined, 'the report with the panel');
    await shell.until(() => shell.reportedDev()!.waiting === 1, 'how much waits');
    assert.deepEqual(shell.reportedDev(), { open: false, waiting: 1 });
    assert.equal(shell.button()!.shown, false, 'the corner button is not shown: the bar has it');
    assert.equal(shell.panel()!.shown, false);
    for (const report of reports(shell)) for (const name of Object.keys(report.report.dev ?? {})) assert.ok(['open', 'waiting'].includes(name), 'the report says only whether it is open and how much waits');
  });

  it('opened with a click, the panel has no focus ring until a key is pressed', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50), outer: { draws: BAR } });
    await shell.until(() => shell.reportedDev() !== undefined, 'the report with the panel');
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true, pointer: true });
    const panel = shell.panel()!;
    assert.equal(shell.doc.activeElement, panel);
    assert.equal(panel.dataset.pointer, '');
    shell.key({ key: 'Tab' });
    assert.equal(panel.dataset.pointer, undefined);
  });

  it('`dev` from the bar opens the panel with the focus in it and closes it again; each change is reported', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1), ask(2)], 50), outer: { draws: BAR } });
    await shell.until(() => shell.reportedDev() !== undefined, 'the report with the panel');
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    const panel = shell.panel()!;
    assert.equal(panel.shown, true);
    assert.equal(shell.doc.activeElement, panel, 'the focus went to the panel');
    assert.equal(shell.reportedDev()!.open, true);
    assert.equal(shell.button()!.shown, false);
    await shell.until(() => asks(shell).length === 2, 'the list');
    assert.equal(panel.dataset.pointer, undefined, 'from the keyboard: the ring says where the focus is');
    // Open again while open changes nothing.
    const sent = reports(shell).length;
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    assert.equal(reports(shell).length, sent);

    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: false });
    assert.equal(panel.shown, false);
    assert.deepEqual(shell.reportedDev(), { open: false, waiting: 2 });
    assert.equal(shell.button()!.shown, false, 'still the bar’s button, not this shell’s');
    // Without `open`: the other of what it is.
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev' });
    assert.equal(panel.shown, true);
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev' });
    assert.equal(panel.shown, false);
    assert.deepEqual(shell.fetched.filter((f) => f.method !== 'GET'), [], 'opening and closing only read');
  });

  it('Esc in the panel, and its Close button, close it and ask the Shell to take the focus back to its button', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50), outer: { draws: BAR } });
    await shell.until(() => shell.reportedDev() !== undefined, 'the report with the panel');
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    await shell.until(() => asks(shell).length === 1, 'the list');
    assert.equal(refocusAsks(shell), 0);
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.reportedDev()!.open, false);
    assert.equal(refocusAsks(shell), 1, 'the bar’s button is asked to take the focus');
    assert.notEqual(shell.doc.activeElement, shell.button(), 'this shell’s hidden button does not take it');

    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    const close = shell.panel()!.all().find((e) => e.id === 'devClose')!;
    close.focus();
    close.click();
    assert.equal(shell.panel()!.shown, false);
    assert.equal(refocusAsks(shell), 2);
  });

  it('a Shell that does not draw `dev` (an older one): the corner button stays, and works as before', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50), outer: { draws: ['saved', 'actions', 'formats', 'shareNotice', 'peers'] } });
    await shell.until(() => reports(shell).length > 0, 'a report');
    const button = shell.button()!;
    assert.equal(button.shown, true);
    button.click();
    assert.equal(shell.doc.activeElement, shell.panel());
    shell.key(ESC);
    assert.equal(shell.doc.activeElement, button, 'Esc gives the focus back to this shell’s own button');
    assert.equal(refocusAsks(shell), 0);
  });

  it('a Shell that starts drawing `dev` later takes the corner button away; one that stops gives it back', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50), outer: { draws: [] } });
    await shell.until(() => reports(shell).length > 0, 'a report');
    assert.equal(shell.button()!.shown, true);
    shell.fromOuter({ openArtifacts: 'chrome_hello', draws: BAR });
    assert.equal(shell.button()!.shown, false);
    shell.fromOuter({ openArtifacts: 'chrome_hello', draws: [] });
    assert.equal(shell.button()!.shown, true);
  });

  it('no session.dev: the report names no panel, and `dev` from the bar does nothing and asks the server nothing', async () => {
    const shell = await innerShell({ duvidas: pagesOf(() => [ask(1)], 50), outer: { draws: BAR } });
    await shell.until(() => reports(shell).length > 0, 'a report');
    for (const report of reports(shell)) assert.equal('dev' in report.report, false);
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev' });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(shell.panel(), undefined, 'no panel is made');
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')), []);
    // The same for a snapshot's view; a session whose questions are none still has the panel, for the notes.
    const snap = await innerShell({ dev: { duvidas: true }, snapshot: true, outer: { draws: BAR } });
    await snap.until(() => reports(snap).length > 0, 'a report');
    assert.equal(snap.reportedDev(), undefined);
    const empty = await innerShell({ dev: { duvidas: false }, outer: { draws: BAR } });
    await empty.until(() => reports(empty).length > 0, 'a report');
    assert.deepEqual(empty.reportedDev(), { open: false });
  });

  it('a refusal (403) with the panel open from the bar: the panel goes, and the report stops naming it', async () => {
    let refuse = false;
    const ok = pagesOf(() => [ask(1)], 50);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : ok(url)), outer: { draws: BAR } });
    await shell.until(() => shell.reportedDev() !== undefined, 'the report with the panel');
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    await shell.until(() => asks(shell).length === 1, 'the list');
    refuse = true;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(shell.reportedDev(), undefined, 'the bar’s button goes with it');
    assert.equal(refocusAsks(shell), 0, 'no button is left to take the focus');
    assert.equal(shell.doc.activeElement, shell.frame, 'the focus left the hidden panel for the page');
  });
});

describe('the Dev panel: answering a question', () => {
  const SHA = (n: number): string => String(n).repeat(64).slice(0, 64);
  const picks = (row: El): El[] => row.byClass('dev-pick');
  const field = (row: El): El => row.all().find((e) => e.tagName === 'TEXTAREA')!;
  const sendButton = (row: El): El => row.byClass('dev-send')[0]!;
  const said = (row: El): string => row.byClass('dev-said')[0]?.textContent ?? '';
  const posts = (shell: Shell): { method: string; path: string }[] => shell.fetched.filter((f) => f.method !== 'GET');

  /** A shell with the panel open on `list()`, whose answers the server takes (removing the question) unless `answer` says otherwise. */
  async function opened(list: { now: Ask[] }, answer?: ShellOptions['answer'], down = (): boolean => false): Promise<Shell> {
    const pages = pagesOf(() => list.now, 50, () => 5);
    const shell = await innerShell({
      dev: { duvidas: true },
      duvidas: (url) => (down() ? json({ error: { code: 'upstream_error', message: 'down' } }, 500) : pages(url)),
      answer:
        answer ??
        ((body) => {
          list.now = list.now.filter((a) => a.id !== body.id);
          return json({ id: body.id, answeredAt: 1 });
        }),
    });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === list.now.length, 'the list');
    return shell;
  }

  it('a question the server lets the viewer answer has its ready answers as buttons and a field; one it does not is only shown', async () => {
    const list = { now: [ask(1, { sha256: SHA(1) }), ask(2)] };
    const shell = await opened(list);
    const [mine, shownOnly] = asks(shell) as [El, El];
    assert.deepEqual(picks(mine).map((b) => [b.tagName, b.type, b.textContent]), [['BUTTON', 'button', 'No 1'], ['BUTTON', 'button', 'Yes 1 recomendo']]);
    assert.deepEqual((mine.byClass('dev-opts')[0]!.children as El[]).map((o) => o.className), ['', 'rec'], 'the recommended one is still marked');
    assert.equal(field(mine).getAttribute('aria-label'), 'Sua resposta para: Question 1?');
    assert.equal(sendButton(mine).textContent, 'Enviar');
    assert.equal(mine.byClass('dev-said')[0]!.getAttribute('role'), 'alert');
    assert.deepEqual(shownOnly.all().filter((e) => (e.tagName === 'BUTTON' && e.className !== 'dev-toggle') || e.tagName === 'TEXTAREA'), [], 'nothing to press on the other');
    assert.equal(shell.panel()!.byClass('dev-note')[0]!.textContent, '', 'the answers speak for themselves');
    assert.deepEqual(posts(shell), [], 'drawing it wrote nothing');
  });

  it('a ready answer, once its four seconds went by, is written once, with the version that was read; the question then leaves the list', async () => {
    const list = { now: [ask(1, { sha256: SHA(1) }), ask(2, { sha256: SHA(2) })] };
    const shell = await opened(list);
    const row = asks(shell)[0]!;
    const pick = picks(row)[1]!;
    pick.focus();
    pick.click();
    assert.deepEqual(posts(shell), [], 'nothing is sent yet');
    shell.elapse();
    // While it is on its way: nothing of the row can be pressed again, and the focus stays in the panel.
    assert.equal(said(row), 'Gravando…');
    assert.deepEqual([...picks(row), field(row), sendButton(row)].map((c) => c.disabled), [true, true, true, true]);
    assert.equal(shell.doc.activeElement, shell.panel());
    pick.click();
    sendButton(row).click();
    await shell.until(() => asks(shell).length === 1, 'the shorter list');
    assert.deepEqual(shell.answers, [{ id: 'q1', answer: 'Yes 1', if_match: SHA(1) }], 'one request: the option’s text, the question’s id and its sha256, and nothing else');
    assert.deepEqual(posts(shell), [{ method: 'POST', path: 'dev/duvidas/answer' }]);
    assert.equal(state(shell), 'Resposta gravada. 1 pergunta aberta');
    assert.equal(asks(shell)[0]!.all().find((e) => e.tagName === 'H3')!.textContent, 'Question 2?');
    assert.deepEqual(picks(asks(shell)[0]!).map((b) => b.disabled), [false, false], 'the next question can be answered');
    // The write's own db event draws the list again right after: what was said stays.
    const reads = shell.fetched.length;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => shell.fetched.length > reads, 'the list read again');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(state(shell), 'Resposta gravada. 1 pergunta aberta');
  });

  it('the card: what it is, the question, how sure the agent is, then the answers and the field, in the order of the Tab key', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) }), ask(2, { sha256: SHA(2), options: [], conf: 'talvez', why: '' })] });
    const [row, bare] = asks(shell) as [El, El];
    assert.deepEqual((row.children as El[]).map((e) => e.className || e.tagName), ['dev-kind', 'H3', 'dev-about', 'dev-why', 'dev-opts', 'dev-wait', 'dev-answer', 'dev-limit', 'dev-answer-more', 'dev-said']);
    assert.equal(row.byClass('dev-kind')[0]!.textContent, 'Pergunta');
    assert.equal(row.getAttribute('aria-labelledby'), row.all().find((e) => e.tagName === 'H3')!.id);
    assert.deepEqual(row.all().filter((e) => e.shown && (e.tagName === 'BUTTON' || e.tagName === 'TEXTAREA')).map((e) => e.className || e.tagName), ['dev-toggle', 'dev-pick', 'dev-pick', 'TEXTAREA', 'dev-send']);
    const any = field(row) as Any;
    assert.equal(any.placeholder, 'Outra resposta (se quiser)');
    assert.equal(sendButton(row).getAttribute('aria-disabled'), 'true', 'nothing written yet');
    field(row).type_('x');
    assert.equal(sendButton(row).getAttribute('aria-disabled'), 'false');
    // No sure word, no reason, no ready answer: none of them leaves an empty place.
    assert.deepEqual((bare.children as El[]).map((e) => e.className || e.tagName), ['dev-kind', 'H3', 'dev-answer', 'dev-limit', 'dev-answer-more', 'dev-said']);
    assert.equal((field(bare) as Any).placeholder, 'Sua resposta');
  });

  it('the reason is folded behind "Ver explicação", stays open while the list is read again, and is folded once the panel closed', async () => {
    const list = { now: [ask(1, { sha256: SHA(1) }), ask(2, { sha256: SHA(2) })] };
    const shell = await opened(list);
    const toggle = (i: number): El => asks(shell)[i]!.byClass('dev-toggle')[0]!;
    const why = (i: number): El => asks(shell)[i]!.byClass('dev-why')[0]!;
    assert.equal(toggle(0).textContent, 'Ver explicação');
    assert.equal(toggle(0).getAttribute('aria-controls'), why(0).id);
    assert.deepEqual([why(0).hidden, toggle(0).getAttribute('aria-expanded')], [true, 'false']);
    toggle(0).focus();
    toggle(0).click();
    assert.deepEqual([why(0).hidden, toggle(0).getAttribute('aria-expanded'), why(1).hidden], [false, 'true', true]);
    list.now = [...list.now, ask(3)];
    shell.event({ t: 'db', paths: ['duvidas/q3'] });
    await shell.until(() => asks(shell).length === 3, 'the longer list');
    assert.deepEqual([why(0).hidden, toggle(0).getAttribute('aria-expanded'), why(1).hidden], [false, 'true', true]);
    assert.equal(shell.doc.activeElement, toggle(0), 'the focus is on the same button');
    toggle(0).click();
    assert.equal(why(0).hidden, true);
    toggle(0).click();
    shell.key(ESC);
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 3, 'the list again');
    assert.equal(why(0).hidden, true);
  });

  it('the number keys press an answer of the card with the focus, not while typing, nor with another key held', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    const row = asks(shell)[0]!;
    let stopped = 0;
    const press = (target: El, key: string, more: Record<string, unknown> = {}): void => row.fire('keydown', { key, target, preventDefault: () => stopped++, ...more });
    press(field(row), '1');
    press(row, '1', { ctrlKey: true });
    press(row, '1', { repeat: true });
    press(row, '3');
    press(row, '0');
    assert.deepEqual([shell.answers.length, stopped], [0, 0]);
    // A held Enter presses a button once.
    press(picks(row)[0]!, 'Enter', { repeat: true });
    assert.equal(stopped, 1);
    press(row, '2');
    shell.elapse();
    await shell.until(() => asks(shell).length === 0, 'the empty list');
    assert.equal(shell.answers[0].answer, 'Yes 1');
  });

  it('once a question is answered from the keyboard the next card has the focus; the one before, after the last; never taken from elsewhere', async () => {
    const list = { now: [1, 2, 3].map((n) => ask(n, { sha256: SHA(n) })) };
    const shell = await opened(list);
    const answer = async (i: number, then: (row: El) => void = () => undefined): Promise<void> => {
      const row = asks(shell)[i]!;
      const left = list.now.length;
      picks(row)[0]!.focus();
      picks(row)[0]!.click();
      shell.elapse();
      then(row);
      await shell.until(() => list.now.length === left - 1 && asks(shell).length === left - 1, 'the shorter list');
    };
    await answer(1);
    assert.equal(shell.doc.activeElement, asks(shell)[1], 'the third question’s card');
    await answer(1);
    assert.equal(shell.doc.activeElement, asks(shell)[0], 'the first one’s');
    list.now = [1, 2].map((n) => ask(n, { sha256: SHA(n) }));
    shell.event({ t: 'db', paths: ['duvidas/q2'] });
    await shell.until(() => asks(shell).length === 2, 'two questions');
    const close = shell.panel()!.all().find((e) => e.id === 'devClose')!;
    await answer(0, () => close.focus());
    assert.equal(shell.doc.activeElement, close);
  });

  const wait = (row: El): string => row.byClass('dev-wait')[0]!.children.map((c) => (c as El).hidden ? '' : (c as El).textContent).join('|');
  const pressed = (row: El): (string | null)[] => picks(row).map((b) => b.getAttribute('aria-pressed'));
  const cancel = (row: El): El => row.byClass('dev-wait')[0]!.all().find((e) => e.tagName === 'BUTTON')!;
  const tabs = (shell: Shell): El[] => shell.panel()!.all().filter((e) => e.getAttribute('role') === 'tab');
  /** The button that sends the chosen answer now. */
  const again = (row: El): El => row.byClass('dev-wait')[0]!.all().filter((e) => e.tagName === 'BUTTON')[1]!;

  it('a ready answer waits: marked as chosen and said, another one takes its place, and Desfazer takes it back', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    const row = asks(shell)[0]!;
    assert.deepEqual([pressed(row), wait(row)], [['false', 'false'], '||']);
    picks(row)[0]!.focus();
    picks(row)[0]!.click();
    assert.deepEqual([pressed(row), wait(row), shell.waits()], [['true', 'false'], 'Enviando “No 1”…|Desfazer|', 1]);
    assert.equal((row.byClass('dev-wait')[0]!.children[0] as El).getAttribute('role'), 'status');
    assert.equal(shell.doc.activeElement, picks(row)[0], 'the focus stays');
    // Pressed again it changes nothing; the other one starts the wait again.
    picks(row)[0]!.click();
    assert.equal(shell.waits(), 1);
    picks(row)[1]!.click();
    assert.deepEqual([pressed(row), wait(row), shell.waits()], [['false', 'true'], 'Enviando “Yes 1”…|Desfazer|', 1]);
    cancel(row).focus();
    cancel(row).click();
    assert.deepEqual([pressed(row), wait(row), shell.waits()], [['false', 'false'], '||', 0]);
    assert.equal(shell.doc.activeElement, picks(row)[1], 'the focus is back on the answer');
    shell.elapse();
    assert.deepEqual(shell.answers, []);
  });

  it('writing another answer, or sending it, stops the one that waits', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    const row = asks(shell)[0]!;
    picks(row)[0]!.click();
    field(row).type_('Mine');
    assert.deepEqual([shell.waits(), wait(row)], [0, '||']);
    assert.match(said(row), /não foi enviada/);
    picks(row)[0]!.click();
    assert.equal(said(row), '');
    sendButton(row).click();
    assert.equal(shell.waits(), 0);
    await shell.until(() => asks(shell).length === 0, 'the empty list');
    assert.deepEqual(shell.answers.map((a) => a.answer), ['Mine']);
  });

  it('answers chosen one after the other are all sent: the list read again after the first leaves the others waiting', async () => {
    const list = { now: [1, 2, 3].map((n) => ask(n, { sha256: SHA(n) })) };
    const shell = await opened(list);
    picks(asks(shell)[0]!)[0]!.click();
    again(asks(shell)[0]!).click();
    picks(asks(shell)[1]!)[1]!.click();
    picks(asks(shell)[2]!)[0]!.click();
    await shell.until(() => asks(shell).length === 2, 'the first one written');
    assert.deepEqual(asks(shell).map(pressed), [['false', 'true'], ['true', 'false']], 'the choices are still marked');
    assert.deepEqual(asks(shell).map(said), ['', '']);
    assert.match(wait(asks(shell)[0]!), /^Enviando “Yes 2”…\|Desfazer/);
    assert.equal(shell.waits(), 2, 'both still wait, and can be taken back');
    shell.elapse();
    await shell.until(() => asks(shell).length === 0, 'all written');
    assert.deepEqual(shell.answers.map((a) => [a.id, a.answer]), [['q1', 'No 1'], ['q2', 'Yes 2'], ['q3', 'No 3']]);
  });

  it('chosen by keyboard and paused, it runs after the list is drawn again without the focus in its card', async () => {
    const list = { now: [1, 2].map((n) => ask(n, { sha256: SHA(n) })) };
    const shell = await opened(list);
    const row = asks(shell)[1]!;
    shell.key({ key: '1' });
    picks(row)[0]!.focus();
    picks(row)[0]!.click();
    assert.equal(shell.waits(), 0);
    // Drawn again with the focus still there: it still waits for the person to leave.
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => asks(shell)[1] !== row, 'the new list');
    assert.equal(shell.doc.activeElement, picks(asks(shell)[1]!)[0]);
    assert.equal(shell.waits(), 0);
    // The focus went elsewhere without the card hearing it.
    const close = shell.panel()!.all().find((e) => e.id === 'devClose')!;
    close.focus();
    const now = asks(shell)[1]!;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => asks(shell)[1] !== now, 'the list once more');
    assert.equal(shell.waits(), 1);
  });

  it('text typed while another answer is being written, then a ready answer pressed and Enviar: the text stays, and no other goes', async () => {
    const list = { now: [1, 2].map((n) => ask(n, { sha256: SHA(n) })) };
    const held: (() => void)[] = [];
    let hold = true;
    const shell = await opened(list, (body) => {
      const done = (): Response => {
        list.now = list.now.filter((q) => q.id !== body.id);
        return json({ id: body.id, answeredAt: 1 });
      };
      return hold ? new Promise((resolve) => held.push(() => resolve(done()))) : done();
    });
    picks(asks(shell)[0]!)[0]!.click();
    shell.elapse();
    await shell.until(() => held.length === 1, 'the first answer, on its way');
    let row = asks(shell)[1]!;
    field(row).type_('Mine');
    picks(row)[0]!.click();
    sendButton(row).click();
    assert.equal(shell.waits(), 0, 'the ready answer does not go over the text');
    assert.match(said(row), /ainda está sendo gravada/);
    shell.elapse();
    hold = false;
    held[0]!();
    await shell.until(() => asks(shell).length === 1, 'the list after the first');
    await new Promise((r) => setTimeout(r, 300));
    row = asks(shell)[0]!;
    assert.deepEqual([shell.answers.length, field(row).value], [1, 'Mine']);
    sendButton(row).click();
    await shell.until(() => asks(shell).length === 0, 'the text written');
    assert.deepEqual(shell.answers[1], { id: 'q2', answer: 'Mine', if_match: SHA(2) });
  });

  // An answer goes by itself only while its Desfazer is there to press.
  const LEAVES: [string, (shell: Shell, fail: () => void) => void | Promise<void>, (shell: Shell) => void][] = [
    ['the panel closed with Esc', (shell) => shell.key(ESC), (shell) => shell.button()!.click()],
    ['another tab shown', (shell) => tabs(shell)[1]!.click(), (shell) => tabs(shell)[0]!.click()],
    [
      'the list that could not be read again',
      async (shell, fail) => {
        fail();
        shell.event({ t: 'db', paths: ['duvidas/q1'] });
        await shell.until(() => /^Não foi possível carregar/.test(state(shell)), 'the failure');
      },
      (shell) => shell.panel()!.byClass('dev-body')[0]!.all().find((e) => e.tagName === 'BUTTON')!.click(),
    ],
    [
      'the card scrolled away',
      (shell) => {
        cancel(asks(shell)[0]!).rect = { top: -40, bottom: -10 };
        shell.panel()!.byClass('dev-body')[0]!.fire('scroll');
      },
      () => undefined,
    ],
    ['the browser tab hidden', (shell) => shell.hide(), () => undefined],
  ];
  for (const [what, leave, back] of LEAVES) {
    it(`${what}: the ready answer that waited does not go, is still marked, and goes when it is sent on purpose`, async () => {
      let down = false;
      const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] }, undefined, () => down);
      picks(asks(shell)[0]!)[0]!.click();
      assert.equal(shell.waits(), 1);
      await leave(shell, () => (down = true));
      assert.equal(shell.waits(), 0, 'nothing waits any more');
      shell.elapse();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(shell.answers, []);
      down = false;
      back(shell);
      await shell.until(() => asks(shell).length === 1, 'the card');
      const row = asks(shell)[0]!;
      assert.deepEqual(pressed(row), ['true', 'false'], 'the choice is kept');
      assert.match(said(row), /^“No 1” não foi enviada/);
      assert.equal(shell.waits(), 0);
      again(row).click();
      await shell.until(() => shell.answers.length === 1, 'the answer');
      assert.deepEqual(shell.answers[0], { id: 'q1', answer: 'No 1', if_match: SHA(1) });
    });
  }

  it('a ready answer pressed with text in the field: it is said that it goes instead of the text, and Desfazer leaves the text', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    const row = asks(shell)[0]!;
    field(row).type_('Mine');
    picks(row)[0]!.click();
    assert.match(wait(row), /^Enviando “No 1” no lugar do que você escreveu…/);
    cancel(row).click();
    assert.deepEqual([field(row).value, shell.waits(), shell.answers.length], ['Mine', 0, 0]);
  });

  it('the page is left: an answer that waits is not sent', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    picks(asks(shell)[0]!)[0]!.click();
    shell.leave();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(shell.answers, []);
  });

  it('a question that changed, or was answered elsewhere, while its answer waited: nothing is sent, and it is said', async () => {
    const list = { now: [ask(1, { sha256: SHA(1) }), ask(2, { sha256: SHA(2) })] };
    const shell = await opened(list);
    picks(asks(shell)[0]!)[0]!.click();
    list.now = [ask(1, { sha256: SHA(7), q: 'Reworded?' }), ask(2, { sha256: SHA(2) })];
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => /Reworded/.test(shell.panel()!.textContent), 'the new wording');
    assert.match(state(shell), /^Uma pergunta mudou antes de a resposta sair, e nada foi enviado\./);
    assert.deepEqual([shell.waits(), pressed(asks(shell)[0]!)], [0, ['false', 'false']]);
    shell.elapse();
    assert.deepEqual(shell.answers, []);
  });

  it('an answer that fails with the panel closed: the card says so when it opens again, with the choice and another try', async () => {
    let fail = true;
    let answered = (): void => undefined;
    const list = { now: [ask(1, { sha256: SHA(1) })] };
    const shell = await opened(list, () => (fail ? new Promise((resolve) => (answered = () => resolve(json({ error: { code: 'upstream_error', message: 'down' } }, 500)))) : json({ id: 'q1', answeredAt: 1 })));
    picks(asks(shell)[0]!)[0]!.click();
    shell.elapse();
    await shell.until(() => shell.answers.length === 1, 'the answer');
    shell.key(ESC);
    answered();
    await new Promise((r) => setTimeout(r, 20));
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 1, 'the list');
    const row = asks(shell)[0]!;
    assert.equal(said(row), 'Não foi possível gravar a resposta. Tente de novo.');
    assert.deepEqual(pressed(row), ['true', 'false']);
    assert.equal(again(row).textContent, 'Tentar de novo');
    assert.equal(cancel(row).hidden, true, 'nothing is on its way to take back');
    fail = false;
    again(row).click();
    await shell.until(() => shell.answers.length === 2, 'the second try');
    assert.deepEqual(shell.answers[1], shell.answers[0]);
  });

  it('text that could not be written with the panel closed is still in its field, and it is said', async () => {
    let answered = (): void => undefined;
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] }, () => new Promise((resolve) => (answered = () => resolve(json({}, 500)))));
    field(asks(shell)[0]!).type_('Mine');
    sendButton(asks(shell)[0]!).click();
    await shell.until(() => shell.answers.length === 1, 'the answer');
    shell.key(ESC);
    answered();
    await new Promise((r) => setTimeout(r, 20));
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 1, 'the list');
    const row = asks(shell)[0]!;
    assert.deepEqual([field(row).value, said(row), pressed(row)], ['Mine', 'Não foi possível gravar a resposta. Tente de novo.', ['false', 'false']]);
  });

  it('chosen by keyboard, it waits for as long as the focus is in the card; Enviar agora sends it, and leaving the card lets it go', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) }), ask(2, { sha256: SHA(2) })] });
    let row = asks(shell)[0]!;
    row.focus();
    shell.key({ key: '1' });
    row.fire('keydown', { key: '1', target: row, preventDefault: () => undefined });
    assert.deepEqual([pressed(row), shell.waits()], [['true', 'false'], 0]);
    const text = row.byClass('dev-wait')[0]!.children[0] as El;
    assert.equal(text.textContent, '“No 1” será enviada quando você sair deste cartão.');
    // Inside the card the focus moves freely.
    row.fire('focusout', { relatedTarget: cancel(row) });
    cancel(row).focus();
    row.fire('focusin', { target: cancel(row) });
    assert.equal(shell.waits(), 0);
    // Out of it, the time runs; back in, it stops; the words are the same, so they are read out once.
    row.fire('focusout', { relatedTarget: asks(shell)[1] });
    assert.equal(shell.waits(), 1);
    row.fire('focusin', { target: row });
    assert.equal(shell.waits(), 0);
    assert.equal(text.textContent, '“No 1” será enviada quando você sair deste cartão.');
    assert.deepEqual([again(row).textContent, again(row).hidden], ['Enviar agora', false]);
    again(row).click();
    await shell.until(() => asks(shell).length === 1, 'the shorter list');
    assert.deepEqual(shell.answers.map((a) => a.answer), ['No 1']);
    // With the pointer it goes by itself, though the focus is on the answer pressed.
    row = asks(shell)[0]!;
    shell.pointer();
    picks(row)[0]!.focus();
    row.fire('focusin', { target: picks(row)[0] });
    picks(row)[0]!.click();
    assert.equal(shell.waits(), 1);
    assert.equal(again(row).hidden, true);
    // The keyboard comes to the card meanwhile: the time stands still, and it says so and can be sent from there.
    shell.key({ key: 'Tab' });
    row.fire('focusin', { target: cancel(row) });
    assert.equal(shell.waits(), 0);
    assert.equal((row.byClass('dev-wait')[0]!.children[0] as El).textContent, '“No 2” será enviada quando você sair deste cartão.');
    assert.deepEqual([again(row).textContent, again(row).hidden], ['Enviar agora', false]);
  });

  it('the panel taken away while an answer waits: it is not sent', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    picks(asks(shell)[0]!)[0]!.click();
    delete shell.session.dev;
    shell.event({ t: 'rewired', brokerGen: 4, caps: [], reason: 'files' });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(shell.waits(), 0);
    assert.deepEqual(shell.answers, []);
  });

  it('a message: three quick answers and no field, in the same wait; how many there are is said apart from the questions', async () => {
    const list = { now: [ask(1, { kind: 'recado', sha256: SHA(1), q: 'The names became icons', options: ['ignored'], conf: null }), ask(2, { sha256: SHA(2) })] };
    const shell = await opened(list);
    const row = asks(shell)[0]!;
    assert.equal(state(shell), '1 pergunta aberta e 1 recado');
    assert.equal(row.byClass('dev-kind')[0]!.textContent, 'Recado');
    assert.deepEqual(picks(row).map((b) => b.textContent), ['Pode seguir', 'Não', 'Depois']);
    assert.equal(field(row), undefined);
    assert.equal(row.byClass('dev-toggle')[0]!.textContent, 'Ver detalhes');
    picks(row)[0]!.click();
    shell.elapse();
    await shell.until(() => asks(shell).length === 1, 'the shorter list');
    assert.deepEqual(shell.answers, [{ id: 'q1', answer: 'Pode seguir', if_match: SHA(1) }]);
  });

  it('typed text is sent trimmed by Enviar and by Ctrl+Enter; a blank answer is not sent', async () => {
    const list = { now: [ask(1, { sha256: SHA(1), options: [] }), ask(2, { sha256: SHA(2) })] };
    const shell = await opened(list);
    let row = asks(shell)[0]!;
    assert.equal(picks(row).length, 0, 'no ready answers: only the field');
    sendButton(row).click();
    assert.equal(said(row), 'Escreva a resposta antes de enviar.');
    field(row).type_('   ');
    sendButton(row).click();
    assert.deepEqual(shell.answers, [], 'nothing was sent for a blank answer');

    field(row).type_('  Do it the other way.\nThen tell me.  ');
    sendButton(row).click();
    await shell.until(() => asks(shell).length === 1, 'the shorter list');
    assert.deepEqual(shell.answers, [{ id: 'q1', answer: 'Do it the other way.\nThen tell me.', if_match: SHA(1) }]);

    row = asks(shell)[0]!;
    field(row).type_('By keyboard');
    // Enter alone is a new line in the field: it sends nothing.
    field(row).fire('keydown', { key: 'Enter', ctrlKey: false, metaKey: false, isComposing: false, preventDefault: () => undefined });
    assert.equal(shell.answers.length, 1);
    // Nor the Ctrl+Enter that only commits composed text (key code 229).
    field(row).fire('keydown', { key: 'Enter', ctrlKey: true, metaKey: false, isComposing: false, keyCode: 229, preventDefault: () => undefined });
    assert.equal(shell.answers.length, 1);
    field(row).fire('keydown', { key: 'Enter', ctrlKey: true, metaKey: false, isComposing: false, preventDefault: () => undefined });
    await shell.until(() => asks(shell).length === 0, 'the empty list');
    assert.deepEqual(shell.answers[1], { id: 'q2', answer: 'By keyboard', if_match: SHA(2) });
    assert.equal(state(shell), 'Resposta gravada. Nenhuma pergunta agora.');
  });

  it('a question that changed under the answer (409): nothing is said to be written, and the list is read again', async () => {
    const list = { now: [ask(1, { sha256: SHA(1) })] };
    const shell = await opened(list, () => {
      // The agent reworded it meanwhile: the server refuses, and the next read has the new version.
      list.now = [ask(1, { sha256: SHA(7), q: 'Question 1, reworded?' })];
      return json({ error: { code: 'conflict', message: 'changed' } }, 409);
    });
    picks(asks(shell)[0]!)[0]!.click();
    shell.elapse();
    await shell.until(() => /reworded/.test(shell.panel()!.textContent), 'the list read again');
    assert.match(state(shell), /^Uma pergunta mudou antes de a resposta chegar, e nada foi gravado\./);
    assert.doesNotMatch(state(shell), /Resposta gravada/);
    // The next press carries the new version.
    picks(asks(shell)[0]!)[0]!.click();
    shell.elapse();
    await shell.until(() => shell.answers.length === 2, 'the second answer');
    assert.equal(shell.answers[1].if_match, SHA(7));
  });

  it('the server refusing the viewer (403) takes the panel and the button away; a write the artifact does not allow is said in the row', async () => {
    const gone = await opened({ now: [ask(1, { sha256: SHA(1) })] }, () => json({ error: { code: 'forbidden', message: 'no' } }, 403));
    picks(asks(gone)[0]!)[0]!.click();
    gone.elapse();
    await gone.until(() => !gone.panel()!.shown, 'the panel to close');
    assert.equal(gone.button()!.shown, false);
    assert.doesNotMatch(gone.panel()!.textContent, /Question/);

    const kept = await opened({ now: [ask(1, { sha256: SHA(1) })] }, () => json({ error: { code: 'not_granted', message: 'db' } }, 403));
    const row = asks(kept)[0]!;
    picks(row)[0]!.click();
    kept.elapse();
    await kept.until(() => /Você não pode responder por aqui/.test(said(row)), 'the refusal in the row');
    assert.equal(kept.panel()!.shown, true);
    assert.equal(asks(kept).length, 1, 'the question is still there');
  });

  it('a failed write says so in the row, keeps what was typed, and can be tried again', async () => {
    let fail = true;
    const list = { now: [ask(1, { sha256: SHA(1) })] };
    const shell = await opened(list, (body) => {
      if (fail) return json({ error: { code: 'upstream_error', message: 'down' } }, 500);
      list.now = [];
      return json({ id: body.id, answeredAt: 1 });
    });
    const row = asks(shell)[0]!;
    field(row).focus();
    field(row).type_('Keep this');
    sendButton(row).click();
    await shell.until(() => said(row) === 'Não foi possível gravar a resposta. Tente de novo.', 'the failure');
    assert.equal(field(row).value, 'Keep this');
    assert.deepEqual([...picks(row), field(row), sendButton(row)].map((c) => c.disabled), [false, false, false, false]);
    assert.equal(shell.doc.activeElement, field(row), 'the focus is back in the field');
    fail = false;
    sendButton(row).click();
    await shell.until(() => asks(shell).length === 0, 'the empty list');
    assert.equal(shell.answers.length, 2);
  });

  it('what is typed survives the list being read again, with the focus in the same field', async () => {
    const list = { now: [ask(1, { sha256: SHA(1) }), ask(2, { sha256: SHA(2) })] };
    const shell = await opened(list);
    const before = field(asks(shell)[1]!);
    before.focus();
    before.type_('Half an answer');
    // Another question arrives: the list is drawn again.
    list.now = [...list.now, ask(3, { sha256: SHA(3) })];
    shell.event({ t: 'db', paths: ['duvidas/q3'] });
    await shell.until(() => asks(shell).length === 3, 'the longer list');
    const after = field(asks(shell)[1]!);
    assert.notEqual(after, before, 'a new field');
    assert.equal(after.value, 'Half an answer');
    assert.equal(shell.doc.activeElement, after);
    assert.equal(field(asks(shell)[0]!).value, '');
    assert.deepEqual(shell.answers, [], 'and nothing was sent by itself');
  });

  it('Esc with the focus in a field closes the panel as anywhere else in it, and sends nothing', async () => {
    const shell = await opened({ now: [ask(1, { sha256: SHA(1) })] });
    const f = field(asks(shell)[0]!);
    f.focus();
    f.type_('Not sent');
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.doc.activeElement, shell.button());
    assert.deepEqual(shell.answers, []);
  });
});

describe('the Dev panel: its tabs, and the agent’s work (Andamento)', () => {
  interface Card {
    id: string;
    order: number;
    status: string;
    title: string;
    detail: string;
    who: string;
    updatedAt: number | null;
  }
  const card = (status: string, n: number, more: Partial<Card> = {}): Card => ({ id: `${status}${n}`, order: n, status, title: `${status} work ${n}`, detail: '', who: '', updatedAt: null, ...more });
  const countsOf = (items: Card[]): Record<string, number> => Object.fromEntries(['voce', 'fazendo', 'fila', 'feito'].map((status) => [status, items.filter((c) => c.status === status).length]));
  const work = (items: Card[], read: { at: number; by: string } | null = null, total = items.length, counts = countsOf(items)): Response => json({ items, total, counts, documents: items.length, read });
  /** What "Para você" says beside its name. */
  const number = (shell: Shell): string => tabs(shell)[0]!.textContent.replace('Para você', '').trim();
  const tabs = (shell: Shell): El[] => shell.panel()!.all().filter((e) => e.getAttribute('role') === 'tab');
  const groups = (shell: Shell): El[] => shell.panel()!.byClass('dev-group');
  const heads = (shell: Shell): string[] => groups(shell).map((g) => g.all().find((e) => e.tagName === 'H3')!.textContent);
  /** The work is drawn, whatever of it there is. */
  const worked = (shell: Shell): boolean => shell.panel()!.byClass('dev-read').length === 1;
  /** One part of the work, by its name. */
  const part = (shell: Shell, name: string): El => groups(shell).find((g) => g.all().find((e) => e.tagName === 'H3')!.textContent.startsWith(name))!;
  const cards = (group: El): El[] => group.byClass('dev-card');
  const button = (el: El): El => el.all().find((e) => e.tagName === 'BUTTON')!;
  const key = (el: El, name: string): void => el.fire('keydown', { key: name, preventDefault: () => undefined });
  const reads = (shell: Shell): number => shell.fetched.filter((f) => f.path === 'dev/andamento').length;

  /** Open, on two questions, with the reads the closed button made forgotten. */
  async function opened(opts: ShellOptions): Promise<Shell> {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1), ask(2)], 50), ...opts });
    await shell.until(() => ['dev/duvidas?limit=1', 'dev/andamento'].every((path) => shell.fetched.some((f) => f.path === path)), 'the numbers');
    await new Promise((r) => setTimeout(r, 20));
    shell.fetched.length = 0;
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 2, 'the questions');
    await new Promise((r) => setTimeout(r, 20));
    return shell;
  }

  it('four tabs, the first shown: one in the Tab order, the body named after it, and what waits for the owner counted beside the first', async () => {
    const shell = await opened({ andamento: () => work([card('voce', 1), card('fazendo', 1)]) });
    const [voce, , andamento] = tabs(shell) as [El, El, El];
    assert.deepEqual(tabs(shell).map((t) => [t.tagName, t.type, t.textContent, t.getAttribute('aria-selected'), t.tabIndex]), [
      ['BUTTON', 'button', 'Para você 3', 'true', 0],
      ['BUTTON', 'button', 'Comentários', 'false', -1],
      ['BUTTON', 'button', 'Andamento', 'false', -1],
      ['BUTTON', 'button', 'Plano', 'false', -1],
    ]);
    assert.deepEqual(tabs(shell).map((t) => t.getAttribute('aria-label')), ['Para você: 3 esperando', null, null, null]);
    assert.equal(voce.parent?.getAttribute('role'), 'tablist');
    const body = shell.panel()!.byClass('dev-body')[0]!;
    assert.equal(body.getAttribute('role'), 'tabpanel');
    assert.equal(body.getAttribute('aria-labelledby'), voce.id);
    assert.equal(andamento.getAttribute('aria-controls'), body.id);
    assert.equal(reads(shell), 1, 'once');
    assert.deepEqual(heads(shell), ['Esperando você (1)'], 'the work that waits, under the questions, and no other');
    assert.deepEqual(cards(groups(shell)[0]!).map((c) => c.textContent), ['voce work 1']);
  });

  it('Andamento shows the work by status, with who does it and the agent’s last read; it only reads', async () => {
    const items = [
      card('voce', 1, { title: 'Pick a colour', detail: 'Two choices wait.' }),
      card('fazendo', 1, { title: 'Build the list', who: 'agent-a', updatedAt: Date.UTC(2026, 11, 20, 12, 0) }),
      card('fazendo', 2),
      card('feito', 1, { who: 'agent-b' }),
    ];
    const shell = await opened({ andamento: () => work(items, { at: Date.UTC(2026, 11, 21, 9, 30), by: 'agent-a' }) });
    const andamento = tabs(shell)[2]!;
    andamento.click();
    assert.equal(state(shell), 'Carregando…');
    assert.equal(asks(shell).length, 0, 'the questions are not left under the other tab');
    await shell.until(() => worked(shell), 'the four groups');
    assert.equal(andamento.getAttribute('aria-selected'), 'true');
    assert.equal(tabs(shell)[0]!.getAttribute('aria-selected'), 'false');
    assert.deepEqual([tabs(shell)[0]!.tabIndex, andamento.tabIndex], [-1, 0]);
    assert.equal(shell.panel()!.byClass('dev-body')[0]!.getAttribute('aria-labelledby'), andamento.id);
    assert.deepEqual(heads(shell), ['Esperando você (1)', 'Fazendo (2)', 'Feito (1)']);
    assert.match(state(shell), /^4 trabalhos\.$/);
    const read = shell.panel()!.byClass('dev-read')[0]!;
    assert.match(read.textContent, /^agent-a leu \S/);
    assert.match(read.all().find((e) => e.tagName === 'TIME')!.title, /\d{4}/, 'the whole date is there to be asked for');
    assert.equal(state(shell).includes('Mostrando'), false);
    const [mine, doing, done] = groups(shell) as [El, El, El];
    assert.equal(cards(mine)[0]!.all().find((e) => e.tagName === 'H4')!.textContent, 'Pick a colour');
    // Its text is there once it is pressed, and goes when it is pressed again.
    const detail = cards(mine)[0]!.byClass('dev-detail')[0]!;
    assert.equal(detail.textContent, 'Two choices wait.');
    for (const open of [false, true, false]) {
      assert.equal(detail.shown, open);
      assert.equal(button(cards(mine)[0]!).getAttribute('aria-expanded'), String(open));
      button(cards(mine)[0]!).click();
    }
    assert.equal(detail.shown, true);
    assert.equal(cards(mine)[0]!.byClass('dev-meta').length, 0, 'no line for what the agent did not write');
    assert.match(cards(doing)[0]!.byClass('dev-meta')[0]!.textContent, /^agent-a · \S/);
    assert.equal(button(cards(doing)[0]!), undefined, 'nothing to open where the agent wrote no more');
    assert.equal(button(done).getAttribute('aria-expanded'), 'false', 'what is done starts folded');
    assert.equal(cards(done).length, 0);
    assert.equal(shell.panel()!.byClass('dev-note')[0]!.textContent, '');
    // Nothing to press but what opens and closes, and nothing was written.
    assert.deepEqual(shell.panel()!.byClass('dev-body')[0]!.all().filter((e) => (e.tagName === 'BUTTON' && e.className !== 'dev-fold') || e.tagName === 'TEXTAREA'), []);
    assert.deepEqual(shell.fetched.filter((f) => f.method !== 'GET'), []);
    assert.equal(reads(shell), 2, 'for the numbers when it opened, and for the tab');
  });

  it('with room for four columns the work is a board in the order it goes, the empty ones too; without, it stacks again', async () => {
    const shell = await opened({ width: 2000, andamento: () => work([card('voce', 1, { detail: 'Two choices.' }), card('feito', 1)]) });
    tabs(shell)[2]!.click();
    await shell.until(() => worked(shell), 'the work');
    assert.deepEqual(heads(shell), ['Esperando você (1)', 'Feito (1)'], 'stacked, with what has nothing left out');
    button(cards(part(shell, 'Esperando'))[0]!).click();
    const edge = shell.panel()!.all().find((e) => e.id === 'devEdge')!;
    key(edge, 'End');
    assert.deepEqual(heads(shell), ['Na fila (0)', 'Fazendo (0)', 'Esperando você (1)', 'Feito (1)']);
    assert.equal(shell.panel()!.byClass('dev-board').length, 1);
    assert.equal(part(shell, 'Na fila').byClass('dev-none')[0]!.textContent, 'Nada.');
    assert.equal(cards(part(shell, 'Feito')).length, 1, 'what is done is not folded there');
    assert.equal(cards(part(shell, 'Esperando'))[0]!.byClass('dev-detail')[0]!.shown, true, 'a text that was open stays open');
    const before = reads(shell);
    key(edge, 'Home');
    assert.deepEqual(heads(shell), ['Esperando você (1)', 'Feito (1)']);
    assert.equal(shell.panel()!.byClass('dev-board').length, 0);
    assert.equal(reads(shell), before, 'nothing is read again for it');
  });

  it('a group shows five cards and "Ver mais" shows the rest, kept while the work is read again', async () => {
    let done = Array.from({ length: 8 }, (_, i) => card('feito', i + 1, { updatedAt: i + 1 }));
    const shell = await opened({ andamento: () => work([card('voce', 1), ...done]) });
    tabs(shell)[2]!.click();
    await shell.until(() => worked(shell), 'the groups');
    const feito = (): El => part(shell, 'Feito');
    button(feito()).click();
    assert.deepEqual(cards(feito()).map((c) => c.all().find((e) => e.tagName === 'H4')!.textContent), [8, 7, 6, 5, 4].map((n) => `feito work ${n}`), 'the last ones done');
    assert.equal(heads(shell)[1], 'Feito (8)', 'the count is of all of them');
    const more = feito().byClass('dev-more')[0]!;
    assert.equal(more.textContent, 'Ver mais (3)');
    assert.equal(groups(shell)[0]!.byClass('dev-more').length, 0, 'none where all are shown');
    more.focus();
    more.click();
    assert.equal(cards(feito()).length, 8);
    assert.equal(feito().byClass('dev-more').length, 0);
    assert.equal(shell.doc.activeElement, shell.panel(), 'the focus is not left on the button that went');
    assert.equal(reads(shell), 2, 'opening a group reads nothing again');
    // The agent adds one: the list is read again and the group stays whole.
    done = [...done, card('feito', 9, { updatedAt: 9 })];
    shell.event({ t: 'db', paths: ['andamento/feito9'] });
    await shell.until(() => cards(feito()).length === 9, 'the ninth card');
    assert.equal(reads(shell), 3);
    assert.equal(heads(shell)[1], 'Feito (9)');
  });

  it('a change to the work is shown under the questions without touching them, and while closed only the button counts it', async () => {
    let items = [card('fila', 1)];
    const shell = await opened({ andamento: () => work(items) });
    const lists = (): number => shell.fetched.filter((f) => f.path.startsWith('dev/duvidas')).length;
    const waits = (): El => shell.panel()!.byClass('dev-waits')[0]!;
    assert.deepEqual([reads(shell), lists()], [1, 1]);
    assert.equal(waits().hidden, true, 'nothing waits: no empty heading');
    // The last read is not shown on "Para você".
    shell.event({ t: 'db', paths: ['meta/leitura'] });
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(reads(shell), 1);
    const row = asks(shell)[0];
    items = [card('fila', 1), card('voce', 1, { title: 'Pick a colour' })];
    shell.event({ t: 'db', paths: ['andamento/voce1'] });
    await shell.until(() => number(shell) === '3', 'the new number');
    assert.deepEqual([reads(shell), lists()], [2, 1]);
    assert.equal(asks(shell)[0], row, 'the questions are neither read nor drawn again');
    assert.equal(waits().hidden, false);
    assert.deepEqual(heads(shell), ['Esperando você (1)']);
    tabs(shell)[2]!.click();
    await shell.until(() => worked(shell), 'the groups');
    items = [card('fazendo', 1)];
    shell.event({ t: 'db', paths: ['meta/leitura'] });
    await shell.until(() => heads(shell)[0] === 'Fazendo (1)', 'the work read again');
    assert.equal(reads(shell), 4);
    assert.equal(number(shell), '2');
    // From here a question changes its number alone.
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => lists() === 2, 'the number of questions');
    assert.equal(shell.fetched.at(-1)!.path, 'dev/duvidas?limit=1');
    assert.equal(reads(shell), 4);
    // Another collection is not the panel's.
    shell.event({ t: 'db', paths: ['notes/n1', 'meta/other'] });
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(reads(shell), 4);
    // Closed: counted for the button, and nothing of it is in the document.
    shell.key(ESC);
    items = [card('voce', 1), card('voce', 2)];
    shell.event({ t: 'db', paths: ['andamento/voce2'] });
    await shell.until(() => shell.button()!.textContent === 'Dev 4', 'the number on the button');
    assert.equal(groups(shell).length, 0);
  });

  it('the number is the server’s; one that could not be read is said, never counted as 0, and asked for again', async () => {
    let down = true;
    const shell = await innerShell({
      dev: { duvidas: true },
      duvidas: pagesOf(() => [ask(1), ask(2)], 1),
      // The list is cut at two cards: the numbers are of all of them.
      andamento: () => (down ? json({ error: { code: 'upstream_error', message: 'down' } }, 500) : work([card('voce', 1), card('fazendo', 1)], null, 240, { voce: 7, fazendo: 1, fila: 0, feito: 232 })),
    });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 2 && shell.panel()!.byClass('dev-waits')[0]!.children.length > 0, 'the questions');
    assert.equal(number(shell), '', 'a part of it is not shown as if it were all');
    assert.equal(shell.panel()!.byClass('dev-waits')[0]!.textContent, 'Não foi possível carregar os trabalhos que esperam você.');
    down = false;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => number(shell) === '9', 'the number');
    assert.deepEqual(heads(shell), ['Esperando você (7)']);
    // Known once, it stays when a later read fails.
    down = true;
    shell.event({ t: 'db', paths: ['andamento/voce1'] });
    await shell.until(() => shell.panel()!.byClass('dev-waits')[0]!.textContent.startsWith('Não foi possível'), 'the failure');
    assert.equal(number(shell), '9');
    assert.equal(shell.panel()!.byClass('dev-counts').length, 0);
  });

  it('closed before its list came, the button still gets the number as it is now', async () => {
    let list = [ask(1), ask(2)];
    let hold = false;
    const held: (() => void)[] = [];
    const shell = await innerShell({
      dev: { duvidas: true },
      andamento: () => work([]),
      duvidas: (url) => {
        const answer = pagesOf(() => list, 50)(url);
        return hold ? new Promise((resolve) => held.push(() => resolve(answer))) : answer;
      },
    });
    const button = shell.button()!;
    // Opened at once, before the button's own reads answered, and closed before the list came.
    hold = true;
    button.click();
    shell.key(ESC);
    hold = false;
    held.forEach((answer) => answer());
    await shell.until(() => button.textContent === 'Dev 2', 'the number');
    // Open, a third arrives, and the panel is closed before that read answers.
    button.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    hold = true;
    held.length = 0;
    list = [...list, ask(3)];
    shell.event({ t: 'db', paths: ['duvidas/q3'] });
    await shell.until(() => held.length === 1, 'the read');
    shell.key(ESC);
    hold = false;
    held[0]!();
    await shell.until(() => button.textContent === 'Dev 3', 'the number as it is now');
  });

  it('closed, a run of changes is one read, and none in a window nobody sees', async () => {
    let n = 1;
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50), andamento: () => work(Array.from({ length: n }, (_, i) => card('voce', i + 1))) });
    await shell.until(() => shell.button()!.textContent === 'Dev 1', 'the number');
    const before = reads(shell);
    for (n = 2; n < 6; n++) {
      shell.event({ t: 'db', paths: ['andamento/voce1'] });
      await new Promise((r) => setTimeout(r, 60));
    }
    n = 5;
    await shell.until(() => shell.button()!.textContent === 'Dev 5', 'the number after them all');
    assert.equal(reads(shell), before + 1);
    shell.hide();
    n = 6;
    shell.event({ t: 'db', paths: ['andamento/voce6'] });
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(reads(shell), before + 1, 'not while hidden');
    shell.show();
    await shell.until(() => shell.button()!.textContent === 'Dev 6', 'the number once seen');
  });

  it('nothing asked and nothing waiting says so in one line; work that waits shows without questions too', async () => {
    let items: Card[] = [];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50), andamento: () => work(items) });
    shell.button()!.click();
    await shell.until(() => state(shell) === 'Nenhuma pergunta agora.', 'the line');
    assert.equal(shell.panel()!.byClass('dev-waits')[0]!.hidden, true);
    assert.equal(number(shell), '');
    items = Array.from({ length: 7 }, (_, i) => card('voce', i + 1));
    shell.event({ t: 'db', paths: ['andamento/voce1'] });
    await shell.until(() => groups(shell).length === 1, 'the work');
    assert.equal(number(shell), '7');
    assert.equal(cards(groups(shell)[0]!).length, 5);
    const more = shell.panel()!.byClass('dev-more')[0]!;
    more.focus();
    more.click();
    assert.equal(cards(groups(shell)[0]!).length, 7);
    assert.equal(shell.doc.activeElement, shell.panel(), 'the focus is not left on the button that went');
  });

  it('work that changes while its numbers are on their way is read again, and so is a list left before it came', async () => {
    let items = [card('voce', 1)];
    const held: (() => void)[] = [];
    let hold = false;
    const shell = await innerShell({
      dev: { duvidas: true },
      duvidas: pagesOf(() => [ask(1)], 50),
      andamento: () => {
        const answer = work(items);
        return hold ? new Promise((resolve) => held.push(() => resolve(answer))) : answer;
      },
    });
    await shell.until(() => shell.button()!.textContent === 'Dev 2', 'the numbers of the button');
    shell.fetched.length = 0;
    hold = true;
    shell.button()!.click();
    await shell.until(() => held.length === 1 && asks(shell).length === 1, 'the first read, on its way');
    // The agent writes another card before the first answer is here.
    items = [...items, card('voce', 2)];
    hold = false;
    shell.event({ t: 'db', paths: ['andamento/voce2'] });
    held[0]!();
    await shell.until(() => number(shell) === '3', 'the number as it is now');
    assert.equal(reads(shell), 2);
    // The work's own tab, left before its list came: the number is still read.
    hold = true;
    items = [...items, card('voce', 3)];
    tabs(shell)[2]!.click();
    await shell.until(() => held.length === 2, 'the list, on its way');
    tabs(shell)[0]!.click();
    items = [...items, card('voce', 4)];
    hold = false;
    held[1]!();
    await shell.until(() => number(shell) === '5', 'the number after leaving');
  });


  it('arrows, Home and End move between the tabs with the focus; closing forgets the work, and it opens on the same tab again', async () => {
    const shell = await opened({ andamento: () => work([card('voce', 1)]) });
    const [voce, notas, andamento, plano] = tabs(shell) as [El, El, El, El];
    voce.focus();
    key(voce, 'ArrowRight');
    assert.equal(shell.doc.activeElement, notas);
    key(notas, 'ArrowRight');
    assert.equal(shell.doc.activeElement, andamento);
    assert.equal(andamento.getAttribute('aria-selected'), 'true');
    await shell.until(() => worked(shell), 'the groups');
    key(plano, 'ArrowRight');
    assert.equal(shell.doc.activeElement, voce, 'past the last is the first');
    await shell.until(() => asks(shell).length === 2, 'the questions again');
    assert.deepEqual(heads(shell), ['Esperando você (1)']);
    key(voce, 'End');
    assert.equal(shell.doc.activeElement, plano);
    key(plano, 'Home');
    assert.equal(shell.doc.activeElement, voce);
    key(voce, 'ArrowLeft');
    assert.equal(shell.doc.activeElement, plano, 'before the first is the last');
    key(plano, 'ArrowLeft');
    // Any other key is the page's, not the tabs'.
    key(andamento, 'a');
    assert.equal(andamento.getAttribute('aria-selected'), 'true');
    await shell.until(() => worked(shell), 'the groups');

    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.panel()!.byClass('dev-body')[0]!.children.length, 0, 'nothing of the work is left in the document');
    shell.button()!.click();
    assert.equal(andamento.getAttribute('aria-selected'), 'true', 'it opens on the tab it was closed on');
    await shell.until(() => worked(shell), 'the work, read again');
    assert.equal(asks(shell).length, 0);
  });

  it('a time is said short, in words, and as a date once it is a week old', async () => {
    const minute = 60_000;
    const now = Date.now();
    const at = (ago: number, id: number) => ({ ...card('feito', id), title: `t${id}`, updatedAt: now - ago });
    const noon = new Date(now).setHours(12, 0, 0, 0);
    const items = [at(0, 1), at(-2 * minute, 2), at(5.5 * minute, 3), at(3.2 * 60 * minute, 4), at(now - (noon - 3 * 24 * 60 * minute), 5), at(400 * 24 * 60 * minute, 6)];
    const shell = await opened({ andamento: () => work(items) });
    tabs(shell)[2]!.click();
    await shell.until(() => worked(shell), 'the groups');
    button(part(shell, 'Feito')).click();
    shell.panel()!.byClass('dev-more')[0]!.click();
    const said = Object.fromEntries(cards(part(shell, 'Feito')).map((c) => [c.all().find((e) => e.tagName === 'H4')!.textContent, c.all().find((e) => e.tagName === 'TIME')!.textContent]));
    assert.deepEqual({ ...said, t6: /^\d{2}\/\d{2}\/\d{4}$/.test(said.t6!) }, { t1: 'agora', t2: 'agora', t3: 'há 5 min', t4: 'há 3 h', t5: 'há 3 dias', t6: true });
  });

  it('no work, more than is shown, a failure with a retry, and a refusal that takes the panel away', async () => {
    const empty = await opened({ andamento: () => work([]) });
    tabs(empty)[2]!.click();
    await empty.until(() => worked(empty), 'the groups');
    assert.equal(state(empty), 'Nada em andamento.');
    assert.deepEqual(heads(empty), []);

    const cut = await opened({ andamento: () => work([card('voce', 1), card('fila', 1)], null, 240) });
    tabs(cut)[2]!.click();
    await cut.until(() => worked(cut), 'the groups');
    assert.match(state(cut), /^240 trabalhos\. Mostrando os primeiros 2\./);

    let fail = true;
    const failing = await opened({ andamento: () => (fail ? json({ error: { code: 'upstream_error', message: 'down' } }, 500) : work([card('voce', 1)])) });
    tabs(failing)[2]!.click();
    await failing.until(() => state(failing) === 'Não foi possível carregar o andamento.', 'the failure');
    fail = false;
    failing.panel()!.byClass('dev-body')[0]!.all().find((e) => e.tagName === 'BUTTON')!.click();
    await failing.until(() => worked(failing), 'the groups after a retry');

    let refuse = false;
    const refused = await opened({ andamento: () => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : work([])) });
    refuse = true;
    tabs(refused)[2]!.click();
    await refused.until(() => !refused.panel()!.shown, 'the panel to close');
    assert.equal(refused.button()!.shown, false, 'the button goes with it');
    assert.equal(refused.panel()!.byClass('dev-body')[0]!.children.length, 0);
  });

  it('what was typed in an answer survives a look at the work', async () => {
    const SHA = '5'.repeat(64);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1, { sha256: SHA })], 50), andamento: () => work([card('voce', 1)]) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 1, 'the question');
    const field = (): El => asks(shell)[0]!.all().find((e) => e.tagName === 'TEXTAREA')!;
    field().type_('Half an answer');
    tabs(shell)[2]!.click();
    await shell.until(() => worked(shell), 'the groups');
    tabs(shell)[0]!.click();
    await shell.until(() => asks(shell).length === 1, 'the question again');
    assert.equal(field().value, 'Half an answer');
    assert.deepEqual(shell.answers, [], 'and nothing was sent');
  });
});

describe('the Dev panel’s plan (Plano): a path of points the owner goes into', () => {
  const SHA = '7'.repeat(64);
  const none = { questions: [], asked: 0, decided: [], answered: 0 };
  const point = (key: string, state: string, title: string, more: Any = {}): Any => ({ key: `trabalho:${key}`, state, title, draft: '', who: '', updatedAt: null, ...none, ...more });
  const asksPoint = (questions: Ask[], decided: Any[] = []): Any => ({ ...point('', questions.length ? 'duvida' : 'confirmado', 'Perguntas', { questions, asked: questions.length, decided, answered: decided.length }), key: 'perguntas' });
  const plan = (nodes: Any[], openCount = 0, left = 0): Response => json({ nodes, openCount, left });
  const tab = (shell: Shell): El => shell.panel()!.all().find((e) => e.id === 'devTab-plano')!;
  const body = (shell: Shell): El => shell.panel()!.byClass('dev-body')[0]!;
  const nodes = (shell: Shell): El[] => shell.panel()!.byClass('dev-node');
  const node = (shell: Shell, name: string): El => nodes(shell).find((n) => n.textContent.startsWith(name))!;
  /** A point's parts, by name. */
  const parts = (shell: Shell): Record<string, string> => Object.fromEntries(shell.panel()!.byClass('dev-group').map((g) => [(g.children[0] as El).textContent, (g.children.slice(1) as El[]).map((c) => c.textContent).join('|')]));
  const back = (shell: Shell): El => body(shell).all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Voltar')!;
  const trail = (shell: Shell): string => shell.panel()!.byClass('dev-trail')[0]?.textContent ?? '';

  /** Open on the Plano tab, with `now()` its nodes; answers are taken unless `opts` says otherwise. */
  async function opened(now: () => Response, opts: ShellOptions = {}): Promise<Shell> {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50), plano: now, ...opts });
    shell.button()!.click();
    tab(shell).click();
    await shell.until(() => shell.panel()!.byClass('dev-plan').length === 1, 'the plan');
    return shell;
  }
  const WORK = (): Any[] => [point('f1', 'confirmado', 'Draft', { draft: 'Checks pending.' }), point('v1', 'duvida', 'Colour', { draft: 'Two choices.', who: 'agent-a' }), point('g1', 'execucao', 'List'), point('q1', 'planejado', 'Tests')];

  it('every point is a button with a mark and its state in words, in the order given; the notice counts what is open, and is not there for none', async () => {
    let open = 2;
    const shell = await opened(() => plan(WORK(), open));
    assert.deepEqual(nodes(shell).map((n) => [n.tagName, n.type, n.textContent]), [
      ['BUTTON', 'button', 'Draft Feito'],
      ['BUTTON', 'button', 'Colour Dúvida'],
      ['BUTTON', 'button', 'List Em execução'],
      ['BUTTON', 'button', 'Tests Planejado'],
    ]);
    assert.ok(nodes(shell).every((n) => n.byClass('dev-mark').length === 1));
    node(shell, 'Draft').click();
    assert.equal(shell.doc.activeElement!.textContent, 'Draft Feito');
    assert.equal(parts(shell)['Rascunho do que o agente entendeu'], 'Checks pending.');
    back(shell).click();
    assert.equal(state(shell), 'Atenção · 2 pontos em aberto');
    for (const [count, says] of [[1, 'Atenção · 1 ponto em aberto'], [0, '']] as const) {
      open = count;
      shell.event({ t: 'db', paths: ['andamento/v1'] });
      await shell.until(() => state(shell) === says, `the notice for ${count}`);
    }
    assert.deepEqual(shell.fetched.filter((f) => f.method !== 'GET'), []);
  });

  it('nothing stored says so; a failure offers another try; a refusal takes the panel away', async () => {
    const empty = await opened(() => plan([]));
    assert.equal(body(empty).textContent, 'Ainda não há plano aqui.');
    let answers = (): Response => json({ error: { code: 'upstream_error', message: 'down' } }, 500);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50), plano: () => answers() });
    shell.button()!.click();
    tab(shell).click();
    await shell.until(() => state(shell) === 'Não foi possível carregar o plano.', 'the failure');
    answers = () => plan(WORK());
    body(shell).all().find((e) => e.tagName === 'BUTTON')!.click();
    await shell.until(() => nodes(shell).length === 4, 'the plan after a retry');
    answers = () => json({ error: { code: 'forbidden', message: 'no' } }, 403);
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
  });

  it('going into a point: the trail, its three parts and the focus on it; Voltar and Esc come back with the focus on its button', async () => {
    const shell = await opened(() => plan(WORK(), 1));
    body(shell).scrollTop = 120;
    for (const leave of [() => back(shell).click(), () => shell.key(ESC)]) {
      node(shell, 'Colour').focus();
      node(shell, 'Colour').click();
      assert.equal(nodes(shell).length, 0, 'in the same place');
      assert.equal(trail(shell), 'Plano › Colour');
      assert.equal(shell.doc.activeElement!.textContent, 'Colour Dúvida');
      assert.equal(body(shell).scrollTop, 0);
      assert.equal(body(shell).dataset.go, 'in');
      assert.deepEqual(parts(shell), {
        'Dúvida do agente': 'Este trabalho espera você, mas não tem pergunta ligada a ele.',
        'Respostas registradas': 'Nenhuma resposta ligada a este ponto.',
        'Rascunho do que o agente entendeu': 'Two choices.',
      });
      assert.equal(shell.panel()!.byClass('dev-meta')[0]!.textContent, 'agent-a');
      leave();
      assert.equal(shell.panel()!.shown, true, 'Esc in a point leaves the point, not the panel');
      assert.equal(shell.doc.activeElement, node(shell, 'Colour'));
      assert.equal(body(shell).scrollTop, 120);
    }
    node(shell, 'List').click();
    assert.equal(parts(shell)['Dúvida do agente'], 'Nenhuma pergunta ligada a este ponto.');
    assert.equal(parts(shell)['Rascunho do que o agente entendeu'], 'Ainda sem rascunho.');
    shell.key(ESC);
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false, 'from the whole, Esc closes the panel as ever');
  });

  it('a change while in a point draws it again without moving the person; a point that is gone gives the whole back', async () => {
    let now = WORK();
    const shell = await opened(() => plan(now));
    node(shell, 'List').click();
    now = now.map((n) => (n.title === 'List' ? { ...n, state: 'confirmado', draft: 'Done now.' } : n));
    shell.event({ t: 'db', paths: ['andamento/g1'] });
    await shell.until(() => parts(shell)['Rascunho do que o agente entendeu'] === 'Done now.', 'the point as it is now');
    assert.equal(shell.doc.activeElement!.textContent, 'List Feito');
    assert.equal(body(shell).dataset.go, undefined, 'it does not come in again');
    now = now.filter((n) => n.title !== 'List');
    shell.event({ t: 'db', paths: ['andamento/g1'] });
    await shell.until(() => nodes(shell).length === 3, 'the whole');
    assert.equal(shell.doc.activeElement, shell.panel());
  });

  it('the questions are answered in their point by the same card; the last one answered leaves the point, with what was decided', async () => {
    let open = [ask(1, { sha256: SHA }), ask(2, { sha256: SHA })];
    let decided: Any[] = [];
    const shell = await opened(() => plan([asksPoint(open, decided), ...WORK()], open.length), {
      answer: (sent) => {
        open = open.filter((q) => q.id !== sent.id);
        decided = [{ id: sent.id, q: `Question ${sent.id}?`, answer: sent.answer, answeredAt: null }, ...decided];
        return json({ id: sent.id, answeredAt: 1 });
      },
    });
    node(shell, 'Perguntas').click();
    assert.equal(asks(shell).length, 2);
    assert.equal(state(shell), '2 perguntas abertas');
    asks(shell)[0]!.byClass('dev-pick')[1]!.click();
    shell.elapse();
    await shell.until(() => asks(shell).length === 1, 'one question less');
    assert.equal(state(shell), 'Resposta gravada. 1 pergunta aberta');
    assert.equal(parts(shell)['Respostas registradas'], 'Question q1?Yes 1');
    const field = asks(shell)[0]!.all().find((e) => e.tagName === 'TEXTAREA')!;
    field.type_('My own words');
    asks(shell)[0]!.byClass('dev-send')[0]!.click();
    await shell.until(() => asks(shell).length === 0, 'none');
    assert.deepEqual(shell.answers, [{ id: 'q1', answer: 'Yes 1', if_match: SHA }, { id: 'q2', answer: 'My own words', if_match: SHA }]);
    assert.equal(trail(shell), 'Plano › Perguntas');
    assert.equal(state(shell), 'Resposta gravada. Nenhuma pergunta agora.');
    back(shell).click();
    assert.equal(nodes(shell)[0]!.textContent, 'Perguntas Sem perguntas pendentes');
  });

  it('a failed answer says so and can be tried again; leaving the point holds the one that waits, and keeps what was typed', async () => {
    let fail = true;
    const shell = await opened(() => plan([asksPoint([ask(1, { sha256: SHA }), ask(2, { sha256: SHA })])], 2), { answer: () => (fail ? json({}, 500) : json({ id: 'q1', answeredAt: 1 })) });
    const said = (row: number): string => asks(shell)[row]!.byClass('dev-said')[0]!.textContent;
    node(shell, 'Perguntas').click();
    asks(shell)[0]!.byClass('dev-pick')[0]!.click();
    shell.elapse();
    await shell.until(() => said(0).startsWith('Não foi possível gravar'), 'the failure');
    assert.equal(asks(shell)[0]!.byClass('dev-pick')[0]!.disabled, false);
    fail = false;
    asks(shell)[1]!.byClass('dev-pick')[0]!.click();
    asks(shell)[0]!.all().find((e) => e.tagName === 'TEXTAREA')!.type_('Half');
    shell.key(ESC);
    assert.equal(shell.waits(), 0);
    shell.elapse();
    assert.equal(shell.answers.length, 1, 'the one that waited did not go');
    node(shell, 'Perguntas').click();
    assert.match(said(1), /não foi enviada: você saiu deste ponto antes/);
    assert.equal(asks(shell)[0]!.all().find((e) => e.tagName === 'TEXTAREA')!.value, 'Half');
  });

  /** Two open questions, of which the plan carries only the first: the server cuts its list (DEV_PAGE_MAX). */
  async function cut(): Promise<{ shell: Shell; field(q: string): El; pick(q: string): El; row(q: string): El; voce(): Promise<void>; plano(): Promise<void> }> {
    const open = [ask(1, { sha256: SHA }), ask(2, { sha256: SHA })];
    const shell = await opened(() => plan([{ ...asksPoint(open.slice(0, 1)), asked: 2 }, ...WORK()], 2), { duvidas: pagesOf(() => open, 50) });
    const row = (q: string): El => asks(shell).find((r) => r.textContent.includes(q))!;
    return {
      shell,
      row,
      field: (q) => row(q).all().find((e) => e.tagName === 'TEXTAREA')!,
      pick: (q) => row(q).byClass('dev-pick')[0]!,
      voce: async () => {
        shell.panel()!.all().find((e) => e.id === 'devTab-voce')!.click();
        await shell.until(() => asks(shell).length === 2, 'both questions');
      },
      plano: async () => {
        tab(shell).click();
        await shell.until(() => nodes(shell).length > 0, 'the path');
        node(shell, 'Perguntas').click();
        assert.equal(asks(shell).length, 1);
      },
    };
  }

  it('an answer not sent yet to a question the plan has no room for is still there after "Perguntas" was opened', async () => {
    const { voce, plano, field } = await cut();
    await voce();
    field(ask(2).q).type_('Half an answer');
    await plano();
    await voce();
    assert.equal(field(ask(2).q).value, 'Half an answer');
  });

  it('a ready answer held back, to a question the plan has no room for, stays chosen, and none is said to have changed', async () => {
    const { shell, voce, plano, pick, row } = await cut();
    await voce();
    pick(ask(2).q).click();
    await plano();
    assert.equal(state(shell), '2 itens abertos. Mostrando os primeiros 1.');
    await voce();
    assert.equal(pick(ask(2).q).getAttribute('aria-pressed'), 'true');
    assert.match(row(ask(2).q).byClass('dev-said')[0]!.textContent, /não foi enviada/);
    assert.deepEqual(shell.answers, []);
  });

  it('what is typed in "Perguntas" stays when the list is drawn again, the tab is left, and the panel goes to its own window and back', async () => {
    let open = [ask(1, { sha256: SHA }), ask(2, { sha256: SHA })];
    const shell = await opened(() => plan([asksPoint(open), ...WORK()], open.length), { duvidas: pagesOf(() => open, 50) });
    const panel = shell.panel()!;
    const fields = (): El[] => panel.all().filter((e) => e.tagName === 'TEXTAREA');
    const written = (q: string): string | undefined => fields().find((f) => f.getAttribute('aria-label')?.includes(q))?.value;
    const button = (id: string): El => panel.all().find((e) => e.id === id)!;
    node(shell, 'Perguntas').click();
    fields()[1]!.type_('My own words');
    open = [...open, ask(3, { sha256: SHA })];
    shell.event({ t: 'db', paths: ['duvidas/q3'] });
    await shell.until(() => panel.byClass('dev-ask').length === 3, 'the new question');
    assert.equal(written(ask(2).q), 'My own words', 'drawn again');
    button('devAway').click();
    open = [ask(2, { sha256: SHA }), ask(3, { sha256: SHA })];
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => panel.byClass('dev-ask').length === 2, 'the list in its own window');
    assert.equal(written(ask(2).q), 'My own words', 'in its own window');
    button('devClose').click();
    assert.equal(shell.panel(), panel);
    assert.equal(trail(shell), 'Plano › Perguntas');
    assert.equal(written(ask(2).q), 'My own words', 'beside the page again');
    button('devTab-voce').click();
    await shell.until(() => fields().length === 2, 'the other tab');
    assert.equal(written(ask(2).q), 'My own words', 'in the other tab');
    shell.popups[0]!.close();
  });

  it('in its own window the same: Voltar and Esc leave a point with the focus on its button, and Esc never closes the window', async () => {
    const shell = await opened(() => plan(WORK(), 1), { views: fakeViews(), notes: () => json({ open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos: false }) });
    shell.fromPage({ __frame_ready: true });
    const panel = shell.panel()!;
    const inside = (): string => panel.byClass('dev-trail')[0]?.textContent ?? '';
    const named = (name: string): El => panel.byClass('dev-node').find((n) => n.textContent.startsWith(name))!;
    const button = (what: string): El => panel.all().find((e) => e.id === what || (e.tagName === 'BUTTON' && e.textContent === what))!;
    named('List').click();
    assert.equal(panel.byClass('dev-body')[0]!.dataset.go, 'in');
    button('devAway').click();
    const popup = shell.popups[0]!;
    assert.equal(inside(), 'Plano › List', 'the point goes with the panel');
    assert.equal(panel.byClass('dev-body')[0]!.dataset.go, undefined, 'and does not come in again there');
    popup.key(ESC);
    assert.equal(inside(), '');
    assert.equal(popup.doc.activeElement, named('List'));
    for (const leave of [() => button('Voltar').click(), () => popup.key(ESC)]) {
      named('Colour').click();
      assert.equal(inside(), 'Plano › Colour');
      assert.equal(popup.doc.activeElement!.textContent, 'Colour Dúvida');
      shell.key(ESC);
      popup.key({ ...ESC, isComposing: true });
      assert.equal(inside(), 'Plano › Colour', 'nor Esc in the page, nor one that ends a word being composed');
      leave();
      assert.equal(inside(), '');
      assert.equal(popup.doc.activeElement, named('Colour'));
    }
    popup.key(ESC);
    assert.equal(popup.win.closed, false, 'from the whole it does nothing');
    // A comment being put on the page is given up first.
    named('Colour').click();
    button('devComment').click();
    const asked = (): Any => shell.toPage.filter((m) => m.__open_artifacts_notes).at(-1);
    assert.equal(asked().on, true);
    popup.key(ESC);
    assert.deepEqual([asked().on, inside()], [false, 'Plano › Colour']);
    popup.key(ESC);
    assert.equal(inside(), '');
    named('List').click();
    popup.close();
    assert.equal(trail(shell), 'Plano › List', 'and it is there beside the page');
    panel.focus();
    shell.key(ESC);
    assert.deepEqual([trail(shell), panel.shown], ['', true]);
  });

  it('what is done shows five and "Ver mais" the rest; the tab, left or closed in a point, opens on the whole', async () => {
    const done = Array.from({ length: 7 }, (_, i) => point(`f${i}`, 'confirmado', `Done ${i}`));
    const shell = await opened(() => plan([...done, asksPoint([], [{ id: 'd', q: 'Q', answer: 'A', answeredAt: null }]), ...WORK().slice(1)], 0, 2));
    assert.equal(nodes(shell).length, 9);
    assert.ok(node(shell, 'Perguntas'), 'the questions are not folded with it');
    assert.equal(shell.panel()!.byClass('dev-none')[0]!.textContent, '2 trabalhos não couberam aqui.');
    shell.panel()!.byClass('dev-more')[0]!.click();
    assert.equal(nodes(shell).length, 11);
    assert.equal(shell.doc.activeElement, node(shell, 'Done 5'));
    node(shell, 'Done 6').click();
    shell.panel()!.all().find((e) => e.id === 'devTab-voce')!.click();
    tab(shell).click();
    await shell.until(() => nodes(shell).length === 11, 'the whole');
  });
});

describe('the Dev panel’s notes: the owner writes what is wrong and sees what became of it', () => {
  const note = (n: number, more: Record<string, unknown> = {}): Record<string, unknown> => ({ id: `n${n}`, text: `Defect ${n}`, photos: [], place: null, status: 'new', understood: '', done: '', createdAt: Date.UTC(2026, 0, n + 1, 12), statusAt: null, ...more });
  const notes = (open: unknown[], history: unknown[] = [], more: Record<string, unknown> = {}): Response =>
    json({ open, history, total: { open: open.length, history: history.length }, write: 'yes', photos: false, ...more });
  const body = (shell: Shell): El => shell.panel()!.byClass('dev-body')[0]!;
  const field = (shell: Shell): El | undefined => body(shell).all().find((e) => e.tagName === 'TEXTAREA');
  const submit = (shell: Shell): El => body(shell).byClass('dev-send')[0]!;
  const said = (shell: Shell): string => body(shell).byClass('dev-said')[0]!.textContent;
  const rows = (shell: Shell): El[] => body(shell).byClass('dev-card');
  const posts = (shell: Shell): unknown[] => shell.fetched.filter((f) => f.method !== 'GET');
  const opened = async (opts: ShellOptions): Promise<Shell> => {
    const shell = await innerShell({ dev: { duvidas: false }, duvidas: pagesOf(() => [], 50), ...opts });
    shell.button()!.click();
    shell.panel()!.all().find((e) => e.id === 'devTab-notas')!.click();
    await shell.until(() => state(shell) !== '' && state(shell) !== 'Carregando…', 'the notes');
    return shell;
  };

  it('with no question at all: a note is written once, the field is emptied, and the note is in the list', async () => {
    const list: unknown[] = [];
    const sent: Any[] = [];
    const shell = await opened({
      notes: () => notes(list),
      note: (b) => {
        sent.push(b);
        list.unshift(note(1, { text: b.text }));
        return json({ id: 'n1', createdAt: 1 });
      },
    });
    assert.equal(state(shell), 'Nenhum comentário aberto.');
    const at = field(shell)!;
    submit(shell).click();
    assert.match(said(shell), /Escreva o que está errado/);
    assert.deepEqual(posts(shell), [], 'a blank note is not sent');
    at.focus();
    at.type_('  The button <b>jumps</b>  ');
    submit(shell).click();
    submit(shell).click();
    await shell.until(() => rows(shell).length === 1, 'the note in the list');
    assert.deepEqual(sent, [{ text: 'The button <b>jumps</b>' }], 'sent once, whatever is pressed meanwhile');
    assert.equal(said(shell), 'Comentário enviado.');
    assert.equal(field(shell), at, 'the form is the same element');
    assert.equal(at.value, '');
    assert.equal(at.disabled, false);
    assert.equal(shell.doc.activeElement, at, 'and has the focus again');
    const row = rows(shell)[0]!;
    assert.ok(row.children.some((c) => typeof c !== 'string' && c.textContent === 'The button <b>jumps</b>'), 'its words are text');
    assert.match(row.textContent, /^Nova/);
  });

  it('Ctrl+Enter sends; Enter alone and a composing Enter do not', async () => {
    const shell = await opened({ notes: () => notes([]), note: () => json({ id: 'n1', createdAt: 1 }) });
    const at = field(shell)!;
    at.type_('Broken');
    const press = (more: Record<string, unknown>): void => at.fire('keydown', { key: 'Enter', ctrlKey: false, metaKey: false, isComposing: false, keyCode: 13, preventDefault: () => undefined, ...more });
    press({});
    press({ ctrlKey: true, isComposing: true });
    press({ ctrlKey: true, keyCode: 229 });
    assert.deepEqual(posts(shell), []);
    press({ ctrlKey: true });
    await shell.until(() => posts(shell).length === 1, 'the note sent');
  });

  it('the agent marks it seen, then fixed: both show without a reload, and what is being typed stays as it is', async () => {
    let answer = (): Response => notes([note(1)]);
    const shell = await opened({ notes: () => answer() });
    const at = field(shell)!;
    at.type_('Another one, half');
    at.focus();
    answer = () => notes([note(1, { status: 'seen', understood: 'The save button moves on hover.' })]);
    shell.event({ t: 'db', paths: ['dev_notes/n1'] });
    await shell.until(() => /Vista/.test(rows(shell)[0]!.textContent), 'the note seen');
    assert.match(rows(shell)[0]!.textContent, /Entendi assim: The save button moves on hover\./);
    answer = () => notes([], [note(1, { status: 'fixed', understood: 'It moves.', done: 'Removed the margin.', statusAt: Date.UTC(2026, 0, 3) })]);
    shell.event({ t: 'db', paths: ['dev_notes/n1'] });
    await shell.until(() => state(shell) === 'Nenhum comentário aberto.', 'the note to leave the open ones');
    assert.equal(field(shell), at);
    assert.equal(at.value, 'Another one, half');
    assert.equal(shell.doc.activeElement, at, 'the focus never left the field');

    // It is in the history, folded until asked for, and stays unfolded when the notes are read again.
    const toggle = (): El => body(shell).all().find((e) => e.id === 'devHistory')!;
    assert.equal(toggle().textContent, 'Histórico: comentários resolvidos (1)');
    assert.equal(toggle().getAttribute('aria-expanded'), 'false');
    assert.equal(rows(shell)[0]!.shown, false);
    toggle().focus();
    toggle().click();
    assert.equal(toggle().getAttribute('aria-expanded'), 'true');
    assert.equal(rows(shell)[0]!.shown, true);
    assert.match(rows(shell)[0]!.textContent, /Consertada.*O que foi feito: Removed the margin\./s);
    const reads = shell.fetched.length;
    shell.event({ t: 'db', paths: ['dev_notes/n1'] });
    await shell.until(() => shell.fetched.length > reads, 'another read');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rows(shell)[0]!.shown, true);
    assert.equal(shell.doc.activeElement, toggle(), 'the focus stays on the button');
    assert.deepEqual(posts(shell), []);
  });

  it('no field where nothing can be saved: without `db`, and where its rules refuse the write; the notes are shown', async () => {
    for (const [write, why] of [
      ['no_db', /Peça ao agente para ligar/],
      ['no_rule', /mas não escrever/],
    ] as const) {
      const shell = await opened({ notes: () => notes([note(1)], [], { write }) });
      assert.equal(field(shell), undefined, write);
      assert.equal(body(shell).byClass('dev-send').length, 0, write);
      assert.match(body(shell).byClass('dev-locked')[0]!.textContent, why);
      assert.equal(rows(shell).length, 1, `${write}: the notes are shown`);
    }
  });

  it('a note that is refused or fails keeps its words and says why; a panel that is no longer the viewer’s goes away', async () => {
    let status = 500;
    let code = 'upstream_error';
    const shell = await opened({ notes: () => notes([]), note: () => json({ error: { code, message: 'no' } }, status) });
    field(shell)!.type_('Keep me');
    for (const [s, c, why] of [
      [500, 'upstream_error', /Tente de novo/],
      [413, 'too_large', /longo demais/],
      [400, 'invalid_argument', /longo demais/],
      [403, 'not_granted', /não pode escrever/],
    ] as const) {
      [status, code] = [s, c];
      submit(shell).click();
      await shell.until(() => why.test(said(shell)), String(s));
      assert.equal(field(shell)!.value, 'Keep me', String(s));
      assert.equal(field(shell)!.disabled, false);
    }
    // Closed and opened again: the words are still there, and were not in the document meanwhile.
    shell.key(ESC);
    if (shell.panel()!.shown) shell.panel()!.all().find((e) => e.id === 'devClose')!.click();
    assert.equal(body(shell).children.length, 0);
    shell.button()!.click();
    shell.panel()!.all().find((e) => e.id === 'devTab-notas')!.click();
    await shell.until(() => !!field(shell), 'the form');
    assert.equal(field(shell)!.value, 'Keep me');
    [status, code] = [403, 'forbidden'];
    submit(shell).click();
    await shell.until(() => !shell.panel()!.shown, 'the panel to go');
    assert.equal(shell.button()!.shown, false);
    assert.equal(body(shell).children.length, 0, 'the words are not in the document');
    // The panel is theirs again: so are the words.
    shell.session.dev = { duvidas: false };
    shell.event({ t: 'rewired', brokerGen: 9, caps: [], reason: 'files' });
    await shell.until(() => shell.button()!.shown, 'the button again');
    shell.button()!.click();
    shell.panel()!.all().find((e) => e.id === 'devTab-notas')!.click();
    await shell.until(() => !!field(shell), 'the form again');
    assert.equal(field(shell)!.value, 'Keep me');
    assert.equal(field(shell)!.disabled, false);
    assert.equal(said(shell), 'O comentário não foi enviado.');
  });

  it('the same note sent again keeps its key, so it is written once; another note, or other words, has its own', async () => {
    const keys: string[] = [];
    let lost = true;
    const shell = await opened({
      notes: () => notes([]),
      note: (_b, key) => {
        keys.push(key);
        if (lost) throw new TypeError('the answer was lost');
        return json({ id: key, createdAt: 1 });
      },
    });
    const send = async (words: string): Promise<void> => {
      const n = keys.length;
      field(shell)!.type_(words);
      submit(shell).click();
      await shell.until(() => keys.length === n + 1 && !submit(shell).disabled, words);
    };
    await send('One');
    await send('One');
    await send('One, reworded');
    lost = false;
    await send('One, reworded');
    await send('One, reworded');
    assert.equal(keys[1], keys[0]);
    assert.notEqual(keys[2], keys[1]);
    assert.equal(keys[3], keys[2]);
    assert.notEqual(keys[4], keys[3], 'written: the same words again are another note');
  });

  it('a picture the server refuses is named as the reason, and the next try uploads it again', async () => {
    let up = 0;
    let refuse = true;
    const sent: Any[] = [];
    const shell = await opened({
      notes: () => notes([], [], { photos: true }),
      upload: () => json({ result: { id: ID(++up) } }),
      note: (b) => (sent.push(b), refuse ? json({ error: { code: 'photo_refused', message: 'no' } }, 400) : json({ id: 'n1', createdAt: 1 })),
    });
    paste(shell, [png('a')]);
    field(shell)!.type_('Look');
    submit(shell).click();
    await shell.until(() => /Uma foto não foi aceita/.test(said(shell)), 'the reason');
    assert.equal(field(shell)!.value, 'Look');
    assert.equal(chosen(shell).length, 1);
    refuse = false;
    submit(shell).click();
    await shell.until(() => said(shell) === 'Comentário enviado.', 'the note');
    assert.deepEqual(sent.map((b) => b.photos), [[ID(1)], [ID(2)]]);
  });

  // ---- pictures ----

  const png = (name: string, more: { type?: string; size?: number } = {}): File => {
    const file = new File([name], name, { type: more.type ?? 'image/png' });
    if (more.size) Object.defineProperty(file, 'size', { value: more.size });
    return file;
  };
  const form = (shell: Shell): El => body(shell).byClass('dev-compose')[0]!;
  const chosen = (shell: Shell): El[] => form(shell).byClass('dev-photo');
  /** Pastes; whether the browser's own paste was prevented. */
  const paste = (shell: Shell, files: File[], types = ['Files']): boolean => {
    let prevented = false;
    form(shell).fire('paste', { clipboardData: { files, types }, preventDefault: () => (prevented = true) });
    return prevented;
  };
  const drop = (shell: Shell, files: File[], types = ['Files']): boolean => {
    let prevented = false;
    shell.panel()!.fire('drop', { dataTransfer: { files, types }, preventDefault: () => (prevented = true) });
    return prevented;
  };
  const ID = (n: number): string => String(n).repeat(32);

  it('pictures from the button, the clipboard and a drop go up when the note is sent, and with it', async () => {
    const sent: Any[] = [];
    const up: string[] = [];
    let list: unknown[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const shell = await opened({
      notes: () => notes(list, [], { photos: true }),
      upload: async (file, url) => {
        assert.equal(url.searchParams.get('type'), 'image/png');
        up.push(await file.text());
        if (up.length === 1) await held;
        return json({ result: { id: ID(up.length) } });
      },
      note: (b) => {
        sent.push(b);
        list = [note(1, { text: b.text, photos: b.photos })];
        return json({ id: 'n1', createdAt: 1 });
      },
    });
    const pick = form(shell).all().find((e) => e.tagName === 'INPUT')! as El & { files: File[] };
    pick.files = [png('a')];
    pick.fire('change');
    assert.equal(paste(shell, [png('b')]), true);
    assert.equal(paste(shell, []), false, 'text pastes as ever');
    assert.equal(paste(shell, [png('sheet')], ['text/plain', 'Files']), false, 'text that comes with its picture too');
    assert.equal(drop(shell, [png('gone')]), true);
    assert.equal(drop(shell, [png('d')]), true);
    assert.equal(chosen(shell).length, 4);
    // One removed: it is never sent.
    chosen(shell)[2]!.all().find((e) => e.tagName === 'BUTTON')!.click();
    assert.equal(chosen(shell).length, 3);
    assert.deepEqual(posts(shell), [], 'nothing goes up before the note is sent');

    field(shell)!.type_('See the pictures');
    submit(shell).click();
    await shell.until(() => up.length === 1, 'the first upload');
    assert.match(chosen(shell)[0]!.textContent, /Enviando…/);
    assert.equal(submit(shell).disabled, true);
    release();
    await shell.until(() => rows(shell).length === 1, 'the note');
    assert.deepEqual(up, ['a', 'b', 'd']);
    assert.deepEqual(sent, [{ text: 'See the pictures', photos: [ID(1), ID(2), ID(3)] }]);
    assert.equal(chosen(shell).length, 0, 'the form is empty again');
    const shown = rows(shell)[0]!.all().filter((e) => e.tagName === 'IMG');
    assert.deepEqual(shown.map((e) => e.src), [1, 2, 3].map((n) => `${HERE}/f/art_x/_blob/${ID(n)}`));
  });

  it('a picture that fails stops the note, is said, and the next try uploads only what is missing', async () => {
    const sent: Any[] = [];
    let tries = 0;
    const shell = await opened({
      notes: () => notes([], [], { photos: true }),
      // The second fails once, the way this route refuses: 200 with an error.
      upload: () => (++tries === 2 ? json({ error: { code: 'quota_exceeded', message: 'full' } }) : json({ result: { id: ID(tries) } })),
      note: (b) => (sent.push(b), json({ id: 'n1', createdAt: 1 })),
    });
    paste(shell, [png('a'), png('b')]);
    field(shell)!.type_('Two');
    submit(shell).click();
    await shell.until(() => /Não foi possível enviar a foto 2/.test(said(shell)), 'the failure');
    assert.equal(sent.length, 0);
    assert.equal(field(shell)!.value, 'Two');
    assert.equal(chosen(shell).length, 2);
    submit(shell).click();
    await shell.until(() => sent.length === 1, 'the note');
    assert.equal(tries, 3, 'the first was not sent again');
    assert.deepEqual(sent[0].photos, [ID(1), ID(3)]);
  });

  it('only pictures, not too big and not too many; where the artifact keeps no files it says so and the text still goes', async () => {
    const shell = await opened({ notes: () => notes([], [], { photos: true }) });
    paste(shell, [png('x.svg', { type: 'image/svg+xml' })]);
    assert.match(said(shell), /PNG, JPEG, GIF ou WebP/);
    paste(shell, [png('big', { size: 20 * 1024 * 1024 + 1 })]);
    assert.match(said(shell), /20 MB/);
    paste(shell, Array.from({ length: 11 }, (_, i) => png(`p${i}`)));
    assert.match(said(shell), /no máximo 10 fotos/);
    assert.equal(chosen(shell).length, 10);

    const sent: Any[] = [];
    const plain = await opened({ notes: () => notes([]), note: (b) => (sent.push(b), json({ id: 'n1', createdAt: 1 })) });
    assert.equal(form(plain).all().find((e) => e.id === 'devPhotoAdd')!.shown, false);
    assert.equal(form(plain).textContent.includes('fotos'), false, 'nothing is said of pictures until one is tried');
    paste(plain, [png('a')]);
    assert.equal(chosen(plain).length, 0);
    field(plain)!.type_('Only words');
    submit(plain).click();
    await plain.until(() => sent.length === 1, 'the note');
    assert.deepEqual(sent, [{ text: 'Only words' }]);
  });

  // ---- a place on the page ----

  const PLACE = { path: '#save', x: 0.25, y: 0.5, label: 'button "Save"', detail: 'selector #save' };
  const AT = { x: 40, y: 60 };
  const pointBar = (shell: Shell): El | undefined => shell.body.all().find((e) => e.id === 'devPointBar');
  const told = (shell: Shell): Any => shell.toPage.filter((m) => m.__open_artifacts_notes).at(-1);
  const comment = (shell: Shell): El => shell.panel()!.all().find((e) => e.id === 'devComment')!;
  /** Presses "Comentar na página", the page being ready; the name of the asking. */
  const ask = (shell: Shell): string => {
    shell.fromPage({ __frame_ready: true });
    comment(shell).click();
    assert.equal(told(shell).on, true);
    return told(shell).nonce;
  };
  const pick = (shell: Shell, more: Record<string, unknown> = {}): void => shell.fromPage({ __open_artifacts_note_at: true, nonce: told(shell).nonce, place: PLACE, at: AT, ...more });

  it('a comment on the page: the button is there on every tab, the box opens at the place, and what is sent has it', async () => {
    const sent: Any[] = [];
    let list: unknown[] = [];
    const views = fakeViews();
    const shell = await opened({
      views,
      notes: () => notes(list),
      note: (b) => {
        sent.push(b);
        list = [note(1, { text: b.text, place: b.place })];
        return json({ id: 'n1', createdAt: 1 });
      },
    });
    for (const tab of ['andamento', 'voce']) {
      shell.panel()!.all().find((e) => e.id === `devTab-${tab}`)!.click();
      assert.equal(comment(shell).shown, true, tab);
    }
    const nonce = ask(shell);
    assert.equal(comment(shell).getAttribute('aria-pressed'), 'true');
    assert.equal(shell.panel()!.shown, true, 'it covers nothing of the page, which keeps its size');
    assert.equal(pointBar(shell)!.shown, true);
    assert.equal(shell.doc.activeElement, shell.frame, 'keys go to the page');
    // Another asking's answer, or one with no name, is nothing.
    pick(shell, { nonce: 'other' });
    pick(shell, { nonce: undefined });
    pick(shell, { place: { ...PLACE, label: ' ' } });
    assert.equal(views.draft, null);
    shell.panel()!.all().find((e) => e.id === 'devTab-andamento')!.click();
    assert.equal(told(shell).on, true, 'another tab does not give it up');
    pick(shell);
    assert.deepEqual(views.draft, { anchor: { path: '#save', x: 0.25, y: 0.5 }, at: AT, label: 'button "Save"', detail: 'selector #save' });
    assert.equal(pointBar(shell)!.shown, false, 'the place is chosen');
    assert.deepEqual(told(shell).pins, [{ id: 'composer', anchor: { path: '#save', x: 0.25, y: 0.5 } }], 'the page says where the box goes as it scrolls');
    assert.deepEqual(posts(shell), [], 'nothing is written yet');
    assert.equal(await views.send('It jumps'), true);
    assert.deepEqual(sent, [{ text: 'It jumps', place: PLACE }]);
    assert.equal(told(shell).on, false, 'the page has its clicks back');
    assert.deepEqual(told(shell).pins, [{ id: 'n1', anchor: { path: '#save', x: 0.25, y: 0.5 } }], 'and the pin stays');
    assert.equal(views.active, 'n1');
    // Late, once the asking is over: nothing.
    pick(shell, { nonce });
    assert.equal(views.draft, null);
  });

  it('the pins go where the page says while the panel is open, and a comment of the list is shown at its place', async () => {
    const views = fakeViews();
    const shell = await opened({ views, notes: () => notes([note(1, { place: PLACE }), note(2)], [note(3, { place: { ...PLACE, path: '#gone' }, status: 'fixed' })]) });
    assert.deepEqual(views.threads.map((t) => [t.id, t.resolved, t.messages[0].text]), [['n1', false, 'Defect 1'], ['n3', true, 'Defect 3']]);
    shell.fromPage({ __open_artifacts_notes_placed: true, map: { n1: { x: 5, y: 6, more: 1 }, n3: null, other: { x: 1, y: 1 } } });
    assert.deepEqual(views.placed, { n1: { x: 5, y: 6 }, n3: null }, 'only its own notes');
    const row = (words: string): El => rows(shell).find((r) => r.textContent.includes(words))!;
    row('Defect 1').byClass('dev-where')[0]!.fire('click', { target: null });
    row('Defect 1').fire('click', { target: null });
    assert.equal(told(shell).reveal, 'n1');
    assert.equal(told(shell).on, false, 'the next click is still the page’s');
    assert.equal(views.active, 'n1');
    assert.equal(row('Defect 2').byClass('dev-where').length, 0, 'one about no place goes nowhere');
    const card = views.options.notes.card('n3') as El;
    assert.match(card.textContent, /^Consertada/);
    shell.key(ESC);
    assert.equal(views.active, null, 'Esc closes the card first');
    assert.equal(shell.panel()!.shown, true);
    shell.panel()!.all().find((e) => e.id === 'devClose')!.click();
    assert.deepEqual(told(shell).pins, [], 'closed, it leaves nothing on the page');
  });

  it('a refusal (403) takes the comments off the page at once, without waiting for the page to say so', async () => {
    const views = fakeViews();
    let refuse = false;
    const shell = await opened({ views, notes: () => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : notes([note(1, { place: PLACE })])) });
    shell.fromPage({ __open_artifacts_notes_placed: true, map: { n1: { x: 5, y: 6 } } });
    rows(shell)[0]!.fire('click', { target: null });
    assert.equal(views.active, 'n1');
    refuse = true;
    shell.event({ t: 'db', paths: ['dev_notes/n1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.deepEqual([views.threads, views.placed, views.active], [[], {}, null]);
    assert.deepEqual(told(shell).pins, []);
  });

  it('on a narrow window the panel, which covers the page, steps aside until the box or the card is closed', async () => {
    const views = fakeViews();
    const shell = await opened({ views, width: 500, notes: () => notes([note(1, { place: PLACE })]) });
    ask(shell);
    assert.equal(shell.panel()!.shown, false);
    pick(shell);
    assert.equal(shell.panel()!.shown, false, 'the box is on the page');
    shell.key(ESC);
    assert.equal(views.draft, null);
    assert.equal(shell.panel()!.shown, true);
    rows(shell)[0]!.fire('click', { target: null });
    assert.equal(shell.panel()!.shown, false, 'the comment is seen');
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, true);
  });

  it('it is given up with Esc, Cancelar, the page’s own Esc, the button again or the panel’s close; links stay shut meanwhile', async () => {
    const shell = await opened({ views: fakeViews(), notes: () => notes([]) });
    const ended = (why: string): void => {
      assert.equal(pointBar(shell)!.shown, false, why);
      assert.equal(told(shell).on, false, why);
    };
    const ways: [string, () => void][] = [
      ['Esc', () => shell.key(ESC)],
      ['Cancelar', () => pointBar(shell)!.all().find((e) => e.tagName === 'BUTTON')!.click()],
      ['Esc in the page', () => pick(shell, { place: null })],
      ['the button again', () => comment(shell).click()],
    ];
    for (const [why, end] of ways) {
      ask(shell);
      end();
      ended(why);
      assert.equal(shell.panel()!.shown, true, why);
      assert.equal(shell.doc.activeElement, comment(shell), why);
    }
    ask(shell);
    shell.panel()!.all().find((e) => e.id === 'devClose')!.click();
    ended('the panel closed');
    assert.equal(shell.panel()!.shown, false);
  });

  it('a page loaded again keeps the box being written, and is told of it', async () => {
    const views = fakeViews();
    const shell = await opened({ views, notes: () => notes([]) });
    ask(shell);
    pick(shell);
    views.text = 'Half a thought';
    pick(shell, { place: { ...PLACE, path: '#other' } });
    assert.equal(views.draft.anchor.path, '#save', 'a box with words in it stays where it is');
    const before = shell.toPage.length;
    shell.fromPage({ __frame_connect: true });
    const again = shell.toPage.slice(before).find((m) => m.__open_artifacts_notes);
    assert.equal(again.on, true);
    assert.equal(again.pins[0].id, 'composer');
    assert.equal(views.text, 'Half a thought');
  });

  it('what the page answers is cut to the limits; a comment refused keeps its box, says why, and goes under the same key', async () => {
    const sent: Any[] = [];
    const keys: string[] = [];
    let ok = false;
    const views = fakeViews();
    const shell = await opened({ views, notes: () => notes([]), note: (b, key) => (keys.push(key), ok ? (sent.push(b), json({ id: 'n1', createdAt: 1 })) : json({ error: { code: 'x' } }, 500)) });
    ask(shell);
    pick(shell, { place: { path: 'p'.repeat(1001), x: 7, y: 'no', label: 'l'.repeat(900), detail: 'd'.repeat(9000), more: 1 }, at: { x: 'no' } });
    const box = views.options.notes.composer() as El;
    assert.equal(views.draft.at, null);
    assert.equal(await views.send('Long'), false);
    assert.match(box.byClass('dev-said')[0]!.textContent, /Não foi possível enviar o comentário/);
    assert.ok(views.draft);
    ok = true;
    assert.equal(await views.send('Long'), true);
    assert.equal(new Set(keys).size, 1);
    assert.deepEqual(sent[0].place, { path: '', x: 0.5, y: 0.5, label: 'l'.repeat(200), detail: 'd'.repeat(1500) });
  });

  it('pictures join the box on the page and go with its comment, not with the panel’s form', async () => {
    const sent: Any[] = [];
    const views = fakeViews();
    const shell = await opened({ views, notes: () => notes([], [], { photos: true }), upload: () => json({ result: { id: ID(1) } }), note: (b) => (sent.push(b), json({ id: 'n1', createdAt: 1 })) });
    ask(shell);
    pick(shell);
    const { files, composer } = views.options.notes;
    files([png('a')]);
    assert.equal((composer() as El).byClass('dev-photo').length, 1);
    assert.equal(chosen(shell).length, 0);
    assert.equal(await views.send('See'), true);
    assert.deepEqual(sent, [{ text: 'See', photos: [ID(1)], place: PLACE }]);
    assert.equal((composer() as El).byClass('dev-photo').length, 0);
  });

  it('Alt+C puts a comment on a page that declares no comments; where none can be written there is no button', async () => {
    const shell = await opened({ views: fakeViews(), notes: () => notes([]) });
    shell.fromPage({ __frame_connect: true });
    assert.ok(shell.toPage.find((m) => m.__frame_init)!.__frame_init.hostKeys.length >= 2, 'the page passes the key up');
    shell.fromPage({ __frame_ready: true });
    shell.key({ key: 'c', code: 'KeyC', keyCode: 67, altKey: true });
    assert.equal(told(shell).on, true);
    shell.key({ key: 'c', code: 'KeyC', keyCode: 67, altKey: true });
    assert.equal(told(shell).on, false);
    const locked = await opened({ views: fakeViews(), notes: () => notes([], [], { write: 'no_db' }) });
    assert.equal(comment(locked).shown, false);
  });

  it("Alt+C stays the panel's where the page declares no comments, though people may comment on it; a page that declares them has it", async () => {
    const press = (shell: Shell): void => shell.key({ key: 'c', code: 'KeyC', keyCode: 67, altKey: true });
    const mode = (shell: Shell): boolean | undefined => shell.toPage.filter((m) => m.__open_artifacts_comments && m.op === 'mode').at(-1)?.on;
    const cap = (): unknown => ({ threads: [] });
    const kept = await opened({ views: fakeViews(), notes: () => notes([]), comments: true, cap });
    kept.fromPage({ __frame_connect: true });
    kept.fromPage({ __frame_ready: true });
    press(kept);
    assert.equal(told(kept).on, true);
    assert.notEqual(mode(kept), true);
    const theirs = await innerShell({ dev: { duvidas: false }, comments: true, grants: ['comments'], cap });
    theirs.fromPage({ __frame_connect: true });
    theirs.fromPage({ __frame_ready: true });
    press(theirs);
    assert.equal(mode(theirs), true);
  });

  it('the notes read again, well or not, leave the form and the focus in it alone', async () => {
    let fail = false;
    const shell = await opened({ notes: () => (fail ? json({ error: { code: 'upstream_error', message: 'down' } }, 500) : notes([note(1)])) });
    const at = field(shell)!;
    at.type_('Half a note');
    const drop1 = submit(shell);
    drop1.focus();
    let reads = shell.fetched.length;
    shell.event({ t: 'db', paths: ['dev_notes/n1'] });
    await shell.until(() => shell.fetched.length > reads, 'the read');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(form(shell).all().includes(drop1), true, 'the button in focus is still there');

    at.focus();
    fail = true;
    shell.event({ t: 'db', paths: ['dev_notes/n1'] });
    await shell.until(() => state(shell) === 'Não foi possível carregar os comentários.', 'the failure');
    assert.equal(field(shell), at);
    assert.equal(at.value, 'Half a note');
    assert.equal(shell.doc.activeElement, at);
    fail = false;
    reads = shell.fetched.length;
    body(shell).all().find((e) => e.textContent === 'Tentar de novo' && e.tagName === 'BUTTON')!.click();
    await shell.until(() => rows(shell).length === 1, 'the notes again');
    assert.equal(field(shell), at);
  });
});

describe('the Dev panel looks as the Shell’s Chat pane does', () => {
  it('its colours are the Shell’s own, light and dark: that package’s styles are not loaded in the frame, so they are copied', () => {
    const css = (...at: string[]): string => readFileSync(join(import.meta.dirname, '..', '..', ...at), 'utf8');
    /** The variables of a rule's body; a colour as its numbers, however it is written. */
    const vars = (body: string): Map<string, string> => new Map([...body.matchAll(/--([\w-]+): ([^;]+);/g)].map((m) => [m[1]!.replace('open-artifacts-', ''), m[2]!.startsWith('#') ? m[2]! : m[2]!.match(/[\d.]+/g)!.join()]));
    const [light, dark] = [...css('ui', 'src', 'styles.css').matchAll(/:root[^{]*\{\s*color-scheme[^}]*\}/g)].map((m) => vars(m[0]));
    const mine = [...css('server-sdk', 'src', 'frame', 'client', 'shell.css').matchAll(/\.dev-open, \.dev-panel, \.dev-point, \.dev-slot \{[^}]*\}/g)].map((m) => vars(m[0]));
    const names = { card: 'surface', soft: 'surface-2', hover: 'hover', line: 'line', fg: 'fg', muted: 'fg-muted', accent: 'accent', 'accent-fg': 'accent-fg', 'accent-soft': 'accent-soft', danger: 'danger', warning: 'warning', success: 'success' };
    assert.ok(mine.length >= 2);
    for (const [i, theirs] of [light!, dark!].entries()) for (const [name, as] of Object.entries(names)) {
      assert.ok(theirs.get(as), as);
      assert.equal(mine[i]!.get(name), theirs.get(as), `${i ? 'dark' : 'light'} --${name}`);
    }
  });
});

describe('the Dev panel docked beside the page', () => {
  const KEY = 'open-artifacts.dev-panel.art_x';
  const start = (more: ShellOptions = {}): Promise<Shell> => innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50), ...more });
  const open = async (more: ShellOptions = {}): Promise<Shell> => {
    const shell = await start(more);
    shell.button()!.click();
    return shell;
  };
  const by = (shell: Shell, id: string): El => shell.panel()!.all().find((e) => e.id === id)!;
  const edge = (shell: Shell): El => by(shell, 'devEdge');
  /** The room taken from the page, at its right. */
  const dock = (shell: Shell): unknown => shell.root.style['--dock-right'];
  const press = (shell: Shell, key: string): boolean => {
    let kept = false;
    edge(shell).fire('keydown', { key, preventDefault: () => (kept = true) });
    return kept;
  };
  const pointer = (shell: Shell, type: string, x: number, more: Record<string, unknown> = {}): void => edge(shell).fire(type, { pointerId: 7, button: 0, clientX: x, preventDefault: () => undefined, ...more });
  const pokes = (shell: Shell): number => shell.toPage.filter((m) => m.__frame_viewport).length;
  const saved = (kept: Map<string, string>): Any => JSON.parse(kept.get(KEY) ?? 'null');

  it('opens on the right with the usual width taken from the page, says so to the page, and gives it all back closed', async () => {
    const shell = await start();
    assert.equal(dock(shell), '0px');
    const before = pokes(shell);
    shell.button()!.click();
    assert.equal(dock(shell), '420px');
    assert.equal(shell.panel()!.style.width, '420px');
    assert.equal(pokes(shell), before + 1, 'the page hears that its area changed');
    by(shell, 'devClose').click();
    assert.equal(dock(shell), '0px');
    assert.equal(pokes(shell), before + 2);
  });

  it('the edge is a separator with its limits: arrows, Home and End; the arrows move the edge itself', async () => {
    const shell = await open();
    const at = (): string[] => ['aria-valuemin', 'aria-valuenow', 'aria-valuemax'].map((n) => edge(shell).getAttribute(n)!);
    assert.equal(edge(shell).getAttribute('role'), 'separator');
    assert.equal(edge(shell).getAttribute('aria-orientation'), 'vertical');
    assert.equal(edge(shell).getAttribute('aria-controls'), 'devPanel');
    assert.equal(edge(shell).tabIndex, 0);
    assert.deepEqual(at(), ['320', '420', '768']);
    assert.equal(press(shell, 'ArrowLeft'), true);
    assert.equal(dock(shell), '444px');
    press(shell, 'ArrowRight');
    press(shell, 'Home');
    assert.deepEqual(at(), ['320', '320', '768']);
    press(shell, 'ArrowRight');
    assert.deepEqual(at(), ['320', '320', '768'], 'not below the least');
    press(shell, 'End');
    press(shell, 'ArrowLeft');
    assert.deepEqual(at(), ['320', '768', '768'], 'not past the most');
    assert.equal(press(shell, 'a'), false, 'any other key is not the edge’s');
    edge(shell).fire('dblclick');
    assert.deepEqual(at(), ['320', '420', '768']);
  });

  it('dragging: the edge keeps the pointer, the frame takes none, the width follows and is kept when let go', async () => {
    const kept = new Map<string, string>();
    const shell = await open({ kept });
    const before = pokes(shell);
    pointer(shell, 'pointerdown', 860);
    assert.equal(edge(shell).captured, 7);
    assert.ok('devDragging' in shell.root.dataset);
    pointer(shell, 'pointermove', 800);
    assert.equal(dock(shell), '480px');
    pointer(shell, 'pointermove', 700, { pointerId: 8 });
    assert.equal(dock(shell), '480px', 'another pointer is not the drag’s');
    assert.equal(saved(kept).width, 420, 'nothing kept meanwhile');
    pointer(shell, 'pointermove', 760);
    pointer(shell, 'pointerup', 760);
    pointer(shell, 'lostpointercapture', 760);
    assert.ok(!('devDragging' in shell.root.dataset));
    assert.equal(dock(shell), '520px');
    assert.equal(saved(kept).width, 520);
    assert.equal(pokes(shell), before + 1, 'the page hears of the drag once, at its end');
    pointer(shell, 'pointermove', 600);
    assert.equal(dock(shell), '520px', 'the drag is over');
  });

  it('a drag that is cancelled, or given up with Esc, leaves the width and the panel as they were; a press alone changes nothing', async () => {
    const kept = new Map<string, string>();
    const shell = await open({ kept });
    for (const end of [() => pointer(shell, 'pointercancel', 700), () => shell.key(ESC)]) {
      pointer(shell, 'pointerdown', 860);
      pointer(shell, 'pointermove', 700);
      assert.equal(dock(shell), '580px');
      end();
      assert.equal(dock(shell), '420px');
      assert.equal(shell.panel()!.shown, true);
    }
    pointer(shell, 'pointerdown', 860, { button: 2 });
    assert.ok(!('devDragging' in shell.root.dataset), 'only the main button');
    pointer(shell, 'pointerdown', 860);
    pointer(shell, 'pointerup', 860);
    assert.equal(saved(kept).width, 420);
  });

  it('at the most a smaller window has room for, a larger width chosen before stays chosen', async () => {
    const kept = new Map<string, string>();
    const shell = await open({ kept });
    for (let i = 0; i < 9; i++) press(shell, 'ArrowLeft');
    const chosen = saved(kept).width;
    assert.equal(chosen, 636);
    shell.resize(800);
    assert.equal(dock(shell), '480px');
    press(shell, 'ArrowLeft');
    press(shell, 'End');
    assert.equal(saved(kept).width, chosen);
    shell.resize(1280);
    assert.equal(dock(shell), '636px');
    shell.resize(800);
    press(shell, 'ArrowRight');
    assert.equal(saved(kept).width, 456, 'one chosen here is the one chosen');
  });

  it('a smaller window has room for less, and the width chosen is back with the room', async () => {
    const shell = await open();
    for (let i = 0; i < 8; i++) press(shell, 'ArrowLeft');
    assert.equal(dock(shell), '612px');
    shell.resize(800);
    assert.equal(dock(shell), '480px');
    assert.equal(edge(shell).getAttribute('aria-valuemax'), '480');
    shell.resize(1280);
    assert.equal(dock(shell), '612px');
  });

  it('a narrow window: over the page, whole, with its close button and without what needs room beside it', async () => {
    const shell = await open();
    edge(shell).focus();
    shell.resize(759);
    assert.equal(dock(shell), '0px');
    assert.ok('narrow' in shell.panel()!.dataset);
    assert.equal(shell.panel()!.style.width, '');
    assert.equal(edge(shell).shown, false);
    assert.equal(by(shell, 'devClose').shown, true);
    assert.equal(by(shell, 'devClose').textContent, 'Ver o app', 'the way back to the page');
    assert.match(by(shell, 'devClose').getAttribute('aria-label')!, /^Ver o app/);
    assert.equal(shell.doc.activeElement, shell.panel(), 'the focus is not left on what went');
    shell.resize(760);
    assert.equal(by(shell, 'devClose').textContent, '', 'the cross alone');
    assert.equal(by(shell, 'devClose').getAttribute('aria-label'), 'Fechar o painel Dev');
    assert.equal(dock(shell), '420px');
    assert.equal(edge(shell).shown, true);
  });

  it('every button has a name, and those without words a tooltip', async () => {
    const shell = await open();
    for (const id of ['devClose']) {
      assert.ok(by(shell, id).title, id);
      assert.equal(by(shell, id).getAttribute('aria-label'), by(shell, id).title, id);
    }
    assert.ok(edge(shell).title);
  });

  it('loaded again: open as it was left, with its width and tab, and the focus not taken', async () => {
    const kept = new Map<string, string>();
    const shell = await open({ kept });
    press(shell, 'ArrowLeft');
    by(shell, 'devTab-notas').click();

    const again = await start({ kept });
    await again.until(() => again.panel()?.shown === true, 'the panel');
    assert.equal(dock(again), '444px');
    assert.equal(by(again, 'devTab-notas').getAttribute('aria-selected'), 'true');
    assert.equal(again.doc.activeElement, null, 'the page being loaded keeps the focus');
    by(again, 'devClose').click();

    const closed = await start({ kept });
    assert.equal(closed.panel()!.shown, false, 'closed by the person, it stays closed');
    assert.equal(dock(closed), '0px');
    closed.button()!.click();
    assert.equal(dock(closed), '444px');
  });

  it('no button for the side, the text size or the most width, and what an earlier version kept of them changes nothing', async () => {
    const kept = new Map([[KEY, JSON.stringify({ open: true, side: 'left', width: 500, wide: true, font: 4, tab: 'voce' })]]);
    const shell = await start({ kept });
    await shell.until(() => shell.panel()?.shown === true, 'the panel');
    for (const id of ['devSide', 'devSmaller', 'devLarger', 'devWide']) assert.equal(shell.panel()!.all().some((e) => e.id === id), false, id);
    assert.equal(shell.panel()!.style.fontSize, undefined, 'the text size is the stylesheet’s, from the width');
    assert.equal(dock(shell), '500px');
    assert.equal(shell.root.style['--dock-left'], undefined);
    press(shell, 'ArrowLeft');
    assert.deepEqual(Object.keys(saved(kept)).sort(), ['open', 'tab', 'width']);
  });

  it('loaded again on a narrow window it stays closed, not over the whole page; with room it comes back', async () => {
    const kept = new Map<string, string>();
    await open({ kept });
    const narrow = await start({ kept, width: 500 });
    assert.equal(narrow.panel()!.shown, false);
    assert.equal(narrow.button()!.shown, true);
    const again = await start({ kept });
    await again.until(() => again.panel()?.shown === true, 'the panel');
  });

  it('over the whole page it takes the focus from what it covers, and Esc closes it wherever the focus is', async () => {
    const shell = await open();
    shell.doc.activeElement = null;
    shell.resize(500);
    assert.equal(shell.doc.activeElement, shell.panel());
    shell.doc.activeElement = null;
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    shell.button()!.click();
    shell.fromPage({ __frame_escape: true });
    assert.equal(shell.panel()!.shown, false, 'an Esc the page passes on closes it too');
    shell.resize(1280);
    shell.button()!.click();
    shell.doc.activeElement = null;
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, true, 'beside the page, an Esc elsewhere is not the panel’s');
  });

  it('a panel the server takes away gives the page its room back, and is not kept as closed', async () => {
    const kept = new Map<string, string>();
    let refuse = false;
    const shell = await open({ kept, duvidas: (url) => (refuse ? json({}, 403) : pagesOf(() => [ask(1)], 50)(url)) });
    await shell.until(() => asks(shell).length === 1, 'the list');
    refuse = true;
    shell.event({ kind: 'db', path: 'duvidas/q1' });
    by(shell, 'devTab-notas').click();
    by(shell, 'devTab-voce').click();
    await shell.until(() => !shell.panel()!.shown, 'the refusal');
    assert.equal(dock(shell), '0px');
    assert.equal(saved(kept).open, true);
  });

  it('storage that is blocked, or holds something else, changes nothing of how it works', async () => {
    const blocked = await open({ kept: null });
    press(blocked, 'ArrowLeft');
    assert.equal(dock(blocked), '444px');
    for (const bad of ['{', 'null', '7', '{"open":"yes","side":"top","width":9000,"font":2.5,"tab":"x","wide":1}', '{"width":null,"font":-1}']) {
      const shell = await start({ kept: new Map([[KEY, bad]]) });
      assert.equal(shell.panel()!.shown, false, bad);
      shell.button()!.click();
      assert.equal(dock(shell), '420px', bad);
      assert.equal(by(shell, 'devTab-voce').getAttribute('aria-selected'), 'true', bad);
    }
  });

  it('Esc that ends a word being composed leaves the panel open', async () => {
    const shell = await open();
    shell.key({ ...ESC, isComposing: true });
    shell.key({ ...ESC, keyCode: 229 });
    assert.equal(shell.panel()!.shown, true);
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
  });

  it('a list drawn again, or a tab come back to, is scrolled as it was', async () => {
    const shell = await open();
    await shell.until(() => asks(shell).length === 1, 'the list');
    const body = shell.panel()!.byClass('dev-body')[0]!;
    body.scrollTop = 130;
    by(shell, 'devTab-notas').click();
    body.scrollTop = 0;
    by(shell, 'devTab-voce').click();
    await shell.until(() => asks(shell).length === 1, 'the list again');
    assert.equal(body.scrollTop, 130);
  });
});

describe('inner shell: comments on a page that declares none', () => {
  const ANCHOR = { path: 'main > p:nth-of-type(2)', x: 0.5, y: 0.25 };
  const compose = (shell: Shell, id: string, more: Record<string, unknown> = {}): void =>
    shell.fromPage({ __frame_cap: true, cap: 'comments', id, method: 'compose', args: [{ anchor: ANCHOR, at: { x: 10, y: 20 }, label: 'p "Due"', click: true, ...more }], brokerGen: 3 });
  const answer = (shell: Shell, id: string): Any => shell.toPage.find((m) => m.__frame_cap_r && m.id === id);
  const start = async (views: Views, calls: Any[], grants: string[] = []): Promise<Shell> => {
    const shell = await innerShell({
      views, comments: true, grants, outer: { draws: ['comments'] },
      cap: (body) => (calls.push(body), body.method === 'list' ? { threads: [] } : { status: 'sent' }),
    });
    shell.fromPage({ __frame_connect: true });
    shell.fromPage({ __frame_ready: true });
    return shell;
  };

  it('the bar has the Comments button; in comment mode a click on an element opens the composer there', async () => {
    const views = fakeViews();
    const calls: Any[] = [];
    const shell = await start(views, calls);
    const reported = (): Any => shell.toOuter.filter((m) => m.openArtifacts === 'chrome_report').at(-1)?.report?.comments;
    assert.equal(reported().available, true);
    // Only the person's own mode lets the page name a place, and nothing else of `comments` is the page's.
    compose(shell, 'early');
    await shell.until(() => !!answer(shell, 'early'), 'the refusal');
    assert.equal(answer(shell, 'early').error.code, 'not_granted');
    assert.equal(views.draft === null, true, 'no composer');
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
    assert.equal(reported().on, true);
    compose(shell, 'scripted', { click: false });
    shell.fromPage({ __frame_cap: true, cap: 'comments', id: 'list', method: 'list', args: [{}], brokerGen: 3 });
    compose(shell, 'click');
    await shell.until(() => !!answer(shell, 'click'), 'the composer');
    assert.equal(answer(shell, 'scripted').error.code, 'not_granted');
    assert.equal(answer(shell, 'list').error.code, 'not_granted');
    assert.deepEqual(answer(shell, 'click').result, { opened: true });
    assert.deepEqual(views.draft.anchor, ANCHOR);
    // Its pin goes where the page says the element is.
    shell.fromPage({ __open_artifacts_comments_placed: true, map: { composer: { x: 10, y: 20 } } });
    assert.deepEqual(views.placed, { composer: { x: 10, y: 20 } });
  });

  it('what the person sends to the agent goes straight there: only a page that declares comments is asked first', async () => {
    const asked = (shell: Shell): Any[] => shell.toPage.filter((m) => m.__open_artifacts_comments && m.op === 'send');
    const [views, calls] = [fakeViews(), [] as Any[]];
    const shell = await start(views, calls);
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
    assert.deepEqual({ ...(await views.bridge.sendToAgent({ text: 'Private words' })) }, { status: 'sent' });
    assert.equal(asked(shell).length, 0);
    assert.deepEqual(calls.filter((c) => c.method === 'sendToAgent').map((c) => [c.shell, c.args[0].text]), [[true, 'Private words']]);
    const theirs = fakeViews();
    const declared = await start(theirs, [], ['comments']);
    declared.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
    void theirs.bridge.sendToAgent({ text: 'Hello' });
    assert.equal(asked(declared)[0].payload.text, 'Hello');
  });

  describe('turned off (`comments: false`) while the page is open', () => {
    const THREAD = { id: 't1', anchor: ANCHOR, label: 'p "Due"', resolved: false, agent: null, messages: [{ id: 'm1', author: { kind: 'person', name: 'Ann' }, text: 'Late', at: '2026-01-01T00:00:00Z' }] };
    const reported = (shell: Shell): Any => shell.toOuter.filter((m) => m.openArtifacts === 'chrome_report').at(-1)?.report?.comments;
    const modes = (shell: Shell): Any[] => shell.toPage.filter((m) => m.__open_artifacts_comments && m.op === 'mode').map((m) => m.on);
    const lists = (shell: Shell): Any[] => shell.toPage.filter((m) => m.__open_artifacts_comments && m.op === 'threads').map((m) => m.threads.length);
    const open = async (views: Views, more: ShellOptions = {}): Promise<Shell> => {
      const shell = await innerShell({ views, comments: true, outer: { draws: ['comments'] }, cap: () => ({ threads: [THREAD] }), ...more });
      shell.fromPage({ __frame_connect: true });
      shell.fromPage({ __frame_ready: true });
      await shell.until(() => views.threads.length === 1, 'the thread');
      return shell;
    };
    const turn = (shell: Shell, available: boolean, brokerGen: number): void => {
      shell.session.comments = { available, count: 0 };
      shell.event({ t: 'rewired', brokerGen, caps: [], reason: 'files' });
    };

    it('comment mode, the list and the open card go; the page has its clicks back, also after it loads again', async () => {
      const views = fakeViews();
      const shell = await open(views);
      shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
      shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_list', open: true });
      shell.fromPage({ __open_artifacts_comments_placed: true, map: { t1: { x: 10, y: 20 } } });
      views.draft = { anchor: ANCHOR };
      assert.deepEqual([modes(shell).at(-1), views.mode, views.listOpen], [true, true, true]);
      turn(shell, false, 4);
      await shell.until(() => reported(shell).available === false, 'the button to go');
      assert.deepEqual(reported(shell), { available: false, on: false, open: false, count: 0, pageButton: false });
      assert.equal(modes(shell).at(-1), false, 'the page is told');
      assert.deepEqual([views.mode, views.listOpen, views.draft, views.active, views.placed, views.threads], [false, false, null, null, {}, []]);
      assert.equal(lists(shell).at(-1), 0, 'the page keeps no pins');
      const said = modes(shell).length;
      shell.fromPage({ __frame_connect: true });
      assert.equal(modes(shell).length, said, 'the page that loads again is not put in comment mode');
      // Nothing opens them again: not the bar, not the page.
      shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
      shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_list', open: true });
      shell.fromPage({ __frame_comments_request: true, show: true });
      assert.deepEqual([modes(shell).length, views.mode, views.listOpen], [said, false, false]);
    });

    it('a list of threads on its way when they are turned off is not kept or given to the page', async () => {
      const views = fakeViews();
      let hold = false;
      const held: (() => void)[] = [];
      const shell = await open(views, { cap: () => (hold ? new Promise((resolve) => held.push(() => resolve({ threads: [THREAD, THREAD] }))) : { threads: [THREAD] }) });
      hold = true;
      shell.event({ t: 'comments' });
      await shell.until(() => held.length === 1, 'the read');
      turn(shell, false, 4);
      await shell.until(() => reported(shell).available === false, 'the button to go');
      held[0]!();
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(views.threads, []);
      assert.equal(lists(shell).at(-1), 0);
      assert.equal(reported(shell).count, 0);
    });

    it('turned on again: the button, and the threads read anew, comment mode off', async () => {
      const views = fakeViews();
      const shell = await open(views);
      shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
      turn(shell, false, 4);
      await shell.until(() => reported(shell).available === false, 'the button to go');
      turn(shell, true, 5);
      await shell.until(() => reported(shell).available === true && views.threads.length === 1, 'the comments');
      assert.deepEqual([reported(shell).on, reported(shell).count, modes(shell).at(-1)], [false, 1, false]);
    });

    it('with no bar around it, the views’ own Comments button goes and comes back too', async () => {
      const views = fakeViews();
      const shell = await open(views, { outer: undefined });
      assert.equal(!!views.host!.hidden, false);
      turn(shell, false, 4);
      await shell.until(() => views.host!.hidden === true, 'the button to go');
      turn(shell, true, 5);
      await shell.until(() => views.host!.hidden === false, 'the button to come back');
    });

    it('a list of threads started before turning off and back on does not replace the newer list', async () => {
      const views = fakeViews();
      const STALE = { ...THREAD, id: 'stale', messages: [{ ...THREAD.messages[0]!, text: 'Old' }] };
      const FRESH = { ...THREAD, id: 'fresh', messages: [{ ...THREAD.messages[0]!, text: 'New' }] };
      let step = 0;
      let releaseStale: (() => void) | undefined;
      const shell = await open(views, {
        cap: () => {
          step += 1;
          if (step === 1) return { threads: [THREAD] };
          if (step === 2) return new Promise((resolve) => { releaseStale = () => resolve({ threads: [STALE, STALE] }); });
          return { threads: [FRESH] };
        },
      });
      // Fetch #2 starts while comments are on and hangs.
      shell.event({ t: 'comments' });
      await shell.until(() => !!releaseStale, 'the stale read');
      // Turn off, then back on (fetch #3 resolves with FRESH).
      turn(shell, false, 4);
      await shell.until(() => reported(shell).available === false, 'the button to go');
      turn(shell, true, 5);
      await shell.until(() => reported(shell).available === true && views.threads.some((t) => t.id === 'fresh'), 'the fresh read');
      // Late arrival of fetch #2 must be ignored.
      releaseStale!();
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(views.threads.map((t) => t.id), ['fresh']);
      assert.equal(lists(shell).at(-1), 1);
      assert.equal(reported(shell).count, 1);
      const lastThreads = shell.toPage.filter((m) => m.__open_artifacts_comments && m.op === 'threads').at(-1)?.threads;
      assert.deepEqual(lastThreads, [{ id: 'fresh', anchor: ANCHOR, resolved: false, active: false }]);
    });

    it('a newer fetch (empty list or error) is not overwritten by an older in-flight list', async () => {
      const views = fakeViews();
      const STALE = { ...THREAD, id: 'stale' };
      const pending: (() => void)[] = [];
      let mode: 'init' | 'hold' | 'empty' | 'fail' = 'init';
      const shell = await open(views, {
        cap: () => {
          if (mode === 'init') return { threads: [THREAD] };
          if (mode === 'hold') return new Promise((resolve) => pending.push(() => resolve({ threads: [STALE] })));
          if (mode === 'empty') return { threads: [] };
          return Promise.reject(new Error('network error'));
        },
      });
      // Case 1: older fetch held, newer fetch fails -> older must not overwrite current THREAD.
      mode = 'hold';
      shell.event({ t: 'comments' });
      await shell.until(() => pending.length === 1, 'the first held read');
      mode = 'fail';
      shell.event({ t: 'comments' });
      await new Promise((r) => setTimeout(r, 30));
      pending.shift()!();
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(views.threads.map((t) => t.id), ['t1']);
      assert.equal(reported(shell).count, 1);
      // Case 2: older fetch held, newer fetch returns legitimate empty list -> empty list stays.
      mode = 'hold';
      shell.event({ t: 'comments' });
      await shell.until(() => pending.length === 1, 'the second held read');
      mode = 'empty';
      shell.event({ t: 'comments' });
      await shell.until(() => views.threads.length === 0, 'the empty list');
      pending.shift()!();
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(views.threads, []);
      assert.equal(lists(shell).at(-1), 0);
      assert.equal(reported(shell).count, 0);
    });
  });
});

describe('the Dev panel in a browser window of its own', () => {
  const BAR = ['saved', 'actions', 'formats', 'shareNotice', 'peers', 'dev'];
  const by = (panel: El, id: string): El => panel.all().find((e) => e.id === id)!;
  const dock = (shell: Shell): unknown => shell.root.style['--dock-right'];
  const told = (panel: El): string => panel.byClass('dev-told')[0]!.textContent;
  /** The panel open beside the page, with its questions read. */
  const docked = async (more: ShellOptions = {}): Promise<Shell> => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1), ask(2)], 50), ...more });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 2, 'the questions');
    return shell;
  };
  /** The same, then in its own window. */
  const apart = async (more: ShellOptions = {}): Promise<{ shell: Shell; popup: Popup; panel: El }> => {
    const shell = await docked(more);
    const panel = shell.panel()!;
    by(panel, 'devAway').click();
    assert.equal(shell.popups.length, 1);
    return { shell, popup: shell.popups[0]!, panel };
  };

  it('opens an empty window with the very same panel in it; the page has its whole width back', async () => {
    const shell = await docked();
    const panel = shell.panel()!;
    const away = by(panel, 'devAway');
    assert.equal(away.shown, true);
    assert.deepEqual([away.tagName, away.type, away.getAttribute('aria-label'), away.title], ['BUTTON', 'button', 'Abrir em outra janela', 'Abrir em outra janela']);
    const row = asks(shell)[0]!;
    panel.byClass('dev-body')[0]!.scrollTop = 120;
    const read = shell.fetched.length;
    assert.equal(dock(shell), '420px');
    away.click();
    const popup = shell.popups[0]!;
    assert.deepEqual([popup.asked[0], popup.asked[2]], ['', 'popup,width=1280,height=700'], 'no address, so nothing of the page’s own is in it; no taller than the screen');
    assert.match(String(popup.asked[1]), /^dev-\w{20}$/, 'a name no page can guess');
    assert.equal(shell.panel(), undefined, 'no longer in the page’s window');
    assert.equal(popup.panel(), panel, 'the same element, not another');
    assert.equal(panel.byClass('dev-ask')[0], row, 'with what was drawn in it');
    assert.equal(panel.byClass('dev-body')[0]!.scrollTop, 120, 'scrolled as it was');
    assert.equal(shell.fetched.length, read, 'and nothing read again');
    assert.equal(dock(shell), '0px');
    assert.equal(panel.style.width, '', 'as wide as its window');
    assert.equal(panel.dataset.window, '');
    assert.equal(by(panel, 'devEdge').shown, false);
    assert.equal(away.shown, false);
    assert.equal(popup.doc.activeElement, panel, 'the focus went with it');
    assert.equal(popup.doc.title, 'Dev: Notes');
    assert.equal(popup.root.lang, 'pt-BR');
    assert.deepEqual(popup.head.all().map((e) => [e.tagName, (e as Any).rel, (e as Any).href]), [['LINK', 'stylesheet', `${HERE}/f/art_x/shell.css`]]);
  });

  it('“Voltar para o lado da página” closes the window and puts the panel back as it was, the focus in it', async () => {
    const { shell, popup, panel } = await apart();
    const back = by(panel, 'devClose');
    assert.equal(back.textContent, 'Voltar para o lado da página');
    assert.equal(back.getAttribute('aria-label'), 'Voltar para o lado da página');
    by(panel, 'devTab-andamento').click();
    back.click();
    assert.equal(popup.win.closed, true);
    assert.equal(shell.panel(), panel);
    assert.equal(panel.shown, true);
    assert.equal(dock(shell), '420px');
    assert.equal(panel.style.width, '420px');
    assert.equal(panel.dataset.window, undefined);
    assert.equal(shell.doc.activeElement, panel);
    assert.equal(back.textContent, '', 'the cross again');
    assert.equal(back.getAttribute('aria-label'), 'Fechar o painel Dev');
    assert.equal(by(panel, 'devAway').shown, true);
    assert.equal(by(panel, 'devTab-andamento').getAttribute('aria-selected'), 'true', 'the tab it was on');
    // And away once more, in another window.
    by(panel, 'devAway').click();
    assert.equal(shell.popups[1]!.panel(), panel);
  });

  it('closed by the person, or left with the page: beside the page again, what was typed still there', async () => {
    const { shell, popup, panel } = await apart({ duvidas: pagesOf(() => [ask(1, { sha256: 'a'.repeat(64) }), ask(2)], 50) });
    const field = (): El => panel.all().find((e) => e.tagName === 'TEXTAREA')!;
    field().type_('Half an answer');
    popup.close();
    assert.equal(shell.panel(), panel);
    assert.equal(dock(shell), '420px');
    assert.equal(field().value, 'Half an answer');
    assert.equal(shell.doc.activeElement === panel, false, 'the page keeps the focus it had');
    by(panel, 'devAway').click();
    shell.leave();
    assert.equal(shell.popups[1]!.win.closed, true, 'the window does not outlive the page that runs it');
  });

  for (const how of ['null', 'throws'] as const) it(`a window that is not opened (${how}) is said in the panel, which stays where it is`, async () => {
    const shell = await docked({ noWindows: how });
    const panel = shell.panel()!;
    assert.equal(told(panel), '');
    by(panel, 'devAway').click();
    assert.match(told(panel), /^A janela não abriu: .+ O painel continua aqui\.$/);
    assert.equal(panel.byClass('dev-told')[0]!.getAttribute('role'), 'alert');
    assert.equal(shell.panel(), panel);
    assert.equal(dock(shell), '420px');
    assert.equal(asks(shell).length, 2);
  });

  it('what changes is shown there as it happens, and an answer given there is written', async () => {
    let list = [ask(1, { sha256: 'a'.repeat(64) })];
    const { shell, popup, panel } = await apart({
      duvidas: pagesOf(() => (list.length === 1 ? [...list, ask(2)] : list), 50),
      answer: () => {
        list = [ask(2), ask(3), ask(4)];
        return json({ ok: true });
      },
    });
    const option = panel.byClass('dev-ask')[0]!.all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes('Yes 1'))!;
    option.click();
    assert.equal(shell.waits(), 1);
    // The page's window hidden behind another is nothing to the panel's own.
    shell.hide();
    assert.equal(shell.waits(), 1);
    shell.elapse();
    await shell.until(() => shell.answers.length === 1, 'the answer');
    assert.equal(shell.answers[0].answer, 'Yes 1');
    await shell.until(() => popup.panel()!.byClass('dev-ask').length === 3, 'the list as it is now');
  });

  it('a ready answer does not go by itself while its own window is out of sight', async () => {
    const { shell, popup, panel } = await apart({ duvidas: pagesOf(() => [ask(1, { sha256: 'a'.repeat(64) }), ask(2)], 50) });
    panel.byClass('dev-ask')[0]!.all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes('Yes 1'))!.click();
    popup.hide();
    assert.equal(shell.waits(), 0);
    assert.deepEqual(shell.answers, []);
  });

  it('the bar is told the window’s name, to bring it to the front; pressed, no second one is opened', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50), outer: { draws: BAR } });
    await shell.until(() => shell.reportedDev()?.waiting === 1, 'the report');
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    const panel = shell.panel()!;
    by(panel, 'devAway').click();
    const popup = shell.popups[0]!;
    assert.deepEqual(shell.reportedDev(), { open: false, window: popup.win.name, waiting: 1 });
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: true });
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev' });
    assert.equal(popup.focused, 2);
    assert.equal(shell.popups.length, 1);
    popup.close();
    assert.deepEqual(shell.reportedDev(), { open: true, waiting: 1 });
    by(panel, 'devAway').click();
    shell.fromOuter({ openArtifacts: 'chrome_cmd', cmd: 'dev', open: false });
    assert.equal(shell.popups[1]!.win.closed, true);
    assert.deepEqual(shell.reportedDev(), { open: false, waiting: 1 });
    assert.equal(panel.shown, false);
  });

  it('with no bar, the corner button says where the panel is and brings it to the front', async () => {
    const { shell, popup } = await apart();
    const button = shell.button()!;
    assert.equal(button.shown, true);
    assert.match(button.textContent, /^Dev em outra janela/);
    assert.match(button.getAttribute('aria-label')!, /^Dev: mostrar a janela do painel/);
    button.click();
    assert.equal(popup.focused, 1);
    popup.close();
    assert.equal(button.shown, false);
    assert.equal(button.textContent.startsWith('Dev em outra'), false);
    // A window that went without saying so: the button brings the panel back.
    by(shell.panel()!, 'devAway').click();
    shell.popups[1]!.win.closed = true;
    assert.equal(shell.panel(), undefined);
    button.click();
    assert.equal(shell.panel()!.shown, true);
    assert.equal(dock(shell), '420px');
  });

  it('taken away by the server, the window closes and keeps nothing of what it showed', async () => {
    const { shell, popup, panel } = await apart();
    delete shell.session.dev;
    shell.event({ t: 'rewired', brokerGen: 4, caps: [], reason: 'files' });
    await shell.until(() => popup.win.closed, 'the window to close');
    assert.equal(popup.panel(), undefined);
    assert.equal(panel.shown, false);
    assert.equal(panel.byClass('dev-ask').length, 0);
    assert.equal(dock(shell), '0px');
  });

  it('Esc does not close it; “Comentar na página” there says to go to the page, and Esc gives it up', async () => {
    const { shell, popup, panel } = await apart({ views: fakeViews(), notes: () => json({ open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos: false }) });
    popup.key(ESC);
    assert.equal(popup.win.closed, false);
    shell.key(ESC);
    assert.equal(popup.win.closed, false, 'nor does Esc in the page');
    shell.fromPage({ __frame_ready: true });
    by(panel, 'devComment').click();
    const asked = (): Any => shell.toPage.filter((m) => m.__open_artifacts_notes).at(-1);
    assert.equal(asked().on, true);
    assert.match(told(panel), /janela da página/);
    popup.key(ESC);
    assert.equal(asked().on, false);
    assert.equal(told(panel), '');
    popup.key({ key: 'c', altKey: true, keyCode: 67, code: 'KeyC' });
    assert.equal(asked().on, true);
  });

  it('narrow or wide, it fills its window; the page’s own width is nothing to it', async () => {
    const { shell, popup, panel } = await apart();
    shell.resize(500);
    assert.equal(panel.shown, true);
    assert.equal(by(panel, 'devClose').textContent, 'Voltar para o lado da página');
    popup.resize(400);
    assert.equal(panel.shown, true);
    assert.equal(panel.style.width, '');
    assert.equal(dock(shell), '0px');
  });
});

describe('the Dev panel: pictures in an answer, and texts over the limit', () => {
  const LIMIT = 40_000;
  const ID = (n: number): string => String(n).repeat(32);
  const png = (name: string): File => new File([name], `${name}.png`, { type: 'image/png' });
  const notes = (photos: boolean): Response => json({ open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos });
  const inPanel = (shell: Shell): El => shell.panel() ?? shell.popups.at(-1)!.panel()!;
  const cardOf = (shell: Shell, id: string): El => inPanel(shell).all().find((e) => e.dataset.devKey === `card:${id}`)!;
  const keyed = (shell: Shell, key: string): El | undefined => inPanel(shell).all().find((e) => e.dataset.devKey === key);
  const field = (shell: Shell, id = 'q1'): El => keyed(shell, `field:${id}`)!;
  const send = (shell: Shell, id = 'q1'): El => keyed(shell, `send:${id}`)!;
  const said = (shell: Shell, id = 'q1'): string => cardOf(shell, id).byClass('dev-said')[0]!.textContent;
  const limit = (shell: Shell, id = 'q1'): El => cardOf(shell, id).byClass('dev-limit')[0]!;
  const photos = (shell: Shell, id = 'q1'): El[] => cardOf(shell, id).byClass('dev-photo');
  const posts = (shell: Shell): string[] => shell.fetched.filter((f) => f.method === 'POST').map((f) => f.path.split('?')[0]!);
  const paste = (shell: Shell, files: File[], id = 'q1', types = ['Files']): boolean => {
    let prevented = false;
    cardOf(shell, id).byClass('dev-answer')[0]!.fire('paste', { clipboardData: { files, types }, preventDefault: () => (prevented = true) });
    return prevented;
  };
  /** Open on questions q1 and q2, which can be answered, with the notes read (so it is known whether pictures are taken). */
  async function opened(more: ShellOptions = {}, photosOn = true): Promise<Shell & { list: Ask[] }> {
    const list = [ask(1, { sha256: 'a'.repeat(64) }), ask(2, { sha256: 'b'.repeat(64) })];
    const answer = (b: Any): Response => {
      list.splice(list.findIndex((q) => q.id === b.id), 1);
      return json({ id: b.id, answeredAt: 1 });
    };
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => pagesOf(() => list, 50)(url), notes: () => notes(photosOn), answer, ...more });
    shell.button()!.click();
    await shell.until(() => !!cardOf(shell, 'q2') && shell.fetched.some((f) => f.path === 'dev/notes'), 'the questions');
    await new Promise((r) => setTimeout(r, 20));
    return Object.assign(shell, { list });
  }
  /** The agent changes something: the list is drawn again. */
  async function redrawn(shell: Shell): Promise<void> {
    const was = cardOf(shell, 'q2');
    shell.event({ t: 'db', paths: ['duvidas/q2'] });
    await shell.until(() => cardOf(shell, 'q2') !== was, 'the list drawn again');
  }

  for (const where of ['beside the page', 'in a window of its own'] as const) {
    it(`${where}: pictures picked, pasted and dropped stay while the list is drawn again, and go with the answer`, async () => {
      const up: string[] = [];
      const shell = await opened({ upload: async (file) => (up.push(await file.text()), json({ result: { id: ID(up.length) } })) });
      if (where !== 'beside the page') inPanel(shell).all().find((e) => e.id === 'devAway')!.click();
      const add = keyed(shell, 'photo:q1')!;
      assert.deepEqual([add.textContent, add.shown, add.getAttribute('aria-label')], ['Adicionar foto', true, 'Adicionar foto à resposta para: Question 1?']);
      const pick = cardOf(shell, 'q1').all().find((e) => e.tagName === 'INPUT')! as El & { files: File[] };
      pick.files = [png('a')];
      pick.fire('change');
      assert.equal(paste(shell, [png('b')]), true);
      assert.equal(paste(shell, []), false, 'text pastes as ever');
      assert.equal(paste(shell, [png('sheet')], 'q1', ['text/plain', 'Files']), false, 'text that comes with its picture too');
      inPanel(shell).fire('drop', { dataTransfer: { files: [png('c')], types: ['Files'] }, target: field(shell), preventDefault: () => undefined });
      assert.deepEqual([photos(shell).length, photos(shell, 'q2').length], [3, 0]);
      photos(shell)[1]!.all().find((e) => e.tagName === 'BUTTON')!.click();
      field(shell).type_('This one');
      await redrawn(shell);
      assert.deepEqual([photos(shell).length, field(shell).value], [2, 'This one']);
      assert.deepEqual(posts(shell), [], 'nothing goes before it is sent');
      send(shell).click();
      await shell.until(() => shell.answers.length === 1, 'the answer');
      assert.deepEqual(up, ['a', 'c']);
      assert.deepEqual(shell.answers, [{ id: 'q1', answer: 'This one', if_match: 'a'.repeat(64), photos: [ID(1), ID(2)] }]);
      await shell.until(() => !cardOf(shell, 'q1'), 'the question gone');
      assert.equal(inPanel(shell).byClass('dev-left').length, 0, 'sent: nothing is left over');
    });
  }

  it('a picture that fails, or that the server refuses, stops the answer and keeps everything for the next try', async () => {
    let up = 0;
    let refuse = false;
    const shell = await opened({
      upload: () => (++up === 1 ? json({ error: { code: 'quota_exceeded', message: 'full' } }) : json({ result: { id: ID(up) } })),
      answer: () => (refuse ? json({ error: { code: 'photo_refused', message: 'no' } }, 400) : json({ id: 'q1', answeredAt: 1 })),
    });
    paste(shell, [png('a')]);
    send(shell).click();
    assert.match(said(shell), /Escreva também a resposta/);
    field(shell).type_('Look');
    send(shell).click();
    await shell.until(() => /Não foi possível enviar a foto 1\. A resposta ainda não foi gravada/.test(said(shell)), 'the failure');
    assert.deepEqual([shell.answers.length, field(shell).value, photos(shell).length, field(shell).disabled, keyed(shell, 'photo:q1')!.disabled], [0, 'Look', 1, false, false]);
    refuse = true;
    send(shell).click();
    await shell.until(() => /Uma foto não foi aceita/.test(said(shell)), 'the refusal');
    refuse = false;
    send(shell).click();
    await shell.until(() => shell.answers.length === 2, 'the answer');
    assert.deepEqual(shell.answers.map((a) => a.photos), [[ID(2)], [ID(3)]], 'refused, it goes up again');
  });

  it('the list drawn again while a picture goes up: the card still says so and takes nothing, and the answer goes once', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const shell = await opened({ upload: async () => (await held, json({ result: { id: ID(1) } })) });
    paste(shell, [png('a')]);
    field(shell).type_('Look');
    send(shell).click();
    await redrawn(shell);
    assert.equal(said(shell), 'Gravando…');
    assert.deepEqual([field(shell).value, field(shell).disabled, send(shell).disabled, keyed(shell, 'photo:q1')!.disabled, photos(shell).length], ['Look', true, true, true, 1]);
    paste(shell, [png('b')]);
    assert.equal(photos(shell).length, 1);
    release();
    await shell.until(() => !cardOf(shell, 'q1'), 'the question gone');
    assert.deepEqual(shell.answers.map((a) => a.photos), [[ID(1)]]);
  });

  it('beginning to add a picture stops a ready answer about to go; chosen again, it takes the picture along', async () => {
    const shell = await opened({ upload: () => json({ result: { id: ID(1) } }) });
    const pick = (): void => keyed(shell, 'pick:0:q1')!.click();
    pick();
    assert.equal(shell.waits(), 1);
    keyed(shell, 'photo:q1')!.click();
    assert.equal(shell.waits(), 0);
    assert.match(said(shell), /ainda não foi enviada/);
    pick();
    paste(shell, [png('a')]);
    assert.equal(shell.waits(), 0);
    pick();
    assert.match(cardOf(shell, 'q1').byClass('dev-wait')[0]!.textContent, /com 1 foto/);
    shell.elapse();
    await shell.until(() => shell.answers.length === 1, 'the answer');
    assert.deepEqual(shell.answers[0].photos, [ID(1)]);
  });

  it('where the artifact keeps no files there is no button, a picture pasted is answered in words, and the text still goes', async () => {
    const shell = await opened({}, false);
    assert.equal(keyed(shell, 'photo:q1')!.shown, false);
    paste(shell, [png('a')]);
    assert.match(said(shell), /A resposta vai só com o texto/);
    field(shell).type_('Words');
    send(shell).click();
    await shell.until(() => shell.answers.length === 1, 'the answer');
    assert.deepEqual(shell.answers[0], { id: 'q1', answer: 'Words', if_match: 'a'.repeat(64) });
  });

  it('an answer over the limit stays whole, says how much to take out, and is not sent until it fits', async () => {
    const shell = await opened({ upload: () => json({ result: { id: ID(1) } }) });
    assert.equal((field(shell) as Any).maxLength, undefined, 'the field itself cuts nothing');
    // There from the start and empty, so a screen reader reads what comes.
    assert.deepEqual([limit(shell).shown, limit(shell).textContent, limit(shell).all().some((e) => e.getAttribute('role') === 'status')], [true, '', true]);
    const long = 'a'.repeat(LIMIT + 1234);
    paste(shell, [png('a')]);
    field(shell).type_(`${long}  `);
    const check = (): void => {
      assert.equal(limit(shell).textContent, 'O texto está longo demais para enviar. Ele está inteiro aqui: nada foi cortado. São 41.234 caracteres, e cabem 40.000: tire 1.234.');
      assert.equal(field(shell).value, `${long}  `);
      assert.equal(field(shell).getAttribute('aria-invalid'), 'true');
      const about = limit(shell).all().find((e) => e.id === field(shell).getAttribute('aria-describedby'))!;
      assert.match(about.textContent, /tire 1\.234/);
      assert.equal(send(shell).getAttribute('aria-disabled'), 'true');
    };
    check();
    send(shell).click();
    field(shell).fire('keydown', { key: 'Enter', ctrlKey: true, preventDefault: () => undefined });
    assert.match(said(shell), /Nada foi enviado\. Tire 1\.234 caracteres/);
    await redrawn(shell);
    check();
    assert.deepEqual(posts(shell), [], 'neither the text nor its picture went');
    field(shell).type_('a'.repeat(LIMIT));
    assert.deepEqual([limit(shell).textContent, field(shell).getAttribute('aria-invalid')], ['', null]);
    send(shell).click();
    await shell.until(() => shell.answers.length === 1, 'the answer');
    assert.equal(shell.answers[0].answer.length, LIMIT);
  });

  it('a comment over the limit is kept and refused the same way', async () => {
    const sent: Any[] = [];
    const shell = await opened({ note: (b) => (sent.push(b), json({ id: 'n1', createdAt: 1 })) });
    shell.panel()!.all().find((e) => e.id === 'devTab-notas')!.click();
    await shell.until(() => shell.panel()!.byClass('dev-compose').length === 1, 'the form');
    const form = shell.panel()!.byClass('dev-compose')[0]!;
    const area = form.all().find((e) => e.tagName === 'TEXTAREA')!;
    const button = form.all().find((e) => e.textContent === 'Enviar comentário')!;
    assert.equal((area as Any).maxLength, undefined);
    area.type_('b'.repeat(LIMIT + 1));
    assert.match(form.byClass('dev-limit')[0]!.textContent, /São 40\.001 caracteres, e cabem 40\.000: tire 1\./);
    button.click();
    assert.match(form.byClass('dev-said')[0]!.textContent, /Tire 1 caractere /);
    assert.deepEqual([posts(shell).length, area.value.length], [0, LIMIT + 1]);
    area.type_('b'.repeat(LIMIT));
    assert.equal(form.byClass('dev-limit')[0]!.textContent, '');
    button.click();
    await shell.until(() => sent.length === 1, 'the comment');
    assert.equal(sent[0].text.length, LIMIT);
  });

  it('a document with no room for the answer says it is too long, not that the question changed', async () => {
    const shell = await opened({ answer: () => json({ error: { code: 'too_large', message: 'big' } }, 409) });
    field(shell).type_('Long');
    send(shell).click();
    await shell.until(() => /longa demais/.test(said(shell)), 'the reason');
    assert.equal(field(shell).value, 'Long');
  });

  it('a question that leaves the list leaves what was written for it, until it is let go', async () => {
    const shell = await opened();
    field(shell).type_('Half a page');
    paste(shell, [png('a')]);
    field(shell).focus();
    const gone = shell.list.shift()!;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => shell.panel()!.byClass('dev-left').length === 1, 'what is left');
    const left = shell.panel()!.byClass('dev-left')[0]!;
    assert.match(left.textContent, /Não enviado.*Question 1\?/);
    assert.deepEqual([field(shell).value, (field(shell) as Any).readOnly, left.byClass('dev-photo').length], ['Half a page', true, 1]);
    assert.equal(shell.doc.activeElement, field(shell), 'the focus did not jump');
    // Asked again: the words are back in its field.
    shell.list.unshift({ ...gone, sha256: 'c'.repeat(64) });
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !!cardOf(shell, 'q1'), 'the question again');
    assert.deepEqual([field(shell).value, photos(shell).length, shell.panel()!.byClass('dev-left').length], ['Half a page', 1, 0]);
    // The last question gone too, and it is let go.
    shell.list.length = 0;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => shell.panel()!.byClass('dev-left').length === 1, 'what is left');
    keyed(shell, 'left:q1')!.click();
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(shell.panel()!.byClass('dev-left').length, 0);
  });

  it('a long answer being written stays scrolled, and as tall, while the list is drawn again', async () => {
    const shell = await opened();
    field(shell).type_('line\n'.repeat(500));
    field(shell).scrollTop = 420;
    field(shell).style.height = '200px';
    await redrawn(shell);
    assert.deepEqual([field(shell).scrollTop, field(shell).style.height], [420, '200px']);
  });

  it('dropping or pasting a picture during a text-only send is ignored instead of silently lost on 200', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const shell = await opened({
      answer: async (b) => {
        await held;
        shell.list.splice(shell.list.findIndex((q) => q.id === b.id), 1);
        return json({ id: b.id, answeredAt: 1 });
      },
    });
    field(shell).type_('hello');
    send(shell).click();
    try {
      assert.equal(said(shell), 'Gravando…');
      assert.equal(keyed(shell, 'photo:q1')!.disabled, true);
      inPanel(shell).fire('drop', { dataTransfer: { files: [png('late')], types: ['Files'] }, target: field(shell), preventDefault: () => undefined });
      paste(shell, [png('late2')]);
      assert.equal(photos(shell).length, 0, 'neither drop nor paste is accepted while sending');
    } finally {
      release();
    }
    await shell.until(() => !cardOf(shell, 'q1'), 'the question gone');
    assert.deepEqual(shell.answers, [{ id: 'q1', answer: 'hello', if_match: 'a'.repeat(64) }]);
    assert.equal(inPanel(shell).byClass('dev-left').length, 0);
  });

  for (const outcome of ['200', '409-conflict', '409-too_large'] as const) {
    it(`transient omission during an in-flight upload disables Descartar and guards stale clicks (${outcome})`, async () => {
      let releaseUpload = (): void => undefined;
      const uploadHeld = new Promise<void>((resolve) => (releaseUpload = resolve));
      const shell = await opened({
        upload: async () => (await uploadHeld, json({ result: { id: ID(1) } })),
        answer: (b) => {
          if (outcome === '200') {
            shell.list.splice(shell.list.findIndex((q) => q.id === b.id), 1);
            return json({ id: b.id, answeredAt: 1 });
          }
          if (outcome === '409-too_large') return json({ error: { code: 'too_large', message: 'big' } }, 409);
          return json({ error: { code: 'conflict', message: 'changed' } }, 409);
        },
      });
      try {
        // q2 leaves the list with a draft before q1 starts uploading: q2 must still be discardable while q1 uploads.
        field(shell, 'q2').type_('Other draft');
        shell.list.pop();
        field(shell, 'q1').type_('With photo');
        paste(shell, [png('a')], 'q1');
        send(shell, 'q1').click();
        await shell.until(() => said(shell, 'q1') === 'Gravando…' || /Enviando/.test(said(shell, 'q1')), 'upload started');

        // q1 is transiently omitted from the list while its upload is still in flight.
        shell.list.shift();
        shell.event({ t: 'db', paths: ['duvidas/q1', 'duvidas/q2'] });
        await shell.until(() => inPanel(shell).byClass('dev-left').length === 2, 'both left-over cards');

        const drop1 = keyed(shell, 'left:q1')!;
        const drop2 = keyed(shell, 'left:q2')!;
        assert.equal(drop1.disabled, true, 'q1 Descartar is disabled while uploading');
        assert.equal(drop2.disabled, false, 'q2 Descartar stays enabled');
        const left1 = inPanel(shell).byClass('dev-left').find((c) => c.all().includes(drop1))!;
        assert.match(left1.byClass('dev-said')[0]?.textContent ?? '', /Gravando…/);

        // Firing a stale click listener on q1 must not wipe its draft or photo.
        drop1.fire('click');
        assert.equal(field(shell, 'q1').value, 'With photo');
        assert.equal(left1.byClass('dev-photo').length, 1);

        // A different question (q2) can still be discarded normally.
        drop2.click();
        assert.equal(inPanel(shell).byClass('dev-left').length, 1);
        assert.ok(keyed(shell, 'left:q1'));
      } finally {
        // Now finish the upload and let the POST complete.
        releaseUpload();
      }
      await shell.until(() => shell.answers.length === 1, 'answer posted');
      assert.deepEqual(shell.answers[0], { id: 'q1', answer: 'With photo', if_match: 'a'.repeat(64), photos: [ID(1)] });

      if (outcome === '200') {
        await shell.until(() => inPanel(shell).byClass('dev-left').length === 0, 'cleared once after 200');
      } else {
        await shell.until(() => keyed(shell, 'left:q1')?.disabled === false, 'Descartar re-enabled after 409');
        const settled1 = inPanel(shell).byClass('dev-left')[0]!;
        assert.equal(settled1.byClass('dev-said').length, 0, 'Gravando… cleared after 409');
        assert.equal(field(shell, 'q1').value, 'With photo', 'text preserved after 409');
        assert.equal(settled1.byClass('dev-photo').length, 1, 'photo preserved after 409');
        // After settle, the owner can discard q1 cleanly.
        keyed(shell, 'left:q1')!.click();
        assert.equal(inPanel(shell).byClass('dev-left').length, 0);
      }
    });
  }

  it('removing a photo inside a Não enviado card keeps focus in the panel', async () => {
    const shell = await opened();
    field(shell).type_('Draft with photo');
    paste(shell, [png('a')]);
    shell.list.shift();
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => inPanel(shell).byClass('dev-left').length === 1, 'left-over card');
    const left = inPanel(shell).byClass('dev-left')[0]!;
    const remove = left.byClass('dev-photo')[0]!.all().find((e) => e.tagName === 'BUTTON')!;
    remove.focus();
    remove.click();
    assert.equal(left.byClass('dev-photo').length, 0);
    assert.equal(shell.doc.activeElement, shell.panel(), 'focus moved to the panel instead of a detached button');
  });

  it('removing a photo cancels a ready answer countdown so its count cannot go stale (2→1, 1→0, cancel, confirm)', async () => {
    let up = 0;
    const shell = await opened({ upload: () => json({ result: { id: ID(++up) } }) });
    const pick = (): void => keyed(shell, 'pick:0:q1')!.click();
    const waitText = (): string => cardOf(shell, 'q1').byClass('dev-wait')[0]!.textContent;
    const removeFirst = (): void => photos(shell)[0]!.all().find((e) => e.tagName === 'BUTTON')!.click();

    field(shell).type_('Draft kept');
    paste(shell, [png('a'), png('b')]);
    pick();
    assert.equal(shell.waits(), 1);
    assert.match(waitText(), /com 2 fotos/);

    // 2 → 1: wait cancelled, draft and remaining photo kept, notice asks to choose again.
    removeFirst();
    assert.equal(shell.waits(), 0);
    assert.equal(photos(shell).length, 1);
    assert.equal(field(shell).value, 'Draft kept');
    assert.match(said(shell), /removeu uma foto/);

    // Picking again with 1 photo and cancelling keeps everything unsent.
    pick();
    assert.match(waitText(), /com 1 foto/);
    keyed(shell, 'cancel:q1')!.click();
    assert.equal(shell.waits(), 0);
    assert.equal(photos(shell).length, 1);
    assert.equal(shell.answers.length, 0);

    // 1 → 0: wait cancelled again, draft kept.
    pick();
    assert.match(waitText(), /com 1 foto/);
    removeFirst();
    assert.equal(shell.waits(), 0);
    assert.equal(photos(shell).length, 0);
    assert.equal(field(shell).value, 'Draft kept');
    assert.match(said(shell), /removeu uma foto/);

    // Choosing again with 0 photos sends without photos and without "com X foto".
    pick();
    assert.doesNotMatch(waitText(), /com \d+ foto/);
    shell.elapse();
    await shell.until(() => shell.answers.length === 1, 'answer sent with 0 photos');
    assert.equal(shell.answers[0].photos, undefined);

    // Control: unchanged confirmation with 1 photo sends that photo.
    paste(shell, [png('c')], 'q2');
    keyed(shell, 'pick:0:q2')!.click();
    assert.match(cardOf(shell, 'q2').byClass('dev-wait')[0]!.textContent, /com 1 foto/);
    shell.elapse();
    await shell.until(() => shell.answers.length === 2, 'answer sent with 1 photo');
    assert.deepEqual(shell.answers[1].photos, [ID(1)]);
  });
});
